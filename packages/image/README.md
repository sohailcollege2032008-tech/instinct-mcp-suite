# instinct-image-mcp

MCP server that generates and edits images through your own **Instinct** agent, then art-directs the result: a strict verdict JSON, a revision, repeat until it passes.

```bash
npm i -g instinct-image-mcp
instinct-image --configure --channel telegram --url http://127.0.0.1:8766/mcp --chat-name Instinct
instinct-image --doctor --probe
```

**Tools:** `generate_image` · `edit_image` · `image_recipe` (dry run) · `get_image`

**Parameters:** `prompt`, `purpose`, `style`, `medium`, `composition`, `camera`, `lighting`, `mood`, `palette`, `background`, `aspect`, `resolution`, `negative`, `text_in_image`, `reference_paths`, `variations`, `must_include`, `must_avoid`, `curate`, `max_rounds`, `min_score`, `extra`

Curation is on by default (max 2 revisions, pass at 8/10). `image_recipe` shows the composed prompt with no generation.

Text inside images is the weakest link on every model — spell it exactly in `text_in_image` and expect a revision.

MIT.
