/**
 * Deterministic scoring for a transcription run.
 *
 * Every check is a small, explainable rule derived from what a caller actually
 * cares about: did a file arrive, is it clean Markdown (not a chat dump, not a
 * second YAML block), did it keep the facts (names + numbers), is it in the
 * right language, and does it follow the shape its mode promises.
 *
 * Weights sum to 100 so a single number is comparable across prompt variants.
 */

const AR = /[\u0600-\u06FF]/g;

/** Arabic filler words a clean transcript should drop and a verbatim one must keep. */
const AR_FILLERS = /\b(يعني|اه|آه|امم|ايه|بقى|خلاص|طبعا|بص)\b/g;
const EN_FILLERS = /\b(um+|uh+|erm+|you know|i mean|like,)\b/gi;

export function fillerRatio(text) {
  const words = countWords(text);
  if (!words) return 0;
  const ar = (text.match(AR_FILLERS) ?? []).length;
  const en = (text.match(EN_FILLERS) ?? []).length;
  return (ar + en) / words;
}

export function arabicRatio(text) {
  const letters = (text.match(/[A-Za-z\u0600-\u06FF]/g) ?? []).length;
  if (!letters) return 0;
  return (text.match(AR) ?? []).length / letters;
}

export function countWords(text) {
  return (text.trim().match(/[^\s]+/g) ?? []).length;
}

function norm(s) {
  return s
    .toLowerCase()
    .replace(/[إأآا]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[\u064B-\u0652]/g, "")
    .replace(/[^\w\u0600-\u06FF]+/g, " ")
    .trim();
}

/** Fraction of expected phrases that appear in the body (order-insensitive, tashkeel-insensitive). */
export function recall(body, expected = []) {
  if (!expected.length) return 1;
  const hay = norm(body);
  const hits = expected.filter((e) => hay.includes(norm(e)));
  return hits.length / expected.length;
}

export function numbersPresent(body, numbers = []) {
  if (!numbers.length) return 1;
  const clean = body.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[,٬]/g, "");
  const hits = numbers.filter((n) => clean.includes(String(n)));
  return hits.length / numbers.length;
}

/**
 * @param {object} run
 * @param {string} run.markdown        final .md returned by the MCP tool
 * @param {string[]} run.chatTexts     every text message Instinct sent for the job
 * @param {number} run.durationSec     audio duration
 * @param {object} run.fixture         { expected: string[], numbers: number[], lang: "ar"|"en", words: number }
 * @param {string} run.mode
 */
export function scoreRun(run) {
  const { markdown = "", chatTexts = [], fixture = {}, mode = "clean", durationSec = 0, token } = run;
  // Our wrapper always writes frontmatter; the body is everything after the
  // closing ---, which buildTranscriptMarkdown puts right after the header.
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
  const words = countWords(body);
  const checks = [];
  const add = (name, weight, ok, detail = "") => checks.push({ name, weight, ok: Boolean(ok), detail });

  add("delivered", 10, words >= 10, `${words} words`);
  // A document that begins with a YAML block means Instinct ignored the "no
  // frontmatter" rule and we leaked a second header.
  const yamlLeak = /^\s*---\s*\r?\n[\s\S]{0,300}?\r?\n---/.test(body) || /^\s*job:\s*\S+/m.test(body.slice(0, 200));
  add("no_frontmatter_leak", 10, !yamlLeak);
  const longestChat = Math.max(0, ...chatTexts.map((t) => countWords(t)));
  add("chat_stays_short", 8, longestChat <= 120, `longest chat line: ${longestChat} words`);
  add("keyword_recall", 20, recall(body, fixture.expected) >= 0.7, `${Math.round(recall(body, fixture.expected) * 100)}%`);
  add("number_recall", 12, numbersPresent(body, fixture.numbers) >= 0.6, `${Math.round(numbersPresent(body, fixture.numbers) * 100)}%`);
  const ar = arabicRatio(body);
  const langOk = fixture.lang === "ar" ? ar >= 0.6 : ar <= 0.25;
  add("language_match", 10, langOk, `arabic ratio ${ar.toFixed(2)}`);
  const coverage = fixture.words ? words / fixture.words : 1;
  add("coverage", 10, coverage >= 0.45 && coverage <= 2.2, `${coverage.toFixed(2)}x of source`);
  add("not_truncated", 5, !/\b(truncated|continued in next|\.\.\.\s*$)/i.test(body.slice(-80)));
  add("structure", 10, structureOk(body, mode), `mode ${mode}`);
  add("duration_reported", 5, durationSec > 0, `${durationSec}s`);
  // Filler handling is the sharpest difference between modes: "clean" must
  // remove them, "verbatim" must keep them. This is what tells a real clean
  // transcript from a relabelled verbatim one.
  const fr = fillerRatio(body);
  if (mode === "verbatim") {
    add("fillers_kept", 6, fr > 0, `${(fr * 100).toFixed(1)}% fillers`);
  } else if (["clean", "summary", "lecture", "bullets", "meeting", "qa", "interview"].includes(mode)) {
    add("fillers_removed", 6, fr <= 0.02, `${(fr * 100).toFixed(1)}% fillers`);
  }
  if (token) add("token_echo", 4, chatTexts.some((t) => String(t).includes(token)), "tag echoed in chat");

  const earned = checks.reduce((s, c) => s + (c.ok ? c.weight : 0), 0);
  const total = checks.reduce((s, c) => s + c.weight, 0);
  return { score: Math.round((earned / total) * 100), earned, total, checks, words };
}

function structureOk(body, mode) {
  const headings = (body.match(/^#{1,4}\s+\S/gm) ?? []).length;
  const bullets = (body.match(/^\s*(?:[-*•]|\d+[.)])\s+\S/gm) ?? []).length;
  switch (mode) {
    case "lecture":
      return headings >= 3 && bullets >= 5;
    case "summary":
      return headings >= 2;
    case "meeting":
      return headings >= 3 || /\|.*\|/.test(body);
    case "subtitle":
      return /```srt|^\d+\s*\n\d{2}:\d{2}/m.test(body);
    case "interview":
      return /(^|\n)\s*(س|Q)\s*[:.]/m.test(body);
    case "bullets":
      return bullets >= 6;
    case "qa":
      return /(^|\n)\s*(س|Q)\s*[:.]/m.test(body) && bullets + headings >= 5;
    default:
      return words(body) > 20 && headings <= 12;
  }
}

function words(text) {
  return countWords(text);
}

/** Latency score: full marks under 40s, zero at 150s, linear between. */
export function latencyScore(ms) {
  const s = ms / 1000;
  if (s <= 40) return 100;
  if (s >= 150) return 0;
  return Math.round(100 - ((s - 40) / 110) * 100);
}
