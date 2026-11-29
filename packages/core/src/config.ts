import { z } from "zod";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

const transportSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("http"),
    url: z.string().url(),
    token: z.string().optional(),
    headers: z.record(z.string()).optional(),
  }),
  z.object({
    type: z.literal("stdio"),
    command: z.string(),
    args: z.array(z.string()).default([]),
    env: z.record(z.string()).optional(),
  }),
  z.object({
    type: z.literal("fake"),
  }),
]);

const channelSchema = z.object({
  /** telegram | whatsapp. `fake` is for tests and offline demos. */
  type: z.enum(["telegram", "whatsapp", "fake"]).default("telegram"),
  /** Chat id / phone / jid. If omitted it is resolved by name at setup time. */
  chat: z.string().optional(),
  /** Friendly name used when resolving the chat (default: Instinct). */
  chatName: z.string().default("Instinct"),
  /** Which account in a multi-account channel MCP to use. */
  account: z.string().optional(),
  transport: transportSchema.default({ type: "fake" }),
  /** Test/offline behaviour of the fake channel. */
  fakeBehavior: z.enum(["transcript", "voice", "image", "image_then_fix", "silent", "error_then_ok", "chatty"]).optional(),
  fakeDelayMs: z.number().int().positive().optional(),
});

export const defaultsSchema = z.object({
  timeoutMs: z.number().int().positive().default(20 * 60_000),
  /** How long the single "please resend" retry waits before giving up. */
  retryTimeoutMs: z.number().int().positive().default(3 * 60_000),
  /**
   * Silence that means "the answer is finished".
   *
   * Measured over 54 real jobs: the largest gap between two consecutive
   * messages of the same job was 2.13 s (poll granularity is 2 s), so 4 s
   * leaves margin while 8 s only adds dead time. On an identical fixture the
   * median job fell from 13.4 s to 9.4 s with no change in transcript quality.
   */
  settleMs: z.number().int().positive().default(4_000),
  minWaitMs: z.number().int().nonnegative().default(4_000),
  pollMs: z.number().int().positive().default(2_000),
  maxConcurrent: z.number().int().positive().default(3),
  maxAttempts: z.number().int().positive().default(2),
  /** How long finished jobs and their media are kept. */
  retentionDays: z.number().int().positive().default(14),
  /** Delete downloaded source media once a job is done. */
  deleteSourceAfterJob: z.boolean().default(true),
});

export const configSchema = z.object({
  channel: channelSchema.default({ type: "fake", chatName: "Instinct", transport: { type: "fake" } }),
  defaults: defaultsSchema.default({}),
  paths: z
    .object({
      dataDir: z.string().optional(),
      outDir: z.string().optional(),
    })
    .default({}),
  limits: z
    .object({
      maxFileBytes: z.number().int().positive().default(2 * 1024 * 1024 * 1024),
      maxPromptChars: z.number().int().positive().default(3_500),
    })
    .default({}),
  /** Override the built-in prompt templates per mode. */
  prompts: z.record(z.string()).default({}),
  /** Optional LLM-free verification thresholds. */
  verification: z
    .object({
      voiceMinLufs: z.number().default(-24),
      voiceMaxLufs: z.number().default(-12),
      voiceMaxSilenceRatio: z.number().default(0.45),
    })
    .default({}),
});

export type SuiteConfig = z.infer<typeof configSchema>;
export type TransportConfig = z.infer<typeof transportSchema>;
export type Defaults = z.infer<typeof defaultsSchema>;

export function configPath(): string {
  return process.env.INSTINCT_MCP_CONFIG ?? join(homedir(), ".config", "instinct-mcp", "config.json");
}

export function defaultDataDir(): string {
  return process.env.INSTINCT_MCP_DATA ?? join(homedir(), ".local", "share", "instinct-mcp");
}

export function expandPath(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return isAbsolute(p) ? p : resolve(process.cwd(), p);
}

/** Load config from JSON, then apply environment overrides. Throws with a helpful message. */
export function loadConfig(overrides: Partial<SuiteConfig> = {}): SuiteConfig {
  const file = configPath();
  let raw: unknown = {};
  if (existsSync(file)) {
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      throw new Error(`Config file ${file} is not valid JSON: ${(err as Error).message}`);
    }
  } else if (process.env.INSTINCT_CONFIG_JSON) {
    raw = JSON.parse(process.env.INSTINCT_CONFIG_JSON);
  }
  const parsed = configSchema.parse(raw);

  if (process.env.INSTINCT_CHANNEL) {
    parsed.channel.type = process.env.INSTINCT_CHANNEL as SuiteConfig["channel"]["type"];
  }
  if (process.env.INSTINCT_CHAT) parsed.channel.chat = process.env.INSTINCT_CHAT;
  if (process.env.INSTINCT_CHAT_NAME) parsed.channel.chatName = process.env.INSTINCT_CHAT_NAME;
  if (process.env.INSTINCT_ACCOUNT) parsed.channel.account = process.env.INSTINCT_ACCOUNT;
  if (process.env.INSTINCT_CHANNEL_URL) {
    parsed.channel.transport = {
      type: "http",
      url: process.env.INSTINCT_CHANNEL_URL,
      token: process.env.INSTINCT_CHANNEL_TOKEN,
    };
  }
  if (process.env.INSTINCT_TIMEOUT_MS) parsed.defaults.timeoutMs = Number(process.env.INSTINCT_TIMEOUT_MS);
  if (process.env.INSTINCT_SETTLE_MS) parsed.defaults.settleMs = Number(process.env.INSTINCT_SETTLE_MS);
  if (process.env.INSTINCT_MAX_CONCURRENT) parsed.defaults.maxConcurrent = Number(process.env.INSTINCT_MAX_CONCURRENT);

  const merged = configSchema.parse({ ...parsed, ...overrides, channel: { ...parsed.channel, ...(overrides.channel ?? {}) }, defaults: { ...parsed.defaults, ...(overrides.defaults ?? {}) } });
  merged.paths.dataDir = expandPath(merged.paths.dataDir ?? defaultDataDir());
  merged.paths.outDir = expandPath(merged.paths.outDir ?? join(merged.paths.dataDir as string, "out"));
  mkdirSync(merged.paths.dataDir as string, { recursive: true });
  mkdirSync(merged.paths.outDir as string, { recursive: true });
  return merged;
}

export function ensureDir(p: string): string {
  mkdirSync(dirname(p), { recursive: true });
  return p;
}
