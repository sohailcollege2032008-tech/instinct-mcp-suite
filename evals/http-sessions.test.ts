import { afterAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Regression: one McpServer may only be connected to one transport. Before
// 0.1.3 the HTTP branch reused a single instance, so the *second* remote client
// to initialise crashed the process with "Already connected to a transport"
// (which surfaces to the caller as a Caddy 502 and a systemd restart loop).

const RPC_HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`${url} never came up`);
}

async function initialize(url: string): Promise<{ sid: string | null; status: number; body: string }> {
  const r = await fetch(url, {
    method: "POST",
    headers: RPC_HEADERS,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "eval", version: "1" } },
    }),
  });
  return { sid: r.headers.get("mcp-session-id"), status: r.status, body: await r.text() };
}

async function listTools(url: string, sid: string | null): Promise<{ status: number; body: string }> {
  const r = await fetch(url, {
    method: "POST",
    headers: { ...RPC_HEADERS, ...(sid ? { "mcp-session-id": sid } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  });
  return { status: r.status, body: await r.text() };
}

const children: ChildProcess[] = [];

afterAll(() => {
  for (const c of children) c.kill("SIGKILL");
});

describe("HTTP transport", () => {
  it("serves two independent sessions without restarting the process", async () => {
    const dir = mkdtempSync(join(tmpdir(), "instinct-http-"));
    const configPath = join(dir, "config.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        channel: { type: "fake", fakeBehavior: "transcript", fakeDelayMs: 50 },
        paths: { dataDir: join(dir, "data") },
      }),
    );
    const port = await freePort();
    const child = spawn(process.execPath, [join("packages", "transcription", "dist", "cli.js"), "--http", "--port", String(port)], {
      env: { ...process.env, INSTINCT_MCP_CONFIG: configPath },
      stdio: ["ignore", "ignore", "pipe"],
    });
    children.push(child);
    let stderr = "";
    child.stderr!.on("data", (c) => (stderr += String(c)));

    const url = `http://127.0.0.1:${port}/mcp`;
    await waitFor(`http://127.0.0.1:${port}/health`);

    const first = await initialize(url);
    expect(first.status).toBe(200);
    expect(first.sid).toBeTruthy();

    // The client that used to kill the process.
    const second = await initialize(url);
    expect(second.status).toBe(200);
    expect(second.sid).toBeTruthy();
    expect(second.sid).not.toBe(first.sid);

    const tools = await listTools(url, second.sid);
    expect(tools.status).toBe(200);
    expect(tools.body).toContain("transcribe");

    expect(stderr).not.toContain("Already connected to a transport");
    expect(child.exitCode).toBe(null);
  }, 60_000);

  it("defaults wait to false over HTTP, so a long job answers with a job id", async () => {
    const dir = mkdtempSync(join(tmpdir(), "instinct-http-wait-"));
    const configPath = join(dir, "config.json");
    // 4s channel delay: a blocking call would take longer than the 3.5s bound.
    writeFileSync(
      configPath,
      JSON.stringify({ channel: { type: "fake", fakeBehavior: "voice", fakeDelayMs: 4000 }, paths: { dataDir: join(dir, "data") } }),
    );
    const port = await freePort();
    const child = spawn(process.execPath, [join("packages", "voice", "dist", "cli.js"), "--http", "--port", String(port)], {
      env: { ...process.env, INSTINCT_MCP_CONFIG: configPath },
      stdio: ["ignore", "ignore", "ignore"],
    });
    children.push(child);
    const url = `http://127.0.0.1:${port}/mcp`;
    await waitFor(`http://127.0.0.1:${port}/health`);

    const { sid } = await initialize(url);
    const started = Date.now();
    const r = await fetch(url, {
      method: "POST",
      headers: { ...RPC_HEADERS, ...(sid ? { "mcp-session-id": sid } : {}) },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "generate_voice", arguments: { text: "اختبار", language: "ar-EG" } },
      }),
    });
    const elapsed = Date.now() - started;
    const body = await r.text();
    expect(r.status).toBe(200);
    expect(elapsed).toBeLessThan(3500);
    expect(body).toContain("job");
    expect(body).toContain("get_voice");
  }, 60_000);
});
