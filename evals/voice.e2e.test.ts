import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { buildContext, loadConfig } from "instinct-mcp-core";
import { createVoiceServer } from "../packages/voice/src/index.js";
import { configureFake, connectInMemory, jsonOf, textOf, tmpDir } from "./helpers.js";

let client: any;

beforeAll(async () => {
  const dir = tmpDir("voice");
  configureFake(dir, { channel: { type: "fake", chatName: "Instinct", transport: { type: "fake" }, fakeBehavior: "voice" } });
  client = await connectInMemory(createVoiceServer(buildContext(loadConfig())));
});

afterAll(async () => {
  await client?.close?.();
});

describe("voice MCP (contract, fake channel)", () => {
  it("exposes generate/revise/recipe", async () => {
    const names = (await client.listTools()).tools.map((t: any) => t.name);
    for (const n of ["generate_voice", "generate_voice_batch", "revise_voice", "voice_recipe", "get_voice"]) expect(names).toContain(n);
  });

  it("dry-run builds the prompt without sending", async () => {
    const r = await client.callTool({ name: "voice_recipe", arguments: { text: "hello", style: "news", pace: 0.9, pronunciation: [{ word: "GIF", say_as: "jif" }] } });
    const j = jsonOf(r);
    expect(j.prompt).toContain("news");
    expect(j.prompt).toContain("jif");
    expect(j.chars).toBeGreaterThan(200);
  });

  it("generates audio and a sidecar with QA", async () => {
    const r = await client.callTool({ name: "generate_voice", arguments: { text: "أهلاً بيكم في التجربة", style: "storyteller", target_duration_sec: 20 } });
    const j = jsonOf(r);
    if (!j) console.error("RESULT:", textOf(r));
    expect(j.job.state).toBe("done");
    expect(j.files.some((f: string) => f.endsWith(".ogg"))).toBe(true);
    expect(j.files.some((f: string) => f.endsWith("voice.md"))).toBe(true);
    for (const f of j.files) expect(existsSync(f)).toBe(true);
  });

  it("revises using the stored script", async () => {
    const first = jsonOf(await client.callTool({ name: "generate_voice", arguments: { text: "نص للتعديل", style: "news" } }));
    const second = jsonOf(await client.callTool({ name: "revise_voice", arguments: { job_id: first.job.id, feedback: "أسرع شوية" } }));
    expect(second.job.state).toBe("done");
    expect(second.job.id).not.toBe(first.job.id);
  });
});
