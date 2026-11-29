#!/usr/bin/env node
/**
 * Tuning harness: finds the prompt wording and the timing defaults that make
 * transcription fastest and most faithful, using real speech through the real
 * Instinct account.
 *
 *   node evals/tuning/tune.mjs fixtures          # create the audio fixtures
 *   node evals/tuning/tune.mjs prompts           # prompt variant matrix
 *   node evals/tuning/tune.mjs perf              # settleMs / latency
 *   node evals/tuning/tune.mjs concurrency       # two jobs at once
 *   node evals/tuning/tune.mjs all
 *
 * Everything is written to evals/tuning/results/ and summarised in RESULTS.md.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { callHttpTool, callTool, parseJson } from "./mcp.mjs";
import { fixtures, lectureVariants, variants } from "./variants.mjs";
import { latencyScore, scoreRun } from "./score.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const fixtureDir = join(here, "fixtures");
const resultDir = join(here, "results");
const workRoot = "/tmp/instinct-tune";
const TRANSCRIBE_CLI = join(root, "packages/transcription/dist/cli.js");
const VOICE_CLI = join(root, "packages/voice/dist/cli.js");

const baseConfigPath = process.env.INSTINCT_MCP_CONFIG ?? join(homedir(), ".config", "instinct-mcp/config.json");
const baseConfig = JSON.parse(readFileSync(baseConfigPath, "utf8"));
const telegramUrl = process.env.INSTINCT_CHANNEL_URL ?? baseConfig?.channel?.transport?.url ?? "http://127.0.0.1:8766/mcp";
const account = baseConfig?.channel?.account;
const chat = baseConfig?.channel?.chat;

const argv = process.argv.slice(2);
const only = argv[0] ?? "all";
const settleFromEnv = process.env.TUNE_SETTLE_MS ? Number(process.env.TUNE_SETTLE_MS) : undefined;

mkdirSync(fixtureDir, { recursive: true });
mkdirSync(resultDir, { recursive: true });
mkdirSync(workRoot, { recursive: true });

const results = [];

function log(...a) {
  console.log(new Date().toISOString().slice(11, 19), ...a);
}

function ffprobeDuration(file) {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" });
  const n = Number((r.stdout ?? "").trim());
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

/** Write a config for one experiment, isolating its data dir. */
function writeConfig(name, { prompts = {}, settleMs, maxConcurrent } = {}) {
  const cfg = structuredClone(baseConfig);
  cfg.prompts = prompts;
  cfg.defaults = { ...(cfg.defaults ?? {}) };
  if (settleMs) cfg.defaults.settleMs = settleMs;
  if (maxConcurrent) cfg.defaults.maxConcurrent = maxConcurrent;
  cfg.defaults.deleteSourceAfterJob = false;
  cfg.paths = { ...(cfg.paths ?? {}), dataDir: join(workRoot, `data-${name}`), outDir: join(workRoot, `out-${name}`) };
  const p = join(workRoot, `config-${name}.json`);
  writeFileSync(p, JSON.stringify(cfg, null, 2));
  return p;
}

async function ensureFixtures() {
  for (const [name, f] of Object.entries(fixtures)) {
    const path = join(fixtureDir, f.file);
    if (existsSync(path)) {
      log("fixture exists", name, ffprobeDuration(path) + "s");
      continue;
    }
    log("generating fixture", name, "via Instinct voice…");
    const cfg = writeConfig(`fixture-${name}`, {});
    const r = await callTool({
      server: VOICE_CLI,
      tool: "generate_voice",
      env: { INSTINCT_MCP_CONFIG: cfg },
      timeoutMs: 900_000,
      args: { text: f.text, language: f.lang === "ar" ? "ar-EG" : "en-US", style: "conversational", delivery: "audio_file", wait: true },
    });
    const out = parseJson(r.text);
    const audio = (out.files ?? []).find((p) => /\.(wav|mp3|m4a|ogg)$/i.test(p));
    if (!audio) throw new Error(`fixture ${name}: no audio (${r.text.slice(0, 300)})`);
    copyFileSync(audio, path);
    log("fixture ready", name, ffprobeDuration(path) + "s", "->", path);
  }
}

/** Latest message id in the Instinct chat (the cursor before a run). */
async function latestId() {
  try {
    const r = await callHttpTool({
      url: telegramUrl,
      tool: "list_messages",
      args: { account, chat_id: Number(chat), limit: 5 },
    });
    const d = parseJson(r.text);
    const rows = d.results ?? d.messages ?? [];
    return Math.max(0, ...rows.map((m) => Number(m.id) || 0));
  } catch {
    return 0;
  }
}

/** Every text Instinct sent after `cursor` (for the chat-dump check). */
async function peerTextsAfter(cursor) {
  if (!cursor) return [];
  try {
    const r = await callHttpTool({
      url: telegramUrl,
      tool: "list_messages",
      args: { account, chat_id: Number(chat), limit: 40 },
    });
    const d = parseJson(r.text);
    const rows = d.results ?? d.messages ?? [];
    return rows
      .filter((m) => (Number(m.id) || 0) > cursor)
      .filter((m) => !/Dr_Sohail_Personal|sohail ahmed/i.test(String(m.sender ?? "")))
      .map((m) => String(m.text ?? ""));
  } catch {
    return [];
  }
}

function eventsLatency(events = []) {
  const send = events.find((e) => e.state === "sending");
  const done = [...events].reverse().find((e) => e.state === "done" || e.state === "failed");
  if (!send || !done) return 0;
  return new Date(done.at).getTime() - new Date(send.at).getTime();
}

async function runTranscription({ id, variant, fixtureName, mode, settleMs, extraArgs = {} }) {
  const f = fixtures[fixtureName];
  const path = join(fixtureDir, f.file);
  const cfg = writeConfig(`${id}-${fixtureName}-${mode}`, { prompts: variant.prompts, settleMs });
  const cursor = await latestId();
  const t0 = Date.now();
  const r = await callTool({
    server: TRANSCRIBE_CLI,
    tool: "transcribe",
    env: { INSTINCT_MCP_CONFIG: cfg },
    timeoutMs: 900_000,
    args: { source: path, mode, language: f.lang === "ar" ? "ar-EG" : "en", wait: true, ...extraArgs },
  });
  const wallMs = Date.now() - t0;
  const out = parseJson(r.text);
  const job = out.job ?? out;
  const chatTexts = await peerTextsAfter(cursor);
  const markdown = out.markdown ?? "";
  const jobMs = eventsLatency(job.events ?? []);
  const durationSec = Number(/duration_sec:\s*([\d.]+)/.exec(markdown)?.[1] ?? 0);
  const scored = scoreRun({
    markdown,
    chatTexts,
    fixture: f,
    mode: mode === "auto" ? f.mode : mode,
    durationSec,
    token: job.params?.token,
  });
  const row = {
    kind: "prompt",
    id,
    variantLabel: variant.label,
    fixture: fixtureName,
    mode,
    ok: job.state === "done",
    state: job.state,
    error: job.error,
    score: scored.score,
    checks: scored.checks,
    words: scored.words,
    durationSec,
    wallMs,
    jobMs,
    latency: latencyScore(jobMs || wallMs),
    artifact: out.artifact,
    notes: out.notes ?? job.params?.notes ?? [],
    attempts: (job.events ?? []).filter((e) => e.note?.includes("asking Instinct to resend")).length + 1,
  };
  results.push(row);
  writeFileSync(join(resultDir, `${id}-${fixtureName}-${mode}.json`), JSON.stringify({ row, markdown }, null, 2));
  log(
    `${id}/${fixtureName}/${mode}`,
    row.ok ? `score=${row.score}` : `FAILED: ${row.error}`,
    `${(row.jobMs / 1000).toFixed(1)}s`,
    row.checks.filter((c) => !c.ok).map((c) => c.name).join(",") || "all checks pass",
  );
  return row;
}

async function promptsMatrix() {
  for (const fixtureName of Object.keys(fixtures)) {
    const f = fixtures[fixtureName];
    const set = f.mode === "lecture" ? lectureVariants : variants;
    for (const [id, variant] of Object.entries(set)) {
      await runTranscription({ id, variant, fixtureName, mode: f.mode, settleMs: settleFromEnv });
    }
  }
}

async function perfMatrix() {
  const settleValues = [2_000, 4_000, 6_000, 8_000, 12_000];
  const fixtureName = "ar-note";
  for (const settleMs of settleValues) {
    // Three repeats: settle timing is the noisiest knob, one sample lies.
    for (let i = 1; i <= 3; i++) {
      const row = await runTranscription({
        id: `S${settleMs / 1000}-r${i}`,
        variant: variants.V0,
        fixtureName,
        mode: fixtures[fixtureName].mode,
        settleMs,
      });
      row.kind = "settle";
      row.settleMs = settleMs;
      row.repeat = i;
    }
  }
}

async function modesCheck() {
  // Does each mode actually do what its name promises? clean must drop fillers,
  // verbatim must keep them. Same audio, two modes, one comparison.
  const rows = [];
  for (const mode of ["verbatim", "clean", "summary", "bullets"]) {
    const row = await runTranscription({
      id: `M-${mode}`,
      variant: variants.V0,
      fixtureName: "ar-note",
      mode,
    });
    row.kind = "modes";
    rows.push(row);
  }
  return rows;
}

async function concurrencyTest() {
  const cfg = writeConfig("concurrency", { prompts: {}, maxConcurrent: 2 });
  const sources = [join(fixtureDir, fixtures["ar-note"].file), join(fixtureDir, fixtures["en-note"].file)];
  const t0 = Date.now();
  const r = await callTool({
    server: TRANSCRIBE_CLI,
    tool: "transcribe_many",
    env: { INSTINCT_MCP_CONFIG: cfg },
    timeoutMs: 60_000,
    args: { sources, mode: "clean", wait: false },
  });
  log("queued", r.text.slice(0, 200).replace(/\n/g, " "));
  const queued = parseJson(r.text);
  const jobs = queued.jobs ?? [];
  const finals = [];
  const deadline = Date.now() + 10 * 60_000;
  while (finals.length < jobs.length && Date.now() < deadline) {
    await new Promise((res) => setTimeout(res, 5000));
    for (const j of jobs) {
      if (finals.some((f) => f.job_id === j.job_id)) continue;
      const s = await callTool({
        server: TRANSCRIBE_CLI,
        tool: "get_transcript",
        env: { INSTINCT_MCP_CONFIG: cfg },
        timeoutMs: 60_000,
        args: { job_id: j.job_id },
      });
      const d = parseJson(s.text);
      const state = d.state ?? d.job?.state;
      if (state === "done" || state === "failed") finals.push({ job_id: j.job_id, state, markdown: d.markdown ?? "", source: j.source });
    }
  }
  for (const fin of finals) {
    const name = fin.source.includes("ar-note") ? "ar-note" : "en-note";
    const f = fixtures[name];
    const scored = scoreRun({
      markdown: fin.markdown,
      chatTexts: [],
      fixture: f,
      mode: "clean",
      durationSec: Number(/duration_sec:\s*([\d.]+)/.exec(fin.markdown)?.[1] ?? 0),
    });
    results.push({
      kind: "concurrency",
      id: "concurrent",
      fixture: name,
      ok: fin.state === "done",
      state: fin.state,
      score: scored.score,
      checks: scored.checks,
      wallMs: Date.now() - t0,
      artifact: null,
    });
    log("concurrent", name, fin.state, "score", scored.score);
  }
  if (finals.length < 2) log("WARNING: concurrency run returned", finals.length, "finished jobs");
}

function report() {
  const byKind = (k) => results.filter((r) => r.kind === k);
  const lines = [];
  lines.push("# Tuning results", "");
  lines.push(`Generated ${new Date().toISOString()} — every run is real speech through Instinct on \`${account}\`.`);
  lines.push("");
  lines.push("## Prompt variants (score /100, higher is better)", "");
  lines.push("| variant | fixture | mode | score | latency | worst checks |");
  lines.push("|---|---|---|---|---|---|");
  for (const r of byKind("prompt").filter((r) => r.ok)) {
    const bad = r.checks.filter((c) => !c.ok).map((c) => c.name).join(", ") || "—";
    lines.push(`| ${r.id} ${r.variantLabel ?? ""} | ${r.fixture} | ${r.mode} | **${r.score}** | ${(r.jobMs / 1000).toFixed(1)}s | ${bad} |`);
  }
  const fails = byKind("prompt").filter((r) => !r.ok);
  if (fails.length) {
    lines.push("", "### Failed runs", "");
    for (const r of fails) lines.push(`- ${r.id} / ${r.fixture}: ${r.error}`);
  }

  const settle = byKind("settle");
  if (settle.length) {
    lines.push("", "## settleMs sweep", "", "| settleMs | mean score | mean latency | min | max | runs |", "|---|---|---|---|---|---|");
    const groups = new Map();
    for (const r of settle) {
      const g = groups.get(r.settleMs) ?? [];
      g.push(r);
      groups.set(r.settleMs, g);
    }
    for (const [ms, rows] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
      const ok = rows.filter((r) => r.ok);
      const mean = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
      const lat = rows.map((r) => r.jobMs || r.wallMs);
      lines.push(
        `| ${ms} | ${mean(ok.map((r) => r.score))} | ${(mean(lat) / 1000).toFixed(1)}s | ${(Math.min(...lat) / 1000).toFixed(1)}s | ${(Math.max(...lat) / 1000).toFixed(1)}s | ${rows.length} |`,
      );
    }
  }

  const conc = byKind("concurrency");
  if (conc.length) {
    lines.push("", "## Two jobs in one chat", "", "| fixture | state | score |", "|---|---|---|");
    for (const r of conc) lines.push(`| ${r.fixture} | ${r.state} | ${r.score} |`);
  }

  const modes = byKind("modes");
  if (modes.length) {
    lines.push("", "## Mode behaviour on one recording", "", "| mode | score | words | fillers | structure |", "|---|---|---|---|---|");
    for (const r of modes) {
      const filler = r.checks.find((c) => c.name === "fillers_kept" || c.name === "fillers_removed");
      const structure = r.checks.find((c) => c.name === "structure");
      lines.push(
        `| ${r.mode} | ${r.score} | ${r.words} | ${filler ? `${filler.ok ? "ok" : "FAIL"} (${filler.detail})` : "—"} | ${structure ? (structure.ok ? "ok" : "FAIL") : "—"} |`,
      );
    }
  }

  lines.push("", "## Recommendation", "");
  lines.push(recommendation(byKind("prompt"), settle, conc));
  writeFileSync(join(here, "RESULTS.md"), lines.join("\n") + "\n");
  log("wrote", join(here, "RESULTS.md"));
}

function recommendation(promptRows, settleRows, concRows) {
  const best = new Map();
  for (const r of promptRows.filter((x) => x.ok)) {
    const key = `${r.fixture}/${r.mode}`;
    const cur = best.get(key);
    if (!cur || r.score > cur.score) best.set(key, r);
  }
  const winners = [...best.values()];
  const counts = new Map();
  for (const w of winners) counts.set(w.id, (counts.get(w.id) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const out = [];
  if (ranked.length) {
    const [topId, n] = ranked[0];
    out.push(`- Best prompt variant overall: **${topId}** (won ${n}/${winners.length} cases).`);
  }
  const failures = promptRows.filter((r) => !r.ok);
  out.push(`- Delivery: ${promptRows.length - failures.length}/${promptRows.length} runs produced an artifact.`);
  if (settleRows.length) {
    const ok = settleRows.filter((r) => r.ok);
    const fastest = ok.slice().sort((a, b) => (a.jobMs || a.wallMs) - (b.jobMs || b.wallMs))[0];
    const byMs = new Map();
    for (const r of ok) {
      const s = byMs.get(r.settleMs) ?? { score: 0, lat: 0, n: 0 };
      s.score += r.score;
      s.lat += r.jobMs || r.wallMs;
      s.n += 1;
      byMs.set(r.settleMs, s);
    }
    const bestSettle = [...byMs.entries()]
      .map(([ms, s]) => ({ ms, score: s.score / s.n, lat: s.lat / s.n }))
      .sort((a, b) => b.score - a.score || a.lat - b.lat)[0];
    out.push(`- Fastest single run: ${(fastest.jobMs / 1000).toFixed(1)}s at settleMs=${fastest.settleMs}.`);
    if (bestSettle) out.push(`- Best score/latency tradeoff at settleMs=**${bestSettle.ms}** (score ${Math.round(bestSettle.score)}, ${(bestSettle.lat / 1000).toFixed(1)}s mean).`);
  }
  if (concRows.length) {
    const ok = concRows.filter((r) => r.ok).length;
    out.push(`- Two jobs in one chat: ${ok}/${concRows.length} finished. ${ok === concRows.length ? "Safe to raise maxConcurrent." : "Keep maxConcurrent=1."}`);
  }
  return out.join("\n");
}

// ── run ─────────────────────────────────────────────────────────────────────
if (only === "fixtures" || only === "all") await ensureFixtures();
if (only === "prompts" || only === "all") await promptsMatrix();
if (only === "modes" || only === "all") await modesCheck();
if (only === "perf" || only === "all") await perfMatrix();
if (only === "concurrency" || only === "all") await concurrencyTest();
if (only !== "fixtures") report();
