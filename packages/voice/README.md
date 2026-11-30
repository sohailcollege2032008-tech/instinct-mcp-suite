# instinct-voice-mcp

[![npm version](https://img.shields.io/npm/v/instinct-voice-mcp.svg)](https://www.npmjs.com/package/instinct-voice-mcp)
[![license](https://img.shields.io/npm/l/instinct-voice-mcp.svg)](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/LICENSE)
[![build provenance](https://img.shields.io/badge/provenance-signed-blue)](https://www.npmjs.com/package/instinct-voice-mcp)

MCP server that turns a script into a directed voice performance through your own **Instinct** agent. Twenty director parameters composed into one prompt, plus loudness and timing QA on every take.

## Install

```bash
npm i -g instinct-voice-mcp

instinct-voice --configure \
  --channel telegram \
  --url http://127.0.0.1:8766/mcp \
  --account your_instinct_account \
  --chat-name Instinct

instinct-voice --doctor --probe   # config, ffmpeg, chat, real reply
```

Or run it straight from the registry:

```json
{
  "mcpServers": {
    "instinct-voice": {
      "command": "npx",
      "args": ["-y", "instinct-voice-mcp"]
    }
  }
}
```

Requires **Node 20+**, **ffmpeg** (loudness is measured with `ebur128`), and an Instinct agent you can message. No API keys.

## Tools

| Tool | Use |
|---|---|
| `generate_voice` | Script + director parameters → one take (or several) |
| `generate_voice_batch` | Many scripts, one voice, consistent direction |
| `revise_voice` | Re-record with corrections, keeping the rest of the direction |
| `voice_recipe` | **Dry run** — prints the exact prompt, spends no take |
| `get_voice` | The audio file and its measurements |
| `instinct_doctor` / `instinct_setup_plan` / `instinct_job_status` / `instinct_list_jobs` / `instinct_cancel_job` | Setup, and long jobs |

## Director parameters

`language` · `accent` · `voice` · `gender` · `age` · `style` · `emotion` · `energy` · `pace` · `pitch` · `target_duration_sec` · `emphasis` · `pronunciation` · `pauses` · `takes` · `lead_in_ms` · `lead_out_ms` · `delivery` · `format` · `extra`

They are not a menu passed through — they are composed into one directed prompt, in a fixed order, with conflicts resolved. `voice_recipe` shows you the result before you spend anything.

Every take is checked for loudness (LUFS), true peak, silence at the edges and duration against `target_duration_sec`; a failure is reported with the numbers, not a shrug.

## Docs

- [Agent guide](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/AGENTS.md) — parameter semantics and full examples
- [Install](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/INSTALL.md)
- [Troubleshooting](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/TROUBLESHOOTING.md)

MIT.
