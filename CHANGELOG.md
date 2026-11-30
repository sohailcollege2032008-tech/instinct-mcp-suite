# Changelog

All notable changes to this suite. One release covers all four packages; their
versions move together.

## 0.1.3 — 2026-11-30

Fixes a crash that made the hosted servers unusable past the first client.

- **HTTP sessions get their own `McpServer`.** An MCP `Protocol` may only be
  connected to one transport, and the HTTP branch connected the same instance
  for every new session — so the second client to `initialize` killed the
  process with `Already connected to a transport` (a 502 through the reverse
  proxy, then a restart loop). `startServer` now takes `opts.makeServer`, and
  `transcribe`/`voice`/`image` pass their factory. Sessions that do not send
  `Mcp-Session-Id` get a fresh instance instead of a 500 or a dead process.
- The request handler can no longer take the process down: session and
  setup errors are answered with a JSON 500 instead of an unhandled rejection.
- New `evals/http-sessions.test.ts`: starts the built CLI over HTTP and proves
  two sessions initialise, `tools/list` answers on the second one, the process
  is still alive, and `generate_voice` returns a job id without waiting.

## 0.1.2 — 2026-11-30

Hosted-transport fix: long jobs no longer die on a remote client's request timeout.

- New `defaultWait()` in `instinct-mcp-core`. `wait` now defaults to **true on
  stdio** (the caller owns the process, so blocking is free) and **false on
  HTTP** (`startServer` flips `INSTINCT_MCP_WAIT_DEFAULT=false`). Over HTTP the
  tool returns a job id immediately and the client polls `get_transcript`,
  `get_voice` or `get_image`.
- `transcribe`, `generate_voice`, `revise_voice`, `generate_image`,
  `edit_image` and `revise_image` honour the new default, and their `wait`
  parameter documents it. This is what makes the servers usable from ChatGPT,
  whose tool calls abort long before a 1-4 minute render finishes.
- `startServer` also reports the package version in the MCP handshake as the
  suite version.

## 0.1.1 — 2026-11-30

Packaging only — no behaviour changes.

- **Every package README is now written for the npm page**, not for the repo
  checkout: install and `--configure` commands, the MCP client snippet, the full
  tool table, the parameter or mode list, and the curation/QA rules stated up
  front. Links to `AGENTS.md`, `INSTALL.md` and `TROUBLESHOOTING.md` are absolute
  URLs, so they work on npmjs.com instead of 404-ing on relative paths.
- `instinct-mcp-core` states plainly that you should not install it directly.
- `PUBLISHING.md` documents trusted publishing (OIDC, no token) and the npm
  2FA prerequisite it needs.

## 0.1.0 — 2026-11-30

First public release.

**Servers**

- `instinct-transcribe-mcp` — `transcribe`, `transcribe_many`, `get_transcript`,
  `list_transcripts`. Twelve output modes with `auto` as the default, Arabic and
  English, Markdown deliverables with a quality gate on words-per-audio-second.
- `instinct-voice-mcp` — `generate_voice`, `generate_voice_batch`, `revise_voice`,
  `voice_recipe`, `get_voice`. Twenty director parameters composed into a single
  prompt, takes, pronunciation hints, loudness/peak/silence QA.
- `instinct-image-mcp` — `generate_image`, `edit_image`, `image_recipe`,
  `get_image`. A specification checklist, an art-director curation loop with
  bounded revisions, and batch variations.
- `instinct-mcp-core` — channel adapters (Telegram / WhatsApp over MCP, plus a
  deterministic fake channel), job runner, prompt engine, correlation, results.

**Correlation**

- Deliberately permissive: a token-tagged text message plus *every* attachment,
  because Instinct's documents arrive with no text and often no `reply_to`.
  Dropping only what provably belongs to another job is what makes this work.
- Artifacts are matched to the job by the token in the filename when Instinct
  provides it (`pickForToken`), so two jobs in one chat cannot swap files. Fixed
  during the tuning eval; reproduced live before the fix.
- The channel connects through one shared promise, so two jobs starting together
  no longer fail with `Already connected to a transport`.

**Reliability**

- Jobs whose owning process died report `interrupted` instead of polling
  `waiting` forever.
- One retry with an explicit "resend" nudge on a missing or unusable artifact,
  then a loud failure with the reason.
- Downloads are probed with `ffprobe`/`ffmpeg` and rejected if unreadable.

**Measured defaults**

- `settleMs` 8000 → **4000**. Across 75 message gaps of real jobs the longest
  silence inside one job was 2.14 s; the new default cut median job time from
  13.4 s to 10.6 s with no change in output. `evals/tuning/RESULTS.md`.
- `maxConcurrent` stays 1. Raising it to 2 passes the concurrency eval now that
  artifacts are token-matched, but a chat is a serial conversation.

**Packaging**

- Each package is independently installable, ships its own bin, and declares
  Node 20+. `--configure`, `--doctor [--probe]`, `--help` and `--http --port`
  are exercised in CI.
- 47 offline tests, no network, ~2 s. CI on Node 20 and 22.
