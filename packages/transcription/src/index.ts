import { createWriteStream, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import {
  AUDIO_EXT,
  TRANSCRIPTION_MODES,
  assertFile,
  buildContext,
  buildTranscriptMarkdown,
  compressForUpload,
  defaultWait,
  loadConfig,
  newToken,
  probe,
  publicJob,
  promptOverridesFromConfig,
  registerCommonTools,
  safeName,
  splitFrontmatter,
  startServer,
  toolError,
  transcriptionPrompt,
  writeResult,
  type JobRecord,
  type SuiteContext,
  type TranscriptionMode,
} from "instinct-mcp-core";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const modeSchema = z.enum(TRANSCRIPTION_MODES as [string, ...string[]]);

const sourceSchema = z
  .string()
  .min(1)
  .describe(
    "Local file path (absolute), an http(s) direct download URL, a Google Drive share link, or tg:<chat_id>/<message_id> to pull a Telegram file. Video is accepted; audio is extracted automatically.",
  );

let ctx: SuiteContext;
let server: McpServer;

export interface TranscribeArgs {
  source: string;
  mode?: TranscriptionMode;
  language?: string;
  output_language?: string;
  speakers?: boolean;
  timestamps?: boolean;
  glossary?: string[];
  context?: string;
  extra?: string;
  wait?: boolean;
  job_id?: string;
}

export function createTranscriptionServer(context: SuiteContext): McpServer {
  ctx = context;
  server = new McpServer({ name: "instinct-transcribe", version: "0.1.3" });

  server.registerTool(
    "transcribe",
    {
      title: "Transcribe a recording",
      description:
        "Sends a recording to Instinct and returns a Markdown transcript. mode=auto (default) lets Instinct classify the audio and pick the best format. Typical duration: 1-4 minutes per file. Over HTTP the call returns a job id immediately (wait defaults to false) — poll get_transcript with it; on stdio it blocks until done (wait defaults to true).",
      inputSchema: {
        source: sourceSchema,
        mode: modeSchema.optional().describe("auto (default), verbatim, clean, summary, meeting, lecture, interview, subtitle, translate_ar, translate_en, bullets, qa"),
        language: z.string().optional().describe("Spoken language, or auto"),
        output_language: z.string().optional(),
        speakers: z.boolean().optional(),
        timestamps: z.boolean().optional(),
        glossary: z.array(z.string()).optional().describe("Names/terms whose spelling must be exact"),
        context: z.string().optional().describe("What the recording is, to guide the transcription"),
        extra: z.string().optional().describe("Any extra instruction"),
        wait: z.boolean().optional().describe("Block until the job finishes. Default true on stdio, false on HTTP (returns a job id to poll with get_transcript)."),
      },
    },
    async (args, extra) => {
      try {
        const { job, promise } = await submitOne({ ...args, mode: args.mode as TranscriptionMode | undefined }, extra.signal);
        if ((args.wait ?? defaultWait()) === false) return asText({ job: publicJob(job), hint: "Poll get_transcript with this job id." });
        const done = await promise;
        if (done.state !== "done") throw new Error(done.error ?? `job ended as ${done.state}`);
        return transcriptResult(done);
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    "transcribe_many",
    {
      title: "Transcribe many recordings in parallel",
      description:
        "Queues up to 20 recordings at once (10 is a good default). Each file gets a job id; poll with get_transcript. Use this for batches instead of calling transcribe repeatedly.",
      inputSchema: {
        sources: z.array(sourceSchema).min(1).max(20),
        mode: modeSchema.optional(),
        language: z.string().optional(),
        output_language: z.string().optional(),
        speakers: z.boolean().optional(),
        timestamps: z.boolean().optional(),
        glossary: z.array(z.string()).optional(),
        context: z.string().optional(),
      },
    },
    async (args) => {
      try {
        const results = [];
        for (const source of args.sources) {
          const { promise, job } = await submitOne({ ...args, mode: args.mode as TranscriptionMode | undefined, source, wait: false });
          results.push({ source, job_id: job.id });
          void promise.catch(() => {});
        }
        return asText({ queued: results.length, jobs: results, note: "Jobs run in parallel; poll each job id." });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    "get_transcript",
    {
      title: "Get a transcript",
      description: "Returns the Markdown, the artifact path, quality metrics and the job state. If the job is still running it says so.",
      inputSchema: {
        job_id: z.string(),
        include_markdown: z.boolean().optional().describe("Default true when under 60k chars"),
      },
    },
    async ({ job_id, include_markdown }) => {
      const job = ctx.store.get(job_id);
      if (!job) return asText({ error: `No job ${job_id}` }, true);
      if (job.state !== "done") return asText({ job: publicJob(job) });
      return transcriptResult(job, include_markdown !== false);
    },
  );

  server.registerTool(
    "list_transcripts",
    {
      title: "List transcript jobs",
      description: "Recent transcription jobs with state, mode, source and artifact paths.",
      inputSchema: { limit: z.number().int().min(1).max(100).optional() },
    },
    async ({ limit }) => {
      const jobs = ctx.store.list(limit ?? 20).filter((j) => j.kind === "transcription");
      return asText(jobs.map(publicJob));
    },
  );

  registerCommonTools(server, ctx, "instinct-transcribe");
  return server;
}

async function submitOne(args: TranscribeArgs, signal?: AbortSignal): Promise<{ job: JobRecord; promise: Promise<JobRecord> }> {
  const mode = (args.mode ?? "auto") as TranscriptionMode;
  if (!TRANSCRIPTION_MODES.includes(mode)) throw new Error(`Unknown mode ${mode}. Valid: ${TRANSCRIPTION_MODES.join(", ")}`);

  const local = await resolveSource(args.source);
  assertFile(local);
  const info = await probe(local);
  if (!info.audio && !info.video) throw new Error(`${basename(local)} has no audio track (detected format: ${info.format ?? "unknown"})`);
  if (!info.durationSec) throw new Error(`Could not read the duration of ${basename(local)}; is the file complete?`);
  if (!process.env.INSTINCT_ALLOW_ANY_EXT && !AUDIO_EXT.has(extname(local).toLowerCase()) && !info.audio && !info.video)
    throw new Error(`Unsupported file type ${extname(local)}`);

  let upload = local;
  if (info.bytes > ctx.channel.capabilities.maxFileBytes) {
    upload = await compressForUpload(local, join(String(ctx.config.paths.dataDir), "work", "compress"), ctx.channel.capabilities.maxFileBytes);
  }

  const token = newToken();
  const prompt = transcriptionPrompt(
    {
      token,
      mode,
      language: args.language,
      outputLanguage: args.output_language,
      speakers: args.speakers,
      timestamps: args.timestamps,
      glossary: args.glossary,
      context: args.context,
      extra: args.extra,
      sourceName: safeName(basename(local)),
    },
    promptOverridesFromConfig(ctx.config.prompts),
  );

  const job = ctx.runner.create(
    "transcription",
    { mode, language: args.language ?? "auto", sourceName: safeName(basename(local)), durationSec: info.durationSec, bytes: info.bytes, sha256: info.sha256 },
    local,
  );

  const promise = ctx.runner.run(
    job,
    {
      kind: "transcription",
      params: job.params,
      prompt,
      token,
      files: [upload],
      fileCaption: `[[JOB:${token}]] ${safeName(basename(local))}`,
      select: (m) => m.kind === "document" || (m.kind === "text" && looksLikeTranscript(m.text)),
      finalize: async (c) => {
        const docs = c.downloads.filter((d) => d.message.kind === "document");
        const inline = c.messages.filter((m) => m.from === "peer" && m.text && !m.text.includes("[[JOB:"));
        if (!docs.length && !inline.length) throw new Error("Instinct did not return a transcript");
        const docPath = docs[docs.length - 1]?.path;
        const raw = docPath ? readFileSync(docPath, "utf8") : inline.map((m) => m.text).join("\n\n");
        const cleaned = stripToken(raw, token);
        const split = splitFrontmatter(cleaned);
        const inlineConfidence = /^\s*confidence:\s*(high|medium|low)\s*$/im.exec(split.body)?.[1];
        const attachmentText = split.body.replace(/^\s*confidence:\s*(high|medium|low)\s*$/im, "").trim();
        const words = countWords(attachmentText);
        const expected = Math.max(20, Math.round((info.durationSec ?? 0) * 1.2));
        const notes: string[] = [];
        if (words < expected * 0.25) notes.push(`Suspiciously short: ${words} words for ${Math.round(info.durationSec ?? 0)}s of audio. Check before shipping.`);
        if (mode === "subtitle" && !/```srt|^\d+\s*\n\d{2}:\d{2}/m.test(attachmentText)) notes.push("Subtitle mode returned no detectable SRT block.");
        if (/\[غير واضح\]|\[inaudible\]/.test(attachmentText)) notes.push("Some passages are marked inaudible.");
        const detectedLanguage = split.data.language || (args.language && args.language !== "auto" ? args.language : undefined);
        const md = buildTranscriptMarkdown({
          job: c.job,
          mode,
          language: detectedLanguage,
          sourceName: safeName(basename(local)),
          durationSec: info.durationSec,
          attachmentText,
          extraFrontmatter: { words, confidence: split.data.confidence ?? inlineConfidence },
          notes,
        });
        const out = writeResult(c.job, String(ctx.config.paths.outDir), `${safeName(basename(local, extname(local)))}-${c.job.id}.md`, md);
        return { artifacts: [out], summary: `${words} words, ${mode}, ${Math.round((info.durationSec ?? 0) / 60)} min`, notes };
      },
    },
    async (j, note) => {
      if (signal?.aborted) ctx.runner.cancel(j.id);
    },
  );

  return { job, promise };
}

function transcriptResult(job: JobRecord, includeMarkdown = true) {
  const artifact = job.artifacts[0];
  let markdown: string | undefined;
  if (artifact && existsSync(artifact) && includeMarkdown) {
    markdown = readFileSync(artifact, "utf8");
    if (markdown.length > 60_000) markdown = markdown.slice(0, 60_000) + "\n\n… truncated; read the file for the rest.";
  }
  return asText({
    job: publicJob(job),
    artifact,
    bytes: artifact && existsSync(artifact) ? statSync(artifact).size : undefined,
    summary: job.params.summary,
    notes: job.params.notes,
    markdown,
  });
}

function asText(v: unknown, isError = false) {
  return { content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }], isError };
}

async function resolveSource(source: string): Promise<string> {
  if (source.startsWith("file://")) return source.slice("file://".length);
  if (source.startsWith("tg:")) {
    const m = source.match(/^tg:([^/]+)\/(\d+)$/);
    if (!m) throw new Error("Telegram source must look like tg:<chat_id>/<message_id>");
    const chat = await ctx.channel.chat();
    const dir = join(String(ctx.config.paths.dataDir), "sources");
    mkdirSync(dir, { recursive: true });
    return ctx.channel.download(chat, { id: m[2], from: "peer", kind: "document", text: "" }, dir);
  }
  if (/^https?:\/\//i.test(source)) return downloadUrl(source);
  if (/drive\.google\.com/.test(source)) return downloadDrive(source);
  return source;
}

async function downloadUrl(url: string): Promise<string> {
  const dir = join(String(ctx.config.paths.dataDir), "sources");
  mkdirSync(dir, { recursive: true });
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
  if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
  const dispo = res.headers.get("content-disposition") ?? "";
  const name = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(dispo)?.[1] ?? basename(new URL(url).pathname) ?? `download-${Date.now()}`;
  const path = join(dir, `${Date.now()}-${safeName(decodeURIComponent(name))}`);
  await pipeline(res.body as any, createWriteStream(path));
  return path;
}

async function downloadDrive(url: string): Promise<string> {
  const id = url.match(/\/d\/([a-zA-Z0-9_-]{10,})/)?.[1] ?? url.match(/[?&]id=([a-zA-Z0-9_-]{10,})/)?.[1];
  if (!id) throw new Error("Could not find a Google Drive file id in the link");
  const direct = `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
  return downloadUrl(direct);
}

function looksLikeTranscript(text: string): boolean {
  return text.length > 400 && /\n/.test(text) && !/^(ok|done|تمام)[.!]?$/i.test(text.trim());
}

function stripToken(text: string, token: string): string {
  return text.replace(new RegExp(`\\[\\[JOB:${token}\\]\\]\\s*`, "g"), "").trim();
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function extractFrontmatterValue(md: string, key: string): string | undefined {
  const m = md.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
  return m?.[1]?.trim();
}

// ---------------------------------------------------------------- entrypoint

export async function main(argv = process.argv.slice(2)): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      `instinct-transcribe — audio/video recording -> Markdown transcript\n\n` +
        `  (no args)                 run as an MCP server on stdio\n` +
        `  --http [--port 7331]      run as an MCP server over HTTP\n` +
        `  --doctor [--probe]        check config, ffmpeg, channel and reply\n` +
        `  --configure ...           write ~/.config/instinct-mcp/config.json\n` +
        `      --channel telegram|whatsapp --url <mcp url> [--account <name>] [--chat <id>] [--chat-name Instinct]\n\n` +
        `Config: $INSTINCT_MCP_CONFIG or ~/.config/instinct-mcp/config.json\n`,
    );
    return;
  }
  if (argv.includes("--configure")) {
    const { configureFromArgs } = await import("instinct-mcp-core");
    process.exit(configureFromArgs(argv));
  }
  const config = loadConfig();
  const context = buildContext(config);
  const s = createTranscriptionServer(context);
  if (argv.includes("--doctor")) {
    const { doctor } = await import("instinct-mcp-core");
    const r = await doctor(config, { probe: argv.includes("--probe") });
    process.stdout.write(JSON.stringify(r, null, 2) + "\n");
    process.exit(r.ok ? 0 : 1);
  }
  const http = argv.includes("--http");
  const portArg = argv.indexOf("--port");
  await startServer(s, {
    name: "instinct-transcribe",
    http,
    port: portArg >= 0 ? Number(argv[portArg + 1]) : undefined,
    makeServer: () => createTranscriptionServer(context),
  });
}

if (process.argv[1] && /index\.(js|ts)$/.test(process.argv[1])) {
  main().catch((err) => {
    process.stderr.write(String(err?.stack ?? err) + "\n");
    process.exit(1);
  });
}
