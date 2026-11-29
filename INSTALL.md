# Install

Two things must exist before these servers can do anything: **a way to drive a messaging account** (the channel), and **an Instinct chat on that account**. Everything else is configuration.

Total time: ~10 minutes, most of it spent logging the messaging account in.

---

## 0. Check what you already have

```bash
node -v      # need 20+
ffmpeg -version | head -1
ffprobe -version | head -1
```

Missing ffmpeg:

- Debian/Ubuntu: `sudo apt install -y ffmpeg`
- macOS: `brew install ffmpeg`
- Windows: `winget install Gyan.FFmpeg`, then reopen the terminal

---

## 1. Choose the channel

### Telegram (recommended)

Instinct runs as a contact in Telegram. You need a **user-account** session, not a bot:

- A bot cannot message another bot, and Instinct's Telegram presence expects a human account.
- Use a user-account MCP bridge (for example `telegram-mcp`, built on Telethon) that exposes `send_message`, `send_file`, `list_messages`, `download_media`, `send_voice` and friends, over stdio or HTTP.
- If you run several accounts (main + personal + work), note the account name you use with Instinct — the config has an `account` field and it matters. Sending from the wrong account means Instinct answers the wrong identity, or not at all.

Start it locally:

```bash
# HTTP (typical)
python /opt/telegram-mcp/main.py ~/workspace /tmp          # serves 127.0.0.1:8766/mcp

# or stdio (the suite spawns it per call)
instinct-transcribe --configure --channel telegram \
  --stdio "python" --stdio-args "/opt/telegram-mcp/main.py /home/me/workspace /tmp"
```

### WhatsApp

Use the linked-device bridge (`whatsapp-mcp` + Go bridge), then scan the QR with the phone that owns the Instinct chat. Note that WhatsApp restricts proactive messages outside a 24-hour window on some accounts; for unattended automation Telegram is the safer choice.

---

## 2. Find the Instinct chat

Open the app, find Instinct, and send it any message — that creates the chat (and proves the account works).

Then either pass the chat id explicitly, or let the doctor resolve it by name:

```bash
instinct-transcribe --configure --channel telegram \
  --url http://127.0.0.1:8766/mcp \
  --account your_account \
  --chat-name Instinct \
  --chat 123456789        # optional; omit to resolve by name
```

Config is written to `~/.config/instinct-mcp/config.json` (mode 0600). Inspect it — it is plain JSON with no secrets in it.

---

## 3. Verify before trusting it

```bash
instinct-transcribe --doctor
instinct-transcribe --doctor --probe
```

`--probe` sends one harmless message to Instinct and waits for the reply. This is the only check that proves the whole chain: channel MCP → account → chat → Instinct → reply.

A healthy run looks like:

```
config             ~/.config/instinct-mcp/config.json
ffmpeg             /usr/bin/ffmpeg
ffprobe            /usr/bin/ffprobe
dataDir            /home/me/.local/share/instinct-mcp
channel-transport  ok
chat               Instinct (9064440595)
capabilities       {"documents":true,"voiceNotes":true,"images":true,...}
probe              Instinct replied: OK
```

If `chat` fails, the chat name did not match. Pass `--chat <id>` explicitly.
If `probe` times out, the account is not actually logged in, or the chat is paused/muted in a way that blocks replies.

---

## 4. Add it to your agent

Clients that speak MCP config JSON (Claude Desktop, Claude Code, Cursor, Windsurf, OpenCode, Cline):

```json
{
  "mcpServers": {
    "instinct-transcribe": { "command": "npx", "args": ["-y", "instinct-transcribe-mcp"] },
    "instinct-voice":      { "command": "npx", "args": ["-y", "instinct-voice-mcp"] },
    "instinct-image":      { "command": "npx", "args": ["-y", "instinct-image-mcp"] }
  }
}
```

- Claude Code: `claude mcp add instinct-transcribe -- npx -y instinct-transcribe-mcp`
- Claude Desktop: `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows)
- Cursor: Settings → MCP → add the same JSON

Restart the client. The tools appear as `transcribe`, `generate_voice`, `generate_image`, …

`instinct_setup_plan` (a tool on every server) returns the same steps as data, including a paste-ready client config — useful when an agent is onboarding itself.

---

## 5. First real call

```bash
# from the CLI, for a smoke test
node -e "..."   # or just ask your agent:
```

> Use instinct-transcribe to transcribe `~/Downloads/test.m4a` with mode auto, and tell me the word count.

Expected timeline: first chat reply ~10–15 s, finished artifact ~25–40 s for a short note. Long lectures take proportionally longer.

Files land in:

```
~/.local/share/instinct-mcp/
├── jobs/<job-id>.json      the job record and event trail
├── work/<job-id>/          temporary downloads (deleted after the job)
└── out/<job-id>/           the deliverable and sidecars
```

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `chat` check fails | Chat name mismatch, or Instinct never messaged | Send Instinct one message, or pass `--chat <id>` |
| `probe` times out | Account not logged in / wrong account | Re-auth the channel MCP; check `account` |
| `Instinct returned no audio` after a retry | The reply arrived but was filtered out | Update to `>=0.1.0`; correlation bug fixed in this release |
| Job fails: "no attachment" | Instinct answered in chat instead of sending a file | Check the chat; the prompt asks for one document only |
| `ffmpeg not found` | Missing dependency | Install ffmpeg (step 0) |
| `EACCES` writing config | `~/.config` not writable | Set `INSTINCT_MCP_CONFIG=/some/writable/path.json` |

Deeper causes and fixes: [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

---

## Running over HTTP

Useful when several agents share one host:

```bash
instinct-transcribe --http --port 7331
instinct-voice      --http --port 7332
instinct-image      --http --port 7333
```

Then point clients at `http://127.0.0.1:7331/mcp`. **Do not expose these ports to the internet without a proxy and auth** — they can send messages as you. See [SECURITY.md](SECURITY.md).
