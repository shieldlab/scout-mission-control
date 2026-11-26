# Scout Mission Control (v5.4)

A browser-based Python expedition for complete beginners that teaches **resource-aware help-seeking with coding assistants**. Students bring a rover online across ten staged missions (print → independent function), can ask a graduated coach for help, and — in the resource condition — learn to reason about the energy and water behind computation through evidence-labelled readouts and workflow-comparison challenges.

Research prototype for the *Scout* framework (Shahid, manuscript in preparation). Not a validated intervention.

## Quick start
Requires Python 3.10+ (no pip packages). From this folder:

```sh
python server.py            # Windows: py server.py
```
Open http://127.0.0.1:8765. Every session is saved automatically as a file in `data/sessions/`. In VS Code: *Terminal → Run Task → Scout: Start local game*.

The coach (missions 4–9) offers Nudge / Point / Explain hints, **Explain my error**, **Show a solution** (with a confirmation), follow-up questions and **Regenerate**, and a choice between a small model on this computer and a large cloud model (simulated). In the resource condition each request shows an estimate before asking and its tokens afterwards.

Optional local model for the coach: install [Ollama](https://ollama.com), then `ollama pull qwen2.5-coder:3b`. Without it, the coach serves clearly labelled **authored** hints, so demos work offline.

## Study server (open model, measured energy)
On the study computer (NVIDIA GPU, Ollama installed):

```sh
ollama pull qwen2.5-coder:32b
python server.py --model qwen2.5-coder:32b --single-model     # measures idle GPU power, warms up the model
python tools/calibrate.py --rounds 3                           # once per model/computer; then restart the server
```
Every coach request is then metered on the GPU (idle power subtracted), with exact token counts, timings and the model version. See docs/MEASUREMENT.md.

## Session use
Played in **one supervised sitting** (about 75–95 minutes, all ten missions) after students have learned basic Python in class. Scout uses that Python to teach energy and water reasoning through short briefings, a glossary and comparison challenges. See **docs/SESSION_GUIDE.md**.

## Study mode
| URL parameter | Effect |
|---|---|
| `?condition=resource` (default) | Observatory + five comparison challenges |
| `?condition=control` | Same missions, coach and quizzes; resource displays replaced by time-matched reflection prompts |
| `?pid=P017` | Pseudonymous participant ID stored with every event |
| `?study=1` | Consent gate (replace placeholder text with your IRB-approved sheet) |
| `?reset=1` | Discard the session stored in this browser |

The condition is fixed when a session is created. To capture data on the lab machine without relying on student exports:

```sh
python server.py --collect data/sessions      # appends events to data/sessions/<pid>__<session>.jsonl
python tools/analyze_sessions.py data/sessions --out analysis/
```

## What is in the box
```
server/        scout_server.py (host, API), runner.py (executes student code), measurement.py, hints.py
web/           index.html, css/app.css, js/ (main, store, api, scene, scenarios, scenario-library, challenge, util)
content/       missions.json (served), course.json (session info, glossary), solutions.json (server-only: tests + answer guard)
tools/         analyze_sessions.py -> mission_attempts.csv, challenges.csv, hints.csv, summary.txt
tests/         test_backend.py, js/scenarios.test.mjs, e2e/playthrough.cjs
docs/          SESSION_GUIDE.md, REVIEW_v4.md, ARCHITECTURE.md, DATA_DICTIONARY.md, MEASUREMENT.md, PROPOSAL_ALIGNMENT.md
```

## Tests
```sh
python -m unittest discover -s tests -v          # 25 backend tests
node --test tests/js/scenarios.test.mjs          # scenario engine (paper Eqs. 1-6)
python server.py --port 8770 & node tests/e2e/playthrough.cjs resource   # needs Playwright
```
CI runs all three (`.github/workflows/ci.yml`). Verified for this release: all reference solutions pass and all starters fail; full playthroughs in both conditions; axe-core WCAG 2 A/AA audit with 0 violations.

## Safety and scope
Loopback only. Student code runs as the current user with CPU, memory and file-size limits, but **this is not a sandbox**; do not expose the server on a network or use it as a shared grading service. Classroom deployment needs isolated execution and authentication (see docs/ARCHITECTURE.md). No cloud APIs, no third-party web requests, no analytics.

## License
MIT (see LICENSE). Confirm with your institution before release.
