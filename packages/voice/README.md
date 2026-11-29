# instinct-voice-mcp

MCP server that turns a script into a directed voice performance through your own **Instinct** agent. Seventeen director parameters composed into one prompt, plus loudness and timing QA on every take.

```bash
npm i -g instinct-voice-mcp
instinct-voice --configure --channel telegram --url http://127.0.0.1:8766/mcp --chat-name Instinct
instinct-voice --doctor --probe
```

**Tools:** `generate_voice` · `generate_voice_batch` · `revise_voice` · `voice_recipe` (dry run) · `get_voice`

**Parameters:** `language`, `accent`, `voice`, `gender`, `age`, `style`, `emotion`, `energy`, `pace`, `pitch`, `target_duration_sec`, `emphasis`, `pronunciation`, `pauses`, `takes`, `lead_in_ms`, `lead_out_ms`, `delivery`, `format`, `extra`

Use `voice_recipe` first — it prints the exact prompt without spending a take.

Requires Node 20+ and ffmpeg (loudness is measured with `ebur128`).

MIT.
