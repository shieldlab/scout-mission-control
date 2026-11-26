# How v5 supports the NSF IUSE: EDU proposal

## Feature → design principle (paper Table 3) → evidence it produces
| Principle | Implemented as | Logged evidence |
|---|---|---|
| P1 Progressive integration | 10 staged missions; observatory visible throughout, comparison challenges begin at mission 5 | `mission_complete`, time to complete |
| P2 Actionable assistance | Coach levels nudge → point → explain; guide-only for missions 1-3; no coach on mission 10 | `hint_request.level`, `runsSoFar`, next `code_snapshot` |
| P3 Workflow visibility | Session ledger of every run and hint; challenge cards list every operation | `resource` per event |
| P4 Epistemic transparency | Basis chips (measured/estimated/authored/unknown); unknown never zero; known subtotal + unknown count | `energyBasis`, `waterBasis` |
| P5 Non-punitive agency | No points for fewer hints; no leaderboard; help never blocks progress | — |
| P6 Transfer-oriented assessment | Mission 10 without coach; challenge 5 in an unfamiliar context; justification text | `challenge_answer.justification` |

## Research questions this instrument can serve
- **RQ (resource literacy):** challenge correctness and rubric-scored justifications, resource vs control on a common post-test.
- **RQ (help-seeking):** hint level choice, runs before first hint, hint→revision sequences, by condition.
- **RQ (no harm to programming learning):** completion, runs to pass, mission-10 performance, external delayed task.

## Phrasing for the proposal (accurate to this build)
> "A working prototype (v5) runs ten Python missions with real execution, a graduated local-LLM coach with an answer guard and offline authored fallback, an evidence-labelled resource ledger, and five comparison challenges implementing the formal scenario model. It supports randomized resource/control conditions, pseudonymous IDs, consent gating, and local event collection with an analysis pipeline. It has passed automated backend, scenario-model, end-to-end and WCAG 2 AA accessibility checks. It has not yet been evaluated with students."

Avoid claiming: learning gains, energy savings, sandboxed classroom deployment, validated instruments, or model-quality results.

## Year-1 engineering tasks to budget
Isolated execution for classroom use; instructor dashboard; Pyodide zero-install mode; hint-quality evaluation set; Spanish localization (broadening participation); screen-reader usability testing with students.
