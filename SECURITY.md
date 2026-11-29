# Security

These servers act **as you** inside a messaging account. Treat them like a logged-in browser tab: convenient, and worth protecting.

## What leaves your machine

| Data | Goes to | Why |
|---|---|---|
| The media you ask to transcribe / the image you edit | Your Instinct chat | That is the service doing the work |
| The text you ask to speak | Your Instinct chat | Same |
| Nothing else | — | No telemetry, no analytics, no third-party endpoints |

There is no API key and no vendor account beyond the one you already use. The suite does not talk to any server except the channel MCP you configure.

## What stays local

- `~/.config/instinct-mcp/config.json` — written with mode `0600`, contains no credentials.
- `<dataDir>/jobs`, `work`, `out` — job records and artifacts. `work/` holds temporary downloads and is cleaned after each job when `deleteSourceAfterJob` is true.

## What the suite will never do

- Delete a file it did not create. Source cleanup is restricted to `<dataDir>/work` (a path-traversal guard, `runner.ts::isInside`).
- Send anything to a chat other than the one configured as Instinct's.
- Print or store your channel credentials — it only holds an MCP client to the bridge that owns them.

## Threat model

**The main risk is the chat, not the code.** Anything you can ask this suite to send lands in your own chat with Instinct. A prompt-injected agent that can call `send_file` could therefore deliver a file to Instinct — which reads it. Keep the tool list you expose to an agent narrow if the agent also browses untrusted content.

**The second risk is the HTTP transport.** `--http --port 7331` binds a plain MCP endpoint with no authentication. Anyone who can reach that port can send messages as you.

- Bind to `127.0.0.1` (default) and keep it there.
- If you must expose it: put it behind a reverse proxy with TLS and a token (`INSTINCT_CHANNEL_TOKEN` covers the *upstream* channel; the suite itself has no auth layer), and restrict by IP.
- Never expose it on a public interface just to "test from my phone".

**Third: downloaded media is untrusted input.** Files Instinct sends are written to disk and read by the suite. They are not executed, but a very large or malformed file can still cost you memory/disk. `limits.maxFileBytes` (default 2 GB) caps the accepted size.

## Recommendations

1. Run one instance per Instinct chat. Two processes sending into the same chat will fight over correlation.
2. Keep `maxConcurrent: 1` unless you have proven concurrency in your own chat.
3. Rotate your messaging session if you ever expose the channel MCP: a leaked session can impersonate you, and that is a bigger blast radius than this suite.
4. Review artifacts before forwarding them anywhere. A transcript of a private conversation is as sensitive as the recording.
5. If you run this on a shared host, give it its own Unix user and a `dataDir` only that user can read.

## Reporting

This is an independent client, not an Instinct product. For issues in this code, open an issue in the repository. For issues with Instinct itself (data handling, account access), contact Instinct directly.
