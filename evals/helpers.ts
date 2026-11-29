import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export function tmpDir(name: string): string {
  const dir = join("/tmp/opencode", `instinct-eval-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Write a valid 1-second mono 16k PCM wav without external tools. */
export function writeWav(dir: string, seconds = 1, freq = 440): string {
  const sampleRate = 16_000;
  const n = Math.floor(sampleRate * seconds);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 1200), i * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  const path = join(dir, `fixture-${seconds}s.wav`);
  writeFileSync(path, Buffer.concat([header, data]));
  return path;
}

export function writeFixtureMd(dir: string, name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

/** Connect a server to an in-memory client and return both. */
export async function connectInMemory(server: McpServer): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "eval-client", version: "0.0.0" }, { capabilities: {} });
  await client.connect(clientTransport);
  return client;
}

export function textOf(result: any): string {
  return (result?.content ?? [])
    .filter((c: any) => c.type === "text")
    .map((c: any) => c.text)
    .join("\n");
}

export function jsonOf(result: any): any {
  const t = textOf(result);
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

/** Set the config env for a fake channel and return the data dir. */
export function configureFake(dataDir: string, extra: Record<string, unknown> = {}): void {
  process.env.INSTINCT_CONFIG_JSON = JSON.stringify({
    channel: { type: "fake", chatName: "Instinct", transport: { type: "fake" } },
    paths: { dataDir },
    defaults: { timeoutMs: 6_000, settleMs: 80, minWaitMs: 0, pollMs: 20, maxConcurrent: 4, maxAttempts: 2, retentionDays: 1, deleteSourceAfterJob: false },
    ...extra,
  });
  process.env.INSTINCT_MCP_CONFIG = join(dataDir, "no-config.json");
}
