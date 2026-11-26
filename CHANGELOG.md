# Changelog

## 5.4.0 — 2026-11-26
For a controlled study on a local GPU server with an open coding model.
- Added: measured per-request GPU energy (nvidia-smi, 100 ms sampling, all GPUs) with idle-baseline subtraction; records labelled measured with GPU boundary.
- Added: `tools/calibrate.py` fits measured energy per prompt/output token and writes `content/measured_profile.json`; pre-request estimates then use the server's own measurements.
- Added: `--model`, `--large-model`, `--single-model` (hides model choice), `--no-gpu`, `--baseline-seconds`; model kept loaded and warmed up at start; Ollama timings, model digest and exact tokens stored per request.
- Added: token totals in the Observatory, per-mission tokens in the final report (resource group), token and energy totals in `mission_attempts.csv`.
- Tests: 28 backend tests including a simulated two-GPU power stream and calibration fit; end-to-end playthroughs with measured GPU energy.

## 5.3.0 — 2026-11-25
Coach features closer to real coding assistants (same in both conditions; only resource information differs).
- Added: Show a solution (confirmation dialog, logged; answer guard bypassed for this request only).
- Added: assistant choice — small model on this computer vs large cloud model (simulated, authored data-center profile).
- Added: pre-request energy estimates on every coach button and tokens in/out on each response (resource condition).
- Added: follow-up questions within a thread (history sent to the model) and Regenerate.
- Added: Explain my error (uses the latest error or failing check; authored explanations when no model runs).
- Changed: authored hints now carry an authored scenario resource record (labelled), instead of unknown.
- Data: `hint_request`/`hint_delivered` gain kind, assistant, followUp, regenerate, estimate, tokens; new `solution_confirm`, `assistant_choice`; analysis adds per-kind counts and per-hint energy.

## 5.2.2 — 2026-11-25
- Changed: every session is saved to a file in `data/sessions/` by default (no flag needed); sessions without a participant ID are saved too. `--no-save` turns it off.

## 5.2.1 — 2026-11-25
For labs that erase data at logout.
- Added: footer save indicator (research folder saved / cannot be reached / browser only); end-of-session save to the research folder plus automatic session-file download; final report states when it is safe to log out; leave-page warning when nothing is saved off the computer.
- Data: new event `session_complete`.

## 5.2.0 — 2026-11-25
Single-sitting design (see docs/SESSION_GUIDE.md).
- Removed: week-by-week lab plan and mission opening by course week (`--week`, instructor week control).
- Kept: Observatory briefings, matched control briefings, glossary, "Remember from class" reminders, snapshot resume and session import.

## 5.1.0 — 2026-11-25
Adapted for use alongside an introductory Python course (superseded by 5.2).
- Added: course plan (`content/course.json`, 8 labs in standard CS1 order); missions open by course week (`--week N`, or the instructor control in About); server enforces it.
- Added: an Observatory briefing for every mission (idea, worked example, calculator, quick check) and matched control briefings.
- Added: Glossary of 18 resource terms; resume on any lab computer via a shared `--collect` folder, or Load expedition file.
- Changed: Python help reduced to "Remember from class" reminders.
- Data: new events `briefing_check`, `briefing_toggle`, `calculator_use`, `course_week_change`, `session_import`; analysis adds `briefing_correct`, `calculator_uses`.
- Tests: 25 backend tests; end-to-end playthroughs in both conditions including cross-browser resume.

## 5.0.0 — 2026-11-25
Full restructure for research use. See docs/REVIEW_v4.md for the rationale.
- Added: scenario engine (paper Eqs. 1–6), five Observatory Challenges, interval plot, evidence-basis chips.
- Added: resource/control conditions, participant IDs, consent gate, `--collect` JSONL capture, analysis tool, data dictionary.
- Added: graduated hints (nudge/point/explain), answer guard, labelled authored fallback.
- Changed: checks and solutions are server-side; runner has rlimits, process-group kill, concurrent runs, per-run Stop.
- Changed: modular, readable ES modules; system fonts; strict CSP; WCAG 2 AA fixes.
- Fixed: zero reported for out-of-boundary cooling water; per-keystroke full-code logging; overlapping scene labels.
- Tests: 21 backend, 8 scenario-model, end-to-end playthrough in both conditions, axe-core audit.

## 4.0.0
Single-user local prototype (previous build).
