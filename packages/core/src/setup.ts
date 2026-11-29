import { existsSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { configPath, loadConfig, type SuiteConfig } from "./config.js";
import { createChannel } from "./channels/mcp.js";
import { which } from "./media.js";

export interface Check {
  name: string;
  ok: boolean | "warn";
  detail: string;
  /** What the agent should ask the user, when this check fails. */
  ask?: string;
}

export async function doctor(config: SuiteConfig, opts: { probe?: boolean } = {}): Promise<{ ok: boolean; checks: Check[]; nextSteps: string[] }> {
  const checks: Check[] = [];
  checks.push({ name: "config", ok: existsSync(configPath()) ? true : "warn", detail: existsSync(configPath()) ? configPath() : `No config at ${configPath()} (env-only mode is fine)` });
  for (const bin of ["ffmpeg", "ffprobe"]) {
    const p = await which(bin);
    checks.push({ name: bin, ok: Boolean(p), detail: p ?? "not found on PATH", ask: p ? undefined : `Install ${bin} (e.g. apt install ffmpeg / brew install ffmpeg / winget install Gyan.FFmpeg) and reopen the terminal.` });
  }
  checks.push({ name: "dataDir", ok: existsSync(config.paths.dataDir as string), detail: String(config.paths.dataDir) });
  checks.push({ name: "outDir", ok: existsSync(config.paths.outDir as string), detail: String(config.paths.outDir) });

  if (config.channel.type === "fake") {
    checks.push({ name: "channel", ok: "warn", detail: "fake channel: no real messages will be sent", ask: "Choose telegram or whatsapp and give me the channel MCP URL (or a stdio command)." });
    return { ok: false, checks, nextSteps: setupPlan(config).steps.map((s) => s.title) };
  }

  const channel = createChannel(config.channel.transport, {
    platform: config.channel.type,
    chat: config.channel.chat,
    chatName: config.channel.chatName,
    account: config.channel.account,
  });
  try {
    const h = await channel.health();
    checks.push({ name: "channel-transport", ok: h.ok, detail: h.detail, ask: h.ok ? undefined : "Start the channel MCP server (telegram-mcp / whatsapp-mcp) and give me its URL and token." });
    if (h.ok) {
      const chat = await channel.chat();
      checks.push({ name: "chat", ok: Boolean(chat.id), detail: `${chat.name ?? "?"} (${chat.id})`, ask: chat.id ? undefined : `Open Telegram/WhatsApp, start a chat with ${config.channel.chatName}, then tell me so I can resolve it.` });
      checks.push({ name: "capabilities", ok: true, detail: JSON.stringify(channel.capabilities) });
      if (opts.probe) {
        const before = await channel.latestMessageId(chat);
        await channel.sendText(chat, `[[JOB:doctor${Date.now().toString(36)}]] connectivity probe from instinct-mcp. Reply with OK only.`);
        const msgs = await channel.waitForReply(chat, {
          afterId: before,
          timeoutMs: 90_000,
          settleMs: 4_000,
          minWaitMs: 2_000,
        });
        checks.push({ name: "probe", ok: msgs.length > 0, detail: msgs.length ? `Instinct replied: ${msgs[0].text.slice(0, 120)}` : "No reply within 90s" });
      }
    }
  } catch (err) {
    checks.push({ name: "channel", ok: false, detail: (err as Error).message, ask: "Check the channel MCP URL/token and that the messaging account is logged in." });
  } finally {
    await channel.close?.();
  }

  const ok = checks.every((c) => c.ok === true || c.ok === "warn");
  return { ok, checks, nextSteps: ok ? [] : setupPlan(config).steps.map((s) => s.title) };
}

export interface SetupStep {
  title: string;
  detail: string;
  /** Exact command the agent can run or hand to the user. */
  command?: string;
  /** True when the user must provide something (login, phone, chat id). */
  needsUser?: boolean;
}

export function setupPlan(config: SuiteConfig): { steps: SetupStep[]; clientConfig: Record<string, unknown> } {
  const steps: SetupStep[] = [
    {
      title: "1. Choose the messaging channel",
      detail: "Instinct runs inside WhatsApp or Telegram. Pick the account you actually use with Instinct. Telegram needs a user-account session (a bot cannot talk to a bot); WhatsApp needs the linked-device bridge.",
      needsUser: true,
    },
    {
      title: "2. Start the channel MCP",
      detail:
        "Telegram: run the telegram-mcp server (Telethon user session) on 127.0.0.1:8766 or as a stdio child. WhatsApp: run whatsapp-mcp + its bridge, then log in by scanning the QR with the phone that owns the Instinct chat.",
      command: "# telegram\npython /opt/telegram-mcp/main.py ~/workspace /tmp\n# whatsapp\n(cd ~/workspace/whatsapp-mcp && ./run.sh)",
      needsUser: true,
    },
    {
      title: "3. Point the suite at it",
      detail: "Create ~/.config/instinct-mcp/config.json with the channel block. The setup tool can write it for you.",
      command: `npx -y instinct-transcribe-mcp --configure --channel telegram --url http://127.0.0.1:8766/mcp --chat-name Instinct`,
    },
    {
      title: "4. Resolve the Instinct chat",
      detail: "The doctor lists your chats and matches the name. If there are several, pass the exact chat id / jid.",
      needsUser: true,
    },
    {
      title: "5. Probe",
      detail: "Send a harmless ping so we know replies arrive before trusting a real job.",
      command: `npx -y instinct-transcribe-mcp --doctor --probe`,
    },
    {
      title: "6. Add the server to your agent",
      detail: "Add the printed JSON to Claude Desktop / Claude Code / Cursor / OpenCode. Each server is a stdio binary; HTTP is optional.",
    },
  ];
  const clientConfig = {
    mcpServers: {
      "instinct-transcribe": {
        command: "npx",
        args: ["-y", "instinct-transcribe-mcp"],
        env: { INSTINCT_CHANNEL: config.channel.type, INSTINCT_CHAT: config.channel.chat ?? "" },
      },
      "instinct-voice": { command: "npx", args: ["-y", "instinct-voice-mcp"] },
      "instinct-image": { command: "npx", args: ["-y", "instinct-image-mcp"] },
    },
  };
  return { steps, clientConfig };
}

export const setupInputSchema = z.object({
  channel: z.enum(["telegram", "whatsapp"]),
  url: z.string().url().optional(),
  token: z.string().optional(),
  stdioCommand: z.string().optional(),
  stdioArgs: z.array(z.string()).optional(),
  chat: z.string().optional(),
  chatName: z.string().default("Instinct"),
  account: z.string().optional(),
  dataDir: z.string().optional(),
});

export type SetupInput = z.infer<typeof setupInputSchema>;

/** Merge the given values into the config file without dropping the rest. */
export function writeSetup(input: SetupInput): string {
  const p = configPath();
  let existing: Record<string, unknown> = {};
  if (existsSync(p)) {
    try {
      existing = JSON.parse(readFileSync(p, "utf8"));
    } catch {
      existing = {};
    }
  }
  const transport = input.url
    ? { type: "http", url: input.url, token: input.token }
    : input.stdioCommand
      ? { type: "stdio", command: input.stdioCommand, args: input.stdioArgs ?? [] }
      : undefined;
  const next = {
    ...existing,
    channel: {
      ...(existing.channel as object),
      type: input.channel,
      chat: input.chat,
      chatName: input.chatName,
      account: input.account,
      ...(transport ? { transport } : {}),
    },
    paths: { ...(existing.paths as object), ...(input.dataDir ? { dataDir: input.dataDir } : {}) },
  };
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  return p;
}

export function loadForServer(): SuiteConfig {
  return loadConfig();
}

/**
 * `--configure` support for the CLI binaries, so an agent can set the suite up
 * with one command instead of hand-writing JSON.
 *
 *   instinct-transcribe --configure --channel telegram \
 *     --url http://127.0.0.1:8766/mcp --chat-name Instinct --account sohail_personal
 */
export function configureFromArgs(argv: string[]): number {
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const channel = flag("channel");
  if (!channel || !["telegram", "whatsapp"].includes(channel)) {
    process.stderr.write("--configure needs --channel telegram|whatsapp\n");
    return 2;
  }
  const url = flag("url");
  const stdioCommand = flag("stdio");
  const input = {
    channel: channel as "telegram" | "whatsapp",
    url,
    token: flag("token"),
    stdioCommand,
    stdioArgs: flag("stdio-args") ? String(flag("stdio-args")).split(" ") : undefined,
    chat: flag("chat"),
    chatName: flag("chat-name") ?? "Instinct",
    account: flag("account"),
    dataDir: flag("data-dir"),
  };
  if (!url && !stdioCommand) {
    process.stderr.write("--configure needs --url <channel mcp url> or --stdio <command>\n");
    return 2;
  }
  const p = writeSetup(input);
  process.stdout.write(`config written: ${p}\n`);
  process.stdout.write(`next: install the same binary with --doctor --probe to verify end to end\n`);
  return 0;
}
