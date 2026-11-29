/**
 * Deterministic scoring for a transcription run.
 *
 * Every check is a small, explainable rule derived from what a caller actually
 * cares about: did a file arrive, is it clean Markdown (not a chat dump, not a
 * second YAML block), did it keep the facts (names + numbers), is it in the
 * right language, and does it follow the shape its mode promises.
 *
 * Checks award **partial** credit rather than pass/fail: a variant that keeps
 * 80 % of the names should not tie with one that keeps 100 %. Without that,
 * every run of a good model scores 100 and the matrix cannot pick a winner —
 * which is exactly what happened on the first run of this harness.
 *
 * Weights sum to 100, so a single number is comparable across variants.
 */

const AR = /[\u0600-\u06FF]/g;

/**
 * Modes whose output is a *document about* the recording rather than a
 * transcript of it. Their length is allowed to exceed the source.
 */
const STRUCTURED_MODES = new Set(["lecture", "summary", "meeting", "bullets", "qa", "interview"]);

/**
 * Hesitation markers only. Egyptian discourse words like "بص" / "طبعا" / "خلاص"
 * are real vocabulary and a clean transcript may legitimately keep them, so
 * counting them as filler punishes correct output.
 */
const AR_FILLERS = /(?:^|\s)(يعني|اه|آه|امم|ايه|بقى|ااا|ايه ده)(?=\s|$)/g;
const EN_FILLERS = /\b(um+|uh+|erm+|you know|i mean)\b/gi;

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

/**
 * Consonant skeleton of a word.
 *
 * Arabic inflection mostly moves the long vowels: "تحليل" (a test) and
 * "التحاليل" (tests) share every consonant. Comparing skeletons is what makes a
 * correct transcript score as correct instead of "missing the word".
 */
function bare(t) {
  return t.replace(/[اأإآوىي]/g, "").replace(/ة/g, "ه");
}

/**
 * Does one expected phrase survive in the body?
 *
 * A term may be given as an array of acceptable spellings, because the same
 * word arrives differently depending on the mode: a transcript writes what was
 * heard (`بريرينال`) while notes may add the Latin original in brackets. Scoring
 * only the Latin form marked a correct transcript as half-missing.
 */
function phraseScore(hay, phrase) {
  const forms = Array.isArray(phrase) ? phrase : [phrase];
  const best = forms.reduce((score, form) => {
    const tokens = norm(form).split(" ").filter(Boolean);
    if (!tokens.length) return score;
    const matched = tokens.filter((t) => {
      const b = bare(t);
      return b.length >= 2 && hay.includes(b);
    }).length;
    return Math.max(score, matched / tokens.length);
  }, 0);
  return best;
}

/**
 * Fraction of expected phrases that appear in the body.
 *
 * Exact substring matching was the first implementation and it scored
 * "التحليل" as missing when the transcript said "التحاليل" — a correct
 * transcript marked wrong, which then looked like a prompt problem.
 */
export function recall(body, expected = []) {
  if (!expected.length) return 1;
  const hay = bare(norm(body));
  return expected.reduce((s, e) => s + phraseScore(hay, e), 0) / expected.length;
}

export function numbersPresent(body, numbers = []) {
  if (!numbers.length) return 1;
  const clean = body
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[,٬]/g, "");
  const hits = numbers.filter((n) => clean.includes(String(n)));
  return hits.length / numbers.length;
}

export function fillerRatio(text) {
  const words = countWords(text);
  if (!words) return 0;
  const ar = (text.match(AR_FILLERS) ?? []).length;
  const en = (text.match(EN_FILLERS) ?? []).length;
  return (ar + en) / words;
}

/** 1 inside [lo, hi], decaying linearly to 0 at the outer bounds. */
function bandScore(x, lo, hi, hardLo, hardHi) {
  if (x >= lo && x <= hi) return 1;
  if (x < lo) return Math.max(0, (x - hardLo) / (lo - hardLo));
  return Math.max(0, (hardHi - x) / (hardHi - hi));
}

/**
 * @param {object} run
 * @param {string} run.markdown        final .md returned by the MCP tool
 * @param {string[]} run.chatTexts     every text message Instinct sent for the job
 * @param {number} run.durationSec     audio duration
 * @param {object} run.fixture         { expected: string[], numbers: number[], lang: "ar"|"en", words: number }
 * @param {string} run.mode
 * @param {string} [run.token]         job token, to check the chat echo
 */
export function scoreRun(run) {
  const { markdown = "", chatTexts = [], fixture = {}, mode = "clean", durationSec = 0, token } = run;
  // Our wrapper always writes frontmatter; the body is everything after the
  // closing ---, which buildTranscriptMarkdown puts right after the header.
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
  const words = countWords(body);
  const checks = [];

  /** @param {number} frac 0..1 */
  const add = (name, weight, frac, detail = "") => {
    const f = Math.max(0, Math.min(1, Number.isFinite(frac) ? frac : 0));
    checks.push({ name, weight, frac: Number(f.toFixed(3)), earned: Math.round(weight * f), ok: f >= 0.999, detail });
  };

  add("delivered", 8, words >= 10 ? 1 : words / 10, `${words} words`);

  // A document that begins with a YAML block means Instinct ignored the "no
  // frontmatter" rule and we leaked a second header.
  const yamlLeak = /^\s*---\s*\r?\n[\s\S]{0,300}?\r?\n---/.test(body) || /^\s*job:\s*\S+/m.test(body.slice(0, 200));
  add("no_frontmatter_leak", 8, yamlLeak ? 0 : 1);

  // The artifact carries the payload; chat should be one line. Full credit up
  // to 20 words, nothing past 120.
  const longestChat = Math.max(0, ...chatTexts.map((t) => countWords(t)));
  add("chat_stays_short", 8, longestChat <= 20 ? 1 : bandScore(longestChat, 0, 20, 0, 120), `longest chat line: ${longestChat} words`);

  const kw = recall(body, fixture.expected);
  add("keyword_recall", 20, kw, `${Math.round(kw * 100)}% of expected names/terms`);

  const num = numbersPresent(body, fixture.numbers);
  add("number_recall", 14, num, `${Math.round(num * 100)}% of expected numbers`);

  // `translate_en` is specified as (1) the original and (2) the translation.
  // Judging the whole document marks a correct 50/50 bilingual output as
  // "wrong language" and twice the source length. Judge the translation only.
  const judged = mode === "translate_en" ? translationSection(body) : body;
  const ar = arabicRatio(judged);
  // `translate_en` targets English whatever the source language was.
  const wantArabic = mode === "translate_en" ? false : fixture.lang === "ar";
  const langFrac = wantArabic ? bandScore(ar, 0.6, 1, 0.2, 1.01) : bandScore(ar, 0, 0.25, -0.01, 0.7);
  add("language_match", 8, langFrac, `arabic ratio ${ar.toFixed(2)}`);

  // Coverage catches truncation (too short) and invention (far too long). The
  // band has to depend on the mode: a lecture note legitimately adds headings,
  // a comparison table, exam points and a summary, so 1.5–1.8x the spoken word
  // count is normal output, not bloat. Judging it with the plain-transcript band
  // cost a good note 4/10 of this check.
  // The subtitle mode is specified to include the SRT block *and* the plain
  // transcript, so its body is legitimately ~2x the source. Measure the prose.
  const coverageWords =
    mode === "subtitle"
      ? countWords(body.replace(/```srt[\s\S]*?```/g, ""))
      : mode === "translate_en"
        ? countWords(judged)
        : words;
  const coverage = fixture.words ? coverageWords / fixture.words : 1;
  const coverageBand = STRUCTURED_MODES.has(mode)
    ? [0.55, 2.2, 0.25, 3.5]
    : mode === "translate_en"
      ? // A translation legitimately changes length; only catch a stub or a dump.
        [0.35, 1.6, 0.15, 2.6]
      : [0.7, 1.45, 0.3, 2.4];
  add("coverage", 10, bandScore(coverage, ...coverageBand), `${coverage.toFixed(2)}x of source`);

  add("not_truncated", 4, /\b(truncated|continued in next|\.\.\.\s*$)/i.test(body.slice(-80)) ? 0 : 1);

  add("structure", 8, structureScore(body, mode, fixture), `mode ${mode}`);
  add("duration_reported", 4, durationSec > 0 ? 1 : 0, `${durationSec}s`);

  // Filler handling is the sharpest difference between modes: "clean" must
  // remove them, "verbatim" must keep them. This is what tells a real clean
  // transcript from a relabelled verbatim one.
  const fr = fillerRatio(body);
  if (mode === "verbatim") {
    add("fillers_kept", 6, fr > 0 ? 1 : 0.5, `${(fr * 100).toFixed(1)}% fillers`);
  } else if (["clean", "summary", "lecture", "bullets", "meeting", "qa", "interview"].includes(mode)) {
    add("fillers_removed", 6, fr <= 0.005 ? 1 : bandScore(fr, 0, 0.005, 0, 0.04), `${(fr * 100).toFixed(1)}% fillers`);
  }

  if (token) add("token_echo", 2, chatTexts.some((t) => String(t).includes(token)) ? 1 : 0, "tag echoed in chat");

  const earned = checks.reduce((s, c) => s + c.earned, 0);
  const total = checks.reduce((s, c) => s + c.weight, 0);
  return { score: Math.round((earned / total) * 100), earned, total, checks, words };
}

/** 0..1: how much of the shape this mode promises is actually there. */
function structureScore(body, mode, fixture = {}) {
  const headings = (body.match(/^#{1,4}\s+\S/gm) ?? []).length;
  const bullets = (body.match(/^\s*(?:[-*•]|\d+[.)])\s+\S/gm) ?? []).length;
  const tables = (body.match(/^\|.*\|$/gm) ?? []).length;
  // "**س:**" is the shape a real answer takes; `^\s*س` alone missed it and
  // scored a perfectly good Q&A document 0/8 on structure.
  const qa = /^[\s>*_-]*(?:\*\*)?(?:س|Q)\d?\s*(?:\*\*)?\s*[:.)]/m.test(body);
  switch (mode) {
    case "lecture":
      // What the mode actually promises: a study note with a title, objectives,
      // organised explanation, definitions, comparison table, numbers, exam
      // points and a summary. Scoring compliance beats scoring heading counts.
      return lectureRubric(body, fixture);
    case "summary":
      return Math.min(1, headings / 2);
    case "meeting":
      return Math.max(Math.min(1, headings / 3), tables >= 3 ? 1 : tables / 3);
    case "subtitle":
      return /```srt|^\d+\s*\n\d{2}:\d{2}/m.test(body) ? 1 : 0;
    case "interview":
      return qa ? 1 : 0;
    case "bullets":
      return Math.min(1, bullets / 6);
    case "qa":
      return qa ? Math.min(1, (bullets + headings) / 5) : 0;
    default:
      // A plain transcript: real prose and not over-sectioned.
      return words(body) > 20 && headings <= 12 ? 1 : 0.4;
  }
}

function words(text) {
  return countWords(text);
}

/**
 * Everything after the "Section 2 / القسم الثاني / English translation"
 * heading, i.e. the half of a bilingual document that should be English.
 */
function translationSection(body) {
  const m = /^#{0,4}\s*(?:Section\s*2|القسم\s*(?:2|الثاني)|English translation)\s*:?[^\n]*$/im.exec(body);
  return m ? body.slice(m.index + m[0].length) : body;
}

/** Compliance with the eight sections MODE_SPEC.lecture promises. */
const LECTURE_RUBRIC = [
  // "عنوان" means a title, which a real note writes as `# عنوان المحاضرة` —
  // requiring the literal word marked a correct H1 as missing.
  [/^(?:#{1,4}\s+\S|\s*.*(?:العنوان|عنوان)\s*:)/m, "title"],
  [/أهداف|الأهداف|objectives?/i, "objectives"],
  [/^#{1,4}\s+\S/m, "sections"],
  [/تعريف|تعاريف|definitions?/i, "definitions"],
  [/^\|.*\|$/m, "table"],
  [/\d|\d/, "numbers"],
  [/امتحان|امتحاني|exam|سؤال/i, "exam points"],
  [/ملخص|خلاصة|summary|takeaway/i, "summary"],
];

/**
 * Compliance with the sections the lecture mode promises.
 *
 * A fixture may opt out of a section it cannot support: a 95-word recording
 * that never defines a term cannot produce definitions, and asking for them
 * only invites the model to invent one. `skipSections` names what the material
 * does not contain, so the score measures the model instead of the audio.
 */
function lectureRubric(body, fixture = {}) {
  const skip = new Set(fixture.skipSections ?? []);
  const required = LECTURE_RUBRIC.filter(([, key]) => !skip.has(key));
  if (!required.length) return 1;
  return required.filter(([re]) => re.test(body)).length / required.length;
}

/** Latency score: full marks under 40s, zero at 150s, linear between. */
export function latencyScore(ms) {
  const s = ms / 1000;
  if (s <= 40) return 100;
  if (s >= 150) return 0;
  return Math.round(100 - ((s - 40) / 110) * 100);
}
