# instinct-image-mcp

[![npm version](https://img.shields.io/npm/v/instinct-image-mcp.svg)](https://www.npmjs.com/package/instinct-image-mcp)
[![license](https://img.shields.io/npm/l/instinct-image-mcp.svg)](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/LICENSE)
[![build provenance](https://img.shields.io/badge/provenance-signed-blue)](https://www.npmjs.com/package/instinct-image-mcp)

MCP server that generates and edits images through your own **Instinct** agent, then art-directs the result: a strict verdict JSON, a revision, repeat until it passes.

## Install

```bash
npm i -g instinct-image-mcp

instinct-image --configure \
  --channel telegram \
  --url http://127.0.0.1:8766/mcp \
  --account your_instinct_account \
  --chat-name Instinct

instinct-image --doctor --probe   # config, ffmpeg, chat, real reply
```

Or run it straight from the registry:

```json
{
  "mcpServers": {
    "instinct-image": {
      "command": "npx",
      "args": ["-y", "instinct-image-mcp"]
    }
  }
}
```

Requires **Node 20+** and an Instinct agent you can message. No API keys, no image-model billing of our own — it uses the assistant you already pay for.

## Tools

| Tool | Use |
|---|---|
| `generate_image` | Brief + parameters → an image, curated before it is returned |
| `edit_image` | Change an existing image with a described edit |
| `image_recipe` | **Dry run** — the composed prompt and the checklist, no generation |
| `get_image` | The file, its dimensions, the verdict and every round |
| `instinct_doctor` / `instinct_setup_plan` / `instinct_job_status` / `instinct_list_jobs` / `instinct_cancel_job` | Setup, and long jobs |

## Parameters

`prompt` · `purpose` · `style` · `medium` · `composition` · `camera` · `lighting` · `mood` · `palette` · `background` · `aspect` · `resolution` · `negative` · `text_in_image` · `reference_paths` · `variations` · `must_include` · `must_avoid` · `curate` · `max_rounds` · `min_score` · `extra`

## The curation loop

Curation is on by default: up to 2 revisions, passing at 8/10. Each round scores the returned image against a written checklist (`must_include`, `must_avoid`, composition, text correctness) and, on a fail, sends back a *specific* fix rather than "try again". The final `get_image` includes every round, so you can see why the accepted one was accepted.

Text inside images is the weakest link on every model — spell it exactly in `text_in_image` and expect a revision.

## Docs

- [Agent guide](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/AGENTS.md)
- [Install](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/INSTALL.md)
- [Troubleshooting](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/TROUBLESHOOTING.md)

MIT.
