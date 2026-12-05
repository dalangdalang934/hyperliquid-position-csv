# hyperliquid-position-csv

Zero-dependency **Python (`decimal.Decimal`)** & **JavaScript (ESM)** library + CLI to reconstruct **flat-to-flat perpetual position cycles** (`0 → position → 0`) from Hyperliquid's public `userFills` endpoint and export clean RFC-4180 CSV summaries.

- **Live Web Tracker (English)**: [Hyperliquid Whale Position & Trade History Tracker](https://holdwins.com/en/hyperliquid-tracker/)
- **在线巨鲸持仓与交易历史追踪器（中文）**: [Hyperliquid 钱包追踪器](https://holdwins.com/hyperliquid-tracker/)
- **Methodology & CSV Guide**: [Hyperliquid Wallet Trade History & Position Cycles](https://holdwins.com/en/guides/hyperliquid-wallet-trade-history/)

---

## Python Installation & Quick Start

```bash
pip install hyperliquid-position-csv
hl-position-csv --address 0x... > positions.csv
```

```python
from hyperliquid_position_csv import group_position_cycles, cycles_to_csv

cycles = group_position_cycles(raw_fills)
print(cycles_to_csv(cycles))
```

---

## Why Reconstruct Position Cycles?

Hyperliquid's public `POST https://api.hyperliquid.xyz/info` (`{"type": "userFills", "user": "0x..."}`) returns up to 2,000 individual order execution fragments. A single position entered across 15 partial maker fills and closed across 12 taker fills appears as 27 separate rows, and a single flip order crossing zero splits across two logical trades.

`hyperliquid-position-csv` groups raw fills per market (preserving both native perpetuals like `BTC` and HIP-3 namespaced builder markets like `xyz:NVDA`) into clean **position cycles**:

- **Exact `BigInt` 18-decimal fixed-point math** — no IEEE-754 floating-point precision drift on sizes, fees, or realized PnL.
- **Honest window boundaries** — if a wallet's 2,000-fill history starts mid-position (`startPosition != 0`), `complete` is marked `false` rather than fabricating an entry price.
- **Single-fill reversals handled** — orders that cross through `0` close the prior cycle cleanly and open a new opposite-side cycle.

---

## Usage

### 1. CLI (Export any `0x` wallet directly to CSV)

```bash
# Fetch live public fills for a Hyperliquid wallet and write CSV
node ./bin/cli.mjs 0x0000000000000000000000000000000000000000 --out positions.csv

# Or reconstruct offline from a saved userFills JSON array
node ./bin/cli.mjs --input ./sample-fills.json --out positions.csv
```

### 2. ESM Library

```js
import { fetchHyperliquidUserFills, groupPositionCycles, cyclesToCsv } from './src/index.mjs';

const fills = await fetchHyperliquidUserFills('0x...');
const cycles = groupPositionCycles(fills);
console.log(cyclesToCsv(cycles));
```

---

## Output CSV Columns

| Column | Description |
| --- | --- |
| `coin` | Perpetual symbol (e.g. `BTC`, `ETH`, or HIP-3 `namespace:SYMBOL`) |
| `side` | `long` or `short` |
| `status` | `closed` (returned to `0`) or `open` |
| `opened_at` / `closed_at` | ISO-8601 timestamps (blank if outside the 2,000-fill window) |
| `opened_size` / `closed_size` | Total base quantity opened and closed within the cycle |
| `avg_entry_px` / `avg_exit_px` | Volume-weighted average entry and exit prices |
| `realized_pnl` | Sum of `closedPnl` across all executions in the cycle |
| `fees` / `fee_token` | Total execution fees and fee currency |
| `fills_count` | Number of partial fills aggregated into this cycle |
| `complete` | `true` only when both flat entry (`0 → pos`) and flat exit (`pos → 0`) are inside the loaded history |

---

## Related Open Analytics & Documentation by HoldWins

- [Hyperliquid Whale Radar (Live Leaderboard,Candlesticks B/S Markers & CSV Export)](https://holdwins.com/en/hyperliquid-tracker/) · [中文巨鲸雷达](https://holdwins.com/hyperliquid-tracker/)
- [How to Track Hyperliquid Whale Positions](https://holdwins.com/en/guides/hyperliquid-whale-positions/) · [巨鲸持仓查询指南](https://holdwins.com/guides/hyperliquid-whale-positions/)
- [Hyperliquid Liquidation Price & Mark Distance](https://holdwins.com/en/guides/hyperliquid-liquidation-price/) · [清算价与清算距离](https://holdwins.com/guides/hyperliquid-liquidation-price/)
- [HIP-3 Tokenized Stock Perps vs bStocks](https://holdwins.com/en/guides/rwa-tokenized-stocks-contracts/) · [美股代币与链上永续合约区别](https://holdwins.com/guides/rwa-tokenized-stocks-contracts/)
- [Perpetual Futures Open Interest & Funding Monitor](https://holdwins.com/en/market-intel/) · [合约异动监测](https://holdwins.com/market-intel/)

## License

MIT © [HoldWins](https://holdwins.com)

---

## Go Module Installation (`pkg.go.dev`)

```bash
go get github.com/dalangdalang934/hyperliquid-position-csv@latest
```

```go
import "hlcycles" // github.com/dalangdalang934/hyperliquid-position-csv

cycles, _ := hlcycles.GroupPositionCycles(fills)
csvOut, _ := hlcycles.FormatCyclesCSV(cycles)
```

- **Go Module (`pkg.go.dev`)**: [https://pkg.go.dev/github.com/dalangdalang934/hyperliquid-position-csv](https://pkg.go.dev/github.com/dalangdalang934/hyperliquid-position-csv)
- **Position Cycle Methodology**: [Hyperliquid Wallet Trade History Guide (EN)](https://holdwins.com/en/guides/hyperliquid-wallet-trade-history/) · [中文版持仓周期说明](https://holdwins.com/guides/hyperliquid-wallet-trade-history/)
