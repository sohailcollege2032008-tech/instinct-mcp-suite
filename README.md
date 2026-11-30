# Instinct MCP Suite

[![transcribe](https://img.shields.io/npm/v/instinct-transcribe-mcp.svg?label=instinct-transcribe-mcp)](https://www.npmjs.com/package/instinct-transcribe-mcp)
[![voice](https://img.shields.io/npm/v/instinct-voice-mcp.svg?label=instinct-voice-mcp)](https://www.npmjs.com/package/instinct-voice-mcp)
[![image](https://img.shields.io/npm/v/instinct-image-mcp.svg?label=instinct-image-mcp)](https://www.npmjs.com/package/instinct-image-mcp)
[![core](https://img.shields.io/npm/v/instinct-mcp-core.svg?label=instinct-mcp-core)](https://www.npmjs.com/package/instinct-mcp-core)
[![CI](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/actions/workflows/ci.yml/badge.svg)](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/instinct-transcribe-mcp.svg)](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/LICENSE)

Three production MCP servers that turn your own **Instinct** agent — the one already living in your Telegram or WhatsApp — into programmable tools any AI agent can call:

| Server | Package | What it does |
|---|---|---|
| **Transcription** | [`instinct-transcribe-mcp`](https://www.npmjs.com/package/instinct-transcribe-mcp) | Audio/video → a clean Markdown transcript, 12 modes, Arabic + English |
| **Voice** | [`instinct-voice-mcp`](https://www.npmjs.com/package/instinct-voice-mcp) | Script → a directed voice performance, 20 director parameters, loudness QA |
| **Image** | [`instinct-image-mcp`](https://www.npmjs.com/package/instinct-image-mcp) | Brief → a curated image, art-directed and revised until it passes |

Instinct has no public API. These servers talk to it the way you do: by messaging it in your own chat, then collecting the file it sends back. That means **no API keys, no extra billing** — it uses the assistant you already pay for, on the account you already own.

```
your agent ──MCP──▶ instinct-transcribe ──chat──▶ Instinct ──▶ transcript.md
                                                          └──▶ voice.wav
                                                          └──▶ image.png
```

---

## Requirements

- **Node.js 20+**
- **ffmpeg** and **ffprobe** on `PATH` (audio probing, trimming, loudness)
- An **Instinct** account with the agent reachable in **Telegram** or **WhatsApp**
- A way to drive that account from a machine:
  - **Telegram** — a *user-account* session (Telethon/Pyrogram). A bot cannot message a bot, so the bot API will not work here. A user-account MCP such as `telegram-mcp` exposing `send_message` / `send_file` / `list_messages` / `download_media` over stdio or HTTP is what this suite expects.
  - **WhatsApp** — the linked-device bridge (`whatsapp-mcp` + its Go bridge), which records its own outgoing messages.

The suite never stores your Telegram/WhatsApp credentials; it only calls the channel MCP you point it at.

---

## Quickstart

```bash
# 1. install one (or all three) globally
npm i -g instinct-transcribe-mcp

# 2. point it at your channel (writes ~/.config/instinct-mcp/config.json)
instinct-transcribe --configure \
  --channel telegram \
  --url http://127.0.0.1:8766/mcp \
  --account your_instinct_account \
  --chat-name Instinct

# 3. prove it end to end (checks config, ffmpeg, chat resolution, real reply)
instinct-transcribe --doctor --probe

# 4. add it to your agent — the server prints a ready config too:
instinct-transcribe --help
```

Any MCP client works. For Claude Desktop / Claude Code / Cursor / OpenCode:

```json
{
  "mcpServers": {
    "instinct-transcribe": {
      "command": "npx",
      "args": ["-y", "instinct-transcribe-mcp"]
    },
    "instinct-voice": {
      "command": "npx",
      "args": ["-y", "instinct-voice-mcp"]
    },
    "instinct-image": {
      "command": "npx",
      "args": ["-y", "instinct-image-mcp"]
    }
  }
}
```

Then just ask:

> "Transcribe `~/Downloads/lecture.m4a` as lecture notes and save the Markdown next to it."

The agent calls `transcribe`, you get a file. Full agent-facing instructions live in [AGENTS.md](AGENTS.md); step-by-step setup in [INSTALL.md](INSTALL.md).

---

## Hosted over HTTP (ChatGPT and other remote clients)

Remote agents cannot spawn a stdio process, so the same servers run as a
long-lived HTTP endpoint:

```bash
instinct-transcribe --http --port 7331     # POST http://127.0.0.1:7331/mcp
instinct-voice      --http --port 7332
```

Two things change in HTTP mode:

1. **`wait` defaults to `false`.** A remote tool call is aborted after a minute,
   and a render takes longer than that, so the call returns
   `{ "job": { "id": "…" }, "hint": "Poll get_transcript with this job id." }`
   and the client polls `get_transcript` / `get_voice` / `get_image`. stdio
   keeps `wait: true`.
2. **Each session gets its own `McpServer`.** An MCP `Protocol` may only be
   bound to one transport, so the HTTP transport takes a factory
   (`opts.makeServer`) and builds a fresh instance per client.

`GET /health` answers `{"ok":true,"server":"…"}`. Set `INSTINCT_MCP_HTTP_TOKEN`
to require `Authorization: Bearer …` or `?token=` on every request; without it
the server is open to anything that can reach the port, so bind it to
`127.0.0.1` and put an unguessable path segment in front of it (Caddy below).

### systemd unit

```ini
[Unit]
Description=Instinct transcription MCP (HTTP 7331)
After=network.target

[Service]
Type=simple
User=<you>
Environment=INSTINCT_MCP_CONFIG=/home/<you>/.config/instinct-mcp/config.json
ExecStart=/usr/bin/instinct-transcribe --http --port 7331
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Give a second server its own config with its **own `paths.dataDir`**: two
processes must never share one `ledger.jsonl`.

### Caddy front (secret path as the credential)

ChatGPT custom connectors support OAuth or **no authentication** — there is no
bearer-token field — so the practical credential is an unguessable path.

```caddyfile
inst.example.com {
    handle /mcp/tr/<48-hex-secret> {
        rewrite * /mcp
        reverse_proxy 127.0.0.1:7331 { flush_interval -1 }
    }
    handle /mcp/vc/<48-hex-secret> {
        rewrite * /mcp
        reverse_proxy 127.0.0.1:7332 { flush_interval -1 }
    }
    handle { respond 404 }
}
```

`flush_interval -1` keeps the streaming response unbuffered. Then in ChatGPT
(Settings → Connectors → Add → *Add custom MCP server*): Name, Description,
Server URL `https://inst.example.com/mcp/tr/<secret>`, Authentication
**No authentication**, accept the risk notice. Treat that URL as a password: it
is revocable by changing the Caddy block.

---

## Tools

### Transcription — `instinct-transcribe-mcp`

| Tool | Purpose |
|---|---|
| `transcribe` | One recording → Markdown. `mode` picks the output shape; `wait:false` returns a job id immediately. |
| `transcribe_many` | Queue up to 20 recordings, each with its own job id. |
| `get_transcript` | Markdown + artifact path + quality metrics for a job id. |
| `list_transcripts` | Recent jobs with state, mode and artifacts. |
| `instinct_doctor` | Config / ffmpeg / channel / real-reply check. |
| `instinct_setup_plan` | Ordered setup steps + a paste-ready client config. |
| `instinct_list_jobs` / `instinct_job_status` / `instinct_cancel_job` | Job management shared by all three servers. |

**Modes:** `auto` (default — Instinct classifies the audio and picks the best shape), `verbatim`, `clean`, `summary`, `meeting`, `lecture`, `interview`, `subtitle`, `translate_ar`, `translate_en`, `bullets`, `qa`.

**Parameters:** `language`, `output_language`, `speakers`, `timestamps`, `glossary` (exact spellings for names/jargon), `context` (what the recording is), `extra`.

`auto` is the right default: on a normal voice note it returns `clean`, on teaching content `lecture`. Set a mode explicitly when you need a guaranteed shape.

### Voice — `instinct-voice-mcp`

| Tool | Purpose |
|---|---|
| `generate_voice` | Script → audio. Every parameter is composed into one director prompt. |
| `generate_voice_batch` | Up to 10 scripts, one audio file each. |
| `revise_voice` | Send a director's note ("warmer", "slower in paragraph 2", "fix the name") about the last take. |
| `voice_recipe` | **Dry run** — prints the exact prompt that would be sent, sends nothing. |
| `get_voice` | Audio path, QA metrics (LUFS, true peak, duration, silence ratio), job state. |

**Director parameters:** `language`, `accent`, `voice`, `gender`, `age`, `style`, `emotion`, `energy`, `pace`, `pitch`, `target_duration_sec`, `emphasis`, `pronunciation`, `pauses`, `takes`, `lead_in_ms`, `lead_out_ms`, `delivery`, `format`, `extra`.

`voice_recipe` first, then `generate_voice` — it costs nothing and catches a bad brief before you spend a take.

### Image — `instinct-image-mcp`

| Tool | Purpose |
|---|---|
| `generate_image` | Brief → image, then a strict art-director pass: verdict JSON, revision, repeat until it passes. |
| `edit_image` | Image + instruction → edited image, same curation loop. |
| `image_recipe` | Dry run: the exact prompt, no generation. |
| `get_image` | Final image(s), curation report, job state. |

**Parameters:** `purpose`, `style`, `medium`, `composition`, `camera`, `lighting`, `mood`, `palette`, `background`, `aspect`, `resolution`, `negative`, `text_in_image`, `reference_paths`, `variations`, `must_include`, `must_avoid`, `curate`, `max_rounds`, `min_score`, `extra`.

Curation is on by default (max 2 revisions, pass at 8/10). Set `curate:false` for a single shot when you just want a draft.
Text inside an image is the weakest link on every image model — always spell `text_in_image` exactly and expect one revision when the text matters.

---

## How it works

**One chat, many jobs.** A job is a message with a `[[JOB:<token>]]` tag and a file. Instinct answers in the same chat. The suite correlates the answer to the job by:

1. **the token** Instinct echoes back in its chat text (verified behaviour),
2. **`reply_to` threading** where the platform provides it, and
3. **arrival order** after the baseline message id.

None of the three is sufficient alone — this is the part that most naive wrappers get wrong. Instinct's *documents* arrive with no text and often without `reply_to`, so a strict filter drops the very file you asked for. The shipped rule is "drop only what provably belongs to another job". See `packages/core/src/correlate.ts` and its tests.

**Settling.** There is no completion event. A reply is considered finished after `settleMs` of silence (default 4 s), with a floor of `minWaitMs` (4 s) so Instinct has time to start. The default comes from measurement, not taste: across 54 real jobs the longest gap between two messages of the same job was 2.13 s, and moving the default from 8 s to 4 s cut median job time from 13.4 s to 9.4 s with no measurable change in output. Both values are tunable.

**Deliverable, not chat.** Every prompt asks for exactly one document and a one-line chat note. The wrapper then strips Instinct's own YAML frontmatter, merges its `language`/`confidence` into ours, and writes a single clean file with our metadata plus the transcript body. Double frontmatter is the other classic failure — it is handled in `results.ts::splitFrontmatter`.

**Quality gates.** Transcription measures words vs. audio duration and flags a suspiciously short result. Subtitle mode checks for a real SRT block. Voice checks loudness, true peak, silence ratio and duration. Image runs the curation loop and refuses to ship a failing verdict silently.

**Failure handling.** A missing or unusable artifact triggers one retry with an explicit "resend" nudge, reusing the same token. If that also fails, the job fails loudly with the reason rather than returning an empty file.

---

## Configuration

`~/.config/instinct-mcp/config.json` (override with `INSTINCT_MCP_CONFIG`):

```json
{
  "channel": {
    "type": "telegram",
    "account": "your_instinct_account",
    "chat": "123456789",
    "chatName": "Instinct",
    "transport": { "type": "http", "url": "http://127.0.0.1:8766/mcp" }
  },
  "defaults": {
    "timeoutMs": 1200000,
    "settleMs": 4000,
    "minWaitMs": 4000,
    "pollMs": 2000,
    "maxConcurrent": 1,
    "maxAttempts": 2,
    "retentionDays": 14,
    "deleteSourceAfterJob": true
  },
  "paths": { "dataDir": "~/.local/share/instinct-mcp" },
  "limits": { "maxFileBytes": 2097152000, "maxPromptChars": 3500 },
  "prompts": {}
}
```

Environment overrides (useful for containers):

| Variable | Meaning |
|---|---|
| `INSTINCT_MCP_CONFIG` | Config file path |
| `INSTINCT_MCP_DATA` | Data directory |
| `INSTINCT_CHANNEL` / `INSTINCT_CHAT` / `INSTINCT_CHAT_NAME` / `INSTINCT_ACCOUNT` | Channel block |
| `INSTINCT_CHANNEL_URL` / `INSTINCT_CHANNEL_TOKEN` | HTTP transport |
| `INSTINCT_TIMEOUT_MS` / `INSTINCT_SETTLE_MS` / `INSTINCT_MAX_CONCURRENT` | Timing |

**`prompts`** is how you change the wording without touching code — the same mechanism the tuning harness uses:

```json
{
  "prompts": {
    "role": "You are a transcription engine…",
    "rules": "OUTPUT CONTRACT\n- …\n- every chat message starts with [[JOB:{{token}}]]",
    "mode.lecture": "MODE: LECTURE NOTES\n- …"
  }
}
```

`{{token}}` and `{{mode}}` are substituted, so a custom rules block keeps the correlation contract intact.

---

## Prompt and performance tuning

The wording of the prompts and the timing defaults were chosen by measurement, not taste. `evals/tuning/` generates real speech fixtures through Instinct itself (so the audio has the same accent, speed and noise as a real job), runs a matrix of prompt variants across Arabic and English, and scores every result out of 100 with **partial credit** on each check: delivery, frontmatter leakage, chat discipline, name/term recall (Arabic-skeleton matching, so a correct plural is not scored as a miss), number recall, language, coverage vs source length, mode structure, filler handling and latency.

Partial credit matters: with pass/fail scoring every variant of a good model scored exactly 100 and the matrix could not pick a winner. That is how the first run of this harness failed as a measurement.

```bash
node evals/tuning/tune.mjs all      # fixtures → prompt matrix → settleMs sweep → concurrency
```

Results are written to [evals/tuning/RESULTS.md](evals/tuning/RESULTS.md). The two settings worth knowing:

- **`settleMs`** — how long silence is treated as "finished". Too low truncates long answers; too high adds dead seconds to every job.
- **`maxConcurrent`** — keep it at 1 unless the concurrency test passes in your chat. Correlation is solid, but a human staring at the chat does not want three transcripts interleaved.

---

## Testing

```bash
npm test                 # 47 offline tests: parsing, prompts, correlation, store/config, full contract tests on a fake channel
npm run typecheck
npm run build
```

The offline suite runs in ~2 s with no network. `evals/tuning/` is the live suite and needs a real Instinct chat.

---

## Security and privacy

- **Your media goes to Instinct**, exactly as if you had sent it yourself. Nothing extra leaves the machine.
- **No credentials are stored** by this suite — the channel MCP owns the session.
- **Files are written locally** under `dataDir`; downloaded source media is deleted after the job when `deleteSourceAfterJob` is true (the caller's original file is never touched).
- The config file is written with mode `0600`.
- Read [SECURITY.md](SECURITY.md) before exposing the HTTP transport beyond localhost.

---

## Limits and known behaviour

- **Latency is Instinct's**, not ours: measured median 10.6 s for a 17 s Arabic note end to end, ~12 s for a 38 s lecture, longer for a 108 s one. A transcription of a long lecture is not instant.
- **Instinct names the file it sends** (usually after the token, sometimes not). The wrapper prefers the file that carries this job's token and falls back to any attachment, so a single job works whatever the name is.
- **WhatsApp proactive messages** outside the 24-hour window are template-only on some accounts — for unattended automation prefer Telegram.
- **One Instinct chat = one serialized worker.** `maxConcurrent > 1` is only safe after the concurrency eval passes.
- **Text inside generated images** is unreliable on every model; budget a revision.

---

## Repository layout

```
packages/core            channel adapters (Telegram/WhatsApp/fake), job runner, prompts, correlation, results
packages/transcription   transcribe / transcribe_many / get_transcript
packages/voice           generate_voice / revise_voice / recipe
packages/image           generate_image / edit_image / curation loop
evals/                   47 offline tests + the live tuning harness
```

Each package is independently publishable and shares `instinct-mcp-core`.

## License

MIT — see [LICENSE](LICENSE). Release notes in [CHANGELOG.md](CHANGELOG.md). Not affiliated with Instinct; this is an independent client that drives your own account.
