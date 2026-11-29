# AGENTS.md — playbook for AI agents

You are reading the operating instructions for the Instinct MCP servers. Follow this file before calling a tool; it encodes the failure modes that are not obvious from the schemas.

---

## 0. Check first, always

Before your first real call in a session:

```
instinct_doctor()                 # config, ffmpeg, channel, chat
```

If it reports a problem, call `instinct_setup_plan()` and give the human the exact command from it. **Do not hand-write config JSON guesses** and do not ask for API keys — Instinct has no API; the chain is your own messaging account.

`instinct_doctor({ probe: true })` sends one harmless message. Use it when the channel is cold (fresh login, new machine) or after any auth change. It costs one round trip (~15 s) and prevents a wasted real job.

---

## 1. Pick the right tool

| The human wants | Tool | First param to get right |
|---|---|---|
| A recording turned into text | `transcribe` | `mode` (default `auto`) |
| A lecture → study notes | `transcribe` | `mode: "lecture"` |
| A meeting → minutes/decisions | `transcribe` | `mode: "meeting"`, `speakers: true` |
| Subtitles for a video | `transcribe` | `mode: "subtitle"` |
| Translation | `transcribe` | `mode: "translate_ar" / "translate_en"` |
| A batch of files | `transcribe_many` | `sources` (≤20, ~10 is sane) |
| Narration / voiceover | `generate_voice` | `voice`, `style`, `emotion` |
| Fix the previous take | `revise_voice` | `job_id` + plain-language `feedback` |
| A picture | `generate_image` | `prompt` + `purpose`, then style params |
| Change an existing picture | `edit_image` | `image_path` + concrete `instruction` |

Never invent a tool. Never call the channel MCP directly to "help" — the runner owns the chat, and a second sender breaks correlation.

---

## 2. Transcription: choose `mode` deliberately

`auto` is correct for a one-off: it classifies the audio and picks the shape. Choose explicitly when the output shape is part of the request:

- **`clean`** — normal speech, filler removed, meaning intact. Best default for voice notes.
- **`verbatim`** — exact words including fillers. Use when quoting matters (legal, language learning, "what exactly did he say").
- **`lecture`** — reorganized into study notes with headings, tables, exam points.
- **`meeting`** — purpose/attendees/decisions/action items, with a table of owners and dates.
- **`interview`** — alternating Q/A.
- **`summary`** — executive summary + key points + detail by theme. Use when the human says "just tell me what it says".
- **`bullets`** — key-point outline.
- **`qa`** — extract Q&A plus exam-style questions answerable only from the recording.
- **`subtitle`** — an SRT block plus a plain transcript.
- **`translate_ar` / `translate_en`** — two sections, original + translation.

**Always pass what you know:**

- `language` — the spoken language (`ar-EG`, `en`, …). Guessing wrong is the single most expensive mistake; `auto` only works if the audio is clear.
- `glossary` — names and jargon whose spelling must be exact (`["محمد منصور", "pre-renal"]`). This fixes the most common defect: a correct transcript with wrong names.
- `context` — one line about the recording ("medical lecture, kidney failure, second-year students"). It measurably improves structure.
- `speakers: true` — only when several people talk and attribution matters.
- `timestamps: true` — only when the human will navigate the audio.

For a long file, pass `wait: false`, keep the job id, and poll `get_transcript`. Blocking is fine for a single short note; it is not fine for a 90-minute lecture inside a chat turn.

---

## 3. Voice: dry run before spending a take

Every `generate_voice` call is a real performance that takes ~25–40 s. Before an expensive one:

```
voice_recipe({ text, voice, style, emotion, … })
```

Read the composed prompt. If the direction is ambiguous ("make it good"), fix it before spending the take — `style: "conversational"`, `emotion: "warm"`, `pace: "measured"` are far more actionable than adjectives.

Rules that save takes:

- **Put pronunciation hints inline** for names and acronyms (`pronunciation: { "Instinct": "IN-stinkt" }`).
- **`takes: 2`** only when the human will pick — otherwise it doubles the wait for a file nobody compares.
- **`revise_voice` for changes, never a fresh `generate_voice`.** The revision carries the original script, so wording is preserved.
- **Check the QA block.** `true peak ≥ -0.1 dBFS` and silence ratio above ~45 % are real defects; report them instead of shipping quietly.
- **`delivery: "audio_file"`** for anything a human will download; voice notes are for chat-native replies.

---

## 4. Image: brief, curate, then trust the verdict

Curation is on by default and it is the point of this server. Do not disable it to "go faster" unless the human asked for a draft.

- Fill `purpose` (what the image is *for*) — it changes composition more than any style word.
- Use `must_include` / `must_avoid` as hard constraints; the director checks them.
- **Text in an image**: put the exact string in `text_in_image` and expect one revision. If spelling still fails after `max_rounds`, say so — do not present a misspelled image as done.
- `reference_paths` ground style; the first reference is the payload, the rest are extras.
- `image_recipe` prints the composed prompt with no generation. Use it when the brief is vague.

Report the curation result honestly: "passed on round 2, score 9/10" is useful; "here's your image" hides a compromise.

---

## 5. Reading results

`transcribe` / `get_transcript` return:

```
artifact   absolute path to the .md
markdown   the same content inline (when small enough)
bytes      file size
summary    "43 words, auto, 0 min"
notes      quality warnings — read them
events     the timeline (send → first reply → download → done)
```

`notes` is not decoration. `Suspiciously short: 12 words for 180s` means the artifact is probably wrong — say so instead of pasting it as a transcript.

Voice returns `files` (audio + `voice.md`) and `qa`. Image returns `files` and the `curation` report.

---

## 6. When it fails

| Error | What it means | What to do |
|---|---|---|
| `Instinct returned no audio` / `no image` / `no document` | The reply arrived but no usable file | Retry once (the runner already nudges). If it persists, `instinct_job_status` and read `events` |
| `job ended as timeout` | Instinct never finished within `timeoutMs` | Check the chat — is the account rate-limited? Retry with a shorter file |
| `chat` unresolved | Wrong name / never messaged | Ask the human to send Instinct one message |
| `ffmpeg not found` | Missing dependency | Install ffmpeg |
| `Unknown mode` | Typo in `mode` | Use one of the 12 documented modes |
| Artifact exists but content is wrong | Prompt/params, not plumbing | Check `language`, `glossary`, `context`; `voice_recipe`/`image_recipe` shows what was actually asked |

Do not retry more than twice. Two failures with the same input means the input or the channel is wrong, not luck.

---

## 7. Working with a human

- **Do not dump a whole transcript into chat.** Save the `.md`, report the path, quote one or two lines if asked.
- **State the cost** of long jobs: "this is a 90-minute lecture, it will take a few minutes".
- **Never send anything to anybody else.** These tools talk to the human's own Instinct chat; they are not a channel to third parties.
- **Verify before claiming success**: the artifact path must exist and the summary must match what you asked for.

---

## 8. Batch etiquette

`transcribe_many` queues jobs; the runner serialises them in one chat by default.

- 10 files is a good default; 20 is the hard cap.
- Poll with `get_transcript` per job; do not poll in a tight loop (every 10–20 s is right).
- A failed job in a batch does not stop the others — report per-file outcomes.
- Do not mix very different languages/modes into one batch; per-mode prompt blocks are clearer one call at a time.
