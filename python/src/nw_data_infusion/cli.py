from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from .core import PROFILES, build_preview, parse_input


def load_json(path: Path | None) -> Any:
    if path is None:
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def command_profiles(_: argparse.Namespace) -> int:
    print(json.dumps(PROFILES, indent=2, sort_keys=True))
    return 0


def command_validate(args: argparse.Namespace) -> int:
    text = args.input.read_text(encoding="utf-8")
    pack = parse_input(text, args.profile, args.format)
    preview = build_preview(pack, args.profile, workspace_revision=args.revision)
    print(json.dumps(preview, indent=2, sort_keys=True))
    return 1 if preview["summary"]["invalid"] or preview["summary"]["unsupported"] else 0


def command_preview(args: argparse.Namespace) -> int:
    text = args.input.read_text(encoding="utf-8")
    pack = parse_input(text, args.profile, args.format)
    preview = build_preview(pack, args.profile, load_json(args.catalog), args.revision)
    output = json.dumps(preview, indent=2, sort_keys=True)
    if args.output:
        args.output.write_text(output + "\n", encoding="utf-8")
    else:
        print(output)
    return 0


def command_contract(args: argparse.Namespace) -> int:
    print(json.dumps({"id": args.profile, **PROFILES[args.profile]}, indent=2, sort_keys=True))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="nw-infusion", description="Validate and preview Nobodyworld LLM Data Infusion Packs.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    profiles = subparsers.add_parser("profiles", help="List built-in profile contracts as JSON.")
    profiles.set_defaults(func=command_profiles)

    contract = subparsers.add_parser("contract", help="Print one profile contract.")
    contract.add_argument("--profile", required=True, choices=sorted(PROFILES))
    contract.set_defaults(func=command_contract)

    for name, handler, help_text in [
        ("validate", command_validate, "Validate input and return a non-mutating preview."),
        ("preview", command_preview, "Compare input with an optional catalog export."),
    ]:
        command = subparsers.add_parser(name, help=help_text)
        command.add_argument("input", type=Path)
        command.add_argument("--profile", required=True, choices=sorted(PROFILES))
        command.add_argument("--format", default="auto", choices=["auto", "json", "jsonl", "csv"])
        command.add_argument("--revision", type=int, default=0)
        if name == "preview":
            command.add_argument("--catalog", type=Path)
            command.add_argument("--output", type=Path)
        command.set_defaults(func=handler)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except (OSError, ValueError, json.JSONDecodeError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
