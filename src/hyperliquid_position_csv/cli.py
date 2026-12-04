"""CLI for hyperliquid-position-csv."""

from __future__ import annotations

import argparse
import json
import sys
import urllib.request

from . import cycles_to_csv, group_position_cycles


def main() -> int:
    parser = argparse.ArgumentParser(
        prog="hl-position-csv",
        description="Reconstruct Hyperliquid perpetual position cycles from a 0x address or JSON file and output CSV.",
    )
    parser.add_argument("--address", help="Hyperliquid 0x wallet address to query from api.hyperliquid.xyz")
    parser.add_argument("--input", help="Local JSON file containing userFills array")
    args = parser.parse_args()

    if args.input:
        with open(args.input, encoding="utf-8") as f:
            fills = json.load(f)
    elif args.address:
        req = urllib.request.Request(
            "https://api.hyperliquid.xyz/info",
            data=json.dumps({"type": "userFills", "user": args.address}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            fills = json.load(resp)
    else:
        parser.error("Provide either --address 0x... or --input fills.json")
        return 2

    sys.stdout.write(cycles_to_csv(group_position_cycles(fills)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
