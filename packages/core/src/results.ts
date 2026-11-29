import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JobRecord, JobState } from "./types.js";

const ICONS: Record<JobState, string> = {
  queued: "⏳",
  sending: "📤",
  waiting: "👀",
  downloading: "⬇️",
  processing: "🧠",
  done: "✅",
  failed: "❌",
  cancelled: "⛔",
  timeout: "⏰",
  interrupted: "🪫",
};

export function jobProgressLine(job: JobRecord): string {
  const icon = ICONS[job.state] ?? "•";
  const last = job.events[job.events.length - 1];
  return `${icon} ${job.kind}/${job.id} — ${job.state}${last?.note ? `: ${last.note}` : ""}`;
}

export interface TranscriptResultInput {
  job: JobRecord;
  mode: string;
  language?: string;
  sourceName?: string;
  durationSec?: number;
  manualText?: string;
  attachmentPath?: string;
  attachmentText?: string;
  extraFrontmatter?: Record<string, string | number | boolean | undefined>;
  notes?: string[];
}

/** Compose the final deliverable markdown for a transcription job. */
/** Split a leading YAML frontmatter block from a returned document. */
export function splitFrontmatter(md: string): { data: Record<string, string>; body: string } {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { data: {}, body: md.trim() };
  const data: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) data[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  }
  return { data, body: md.slice(m[0].length).trim() };
}

export function buildTranscriptMarkdown(r: TranscriptResultInput): string {
  const fm: Record<string, string | number | boolean | undefined> = {
    job: r.job.id,
    kind: "transcription",
    mode: r.mode,
    language: r.language ?? "auto",
    source: r.sourceName ?? r.job.source ?? "unknown",
    duration_sec: r.durationSec,
    created: new Date().toISOString(),
    channel: r.job.channel,
    ...r.extraFrontmatter,
  };
  const front = Object.entries(fm)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join("\n");
  const body = r.attachmentText?.trim() || r.manualText?.trim() || "_(empty: Instinct returned no transcript)_";
  const notes = r.notes?.length ? `\n\n---\n\n## ملاحظات الأداة\n${r.notes.map((n) => `- ${n}`).join("\n")}\n` : "\n";
  return `---\n${front}\n---\n\n${body}${notes}`;
}

export function writeResult(job: JobRecord, outDir: string, fileName: string, content: string): string {
  mkdirSync(outDir, { recursive: true });
  const p = join(outDir, fileName);
  writeFileSync(p, content);
  return p;
}

export function escapeYamlValue(v: string): string {
  return /[:#\n"']/.test(v) ? JSON.stringify(v) : v;
}
