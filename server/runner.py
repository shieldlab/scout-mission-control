"""Execute one student submission against a mission's public checks.

Invoked as a child process by ``scout_server.py``:

    python -I runner.py  < {"code": ..., "fn": ..., "tests": [...]}  > {"results": [...], ...}

Each check runs the submission in a fresh namespace. ``inputs`` on a check
replace top-level assignments (e.g. ``celsius = 20``) so one program can be
tested on several values without the student writing a function.

This is NOT a security sandbox. It adds resource limits and output caps to
keep accidental mistakes (infinite output, runaway memory) from harming the
host; isolation for multi-user deployment is out of scope (see docs/ARCHITECTURE.md).
"""
from __future__ import annotations

import ast
import builtins
import contextlib
import io
import json
import sys
import time
import traceback

OUTPUT_LIMIT = 12_000


class LimitedOutput(io.StringIO):
    """StringIO that raises once the student prints more than OUTPUT_LIMIT characters."""

    def write(self, s: str) -> int:  # noqa: D401
        if self.tell() + len(s) > OUTPUT_LIMIT:
            raise RuntimeError(f"Output limit reached ({OUTPUT_LIMIT:,} characters). Check for a loop that prints too much.")
        return super().write(s)


def _no_input(*_args, **_kwargs):
    raise RuntimeError("input() is not used in Scout missions. Set values with variables instead.")


def substitute_inputs(tree: ast.Module, inputs: dict) -> ast.Module:
    """Replace the right-hand side of top-level ``name = ...`` assignments named in ``inputs``."""
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id in inputs:
                    node.value = ast.parse(repr(inputs[target.id]), mode="eval").body
    return ast.fix_missing_locations(tree)


def friendly(exc: BaseException) -> str:
    """One-line, beginner-oriented error text with the student's line number when available."""
    text = "".join(traceback.format_exception_only(type(exc), exc)).strip()
    line = getattr(exc, "lineno", None)
    if line is None:
        tb = exc.__traceback__
        while tb is not None:
            if tb.tb_frame.f_code.co_filename == "mission.py":
                line = tb.tb_lineno
            tb = tb.tb_next
    return (f"Line {line}: " if line else "") + text[-1500:]


def matches(actual, expected) -> bool:
    """Equality that does not let True pass for 1 (or 1 for True)."""
    if isinstance(actual, bool) != isinstance(expected, bool):
        return False
    return actual == expected


def run_check(code: str, fn: str | None, check: dict) -> tuple[dict, str]:
    out = LimitedOutput()
    namespace = {"__name__": "__student__"}
    original_input = builtins.input
    try:
        tree = substitute_inputs(ast.parse(code, filename="mission.py"), check.get("inputs", {}))
        builtins.input = _no_input
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            exec(compile(tree, "mission.py", "exec"), namespace)  # noqa: S102 - intentional
            kind = check["kind"]
            if kind == "call":
                if not callable(namespace.get(fn)):
                    raise NameError(f"Function {fn}() is not defined. Keep the def line from the starter.")
                actual = namespace[fn](*check["args"])
            elif kind == "value":
                if check["variable"] not in namespace:
                    raise NameError(f"Variable {check['variable']} is not defined.")
                actual = namespace[check["variable"]]
            elif kind == "stdout":
                actual = out.getvalue().strip()
            else:
                raise ValueError(f"Unknown check kind {kind!r}")
        return {"pass": matches(actual, check["expected"]), "actual": repr(actual)[:500],
                "expected": repr(check["expected"])[:500]}, out.getvalue()
    except BaseException as exc:  # student code may raise anything, including SystemExit
        return {"pass": False, "error": friendly(exc)}, out.getvalue()
    finally:
        builtins.input = original_input


def main() -> None:
    payload = json.load(sys.stdin)
    started = time.perf_counter()
    results, shown = [], ""
    for i, check in enumerate(payload["tests"]):
        result, output = run_check(payload["code"], payload.get("fn"), check)
        results.append(result)
        if i == 0:
            shown = output[:4000]
    sys.stdout.write(json.dumps({
        "results": results,
        "stdout": shown,
        "pythonDurationMs": (time.perf_counter() - started) * 1000,
    }))


if __name__ == "__main__":
    main()
