import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SuiteConfig } from "./config.js";
import { createChannel } from "./channels/mcp.js";
import { FakeChannel } from "./channels/fake.js";
import { JobStore } from "./store.js";
import { JobRunner } from "./runner.js";
import { createLogger } from "./logger.js";
import type { Channel, JobRecord } from "./types.js";
import { doctor, setupPlan } from "./setup.js";

export interface SuiteContext {
  config: SuiteConfig;
  channel: Channel;
  store: JobStore;
  runner: JobRunner;
  log: ReturnType<typeof createLogger>;
}

export function buildContext(config: SuiteConfig): SuiteContext {
  const log = createLogger({ file: `${config.paths.dataDir}/logs/${new Date().toISOString().slice(0, 10)}.jsonl` });
  const channel =
    config.channel.type === "fake"
      ? new FakeChannel({ workDir: `${config.paths.dataDir}/fake`, behavior: config.channel.fakeBehavior ?? "transcript", delayMs: config.channel.fakeDelayMs ?? 20 })
      : createChannel(config.channel.transport, {
          platform: config.channel.type,
          chat: config.channel.chat,
          chatName: config.channel.chatName,
          account: config.channel.account,
        });
  const store = new JobStore(config.paths.dataDir as string);
  store.prune(config.defaults.retentionDays);
  // A previous process may have died mid-job. Say so instead of leaving the
  // caller polling a job that nobody is driving any more.
  store.reapOrphans();
  const runner = new JobRunner(channel, store, config);
  return { config, channel, store, runner, log };
}

/** Register the setup/doctor tools every server shares. */
export function registerCommonTools(server: McpServer, ctx: SuiteContext, serverName: string): void {
  server.registerTool(
    "instinct_doctor",
    {
      title: "Check the Instinct channel end to end",
      description: "Verifies the channel MCP, the Instinct chat, ffmpeg and storage, and (with probe=true) exchanges one harmless message. Use this before blaming the tool.",
      inputSchema: { probe: z.boolean().optional().describe("Send one ping and wait for a reply") },
    },
    async ({ probe }) => {
      const r = await doctor(ctx.config, { probe });
      return { content: [{ type: "text", text: JSON.stringify({ server: serverName, ...r }, null, 2) }], isError: !r.ok };
    },
  );

  server.registerTool(
    "instinct_setup_plan",
    {
      title: "How to install this server and connect Instinct",
      description: "Returns the ordered setup steps, what to ask the human for, and a ready-to-paste MCP client config. Call this first when anything is missing.",
      inputSchema: {},
    },
    async () => {
      const p = setupPlan(ctx.config);
      return { content: [{ type: "text", text: JSON.stringify(p, null, 2) }] };
    },
  );

  server.registerTool(
    "instinct_list_jobs",
    {
      title: "List recent jobs",
      description: "Shows queued/running/finished jobs with state, artifacts and errors.",
      inputSchema: { limit: z.number().int().min(1).max(100).optional() },
    },
    async ({ limit }) => {
      const jobs = ctx.store.list(limit ?? 20).map(publicJob);
      return { content: [{ type: "text", text: JSON.stringify(jobs, null, 2) }] };
    },
  );

  server.registerTool(
    "instinct_job_status",
    {
      title: "Status of one job",
      description: "Returns the job record, its event trail and artifact paths.",
      inputSchema: { job_id: z.string() },
    },
    async ({ job_id }) => {
      const job = ctx.store.get(job_id);
      if (!job) return { content: [{ type: "text", text: `No job ${job_id}` }], isError: true };
      return { content: [{ type: "text", text: JSON.stringify(publicJob(job), null, 2) }] };
    },
  );

  server.registerTool(
    "instinct_cancel_job",
    {
      title: "Cancel a job",
      description: "Stops waiting and marks the job cancelled. A message already sent to Instinct cannot be unsent.",
      inputSchema: { job_id: z.string() },
    },
    async ({ job_id }) => {
      const ok = ctx.runner.cancel(job_id);
      return { content: [{ type: "text", text: ok ? `cancelled ${job_id}` : `could not cancel ${job_id}` }], isError: !ok };
    },
  );
}

export function publicJob(job: JobRecord) {
  return {
    id: job.id,
    kind: job.kind,
    state: job.state,
    created_at: job.createdAt,
    updated_at: job.updatedAt,
    channel: job.channel,
    attempt: job.attempt,
    error: job.error,
    artifacts: job.artifacts,
    params: job.params,
    events: job.events.slice(-12),
  };
}

export function toolError(err: unknown) {
  return { content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }], isError: true };
}

/**
 * Whether a tool call should block until the job is finished.
 *
 * stdio clients can wait (the caller owns the process), so the default is true.
 * HTTP clients have their own request timeouts — remote agents such as ChatGPT
 * abort a tool call after ~60s — so `startServer` flips this to false for the
 * HTTP transport and the tools return a job id instead. Callers can still force
 * either behaviour per call with `wait`.
 */
export function defaultWait(): boolean {
  return process.env.INSTINCT_MCP_WAIT_DEFAULT !== "false";
}

export interface StartOptions {
  name: string;
  http?: boolean;
  port?: number;
  host?: string;
  token?: string;
  /**
   * Builds a fresh `McpServer` for one HTTP session.
   *
   * A `McpServer` (which is an MCP `Protocol`) may only ever be connected to
   * one transport: the SDK throws "Already connected to a transport" otherwise.
   * A remote client therefore needs its own instance per session, which is why
   * the HTTP transport takes a factory. `makeServer` may be async.
   */
  makeServer?: () => McpServer | Promise<McpServer>;
}

export async function startServer(server: McpServer, opts: StartOptions): Promise<void> {
  if (!opts.http) {
    await server.connect(new StdioServerTransport());
    return;
  }
  if (process.env.INSTINCT_MCP_WAIT_DEFAULT === undefined) process.env.INSTINCT_MCP_WAIT_DEFAULT = "false";
  const port = opts.port ?? Number(process.env.MCP_PORT ?? 8787);
  const host = opts.host ?? process.env.MCP_HOST ?? "127.0.0.1";
  const token = opts.token ?? process.env.INSTINCT_MCP_HTTP_TOKEN;
  const sessions = new Map<string, StreamableHTTPServerTransport>();

  const http = createHttpServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, server: opts.name }));
      return;
    }
    if (token) {
      const auth = req.headers.authorization;
      const q = new URL(req.url ?? "/", `http://${req.headers.host}`).searchParams.get("token");
      if (auth !== `Bearer ${token}` && q !== token) {
        res.writeHead(404).end();
        return;
      }
    }
    const sid = req.headers["mcp-session-id"] as string | undefined;
    if (sid && sessions.has(sid)) {
      try {
        await sessions.get(sid)!.handleRequest(req, res, await readBody(req));
      } catch (err) {
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: (err as Error).message }));
      }
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    if (!opts.makeServer) {
      res.writeHead(500, { "content-type": "application/json" }).end(
        JSON.stringify({ error: "HTTP mode needs opts.makeServer: one McpServer instance cannot serve two sessions." }),
      );
      return;
    }
    try {
      const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id: string): void => {
          sessions.set(id, transport);
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) sessions.delete(transport.sessionId);
      };
      const session = await opts.makeServer();
      await session.connect(transport);
      await transport.handleRequest(req, res, await readBody(req));
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: (err as Error).message }));
      }
    }
  });
  await new Promise<void>((resolve) => http.listen(port, host, resolve));
  process.stderr.write(JSON.stringify({ at: new Date().toISOString(), level: "info", msg: `${opts.name} listening`, url: `http://${host}:${port}/mcp` }) + "\n");
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  if (req.method !== "POST") return undefined;
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
