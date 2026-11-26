# Running Scout in one sitting (v5.4)

Each student completes all ten missions in a single supervised session of about 75–95 minutes. Scout does not teach Python syntax: schedule the session after students have covered print, variables, arithmetic, if/else, for loops, lists and functions in class (typically weeks 8–11 of a CS1 course). Python is the vehicle; the content is energy and water reasoning.

## Session flow
| Part | Missions | Observatory briefing (resource group) | Challenge | Approx. minutes |
|---|---|---|---|---|
| Consent and warm-up | 1–3 | Every Run uses electricity; power vs energy; totals add up | — | 15 |
| Core | 4–6 | From energy to water; count the whole workflow; repetition multiplies | C1 Reversal (after 5) | 25 |
| Data centers and evidence | 7–9 | Two kinds of water; measured/estimated/unknown; boundaries | C2, C3, C4 | 30 |
| Independent mission | 10 | Trade-offs and decisions | C5 | 15 |
| Export and post-test | — | — | — | 5–10 |

A short break after mission 6 is reasonable; progress is saved in the browser.

## Each mission
1. **Briefing** (2–3 min): one idea, a worked example, a calculator (resource group), a one-question quick check (first answer recorded).
2. **Code** (5–10 min): the mission task. "Remember from class" holds a one-line syntax reminder only.
3. **Review** (2–5 min): quiz, then the Observatory challenge (resource) or a matched reflection prompt (control).

The control group sees rover-engineering briefings of the same length and format, so time on task stays comparable. The resource group also has a **Glossary** button.

## Saving
Every session is saved automatically as a file in `data/sessions/` inside the game folder:
- `<pid>.session.json`: the complete session (or `anon__<id>.session.json` without `?pid=`)
- `<pid>__<id>.jsonl`: the event log

The footer shows **Saved to file ✓ hh:mm**. When the final report opens, Scout saves once more and also downloads a copy. Use `--collect <folder>` to save somewhere else, or `--no-save` to turn file saving off.

If lab computers erase data at logout, copy `data/sessions/` off the computer after the session.

## Study server checklist (once per study day)
1. Close other GPU programs. Start: `python server.py --model qwen2.5-coder:32b --single-model`. Check the terminal: GPU metering on, idle baseline in watts, model ready.
2. If the model or computer changed since the last calibration, run `python tools/calibrate.py --rounds 3` and restart the server.
3. In Ledger → Calibrate, set the grid water intensity and its source.
4. Run one test request; the ledger should show it as **MEASURED**.

## Launch link per participant
`http://127.0.0.1:8765/?reset=1&condition=resource&pid=P07&study=1`

Start the server with `python3 server.py`; sessions are saved to files automatically. If a browser closes mid-session, reopen the same link **without** `reset=1`; with collection on, the expedition is also restored from the saved snapshot. Students can also use **Export session** / **Load expedition file**.

## If the session must be shorter
Options, in order of least impact on the research design: drop the calculator interaction; end at mission 9 and give C5 as a paper post-test item; or split into two sittings within one week (resume as above).
