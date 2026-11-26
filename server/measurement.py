"""Energy and water records for one computational event.

Every record carries an *evidence basis* so that the interface never shows a
number without saying where it came from:

  measured  - Linux RAPL CPU-package counter delta over the event interval
  estimated - user-calibrated average power (single value) x wall time
  authored  - declared teaching-assumption power *interval* x wall time
  unknown   - no telemetry and no declared assumption; value is None, never 0

Energy is reported as an interval [lo, hi] in Wh (lo == hi for measured and
single-value estimates). Water is electricity-related only:

    W_mL = E_Wh x I_grid (L/kWh)      (Wh/1000 * L/kWh * 1000 mL/L = mL)

Direct data-center cooling water is *outside* this local boundary and is
reported as None with an explanation, not as zero. See docs/MEASUREMENT.md.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

RAPL_ROOT = Path("/sys/class/powercap")

# Authored teaching assumptions. They are deliberately wide intervals and are
# labelled "authored" everywhere they appear. Replace them with measured or
# sourced values for any claim about real devices.
TEACHING_PROFILE = {
    "label": "Authored teaching profile v1 (not a measurement)",
    # Authored hints are not metered here; coach requests use ASSISTANT_PROFILES scenario records.
    "powerW": {"code_execution": [10.0, 35.0], "local_llm": [20.0, 90.0]},
    "gridWaterLPerKwh": [1.0, 3.0],
    "note": "Wide declared ranges for classroom discussion. Device power and grid water intensity vary by hardware, region and year.",
}


# Authored per-request profiles for the two assistant options students can choose.
# Energy scales with tokens; ranges are declared teaching assumptions. The cloud
# range brackets published per-prompt estimates for large models (Google, Aug 2025:
# median Gemini text prompt 0.24 Wh / 0.26 mL; Epoch AI, Feb 2025: ~0.3 Wh per
# typical ChatGPT query), widened for uncertainty. See docs/MEASUREMENT.md.
ASSISTANT_PROFILES = {
    "small_local": {
        "label": "Small model on this computer",
        "boundary": "device",
        "whPerOutputToken": [0.00014, 0.0025],   # 20-90 W at 10-40 tokens/s
        "whPerPromptToken": [0.00001, 0.0002],
        "gridLPerKwh": [1.0, 3.0],
    },
    "large_cloud": {
        "label": "Large cloud model (simulated)",
        "boundary": "it",
        "whPerOutputToken": [0.0003, 0.005],
        "whPerPromptToken": [0.00003, 0.0005],
        "pue": [1.1, 1.4],
        "wueSite": [0.2, 1.8],
        "gridLPerKwh": [1.0, 3.0],
    },
}


def estimate_tokens(text: str) -> int:
    """Rough token count (about 4 characters per token for English and code)."""
    return max(1, round(len(text) / 4))


def scenario_record(profile_key: str, prompt_tokens: int, output_tokens: int, note: str) -> dict:
    """Authored teaching scenario for one assistant request, as an interval record."""
    prof = ASSISTANT_PROFILES[profile_key]
    lo = prompt_tokens * prof["whPerPromptToken"][0] + output_tokens * prof["whPerOutputToken"][0]
    hi = prompt_tokens * prof["whPerPromptToken"][1] + output_tokens * prof["whPerOutputToken"][1]
    grid = prof["gridLPerKwh"]
    if prof["boundary"] == "it":
        site = [lo * prof["wueSite"][0], hi * prof["wueSite"][1]]
        elec = [lo * prof["pue"][0] * grid[0], hi * prof["pue"][1] * grid[1]]
        water = [site[0] + elec[0], site[1] + elec[1]]
        water_scope = "Site cooling (WUE x IT energy) + electricity-related (grid x PUE x IT energy). Authored ranges."
    else:
        water = [lo * grid[0], hi * grid[1]]
        water_scope = "Electricity-related only (grid x energy). Authored ranges."
    return {
        "kind": profile_key, "durationMs": None, "energyWh": [lo, hi], "energyBasis": "authored",
        "energyScope": f"{prof['label']}: {prompt_tokens} prompt + {output_tokens} output tokens x declared Wh/token ranges. {note}",
        "waterMl": water, "waterBasis": "authored", "waterScope": water_scope,
        "directCoolingWaterMl": None if prof["boundary"] == "device" else water[0],
        "boundary": prof["boundary"], "scenario": True,
        "tokens": {"prompt": prompt_tokens, "output": output_tokens},
        "inputs": {"profile": profile_key},
    }


@dataclass
class Calibration:
    """Run-time settings. Changes apply to future events only."""

    model: str = "qwen2.5-coder:3b"
    largeModel: str = ""   # optional larger local model used to generate "large" responses
    powerW: float | None = None
    source: str = ""
    gridWaterLPerKwh: float | None = None
    waterSource: str = ""
    useTeachingProfile: bool = True
    extra: dict = field(default_factory=dict)

    def public(self) -> dict:
        return {k: getattr(self, k) for k in ("model", "largeModel", "powerW", "source", "gridWaterLPerKwh", "waterSource", "useTeachingProfile")}


def read_rapl() -> dict[str, tuple[int, int]]:
    """Top-level CPU-package counters only (``intel-rapl:N``), to avoid double counting subdomains."""
    counters: dict[str, tuple[int, int]] = {}
    for path in RAPL_ROOT.glob("intel-rapl:*/energy_uj"):
        if path.parent.name.count(":") != 1:
            continue
        try:
            counters[str(path)] = (int(path.read_text()), int((path.parent / "max_energy_range_uj").read_text()))
        except (OSError, ValueError):
            pass  # commonly root-only since CVE-2020-8694 mitigations
    return counters


def rapl_status() -> dict:
    present = any(RAPL_ROOT.glob("intel-rapl:*/energy_uj"))
    readable = bool(read_rapl())
    reason = ("readable" if readable else
              "present but not readable by this user (typical on modern Linux)" if present else
              "not available on this platform")
    return {"present": present, "readable": readable, "reason": reason}


class GpuSampler:
    """Integrates NVIDIA board power (all GPUs) over an interval using `nvidia-smi -lms`.

    Energy = sum(P_total x dt) over ~100 ms samples. An idle baseline (watts) can be
    subtracted so a request is charged only for the power it added. Boundary: GPU
    boards only; CPU, memory, fans and power-supply losses are excluded.
    """

    COMMAND = ["nvidia-smi", "--query-gpu=index,power.draw", "--format=csv,noheader,nounits", "-lms", "100"]
    baseline_w: float | None = None
    baseline_at: str | None = None

    @staticmethod
    def available() -> bool:
        if shutil.which("nvidia-smi") is None:
            return False
        try:
            out = subprocess.run(GpuSampler.COMMAND[:3], capture_output=True, text=True, timeout=5).stdout
            return any(_parse_power(line) is not None for line in out.splitlines())
        except (OSError, subprocess.SubprocessError):
            return False

    def __init__(self) -> None:
        self.samples: list[tuple[float, float]] = []   # (time, total watts)
        self._proc = None
        self._thread = None

    def start(self) -> "GpuSampler":
        self._proc = subprocess.Popen(self.COMMAND, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1)
        self.t0 = time.perf_counter()
        self._thread = threading.Thread(target=self._read, daemon=True)
        self._thread.start()
        return self

    def _read(self) -> None:
        current, last_index = 0.0, None
        for line in self._proc.stdout:
            parsed = _parse_power(line)
            if parsed is None:
                continue
            index, watts = parsed
            if last_index is not None and index <= last_index:      # a new sample block begins
                self.samples.append((time.perf_counter(), current))
                current = 0.0
            current += watts
            last_index = index
        if last_index is not None:
            self.samples.append((time.perf_counter(), current))

    def stop(self) -> dict:
        self.t1 = time.perf_counter()
        deadline = self.t1 + 1.5
        while not self.samples and time.perf_counter() < deadline:   # very short request: wait for one reading
            time.sleep(0.02)
        if self._proc:
            self._proc.terminate()
            try:
                self._proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self._proc.kill()
        if self._thread:
            self._thread.join(timeout=2)
        seconds = self.t1 - self.t0
        pts = [(t, w) for t, w in self.samples if self.t0 <= t <= self.t1 + 0.2]
        if not pts and self.samples:          # no reading inside the interval: use the first one as constant power
            pts = [(self.t1, self.samples[0][1])]
        if not pts:
            return {"energyWh": None, "seconds": seconds, "samples": 0}
        joules, prev_t = 0.0, self.t0
        for t, w in pts:
            joules += w * max(0.0, min(t, self.t1) - prev_t)
            prev_t = min(t, self.t1)
        joules += pts[-1][1] * max(0.0, self.t1 - prev_t)
        gross = joules / 3600
        mean_w = joules / seconds if seconds else 0.0
        base = GpuSampler.baseline_w
        net = None if base is None else max(0.0, gross - base * seconds / 3600)
        return {"energyWh": gross, "netEnergyWh": net, "meanW": mean_w, "baselineW": base,
                "seconds": seconds, "samples": len(pts)}

    @classmethod
    def measure_baseline(cls, seconds: float = 10.0) -> float | None:
        sampler = cls().start()
        time.sleep(seconds)
        result = sampler.stop()
        if result["energyWh"] is None:
            return None
        cls.baseline_w = result["meanW"]
        cls.baseline_at = time.strftime("%Y-%m-%dT%H:%M:%S")
        return cls.baseline_w


def _parse_power(line: str):
    parts = [p.strip() for p in line.split(",")]
    if len(parts) != 2:
        return None
    try:
        return int(parts[0]), float(parts[1])
    except ValueError:
        return None


def gpu_record(result: dict, cal: "Calibration", tokens: dict | None = None) -> dict:
    """Resource record for a model request metered on the GPU."""
    use_net = result.get("netEnergyWh") is not None
    wh = result["netEnergyWh"] if use_net else result["energyWh"]
    energy = None if wh is None else [wh, wh]
    if cal.gridWaterLPerKwh is not None:
        intensity, wbasis, wsource = [cal.gridWaterLPerKwh] * 2, "estimated", cal.waterSource or "not stated"
    elif cal.useTeachingProfile:
        intensity, wbasis, wsource = TEACHING_PROFILE["gridWaterLPerKwh"], "authored", TEACHING_PROFILE["label"]
    else:
        intensity, wbasis, wsource = None, "unknown", ""
    water = None if energy is None or intensity is None else [energy[0] * intensity[0], energy[1] * intensity[1]]
    scope = (f"GPU board power via nvidia-smi ({result.get('samples')} samples, mean {result.get('meanW', 0):.0f} W)"
             + (f", idle baseline {result['baselineW']:.0f} W subtracted" if use_net else ", idle not subtracted")
             + ". Excludes CPU, memory, fans and power-supply losses.")
    return {
        "kind": "local_llm", "durationMs": result["seconds"] * 1000,
        "energyWh": energy, "energyBasis": "measured" if energy else "unknown", "energyScope": scope,
        "grossEnergyWh": result.get("energyWh"), "baselineW": result.get("baselineW"), "meanW": result.get("meanW"),
        "waterMl": water, "waterBasis": wbasis if water else "unknown",
        "waterScope": "Electricity-related only: measured E x grid water intensity. Source: " + wsource if water else "Requires energy and a grid water intensity.",
        "directCoolingWaterMl": None, "boundary": "gpu", "tokens": tokens,
        "inputs": {"gridWaterLPerKwh": cal.gridWaterLPerKwh, "waterSource": cal.waterSource},
    }


def load_measured_profile(path: Path) -> dict | None:
    """A calibration file written by tools/calibrate.py replaces the authored local profile for estimates."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if {"whPerOutputToken", "whPerPromptToken"} <= set(data) else None
    except (OSError, ValueError):
        return None


class EventMeter:
    """Context manager that brackets one event and produces its resource record."""

    def __init__(self, kind: str, calibration: Calibration):
        self.kind, self.cal = kind, calibration

    def __enter__(self) -> "EventMeter":
        self.before = read_rapl()
        self.start = time.perf_counter()
        return self

    def __exit__(self, *_exc) -> None:
        self.seconds = time.perf_counter() - self.start
        self.after = read_rapl()

    def record(self) -> dict:
        return build_record(self.kind, self.seconds, self.before, self.after, self.cal)


def _energy(kind: str, seconds: float, before: dict, after: dict, cal: Calibration) -> tuple[list[float] | None, str, str]:
    common = set(before) & set(after)
    if common:
        uj = sum((after[k][0] - before[k][0]) % before[k][1] for k in common)
        wh = uj / 3.6e9
        return [wh, wh], "measured", "Host CPU-package counter delta during the event. Includes concurrent workloads; excludes GPU, display, memory outside the package and other components."
    if cal.powerW is not None:
        wh = cal.powerW * seconds / 3600
        return [wh, wh], "estimated", f"Calibrated average power {cal.powerW:g} W x wall time. Not process-isolated. Source: {cal.source or 'not stated'}."
    if cal.useTeachingProfile and kind in TEACHING_PROFILE["powerW"]:
        lo, hi = TEACHING_PROFILE["powerW"][kind]
        return [lo * seconds / 3600, hi * seconds / 3600], "authored", f"{TEACHING_PROFILE['label']}: declared {lo:g}-{hi:g} W x measured wall time."
    return None, "unknown", "No readable telemetry, calibration, or declared assumption. Unknown is not zero."


def build_record(kind: str, seconds: float, before: dict, after: dict, cal: Calibration) -> dict:
    energy, basis, scope = _energy(kind, seconds, before, after, cal)
    if cal.gridWaterLPerKwh is not None:
        intensity, water_basis, water_source = [cal.gridWaterLPerKwh] * 2, "estimated", cal.waterSource or "not stated"
    elif cal.useTeachingProfile:
        intensity, water_basis, water_source = TEACHING_PROFILE["gridWaterLPerKwh"], "authored", TEACHING_PROFILE["label"]
    else:
        intensity, water_basis, water_source = None, "unknown", ""
    water = None if energy is None or intensity is None else [energy[0] * intensity[0], energy[1] * intensity[1]]
    if water is None:
        water_basis = "unknown"
    return {
        "kind": kind,
        "durationMs": seconds * 1000,
        "energyWh": energy,
        "energyBasis": basis,
        "energyScope": scope,
        "waterMl": water,
        "waterBasis": water_basis if water is not None else "unknown",
        "waterScope": "Electricity-related water only: E x grid water intensity (consumption basis). Source: " + water_source if water is not None else "Requires energy and a grid water intensity.",
        "directCoolingWaterMl": None,
        "directCoolingNote": "Outside this local boundary (no data-center cooling). Not zero; not attributed.",
        "inputs": {"powerW": cal.powerW, "powerSource": cal.source, "gridWaterLPerKwh": cal.gridWaterLPerKwh,
                   "waterSource": cal.waterSource, "teachingProfile": cal.useTeachingProfile},
        "equations": {"energy": "E_Wh = sum(delta uJ)/3.6e9  |  P_W x t_s / 3600",
                      "water": "W_mL = E_Wh x I_grid_L_per_kWh"},
    }
