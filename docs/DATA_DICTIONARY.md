# Data dictionary (`scout.session/5.0`, game v5.4)

Each session export is one JSON object; `--collect` writes the same events as JSON lines. Merge on `(session, seq)`.

## Session fields
| Field | Meaning |
|---|---|
| `id` | Random UUID for this session |
| `participant` | Pseudonymous ID from `?pid=` (or `anon`) |
| `condition` | `resource` or `control`; fixed at creation |
| `consent` | `agreed`, `declined`, or `not_required` |
| `activeSeconds` | Seconds the page was visible, focused, and used in the last 2 min |
| `missions[]` | Per mission: `code`, `runs`, `hints[]`, `answers`, `reflection`, `challenge`, `done` |

## Common event fields
`seq` (increasing), `type`, `at` (ISO time), `session`, `participant`, `condition`, `mission`, `activeSeconds`.

## Event types
| Type | Extra fields |
|---|---|
| `session_start` / `session_resume` | `userAgent`, `hostVersion` |
| `consent` | `decision` |
| `session_complete` | `activeSeconds` (first time the final report opens) |
| `mission_enter` / `mission_leave` | — |
| `code_snapshot` | `code`, `editsSinceLast` (written after 1.5 s idle and before runs/hints) |
| `run_start` | `runId`, `code` |
| `run_result` | `runId`, `status` (`passed`, `failed_checks`, `error`, `timeout`, `stopped`, `service_unavailable`), `results[]`, `error`, `pythonDurationMs`, `resource` |
| `run_interrupted` | `runId` (page closed mid-run) |
| `hint_request` | `kind` (`hint`, `error`, `solution`), `level` (1 nudge, 2 point, 3 explain), `assistant` (`small_local`, `large_cloud`), `question`, `code`, `runsSoFar`, `followUp`, `regenerate`, `estimate` (resource condition: the pre-request range shown) |
| `hint_delivered` | `hint{id, threadId, kind, level, assistant, followUp, regenerate, source: local_llm|authored_hint, model, text, leakGuard, tokens, tokensEstimated}`, `promptTokens`, `outputTokens`, `fallbackReason`, `resource` |
| `solution_confirm` | `confirmed` (true = showed the solution, false = chose a hint first) |
| `assistant_choice` | `assistant` |
| `hint_error` | `level`, `message`, `resource` |
| `briefing_check` | `briefing` (title), `kind` (`resource`/`control`), `choice`, `correct` — first answer to the briefing quick check |
| `briefing_toggle` | `open` |
| `calculator_use` | `calculator` (`energy`, `water`, `facility`, `repeat`) |
| `challenge_answer` | `challenge`, `choice`, `justification`, `engineState`, `correct` |
| `reflection_saved` | `text` |
| `mission_complete` | `code`, `answers{quiz, quizCorrect}`, `reflection`, `runs`, `hints` |
| `calibration_change` | `config` |
| `session_import` | `fileName` |
| `gpu_baseline` | `baselineW`, `baselineAt` (researcher re-measured idle power) |
| `panel_open`, `visibility`, `session_export`, `starter_restore`, `run_stop_request` | — |

## `resource` record
| Field | Meaning |
|---|---|
| `kind` | `code_execution`, `local_llm`, or an assistant profile (`small_local`, `large_cloud`) for scenario records |
| `scenario` | `true` when the record is an authored teaching scenario (no metered model call, or the simulated large cloud model) |
| `tokens` | `{prompt, output}` for coach requests |
| `boundary` | `device` (local CPU/teaching), `gpu` (measured GPU boards) or `it` (data center, simulated) |
| `grossEnergyWh`, `baselineW`, `meanW` | Measured GPU requests: energy before idle subtraction, idle watts subtracted, mean watts during the request |
| `timings` | Ollama durations in ns: `total_duration`, `load_duration`, `prompt_eval_duration`, `eval_duration` |
| `model`, `modelDigest` | Exact model used for the request |
| `durationMs` | Host wall time of the event |
| `energyWh` | `[lo, hi]` or `null` (unknown) |
| `energyBasis` | `measured`, `estimated`, `authored`, `unknown` |
| `waterMl` | `[lo, hi]` electricity-related water or `null` |
| `directCoolingWaterMl` | Always `null` locally (outside boundary, not zero) |
| `inputs` | Calibration values in force for this event |

## Analysis tables (`tools/analyze_sessions.py`)
`mission_attempts.csv` (participant × mission, incl. `briefing_correct`, `calculator_uses`, `error_explains`, `solutions_viewed`, `solution_declined`, `followups`, `regenerations`, `large_model_requests`, `prompt_tokens`, `output_tokens`, `tokens_estimated`, `hint_energy_wh_lo/hi`; hint levels, error explains and solutions count first requests only), `challenges.csv` (with empty `rubric_score_0_3` column for two-rater coding), `hints.csv` (adds `tokens_estimated`, `mean_gpu_w`, `eval_duration_s`, `load_duration_s`, `model_digest`), `summary.txt`.
