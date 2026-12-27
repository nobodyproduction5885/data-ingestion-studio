#!/usr/bin/env python3
"""Validate source and shared conformance using the documented test environment."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def run(command: list[str], *, cwd: Path = ROOT, env: dict[str, str] | None = None) -> None:
    print("+", " ".join(command))
    subprocess.run(command, cwd=cwd, check=True, env=env)


def main() -> int:
    required = [
        ROOT / "standalone" / "index.html",
        ROOT / "standalone" / "app.js",
        ROOT / "src" / "core" / "preview.ts",
        ROOT / "src" / "core" / "backup.ts",
        ROOT / "schemas" / "infusion-pack.v1.schema.json",
        ROOT / "python" / "src" / "nw_data_infusion" / "core.py",
        ROOT / "docs" / "PRODUCT_BASELINE.md",
        ROOT / "scripts" / "check_workflow_pins.py",
    ]
    missing = [str(path.relative_to(ROOT)) for path in required if not path.is_file()]
    if missing:
        raise SystemExit(f"Missing required files: {', '.join(missing)}")

    json_files = (
        sorted((ROOT / "schemas").rglob("*.json"))
        + sorted((ROOT / "examples").glob("*.json"))
        + sorted((ROOT / "profiles").glob("*.json"))
    )
    for path in json_files:
        with path.open(encoding="utf-8") as handle:
            json.load(handle)
    print(f"Validated {len(json_files)} JSON schema/example/profile files.")

    run([sys.executable, str(ROOT / "scripts" / "check_workflow_pins.py")])

    python_env = os.environ.copy()
    python_env["PYTHONPATH"] = str(ROOT / "python" / "src")
    run(
        [sys.executable, "-m", "unittest", "discover", "-s", "tests", "-v"],
        cwd=ROOT / "python",
        env=python_env,
    )

    node = shutil.which("node")
    if node:
        run([node, "--check", str(ROOT / "standalone" / "app.js")])
    else:
        print("Node was not found; skipped standalone JavaScript syntax validation.")

    print("Source and shared conformance validation: PASS (CLI runtime remains stdlib-only)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
