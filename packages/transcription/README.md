# instinct-transcribe-mcp

[![npm version](https://img.shields.io/npm/v/instinct-transcribe-mcp.svg)](https://www.npmjs.com/package/instinct-transcribe-mcp)
[![license](https://img.shields.io/npm/l/instinct-transcribe-mcp.svg)](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/LICENSE)
[![build provenance](https://img.shields.io/badge/provenance-signed-blue)](https://www.npmjs.com/package/instinct-transcribe-mcp)

MCP server that turns audio and video into Markdown transcripts by driving your own **Instinct** agent in Telegram or WhatsApp. Twelve output modes, Arabic and English, with quality gates on every result.

## Install

```bash
npm i -g instinct-transcribe-mcp

instinct-transcribe --configure \
  --channel telegram \
  --url http://127.0.0.1:8766/mcp \
  --account your_instinct_account \
  --chat-name Instinct

instinct-transcribe --doctor --probe   # config, ffmpeg, chat, real reply
```

Or run it straight from the registry — no global install:

```json
{
  "mcpServers": {
    "instinct-transcribe": {
      "command": "npx",
      "args": ["-y", "instinct-transcribe-mcp"]
    }
  }
}
```

Requires **Node 20+**, **ffmpeg/ffprobe** on `PATH`, and an Instinct agent you can message from a Telegram user account or the WhatsApp bridge. No API keys: it drives the chat you already have.

## Tools

| Tool | Use |
|---|---|
| `transcribe` | One file or URL → Markdown transcript in the requested mode |
| `transcribe_many` | A batch, with per-item status |
| `get_transcript` | The finished Markdown, or a page of it |
| `list_transcripts` | Everything produced so far |
| `instinct_job_status` / `instinct_list_jobs` / `instinct_cancel_job` | Long jobs, without blocking |
| `instinct_doctor` | Config, ffmpeg, channel and round-trip check |
| `instinct_setup_plan` | The exact config to paste for your channel |

## Modes

`auto` (default) · `verbatim` · `clean` · `summary` · `meeting` · `lecture` · `interview` · `subtitle` · `translate_ar` · `translate_en` · `bullets` · `qa`

`auto` picks from the audio's length and shape; override it when you know better.

## Docs

- [Agent guide](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/AGENTS.md) — how it works, all parameters, worked examples
- [Install](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/INSTALL.md) — Telegram and WhatsApp channels, step by step
- [Troubleshooting](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/TROUBLESHOOTING.md)

MIT.
