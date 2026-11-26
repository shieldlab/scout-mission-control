# Architecture

```
Browser (web/)                                   Local host (server/, Python stdlib)
┌───────────────────────────────┐   HTTP/JSON    ┌──────────────────────────────────────┐
│ main.js      UI wiring         │ ─────────────▶ │ scout_server.py  routes, origin check │
│ store.js     session + events  │  /api/run      │   ├─ runner.py   child process,       │
│ scenarios.js formal model      │  /api/hint     │   │              rlimits, per-check ns │
│ scenario-library.js challenges │  /api/stop     │   ├─ hints.py    Ollama | authored,   │
│ challenge.js comparison UI     │  /api/config   │   │              answer guard          │
│ scene.js     rover SVG         │  /api/log      │   └─ measurement.py  evidence records  │
└───────────────────────────────┘  /api/status    └──────────────────────────────────────┘
        localStorage (session)                     data/*.jsonl (only with --collect)
```

## Design commitments (map to the paper's principles)
- **Separation of learning activity and resource model.** Missions, checks and coach are identical in both conditions; only resource displays and the review activity differ. This keeps the experimental contrast clean (paper §5.3).
- **Evidence labels everywhere (P4).** Every resource number carries a basis: measured, estimated, authored, unknown. Unknown is `null`, never 0. Totals are *known subtotals* with an unknown count.
- **Scenario engine is pure and tested.** `scenarios.js` has no DOM access; its states are computed, not stored with the challenge, and pinned by tests.
- **Server is the authority** for tests, solutions and hint policy (which missions allow the coach, which levels exist).

## Request lifecycle: Run
1. Browser posts `{missionId, runId, code}`.
2. Host looks up the mission's checks, starts `runner.py` in a temp directory with `start_new_session` and rlimits, and brackets it with `EventMeter`.
3. Runner executes the code once per check in a fresh namespace (top-level input substitution for value checks), returns results and stdout.
4. Host attaches the resource record; browser logs `run_result` with it.

## Known gaps / roadmap
| Gap | Plan |
|---|---|
| Not a sandbox | Container per run (e.g. rootless Podman/gVisor) or browser-side Pyodide worker for zero-install mode |
| Single machine | Institutional gateway with SSO, per-student storage, instructor dashboard |
| RAPL rarely readable | Optional adapters: wall-plug meter, NVML for GPUs, documented calibration protocol |
| Leak guard is heuristic | Evaluate with real models on a labelled hint set; add similarity to student's *next* code |
