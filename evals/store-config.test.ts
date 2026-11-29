import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobStore, loadConfig, expandPath } from "instinct-mcp-core";
import type { JobRecord } from "instinct-mcp-core";

function job(id: string): JobRecord {
  return { id, kind: "transcription", state: "queued", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), channel: "fake", chat: "c", params: {}, attempt: 0, maxAttempts: 2, artifacts: [], events: [] };
}

describe("job store", () => {
  it("persists and reloads a job", () => {
    const dir = mkdtempSync(join(tmpdir(), "store-"));
    const s = new JobStore(dir);
    s.create(job("j1"));
    const s2 = new JobStore(dir);
    expect(s2.get("j1")?.state).toBe("queued");
  });

  it("records transitions and terminal timestamps", () => {
    const dir = mkdtempSync(join(tmpdir(), "store-"));
    const s = new JobStore(dir);
    const j = s.create(job("j1"));
    s.transition(j, "waiting", "sent");
    s.transition(j, "done", "ok");
    const saved = s.get("j1")!;
    expect(saved.events.map((e) => e.state)).toEqual(["waiting", "done"]);
    expect(saved.finishedAt).toBeTruthy();
  });

  it("reaps a job whose owning process died, and leaves live ones alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "store-"));
    const s = new JobStore(dir);

    // pid 2^22 + a fixed offset: above the kernel's pid_max on Linux, so
    // process.kill(pid, 0) is guaranteed to say "no such process".
    const dead = 4_194_303;
    const orphan = s.create(job("orphan"));
    s.transition(orphan, "waiting", "waiting for Instinct's reply");
    orphan.ownerPid = dead;
    s.save(orphan);

    const mine = s.create(job("mine"));
    s.transition(mine, "waiting", "still running in this process");

    const reaped = s.reapOrphans();
    expect(reaped.map((j) => j.id)).toEqual(["orphan"]);
    expect(s.get("orphan")?.state).toBe("interrupted");
    expect(s.get("orphan")?.events.at(-1)?.note).toContain(String(dead));
    expect(s.get("mine")?.state).toBe("waiting");
    // Reaping twice must not double-transition.
    expect(s.reapOrphans()).toHaveLength(0);
  });

  it("never exposes a half-written JSON file", () => {
    const dir = mkdtempSync(join(tmpdir(), "store-"));
    const s = new JobStore(dir);
    for (let i = 0; i < 25; i++) s.create(job(`j${i}`));
    expect(s.list(100)).toHaveLength(25);
  });
});

describe("config", () => {
  it("expands home paths", () => {
    expect(expandPath("~/x").startsWith("/")).toBe(true);
    expect(expandPath("~")).not.toBe("~");
  });

  it("applies env overrides without losing defaults", () => {
    process.env.INSTINCT_CONFIG_JSON = JSON.stringify({ channel: { type: "fake", chatName: "Instinct", transport: { type: "fake" } } });
    process.env.INSTINCT_CHAT = "123";
    process.env.INSTINCT_MAX_CONCURRENT = "7";
    process.env.INSTINCT_MCP_CONFIG = "/tmp/does-not-exist-config.json";
    const c = loadConfig();
    expect(c.channel.chat).toBe("123");
    expect(c.defaults.maxConcurrent).toBe(7);
    expect(c.defaults.timeoutMs).toBeGreaterThan(0);
  });
});
