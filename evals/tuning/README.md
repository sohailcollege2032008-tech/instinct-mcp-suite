# Tuning harness

Finds the prompt wording and timing defaults that make these servers fastest and most faithful — by measuring, on real speech, through the real Instinct account.

## What it does

1. **Fixtures** — three short scripts (Arabic voice note, Arabic lecture, English note) are sent to Instinct's voice generator once and cached as WAVs in `fixtures/`. Real speech, with names and numbers the scorer can check.
2. **Prompt matrix** — each fixture is transcribed once per prompt variant in `variants.mjs`. A variant is a set of `prompts` overrides written into a throwaway config, so the code under test is exactly what ships.
3. **settleMs sweep** — the same file is transcribed three times at each settle window (2/4/6/8/12 s). Too low truncates long answers, too high adds dead seconds to every job.
4. **Concurrency** — two different files queued in one chat with `maxConcurrent: 2`, then checked for cross-contamination.

## Scoring

`score.mjs` scores each run out of 100 across ten checks: artifact delivered, no leaked frontmatter, chat stays short, keyword recall, number recall, language match, coverage vs source length, not truncated, mode-appropriate structure, duration reported.

The weights are in `score.mjs`; change them if you disagree with the priorities, then re-run. Nothing else needs editing.

## Run

```bash
node evals/tuning/tune.mjs fixtures      # generate/cache audio (needs a live Instinct chat)
node evals/tuning/tune.mjs prompts       # variant matrix
node evals/tuning/tune.mjs perf          # settleMs sweep
node evals/tuning/tune.mjs concurrency   # two jobs at once
node evals/tuning/tune.mjs all
```

Raw runs: `results/<variant>-<fixture>-<mode>.json` (row + full Markdown).
Summary: `RESULTS.md`.

Override the settle window for a one-off: `TUNE_SETTLE_MS=6000 node evals/tuning/tune.mjs prompts`.

## Adding a variant

Edit `variants.mjs`. A variant is just:

```js
V5: {
  label: "what you are testing",
  prompts: { role: "…", rules: "…", "mode.lecture": "…" },
}
```

`{{token}}` and `{{mode}}` are substituted into `rules`, so a custom contract keeps the correlation tag.

## Adding a fixture

Add an entry to `fixtures` with `text`, `mode`, `lang`, `expected` (phrases that must survive) and `numbers`. Delete the cached WAV and re-run `fixtures`.

Keep fixtures short. Ten 40-second runs is a coffee; ten 10-minute lectures is an afternoon.
