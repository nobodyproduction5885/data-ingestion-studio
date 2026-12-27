#!/usr/bin/env python3
"""Fail when a GitHub Actions workflow uses an unpinned external action."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
USES_PATTERN = re.compile(r"^\s*-?\s*uses:\s*([^\s#]+)", re.MULTILINE)
FULL_SHA = re.compile(r"^[0-9a-f]{40}$")


def main() -> int:
    failures: list[str] = []
    if not WORKFLOWS.exists():
        print("No workflow directory; nothing to inspect.")
        return 0

    inspected = 0
    for path in sorted([*WORKFLOWS.glob("*.yml"), *WORKFLOWS.glob("*.yaml")]):
        text = path.read_text(encoding="utf-8")
        for match in USES_PATTERN.finditer(text):
            inspected += 1
            reference = match.group(1)
            if reference.startswith("./"):
                continue
            if "@" not in reference:
                failures.append(f"{path.relative_to(ROOT)}: action reference has no @ revision: {reference}")
                continue
            _, revision = reference.rsplit("@", 1)
            if not FULL_SHA.fullmatch(revision):
                failures.append(f"{path.relative_to(ROOT)}: action is not pinned to a full SHA: {reference}")

    if failures:
        raise SystemExit("\n".join(failures))
    print(f"Workflow pin validation: PASS ({inspected} action reference(s) inspected)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
