"""Reconstruct flat-to-flat perpetual position cycles from Hyperliquid userFills."""

from __future__ import annotations

import csv
import io
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal, getcontext
from typing import Any, Iterable, Sequence

getcontext().prec = 36


def _dec(val: Any) -> Decimal:
    return val if isinstance(val, Decimal) else Decimal(str(val or "0"))


def _fmt_dec(val: Decimal) -> str:
    s = format(val.normalize(), "f")
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return "0" if s in ("", "-0") else s


def is_perp_fill(fill: dict[str, Any]) -> bool:
    coin = str(fill.get("coin") or "")
    return bool(coin) and not coin.startswith("@") and "/" not in coin


@dataclass(frozen=True)
class PositionCycle:
    coin: str
    direction: str
    status: str
    opened_at_ms: int
    closed_at_ms: int | None
    fill_count: int
    peak_size: str
    avg_entry_price: str
    avg_exit_price: str
    realized_pnl: str
    total_fees: str
    net_pnl: str
    fee_token: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "coin": self.coin,
            "direction": self.direction,
            "status": self.status,
            "openedAt": datetime.fromtimestamp(self.opened_at_ms / 1000, tz=timezone.utc).isoformat(),
            "closedAt": datetime.fromtimestamp(self.closed_at_ms / 1000, tz=timezone.utc).isoformat()
            if self.closed_at_ms is not None
            else "",
            "fillCount": self.fill_count,
            "peakSize": self.peak_size,
            "avgEntryPrice": self.avg_entry_price,
            "avgExitPrice": self.avg_exit_price,
            "realizedPnl": self.realized_pnl,
            "totalFees": self.total_fees,
            "netPnl": self.net_pnl,
            "feeToken": self.fee_token,
        }


def group_position_cycles(raw_fills: Iterable[dict[str, Any]]) -> list[PositionCycle]:
    by_coin: dict[str, list[dict[str, Any]]] = {}
    for f in raw_fills:
        if not is_perp_fill(f):
            continue
        side_str = "buy" if f.get("side") in ("B", "buy") else "sell"
        sz = _dec(f.get("sz") if f.get("sz") is not None else f.get("size", "0"))
        px = _dec(f.get("px") if f.get("px") is not None else f.get("price", "0"))
        if sz <= 0:
            continue
        before = _dec(f["startPosition"]) if f.get("startPosition") is not None else Decimal("0")
        delta = sz if side_str == "buy" else -sz
        after = before + delta
        by_coin.setdefault(str(f["coin"]), []).append(
            {
                "coin": str(f["coin"]),
                "time": int(f.get("time") or 0),
                "tid": int(f.get("tid") or f.get("id") or 0),
                "side": side_str,
                "sz": sz,
                "px": px,
                "before": before,
                "after": after,
                "pnl": _dec(f.get("closedPnl", "0")),
                "fee": _dec(f.get("fee", "0")),
                "fee_token": str(f.get("feeToken") or "USDC"),
            }
        )

    cycles: list[PositionCycle] = []
    for coin, events in by_coin.items():
        events.sort(key=lambda e: (e["time"], e["tid"]))
        cur: dict[str, Any] | None = None

        def flush(status: str, close_time: int | None) -> None:
            nonlocal cur
            if not cur:
                return
            entry_vwap = _fmt_dec(cur["entry_notional"] / cur["entry_sz"]) if cur["entry_sz"] > 0 else ""
            exit_vwap = _fmt_dec(cur["exit_notional"] / cur["exit_sz"]) if cur["exit_sz"] > 0 else ""
            cycles.append(
                PositionCycle(
                    coin=coin,
                    direction="long" if cur["sign"] > 0 else "short",
                    status=status,
                    opened_at_ms=cur["open_time"],
                    closed_at_ms=close_time if status == "closed" else None,
                    fill_count=cur["fills"],
                    peak_size=_fmt_dec(cur["peak"]),
                    avg_entry_price=entry_vwap,
                    avg_exit_price=exit_vwap,
                    realized_pnl=_fmt_dec(cur["pnl"]),
                    total_fees=_fmt_dec(cur["fees"]),
                    net_pnl=_fmt_dec(cur["pnl"] - cur["fees"]),
                    fee_token=cur["fee_token"],
                )
            )
            cur = None

        for ev in events:
            b, a, sz, px = ev["before"], ev["after"], ev["sz"], ev["px"]
            b_sign = 1 if b > 0 else (-1 if b < 0 else 0)
            a_sign = 1 if a > 0 else (-1 if a < 0 else 0)

            if b_sign != 0 and a_sign != 0 and b_sign != a_sign:
                close_sz = abs(b)
                open_sz = abs(a)
                ratio = close_sz / sz
                if cur is None:
                    cur = {
                        "sign": b_sign,
                        "open_time": ev["time"],
                        "fills": 0,
                        "peak": close_sz,
                        "entry_notional": Decimal("0"),
                        "entry_sz": Decimal("0"),
                        "exit_notional": Decimal("0"),
                        "exit_sz": Decimal("0"),
                        "pnl": Decimal("0"),
                        "fees": Decimal("0"),
                        "fee_token": ev["fee_token"],
                    }
                cur["fills"] += 1
                cur["exit_notional"] += close_sz * px
                cur["exit_sz"] += close_sz
                cur["pnl"] += ev["pnl"]
                cur["fees"] += ev["fee"] * ratio
                flush("closed", ev["time"])

                cur = {
                    "sign": a_sign,
                    "open_time": ev["time"],
                    "fills": 1,
                    "peak": open_sz,
                    "entry_notional": open_sz * px,
                    "entry_sz": open_sz,
                    "exit_notional": Decimal("0"),
                    "exit_sz": Decimal("0"),
                    "pnl": Decimal("0"),
                    "fees": ev["fee"] * (Decimal("1") - ratio),
                    "fee_token": ev["fee_token"],
                }
                continue

            active_sign = a_sign if b_sign == 0 else b_sign
            if active_sign == 0:
                continue
            if cur is None:
                cur = {
                    "sign": active_sign,
                    "open_time": ev["time"],
                    "fills": 0,
                    "peak": abs(b),
                    "entry_notional": Decimal("0"),
                    "entry_sz": Decimal("0"),
                    "exit_notional": Decimal("0"),
                    "exit_sz": Decimal("0"),
                    "pnl": Decimal("0"),
                    "fees": Decimal("0"),
                    "fee_token": ev["fee_token"],
                }
            cur["fills"] += 1
            cur["peak"] = max(cur["peak"], abs(a))
            if abs(a) > abs(b):
                cur["entry_notional"] += sz * px
                cur["entry_sz"] += sz
            else:
                cur["exit_notional"] += sz * px
                cur["exit_sz"] += sz
            cur["pnl"] += ev["pnl"]
            cur["fees"] += ev["fee"]
            if a == 0:
                flush("closed", ev["time"])

        if cur is not None:
            flush("open", None)

    cycles.sort(key=lambda c: c.opened_at_ms, reverse=True)
    return cycles


def cycles_to_csv(cycles: Sequence[PositionCycle]) -> str:
    cols = [
        "coin",
        "direction",
        "status",
        "openedAt",
        "closedAt",
        "fillCount",
        "peakSize",
        "avgEntryPrice",
        "avgExitPrice",
        "realizedPnl",
        "totalFees",
        "netPnl",
        "feeToken",
    ]
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=cols, lineterminator="\n")
    writer.writeheader()
    for c in cycles:
        writer.writerow(c.to_dict())
    return buf.getvalue()


__all__ = ["PositionCycle", "cycles_to_csv", "group_position_cycles", "is_perp_fill"]
