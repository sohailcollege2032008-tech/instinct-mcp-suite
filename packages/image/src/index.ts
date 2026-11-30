import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  buildContext,
  defaultWait,
  imageInfo,
  imageJudgePrompt,
  imagePrompt,
  loadConfig,
  newToken,
  publicJob,
  registerCommonTools,
  safeName,
  startServer,
  toolError,
  type ImageParams,
  type JobRecord,
  type SuiteContext,
} from "instinct-mcp-core";

const aspectEnum = ["1:1", "4:5", "3:4", "2:3", "9:16", "16:9", "3:2", "4:3", "21:9"] as const;
const purposeEnum = ["poster", "thumbnail", "logo", "product", "illustration", "character", "ui", "social", "photo", "diagram", "other"] as const;

const imageSchema = {
  prompt: z.string().min(3).max(4000).describe("What the image must show"),
  purpose: z.enum(purposeEnum).optional(),
  style: z.string().optional().describe("e.g. editorial photography, flat vector, 3D render, gouache"),
  medium: z.string().optional(),
  composition: z.string().optional().describe("e.g. centered, rule of thirds, negative space on the right for text"),
  camera: z.string().optional().describe("e.g. 85mm f/1.8, top-down"),
  lighting: z.string().optional(),
  mood: z.string().optional(),
  palette: z.array(z.string()).optional().describe("Hex colours or names"),
  background: z.string().optional(),
  aspect: z.enum(aspectEnum).optional(),
  resolution: z.number().int().positive().optional(),
  negative: z.string().optional(),
  text_in_image: z
    .object({ text: z.string(), placement: z.string().optional(), font_style: z.string().optional() })
    .optional(),
  reference_paths: z.array(z.string()).max(4).optional().describe("Local reference images (identity/style consistency)"),
  variations: z.number().int().min(1).max(4).optional(),
  must_include: z.array(z.string()).optional(),
  must_avoid: z.array(z.string()).optional(),
  curate: z.boolean().optional().describe("Run the review-and-revise loop (default true)"),
  max_rounds: z.number().int().min(1).max(4).optional(),
  min_score: z.number().min(1).max(10).optional(),
  extra: z.string().optional(),
  wait: z.boolean().optional(),
} as const;

let ctx: SuiteContext;

export function createImageServer(context: SuiteContext): McpServer {
  ctx = context;
  const server = new McpServer({ name: "instinct-image", version: "0.1.3" });

  server.registerTool(
    "generate_image",
    {
      title: "Generate an image (with curation)",
      description:
        "Builds a full art-direction prompt, asks Instinct for the image, then acts as a strict art director: it sends the result back with the brief, gets a JSON verdict, and revises until it passes (default max 2 revisions, score 8/10). Set curate=false for a single shot. Over HTTP the call returns a job id immediately (wait defaults to false) — poll get_image with it; on stdio it blocks until done.",
      inputSchema: imageSchema,
    },
    async (args) => {
      try {
        const { job, promise } = await submit(args, "generate");
        if ((args.wait ?? defaultWait()) === false) return asText({ job: publicJob(job), hint: "Poll get_image with this job id." });
        const done = await promise;
        if (done.state !== "done") throw new Error(done.error ?? `job ended as ${done.state}`);
        return imageResult(done);
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    "edit_image",
    {
      title: "Edit an existing image",
      description:
        "Sends an image plus a concrete edit instruction (remove the logo, change the sky, put the product on a marble table). Keeps the same curation loop: the edited result is checked against the instruction before it is returned.",
      inputSchema: {
        image_path: z.string().describe("Local path of the image to edit"),
        instruction: z.string().min(3),
        must_include: z.array(z.string()).optional(),
        must_avoid: z.array(z.string()).optional(),
        curate: z.boolean().optional(),
        max_rounds: z.number().int().min(1).max(4).optional(),
        min_score: z.number().min(1).max(10).optional(),
        wait: z.boolean().optional().describe("Block until the job finishes. Default true on stdio, false on HTTP (returns a job id to poll with get_image)."),
      },
    },
    async (args) => {
      try {
        if (!existsSync(args.image_path)) throw new Error(`Image not found: ${args.image_path}`);
        const { job, promise } = await submit(
          {
            prompt: args.instruction,
            reference_paths: [args.image_path],
            must_include: args.must_include,
            must_avoid: args.must_avoid,
            curate: args.curate,
            max_rounds: args.max_rounds,
            min_score: args.min_score,
            extra: "This is an EDIT of the attached image. Keep everything else unchanged.",
          },
          "edit",
        );
        if ((args.wait ?? defaultWait()) === false) return asText({ job: publicJob(job), hint: "Poll get_image with this job id." });
        const done = await promise;
        if (done.state !== "done") throw new Error(done.error ?? done.state);
        return imageResult(done);
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    "image_recipe",
    {
      title: "Show the prompt built from parameters",
      description: "Dry-run: returns the exact prompt that would be sent, with no generation. Use it to tune a brief.",
      inputSchema: imageSchema,
    },
    async (args) => {
      const p = toParams(args, newToken());
      return asText({ prompt: imagePrompt(p), chars: imagePrompt(p).length });
    },
  );

  server.registerTool(
    "get_image",
    {
      title: "Get a generated image",
      description: "Returns final image path(s), the curation report and the job state.",
      inputSchema: { job_id: z.string() },
    },
    async ({ job_id }) => {
      const job = ctx.store.get(job_id);
      if (!job) return asText({ error: `No job ${job_id}` }, true);
      return imageResult(job);
    },
  );

  registerCommonTools(server, ctx, "instinct-image");
  return server;
}

interface Judgement {
  score: number;
  verdict: "pass" | "revise";
  matches: string[];
  issues: string[];
  fix_prompt: string;
  text_check?: string;
}

async function submit(args: Record<string, unknown>, mode: "generate" | "edit"): Promise<{ job: JobRecord; promise: Promise<JobRecord> }> {
  const token = newToken();
  const params = toParams(args, token);
  const prompt = imagePrompt(params);
  const curate = args.curate !== false;
  const maxRounds = (args.max_rounds as number | undefined) ?? 2;
  const minScore = (args.min_score as number | undefined) ?? 8;

  const job = ctx.runner.create("image", {
    mode,
    prompt: params.prompt,
    aspect: params.aspect,
    style: params.style,
    purpose: params.purpose,
    curate,
    maxRounds,
    minScore,
    token,
  });

  const promise = ctx.runner.run(job, {
    kind: "image",
    params: job.params,
    prompt,
    token,
    files: params.referencePaths?.slice(0, 1),
    extraFiles: params.referencePaths?.slice(1),
    select: (m) => m.kind === "image" || (m.kind === "document" && !!m.fileName && /\.(png|jpe?g|webp)$/i.test(m.fileName)),
    finalize: async (c) => {
      let image = pickImage(c.downloads);
      if (!image) throw new Error("Instinct returned no image");
      const outDir = join(String(ctx.config.paths.outDir), c.job.id);
      mkdirSync(outDir, { recursive: true });
      const rounds: Array<{ round: number; path: string; judgement?: Judgement; local: Record<string, unknown> }> = [];
      const issuesHistory: string[] = [];

      let finalPath = saveRound(image.path, outDir, 0);
      let local = await localChecks(finalPath, params);
      rounds.push({ round: 0, path: finalPath, local });

      if (curate) {
        for (let round = 1; round <= maxRounds; round++) {
          const judgePrompt = imageJudgePrompt({ token, brief: params, round, previousIssues: issuesHistory });
          const judged = await c.round(judgePrompt, [finalPath], (m) => m.kind === "text" || m.kind === "document");
          const verdictText = await readVerdict(judged);
          const judgement = parseJudgement(verdictText);
          rounds[rounds.length - 1].judgement = judgement;
          if (!judgement) {
            issuesHistory.push("Judge did not return valid JSON");
          } else if (judgement.verdict === "pass" && judgement.score >= minScore) {
            break;
          } else {
            issuesHistory.push(...judgement.issues);
          }
          if (round === maxRounds) break;

          const revision = [
            imagePrompt({ ...params, token }),
            ``,
            `REVISION PASS ${round + 1}. The art director rejected the previous image.`,
            judgement ? `Issues to fix: ${judgement.issues.join("; ")}` : `Fix: ${issuesHistory.join("; ")}`,
            judgement?.fix_prompt ? `Concrete fix: ${judgement.fix_prompt}` : "",
            `Attached is the rejected image. Produce a corrected version; keep what already worked.`,
            `Start every message with [[JOB:${token}]].`,
          ]
            .filter(Boolean)
            .join("\n");
          const revised = await c.round(revision, [finalPath], (m) => m.kind === "image" || (m.kind === "document" && !!m.fileName && /\.(png|jpe?g|webp)$/i.test(m.fileName)));
          const next = pickImage(revised.downloads);
          if (!next) {
            issuesHistory.push("Revision produced no image");
            break;
          }
          finalPath = saveRound(next.path, outDir, round);
          local = await localChecks(finalPath, params);
          rounds.push({ round, path: finalPath, local });
        }
      }

      const last = rounds[rounds.length - 1];
      const finalJudged = last.judgement;
      const notes: string[] = [];
      if (local.aspect_mismatch) notes.push(`Aspect ratio mismatch: asked ${params.aspect}, got ${local.aspect}.`);
      if (local.too_small) notes.push("Image is smaller than 512px on the long edge.");
      if (!curate) notes.push("Curation disabled: this image was not reviewed against the brief.");
      if (curate && (!finalJudged || finalJudged.verdict !== "pass" || finalJudged.score < minScore)) {
        notes.push(`Curation did not reach the bar (${finalJudged ? `score ${finalJudged.score}` : "no verdict"}). Review manually.`);
      }
      const report = renderReport(c.job, params, rounds, notes);
      const reportPath = join(outDir, "curation-report.md");
      writeFileSync(reportPath, report);
      return {
        artifacts: [finalPath, ...rounds.slice(0, -1).map((r) => r.path), reportPath],
        summary: `round ${last.round}, score ${finalJudged?.score ?? "n/a"}`,
        notes,
      };
    },
  });
  return { job, promise };
}

function pickImage(downloads: Array<{ message: { kind: string; fileName?: string }; path: string }>) {
  return downloads.filter((d) => d.message.kind === "image" || /\.(png|jpe?g|webp)$/i.test(d.path)).pop();
}

function saveRound(src: string, outDir: string, round: number): string {
  const name = round === 0 ? `image${extname(src) || ".png"}` : `image-round-${round}${extname(src) || ".png"}`;
  const dest = join(outDir, safeName(name));
  copyFileSync(src, dest);
  return dest;
}

async function localChecks(path: string, params: ImageParams): Promise<Record<string, unknown>> {
  const info = await imageInfo(path);
  const expected = params.aspect ? Number(params.aspect.split(":")[0]) / Number(params.aspect.split(":")[1]) : undefined;
  const aspect = info.width && info.height ? info.width / info.height : undefined;
  const aspect_mismatch = expected && aspect ? Math.abs(aspect - expected) / expected > 0.03 : false;
  return {
    width: info.width,
    height: info.height,
    aspect: aspect ? Math.round(aspect * 1000) / 1000 : undefined,
    aspect_mismatch,
    too_small: Math.max(info.width ?? 1, info.height ?? 1) < 512,
    bytes: info.bytes,
    sha256: info.sha256,
  };
}

async function readVerdict(round: { messages: Array<{ kind: string; text: string }>; downloads: Array<{ path: string }> }): Promise<string> {
  const texts = round.messages.filter((m) => m.text).map((m) => m.text);
  const doc = round.downloads.find((d) => /\.(md|txt|json)$/i.test(d.path));
  if (doc) texts.push(readFileSync(doc.path, "utf8"));
  return texts.join("\n");
}

function parseJudgement(text: string): Judgement | undefined {
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first === -1 || last <= first) return undefined;
  try {
    const j = JSON.parse(text.slice(first, last + 1));
    if (typeof j.score !== "number") return undefined;
    return {
      score: j.score,
      verdict: j.verdict === "pass" ? "pass" : "revise",
      matches: Array.isArray(j.matches) ? j.matches : [],
      issues: Array.isArray(j.issues) ? j.issues : [],
      fix_prompt: typeof j.fix_prompt === "string" ? j.fix_prompt : "",
      text_check: j.text_check,
    };
  } catch {
    return undefined;
  }
}

function toParams(args: Record<string, unknown>, token: string): ImageParams {
  const text = args.text_in_image as { text: string; placement?: string; font_style?: string } | undefined;
  return {
    token,
    prompt: String(args.prompt ?? ""),
    purpose: args.purpose as ImageParams["purpose"],
    style: args.style as string | undefined,
    medium: args.medium as string | undefined,
    composition: args.composition as string | undefined,
    camera: args.camera as string | undefined,
    lighting: args.lighting as string | undefined,
    mood: args.mood as string | undefined,
    palette: args.palette as string[] | undefined,
    background: args.background as string | undefined,
    aspect: args.aspect as ImageParams["aspect"],
    resolution: args.resolution as number | undefined,
    negative: args.negative as string | undefined,
    textInImage: text ? { text: text.text, placement: text.placement, fontStyle: text.font_style } : undefined,
    referencePaths: args.reference_paths as string[] | undefined,
    variations: args.variations as number | undefined,
    curate: args.curate !== false,
    maxRounds: (args.max_rounds as number | undefined) ?? 2,
    minScore: (args.min_score as number | undefined) ?? 8,
    mustInclude: args.must_include as string[] | undefined,
    mustAvoid: args.must_avoid as string[] | undefined,
    extra: args.extra as string | undefined,
  };
}

function imageResult(job: JobRecord) {
  return asText({
    job: publicJob(job),
    files: job.artifacts,
    notes: job.params.notes ?? [],
    summary: job.params.summary,
  });
}

function renderReport(job: JobRecord, p: ImageParams, rounds: Array<{ round: number; path: string; judgement?: Judgement; local: Record<string, unknown> }>, notes: string[]) {
  const lines = [
    "---",
    `job: ${job.id}`,
    "kind: image",
    `aspect: ${p.aspect ?? "auto"}`,
    `style: ${p.style ?? "auto"}`,
    `rounds: ${rounds.length}`,
    `created: ${new Date().toISOString()}`,
    "---",
    "",
    "## Brief",
    "",
    p.prompt,
    "",
    "## Checklist",
    "",
    ...[...(p.mustInclude ?? []).map((x) => `- must include: ${x}`), ...(p.mustAvoid ?? []).map((x) => `- must avoid: ${x}`)],
    "",
    "## Rounds",
    "",
  ];
  for (const r of rounds) {
    lines.push(`### Round ${r.round}`, "", `![round ${r.round}](${basename(r.path)})`, "");
    lines.push("```json", JSON.stringify({ local: r.local, judgement: r.judgement }, null, 2), "```", "");
  }
  if (notes.length) lines.push("## Notes", "", ...notes.map((n) => `- ${n}`), "");
  return lines.join("\n");
}

function asText(v: unknown, isError = false) {
  return { content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }], isError };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      `instinct-image — brief -> curated image\n\n` +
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
  const s = createImageServer(context);
  if (argv.includes("--doctor")) {
    const { doctor } = await import("instinct-mcp-core");
    const r = await doctor(config, { probe: argv.includes("--probe") });
    process.stdout.write(JSON.stringify(r, null, 2) + "\n");
    process.exit(r.ok ? 0 : 1);
  }
  const portArg = argv.indexOf("--port");
  await startServer(s, {
    name: "instinct-image",
    http: argv.includes("--http"),
    port: portArg >= 0 ? Number(argv[portArg + 1]) : undefined,
    makeServer: () => createImageServer(context),
  });
}

if (process.argv[1] && /index\.(js|ts)$/.test(process.argv[1])) {
  main().catch((err) => {
    process.stderr.write(String(err?.stack ?? err) + "\n");
    process.exit(1);
  });
}
