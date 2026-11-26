# Critical review of Scout Mission Control v4 (Build 4)

Reviewed against two questions: (1) is it credible as the prototype in an NSF IUSE: EDU proposal, and (2) does it implement what the companion manuscript describes? Verdict: **v4 was a solid single-user demo with unusually honest measurement boundaries, but it was not strong enough to present as the proposal's research instrument.** The issues below were addressed in v5.

## What v4 did well (kept in v5)
- Real Python execution with public checks, staged missions (print → independent function), no-penalty retries, and reflection placed after success.
- Careful resource honesty: no per-character energy factors, explicit boundaries, unknown kept separate from zero.
- Loopback-only host with origin checks and an explicit "not a sandbox" warning.
- A local-only LLM path (Ollama) with no cloud calls.

## Weaknesses that would draw reviewer criticism

| # | Area | v4 finding | Why it matters for NSF | v5 fix |
|---|------|-----------|-----------------------|--------|
| 1 | **Core idea not implemented** | The resource "observatory" showed *Unavailable* on almost every machine (RAPL is root-only on modern Linux; no default calibration). `accounting.js` was a stub (`totalOperations` always null, `PHASES` empty). The paper's scenario model, workflow comparisons and five-state reasoning did not exist in code. | A demo whose central feature is blank undermines the "prototype exists" claim and the intellectual merit of resource literacy. | `scenarios.js` implements the paper's formal model (Eqs. 1-6) and is unit-tested. Five authored **Observatory Challenges** (reversal, equal energy/unequal water, missingness, boundary mismatch, trade-off). Labelled authored teaching profile gives interval values when nothing is measured. |
| 2 | **Not research-ready** | No experimental condition, no participant ID, no consent step, no server-side collection; every keystroke stored the whole program in `localStorage` (quota failure in long sessions); resource-literacy items were four generic MCQs cycled across missions. | IUSE reviewers look for evaluation readiness: a manipulable condition, clean data capture, and an analysis path. | `?condition=resource|control` (fixed per session), `?pid=` pseudonymous ID, `?study=1` consent gate, debounced code snapshots, `--collect` JSONL capture, `tools/analyze_sessions.py` → CSV tables, data dictionary. Control condition gets time-matched reflection prompts. |
| 3 | **Code quality** | `app.js` was 33 KB on 86 lines (minified-style one-liners); globals; logic, rendering and state mixed; duplicated stop/timeout paths. | Open-source dissemination and broader-impacts claims are hard to defend if the code cannot be read or extended. | ES modules by responsibility (state, API, scene, scenarios, challenge, UI), documented Python modules, consistent style. |
| 4 | **Testing** | 5 Python tests; no JS tests; no browser test (README admitted visual QA was outstanding). | "Tested prototype" claims need evidence. | 21 backend tests, 8 scenario-engine tests, full Playwright playthrough in both conditions, axe-core WCAG 2 A/AA audit (0 violations), CI workflow. |
| 5 | **Hint quality control** | Single prompt; "do not give the solution" was only an instruction. No graduated help; no offline mode, so demos failed without Ollama. | Over-reliance and solution leakage are the field's main concern (Prather et al. 2024; Kazemitabaar et al. 2023). | Three hint levels (nudge / point / explain), server-side **answer guard** that removes fenced code and reference-solution lines and withholds leaking hints (logged), clearly labelled authored hints when no model is available. |
| 6 | **Integrity of checks** | Tests were sent from the browser and executed as given; reference solutions shipped to the client in `missions.js`. | A curious student (or study participant) could read answers or post their own "tests". | Checks are read from server-side content; solutions live in `content/solutions.json`, never served. |
| 7 | **Execution safety** | No CPU/memory/file limits; Stop killed only the direct interpreter; one global lock (one run at a time for the whole host). | Lab pilots with several students on one machine would block or hang. | POSIX rlimits (CPU, 768 MB address space, 1 MB file size), process-group kill, up to 4 concurrent runs with per-run Stop, `input()` handled with a friendly message. Still documented as *not a sandbox*. |
| 8 | **Contradictions with own principles** | `directCoolingWaterMl: 0` returned as a number despite "unknown is not zero". | Reviewers in sustainability will spot it. | Reported as `null` with an explanation; authored hints are `unknown`, not 0 Wh. |
| 9 | **Accessibility & privacy** | Google Fonts loaded by default (third-party request); unstyled serif fallback when offline; overlapping scene labels; Tab trapped in the editor. | Section 504/WCAG expectations; IRB and FERPA questions about third-party requests. | System fonts only, strict Content-Security-Policy, skip link, Escape-then-Tab to leave the editor, reduced-motion support, contrast fixed, aria-live on results. |

## Remaining limitations (state these honestly in the proposal)
- Not a security sandbox; a multi-user classroom deployment needs container isolation and authentication (Year 1 engineering task).
- The browser-only Pyodide mode described in the paper is still a specified extension.
- Hint-quality and leak-guard effectiveness with real models have not been evaluated; the guard is heuristic.
- No learning-effect evidence yet; in-game checks are exploratory, not validated instruments.
