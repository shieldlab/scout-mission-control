"""Scout Mission Control local host (standard library only).

    python server/scout_server.py [--port 8765] [--collect data/sessions]

Serves the browser game from ./web, runs student Python in a resource-limited
child process, brokers hints from a local Ollama model (or labelled authored
hints), and optionally appends research events to JSONL files on this machine.

Security scope: loopback only, single machine. Student code runs with the
current user's permissions; the runner is NOT a sandbox. See docs/ARCHITECTURE.md.
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import signal
import subprocess
import sys
import tempfile
import threading
import urllib.error
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import hints  # noqa: E402
import measurement  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
CONTENT = ROOT / "content"
RUNNER = Path(__file__).with_name("runner.py")
VERSION = "5.4.0"

RUN_TIMEOUT_S = 6
MAX_CONCURRENT_RUNS = 4
MAX_BODY = 250_000
SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

MISSIONS = {m["id"]: m for m in json.loads((CONTENT / "missions.json").read_text(encoding="utf-8"))["missions"]}
SOLUTIONS = json.loads((CONTENT / "solutions.json").read_text(encoding="utf-8"))
COURSE = json.loads((CONTENT / "course.json").read_text(encoding="utf-8"))

STATE = {
    "calibration": measurement.Calibration(),
    "collect_dir": None,     # Path when --collect is given
    "port": 8765,
    "gpu": False,              # NVIDIA power metering available
    "single_model": False,     # study mode: one assistant, no model choice
    "measured_profile": measurement.load_measured_profile(CONTENT / "measured_profile.json"),
}
RUN_SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT_RUNS)
ACTIVE: dict[str, subprocess.Popen] = {}
ACTIVE_LOCK = threading.Lock()
LOG_LOCK = threading.Lock()


def _limit_child() -> None:  # pragma: no cover - runs in the child on POSIX
    """Resource limits for the student process (POSIX only)."""
    import resource
    for limit, value in ((resource.RLIMIT_CPU, (RUN_TIMEOUT_S, RUN_TIMEOUT_S + 1)),
                         (resource.RLIMIT_AS, (768 * 2**20,) * 2),
                         (resource.RLIMIT_FSIZE, (2**20,) * 2)):
        try:
            resource.setrlimit(limit, value)
        except (ValueError, OSError):
            pass


def _kill(proc: subprocess.Popen) -> None:
    """Terminate the runner and anything it spawned (process group on POSIX)."""
    try:
        if os.name == "posix":
            os.killpg(proc.pid, signal.SIGKILL)
        else:
            proc.kill()
    except (ProcessLookupError, PermissionError, OSError):
        pass


def assistant_profiles() -> dict:
    """Authored profiles, with the local one replaced by a server calibration when available."""
    profiles = {k: dict(v) for k, v in measurement.ASSISTANT_PROFILES.items()}
    mp = STATE["measured_profile"]
    if mp:
        profiles["small_local"].update(whPerOutputToken=mp["whPerOutputToken"], whPerPromptToken=mp["whPerPromptToken"],
                                       label=f"{mp.get('model', 'Local model')} on this server",
                                       calibrated=f"Measured on this server, {mp.get('date', '')}, n={mp.get('n')}")
    if STATE["single_model"]:
        profiles["small_local"]["label"] = f"{STATE['calibration'].model} on this computer"
    return profiles


def save_snapshot(payload: dict) -> dict:
    directory = STATE["collect_dir"]
    if directory is None:
        return {"stored": False, "reason": "Collection disabled"}
    session = payload.get("session")
    participant = str(payload.get("participant", ""))
    if not isinstance(session, dict) or not SAFE_ID.match(participant):
        raise ValueError("A session object and a participant ID are required")
    if participant == "anon":  # no ?pid= given: one file per session
        sid = str(session.get("id", ""))
        if not SAFE_ID.match(sid):
            raise ValueError("Invalid session id")
        participant = f"anon__{sid}"
    body = json.dumps(session, ensure_ascii=False)
    if len(body) > 5_000_000:
        raise ValueError("Session too large")
    target = directory / f"{participant}.session.json"
    tmp = target.with_suffix(".tmp")
    with LOG_LOCK:
        tmp.write_text(body, encoding="utf-8")
        tmp.replace(target)
    return {"stored": True, "file": str(target.relative_to(ROOT)) if ROOT in target.parents else str(target)}


def load_snapshot(participant: str) -> dict:
    directory = STATE["collect_dir"]
    if directory is None or not SAFE_ID.match(participant):
        return {"found": False}
    target = directory / f"{participant}.session.json"
    if not target.is_file():
        return {"found": False}
    return {"found": True, "session": json.loads(target.read_text(encoding="utf-8"))}


def execute(run_id: str, code: str, fn: str | None, tests: list) -> dict:
    meter = measurement.EventMeter("code_execution", STATE["calibration"])
    with tempfile.TemporaryDirectory(prefix="scout-") as tmp, meter:
        kwargs = {"start_new_session": True, "preexec_fn": _limit_child} if os.name == "posix" else {}
        proc = subprocess.Popen([sys.executable, "-I", str(RUNNER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, cwd=tmp, text=True, **kwargs)
        with ACTIVE_LOCK:
            ACTIVE[run_id] = proc
        try:
            out, err = proc.communicate(json.dumps({"code": code, "fn": fn, "tests": tests}), timeout=RUN_TIMEOUT_S)
            if proc.returncode == 0:
                result = json.loads(out)
            elif os.name == "posix" and proc.returncode == -signal.SIGKILL:
                result = {"results": [], "error": "Run stopped.", "stopped": True}
            else:
                result = {"results": [], "error": (err or "").strip()[-2000:] or "Python stopped unexpectedly (memory or CPU limit?)."}
        except subprocess.TimeoutExpired:
            _kill(proc)
            proc.communicate()
            result = {"results": [], "error": f"Stopped after {RUN_TIMEOUT_S} seconds. Check for a loop that never ends.", "timeout": True}
        finally:
            with ACTIVE_LOCK:
                ACTIVE.pop(run_id, None)
    result["resource"] = meter.record()
    return result


KINDS = {"hint", "error", "solution"}


def hint(payload: dict) -> tuple[dict, int]:
    """One coach request. kind: hint (levels 1-3) | error | solution; assistant: small_local | large_cloud.

    Text comes from a local model when one is reachable, otherwise from authored content (always labelled).
    Resources: a real local call is metered; every other case gets an authored scenario record, so the
    student always sees what such a request would cost under declared assumptions.
    """
    mission = MISSIONS.get(str(payload.get("missionId")))
    if mission is None:
        raise ValueError("Unknown mission")
    if mission.get("assistance") != "coach":
        return {"error": "The coach is not available on this mission."}, 403
    kind = str(payload.get("kind", "hint"))
    if kind not in KINDS:
        raise ValueError("kind must be hint, error or solution")
    level = int(payload.get("level", 1))
    if level not in (1, 2, 3):
        raise ValueError("Hint level must be 1, 2 or 3")
    assistant = str(payload.get("assistant", "small_local"))
    if assistant not in measurement.ASSISTANT_PROFILES:
        raise ValueError("assistant must be small_local or large_cloud")
    history = payload.get("history") or []
    if not isinstance(history, list):
        raise ValueError("history must be a list")
    code, question = str(payload.get("code", ""))[:12000], str(payload.get("question", ""))[:2000]
    error = str(payload.get("error", ""))[:3000]
    requested = payload.get("source", "auto")
    cal = STATE["calibration"]
    solution = SOLUTIONS.get(mission["id"])
    messages = hints.build_messages(mission["goal"], code, question, level, kind, history, error)
    prompt_estimate = measurement.estimate_tokens("".join(m["content"] for m in messages))
    model = cal.largeModel if assistant == "large_cloud" and cal.largeModel else cal.model
    base = {"kind": kind, "level": level, "assistant": assistant, "followUp": bool(history),
            "regenerate": bool(payload.get("regenerate"))}

    if requested in ("auto", "llm"):
        meter = measurement.EventMeter("local_llm", cal)
        sampler = measurement.GpuSampler().start() if STATE["gpu"] else None
        try:
            try:
                with meter:
                    reply = hints.ollama_chat(model, messages, max_tokens=400 if kind == "solution" else 160)
            finally:
                gpu_result = sampler.stop() if sampler else None
            if kind == "solution":
                text, guard = reply["text"], None
            else:
                text, guard = hints.leak_check(reply["text"], solution, mission.get("starter"))
            tokens_in = reply.get("promptTokens") or prompt_estimate
            tokens_out = reply.get("outputTokens") or measurement.estimate_tokens(reply["text"])
            tokens = {"prompt": tokens_in, "output": tokens_out}
            if assistant == "large_cloud":
                resource = measurement.scenario_record("large_cloud", tokens_in, tokens_out,
                                                       f"Text generated locally by {model}; resource figures simulate a large data-center model.")
            elif gpu_result and gpu_result.get("energyWh") is not None:
                resource = measurement.gpu_record(gpu_result, cal, tokens)
            else:
                resource = {**meter.record(), "tokens": tokens}
            resource["timings"] = reply.get("timings")
            resource["model"] = model
            resource["modelDigest"] = (STATE.get("model_info") or {}).get(model, {}).get("digest")
            return {**reply, **base, "text": text, "leakGuard": guard, "source": "local_llm",
                    "promptTokens": tokens_in, "outputTokens": tokens_out, "resource": resource}, 200
        except (urllib.error.URLError, OSError, KeyError, ValueError) as exc:
            if requested == "llm":
                return {"error": f"Local model unavailable ({exc}). Start Ollama and pull '{model}'.", "resource": meter.record()}, 503
            fallback_reason = f"Local model unavailable: {exc}"
    else:
        fallback_reason = "Authored content selected"

    if kind == "solution":
        text = "Authored worked solution:\n```python\n" + (solution or "").rstrip() + "\n```"
    elif kind == "error":
        text = hints.authored_error_explanation(error)
    else:
        effective = min(3, level + len(history)) if history else level
        text = hints.authored_hint(mission.get("hintLadder", []), effective)["text"]
    tokens_out = measurement.estimate_tokens(text)
    resource = measurement.scenario_record(assistant, prompt_estimate, tokens_out,
                                           "Teaching scenario: no model ran; figures show what such a request would use.")
    return {**base, "text": text, "model": None, "source": "authored_hint", "fallbackReason": fallback_reason,
            "leakGuard": None, "promptTokens": prompt_estimate, "outputTokens": tokens_out,
            "tokensEstimated": True, "resource": resource}, 200


def collect(payload: dict) -> dict:
    directory = STATE["collect_dir"]
    if directory is None:
        return {"stored": False, "reason": "Collection disabled. Start the server with --collect to enable."}
    session, participant = str(payload.get("sessionId", "")), str(payload.get("participant", "anon"))
    if not SAFE_ID.match(session) or not SAFE_ID.match(participant):
        raise ValueError("Invalid session or participant identifier")
    events = payload.get("events", [])
    if not isinstance(events, list) or len(events) > 500:
        raise ValueError("events must be a list of at most 500 items")
    path = directory / f"{participant}__{session}.jsonl"
    with LOG_LOCK, path.open("a", encoding="utf-8") as handle:
        for event in events:
            handle.write(json.dumps(event, ensure_ascii=False) + "\n")
    return {"stored": True, "count": len(events)}


class Handler(SimpleHTTPRequestHandler):
    server_version = "ScoutHost/" + VERSION

    def log_message(self, *_args) -> None:
        pass

    def end_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        super().end_headers()

    def respond(self, data: dict, status: int = 200) -> None:
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def serve_file(self, path: Path) -> None:
        data = path.read_bytes()
        self.send_response(200)
        ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        if path.suffix in (".js", ".mjs"):
            ctype = "text/javascript"
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if ctype.startswith("text/") or ctype.endswith("json") else ""))
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802
        route = self.path.split("?")[0]
        if route == "/api/status":
            available, models = hints.ollama_available()
            return self.respond({"version": VERSION, "python": sys.version.split()[0],
                                 "config": STATE["calibration"].public(), "rapl": measurement.rapl_status(),
                                 "ollama": {"available": available, "models": models},
                                 "teachingProfile": measurement.TEACHING_PROFILE,
                                 "assistantProfiles": assistant_profiles(),
                                 "singleModel": STATE["single_model"],
                                 "gpu": {"available": STATE["gpu"], "baselineW": measurement.GpuSampler.baseline_w,
                                         "baselineAt": measurement.GpuSampler.baseline_at},
                                 "collection": STATE["collect_dir"] is not None,
                                 "course": COURSE})
        if route == "/api/resume":
            from urllib.parse import parse_qs, urlparse
            pid = (parse_qs(urlparse(self.path).query).get("pid") or [""])[0]
            return self.respond(load_snapshot(pid))
        if route == "/content/missions.json":
            return self.serve_file(CONTENT / "missions.json")
        target = (WEB / ("index.html" if route == "/" else route.lstrip("/"))).resolve()
        if WEB not in target.parents or not target.is_file() or target.name.startswith("."):
            return self.send_error(404)
        return self.serve_file(target)

    def do_POST(self) -> None:  # noqa: N802
        port = STATE["port"]
        allowed = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if self.headers.get("Host") not in allowed:
            return self.respond({"error": "Invalid host"}, 403)
        if self.headers.get("Origin") not in {None, *(f"http://{h}" for h in allowed)}:
            return self.respond({"error": "Invalid origin"}, 403)
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_BODY:
                raise ValueError("Request body is empty or too large")
            payload = json.loads(self.rfile.read(size))
            if not isinstance(payload, dict):
                raise ValueError("JSON object expected")
            route = self.path.split("?")[0]
            if route == "/api/run":
                mission = MISSIONS.get(str(payload.get("missionId")))
                if mission is None:
                    raise ValueError("Unknown mission")
                run_id = str(payload.get("runId") or uuid.uuid4())
                if not SAFE_ID.match(run_id):
                    raise ValueError("Invalid run id")
                if not RUN_SLOTS.acquire(blocking=False):
                    return self.respond({"error": "The computer is busy with other runs. Try again in a moment."}, 429)
                try:
                    # Checks come from server-side content, not from the browser.
                    return self.respond(execute(run_id, str(payload.get("code", ""))[:20000], mission.get("fn"), mission["tests"]))
                finally:
                    RUN_SLOTS.release()
            if route == "/api/stop":
                with ACTIVE_LOCK:
                    proc = ACTIVE.get(str(payload.get("runId")))
                if proc:
                    _kill(proc)
                return self.respond({"stopped": bool(proc)})
            if route == "/api/hint":
                data, status = hint(payload)
                return self.respond(data, status)
            if route == "/api/config":
                cal = STATE["calibration"]
                updated = {}
                for key in ("powerW", "gridWaterLPerKwh"):
                    value = payload.get(key, getattr(cal, key))
                    value = None if value in (None, "") else float(value)
                    if value is not None and not 0 <= value <= 10_000:
                        raise ValueError(f"{key} must be between 0 and 10000")
                    updated[key] = value
                for key in ("model", "largeModel", "source", "waterSource"):
                    updated[key] = str(payload.get(key, getattr(cal, key)))[:500]
                updated["useTeachingProfile"] = bool(payload.get("useTeachingProfile", cal.useTeachingProfile))
                for key, value in updated.items():  # validated first, then applied atomically
                    setattr(cal, key, value)
                return self.respond(cal.public())
            if route == "/api/log":
                return self.respond(collect(payload))
            if route == "/api/snapshot":
                return self.respond(save_snapshot(payload))
            if route == "/api/baseline":
                if not STATE["gpu"]:
                    return self.respond({"error": "No NVIDIA GPU power readings on this computer."}, 400)
                watts = measurement.GpuSampler.measure_baseline(float(payload.get("seconds", 10)))
                return self.respond({"baselineW": watts, "baselineAt": measurement.GpuSampler.baseline_at})
            return self.respond({"error": "Not found"}, 404)
        except (ValueError, TypeError, KeyError, json.JSONDecodeError) as exc:
            return self.respond({"error": str(exc)}, 400)


def make_server(port: int = 8765, collect_dir: str | None = None) -> ThreadingHTTPServer:
    STATE["port"] = port
    if collect_dir:
        STATE["collect_dir"] = Path(collect_dir).resolve()
        STATE["collect_dir"].mkdir(parents=True, exist_ok=True)
    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def main() -> None:
    parser = argparse.ArgumentParser(description="Scout Mission Control local host")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--collect", metavar="DIR", default=str(ROOT / "data" / "sessions"),
                        help="folder where every session is saved as a file (default: data/sessions)")
    parser.add_argument("--no-save", action="store_true", help="do not save sessions to files")
    parser.add_argument("--model", help="Ollama model for the coach, e.g. qwen2.5-coder:32b")
    parser.add_argument("--large-model", help="optional second, larger model offered as the 'large' assistant")
    parser.add_argument("--single-model", action="store_true", help="study mode: one assistant, no model choice shown")
    parser.add_argument("--no-gpu", action="store_true", help="do not read NVIDIA GPU power")
    parser.add_argument("--baseline-seconds", type=float, default=10, help="idle GPU baseline measured at start (0 = skip)")
    args = parser.parse_args()
    server = make_server(args.port, None if args.no_save else args.collect)
    cal = STATE["calibration"]
    if args.model:
        cal.model = args.model
    if args.large_model:
        cal.largeModel = args.large_model
    STATE["single_model"] = args.single_model
    STATE["gpu"] = not args.no_gpu and measurement.GpuSampler.available()
    print("GPU power metering: " + ("on (nvidia-smi)" if STATE["gpu"] else "off"))
    if STATE["gpu"] and args.baseline_seconds > 0:
        print(f"Measuring idle GPU power for {args.baseline_seconds:g} s (keep the computer idle)...", flush=True)
        watts = measurement.GpuSampler.measure_baseline(args.baseline_seconds)
        print(f"Idle GPU baseline: {watts:.1f} W" if watts is not None else "Idle baseline unavailable")
    STATE["model_info"] = hints.ollama_models()
    if STATE["model_info"] is None:
        print("Ollama: not reachable (the coach will use authored hints)")
    elif cal.model not in STATE["model_info"]:
        print(f"Ollama: model '{cal.model}' is not installed. Run: ollama pull {cal.model}")
    else:
        print(f"Ollama: warming up {cal.model} ...", flush=True)
        try:
            warm = hints.ollama_chat(cal.model, [{"role": "user", "content": "Reply with OK."}], max_tokens=4)
            load_s = (warm.get("timings", {}).get("load_duration") or 0) / 1e9
            print(f"Model ready (load {load_s:.1f} s, digest {STATE['model_info'][cal.model].get('digest', '')[:12]})")
        except Exception as exc:  # noqa: BLE001 - report and continue
            print(f"Warm-up failed: {exc}")
    if STATE["measured_profile"]:
        print(f"Estimates use calibration: {STATE['measured_profile'].get('model')} ({STATE['measured_profile'].get('date')})")
    print(f"Scout Mission Control {VERSION} -> http://127.0.0.1:{args.port}")
    print("Sessions saved to: " + (str(STATE["collect_dir"]) if STATE["collect_dir"] else "nowhere (--no-save)"))
    print("Ctrl+C stops the service.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
