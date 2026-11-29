# Tuning results

Generated 2026-11-29T23:24:08.413Z — every run is real speech through Instinct on `sohail_personal`.

## Prompt variants (score /100, higher is better)

| variant | fixture | mode | score | latency | worst checks |
|---|---|---|---|---|---|
| V0 default (shipped) | ar-note | clean | **100** | 15.9s | — |
| V1 terse contract | ar-note | clean | **100** | 15.8s | — |
| V2 structured skeleton | ar-note | clean | **100** | 15.6s | — |
| V3 minimal | ar-note | clean | **100** | 15.4s | — |
| V0 default (shipped) | ar-lecture | lecture | **100** | 21.9s | — |
| V4 exam-first lecture | ar-lecture | lecture | **100** | 20.0s | — |
| V0 default (shipped) | en-note | clean | **100** | 17.5s | — |
| V1 terse contract | en-note | clean | **100** | 15.3s | — |
| V2 structured skeleton | en-note | clean | **100** | 15.5s | — |
| V3 minimal | en-note | clean | **100** | 15.4s | — |

## Recommendation

- Best prompt variant overall: **V0** (won 3/3 cases).
- Delivery: 10/10 runs produced an artifact.
