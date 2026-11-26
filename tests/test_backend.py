"""Backend tests (standard library only):  python -m unittest discover -s tests -v"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import hints  # noqa: E402
import measurement  # noqa: E402
import scout_server as host  # noqa: E402

RUNNER = ROOT / "server" / "runner.py"
MISSIONS = {m["id"]: m for m in json.loads((ROOT / "content/missions.json").read_text())["missions"]}
SOLUTIONS = json.loads((ROOT / "content/solutions.json").read_text())


def run_runner(code, tests, fn=None):
    out = subprocess.run([sys.executable, "-I", str(RUNNER)], input=json.dumps({"code": code, "tests": tests, "fn": fn}),
                         capture_output=True, text=True, timeout=10)
    return json.loads(out.stdout)


class ContentTests(unittest.TestCase):
    def test_glossary_present(self):
        course = json.loads((ROOT / "content/course.json").read_text())
        self.assertGreaterEqual(len(course["glossary"]), 15)

    def test_every_mission_has_matched_briefings(self):
        for mid, m in MISSIONS.items():
            with self.subTest(mission=mid):
                for key in ("briefing", "controlBriefing"):
                    b = m[key]
                    self.assertTrue(b["title"] and b["idea"] and b["example"])
                    self.assertIn(b["check"]["correct"], range(len(b["check"]["options"])))


class RunnerTests(unittest.TestCase):
    def test_every_reference_solution_passes_and_every_starter_fails(self):
        for mid, mission in MISSIONS.items():
            with self.subTest(mission=mid):
                good = run_runner(SOLUTIONS[mid], mission["tests"], mission.get("fn"))
                self.assertTrue(all(r["pass"] for r in good["results"]), good)
                bad = run_runner(mission["starter"], mission["tests"], mission.get("fn"))
                self.assertFalse(all(r["pass"] for r in bad["results"]), f"starter for {mid} already passes")

    def test_inputs_replace_top_level_assignments(self):
        r = run_runner("x = 1\ny = x * 2\n", [{"kind": "value", "variable": "y", "inputs": {"x": 5}, "expected": 10}])
        self.assertTrue(r["results"][0]["pass"])

    def test_bool_does_not_pass_for_int(self):
        r = run_runner("count = True\n", [{"kind": "value", "variable": "count", "expected": 1}])
        self.assertFalse(r["results"][0]["pass"])

    def test_input_and_output_limit_are_friendly(self):
        r = run_runner("input()\n", [{"kind": "stdout", "expected": ""}])
        self.assertIn("input() is not used", r["results"][0]["error"])
        r = run_runner("while True:\n    print('x' * 100)\n", [{"kind": "stdout", "expected": ""}])
        self.assertIn("Output limit", r["results"][0]["error"])

    def test_error_reports_student_line(self):
        r = run_runner("a = 1\nb = c\n", [{"kind": "stdout", "expected": ""}])
        self.assertTrue(r["results"][0]["error"].startswith("Line 2:"))


class MeasurementTests(unittest.TestCase):
    def test_unknown_is_none_never_zero(self):
        cal = measurement.Calibration(useTeachingProfile=False)
        rec = measurement.build_record("code_execution", 2.0, {}, {}, cal)
        self.assertIsNone(rec["energyWh"])
        self.assertIsNone(rec["waterMl"])
        self.assertEqual(rec["energyBasis"], "unknown")
        self.assertIsNone(rec["directCoolingWaterMl"])

    def test_estimated_units(self):
        cal = measurement.Calibration(powerW=30, gridWaterLPerKwh=0.5, useTeachingProfile=False)
        rec = measurement.build_record("code_execution", 3600, {}, {}, cal)
        self.assertEqual(rec["energyWh"], [30.0, 30.0])
        self.assertEqual(rec["waterMl"], [15.0, 15.0])  # 30 Wh x 0.5 L/kWh = 15 mL

    def test_authored_profile_is_an_interval_and_labelled(self):
        rec = measurement.build_record("code_execution", 3.6, {}, {}, measurement.Calibration())
        lo, hi = measurement.TEACHING_PROFILE["powerW"]["code_execution"]
        self.assertAlmostEqual(rec["energyWh"][0], lo / 1000)
        self.assertAlmostEqual(rec["energyWh"][1], hi / 1000)
        self.assertEqual(rec["energyBasis"], "authored")
        self.assertEqual(rec["waterBasis"], "authored")

    def test_authored_hint_is_unknown_not_zero(self):
        rec = measurement.build_record("authored_hint", 0.01, {}, {}, measurement.Calibration())
        self.assertIsNone(rec["energyWh"])

    def test_rapl_delta_with_wraparound(self):
        rec = measurement.build_record("code_execution", 1, {"a": (90, 100)}, {"a": (10, 100)}, measurement.Calibration())
        self.assertAlmostEqual(rec["energyWh"][0], 20 / 3.6e9)
        self.assertEqual(rec["energyBasis"], "measured")


class LeakGuardTests(unittest.TestCase):
    def test_fenced_code_removed(self):
        text, report = hints.leak_check("Try this:\n```python\nprint(1)\n```\nThen run it.", None, None)
        self.assertNotIn("print(1)", text)
        self.assertEqual(report["fencedBlocksRemoved"], 1)

    def test_solution_lines_redacted_or_withheld(self):
        sol, starter = SOLUTIONS["debug"], MISSIONS["debug"]["starter"]
        text, report = hints.leak_check("Move it so it reads:\n    return total\nafter the loop.", sol, starter)
        # 'return total' also appears in the starter, so it is not a leak by itself
        self.assertEqual(report["solutionLinesRedacted"], 0)
        sol, starter = SOLUTIONS["launch"], MISSIONS["launch"]["starter"]
        text, report = hints.leak_check("Write: if low <= reading <= high: count += 1", sol, starter)
        self.assertGreaterEqual(report["solutionLinesRedacted"], 1)
        self.assertNotIn("low<=reading<=high", hints.normalise(text))

    def test_authored_ladder(self):
        self.assertEqual(hints.authored_hint(["a", "b", "c"], 2)["text"], "b")
        self.assertEqual(hints.authored_hint(["a"], 3)["text"], "a")


class MockOllama(BaseHTTPRequestHandler):
    reply = "What happens on the first pass through your loop?"

    def log_message(self, *a):
        pass

    def do_GET(self):  # /api/tags
        body = json.dumps({"models": [{"name": "mock:1b"}]}).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert data["stream"] is False and data["messages"][0]["role"] == "system"
        body = json.dumps({"message": {"content": MockOllama.reply}, "prompt_eval_count": 40, "eval_count": 11, "total_duration": 10**6}).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)


FAKE_SMI = """#!/usr/bin/env python3
import sys, time
if "-lms" in sys.argv:
    while True:
        print("0, 250.00"); print("1, 50.00"); sys.stdout.flush(); time.sleep(0.05)
else:
    print("0, 250.00"); print("1, 50.00")
"""


def fake_gpu(test):
    """Put a fake nvidia-smi (two GPUs, 300 W total) first on PATH for this test."""
    import os
    tmp = tempfile.mkdtemp()
    exe = Path(tmp) / "nvidia-smi"
    exe.write_text(FAKE_SMI.replace("/usr/bin/env python3", sys.executable, 1))
    exe.chmod(0o755)
    old = os.environ["PATH"]
    os.environ["PATH"] = tmp + os.pathsep + old
    test.addCleanup(lambda: os.environ.__setitem__("PATH", old))


class GpuTests(unittest.TestCase):
    def test_sampler_integrates_power_and_subtracts_baseline(self):
        fake_gpu(self)
        self.assertTrue(measurement.GpuSampler.available())
        measurement.GpuSampler.baseline_w = None
        sampler = measurement.GpuSampler().start()
        time.sleep(0.6)
        r = sampler.stop()
        expected = 300 * r["seconds"] / 3600
        self.assertAlmostEqual(r["energyWh"], expected, delta=expected * 0.3)
        self.assertAlmostEqual(r["meanW"], 300, delta=90)
        measurement.GpuSampler.baseline_w = 100.0
        try:
            sampler = measurement.GpuSampler().start()
            time.sleep(0.6)
            r = sampler.stop()
            self.assertAlmostEqual(r["netEnergyWh"], r["energyWh"] - 100 * r["seconds"] / 3600, places=6)
            rec = measurement.gpu_record(r, measurement.Calibration(), {"prompt": 10, "output": 5})
            self.assertEqual(rec["energyBasis"], "measured")
            self.assertEqual(rec["energyWh"][0], r["netEnergyWh"])
            self.assertEqual(rec["boundary"], "gpu")
        finally:
            measurement.GpuSampler.baseline_w = None

    def test_calibration_fit_recovers_coefficients(self):
        sys.path.insert(0, str(ROOT / "tools"))
        import calibrate
        rows = [{"p": p, "o": o, "e": 2e-5 * p + 4e-4 * o} for p, o in [(300, 60), (500, 120), (800, 80), (400, 300), (1200, 100)]]
        a, b = calibrate.fit(rows)
        self.assertAlmostEqual(a, 2e-5, places=9)
        self.assertAlmostEqual(b, 4e-4, places=9)


class ServerTests(unittest.TestCase):
    PORT = 8799

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.api = host.make_server(cls.PORT, cls.tmp.name)
        threading.Thread(target=cls.api.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.api.shutdown(); cls.api.server_close(); cls.tmp.cleanup()

    def post(self, path, data, origin=None):
        headers = {"Content-Type": "application/json"}
        if origin:
            headers["Origin"] = origin
        req = urllib.request.Request(f"http://127.0.0.1:{self.PORT}{path}", json.dumps(data).encode(), headers)
        return json.load(urllib.request.urlopen(req, timeout=15))

    def get(self, path):
        return urllib.request.urlopen(f"http://127.0.0.1:{self.PORT}{path}", timeout=5)

    def test_static_whitelist(self):
        self.assertEqual(self.get("/").status, 200)
        self.assertEqual(self.get("/content/missions.json").status, 200)
        for bad in ("/content/solutions.json", "/server/scout_server.py", "/../server/runner.py", "/%2e%2e/content/solutions.json"):
            with self.subTest(path=bad), self.assertRaises(urllib.error.HTTPError):
                self.get(bad)

    def test_checks_come_from_server_content(self):
        r = self.post("/api/run", {"missionId": "hello", "code": 'print("Hello, world!")',
                                   "tests": [{"kind": "stdout", "expected": "anything"}]})
        self.assertTrue(r["results"][0]["pass"])
        self.assertIn(r["resource"]["energyBasis"], {"measured", "estimated", "authored", "unknown"})

    def test_timeout_and_stop(self):
        r = self.post("/api/run", {"missionId": "hello", "code": "while True:\n    pass\n"})
        self.assertTrue(r.get("timeout") or "Stopped" in r.get("error", ""))
        results = []
        t = threading.Thread(target=lambda: results.append(self.post("/api/run", {"missionId": "hello", "runId": "stopme", "code": "while True:\n    pass\n"})))
        t.start(); time.sleep(0.4)
        self.assertTrue(self.post("/api/stop", {"runId": "stopme"})["stopped"])
        t.join(5)
        self.assertFalse(t.is_alive())
        self.assertIn("error", results[0])

    def test_foreign_origin_and_unknown_mission(self):
        with self.assertRaises(urllib.error.HTTPError) as e:
            self.post("/api/run", {"missionId": "hello", "code": ""}, origin="https://evil.example")
        self.assertEqual(e.exception.code, 403)
        with self.assertRaises(urllib.error.HTTPError) as e:
            self.post("/api/run", {"missionId": "nope", "code": ""})
        self.assertEqual(e.exception.code, 400)

    def test_config_is_atomic(self):
        before = host.STATE["calibration"].public()
        with self.assertRaises(urllib.error.HTTPError):
            self.post("/api/config", {"powerW": 50, "gridWaterLPerKwh": -1})
        self.assertEqual(before, host.STATE["calibration"].public())

    def test_hint_authored_fallback_and_policy(self):
        with patch.object(hints, "OLLAMA_URL", "http://127.0.0.1:9/none"):
            r = self.post("/api/hint", {"missionId": "debug", "code": "", "level": 2})
        self.assertEqual(r["source"], "authored_hint")
        self.assertEqual(r["text"], MISSIONS["debug"]["hintLadder"][1])
        for mid in ("hello", "launch"):
            with self.subTest(mission=mid), self.assertRaises(urllib.error.HTTPError) as e:
                self.post("/api/hint", {"missionId": mid, "code": "", "level": 1})
            self.assertEqual(e.exception.code, 403)

    def test_request_kinds_profiles_and_history(self):
        with patch.object(hints, "OLLAMA_URL", "http://127.0.0.1:9/none"):
            sol = self.post("/api/hint", {"missionId": "debug", "code": "", "kind": "solution", "level": 3})
            self.assertIn(SOLUTIONS["debug"].strip().splitlines()[-1].strip(), sol["text"])
            err = self.post("/api/hint", {"missionId": "debug", "code": "", "kind": "error", "error": "Line 2: NameError: name 'c' is not defined"})
            self.assertIn("name", err["text"].lower())
            small = self.post("/api/hint", {"missionId": "debug", "code": "x" * 400, "level": 1})
            large = self.post("/api/hint", {"missionId": "debug", "code": "x" * 400, "level": 1, "assistant": "large_cloud"})
            self.assertEqual(small["resource"]["boundary"], "device")
            self.assertEqual(large["resource"]["boundary"], "it")
            self.assertTrue(large["resource"]["scenario"])
            self.assertGreater(large["resource"]["energyWh"][1], small["resource"]["energyWh"][1])
            follow = self.post("/api/hint", {"missionId": "debug", "code": "", "level": 1,
                                             "history": [{"q": "help", "a": MISSIONS["debug"]["hintLadder"][0]}]})
            self.assertTrue(follow["followUp"])
            self.assertEqual(follow["text"], MISSIONS["debug"]["hintLadder"][1])
            for bad in ({"kind": "essay"}, {"assistant": "gpt"}, {"history": "x"}):
                with self.subTest(bad=bad), self.assertRaises(urllib.error.HTTPError):
                    self.post("/api/hint", {"missionId": "debug", "code": "", **bad})

    def test_hint_from_local_model_with_guard(self):
        mock = ThreadingHTTPServer(("127.0.0.1", 0), MockOllama)
        threading.Thread(target=mock.serve_forever, daemon=True).start()
        try:
            with patch.object(hints, "OLLAMA_URL", f"http://127.0.0.1:{mock.server_port}/api/chat"):
                r = self.post("/api/hint", {"missionId": "debug", "code": "x", "level": 1})
                self.assertEqual(r["source"], "local_llm")
                self.assertEqual(r["outputTokens"], 11)
                self.assertFalse(r["leakGuard"]["withheld"])
                MockOllama.reply = "Just write:\nfor reading in readings:\n    if low <= reading <= high:\n        count += 1"
                r = self.post("/api/hint", {"missionId": "readings", "code": "x", "level": 3})
                self.assertTrue(r["leakGuard"]["solutionLinesRedacted"] >= 1)
        finally:
            MockOllama.reply = "What happens on the first pass through your loop?"
            mock.shutdown(); mock.server_close()

    def test_snapshot_resume(self):
        session = {"schema": "scout.session/5.0", "participant": "P02", "missions": [], "events": []}
        self.assertTrue(self.post("/api/snapshot", {"participant": "P02", "session": session})["stored"])
        r = json.load(self.get("/api/resume?pid=P02"))
        self.assertTrue(r["found"])
        self.assertEqual(r["session"]["participant"], "P02")
        self.assertFalse(json.load(self.get("/api/resume?pid=nobody"))["found"])
        with self.assertRaises(urllib.error.HTTPError):
            self.post("/api/snapshot", {"participant": "../x", "session": session})

    def test_measured_gpu_path_for_model_requests(self):
        fake_gpu(self)
        mock = ThreadingHTTPServer(("127.0.0.1", 0), MockOllama)
        threading.Thread(target=mock.serve_forever, daemon=True).start()
        host.STATE["gpu"] = True
        try:
            with patch.object(hints, "OLLAMA_URL", f"http://127.0.0.1:{mock.server_port}/api/chat"):
                r = self.post("/api/hint", {"missionId": "debug", "code": "x", "level": 1})
            self.assertEqual(r["resource"]["energyBasis"], "measured")
            self.assertEqual(r["resource"]["boundary"], "gpu")
            self.assertEqual(r["resource"]["tokens"], {"prompt": 40, "output": 11})
            self.assertIn("eval_duration", r["resource"]["timings"])
        finally:
            host.STATE["gpu"] = False
            mock.shutdown(); mock.server_close()

    def test_collection_appends_jsonl(self):
        r = self.post("/api/log", {"sessionId": "s1", "participant": "P01", "events": [{"seq": 1, "type": "x"}, {"seq": 2, "type": "y"}]})
        self.assertTrue(r["stored"])
        lines = (Path(self.tmp.name) / "P01__s1.jsonl").read_text().splitlines()
        self.assertEqual([json.loads(l)["seq"] for l in lines], [1, 2])
        with self.assertRaises(urllib.error.HTTPError):
            self.post("/api/log", {"sessionId": "../../etc", "participant": "P01", "events": []})


if __name__ == "__main__":
    unittest.main()
