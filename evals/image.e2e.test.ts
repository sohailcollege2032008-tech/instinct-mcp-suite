import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { buildContext, loadConfig } from "instinct-mcp-core";
import { createImageServer } from "../packages/image/src/index.js";
import { configureFake, connectInMemory, jsonOf, tmpDir } from "./helpers.js";

let client: any;

beforeAll(async () => {
  const dir = tmpDir("image");
  configureFake(dir, { channel: { type: "fake", chatName: "Instinct", transport: { type: "fake" }, fakeBehavior: "image_then_fix" } });
  client = await connectInMemory(createImageServer(buildContext(loadConfig())));
});

afterAll(async () => {
  await client?.close?.();
});

describe("image MCP (contract, fake channel)", () => {
  it("curates: rejects round 0, revises, passes round 1", async () => {
    const r = await client.callTool({
      name: "generate_image",
      arguments: { prompt: "a date farmer at sunset", aspect: "4:5", min_score: 8, max_rounds: 2, must_include: ["palm trees"] },
    });
    const j = jsonOf(r);
    expect(j.job.state).toBe("done");
    const report = j.files.find((f: string) => f.endsWith("curation-report.md"));
    expect(report).toBeTruthy();
    const md = readFileSync(report, "utf8");
    expect(md).toContain("### Round 0");
    expect(md).toContain("### Round 1");
    expect(md).toContain('"score": 9');
    expect(j.files.some((f: string) => f.endsWith("image-round-1.png"))).toBe(true);
  });

  it("can skip curation and says so", async () => {
    const r = await client.callTool({ name: "generate_image", arguments: { prompt: "flat icon", curate: false } });
    const j = jsonOf(r);
    expect(j.job.state).toBe("done");
    expect(j.notes.join(" ")).toMatch(/Curation disabled/);
  });

  it("dry-run returns the prompt", async () => {
    const r = await client.callTool({ name: "image_recipe", arguments: { prompt: "a tall poster", aspect: "9:16", text_in_image: { text: "مرحبا" } } });
    const j = jsonOf(r);
    expect(j.prompt).toContain("9:16");
    expect(j.prompt).toContain("مرحبا");
  });
});
