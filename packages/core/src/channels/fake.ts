import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Channel, ChannelCapabilities, ChannelMessage, ChatInfo, ListOptions, SendResult, WaitOptions } from "../types.js";

export type FakeBehavior = "transcript" | "voice" | "image" | "image_then_fix" | "silent" | "error_then_ok" | "chatty";

export interface FakeOptions {
  behavior?: FakeBehavior;
  /** Artificial delay between messages, in ms (default 20). */
  delayMs?: number;
  /** Directory where fixtures are written. */
  workDir: string;
}

/**
 * Deterministic in-memory channel used by unit/contract tests and the offline
 * demo. It mimics the parts of Instinct we depend on: token echo, a short chat
 * line, then one attachment as a document/voice/image.
 */
export class FakeChannel implements Channel {
  readonly id = "fake";
  readonly capabilities: ChannelCapabilities = {
    documents: true,
    voiceNotes: true,
    images: true,
    maxFileBytes: 2 * 1024 * 1024 * 1024,
    captionLimit: 1024,
    platform: "fake",
  };
  private messages: ChannelMessage[] = [];
  private seq = 1000;
  private queue: Array<{ at: number; m: Omit<ChannelMessage, "id"> }> = [];
  private behavior: FakeBehavior;
  private delayMs: number;
  private workDir: string;
  private attempt = 0;
  private judgeCount = 0;

  constructor(opts: FakeOptions) {
    this.behavior = opts.behavior ?? "transcript";
    this.delayMs = opts.delayMs ?? 20;
    this.workDir = opts.workDir;
    mkdirSync(this.workDir, { recursive: true });
  }

  async chat(): Promise<ChatInfo> {
    return { id: "fake-instinct", name: "Instinct", kind: "user" };
  }

  async health() {
    return { ok: true, detail: "fake channel" };
  }

  async sendText(_chat: ChatInfo, text: string): Promise<SendResult> {
    const id = String(++this.seq);
    this.messages.push({ id, from: "me", kind: "text", text, date: new Date().toISOString() });
    this.schedule(text, id);
    return { messageId: id, sentAt: new Date().toISOString() };
  }

  async sendFile(_chat: ChatInfo, filePath: string, caption: string): Promise<SendResult> {
    const id = String(++this.seq);
    this.messages.push({ id, from: "me", kind: "document", text: caption, fileName: filePath.split("/").pop(), date: new Date().toISOString() });
    return { messageId: id, sentAt: new Date().toISOString() };
  }

  async latestMessageId(): Promise<string | undefined> {
    return this.messages[this.messages.length - 1]?.id;
  }

  async listMessages(_chat: ChatInfo, opts: ListOptions = {}): Promise<ChannelMessage[]> {
    const now = Date.now();
    for (const q of this.queue.filter((x) => x.at <= now)) {
      this.messages.push({ ...q.m, id: String(++this.seq) });
    }
    this.queue = this.queue.filter((x) => x.at > now);
    let out = this.messages;
    if (opts.afterId) {
      const idx = out.findIndex((m) => m.id === opts.afterId);
      out = idx >= 0 ? out.slice(idx + 1) : out;
    }
    if (opts.peerOnly) out = out.filter((m) => m.from === "peer");
    return out.slice(-(opts.limit ?? 50));
  }

  async download(_chat: ChatInfo, message: ChannelMessage, destDir: string): Promise<string> {
    mkdirSync(destDir, { recursive: true });
    const src = ((message.raw as any)?.path ?? (message as any).path) as string;
    const target = join(destDir, message.fileName ?? `file-${message.id}`);
    copyFileSync(src, target);
    return target;
  }

  async waitForReply(_chat: ChatInfo, opts: WaitOptions): Promise<ChannelMessage[]> {
    const started = Date.now();
    const collected: ChannelMessage[] = [];
    const minWait = opts.minWaitMs ?? 0;
    let last = Date.now();
    while (Date.now() - started < opts.timeoutMs) {
      const batch = await this.listMessages(_chat, { afterId: opts.afterId, peerOnly: true });
      for (const m of batch) {
        if (collected.some((c) => c.id === m.id)) continue;
        collected.push(m);
        opts.onMessage?.(m);
        last = Date.now();
      }
      if (collected.length && Date.now() - started >= minWait && Date.now() - last >= opts.settleMs) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    return collected;
  }

  private schedule(prompt: string, replyTo: string) {
    const token = prompt.match(/\[\[JOB:([a-z0-9]+)\]\]/)?.[1] ?? "nojob";
    const tag = `[[JOB:${token}]]`;
    const push = (m: Omit<ChannelMessage, "id">, delay: number) => this.queue.push({ at: Date.now() + delay, m: { ...m, replyTo } });
    const attachment = (kind: "document" | "voice" | "image", name: string, path: string) => ({ from: "peer" as const, kind, fileName: name, text: tag, path });

    if (this.behavior === "silent") return;

    // Curation: the judge prompt and the revision prompt.
    if (/strict art director/i.test(prompt)) {
      this.judgeCount += 1;
      const pass = this.behavior === "image" || this.judgeCount > 1;
      const verdict = {
        score: pass ? 9 : 6,
        verdict: pass ? "pass" : "revise",
        matches: pass ? ["subject", "palette"] : ["subject"],
        issues: pass ? [] : ["text is misspelled", "background is too busy"],
        fix_prompt: pass ? "" : "Correct the headline spelling and simplify the background",
        text_check: pass ? "ok" : "wrong",
      };
      push({ from: "peer", kind: "text", text: `${tag} ${JSON.stringify(verdict)}` }, this.delayMs);
      return;
    }

    if (/REVISION PASS/i.test(prompt)) {
      push({ from: "peer", kind: "text", text: `${tag} Fixed.` }, this.delayMs);
      push(attachment("image", `${token}-v2.png`, this.fixtureImage(true)), this.delayMs * 2);
      return;
    }

    if (this.behavior === "error_then_ok" && this.attempt++ === 0) {
      push({ from: "peer", kind: "text", text: `${tag} I could not read that file. Please resend.` }, this.delayMs);
      return;
    }

    if (this.behavior === "voice") {
      push({ from: "peer", kind: "text", text: `${tag} Here is the take.` }, this.delayMs);
      push(attachment("voice", `${token}.ogg`, this.fixtureAudio()), this.delayMs * 2);
      return;
    }

    if (this.behavior === "image" || this.behavior === "image_then_fix") {
      const good = this.behavior === "image" || this.attempt++ > 0;
      push({ from: "peer", kind: "text", text: `${tag} ${good ? "Done." : "First draft."}` }, this.delayMs);
      push(attachment("image", `${token}${good ? "" : "-v1"}.png`, this.fixtureImage(good)), this.delayMs * 2);
      return;
    }

    const doc = join(this.workDir, `${token}.md`);
    writeFileSync(
      doc,
      [
        "---",
        `job: ${token}`,
        "mode: clean",
        "language: ar-EG",
        "source: fixture.m4a",
        "duration: 00:42",
        "confidence: high",
        "---",
        "",
        "# نص التسجيل",
        "",
        "دي تجربة تجريبية للنص المفرّغ. الكلام هنا بيتأكد إن الملف اتبني بشكل صحيح.",
        "",
        "## ملاحظات",
        "- نقطة أولى",
        "- نقطة تانية",
      ].join("\n"),
    );
    push({ from: "peer", kind: "text", text: `${tag} Transcript ready.` }, this.delayMs);
    push(attachment("document", `${token}.md`, doc), this.delayMs * 2);
  }

  private fixtureAudio(): string {
    const p = join(this.workDir, "fixture.ogg");
    writeFileSync(p, Buffer.from("T2dnUwACAAAAAAAAAAA=", "base64"));
    return p;
  }

  private fixtureImage(good: boolean): string {
    const p = join(this.workDir, good ? "fixture-good.png" : "fixture-bad.png");
    // 1x1 transparent PNG; the curation test reads dimensions from the name instead.
    writeFileSync(p, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
    return p;
  }
}
