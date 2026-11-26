"""Turn Scout session data into analysis-ready CSV tables.

Accepts exported session files (*.json from "Export session") and/or server
collection files (*.jsonl from `--collect`). Standard library only.

    python tools/analyze_sessions.py data/ --out analysis/

Outputs
  mission_attempts.csv  one row per participant x mission (runs, hints by level,
                        active seconds to completion, briefing quick check, calculator use,
                        quiz, challenge, reflection)
  challenges.csv        one row per observatory challenge answer (for rubric coding)
  hints.csv             one row per hint (level, source, guard outcome, text)
  summary.txt           descriptive counts by condition (no inferential statistics)

Rows are keyed by (participant, session). Events are de-duplicated on (session, seq).
"""
from __future__ import annotations

import argparse
import csv
import json
from collections import Counter, defaultdict
from pathlib import Path


def load_events(paths: list[Path]) -> list[dict]:
    seen, events = set(), []
    files = [f for p in paths for f in (sorted(p.rglob("*")) if p.is_dir() else [p]) if f.suffix in (".json", ".jsonl")]
    for f in files:
        text = f.read_text(encoding="utf-8")
        batch = [json.loads(line) for line in text.splitlines() if line.strip()] if f.suffix == ".jsonl" else json.loads(text).get("events", [])
        for e in batch:
            key = (e.get("session"), e.get("seq"))
            if key not in seen:
                seen.add(key)
                events.append(e)
    return sorted(events, key=lambda e: (e.get("session") or "", e.get("seq") or 0))


def mission_rows(events: list[dict]) -> list[dict]:
    rows: dict[tuple, dict] = {}
    entered: dict[tuple, float] = {}
    for e in events:
        key = (e.get("participant"), e.get("session"), e.get("mission"))
        row = rows.setdefault(key, {"participant": key[0], "session": key[1], "condition": e.get("condition"), "mission": key[2],
                                    "runs": 0, "runs_passed": 0, "runs_error": 0, "hints": 0, "hint_l1": 0, "hint_l2": 0, "hint_l3": 0,
                                    "hint_llm": 0, "hint_authored": 0, "hints_withheld": 0,
                                    "error_explains": 0, "solutions_viewed": 0, "solution_declined": 0, "followups": 0,
                                    "regenerations": 0, "large_model_requests": 0,
                                    "prompt_tokens": 0, "output_tokens": 0, "tokens_estimated": 0, "hint_energy_wh_lo": 0.0, "hint_energy_wh_hi": 0.0, "runs_before_first_hint": "",
                                    "active_seconds_to_complete": "", "completed": 0, "quiz_correct": "",
                                    "briefing_correct": "", "calculator_uses": 0,
                                    "challenge": "", "challenge_choice": "", "challenge_correct": "", "reflection": ""})
        t = e.get("type")
        if t in ("session_start", "mission_enter") and key not in entered:
            entered[key] = e.get("activeSeconds", 0)
        if t == "run_result":
            row["runs"] += 1
            row["runs_passed"] += e.get("status") == "passed"
            row["runs_error"] += e.get("status") in ("error", "timeout")
        elif t == "hint_delivered":
            h = e.get("hint", {})
            if row["hints"] == 0:
                row["runs_before_first_hint"] = row["runs"]
            row["hints"] += 1
            kind = h.get("kind", "hint")
            initial = not h.get("followUp") and not h.get("regenerate")  # follow-ups/regenerations counted separately
            if kind == "hint" and initial:
                row[f"hint_l{h.get('level', 1)}"] += 1
            row["error_explains"] += kind == "error" and initial
            row["solutions_viewed"] += kind == "solution" and initial
            row["followups"] += bool(h.get("followUp"))
            row["regenerations"] += bool(h.get("regenerate"))
            row["large_model_requests"] += h.get("assistant") == "large_cloud"
            row["prompt_tokens"] += (h.get("tokens") or {}).get("prompt") or 0
            row["output_tokens"] += (h.get("tokens") or {}).get("output") or 0
            row["tokens_estimated"] += bool(h.get("tokensEstimated"))
            energy = (e.get("resource") or {}).get("energyWh")
            if energy:
                row["hint_energy_wh_lo"] += energy[0]
                row["hint_energy_wh_hi"] += energy[1]
            row["hint_llm" if h.get("source") == "local_llm" else "hint_authored"] += 1
            row["hints_withheld"] += bool((h.get("leakGuard") or {}).get("withheld"))
        elif t == "solution_confirm" and not e.get("confirmed"):
            row["solution_declined"] += 1
        elif t == "briefing_check" and row["briefing_correct"] == "":
            row["briefing_correct"] = int(bool(e.get("correct")))
        elif t == "calculator_use":
            row["calculator_uses"] += 1
        elif t == "challenge_answer":
            row.update(challenge=e.get("challenge"), challenge_choice=e.get("choice"), challenge_correct=int(bool(e.get("correct"))))
        elif t == "mission_complete":
            row["completed"] = 1
            row["active_seconds_to_complete"] = round(e.get("activeSeconds", 0) - entered.get(key, 0), 1)
            answers = e.get("answers") or {}
            row["quiz_correct"] = "" if "quizCorrect" not in answers else int(answers["quizCorrect"])
            row["reflection"] = e.get("reflection", "")
    return list(rows.values())


def write_csv(path: Path, rows: list[dict]) -> None:
    if not rows:
        return
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("inputs", nargs="+", type=Path)
    parser.add_argument("--out", type=Path, default=Path("analysis"))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    events = load_events(args.inputs)
    missions = [r for r in mission_rows(events) if r["mission"]]
    write_csv(args.out / "mission_attempts.csv", missions)
    write_csv(args.out / "challenges.csv", [
        {"participant": e.get("participant"), "session": e.get("session"), "condition": e.get("condition"), "mission": e.get("mission"),
         "challenge": e.get("challenge"), "choice": e.get("choice"), "engine_state": e.get("engineState"), "correct": int(bool(e.get("correct"))),
         "justification": e.get("justification", ""), "rubric_score_0_3": ""}
        for e in events if e.get("type") == "challenge_answer"])
    write_csv(args.out / "hints.csv", [
        {"participant": e.get("participant"), "session": e.get("session"), "condition": e.get("condition"), "mission": e.get("mission"),
         "kind": e["hint"].get("kind", "hint"), "level": e["hint"].get("level"), "assistant": e["hint"].get("assistant"),
         "follow_up": int(bool(e["hint"].get("followUp"))), "regenerate": int(bool(e["hint"].get("regenerate"))),
         "source": e["hint"].get("source"), "model": e["hint"].get("model"),
         "withheld": int(bool((e["hint"].get("leakGuard") or {}).get("withheld"))), "question": e["hint"].get("question", ""),
         "text": e["hint"].get("text", ""), "prompt_tokens": e.get("promptTokens"), "output_tokens": e.get("outputTokens"),
         "energy_wh_lo": ((e.get("resource") or {}).get("energyWh") or [None, None])[0],
         "energy_wh_hi": ((e.get("resource") or {}).get("energyWh") or [None, None])[1],
         "energy_basis": (e.get("resource") or {}).get("energyBasis"),
         "tokens_estimated": int(bool(e["hint"].get("tokensEstimated"))),
         "mean_gpu_w": (e.get("resource") or {}).get("meanW"),
         "eval_duration_s": ((((e.get("resource") or {}).get("timings") or {}).get("eval_duration") or 0) / 1e9) or None,
         "load_duration_s": ((((e.get("resource") or {}).get("timings") or {}).get("load_duration") or 0) / 1e9) or None,
         "model_digest": (e.get("resource") or {}).get("modelDigest")}
        for e in events if e.get("type") == "hint_delivered" and e.get("hint")])

    by_condition: dict[str, Counter] = defaultdict(Counter)
    participants: dict[str, set] = defaultdict(set)
    for r in missions:
        c = by_condition[r["condition"]]
        participants[r["condition"]].add(r["participant"])
        c["missions_completed"] += r["completed"]
        c["runs"] += r["runs"]
        c["hints"] += r["hints"]
        if r["challenge_correct"] != "":
            c["challenges"] += 1
            c["challenges_correct"] += r["challenge_correct"]
    lines = [f"Events: {len(events)} (de-duplicated)", ""]
    for cond, c in sorted(by_condition.items(), key=lambda kv: str(kv[0])):
        lines.append(f"[{cond}] participants={len(participants[cond])} " + " ".join(f"{k}={v}" for k, v in sorted(c.items())))
    lines += ["", "Descriptive only. Inferential analysis must follow the preregistered plan (participant/classroom as unit)."]
    (args.out / "summary.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))
    print(f"Tables written to {args.out}/")


if __name__ == "__main__":
    main()
