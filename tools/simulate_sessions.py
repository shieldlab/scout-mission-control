"""Simulated learners: play all ten Scout missions with fixed help-seeking strategies.

Measures what each strategy costs in coach requests, tokens and energy, using the real
running server (real local model, real GPU meter on the study computer). No students.

    # 1) start the study server in another terminal, e.g.
    python3 server.py --model qwen2.5-coder:32b --single-model
    # 2) run the simulation (3 sessions per strategy)
    python3 tools/simulate_sessions.py --runs 3
    # optional: a small model plays the student and tries to fix the code after each hint
    python3 tools/simulate_sessions.py --runs 3 --student-model qwen2.5-coder:1.5b

Output (in data/simulations/<timestamp>/, never mixed with student data):
    report.html      tables and charts to open in a browser
    summary.md       the same tables as Markdown (easy to paste into a paper draft)
    sessions.csv     one row per simulated session
    requests.csv     one row per coach request (tokens, energy, basis, duration)
    sessions/*.jsonl event logs in the normal Scout format (work with the dashboard
                     and tools/analyze_sessions.py)
    run_info.json    server version, model, GPU baseline, settings

These are SIMULATED WORKLOADS, not student data: they show the resource cost of help-seeking
strategies and check the system end to end. They say nothing about learning.
Standard library only.
"""
from __future__ import annotations

import argparse
import csv
import html
import json
import math
import re
import statistics
import sys
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OLLAMA = "http://127.0.0.1:11434/api/chat"

# Action scripts for coach missions (4-9). run = run the current code; fix = apply a fix
# (the student model's attempt if --student-model is set, else nothing changes until the
# reference solution is applied at the end).
STRATEGIES = {
    # heavy_user = follow-ups, a regeneration, error explanations and a solution
    "independent":    {"label": "Independent (no help)",        "plan": ["run", "fix_run", "solve"]},
    "hint_ladder":    {"label": "Hint ladder",                  "plan": ["run", "nudge", "fix_run", "point", "fix_run", "explain", "fix_run", "solve"]},
    "error_driven":   {"label": "Error-driven",                 "plan": ["run", "error", "fix_run", "error", "fix_run", "solve"]},
    "solution_first": {"label": "Solution first",               "plan": ["solution", "solve"]},
    "heavy_user":     {"label": "Heavy user",
                       "plan": ["run", "nudge", "followup", "followup", "regenerate", "explain", "fix_run", "error", "fix_run", "solution", "solve"]},
}
KIND_LABEL = {("hint", 1): "Nudge", ("hint", 2): "Point", ("hint", 3): "Explain", ("error", 2): "Explain error", ("solution", 1): "Solution"}


class Api:
    def __init__(self, url: str):
        self.url = url.rstrip("/")

    def get(self, path: str) -> dict:
        with urllib.request.urlopen(self.url + path, timeout=30) as r:
            return json.load(r)

    def post(self, path: str, body: dict, timeout: float = 600) -> dict:
        req = urllib.request.Request(self.url + path, json.dumps(body).encode(), {"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            try:
                return {"error": json.load(e).get("error", str(e)), "httpStatus": e.code}
            except Exception:
                return {"error": str(e), "httpStatus": e.code}


def student_attempt(model: str, goal: str, code: str, hint_text: str) -> str | None:
    """Ask a (small) model, playing the student, for a corrected program. Returns code or None."""
    prompt = (f"You are a beginner Python student. Task: {goal}\n\nYour current code:\n{code}\n\n"
              f"Your coach said: {hint_text}\n\nWrite your corrected full program. Reply with only the code in one ```python block.")
    body = json.dumps({"model": model, "messages": [{"role": "user", "content": prompt}], "stream": False,
                       "keep_alive": "60m", "options": {"temperature": 0.3, "num_predict": 300}}).encode()
    try:
        with urllib.request.urlopen(urllib.request.Request(OLLAMA, body, {"Content-Type": "application/json"}), timeout=300) as r:
            text = json.load(r)["message"]["content"]
    except Exception as exc:  # noqa: BLE001
        print(f"      (student model unavailable: {exc})")
        return None
    m = re.search(r"```(?:python)?\s*\n(.*?)```", text, re.S)
    return (m.group(1) if m else text).strip() + "\n"


class Session:
    def __init__(self, pid: str, strategy: str, student_model: str | None):
        self.id, self.pid, self.strategy = str(uuid.uuid4()), pid, strategy
        self.student_model = student_model
        self.events: list[dict] = []
        self.seq, self.t0 = 0, time.monotonic()
        self.requests: list[dict] = []
        self.runs = 0
        self.solved_by_student = 0
        self.reference_used = 0

    def log(self, etype: str, mission: str, **extra) -> None:
        self.seq += 1
        self.events.append({"seq": self.seq, "type": etype, "at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                            "session": self.id, "participant": self.pid, "condition": "resource", "mission": mission,
                            "activeSeconds": round(time.monotonic() - self.t0),
                            "simulation": {"strategy": self.strategy, "studentModel": self.student_model}, **extra})


def problem_text(result: dict, tests: list[dict]) -> str:
    """Same text the game sends for "Explain my error": the exception, or each failing check."""
    if result.get("error"):
        return str(result["error"])
    lines = []
    for r, t in zip(result.get("results", []), tests):
        if not r.get("pass"):
            detail = r.get("error") or f"Got {r.get('actual')}; expected {r.get('expected')}"
            lines.append(f"{t.get('name', 'check')}: {detail}")
    return "\n".join(lines)


def passed(result: dict) -> bool:
    res = result.get("results") or []
    return not result.get("error") and bool(res) and all(r.get("pass") for r in res)


def play(api: Api, s: Session, missions: list[dict], solutions: dict, source: str) -> None:
    plan = STRATEGIES[s.strategy]["plan"]
    for i, m in enumerate(missions):
        mid = m["id"]
        s.log("session_start" if i == 0 else "mission_enter", mid)
        code = m["starter"]
        last_result: dict = {}
        thread: list[dict] = []
        last_hint: dict | None = None
        last_text = ""
        solved = False

        def run(c: str) -> dict:
            nonlocal last_result
            rid = uuid.uuid4().hex
            s.log("run_start", mid, runId=rid, code=c)
            r = api.post("/api/run", {"missionId": mid, "runId": rid, "code": c})
            status = "passed" if passed(r) else ("error" if r.get("error") else "failed_checks")
            s.log("run_result", mid, runId=rid, status=status, results=r.get("results", []), error=r.get("error"),
                  pythonDurationMs=r.get("pythonDurationMs"), resource=r.get("resource"))
            s.runs += 1
            last_result = r
            return r

        def ask(kind: str, level: int, follow: bool = False, regen: bool = False) -> None:
            nonlocal last_hint, last_text, thread
            if kind == "solution":
                s.log("solution_confirm", mid, confirmed=True)
            history = thread[-3:] if (follow or regen) else []
            question = "Can you say more about that?" if follow else ""
            payload = {"missionId": mid, "code": code, "question": question, "level": level, "kind": kind,
                       "error": problem_text(last_result, m["tests"]) if kind == "error" else "",
                       "history": history if follow else (thread[:-1][-3:] if regen else []),
                       "regenerate": regen, "assistant": "small_local", "source": source}
            s.log("hint_request", mid, kind=kind, level=level, assistant="small_local", question=question, code=code,
                  runsSoFar=s.runs, followUp=follow, regenerate=regen)
            t = time.monotonic()
            r = api.post("/api/hint", payload)
            dt = time.monotonic() - t
            if r.get("error"):
                s.log("hint_error", mid, kind=kind, level=level, message=r["error"])
                print(f"      ! coach error: {r['error']}")
                return
            hint = {"id": str(uuid.uuid4()), "kind": kind, "level": level, "assistant": "small_local", "question": question,
                    "followUp": follow, "regenerate": regen, "text": r.get("text", ""), "source": r.get("source"), "model": r.get("model"),
                    "leakGuard": r.get("leakGuard"), "tokens": {"prompt": r.get("promptTokens"), "output": r.get("outputTokens")},
                    "tokensEstimated": bool(r.get("tokensEstimated"))}
            s.log("hint_delivered", mid, hint=hint, promptTokens=r.get("promptTokens"), outputTokens=r.get("outputTokens"),
                  fallbackReason=r.get("fallbackReason"), resource=r.get("resource"))
            res = r.get("resource") or {}
            e = res.get("energyWh")
            label = "Regenerate" if regen else "Follow-up" if follow else KIND_LABEL.get((kind, level), kind)
            s.requests.append({"strategy": s.strategy, "participant": s.pid, "mission": mid, "kind": label,
                               "prompt_tokens": r.get("promptTokens"), "output_tokens": r.get("outputTokens"),
                               "tokens_estimated": int(bool(r.get("tokensEstimated"))),
                               "energy_wh_lo": e[0] if e else "", "energy_wh_hi": e[1] if e else "",
                               "energy_basis": res.get("energyBasis", "unknown"), "gross_energy_wh": res.get("grossEnergyWh", ""),
                               "mean_gpu_w": res.get("meanW", ""), "baseline_w": res.get("baselineW", ""),
                               "wall_seconds": round(dt, 3), "source": r.get("source"), "model": r.get("model") or "",
                               "leak_withheld": int(bool((r.get("leakGuard") or {}).get("withheld")))})
            if not (follow or regen):
                thread = []
            thread.append({"q": question or label, "a": r.get("text", "")})
            last_hint, last_text = hint, r.get("text", "")

        steps = plan if m.get("assistance") == "coach" else ["run", "fix_run", "solve"]
        for step in steps:
            if solved:
                break
            if step == "run":
                solved = passed(run(code))
            elif step == "fix_run":
                if not s.student_model:
                    continue   # scripted learner: the code only changes when the reference solution is applied
                if last_text or m.get("assistance") != "coach":
                    attempt = student_attempt(s.student_model, m["goal"], code, last_text or "Try again carefully.")
                    if attempt:
                        code = attempt
                        s.log("code_snapshot", mid, code=code, editsSinceLast=1)
                solved = passed(run(code))
                if solved:
                    s.solved_by_student += 1
            elif step in ("nudge", "point", "explain"):
                ask("hint", {"nudge": 1, "point": 2, "explain": 3}[step])
            elif step == "error":
                if not last_result:
                    run(code)
                ask("error", 2)
            elif step == "solution":
                ask("solution", 1)
            elif step == "followup":
                ask(last_hint["kind"] if last_hint else "hint", last_hint["level"] if last_hint else 1, follow=True)
            elif step == "regenerate":
                ask(last_hint["kind"] if last_hint else "hint", last_hint["level"] if last_hint else 1, regen=True)
            elif step == "solve":
                code = solutions[mid]
                s.reference_used += 1
                solved = passed(run(code))
        s.log("mission_complete", mid, code=code, answers={}, reflection="", runs=s.runs, hints=len(s.requests))
    s.log("session_complete", missions[-1]["id"])


# ---------------------------------------------------------------- reporting
def mid_wh(r: dict) -> float | None:
    return (r["energy_wh_lo"] + r["energy_wh_hi"]) / 2 if r["energy_wh_lo"] != "" else None


def stats(values: list[float]) -> tuple[float, float, int]:
    v = [x for x in values if x is not None and not (isinstance(x, float) and math.isnan(x))]
    if not v:
        return (float("nan"), float("nan"), 0)
    return (statistics.mean(v), statistics.stdev(v) if len(v) > 1 else 0.0, len(v))


def fmt(x: float, d: int = 1) -> str:
    return "–" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{x:,.{d}f}"


def write_reports(out: Path, sessions: list[Session], info: dict) -> None:
    reqs = [r for s in sessions for r in s.requests]
    srows = []
    for s in sessions:
        e = [mid_wh(r) for r in s.requests if mid_wh(r) is not None]
        srows.append({"participant": s.pid, "strategy": s.strategy, "student_model": s.student_model or "",
                      "coach_requests": len(s.requests), "runs": s.runs,
                      "prompt_tokens": sum(r["prompt_tokens"] or 0 for r in s.requests),
                      "output_tokens": sum(r["output_tokens"] or 0 for r in s.requests),
                      "coach_energy_wh_mid": round(sum(e), 6) if e else (0 if not s.requests else ""),
                      "energy_bases": ";".join(sorted({r["energy_basis"] for r in s.requests})),
                      "missions_solved_by_student": s.solved_by_student, "reference_solutions_used": s.reference_used,
                      "minutes": round(s.events[-1]["activeSeconds"] / 60, 2)})
    for name, rows in (("sessions.csv", srows), ("requests.csv", reqs)):
        if rows:
            with (out / name).open("w", newline="", encoding="utf-8") as f:
                w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
                w.writeheader(); w.writerows(rows)

    strategies = [k for k in STRATEGIES if any(s.strategy == k for s in sessions)]
    by_strategy = []
    for k in strategies:
        rows = [r for r in srows if r["strategy"] == k]
        def col(c):
            return [r[c] for r in rows if r[c] != ""]
        by_strategy.append({"strategy": STRATEGIES[k]["label"], "n": len(rows),
                            "requests": stats(col("coach_requests")), "prompt": stats(col("prompt_tokens")),
                            "output": stats(col("output_tokens")), "energy": stats(col("coach_energy_wh_mid")),
                            "runs": stats(col("runs")), "solved": stats(col("missions_solved_by_student"))})
    kinds = ["Nudge", "Point", "Explain", "Explain error", "Solution", "Follow-up", "Regenerate"]
    by_kind = []
    for k in kinds:
        rr = [r for r in reqs if r["kind"] == k]
        if rr:
            by_kind.append({"kind": k, "n": len(rr), "prompt": stats([r["prompt_tokens"] for r in rr]),
                            "output": stats([r["output_tokens"] for r in rr]), "energy": stats([mid_wh(r) for r in rr]),
                            "seconds": stats([r["wall_seconds"] for r in rr]),
                            "withheld": sum(r["leak_withheld"] for r in rr)})
    bases = sorted({r["energy_basis"] for r in reqs})
    nudge_e = next((b["energy"][0] for b in by_kind if b["kind"] == "Nudge"), float("nan"))

    # Markdown
    md = [f"# Scout simulated-learner results\n",
          f"Generated {info['finished']} · server {info['status'].get('version')} · coach model `{info['status'].get('config', {}).get('model')}`"
          f" · GPU metering {'on' if info['status'].get('gpu', {}).get('available') else 'off'}"
          f" (idle baseline {fmt(info['status'].get('gpu', {}).get('baselineW'), 0)} W) · student model `{info['student_model'] or 'none (scripted)'}`\n",
          f"Energy basis of coach requests: **{', '.join(bases) or 'none'}**." + (" Only *measured* values are hardware measurements." if bases != ["measured"] else "") + "\n",
          "**Simulated workloads, not student data.** These results describe the resource cost of help-seeking strategies; they say nothing about learning.\n",
          "## Per strategy (mean ± SD per session, all ten missions)\n",
          "| Strategy | n | Coach requests | Prompt tokens | Output tokens | Coach energy (Wh) | Code runs |" + (" Missions solved by student model |" if info["student_model"] else ""),
          "|---|---|---|---|---|---|---|" + ("---|" if info["student_model"] else "")]
    for b in by_strategy:
        md.append(f"| {b['strategy']} | {b['n']} | {fmt(b['requests'][0])} ± {fmt(b['requests'][1])} | {fmt(b['prompt'][0], 0)} ± {fmt(b['prompt'][1], 0)} | "
                  f"{fmt(b['output'][0], 0)} ± {fmt(b['output'][1], 0)} | {fmt(b['energy'][0], 3)} ± {fmt(b['energy'][1], 3)} | {fmt(b['runs'][0])} |"
                  + (f" {fmt(b['solved'][0])} / 10 |" if info["student_model"] else ""))
    md += ["", "## Per request type (mean ± SD)\n",
           "| Type | n | Prompt tokens | Output tokens | Energy (Wh) | × Nudge energy | Wall time (s) | Hints withheld by answer guard |",
           "|---|---|---|---|---|---|---|---|"]
    for b in by_kind:
        ratio = b["energy"][0] / nudge_e if nudge_e and not math.isnan(nudge_e) and not math.isnan(b["energy"][0]) else float("nan")
        md.append(f"| {b['kind']} | {b['n']} | {fmt(b['prompt'][0], 0)} ± {fmt(b['prompt'][1], 0)} | {fmt(b['output'][0], 0)} ± {fmt(b['output'][1], 0)} | "
                  f"{fmt(b['energy'][0], 4)} ± {fmt(b['energy'][1], 4)} | {fmt(ratio, 2)} | {fmt(b['seconds'][0], 2)} | {b['withheld']} |")
    (out / "summary.md").write_text("\n".join(md) + "\n", encoding="utf-8")

    # HTML (self-contained; opens from the file system)
    def bars(title: str, labels: list[str], values: list[float], errs: list[float], unit: str, d: int) -> str:
        vals = [v if not math.isnan(v) else 0 for v in values]
        top = max([v + (e if not math.isnan(e) else 0) for v, e in zip(vals, errs)] + [1e-12]) * 1.15
        W, H, L, B, T = 640, 230, 10, 40, 22
        bw = (W - 2 * L) / max(1, len(labels))
        out_svg = [f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="{html.escape(title)}">']
        out_svg.append(f'<line x1="{L}" x2="{W-L}" y1="{H-B}" y2="{H-B}" stroke="#c5d1dc"/>')
        for i, (lab, v, e) in enumerate(zip(labels, vals, errs)):
            x = L + i * bw + bw * 0.2
            w = bw * 0.6
            h = (H - B - T) * v / top
            y = H - B - h
            out_svg.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="4" fill="#257de0"><title>{html.escape(lab)}: {fmt(v, d)} {unit}</title></rect>')
            if not math.isnan(e) and e > 0:
                y1, y2 = H - B - (H - B - T) * (v + e) / top, H - B - (H - B - T) * max(0, v - e) / top
                cx = x + w / 2
                out_svg.append(f'<line x1="{cx:.1f}" x2="{cx:.1f}" y1="{y1:.1f}" y2="{y2:.1f}" stroke="#1d2a36" stroke-width="1.5"/>')
            out_svg.append(f'<text x="{x + w/2:.1f}" y="{y - 6:.1f}" text-anchor="middle" font-size="11" fill="#1d2a36">{fmt(v, d)}</text>')
            out_svg.append(f'<text x="{x + w/2:.1f}" y="{H - B + 16}" text-anchor="middle" font-size="11" fill="#556677">{html.escape(lab[:22])}</text>')
        out_svg.append("</svg>")
        return f'<figure><h3>{html.escape(title)}</h3>{"".join(out_svg)}<figcaption>Bars = mean; lines = ± 1 SD.</figcaption></figure>'

    def table(md_lines: list[str]) -> str:
        rows = [l for l in md_lines if l.startswith("|") and not l.startswith("|---")]
        cells = [[c.strip() for c in r.strip("|").split("|")] for r in rows]
        head = "".join(f"<th>{html.escape(c)}</th>" for c in cells[0])
        body = "".join("<tr>" + "".join(f"<td>{html.escape(c)}</td>" for c in r) + "</tr>" for r in cells[1:])
        return f"<table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>"

    i1 = md.index("## Per strategy (mean ± SD per session, all ten missions)\n")
    i2 = md.index("## Per request type (mean ± SD)\n")
    charts = [
        bars("Coach energy per session, by strategy (Wh)", [b["strategy"] for b in by_strategy], [b["energy"][0] for b in by_strategy], [b["energy"][1] for b in by_strategy], "Wh", 3),
        bars("Tokens per session, by strategy (prompt + output)", [b["strategy"] for b in by_strategy], [b["prompt"][0] + b["output"][0] for b in by_strategy], [float("nan")] * len(by_strategy), "tokens", 0),
        bars("Energy per request, by type (Wh)", [b["kind"] for b in by_kind], [b["energy"][0] for b in by_kind], [b["energy"][1] for b in by_kind], "Wh", 4),
        bars("Output tokens per request, by type", [b["kind"] for b in by_kind], [b["output"][0] for b in by_kind], [b["output"][1] for b in by_kind], "tokens", 0),
    ]
    page = f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Scout simulation results</title>
<style>body{{font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1d2a36;max-width:1080px;margin:24px auto;padding:0 20px;background:#f4f6f9}}
h1{{font-size:1.5rem}} .note{{border-left:4px solid #985a00;background:#fff;padding:8px 12px}} table{{border-collapse:collapse;width:100%;background:#fff;font-size:.9rem;margin:8px 0 20px}}
th,td{{border-bottom:1px solid #dbe3ea;padding:6px 8px;text-align:right}} th:first-child,td:first-child{{text-align:left}} th{{background:#eef2f6}}
.grid{{display:grid;grid-template-columns:1fr 1fr;gap:14px}} figure{{margin:0;background:#fff;border:1px solid #dbe3ea;border-radius:10px;padding:10px 12px}}
figure h3{{font-size:.95rem;margin:0 0 4px}} figcaption{{font-size:.75rem;color:#556677}} svg{{width:100%;height:auto}} code{{background:#eef2f6;padding:0 4px;border-radius:4px}}</style></head><body>
<h1>Scout simulated-learner results</h1><p>{html.escape(md[1].strip().replace('`', ''))}</p><p class="note">{html.escape(md[3].replace('**', '').strip())} {html.escape(md[2].replace('**', '').replace('*', '').strip())}</p>
<div class="grid">{''.join(charts)}</div>
<h2>Per strategy</h2>{table(md[i1:i2])}<h2>Per request type</h2>{table(md[i2:])}
<p>Raw data: <code>sessions.csv</code>, <code>requests.csv</code>, and <code>sessions/*.jsonl</code> (open in the research dashboard).</p></body></html>"""
    (out / "report.html").write_text(page, encoding="utf-8")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--url", default="http://127.0.0.1:8765", help="running Scout server")
    p.add_argument("--runs", type=int, default=3, help="sessions per strategy")
    p.add_argument("--strategies", default=",".join(STRATEGIES), help="comma-separated: " + ", ".join(STRATEGIES))
    p.add_argument("--student-model", default=None, help="optional Ollama model that plays the student and tries fixes")
    p.add_argument("--source", choices=["auto", "llm", "authored"], default="llm",
                   help="coach text source: llm (default; stop if the model is unavailable), auto, or authored (no model)")
    p.add_argument("--out", type=Path, default=None, help="output folder (default data/simulations/<timestamp>)")
    a = p.parse_args()

    api = Api(a.url)
    try:
        status = api.get("/api/status")
    except Exception as exc:  # noqa: BLE001
        sys.exit(f"Cannot reach the Scout server at {a.url} ({exc}). Start it first, e.g.  python3 server.py --model qwen2.5-coder:32b --single-model")
    model = status.get("config", {}).get("model")
    ollama_ok = status.get("ollama", {}).get("available")
    print(f"Scout {status.get('version')} · coach model {model} · Ollama {'ready' if ollama_ok else 'NOT reachable'} · "
          f"GPU metering {'on' if status.get('gpu', {}).get('available') else 'off'}")
    if a.source == "llm" and not ollama_ok:
        sys.exit("The coach model is not reachable, so results would not be real model calls. Start Ollama, or rerun with --source authored to test the pipeline only.")
    if not status.get("gpu", {}).get("available"):
        print("Note: GPU metering is off on this computer, so energy is estimated/authored, not measured. Run on the NVIDIA study computer for measured energy.")

    strategies = [x.strip() for x in a.strategies.split(",") if x.strip()]
    unknown = [x for x in strategies if x not in STRATEGIES]
    if unknown:
        sys.exit(f"Unknown strategy: {', '.join(unknown)}. Choose from {', '.join(STRATEGIES)}")
    missions = json.loads((ROOT / "content" / "missions.json").read_text(encoding="utf-8"))["missions"]
    solutions = json.loads((ROOT / "content" / "solutions.json").read_text(encoding="utf-8"))
    out = a.out or ROOT / "data" / "simulations" / datetime.now().strftime("%Y%m%d-%H%M%S")
    (out / "sessions").mkdir(parents=True, exist_ok=True)

    started = datetime.now(timezone.utc).isoformat()
    sessions: list[Session] = []
    total = len(strategies) * a.runs
    k = 0
    # Round-robin order (all strategies once, then repeat) so GPU warm-up and other drift
    # over a long run affect every strategy equally instead of favouring the first ones.
    for n in range(1, a.runs + 1):
        for strat in strategies:
            k += 1
            pid = f"SIM-{strat.upper().replace('_', '')}-{n:02d}"
            print(f"[{k}/{total}] {pid}: {STRATEGIES[strat]['label']}")
            s = Session(pid, strat, a.student_model)
            t = time.monotonic()
            play(api, s, missions, solutions, a.source)
            (out / "sessions" / f"{pid}__{s.id}.jsonl").write_text("\n".join(json.dumps(e) for e in s.events) + "\n", encoding="utf-8")
            sessions.append(s)
            e = sum(mid_wh(r) or 0 for r in s.requests)
            print(f"      {len(s.requests)} coach requests · {sum(r['prompt_tokens'] or 0 for r in s.requests) + sum(r['output_tokens'] or 0 for r in s.requests):,} tokens · "
                  f"{e:.4f} Wh · {time.monotonic() - t:.0f} s")
    info = {"started": started, "finished": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"), "status": status,
            "student_model": a.student_model, "runs": a.runs, "strategies": strategies, "source": a.source}
    (out / "run_info.json").write_text(json.dumps(info, indent=1, default=str), encoding="utf-8")
    write_reports(out, sessions, info)
    print(f"\nDone. Open {out / 'report.html'} in a browser. Tables: summary.md, sessions.csv, requests.csv")


if __name__ == "__main__":
    main()
