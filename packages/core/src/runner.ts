import { mkdirSync, rmSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import type { SuiteConfig } from "./config.js";
import { isTerminal, type JobStore } from "./store.js";
import type { Channel, ChannelMessage, JobRecord, JobState } from "./types.js";
import { createLogger } from "./logger.js";
import { newToken } from "./prompts.js";
import { pickForToken } from "./correlate.js";

export type ProgressFn = (job: JobRecord, note: string) => void | Promise<void>;

export interface JobSpec {
  kind: JobRecord["kind"];
  params: Record<string, unknown>;
  sourcePath?: string;
  /** Prompt text sent before the file. */
  prompt: string;
  /** Files sent after the prompt (first is the payload). */
  files?: string[];
  /** Extra files (reference images) sent alongside. */
  extraFiles?: string[];
  /** Caption for the payload file. */
  fileCaption?: string;
  /** Which peer attachment ends the job. */
  select: (m: ChannelMessage) => boolean;
  /** The same token embedded in the prompt; keeps prompt/file/job correlation consistent. */
  token?: string;
  /** Download + verify + finalize. Return artifact paths and a human summary. */
  finalize: (ctx: FinalizeContext) => Promise<FinalizeResult>;
  /** Optional pre-flight validation before sending. */
  validate?: () => Promise<void>;
}

export interface FinalizeContext {
  job: JobRecord;
  channel: Channel;
  config: SuiteConfig;
  messages: ChannelMessage[];
  /** Downloaded attachments, in arrival order. */
  downloads: Array<{ message: ChannelMessage; path: string }>;
  workDir: string;
  /** Send a follow-up to Instinct in the same job thread. */
  say: (text: string) => Promise<void>;
  /** Run another round of wait+download with a new prompt (curation loops). */
  round: (prompt: string, files: string[], select: (m: ChannelMessage) => boolean) => Promise<{ messages: ChannelMessage[]; downloads: Array<{ message: ChannelMessage; path: string }> }>;
}

export interface FinalizeResult {
  artifacts: string[];
  summary: string;
  notes?: string[];
}

export class JobRunner {
  private readonly logger = createLogger({ base: { component: "runner" } });
  private readonly active = new Map<string, AbortController>();
  private running = 0;
  private readonly queue: Array<() => void> = [];

  constructor(
    private readonly channel: Channel,
    private readonly store: JobStore,
    private readonly config: SuiteConfig,
  ) {}

  create(kind: JobRecord["kind"], params: Record<string, unknown>, source?: string): JobRecord {
    const id = `${kind.slice(0, 3)}-${newToken()}`;
    const job: JobRecord = {
      id,
      kind,
      state: "queued",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      channel: this.channel.id,
      chat: "",
      params,
      attempt: 0,
      maxAttempts: this.config.defaults.maxAttempts,
      artifacts: [],
      events: [],
      source,
    };
    return this.store.create(job);
  }

  async run(job: JobRecord, spec: JobSpec, onProgress?: ProgressFn): Promise<JobRecord> {
    const ac = new AbortController();
    this.active.set(job.id, ac);
    try {
      await this.acquire();
      return await this.execute(job, spec, ac.signal, onProgress);
    } catch (err) {
      if (ac.signal.aborted) {
        return this.store.transition(job, "cancelled", "cancelled by caller");
      }
      job.error = (err as Error).message;
      this.store.appendLedger({ level: "error", job: job.id, error: job.error });
      return this.store.transition(job, "failed", job.error.slice(0, 300));
    } finally {
      this.active.delete(job.id);
      this.release();
    }
  }

  cancel(jobId: string): boolean {
    const ac = this.active.get(jobId);
    if (ac) ac.abort();
    const job = this.store.get(jobId);
    if (job && !isTerminal(job.state)) {
      this.store.transition(job, "cancelled", "cancelled by caller");
      return true;
    }
    return Boolean(ac);
  }

  private async execute(job: JobRecord, spec: JobSpec, signal: AbortSignal, onProgress?: ProgressFn): Promise<JobRecord> {
    const chat = await this.channel.chat();
    job.chat = chat.id;
    const token = spec.token ?? newToken();
    job.token = token;
    job.prompt = spec.prompt;
    job.attempt += 1;
    job.params = { ...job.params, token };
    const workDir = join(this.config.paths.dataDir as string, "work", job.id);
    const outDir = join(this.config.paths.outDir as string, job.id);
    mkdirSync(workDir, { recursive: true });
    mkdirSync(outDir, { recursive: true });

    const progress = async (state: JobState, note: string) => {
      this.store.transition(job, state, note);
      try {
        await onProgress?.(job, note);
      } catch {}
    };

    if (spec.validate) await spec.validate();
    await progress("sending", "sending prompt to Instinct");
    const baseline = await this.channel.latestMessageId(chat);

    const caption = (spec.fileCaption ?? `[[JOB:${token}]]`).slice(0, this.channel.capabilities.captionLimit);
    // Long prompts go as a text message first; the file caption stays short.
    await this.channel.sendText(chat, spec.prompt);
    const files = [...(spec.files ?? []), ...(spec.extraFiles ?? [])];
    for (const f of files) {
      await this.channel.sendFile(chat, f, files.indexOf(f) === 0 ? caption : `[[JOB:${token}]] extra`);
    }

    await progress("waiting", "waiting for Instinct's reply");
    const ownIds = await this.collectOwnIds(chat, baseline);
    const msgs = await this.channel.waitForReply(chat, {
      afterId: baseline,
      timeoutMs: this.config.defaults.timeoutMs,
      settleMs: this.config.defaults.settleMs,
      minWaitMs: this.config.defaults.minWaitMs,
      token,
      replyTo: ownIds,
      signal,
      pollMs: this.config.defaults.pollMs,
      onMessage: (m) => {
        void progress("waiting", `message from Instinct: ${m.kind}${m.fileName ? ` ${m.fileName}` : ""}`);
      },
    });
    if (signal.aborted) return this.store.transition(job, "cancelled", "cancelled by caller");

    // Both jobs in one chat see both artifacts; trust the one named after our
    // token when Instinct provides that, otherwise keep everything.
    const candidates = pickForToken(msgs.filter(spec.select), token);
    await progress("downloading", candidates.length ? `downloading ${candidates.length} attachment(s)` : "no attachment yet");
    const downloads: Array<{ message: ChannelMessage; path: string }> = [];
    for (const m of candidates) {
      try {
        const path = await this.channel.download(chat, m, join(workDir, "downloads"));
        downloads.push({ message: m, path });
      } catch (err) {
        this.logger.warn("download failed", { job: job.id, message: m.id, error: (err as Error).message });
      }
    }

    await progress("processing", "building the deliverable");
    const ctx: FinalizeContext = {
      job,
      channel: this.channel,
      config: this.config,
      messages: msgs,
      downloads,
      workDir,
      say: async (text: string) => {
        await this.channel.sendText(chat, text.includes(`[[JOB:${token}]]`) ? text : `[[JOB:${token}]] ${text}`);
      },
      round: async (prompt, roundFiles, select) => {
        const base = await this.channel.latestMessageId(chat);
        await this.channel.sendText(chat, prompt);
        for (const f of roundFiles) await this.channel.sendFile(chat, f, `[[JOB:${token}]]`);
        const own = await this.collectOwnIds(chat, base);
        const roundMsgs = await this.channel.waitForReply(chat, {
          afterId: base,
          timeoutMs: this.config.defaults.timeoutMs,
          settleMs: this.config.defaults.settleMs,
          minWaitMs: this.config.defaults.minWaitMs,
          token,
          replyTo: own,
          signal,
          pollMs: this.config.defaults.pollMs,
        });
        const picked = pickForToken(roundMsgs.filter(select), token);
        const dl: Array<{ message: ChannelMessage; path: string }> = [];
        for (const m of picked) {
          try {
            dl.push({ message: m, path: await this.channel.download(chat, m, join(workDir, `round-${Date.now()}`)) });
          } catch {}
        }
        return { messages: roundMsgs, downloads: dl };
      },
    };

    let result: FinalizeResult;
    try {
      result = await spec.finalize(ctx);
    } catch (err) {
      // One retry with an explicit nudge, reusing the same token.
      if (job.attempt < job.maxAttempts) {
        await progress("waiting", "no usable artifact; asking Instinct to resend");
        const base = await this.channel.latestMessageId(chat);
        await this.channel.sendText(chat, `[[JOB:${token}]] The previous reply was missing or unreadable (${(err as Error).message.slice(0, 200)}). Please resend the finished deliverable now, using the same job tag.`);
        const own = await this.collectOwnIds(chat, base);
        const again = await this.channel.waitForReply(chat, {
          afterId: base,
          timeoutMs: this.config.defaults.retryTimeoutMs,
          settleMs: this.config.defaults.settleMs,
          minWaitMs: this.config.defaults.minWaitMs,
          token,
          replyTo: own,
          signal,
          pollMs: this.config.defaults.pollMs,
        });
        const picked = pickForToken(again.filter(spec.select), token);
        const dl: Array<{ message: ChannelMessage; path: string }> = [];
        for (const m of picked) {
          try {
            dl.push({ message: m, path: await this.channel.download(chat, m, join(workDir, "retry")) });
          } catch {}
        }
        result = await spec.finalize({ ...ctx, messages: again, downloads: dl });
      } else {
        throw err;
      }
    }

    job.artifacts = result.artifacts;
    job.params = { ...job.params, summary: result.summary, notes: result.notes ?? [] };
    const final = this.store.transition(job, "done", result.summary.slice(0, 300));
    this.store.appendLedger({ level: "info", job: job.id, kind: job.kind, artifacts: result.artifacts, summary: result.summary });
    try {
      // Only delete files this suite downloaded for the job. Never delete a
      // user-supplied source path (that is their original recording).
      const workRoot = join(String(this.config.paths.dataDir), "work");
      if (this.config.defaults.deleteSourceAfterJob && job.source && isInside(job.source, workRoot)) {
        rmSync(job.source, { force: true });
      }
    } catch {}
    return final;
  }

  /**
   * Find the ids of the messages WE just sent (prompt + payload file). Telegram
   * replies with reply_to pointing at one of them, which gives exact per-job
   * correlation even when several jobs share one chat.
   */
  private async collectOwnIds(chat: Awaited<ReturnType<Channel["chat"]>>, baseline?: string): Promise<string[]> {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const rows = await this.channel.listMessages(chat, { afterId: baseline, limit: 20 });
        const mine = rows.filter((m) => m.from === "me").map((m) => m.id);
        if (mine.length) return mine;
      } catch {}
      await new Promise((r) => setTimeout(r, 400));
    }
    return [];
  }

  private acquire(): Promise<void> {
    if (this.running < this.config.defaults.maxConcurrent) {
      this.running += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.queue.push(resolve));
  }

  private release(): void {
    this.running = Math.max(0, this.running - 1);
    const next = this.queue.shift();
    if (next) {
      this.running += 1;
      next();
    }
  }

  /** Expose the same runner for a round inside finalize (used by curation). */
  get limits() {
    return { maxConcurrent: this.config.defaults.maxConcurrent };
  }
}

/** True when `child` is the same path as `parent` or lives inside it. */
function isInside(child: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== "" && !rel.startsWith("..") && !rel.includes(`..${"/"}`);
}
