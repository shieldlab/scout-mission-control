"""Calibrate pre-request energy estimates on the study server.

Run with the server already started on the study machine (GPU metering on, model loaded):

    python server.py --model qwen2.5-coder:32b --single-model
    python tools/calibrate.py --rounds 3

It sends a fixed set of coach requests (every coach mission x hint levels, error
explanations and solutions) through the normal API, reads the *measured* GPU
energy of each, and fits   E (Wh) = a x prompt_tokens + b x output_tokens.
The spread of the measurements around that fit becomes the [low, high] range
shown to students before they ask. Results go to content/measured_profile.json
(restart the server to use them) and a CSV of every request for the paper.
"""
from __future__ import annotations

import argparse
import csv
import json
import statistics
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def post(base: str, path: str, body: dict) -> dict:
    req = urllib.request.Request(base + path, json.dumps(body).encode(), {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=300) as r:
        return json.load(r)


def fit(rows: list[dict]) -> tuple[float, float]:
    """Least squares without intercept for E = a*p + b*o (2x2 normal equations)."""
    spp = sum(r["p"] ** 2 for r in rows)
    soo = sum(r["o"] ** 2 for r in rows)
    spo = sum(r["p"] * r["o"] for r in rows)
    spe = sum(r["p"] * r["e"] for r in rows)
    soe = sum(r["o"] * r["e"] for r in rows)
    det = spp * soo - spo ** 2
    if det == 0:
        raise ValueError("Not enough variation in token counts to fit")
    a = (spe * soo - soe * spo) / det
    b = (soe * spp - spe * spo) / det
    return max(a, 0.0), max(b, 1e-9)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default="http://127.0.0.1:8765")
    parser.add_argument("--rounds", type=int, default=3, help="repetitions of the request set")
    parser.add_argument("--out", type=Path, default=ROOT / "content" / "measured_profile.json")
    args = parser.parse_args()

    status = json.load(urllib.request.urlopen(args.url + "/api/status", timeout=10))
    if not status.get("gpu", {}).get("available"):
        raise SystemExit("GPU power metering is off on the server; calibration needs measured energy.")
    missions = json.loads((ROOT / "content/missions.json").read_text(encoding="utf-8"))["missions"]
    coach = [m for m in missions if m.get("assistance") == "coach"]
    plan = [(m, {"kind": "hint", "level": lv}) for m in coach for lv in (1, 2, 3)]
    plan += [(m, {"kind": "error", "level": 2, "error": "Line 3: NameError: name 'x' is not defined"}) for m in coach]
    plan += [(m, {"kind": "solution", "level": 3}) for m in coach[:3]]

    rows = []
    for rnd in range(args.rounds):
        for mission, extra in plan:
            r = post(args.url, "/api/hint", {"missionId": mission["id"], "code": mission["starter"],
                                              "question": "I am stuck.", "source": "llm", **extra})
            res = r.get("resource") or {}
            if res.get("energyBasis") != "measured":
                raise SystemExit(f"Request was not measured ({res.get('energyBasis')}); check the server.")
            rows.append({"round": rnd + 1, "mission": mission["id"], "kind": extra["kind"], "level": extra["level"],
                         "p": r["promptTokens"], "o": r["outputTokens"], "e": res["energyWh"][0],
                         "gross": res.get("grossEnergyWh"), "meanW": res.get("meanW"), "seconds": res["durationMs"] / 1000})
            print(f"{len(rows):3d} {mission['id']:<12} {extra['kind']:<8} p={r['promptTokens']:<5} o={r['outputTokens']:<4} E={res['energyWh'][0]:.4f} Wh")

    if statistics.median(r["e"] for r in rows) <= 0:
        raise SystemExit("Measured net energy is ~0. Re-measure the idle baseline while the computer is idle, then run again.")
    a, b = fit(rows)
    ratios = sorted(r["e"] / (a * r["p"] + b * r["o"]) for r in rows if a * r["p"] + b * r["o"] > 0)
    q = lambda f: ratios[min(len(ratios) - 1, max(0, round(f * (len(ratios) - 1))))]
    lo, hi = q(0.10), q(0.90)
    profile = {
        "model": status["config"]["model"], "date": time.strftime("%Y-%m-%d"), "n": len(rows),
        "baselineW": status["gpu"].get("baselineW"),
        "whPerPromptToken": [a * lo, a * hi], "whPerOutputToken": [b * lo, b * hi],
        "fit": {"a_WhPerPromptToken": a, "b_WhPerOutputToken": b, "ratioP10": lo, "ratioP90": hi,
                "medianWhPerRequest": statistics.median(r["e"] for r in rows)},
        "note": "Range = least-squares per-token coefficients x 10th-90th percentile of measured/fitted ratios.",
    }
    args.out.write_text(json.dumps(profile, indent=1), encoding="utf-8")
    with (args.out.with_suffix(".csv")).open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0]))
        w.writeheader(); w.writerows(rows)
    print(f"\nFit: {a:.2e} Wh/prompt token, {b:.2e} Wh/output token; range x[{lo:.2f}, {hi:.2f}]")
    print(f"Median request: {profile['fit']['medianWhPerRequest']:.4f} Wh. Wrote {args.out} (restart the server to use it).")


if __name__ == "__main__":
    main()
