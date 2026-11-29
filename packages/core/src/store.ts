import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { JobRecord, JobState } from "./types.js";

/**
 * Tactical file-backed job store. One JSON file per job plus a current.json
 * pointer per job so a reader never sees a half-written record. No native
 * dependencies, no daemon, survives restarts.
 */
export class JobStore {
  private readonly dir: string;
  private readonly cache = new Map<string, JobRecord>();

  constructor(dataDir: string) {
    this.dir = join(dataDir, "jobs");
    mkdirSync(this.dir, { recursive: true });
  }

  private file(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  create(job: JobRecord): JobRecord {
    job.ownerPid = process.pid;
    this.save(job);
    return job;
  }

  /**
   * Mark jobs whose owning process is gone as `interrupted`.
   *
   * A job with `wait:false` lives in the server process: if that process is
   * killed (MCP host restart, crash, laptop sleeping) nothing will ever move
   * the job forward, but its JSON file still says "waiting". Without this the
   * caller polls a corpse — which is exactly what happened during the
   * concurrency eval, where the harness spawned one server per call.
   *
   * A job is only reaped when its owner pid is provably dead, so a second
   * server instance running beside this one keeps its own jobs.
   */
  reapOrphans(): JobRecord[] {
    const reaped: JobRecord[] = [];
    for (const job of this.list(500)) {
      if (TERMINAL.has(job.state)) continue;
      const owner = job.ownerPid;
      if (owner === undefined || owner === process.pid) continue;
      if (isAlive(owner)) continue;
      reaped.push(
        this.transition(
          job,
          "interrupted",
          `the process driving this job (pid ${owner}) exited; the artifact may already be in the chat`,
        ),
      );
    }
    return reaped;
  }

  get(id: string): JobRecord | undefined {
    if (this.cache.has(id)) return this.cache.get(id);
    const f = this.file(id);
    if (!existsSync(f)) return undefined;
    try {
      const j = JSON.parse(readFileSync(f, "utf8")) as JobRecord;
      this.cache.set(id, j);
      return j;
    } catch {
      return undefined;
    }
  }

  save(job: JobRecord): JobRecord {
    job.updatedAt = new Date().toISOString();
    this.cache.set(job.id, job);
    const f = this.file(job.id);
    mkdirSync(dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(job, null, 2));
    renameSync(tmp, f);
    return job;
  }

  transition(job: JobRecord, state: JobState, note?: string): JobRecord {
    job.state = state;
    job.events.push({ at: new Date().toISOString(), state, note });
    if (TERMINAL.has(state)) {
      job.finishedAt = new Date().toISOString();
    }
    if (state === "sending" && !job.startedAt) job.startedAt = new Date().toISOString();
    return this.save(job);
  }

  list(limit = 50): JobRecord[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        try {
          return JSON.parse(readFileSync(join(this.dir, f), "utf8")) as JobRecord;
        } catch {
          return undefined;
        }
      })
      .filter((j): j is JobRecord => Boolean(j))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  activeCount(): number {
    return this.list(200).filter((j) => !TERMINAL.has(j.state)).length;
  }

  /** Remove finished jobs older than N days, including their output dirs. */
  prune(retentionDays: number): number {
    const cutoff = Date.now() - retentionDays * 86_400_000;
    let removed = 0;
    for (const job of this.list(10_000)) {
      const finished = job.finishedAt ? Date.parse(job.finishedAt) : Date.parse(job.createdAt);
      if (finished > cutoff) continue;
      try {
        unlinkSync(this.file(job.id));
      } catch {}
      const out = join(dirname(this.dir), "out", job.id);
      if (existsSync(out)) {
        for (const f of readdirSync(out)) {
          try {
            unlinkSync(join(out, f));
          } catch {}
        }
      }
      removed += 1;
    }
    return removed;
  }

  appendLedger(line: Record<string, unknown>): void {
    const p = join(dirname(this.dir), "ledger.jsonl");
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, JSON.stringify({ at: new Date().toISOString(), ...line }) + "\n");
  }

  dirSize(): number {
    let total = 0;
    const walk = (p: string) => {
      if (!existsSync(p)) return;
      for (const e of readdirSync(p, { withFileTypes: true })) {
        const q = join(p, e.name);
        if (e.isDirectory()) walk(q);
        else {
          try {
            total += statSync(q).size;
          } catch {}
        }
      }
    };
    walk(this.dir);
    return total;
  }
}

/** States a job can never leave. */
const TERMINAL = new Set<JobState>(["done", "failed", "cancelled", "timeout", "interrupted"]);

/** Exported so the runner and the servers agree on what "still running" means. */
export function isTerminal(state: JobState): boolean {
  return TERMINAL.has(state);
}

/** Is a pid still running? Signal 0 only probes, it does not deliver. */
function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to another user.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
