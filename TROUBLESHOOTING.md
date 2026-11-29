# Troubleshooting

Every entry here is a real failure seen while building and running this suite, with the diagnostic that identifies it.

---

## Diagnose in this order

```bash
instinct-transcribe --doctor            # config, ffmpeg, dirs, channel, chat
instinct-transcribe --doctor --probe    # + one real message round trip
```

Then, for a specific job:

```
instinct_job_status({ job_id })
```

The `events` array is the ground truth. A healthy trail:

```
sending      sending prompt to Instinct
waiting      waiting for Instinct's reply
waiting      message from Instinct: text
waiting      message from Instinct: document <name>
downloading  downloading 1 attachment(s)
processing   building the deliverable
done         43 words, auto, 0 min
```

- Stops at `waiting` → the reply never arrived (channel/account problem).
- `downloading  no attachment yet` → the reply arrived but no file was kept (correlation problem — see below).
- `done` with suspicious notes → the artifact is wrong (prompt/params problem).

---

## "Instinct returned no audio" / "no image" / "no document" — then a retry also fails

**Symptom.** The events show `message from Instinct: audio` and then `downloading  no attachment yet`. The file exists in the chat.

**Cause.** Correlation. Instinct's **documents and audio arrive with no text and often no `reply_to`**, while its text line does reply. A filter that requires "the message must reply to something I sent" throws the artifact away — the classic bug, fixed in `packages/core/src/correlate.ts`.

**Verify.** Open the chat: the file is there, right after the text line.

**Fix.** Update to the current release. If you run your own fork, the rule is: *drop only messages that provably belong to another job* — never require `reply_to`, and never require text on an attachment.

---

## Double YAML frontmatter in the transcript

**Symptom.** The `.md` starts with `---`, metadata, `---`, then another `---` block from Instinct.

**Cause.** Instinct adds its own frontmatter unless told not to — and sometimes even when told. The wrapper strips a leading YAML block and merges `language`/`confidence` into ours (`results.ts::splitFrontmatter`).

**Fix.** Already handled. If you see it, your build predates the fix, or your custom `prompts.rules` block removed the "no frontmatter" rule — keep that line.

---

## `chat` check fails: could not resolve "Instinct"

**Cause.** The chat does not exist yet, was renamed, or several chats match.

**Fix.** Send Instinct one message, then re-run the doctor. If it still fails, pass the id explicitly:

```bash
instinct-transcribe --configure --channel telegram --url http://127.0.0.1:8766/mcp --chat 9064440595
```

---

## `probe` times out (but `chat` resolved)

**Causes, in order of likelihood:**

1. The channel MCP is authenticated as a **different account** than the one that owns the Instinct chat. Check `account` in the config and the account list of your channel MCP.
2. Instinct is waitlisted / not activated for that phone number. Instinct is invite-only; an account on the waitlist receives nothing.
3. The chat is muted/archived in a way that suppresses replies.
4. The channel MCP process is up but its session expired — restart it and re-scan/re-auth.

A diagnostic that settles (2) quickly: open the app and send Instinct a message by hand. If no answer arrives, it is not this suite.

---

## Transcription is suspiciously short

**Symptom.** `notes: ["Suspiciously short: 12 words for 180s of audio"]`.

**Causes.** Wrong language hint, a mostly-silent recording, or the model chose to summarise when a transcript was wanted.

**Fix.** Set `language` explicitly, set `mode: "verbatim"` for a literal transcript, and pass `context`. Re-run; if it repeats, the audio itself is the problem (check it plays).

---

## Voice QA: "True peak is at/above -0.1 dBFS"

**Cause.** Instinct returned a hot master — real clipping risk, not a wrapper bug.

**Fix.** Ask for a quieter performance (`energy: "moderate"`, `lead_in_ms`/`lead_out_ms` for headroom) and revise. Report the metric to the human rather than shipping silently.

---

## Voice QA: silence ratio > 45 %

**Cause.** Long pauses requested, or a short line padded to `target_duration_sec`.

**Fix.** Drop `target_duration_sec` or reduce `pauses`. A high silence ratio is fine for a meditation track and wrong for a UI voiceover — judge against intent.

---

## Image curation never passes

**Cause.** Usually contradictory constraints (`must_include` a phrase the model cannot render while `must_avoid` text) or text-in-image with tight spelling.

**Fix.** Split hard constraints: run text as a separate overlay, keep `must_include` to objects/composition, and read the verdict's `issues` — it usually names the failing element.

---

## `Unknown mode X`

Valid modes: `auto, verbatim, clean, summary, meeting, lecture, interview, subtitle, translate_ar, translate_en, bullets, qa`.

---

## `ffmpeg not found` / `ffprobe not found`

Install ffmpeg (it ships both). The suite uses it to probe duration, trim/convert uploads and measure loudness; without it, nothing can be validated.

---

## Concurrency: two jobs in one chat cross their files

**Cause.** `maxConcurrent > 1` in one chat means two messages in flight; correlation is by token and reply threading, but a human reading the chat sees them interleaved.

**Fix.** Keep `maxConcurrent: 1` for a chat you also use by hand. Raise it only after `node evals/tuning/tune.mjs concurrency` passes in *your* chat.

---

## WhatsApp replies stop after a while

**Cause.** WhatsApp restricts proactive messages outside the 24-hour customer-service window on some accounts; template messages are the only allowed proactive form.

**Fix.** Use Telegram for unattended automation, or keep a human message inside the window.

---

## Job fails with `EACCES` on the config path

```bash
INSTINCT_MCP_CONFIG=/some/writable/path.json instinct-transcribe --doctor
```

---

## Still stuck?

```bash
instinct-transcribe --doctor --probe   # paste this output
instinct_list_jobs({ limit: 5 })        # and the last job's events
```

The pair answers 90 % of "it doesn't work" reports: whether the chain is alive, and where the last job stopped.
