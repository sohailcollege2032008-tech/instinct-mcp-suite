# Contributing

Thanks for looking. This suite exists because driving a chat-only assistant
through MCP is fiddly and everyone should not have to rediscover the same
failure modes.

## Before a pull request

```bash
npm ci
npm run build        # the tests import the workspace packages by name, which resolve to dist/
npm run typecheck
npm test             # 47 offline tests, no network, ~2 s
```

All four must be clean. `npm run build` first is not optional: typecheck and the
tests resolve `instinct-mcp-core` to its built `.d.ts`.

## What the offline tests do and do not cover

They exercise the whole contract on a deterministic **fake channel**: prompt
composition, reply correlation, artifact parsing, the store, config resolution,
retry and cancellation. They never touch Telegram or WhatsApp and never need an
account.

Anything that only appears against a real chat — timings, how Instinct names the
file it sends, how it splits one answer into several messages — belongs in
`evals/tuning/`, which does need a live Instinct chat. If you change the prompts
or the timing defaults, run the relevant part of that harness and paste the
numbers into your PR; "it felt better" is not a measurement.

## Style

- TypeScript, ESM, no new runtime dependencies without a reason. The tool is
  installed with `npx` by strangers; every dependency is their download.
- A bug fix comes with a test that fails before it and passes after. The two
  nastiest bugs in this repo (artifact cross-talk between concurrent jobs, and a
  connect race) were both found by a live run, and both are now pinned by tests
  lifted from the real messages that produced them.
- Comments explain *why*, especially where the naive thing is wrong. The
  correlation rules and the settle window are the two places where "obvious"
  code is wrong.

## Reporting a bug

Include: the tool called, the arguments, the job id, `instinct_doctor` output,
and whether the artifact appeared in the chat. `~/.local/share/instinct-mcp/logs/`
has one JSON line per event.
