# instinct-mcp-core

[![npm version](https://img.shields.io/npm/v/instinct-mcp-core.svg)](https://www.npmjs.com/package/instinct-mcp-core)
[![license](https://img.shields.io/npm/l/instinct-mcp-core.svg)](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/LICENSE)

Shared engine for the Instinct MCP servers: channel adapters (Telegram / WhatsApp / fake), the job runner, prompt builders, reply correlation, and result composition.

You normally do not install this directly — it comes with
[`instinct-transcribe-mcp`](https://www.npmjs.com/package/instinct-transcribe-mcp),
[`instinct-voice-mcp`](https://www.npmjs.com/package/instinct-voice-mcp) and
[`instinct-image-mcp`](https://www.npmjs.com/package/instinct-image-mcp).
It is published separately because a fork or a fourth tool can reuse it.

```ts
import { loadConfig, buildContext, createChannel, correlate } from "instinct-mcp-core";
```

**The two pieces worth knowing about:**

- `correlate.ts` — matches the peer's replies to the job that asked for them. Instinct echoes a `[[JOB:<token>]]` tag, Telegram provides `reply_to` on text but not on documents, and neither is enough alone. The rule: drop only what provably belongs to another job.
- `results.ts::splitFrontmatter` — strips the YAML block Instinct adds to its own documents so the final file has exactly one header.

## Docs

- [Agent guide](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite/blob/main/AGENTS.md)
- [Repo](https://github.com/sohailcollege2032008-tech/instinct-mcp-suite)

MIT.
