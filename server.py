"""Convenience launcher: `python server.py` (same options as server/scout_server.py)."""
import runpy
from pathlib import Path

runpy.run_path(str(Path(__file__).parent / "server" / "scout_server.py"), run_name="__main__")
