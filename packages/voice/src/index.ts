import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  buildContext,
  defaultWait,
  loadConfig,
  measureLoudness,
  newToken,
  probe,
  publicJob,
  registerCommonTools,
  safeName,
  startServer,
  toolError,
  voicePrompt,
  type JobRecord,
  type SuiteContext,
  type VoiceParams,
} from "instinct-mcp-core";

const styles = ["narration", "news", "storyteller", "teacher", "advertisement", "audiobook", "conversational", "documentary", "corporate", "kids", "announcement", "podcast"] as const;

const baseSchema = {
  text: z.string().min(1).max(12_000).describe("The script to read, exactly"),
  language: z.string().optional().describe("e.g. ar-EG, ar, en-US"),
  accent: z.string().optional().describe("e.g. Egyptian Arabic, MSA, Gulf, American"),
  voice: z.string().optional().describe("A description ('warm middle-aged male') or a named voice"),
  gender: z.enum(["male", "female", "neutral"]).optional(),
  age: z.enum(["child", "teen", "young adult", "adult", "middle-aged", "elderly"]).optional(),
  style: z.enum(styles).optional(),
  emotion: z.string().optional().describe("e.g. excited, calm, sad, authoritative, playful"),
  energy: z.number().min(0).max(10).optional(),
  pace: z.number().min(0.5).max(2).optional().describe("1 = natural; 0.8 slower; 1.2 faster"),
  pitch: z.enum(["low", "natural", "high"]).optional(),
  target_duration_sec: z.number().positive().optional(),
  emphasis: z.array(z.string()).optional(),
  pronunciation: z.array(z.object({ word: z.string(), say_as: z.string() })).optional(),
  pauses: z.array(z.object({ after: z.string(), ms: z.number().int().positive() })).optional(),
  takes: z.number().int().min(1).max(5).optional(),
  lead_in_ms: z.number().int().min(0).max(5000).optional(),
  lead_out_ms: z.number().int().min(0).max(5000).optional(),
  delivery: z.enum(["voice_note", "audio_file"]).optional(),
  format: z.enum(["ogg", "mp3", "wav"]).optional(),
  extra: z.string().optional(),
  wait: z.boolean().optional().describe("Block until the job finishes. Default true on stdio, false on HTTP (returns a job id to poll with get_voice)."),
} as const;

let ctx: SuiteContext;

export function createVoiceServer(context: SuiteContext): McpServer {
  ctx = context;
  const server = new McpServer({ name: "instinct-voice", version: "0.1.3" });

  server.registerTool(
    "generate_voice",
    {
      title: "Generate a voice take",
      description:
        "Turns a script into a voice performance through Instinct. Every parameter is composed into one director prompt (voice, accent, style, emotion, energy, pace, pitch, pauses, pronunciation, takes). Returns the audio file plus a loudness/duration QA report. Over HTTP the call returns a job id immediately (wait defaults to false) — poll get_voice with it; on stdio it blocks until done.",
      inputSchema: baseSchema,
    },
    async (args) => {
      try {
        const { job, promise } = await submit(args);
        if ((args.wait ?? defaultWait()) === false) return asText({ job: publicJob(job), hint: "Poll get_voice with this job id." });
        const done = await promise;
        if (done.state !== "done") throw new Error(done.error ?? `job ended as ${done.state}`);
        return voiceResult(done);
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    "generate_voice_batch",
    {
      title: "Generate several voice takes in parallel",
      description: "Queue up to 10 scripts. Each gets its own job id and audio file. Useful for A/B voices or a multi-scene voiceover.",
      inputSchema: {
        items: z
          .array(
            z.object({
              text: z.string().min(1),
              voice: z.string().optional(),
              style: z.enum(styles).optional(),
              emotion: z.string().optional(),
              accent: z.string().optional(),
              pace: z.number().min(0.5).max(2).optional(),
              label: z.string().optional(),
            }),
          )
          .min(1)
          .max(10),
        language: z.string().optional(),
        delivery: z.enum(["voice_note", "audio_file"]).optional(),
      },
    },
    async (args) => {
      try {
        const jobs = [];
        for (const item of args.items) {
          const { promise, job } = await submit({ ...item, language: args.language, delivery: args.delivery ?? "audio_file", wait: false });
          jobs.push({ label: item.label ?? jobs.length + 1, job_id: job.id });
          void promise.catch(() => {});
        }
        return asText({ queued: jobs.length, jobs });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    "revise_voice",
    {
      title: "Revise an existing take",
      description:
        "Sends a director's note about the previous take ('slower in the second paragraph', 'warmer', 'fix the name pronunciation') and returns a new audio file. The original script is included so nothing gets lost.",
      inputSchema: {
        job_id: z.string(),
        feedback: z.string().min(3),
        pace: z.number().min(0.5).max(2).optional(),
        emotion: z.string().optional(),
        voice: z.string().optional(),
        wait: z.boolean().optional().describe("Block until the job finishes. Default true on stdio, false on HTTP (returns a job id to poll with get_voice)."),
      },
    },
    async (args) => {
      try {
        const original = ctx.store.get(args.job_id);
        if (!original) return asText({ error: `No job ${args.job_id}` }, true);
        const text = String(original.params.text ?? "");
        if (!text) return asText({ error: "That job has no stored script; call generate_voice instead." }, true);
        const { job, promise } = await submit(
          {
            text,
            pace: args.pace ?? (original.params.pace as number | undefined),
            emotion: args.emotion ?? (original.params.emotion as string | undefined),
            voice: args.voice ?? (original.params.voice as string | undefined),
            language: original.params.language as string | undefined,
            style: original.params.style as any,
            extra: `Revision of the previous take. Director's note: ${args.feedback}`,
            wait: args.wait,
          },
          `revise-${args.job_id}`,
        );
        if ((args.wait ?? defaultWait()) === false) return asText({ job: publicJob(job), hint: "Poll get_voice with this job id." });
        const done = await promise;
        if (done.state !== "done") throw new Error(done.error ?? done.state);
        return voiceResult(done);
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    "get_voice",
    {
      title: "Get a generated voice file",
      description: "Returns the audio path, QA metrics and job state.",
      inputSchema: { job_id: z.string() },
    },
    async ({ job_id }) => {
      const job = ctx.store.get(job_id);
      if (!job) return asText({ error: `No job ${job_id}` }, true);
      return voiceResult(job);
    },
  );

  server.registerTool(
    "voice_recipe",
    {
      title: "Show the prompt built from parameters",
      description: "Dry-run: returns the exact director prompt that would be sent, without sending anything. Useful for tuning before spending a take.",
      inputSchema: baseSchema,
    },
    async (args) => {
      const p = toVoiceParams(args, newToken());
      return asText({ prompt: voicePrompt(p), chars: voicePrompt(p).length });
    },
  );

  registerCommonTools(server, ctx, "instinct-voice");
  return server;
}

async function submit(args: Record<string, unknown>, source?: string): Promise<{ job: JobRecord; promise: Promise<JobRecord> }> {
  const text = String(args.text ?? "").trim();
  if (!text) throw new Error("text is required");
  const token = newToken();
  const params = toVoiceParams(args, token);
  const prompt = voicePrompt(params);

  const job = ctx.runner.create(
    "voice",
    {
      text,
      language: params.language,
      voice: params.voice,
      style: params.style,
      emotion: params.emotion,
      pace: params.pace,
      targetDurationSec: params.targetDurationSec,
      delivery: params.delivery,
      token,
    },
    source,
  );

  const promise = ctx.runner.run(job, {
    kind: "voice",
    params: job.params,
    prompt,
    token,
    select: (m) => m.kind === "voice" || m.kind === "audio" || (m.kind === "document" && !!m.fileName && /\.(mp3|ogg|wav|m4a|opus|aac)$/i.test(m.fileName)),
    finalize: async (c) => {
      const audio = c.downloads.filter((d) => /\.(mp3|ogg|wav|m4a|opus|aac)$/i.test(d.path) || d.message.kind === "voice" || d.message.kind === "audio");
      if (!audio.length) throw new Error("Instinct returned no audio");
      const picks = audio.slice(-(params.takes ?? 1));
      const artifacts: string[] = [];
      const metrics: Array<Record<string, unknown>> = [];
      for (const [i, a] of picks.entries()) {
        const info = await probe(a.path);
        const loud = await measureLoudness(a.path);
        const finalPath = join(String(ctx.config.paths.outDir), c.job.id, `${safeName(basename(a.path, extname(a.path)))}${picks.length > 1 ? `-take${i + 1}` : ""}${extname(a.path) || ".ogg"}`);
        mkdirSync(join(String(ctx.config.paths.outDir), c.job.id), { recursive: true });
        const { copyFileSync } = await import("node:fs");
        copyFileSync(a.path, finalPath);
        artifacts.push(finalPath);
        metrics.push({
          path: finalPath,
          bytes: info.bytes,
          duration_sec: info.durationSec,
          codec: info.audio?.codec,
          sample_rate: info.audio?.sampleRate,
          channels: info.audio?.channels,
          loudness_lufs: loud.integratedLufs,
          true_peak_db: loud.truePeakDb,
          silence_ratio: loud.silenceRatio,
          clipped: loud.clipped,
        });
      }
      const notes: string[] = [];
      const first = metrics[0];
      if (params.targetDurationSec && first.duration_sec) {
        const drift = Math.abs(Number(first.duration_sec) - params.targetDurationSec) / params.targetDurationSec;
        if (drift > 0.25) notes.push(`Duration drift ${Math.round(drift * 100)}% (asked ${params.targetDurationSec}s, got ${Math.round(Number(first.duration_sec))}s). Call revise_voice with a pace note.`);
      }
      if (first.loudness_lufs !== undefined && (Number(first.loudness_lufs) < ctx.config.verification.voiceMinLufs || Number(first.loudness_lufs) > ctx.config.verification.voiceMaxLufs)) {
        notes.push(`Loudness ${first.loudness_lufs} LUFS is outside ${ctx.config.verification.voiceMinLufs}..${ctx.config.verification.voiceMaxLufs}; normalize before publishing.`);
      }
      if (first.clipped) notes.push("True peak is at/above -0.1 dBFS (possible clipping).");
      const sidecar = join(String(ctx.config.paths.outDir), c.job.id, "voice.md");
      writeFileSync(sidecar, renderSidecar(c.job, params, metrics, notes));
      artifacts.push(sidecar);
      return { artifacts, summary: `${picks.length} take(s), ${Math.round(Number(first.duration_sec ?? 0))}s`, notes };
    },
  });
  return { job, promise };
}

function toVoiceParams(args: Record<string, unknown>, token: string): VoiceParams {
  return {
    token,
    text: String(args.text ?? ""),
    language: args.language as string | undefined,
    accent: args.accent as string | undefined,
    voice: args.voice as string | undefined,
    gender: args.gender as VoiceParams["gender"],
    age: args.age as VoiceParams["age"],
    style: args.style as VoiceParams["style"],
    emotion: args.emotion as string | undefined,
    energy: args.energy as number | undefined,
    pace: args.pace as number | undefined,
    pitch: args.pitch as VoiceParams["pitch"],
    targetDurationSec: args.target_duration_sec as number | undefined,
    emphasis: args.emphasis as string[] | undefined,
    pronunciation: (args.pronunciation as Array<{ word: string; say_as: string }> | undefined)?.map((x) => ({ word: x.word, sayAs: x.say_as })),
    pauseAfter: (args.pauses as Array<{ after: string; ms: number }> | undefined)?.map((x) => ({ after: x.after, ms: x.ms })),
    takes: args.takes as number | undefined,
    leadInMs: args.lead_in_ms as number | undefined,
    leadOutMs: args.lead_out_ms as number | undefined,
    delivery: args.delivery as VoiceParams["delivery"],
    format: args.format as VoiceParams["format"],
    extra: args.extra as string | undefined,
  };
}

function voiceResult(job: JobRecord) {
  return asText({
    job: publicJob(job),
    files: job.artifacts,
    qa: job.params.notes ?? [],
    summary: job.params.summary,
  });
}

function renderSidecar(job: JobRecord, p: VoiceParams, metrics: Array<Record<string, unknown>>, notes: string[]) {
  return [
    "---",
    `job: ${job.id}`,
    `kind: voice`,
    `language: ${p.language ?? "auto"}`,
    `style: ${p.style ?? "narration"}`,
    `voice: ${p.voice ?? "auto"}`,
    `pace: ${p.pace ?? 1}`,
    `created: ${new Date().toISOString()}`,
    "---",
    "",
    "## Script",
    "",
    p.text,
    "",
    "## Takes",
    "",
    "```json",
    JSON.stringify(metrics, null, 2),
    "```",
    "",
    notes.length ? `## Notes\n\n${notes.map((n) => `- ${n}`).join("\n")}` : "",
  ].join("\n");
}

function asText(v: unknown, isError = false) {
  return { content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }], isError };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      `instinct-voice — script -> voice performance audio\n\n` +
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
  const s = createVoiceServer(context);
  if (argv.includes("--doctor")) {
    const { doctor } = await import("instinct-mcp-core");
    const r = await doctor(config, { probe: argv.includes("--probe") });
    process.stdout.write(JSON.stringify(r, null, 2) + "\n");
    process.exit(r.ok ? 0 : 1);
  }
  const portArg = argv.indexOf("--port");
  await startServer(s, {
    name: "instinct-voice",
    http: argv.includes("--http"),
    port: portArg >= 0 ? Number(argv[portArg + 1]) : undefined,
    makeServer: () => createVoiceServer(context),
  });
}

if (process.argv[1] && /index\.(js|ts)$/.test(process.argv[1])) {
  main().catch((err) => {
    process.stderr.write(String(err?.stack ?? err) + "\n");
    process.exit(1);
  });
}
