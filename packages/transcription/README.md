# instinct-transcribe-mcp

MCP server that turns audio and video into Markdown transcripts by driving your own **Instinct** agent in Telegram or WhatsApp. Twelve output modes, Arabic and English, with quality gates on every result.

```bash
npm i -g instinct-transcribe-mcp
instinct-transcribe --configure --channel telegram --url http://127.0.0.1:8766/mcp --chat-name Instinct
instinct-transcribe --doctor --probe
```

Add to any MCP client:

```json
{ "mcpServers": { "instinct-transcribe": { "command": "npx", "args": ["-y", "instinct-transcribe-mcp"] } } }
```

**Tools:** `transcribe` · `transcribe_many` · `get_transcript` · `list_transcripts` · `instinct_doctor` · `instinct_setup_plan` · `instinct_list_jobs` · `instinct_job_status` · `instinct_cancel_job`

**Modes:** `auto` (default) · `verbatim` · `clean` · `summary` · `meeting` · `lecture` · `interview` · `subtitle` · `translate_ar` · `translate_en` · `bullets` · `qa`

Requires Node 20+ and ffmpeg. Instinct has no public API; this drives the chat you already have.

Full documentation: [AGENTS.md](../../AGENTS.md), [INSTALL.md](../../INSTALL.md), [TROUBLESHOOTING.md](../../TROUBLESHOOTING.md).

MIT.
