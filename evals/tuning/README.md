# Tuning harness

Finds the prompt wording and timing defaults that make these servers fastest and most faithful — by measuring, on real speech, through the real Instinct account.

## What it does

1. **Fixtures** — four scripts (Arabic voice note, short Arabic lecture, long Arabic lecture, English note) are sent to Instinct's voice generator once and cached as WAVs in `fixtures/`. Real speech, with names and numbers the scorer can check.
2. **Prompt matrix** — each fixture is transcribed once per prompt variant in `variants.mjs`. A variant is a set of `prompts` overrides written into a throwaway config, so the code under test is exactly what ships.
3. **Mode matrix** — one recording transcribed in every mode (verbatim, clean, summary, bullets, meeting, qa, subtitle, translate_en) to prove each mode does what its name promises.
4. **settleMs sweep** — the same file is transcribed three times at each settle window (2/4/8/12 s), because one sample of a timing knob lies.
5. **Concurrency** — two different files queued in one chat with `maxConcurrent: 2`, then checked for cross-contamination. Runs against **one long-lived server**, since a `wait:false` job lives in the server process.

## Scoring

`score.mjs` scores each run out of 100 with **partial credit** on every check: artifact delivered, no leaked frontmatter, chat stays short, name/term recall, number recall, language match, coverage vs source length, not truncated, mode-appropriate structure, filler handling, duration reported.

Partial credit is not a detail. With pass/fail checks every variant of a good model scored exactly 100 on the first run and the matrix could not rank anything — the harness measured nothing. Partial credit also forces the checks to be fair, which is where most of the real work went:

- **Arabic term matching** compares consonant skeletons, so `التحليل` matches `التحاليل` instead of scoring a correct plural as a miss.
- **Alternatives per term** — `["pre-renal", "بريرينال"]` — because Instinct writes what it hears.
- **Coverage bands depend on the mode.** A lecture note that adds headings, a comparison table and a summary is legitimately ~1.7x its source; a plain transcript is not. `subtitle` is measured on its prose, not its duplicated SRT block, and `translate_en` on its English section.
- **Structure is a rubric, not a heading count**, and a fixture may opt out of a section its audio cannot support (`skipSections`), so the score measures the model and not the material.

The weights are in `score.mjs`; change them if you disagree with the priorities, then re-run. Nothing else needs editing.

## Run

```bash
node evals/tuning/tune.mjs fixtures      # generate/cache audio (needs a live Instinct chat)
node evals/tuning/tune.mjs prompts       # variant matrix
node evals/tuning/tune.mjs modes         # every mode on one recording
node evals/tuning/tune.mjs lecture       # the two lecture fixtures after a wording change
node evals/tuning/tune.mjs perf          # settleMs sweep
node evals/tuning/tune.mjs concurrency   # two jobs at once
node evals/tuning/tune.mjs all
node evals/tuning/tune.mjs report        # rebuild RESULTS.md from results/, no live calls
```

Raw runs: `results/<variant>-<fixture>-<mode>.json` — the row, the full Markdown, and the chat texts, so `report` can rescore offline. That matters twice over: every live run costs real time in a real chat, and a change to the scorer can be evaluated against runs you have already paid for instead of burning new ones.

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
