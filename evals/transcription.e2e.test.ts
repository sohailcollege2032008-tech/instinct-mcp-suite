import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { buildContext, loadConfig } from "instinct-mcp-core";
import { createTranscriptionServer } from "../packages/transcription/src/index.js";
import { configureFake, connectInMemory, jsonOf, textOf, tmpDir, writeWav } from "./helpers.js";

let client: any;
let dir: string;
let wav: string;

beforeAll(async () => {
  dir = tmpDir("transcribe");
  configureFake(dir, { channel: { type: "fake", chatName: "Instinct", transport: { type: "fake" }, fakeBehavior: "transcript" } });
  wav = writeWav(dir, 2);
  const ctx = buildContext(loadConfig());
  client = await connectInMemory(createTranscriptionServer(ctx));
});

afterAll(async () => {
  await client?.close?.();
});

describe("transcription MCP (contract, fake channel)", () => {
  it("lists its tools", async () => {
    const tools = await client.listTools();
    const names = tools.tools.map((t: any) => t.name);
    for (const n of ["transcribe", "transcribe_many", "get_transcript", "list_transcripts", "instinct_doctor", "instinct_list_jobs"]) expect(names).toContain(n);
  });

  it("transcribes end to end and writes a Markdown deliverable", async () => {
    const r = await client.callTool({ name: "transcribe", arguments: { source: wav, mode: "clean", language: "ar-EG" } });
    const j = jsonOf(r);
    if (!j) console.error("RESULT:", textOf(r));
    expect(j.job.state).toBe("done");
    const artifact = j.artifact;
    expect(existsSync(artifact)).toBe(true);
    const md = readFileSync(artifact, "utf8");
    expect(md).toMatch(/^---\n/);
    expect(md).toContain("kind: transcription");
    expect(md).toContain("mode: clean");
    expect(md).toContain("نص التسجيل");
    expect(j.markdown).toContain("نص التسجيل");
    expect(j.job.artifacts ?? j.artifact).toBeTruthy();
  });

  it("supports async jobs", async () => {
    const r = await client.callTool({ name: "transcribe", arguments: { source: wav, wait: false } });
    const j = jsonOf(r);
    expect(j.job.id).toMatch(/^tra-/);
    expect(j.hint).toMatch(/get_transcript/);
    const got = await client.callTool({ name: "get_transcript", arguments: { job_id: j.job.id } });
    expect(textOf(got)).toContain(j.job.id);
  });

  it("queues a batch and finishes every job", async () => {
    const sources = [writeWav(dir, 1, 300), writeWav(dir, 1, 500), writeWav(dir, 1, 700)];
    const r = await client.callTool({ name: "transcribe_many", arguments: { sources, mode: "auto" } });
    const j = jsonOf(r);
    expect(j.queued).toBe(3);
    for (const item of j.jobs) {
      let state = "queued";
      for (let i = 0; i < 100 && state !== "done" && state !== "failed"; i++) {
        const s = jsonOf(await client.callTool({ name: "get_transcript", arguments: { job_id: item.job_id } }));
        state = s.job.state;
        if (state === "done") expect(existsSync(s.artifact)).toBe(true);
        else await new Promise((res) => setTimeout(res, 25));
      }
      expect(state).toBe("done");
    }
  });

  it("rejects a file with no audio", async () => {
    const p = `${dir}/empty.txt`;
    require("node:fs").writeFileSync(p, "not audio");
    const r = await client.callTool({ name: "transcribe", arguments: { source: p } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/no audio track|Could not read the duration|Unsupported/i);
  });
});
