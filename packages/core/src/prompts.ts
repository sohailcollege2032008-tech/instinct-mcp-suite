/**
 * Prompt builders. Everything Instinct receives is built here so the wording is
 * versioned, snapshot-tested and easy to override from config.
 *
 * Contract used by every builder:
 *  - start each message with [[JOB:<token>]] so concurrent jobs can be correlated
 *  - deliver the finished artifact as ONE document named exactly <token>.<ext>
 *  - never invent content; mark unknown/unclear explicitly
 *  - keep chat text short, the artifact carries the payload
 */

export type TranscriptionMode =
  | "auto"
  | "verbatim"
  | "clean"
  | "summary"
  | "meeting"
  | "lecture"
  | "interview"
  | "subtitle"
  | "translate_ar"
  | "translate_en"
  | "bullets"
  | "qa";

export const TRANSCRIPTION_MODES: TranscriptionMode[] = ["auto", "verbatim", "clean", "summary", "meeting", "lecture", "interview", "subtitle", "translate_ar", "translate_en", "bullets", "qa"];

export interface TranscriptionParams {
  mode: TranscriptionMode;
  /** Language of the recording, or "auto". */
  language?: string;
  /** Language of the written output, when translation is wanted. */
  outputLanguage?: string;
  /** Give speakers labels (Speaker 1, Speaker 2...) when detectable. */
  speakers?: boolean;
  /** Ask for [hh:mm:ss] landmarks (approximate is fine). */
  timestamps?: boolean;
  /** Focus instructions: names, jargon, spellings. */
  glossary?: string[];
  /** Context that helps the transcriber, e.g. "medical lecture, cardiology". */
  context?: string;
  /** Extra instruction from the caller. */
  extra?: string;
  /** Source file name, for the frontmatter. */
  sourceName?: string;
  /** Token embedded in the prompt and the file name. */
  token: string;
}

const MODE_SPEC: Record<Exclude<TranscriptionMode, "auto">, string> = {
  verbatim: `MODE: VERBATIM (حرفي).
- Write every spoken word exactly as said, in the same dialect, including filler words (يعني، اه، امم), false starts and repetitions.
- Do NOT clean, summarise, merge or paraphrase anything. Do not add explanations.
- Mark unintelligible audio as [غير واضح] instead of guessing.
- Keep the original order. Paragraph every speaker turn.`,
  clean: `MODE: CLEAN TRANSCRIPT (منظّم).
- Keep the full meaning and nearly all content, but remove filler words, stutters and repetitions, and fix punctuation and sentence boundaries.
- Never add facts that were not said, never summarise away detail.
- Keep technical terms, names and numbers exactly as spoken.`,
  summary: `MODE: SUMMARY (ملخص).
- Start with a 5-8 line executive summary, then "النقاط الرئيسية" as bullets, then "التفاصيل" grouped by theme.
- Keep every number, date and name that matters. Never invent. Mark anything uncertain with (غير مؤكد).`,
  meeting: `MODE: MEETING MINUTES (محضر اجتماع).
- Sections: الغرض، الحاضرون (only speakers you can identify)، القرارات، نقاط النقاش، المهام (owner + due date when stated)، أسئلة مفتوحة.
- Attribute statements to a speaker when the audio makes it clear. Use a table for action items: | # | المهمة | المسؤول | الموعد |.
- Do not invent owners or deadlines; write "غير مذكور" when absent.`,
  lecture: `MODE: LECTURE NOTES (مذكرة محاضرة).
- Reorganise the recording into a study-ready note: عنوان، أهداف، شرح مرتب بالعناوين، تعريفات، جداول للمقارنات، أرقام ونِسَب، نقاط امتحانية، ملخص أخير.
- تعريفات: اكتب التعريفات التي قالها المحاضر فعلًا للمصطلحات الأساسية. لو المحاضر ما عرّفش مصطلحًا صريحًا، اكتب تعريفًا من الشرح نفسه فقط، وعلّم ما ليس صريحًا بكلمة (مستنتج). ممنوع تجيب تعريف من برّه التسجيل.
- Preserve the lecturer's terminology and any exam hints exactly. Do not add material that was not taught.`,
  interview: `MODE: INTERVIEW Q&A.
- Format as alternating "س: ..." / "ج: ..." using the actual questions and answers.
- Keep answers complete but remove pure filler. Note the interviewee name if introduced.`,
  subtitle: `MODE: SUBTITLES.
- Produce an SRT block (fenced with srt) with short cues (max 2 lines, ~42 chars per line).
- If exact timings are unavailable, estimate them proportionally from the audio duration and say so in one line above the block.
- Also include a plain transcript below the block.`,
  translate_ar: `MODE: TRANSCRIBE + ARABIC TRANSLATION.
- Section 1: النص الأصلي (verbatim in the spoken language).
- Section 2: الترجمة العربية (faithful, natural Egyptian Arabic unless the content is formal, then MSA).
- Never merge the two sections and never omit content.`,
  translate_en: `MODE: TRANSCRIBE + ENGLISH TRANSLATION.
- Section 1: original transcript (verbatim).
- Section 2: English translation, faithful and natural.
- Never merge the two sections.`,
  bullets: `MODE: KEY POINTS.
- A tight bullet outline of everything said, grouped under headings. Each bullet is one idea, with the speaker's own wording kept for quotes.
- Finish with "المهام/الخطوات" if any were mentioned.`,
  qa: `MODE: EXTRACT Q&A / STUDY QUESTIONS.
- Extract every question asked in the recording with its answer.
- Then add 5-10 exam-style questions answerable ONLY from this recording, with short answers.`,
};

export interface TranscriptionPromptOverrides {
  /** Replaces the opening role line ("You are transcribing..."). */
  role?: string;
  /** Replaces the numbered OUTPUT RULES block. */
  rules?: string;
  /** Per-mode replacement for the MODE block, keyed by mode name. */
  mode?: Record<string, string>;
}

export function transcriptionPrompt(p: TranscriptionParams, overrides: TranscriptionPromptOverrides = {}): string {
  const mode = p.mode;
  // Overrides may reference the job token with {{token}} so a custom rules block
  // still keeps the correlation contract.
  const fill = (s: string) => s.replaceAll("{{token}}", p.token).replaceAll("{{mode}}", mode);
  const modeBlock = fill(
    overrides.mode?.[mode] ??
      (mode === "auto"
        ? `MODE: AUTO (اختر أنت).
- First classify the recording: lecture / meeting / interview / voice-note / podcast / phone call / other.
- Then choose the single best output format for that content and say why in one line under "## نوع المخرَج".
- Use "lecture" for teaching content, "meeting" for a work discussion, "interview" for Q&A, "clean" for a normal voice note, "verbatim" when the exact wording matters (legal, quoting, language learning).`
        : MODE_SPEC[mode]),
  );

  const language = p.language && p.language !== "auto" ? `Language of the recording: ${p.language}.` : "Detect the spoken language yourself and state it.";
  const output = p.outputLanguage ? `Output language: ${p.outputLanguage}.` : "Write the output in the language that best serves the mode (Arabic content -> Arabic output unless the mode says otherwise).";
  const speakers = p.speakers ? "Label speakers as Speaker 1 / Speaker 2 when the voices are distinguishable." : "";
  const timestamps = p.timestamps ? "Add an approximate [hh:mm:ss] landmark at the start of each major section or every ~2 minutes." : "";
  const glossary = p.glossary?.length ? `Spell these exactly as given: ${p.glossary.join(", ")}.` : "";
  const context = p.context ? `Context that must guide your understanding: ${p.context}` : "";
  const extra = p.extra ? `Additional instruction: ${p.extra}` : "";
  const source = p.sourceName ? `Source file: ${p.sourceName}` : "";

  return [
    `[[JOB:${p.token}]]`,
    overrides.role ? fill(overrides.role) : `You are transcribing an audio/video recording. ${language}`,
    modeBlock,
    output,
    speakers,
    timestamps,
    glossary,
    context,
    extra,
    source,
    ``,
    overrides.rules
      ? fill(overrides.rules)
      : [
        `OUTPUT RULES (non-negotiable):`,
        `1. Deliver the result as ONE Markdown document. Do not paste the whole transcript into the chat.`,
        `2. If you can choose the file name, name it exactly ${p.token}.md. Any name is acceptable if the platform assigns it.`,
        `3. Never invent words, names or numbers. If a passage is inaudible write [غير واضح] (or [inaudible]) and keep going.`,
        `4. Begin every chat message you send for this job with [[JOB:${p.token}]].`,
        `5. When the file is ready, send it as a document with a one-line note. That file is the deliverable.`,
        `6. Do not add a YAML frontmatter. If you want to report transcription confidence, put "Confidence: high|medium|low" on the first line of the document.`,
      ].join("\n"),
  ]
    .filter(Boolean)
    .join("\n");
}

/** Convert the flat `prompts` config map into per-mode overrides. */
export function promptOverridesFromConfig(prompts: Record<string, string> | undefined): TranscriptionPromptOverrides {
  const out: TranscriptionPromptOverrides = {};
  for (const [key, value] of Object.entries(prompts ?? {})) {
    if (!value) continue;
    if (key === "role") out.role = value;
    else if (key === "rules") out.rules = value;
    else if (key.startsWith("mode.")) {
      out.mode ??= {};
      out.mode[key.slice("mode.".length)] = value;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ voice */

export type VoiceStyle =
  | "narration"
  | "news"
  | "storyteller"
  | "teacher"
  | "advertisement"
  | "audiobook"
  | "conversational"
  | "documentary"
  | "corporate"
  | "kids"
  | "announcement"
  | "podcast";

export interface VoiceParams {
  text: string;
  token: string;
  language?: string;
  /** Dialect/accent, e.g. "Egyptian Arabic", "MSA", "American English". */
  accent?: string;
  /** A description ("warm middle-aged male") or a named voice. */
  voice?: string;
  gender?: "male" | "female" | "neutral";
  age?: "child" | "teen" | "young adult" | "adult" | "middle-aged" | "elderly";
  style?: VoiceStyle;
  emotion?: string;
  /** 0-10 */
  energy?: number;
  /** 0.5-2.0, 1 = natural */
  pace?: number;
  pitch?: "low" | "natural" | "high";
  /** Seconds; the model is asked to fit the script to it. */
  targetDurationSec?: number;
  /** Words to stress. */
  emphasis?: string[];
  /** [{word, sayAs}] pronunciation fixes. */
  pronunciation?: Array<{ word: string; sayAs: string }>;
  /** Pauses described inline, e.g. after a sentence. */
  pauseAfter?: Array<{ after: string; ms: number }>;
  takes?: number;
  /** Intro/outro silence in ms. */
  leadInMs?: number;
  leadOutMs?: number;
  /** "voice_note" asks for a native voice message; "audio_file" for a document. */
  delivery?: "voice_note" | "audio_file";
  format?: "ogg" | "mp3" | "wav";
  /** Extra directorial note. */
  extra?: string;
}

export function voicePrompt(p: VoiceParams): string {
  const takes = p.takes && p.takes > 1 ? `Produce ${p.takes} takes, clearly numbered (Take 1, Take 2...), and send them as separate audio messages.` : "";
  const pace = p.pace ? `${p.pace.toFixed(2)}x (${p.pace < 0.9 ? "slower" : p.pace > 1.1 ? "faster" : "natural"})` : "natural";
  const energy = typeof p.energy === "number" ? `${p.energy}/10` : "natural";
  const pron = p.pronunciation?.length
    ? `Pronounce these exactly: ${p.pronunciation.map((x) => `"${x.word}" as "${x.sayAs}"`).join("; ")}.`
    : "";
  const pauses = p.pauseAfter?.length
    ? `Add pauses: ${p.pauseAfter.map((x) => `${x.ms}ms after "${x.after}"`).join("; ")}.`
    : "";
  const emphasis = p.emphasis?.length ? `Stress these words: ${p.emphasis.join(", ")}.` : "";
  const duration = p.targetDurationSec ? `Target length: about ${p.targetDurationSec} seconds. Do not cut content to hit it; adjust pace and pauses.` : "";
  const delivery = p.delivery === "audio_file" ? "Deliver as an audio file (document), not a voice note." : "Deliver as a native voice note.";

  return [
    `[[JOB:${p.token}]]`,
    `Perform the following script as a voice actor. This is a text-to-speech performance task, not a conversation.`,
    `Language / accent: ${p.accent ?? p.language ?? "Egyptian Arabic"}.`,
    `Voice: ${p.voice ?? "choose a voice that fits the brief"}.${p.gender ? ` Gender: ${p.gender}.` : ""}${p.age ? ` Age: ${p.age}.` : ""}`,
    `Style: ${p.style ?? "narration"}. Emotion: ${p.emotion ?? "natural and engaged"}. Energy: ${energy}. Pace: ${pace}. Pitch: ${p.pitch ?? "natural"}.`,
    p.leadInMs ? `Leave ${p.leadInMs}ms of silence at the start.` : "",
    p.leadOutMs ? `Leave ${p.leadOutMs}ms of silence at the end.` : "",
    emphasis,
    pron,
    pauses,
    duration,
    takes,
    p.extra ? `Director's note: ${p.extra}` : "",
    ``,
    `SCRIPT (read exactly this, do not add or remove words):`,
    `<<<`,
    p.text.trim(),
    `>>>`,
    ``,
    `OUTPUT RULES:`,
    `1. Begin every chat message for this job with [[JOB:${p.token}]].`,
    `2. ${delivery}${p.format ? ` Preferred container: ${p.format}.` : ""}`,
    `3. Do not add music, sound effects or a different script unless explicitly asked.`,
    `4. If a word is ambiguous, ask one short question instead of guessing.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/* ------------------------------------------------------------------ image */

export type ImagePurpose = "poster" | "thumbnail" | "logo" | "product" | "illustration" | "character" | "ui" | "social" | "photo" | "diagram" | "other";
export type AspectRatio = "1:1" | "4:5" | "3:4" | "2:3" | "9:16" | "16:9" | "3:2" | "4:3" | "21:9";

export interface ImageParams {
  prompt: string;
  token: string;
  purpose?: ImagePurpose;
  style?: string;
  medium?: string;
  composition?: string;
  camera?: string;
  lighting?: string;
  mood?: string;
  palette?: string[];
  background?: string;
  aspect?: AspectRatio;
  /** Long edge target in px, when the model honours it. */
  resolution?: number;
  negative?: string;
  textInImage?: { text: string; placement?: string; fontStyle?: string };
  referencePaths?: string[];
  variations?: number;
  /** Curation loop settings. */
  curate?: boolean;
  maxRounds?: number;
  /** Minimum judge score 0-10. */
  minScore?: number;
  /** Things the image must contain, used by the judge. */
  mustInclude?: string[];
  /** Things that must not appear. */
  mustAvoid?: string[];
  extra?: string;
}

export function imagePrompt(p: ImageParams): string {
  const parts: string[] = [];
  parts.push(`[[JOB:${p.token}]]`);
  parts.push(`Create an image that matches this brief exactly.`);
  parts.push(`SUBJECT: ${p.prompt.trim()}`);
  if (p.purpose) parts.push(`PURPOSE: ${p.purpose}.`);
  if (p.style) parts.push(`STYLE: ${p.style}.`);
  if (p.medium) parts.push(`MEDIUM: ${p.medium}.`);
  if (p.composition) parts.push(`COMPOSITION: ${p.composition}.`);
  if (p.camera) parts.push(`CAMERA: ${p.camera}.`);
  if (p.lighting) parts.push(`LIGHTING: ${p.lighting}.`);
  if (p.mood) parts.push(`MOOD: ${p.mood}.`);
  if (p.palette?.length) parts.push(`PALETTE: ${p.palette.join(", ")}.`);
  if (p.background) parts.push(`BACKGROUND: ${p.background}.`);
  if (p.aspect) parts.push(`ASPECT RATIO: ${p.aspect} (non-negotiable).`);
  if (p.resolution) parts.push(`RESOLUTION: long edge about ${p.resolution}px.`);
  if (p.textInImage?.text) {
    parts.push(`TEXT IN IMAGE: render the exact text "${p.textInImage.text}"${p.textInImage.placement ? `, placed ${p.textInImage.placement}` : ""}${p.textInImage.fontStyle ? `, ${p.textInImage.fontStyle}` : ""}. Spell it letter by letter in your head before rendering; no typos, no extra words.`);
  }
  if (p.mustInclude?.length) parts.push(`MUST INCLUDE: ${p.mustInclude.join("; ")}.`);
  if (p.mustAvoid?.length) parts.push(`MUST AVOID: ${p.mustAvoid.join("; ")}.`);
  if (p.negative) parts.push(`NEGATIVE: ${p.negative}.`);
  if (p.referencePaths?.length) parts.push(`Use the attached reference image(s) for identity/style/consistency. Do not copy them literally.`);
  if (p.variations && p.variations > 1) parts.push(`Produce ${p.variations} distinct variations, numbered, as separate images.`);
  if (p.extra) parts.push(`EXTRA: ${p.extra}`);
  parts.push(``);
  parts.push(`OUTPUT RULES:`);
  parts.push(`1. Begin every chat message for this job with [[JOB:${p.token}]].`);
  parts.push(`2. Send the finished image as an image/photo (not a link, not a description).`);
  parts.push(`3. Do not add a watermark, signature or border unless asked.`);
  parts.push(`4. If the brief is impossible or self-contradictory, say what conflicts in one line instead of silently ignoring a requirement.`);
  if (p.curate) parts.push(`5. This job will be reviewed against the brief. Expect a revision request with concrete fixes.`);
  return parts.join("\n");
}

export interface ImageJudgeParams {
  token: string;
  brief: ImageParams;
  round: number;
  previousIssues?: string[];
}

/** Sent WITH the image attached: ask Instinct to grade its own output against the brief. */
export function imageJudgePrompt(p: ImageJudgeParams): string {
  const checklist: string[] = [];
  checklist.push(`SUBJECT: ${p.brief.prompt}`);
  if (p.brief.purpose) checklist.push(`PURPOSE: ${p.brief.purpose}`);
  if (p.brief.style) checklist.push(`STYLE: ${p.brief.style}`);
  if (p.brief.aspect) checklist.push(`ASPECT RATIO: ${p.brief.aspect}`);
  if (p.brief.palette?.length) checklist.push(`PALETTE: ${p.brief.palette.join(", ")}`);
  if (p.brief.textInImage?.text) checklist.push(`TEXT must read exactly: "${p.brief.textInImage.text}"`);
  if (p.brief.mustInclude?.length) checklist.push(`MUST INCLUDE: ${p.brief.mustInclude.join("; ")}`);
  if (p.brief.mustAvoid?.length) checklist.push(`MUST AVOID: ${p.brief.mustAvoid.join("; ")}`);

  return [
    `[[JOB:${p.token}]]`,
    `You are a strict art director reviewing an image against its brief. The image is attached.`,
    `Round: ${p.round}.`,
    `BRIEF:`,
    ...checklist.map((c) => `- ${c}`),
    p.previousIssues?.length ? `Issues that were supposed to be fixed: ${p.previousIssues.join("; ")}` : "",
    ``,
    `Answer with ONE JSON object and nothing else:`,
    `{"score": 0-10, "verdict": "pass"|"revise", "matches": ["..."], "issues": ["..."], "fix_prompt": "a concrete, self-contained instruction to fix the issues, or empty string", "text_check": "ok"|"wrong"|"absent"}`,
    `Be harsh: a score >= 8 means it could ship as-is. Do not be polite.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Ask for a metadata-only header from a returned transcript, used to score quality. */
export function frontmatterToken(token: string): string {
  return `[[JOB:${token}]]`;
}

export function newToken(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < 8; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}
