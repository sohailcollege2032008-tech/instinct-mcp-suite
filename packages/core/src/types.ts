/** Normalized message shape every channel adapter must produce. */
export type MessageKind = "text" | "document" | "voice" | "audio" | "image" | "video" | "other";

export interface ChannelMessage {
  /** Stable id from the underlying platform. */
  id: string;
  /** Who sent it, from the point of view of the account we drive. */
  from: "peer" | "me" | "system";
  kind: MessageKind;
  text: string;
  /** Present for documents and media. */
  fileName?: string;
  mime?: string;
  /** Seconds, when the platform reports it. */
  durationSec?: number;
  /** ISO timestamp when available. */
  date?: string;
  /** Reply-to message id when the platform exposes it. */
  replyTo?: string;
  /** Raw platform payload, for debugging and evals. */
  raw?: unknown;
}

export interface ChatInfo {
  id: string;
  name?: string;
  kind?: "user" | "group" | "channel" | "unknown";
}

export interface SendResult {
  messageId?: string;
  /** What we actually sent, for the ledger. */
  sentAt: string;
}

export interface ChannelCapabilities {
  /** Can send arbitrary files as documents. */
  documents: boolean;
  /** Can send audio as a native voice note. */
  voiceNotes: boolean;
  images: boolean;
  /** Bytes. */
  maxFileBytes: number;
  /** Characters allowed on a media caption. */
  captionLimit: number;
  /** Platform name, for doctor output. */
  platform: string;
}

export interface ListOptions {
  /** Return only messages newer than this platform id. */
  afterId?: string;
  /** Hard cap, default 50. */
  limit?: number;
  /** Only messages from the peer. */
  peerOnly?: boolean;
}

export interface WaitOptions extends ListOptions {
  /** Stop after this many ms even if nothing settled. */
  timeoutMs: number;
  /** Treat the reply as finished after this much silence. */
  settleMs: number;
  /** Minimum wait before settling is allowed (gives Instinct time to start). */
  minWaitMs?: number;
  /** Called on every new message (for progress reporting). */
  onMessage?: (m: ChannelMessage) => void;
  /** Optional correlation token; adapters that support search may use it. */
  token?: string;
  /**
   * Ids of the messages we sent for this job. When the platform exposes replies
   * (Telegram reply_to), only peer messages replying to one of these are kept.
   * This is what makes several parallel jobs in one chat safe.
   */
  replyTo?: string[];
  /** Delay between polls. */
  pollMs?: number;
  signal?: AbortSignal;
}

/**
 * A channel is one messaging account (Telegram user account, WhatsApp linked
 * device) plus the chat we talk to Instinct in.
 */
export interface Channel {
  readonly id: string;
  readonly capabilities: ChannelCapabilities;
  chat(): Promise<ChatInfo>;
  health(): Promise<{ ok: boolean; detail: string }>;
  sendFile(chat: ChatInfo, filePath: string, caption: string): Promise<SendResult>;
  sendText(chat: ChatInfo, text: string): Promise<SendResult>;
  latestMessageId(chat: ChatInfo): Promise<string | undefined>;
  listMessages(chat: ChatInfo, opts?: ListOptions): Promise<ChannelMessage[]>;
  /** Download one message's attachment into destDir; returns the local path. */
  download(chat: ChatInfo, message: ChannelMessage, destDir: string): Promise<string>;
  waitForReply(chat: ChatInfo, opts: WaitOptions): Promise<ChannelMessage[]>;
  close?(): Promise<void>;
}

export type JobState =
  | "queued"
  | "sending"
  | "waiting"
  | "downloading"
  | "processing"
  | "done"
  | "failed"
  | "cancelled"
  | "timeout"
  /**
   * The process that owned this job exited before the job finished (an MCP
   * host restart, a crash, a `wait:false` job outliving its server). The
   * artifact may well be sitting in the chat — this state exists so callers
   * are told the truth instead of polling "waiting" forever.
   */
  | "interrupted";

export interface JobRecord {
  id: string;
  kind: "transcription" | "voice" | "image" | "curation";
  state: JobState;
  createdAt: string;
  updatedAt: string;
  channel: string;
  chat: string;
  params: Record<string, unknown>;
  /** Prompt actually sent to Instinct. */
  prompt?: string;
  /** Correlation token embedded in the prompt. */
  token?: string;
  attempt: number;
  maxAttempts: number;
  /** pid of the process driving this job, so a restart can tell orphans apart. */
  ownerPid?: number;
  error?: string;
  /** Output artifacts, absolute paths on this machine. */
  artifacts: string[];
  /** Free-form progress trail. */
  events: Array<{ at: string; state: JobState; note?: string }>;
  startedAt?: string;
  finishedAt?: string;
  /** Original source, when the job has one. */
  source?: string;
}
