import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mkdirSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { TransportConfig } from "../config.js";
import type { Channel, ChannelCapabilities, ChannelMessage, ChatInfo, ListOptions, MessageKind, SendResult, WaitOptions } from "../types.js";
import { safeName } from "../media.js";
import { createLogger } from "../logger.js";
import { keepForReplyTo, keepForToken } from "../correlate.js";

interface McpToolResult {
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
  structuredContent?: unknown;
}

export abstract class McpChannel implements Channel {
  abstract readonly id: string;
  abstract readonly capabilities: ChannelCapabilities;
  protected client: Client;
  protected connected = false;
  /** In-flight connect, shared by every caller that arrives while it runs. */
  private connectPromise?: Promise<void>;
  protected logger = createLogger({ base: { component: "channel" } });
  protected chatCache?: ChatInfo;

  constructor(
    protected readonly transport: TransportConfig,
    protected readonly opts: { chat?: string; chatName: string; account?: string; platform: "telegram" | "whatsapp" },
  ) {
    this.client = new Client({ name: `instinct-${opts.platform}-channel`, version: "0.1.0" }, { capabilities: {} });
  }

  /**
   * Connect once, even when several jobs ask at the same moment.
   *
   * The check-then-await below is a race: with two jobs in flight both see
   * `connected === false`, both call `client.connect`, and the second one dies
   * with "Already connected to a transport" — observed in the concurrency eval
   * as one job failing before it sent anything. Sharing one promise fixes it,
   * and a failed attempt rebuilds the client so the next job can retry.
   */
  protected async connect(): Promise<void> {
    if (this.connected) return;
    if (!this.connectPromise) {
      this.connectPromise = this.doConnect()
        .catch(async (err) => {
          try {
            await this.client.close();
          } catch {}
          this.client = this.newClient();
          this.connected = false;
          throw err;
        })
        .finally(() => {
          this.connectPromise = undefined;
        });
    }
    return this.connectPromise;
  }

  private newClient(): Client {
    return new Client({ name: `instinct-${this.opts.platform}-channel`, version: "0.1.0" }, { capabilities: {} });
  }

  private async doConnect(): Promise<void> {
    if (this.transport.type === "http") {
      const url = new URL(this.transport.url);
      const headers: Record<string, string> = { ...(this.transport.headers ?? {}) };
      if (this.transport.token) headers.Authorization = `Bearer ${this.transport.token}`;
      await this.client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
    } else if (this.transport.type === "stdio") {
      await this.client.connect(
        new StdioClientTransport({
          command: this.transport.command,
          args: this.transport.args,
          env: { ...process.env, ...(this.transport.env ?? {}) } as Record<string, string>,
          stderr: "pipe",
        }),
      );
    } else {
      throw new Error("The fake transport cannot be used by McpChannel");
    }
    this.connected = true;
  }

  protected async call(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    await this.connect();
    const res = (await this.client.callTool({ name, arguments: args })) as McpToolResult;
    if (res.isError) throw new Error(`${this.id}.${name} failed: ${textOf(res)}`);
    return res;
  }

  protected toolAccount(): Record<string, unknown> {
    return this.opts.account ? { account: this.opts.account } : {};
  }

  abstract chat(): Promise<ChatInfo>;
  abstract sendFile(chat: ChatInfo, filePath: string, caption: string): Promise<SendResult>;
  abstract sendText(chat: ChatInfo, text: string): Promise<SendResult>;
  abstract latestMessageId(chat: ChatInfo): Promise<string | undefined>;
  abstract listMessages(chat: ChatInfo, opts?: ListOptions): Promise<ChannelMessage[]>;
  abstract download(chat: ChatInfo, message: ChannelMessage, destDir: string): Promise<string>;

  async waitForReply(chat: ChatInfo, opts: WaitOptions): Promise<ChannelMessage[]> {
    const started = Date.now();
    const minWait = opts.minWaitMs ?? 3_000;
    let lastActivity = Date.now();
    let cursor = opts.afterId;
    const collected: ChannelMessage[] = [];
    let lastCount = 0;

    while (Date.now() - started < opts.timeoutMs) {
      if (opts.signal?.aborted) break;
      const batch = await this.listMessages(chat, { afterId: cursor, limit: opts.limit ?? 50, peerOnly: true });
      const fresh = batch.filter((m) => m.from === "peer");
      if (fresh.length) {
        for (const m of fresh) {
          if (collected.some((c) => c.id === m.id)) continue;
          collected.push(m);
          opts.onMessage?.(m);
        }
        lastActivity = Date.now();
        cursor = fresh[fresh.length - 1].id;
      }
      if (opts.token) {
        // Keep token-tagged messages plus bare attachments: the artifact itself
        // carries no text, so filtering strictly by token threw away the file.
        const kept = keepForToken(collected, opts.token);
        if (kept.length !== collected.length) collected.splice(0, collected.length, ...kept);
      }
      const elapsed = Date.now() - started;
      const quiet = Date.now() - lastActivity;
      const hasSomething = collected.length > 0;
      if (hasSomething && elapsed >= minWait && quiet >= opts.settleMs) break;
      // Keep the API friendly: do not hammer a local MCP server faster than pollMs.
      await sleep(opts.pollMs ?? 2_000);
    }
    // Correlate with reply_to, but only where the platform actually provides it.
    // Telegram attaches reply_to to text replies while its *documents* (the
    // actual deliverable) frequently arrive with reply_to = null, so a hard
    // "must reply to one of my ids" filter throws the artifact away. We only
    // drop messages that provably belong to someone else; unthreaded ones stay.
    return keepForReplyTo(collected, opts.replyTo);
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    try {
      await this.connect();
      const tools = await this.client.listTools();
      return { ok: true, detail: `${tools.tools.length} tools available from the channel MCP` };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }

  async close(): Promise<void> {
    try {
      await this.client.close();
    } catch {}
    this.connected = false;
    this.connectPromise = undefined;
  }

  protected resolveChatFrom(list: ChatInfo[]): ChatInfo {
    if (this.opts.chat) {
      const exact = list.find((c) => c.id === this.opts.chat || c.name?.toLowerCase() === this.opts.chat?.toLowerCase());
      if (exact) return exact;
      return { id: this.opts.chat, name: this.opts.chatName };
    }
    const byName = list.find((c) => (c.name ?? "").toLowerCase().includes(this.opts.chatName.toLowerCase()));
    if (!byName) throw new Error(`Could not find a chat named "${this.opts.chatName}". Run the doctor tool, or set channel.chat explicitly.`);
    return byName;
  }

  protected async cachedChat(value: ChatInfo): Promise<ChatInfo> {
    this.chatCache = value;
    return value;
  }
}

function textOf(res: McpToolResult): string {
  return (res.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("\n");
}

function parseLooseJson(text: string): unknown {
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first === -1 || last <= first) return undefined;
  try {
    return JSON.parse(text.slice(first, last + 1));
  } catch {
    return undefined;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/* --------------------------------------------------------------- telegram */

export class TelegramChannel extends McpChannel {
  readonly id = "telegram";
  readonly capabilities: ChannelCapabilities = {
    documents: true,
    voiceNotes: true,
    images: true,
    maxFileBytes: 1_900 * 1024 * 1024,
    captionLimit: 1024,
    platform: "telegram",
  };

  async chat(): Promise<ChatInfo> {
    if (this.chatCache) return this.chatCache;
    const res = await this.call("list_chats", { limit: 300, ...this.toolAccount() });
    const blocks = parseAccountBlocks(textOf(res));
    const chosen = this.opts.account ? blocks.find((b) => b.account === this.opts.account) : undefined;
    const rows = (chosen ?? blocks[0])?.rows ?? [];
    const list: ChatInfo[] = rows.map((c: any) => ({
      id: String(c.chat_id ?? c.id),
      name: c.name ?? c.title,
      kind: c.type === "User" ? "user" : c.type === "Group" || c.type === "Supergroup" ? "group" : c.type === "Channel" ? "channel" : "unknown",
    }));
    return this.cachedChat(this.resolveChatFrom(list));
  }

  async sendText(chat: ChatInfo, text: string): Promise<SendResult> {
    const res = await this.call("send_message", { chat_id: chat.id, message: text, ...this.toolAccount() });
    return { messageId: extractMessageId(textOf(res)), sentAt: new Date().toISOString() };
  }

  async sendFile(chat: ChatInfo, filePath: string, caption: string): Promise<SendResult> {
    const res = await this.call("send_file", { chat_id: chat.id, file_path: filePath, caption, ...this.toolAccount() });
    return { messageId: extractMessageId(textOf(res)), sentAt: new Date().toISOString() };
  }

  async latestMessageId(chat: ChatInfo): Promise<string | undefined> {
    const msgs = await this.listMessages(chat, { limit: 1 });
    return msgs[0]?.id;
  }

  async listMessages(chat: ChatInfo, opts: ListOptions = {}): Promise<ChannelMessage[]> {
    const limit = Math.max(opts.limit ?? 20, opts.afterId ? 20 : 1);
    const res = await this.call("list_messages", { chat_id: chat.id, limit, ...this.toolAccount() });
    const text = textOf(res);
    const blocks = parseAccountBlocks(text);
    const chosen = this.opts.account ? blocks.find((b) => b.account === this.opts.account) : undefined;
    const rows: any[] = (chosen ?? blocks[0])?.rows ?? [];
    const peer = this.opts.chatName.toLowerCase();
    const messages: ChannelMessage[] = rows
      .map((r) => {
        const sender = String(r.sender ?? "");
        const media = typeof r.media === "string" ? r.media : undefined;
        const kind = kindOfTelegram(media);
        return {
          id: String(r.id),
          from: sender.toLowerCase().includes(peer) || sender.toLowerCase().includes("instinct") ? "peer" : "me",
          kind,
          text: String(r.text ?? ""),
          fileName: fileNameOf(media),
          durationSec: typeof r.duration === "number" ? r.duration : undefined,
          date: r.date,
          replyTo: r.reply_to !== undefined ? String(r.reply_to) : undefined,
          raw: r,
        } satisfies ChannelMessage;
      })
      .sort((a, b) => Number(a.id) - Number(b.id));
    let out = messages;
    if (opts.afterId) out = out.filter((m) => Number(m.id) > Number(opts.afterId));
    if (opts.peerOnly) out = out.filter((m) => m.from === "peer");
    return out;
  }

  async download(chat: ChatInfo, message: ChannelMessage, destDir: string): Promise<string> {
    mkdirSync(destDir, { recursive: true });
    const target = join(destDir, `${message.id}-${safeName(message.fileName ?? `media-${message.id}`)}`);
    const res = await this.call("download_media", { chat_id: chat.id, message_id: Number(message.id), file_path: target, ...this.toolAccount() });
    const text = textOf(res);
    const parsed = (res.structuredContent ?? parseLooseJson(text)) as any;
    const candidates = [parsed?.path, parsed?.file_path, parsed?.result, text.trim()].filter((x) => typeof x === "string") as string[];
    for (const c of candidates) {
      if (existsSync(c) && statSync(c).isFile()) return c;
    }
    // Fall back to the newest file in destDir.
    const files = existsSync(destDir) ? readdirSync(destDir).map((f) => join(destDir, f)) : [];
    files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    if (files[0]) return files[0];
    throw new Error(`Telegram download did not produce a file: ${text.slice(0, 300)}`);
  }
}

export function parseAccountBlocks(text: string): Array<{ account?: string; rows: any[] }> {
  const blocks: Array<{ account?: string; rows: any[] }> = [];
  const parts = text.split(/^\[([^\]]+)\]\s*$/m);
  if (parts.length === 1) {
    const j = parseLooseJson(text) as any;
    const rows = Array.isArray(j) ? j : j?.results ?? j?.chats ?? [];
    if (rows.length) blocks.push({ rows });
    return blocks;
  }
  // parts = [before, label, body, label, body, ...]
  for (let i = 1; i < parts.length; i += 2) {
    const account = parts[i];
    const body = parts[i + 1] ?? "";
    const j = parseLooseJson(body) as any;
    const rows = Array.isArray(j) ? j : j?.results ?? j?.chats ?? [];
    if (rows.length) blocks.push({ account, rows });
  }
  return blocks;
}

function extractMessageId(text: string): string | undefined {
  const j = parseLooseJson(text) as any;
  if (j?.message_id !== undefined) return String(j.message_id);
  if (j?.id !== undefined) return String(j.id);
  const m = text.match(/(?:message_id|id)[^0-9]{0,6}(\d{2,})/i);
  return m?.[1];
}

function kindOfTelegram(media?: string): MessageKind {
  if (!media) return "text";
  if (media.startsWith("document")) return "document";
  if (media === "voice") return "voice";
  if (media === "audio") return "audio";
  if (media === "photo" || media.startsWith("photo:")) return "image";
  if (media.startsWith("video")) return "video";
  return "other";
}

function fileNameOf(media?: string): string | undefined {
  if (!media) return undefined;
  const m = media.match(/^(?:document|audio|video|photo):\s*(.+)$/);
  return m?.[1];
}

/* --------------------------------------------------------------- whatsapp */

export class WhatsAppChannel extends McpChannel {
  readonly id = "whatsapp";
  readonly capabilities: ChannelCapabilities = {
    documents: true,
    voiceNotes: true,
    images: true,
    maxFileBytes: 100 * 1024 * 1024,
    captionLimit: 1024,
    platform: "whatsapp",
  };

  async chat(): Promise<ChatInfo> {
    if (this.chatCache) return this.chatCache;
    const res = await this.call("list_chats", {});
    const parsed = parseLooseJson(textOf(res)) as any;
    const rows: any[] = Array.isArray(parsed) ? parsed : parsed?.results ?? parsed?.chats ?? [];
    const list: ChatInfo[] = rows.map((c) => ({
      id: String(c.jid ?? c.id),
      name: c.name ?? c.phone,
      kind: c.is_group ? "group" : "user",
    }));
    if (this.opts.chat) {
      const byId = list.find((c) => c.id === this.opts.chat);
      if (byId) return this.cachedChat(byId);
      return this.cachedChat({ id: this.opts.chat, name: this.opts.chatName });
    }
    return this.cachedChat(this.resolveChatFrom(list));
  }

  async sendText(chat: ChatInfo, text: string): Promise<SendResult> {
    const res = await this.call("send_message", { recipient: chat.id, message: text });
    return { messageId: extractWhatsAppId(textOf(res)), sentAt: new Date().toISOString() };
  }

  async sendFile(chat: ChatInfo, filePath: string, caption: string): Promise<SendResult> {
    const res = await this.call("send_file", { recipient: chat.id, media_path: filePath, caption });
    return { messageId: extractWhatsAppId(textOf(res)), sentAt: new Date().toISOString() };
  }

  async latestMessageId(chat: ChatInfo): Promise<string | undefined> {
    const msgs = await this.listMessages(chat, { limit: 1 });
    return msgs[0]?.id;
  }

  async listMessages(chat: ChatInfo, opts: ListOptions = {}): Promise<ChannelMessage[]> {
    const limit = opts.afterId ? Math.max(opts.limit ?? 50, 50) : opts.limit ?? 20;
    const res = await this.call("list_messages", {
      chat_jid: chat.id,
      limit,
      page: 0,
      include_context: false,
    });
    return parseWhatsAppLines(textOf(res), opts);
  }

  async download(chat: ChatInfo, message: ChannelMessage, destDir: string): Promise<string> {
    mkdirSync(destDir, { recursive: true });
    let res: McpToolResult;
    try {
      res = await this.call("download_media", { chat_jid: chat.id, message_id: message.id });
    } catch (err) {
      // Some bridge builds answer ECONNREFUSED through the MCP wrapper; hit the
      // bridge REST API directly as a documented fallback.
      const bridge = process.env.WHATSAPP_BRIDGE_URL ?? "http://127.0.0.1:8090";
      const r = await fetch(`${bridge}/api/download`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message_id: message.id, chat_jid: chat.id }),
      });
      if (!r.ok) throw err;
      const j = (await r.json()) as any;
      if (j?.path && existsSync(j.path)) return j.path;
      throw err;
    }
    const text = textOf(res);
    const parsed = (res.structuredContent ?? parseLooseJson(text)) as any;
    const candidates = [parsed?.path, parsed?.file_path, parsed?.media_path, parsed?.result, text.trim()].filter((x) => typeof x === "string") as string[];
    for (const c of candidates) if (existsSync(c) && statSync(c).isFile()) return c;
    const files = existsSync(destDir) ? readdirSync(destDir).map((f) => join(destDir, f)) : [];
    files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    if (files[0]) return files[0];
    throw new Error(`WhatsApp download did not produce a file: ${text.slice(0, 300)}`);
  }
}

export function parseWhatsAppLines(raw: string, opts: ListOptions = {}): ChannelMessage[] {
  // Each message ends with "(id=..., chat=...)". Split on the next timestamped line.
  const chunks = raw.split(/\n(?=\[\d{4}-\d{2}-\d{2} )/g);
  const out: ChannelMessage[] = [];
  for (const chunk of chunks) {
    const head = chunk.match(/^\[([^\]]+)\] ([^|]+) \| ([^:]+):\s*([\s\S]*?)\s*\(id=([^,]+), chat=([^)]+)\)\s*$/);
    if (!head) continue;
    const [, date, , sender, bodyRaw, id] = head;
    const body = bodyRaw.replace(/\[reactions[^\]]*\]\s*/g, "").trim();
    const docName = body.match(/^\[document:\s*([^\]]+)\]/i)?.[1];
    const tag = body.match(/^\[(voice|audio|image|video|sticker|other:[^\]]+)\]/i)?.[1]?.toLowerCase();
    const kind: MessageKind = docName ? "document" : tag === "voice" ? "voice" : tag === "audio" ? "audio" : tag === "image" ? "image" : tag === "video" ? "video" : "text";
    out.push({
      id,
      from: /^me$/i.test(sender.trim()) ? "me" : "peer",
      kind,
      text: body.replace(/^\[[^\]]+\]\s*/, "").trim(),
      fileName: docName,
      date,
      raw: chunk,
    });
  }
  // The tool returns newest-first. Convert to chronological and apply afterId
  // by position (WhatsApp ids are not monotonic).
  let messages = [...out].reverse();
  if (opts.afterId) {
    const idx = messages.findIndex((m) => m.id === opts.afterId);
    if (idx >= 0) messages = messages.slice(idx + 1);
  }
  if (opts.peerOnly) messages = messages.filter((m) => m.from === "peer");
  return messages;
}

function extractWhatsAppId(text: string): string | undefined {
  const j = parseLooseJson(text) as any;
  const raw = j?.id ?? j?.message_id ?? j?.messageId;
  if (raw) return String(raw);
  const m = text.match(/\b([A-F0-9]{16,})\b/);
  return m?.[1];
}

export function createChannel(transport: TransportConfig, opts: { platform: "telegram" | "whatsapp" | "fake"; chat?: string; chatName: string; account?: string }): Channel {
  if (opts.platform === "telegram") return new TelegramChannel(transport, { chat: opts.chat, chatName: opts.chatName, account: opts.account, platform: "telegram" });
  if (opts.platform === "whatsapp") return new WhatsAppChannel(transport, { chat: opts.chat, chatName: opts.chatName, account: opts.account, platform: "whatsapp" });
  throw new Error("Use FakeChannel for the fake platform");
}
