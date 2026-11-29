# Tuning results

Generated 2026-11-29T23:53:14.809Z — every run is real speech through Instinct on `sohail_personal`.

## Variant ranking

Mean over every fixture the variant was run on. Score is /100 with partial credit, so 96 means it lost something real.

| variant | label | mean score | runs | mean job time | weakest check |
|---|---|---|---|---|---|
| V0 | default (shipped) | **100** | 4 | 18.5s | — |
| V1 | terse contract | **100** | 2 | 15.8s | — |
| V2 | structured skeleton | **100** | 2 | 15.6s | coverage (-1) |
| V3 | minimal | **100** | 2 | 15.7s | — |
| V4 | exam-first lecture | **100** | 2 | 19.6s | — |

## Every run

| variant | fixture | mode | score | job time | not full marks |
|---|---|---|---|---|---|
| V0 | ar-lecture | lecture | **100** | 15.6s | — |
| V0 | ar-lecture-long | lecture | **100** | 26.7s | — |
| V0 | ar-note | clean | **100** | 16.0s | — |
| V0 | en-note | clean | **100** | 15.6s | — |
| V1 | ar-note | clean | **100** | 15.7s | — |
| V1 | en-note | clean | **100** | 15.8s | — |
| V2 | ar-note | clean | **100** | 15.5s | — |
| V2 | en-note | clean | **99** | 15.8s | coverage 9/10 |
| V3 | ar-note | clean | **100** | 15.7s | — |
| V3 | en-note | clean | **100** | 15.7s | — |
| V4 | ar-lecture | lecture | **100** | 16.6s | — |
| V4 | ar-lecture-long | lecture | **100** | 22.7s | — |

## settleMs sweep

| settleMs | mean score | mean latency | min | max | runs |
|---|---|---|---|---|---|
| 2000 | 100 | 9.4s | 9.2s | 9.5s | 3 |
| 4000 | 100 | 10.6s | 9.2s | 13.3s | 3 |
| 8000 | 100 | 13.4s | 13.4s | 13.5s | 3 |
| 12000 | 100 | 19.2s | 18.0s | 20.2s | 3 |

## Two jobs in one chat

| fixture | state | score |
|---|---|---|
| ar-note | done | 100 |
| en-note | done | 100 |

## Mode behaviour on one recording

| mode | score | words | fillers | structure |
|---|---|---|---|---|
| bullets | 100 | 94 | 6/6 (0.0% fillers) | 8/8 (mode bullets) |
| clean | 100 | 75 | 6/6 (0.0% fillers) | 8/8 (mode clean) |
| meeting | 100 | 120 | 6/6 (0.0% fillers) | 8/8 (mode meeting) |
| qa | 100 | 102 | 6/6 (0.0% fillers) | 8/8 (mode qa) |
| subtitle | 100 | 207 | — | 8/8 (mode subtitle) |
| summary | 100 | 177 | 6/6 (0.0% fillers) | 8/8 (mode summary) |
| translate_en | 100 | 197 | — | 8/8 (mode translate_en) |
| verbatim | 100 | 75 | 6/6 (1.3% fillers) | 8/8 (mode verbatim) |

## Confirmation runs

Re-runs of the shipped prompt after a wording change. These are what justify keeping a prompt edit: the score has to reach full marks without adding material that was not in the recording.

| fixture | score | job time | not full marks |
|---|---|---|---|
| ar-lecture | **100** | 11.7s | — |
| ar-lecture-long | **100** | 11.6s | — |

## What the measurements changed

- **Two product bugs, found by the eval, not by inspection.** Artifacts were matched to jobs by nothing at all, so two transcriptions in one chat each wrote down the other's file (both marked `done`, both holding the same Arabic text). They are now matched by the token in the filename (`pickForToken`). The channel also raced on connect: two jobs starting together both called `client.connect` and the second died with *Already connected to a transport*; one shared promise fixed it.
- **A harness bug that looked like a product bug.** Driving `wait:false` jobs by spawning a server per MCP call kills the process that owns the job, so the job sits in `waiting` forever while its artifact is already in the chat. Jobs now report `interrupted` when their owning process is gone, and the concurrency scenario runs one long-lived server.
- **Prompt wording is no longer the bottleneck.** Five variants (shipped, terse, structured, minimal, exam-first) all reach full marks on the note fixtures, and the two lecture variants tie. The differences left are inside run-to-run noise, so the shipped wording stays: churn would add risk for nothing. The one real gain came from naming what to do when a lecture has no explicit definitions — which took the long lecture from 7/8 to 8/8 on structure without inventing anything.
- **Arabic gets transliterated, and that is correct.** `pre-renal` comes back as `بريرينال` in a plain transcript and as `pre-renal (بريرينال)` in a note. Scoring only the Latin spelling marked a correct transcript as half-missing; expectations now accept both.
- **Latin-script terms do not survive a synthesised fixture.** The long-lecture source says `furosemide`, `BNP`, `bisoprolol`, `spironolactone`, `orthopnea`; the note says `[غير واضح]` at each one, which is the correct answer to unreadable audio. Term retention in Latin script needs a real human recording, so those terms are out of that fixture's expectations rather than silently scored as model failures.
- **Filler detection had to shrink.** Treating `بص` / `طبعا` / `خلاص` as fillers punished a clean transcript for keeping real words; only hesitation markers count now. The `clean` vs `verbatim` difference is still visible: 0.0% vs 1.3%.

## Recommendation

- Prompt variants: **5 tied at full marks** (V3, V1, V0, V4, V2). Wording is not the limiting factor on these fixtures, so the shipped V0 stays — changing it would be churn.
- Delivery: 12/12 runs produced an artifact.
- Fastest single run: 9.2s at settleMs=4000.
- Best score/latency tradeoff at settleMs=**2000** (score 100, 9.4s mean).
- Two jobs in one chat: 2/2 finished, both at full marks, in about the time of one job. `maxConcurrent: 2` is safe now that artifacts are matched by token (they were being swapped before that fix); the default stays 1 because a chat is a serial conversation and the gain is only worth it for batches.
- Silence between two messages of one job, across 75 message gaps: median 0.00s, p90 2.11s, max 2.14s.
- Shipped `settleMs`: **4000**. A 2000 ms window ties on score and is marginally faster, but it leaves 2142 ms of observed pausing for 2000 ms of allowance — one unlucky job away from a truncated transcript. 4000 still cut the median job from 13.4 s (the old 8000 default) to 10.6 s with no quality change.
