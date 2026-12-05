// Package hlcycles reconstructs complete flat-to-flat perpetual position cycles
// from raw Hyperliquid public userFills using exact 18-decimal big.Int fixed-point
// arithmetic and exports RFC-4180 CSV summaries.
//
// Live public Hyperliquid whale position tracker:
//   - https://holdwins.com/en/hyperliquid-tracker/ (English Whale Radar)
//   - https://holdwins.com/hyperliquid-tracker/ (Hyperliquid 巨鲸持仓追踪)
package hlcycles

import (
	"bytes"
	"encoding/csv"
	"errors"
	"math/big"
	"sort"
	"strconv"
	"strings"
)

var scale18 = new(big.Int).Exp(big.NewInt(10), big.NewInt(18), nil)

// RawFill mirrors a single fill record from Hyperliquid's public userFills endpoint.
type RawFill struct {
	Coin          string `json:"coin"`
	Px            string `json:"px"`
	Sz            string `json:"sz"`
	Side          string `json:"side"` // "B"/"buy" or "A"/"sell"
	Time          int64  `json:"time"`
	StartPosition string `json:"startPosition,omitempty"`
	ClosedPnl     string `json:"closedPnl,omitempty"`
	Fee           string `json:"fee,omitempty"`
	TID           int64  `json:"tid,omitempty"`
}

// Cycle summarizes one reconstructed flat-to-flat (or active open) perpetual position round.
type Cycle struct {
	Coin        string
	Direction   string // "long" or "short"
	Status      string // "closed" or "open"
	OpenTimeMs  int64
	CloseTimeMs int64
	PeakSize    string
	AvgEntryPx  string
	AvgExitPx   string
	RealizedPnL string
	TotalFees   string
	FillCount   int
}

// ParseScaled18 parses a decimal string into exact 10^18 scaled *big.Int units.
func ParseScaled18(input string) (*big.Int, error) {
	s := strings.TrimSpace(input)
	if s == "" {
		return new(big.Int), nil
	}
	neg := strings.HasPrefix(s, "-")
	if neg || strings.HasPrefix(s, "+") {
		s = s[1:]
	}
	parts := strings.Split(s, ".")
	if len(parts) > 2 {
		return nil, errors.New("invalid decimal: " + input)
	}
	whole, ok := new(big.Int).SetString(parts[0], 10)
	if !ok {
		return nil, errors.New("invalid decimal whole: " + input)
	}
	fracStr := ""
	if len(parts) == 2 {
		fracStr = parts[1]
	}
	if len(fracStr) > 18 {
		fracStr = fracStr[:18]
	} else {
		fracStr += strings.Repeat("0", 18-len(fracStr))
	}
	frac, ok := new(big.Int).SetString(fracStr, 10)
	if !ok {
		return nil, errors.New("invalid decimal frac: " + input)
	}
	res := new(big.Int).Mul(whole, scale18)
	res.Add(res, frac)
	if neg {
		res.Neg(res)
	}
	return res, nil
}

// FormatScaled18 formats 10^18 scaled *big.Int units into a trimmed decimal string.
func FormatScaled18(units *big.Int) string {
	if units == nil || units.Sign() == 0 {
		return "0"
	}
	neg := units.Sign() < 0
	absVal := new(big.Int).Abs(units)
	whole, rem := new(big.Int).QuoRem(absVal, scale18, new(big.Int))
	frac := rem.String()
	if len(frac) < 18 {
		frac = strings.Repeat("0", 18-len(frac)) + frac
	}
	frac = strings.TrimRight(frac, "0")
	prefix := ""
	if neg {
		prefix = "-"
	}
	if frac == "" {
		return prefix + whole.String()
	}
	return prefix + whole.String() + "." + frac
}

// IsPerpFill returns true for native and HIP-3 builder perpetual symbols (excluding @spot and PAIR/USDC).
func IsPerpFill(coin string) bool {
	return coin != "" && !strings.HasPrefix(coin, "@") && !strings.Contains(coin, "/")
}

// GroupPositionCycles reconstructs flat-to-flat perpetual position cycles per coin.
func GroupPositionCycles(fills []RawFill) ([]Cycle, error) {
	byCoin := make(map[string][]RawFill)
	for _, f := range fills {
		if IsPerpFill(f.Coin) {
			byCoin[f.Coin] = append(byCoin[f.Coin], f)
		}
	}
	var out []Cycle
	for coin, list := range byCoin {
		sort.Slice(list, func(i, j int) bool {
			if list[i].Time == list[j].Time {
				return list[i].TID < list[j].TID
			}
			return list[i].Time < list[j].Time
		})

		var (
			active      bool
			dir         int // 1 long, -1 short
			openMs      int64
			lastMs      int64
			posUnits    = new(big.Int)
			peakUnits   = new(big.Int)
			entryNot    = new(big.Int)
			entrySz     = new(big.Int)
			exitNot     = new(big.Int)
			exitSz      = new(big.Int)
			realizedPnL = new(big.Int)
			totalFees   = new(big.Int)
			fillCount   int
		)

		flush := func(status string) {
			if !active {
				return
			}
			dStr := "short"
			if dir > 0 {
				dStr = "long"
			}
			vwap := func(notional, sz *big.Int) string {
				if sz.Sign() <= 0 {
					return ""
				}
				return FormatScaled18(new(big.Int).Quo(notional, sz))
			}
			closeMs := int64(0)
			if status == "closed" {
				closeMs = lastMs
			}
			out = append(out, Cycle{
				Coin:        coin,
				Direction:   dStr,
				Status:      status,
				OpenTimeMs:  openMs,
				CloseTimeMs: closeMs,
				PeakSize:    FormatScaled18(peakUnits),
				AvgEntryPx:  vwap(entryNot, entrySz),
				AvgExitPx:   vwap(exitNot, exitSz),
				RealizedPnL: FormatScaled18(realizedPnL),
				TotalFees:   FormatScaled18(totalFees),
				FillCount:   fillCount,
			})
			active = false
			posUnits = new(big.Int)
			peakUnits = new(big.Int)
			entryNot = new(big.Int)
			entrySz = new(big.Int)
			exitNot = new(big.Int)
			exitSz = new(big.Int)
			realizedPnL = new(big.Int)
			totalFees = new(big.Int)
			fillCount = 0
		}

		for _, f := range list {
			sz, err := ParseScaled18(f.Sz)
			if err != nil || sz.Sign() <= 0 {
				continue
			}
			px, err := ParseScaled18(f.Px)
			if err != nil {
				continue
			}
			pnl, _ := ParseScaled18(f.ClosedPnl)
			fee, _ := ParseScaled18(f.Fee)
			isBuy := f.Side == "B" || strings.EqualFold(f.Side, "buy")
			fSign := -1
			if isBuy {
				fSign = 1
			}

			if !active {
				active = true
				dir = fSign
				openMs = f.Time
			}
			lastMs = f.Time
			fillCount++
			realizedPnL.Add(realizedPnL, pnl)
			totalFees.Add(totalFees, fee)

			if fSign == dir {
				posUnits.Add(posUnits, sz)
				if posUnits.Cmp(peakUnits) > 0 {
					peakUnits.Set(posUnits)
				}
				entryNot.Add(entryNot, new(big.Int).Mul(px, sz))
				entrySz.Add(entrySz, sz)
			} else {
				closing := new(big.Int).Set(sz)
				if closing.Cmp(posUnits) > 0 {
					closing.Set(posUnits)
				}
				exitNot.Add(exitNot, new(big.Int).Mul(px, closing))
				exitSz.Add(exitSz, closing)
				rem := new(big.Int).Sub(sz, closing)
				posUnits.Sub(posUnits, closing)
				if posUnits.Sign() == 0 {
					flush("closed")
					if rem.Sign() > 0 {
						active = true
						dir = fSign
						openMs = f.Time
						lastMs = f.Time
						fillCount = 1
						posUnits.Set(rem)
						peakUnits.Set(rem)
						entryNot.Add(entryNot, new(big.Int).Mul(px, rem))
						entrySz.Add(entrySz, rem)
					}
				}
			}
		}
		flush("open")
	}
	sort.Slice(out, func(i, j int) bool { return out[i].OpenTimeMs > out[j].OpenTimeMs })
	return out, nil
}

// FormatCyclesCSV renders reconstructed cycles into RFC-4180 CSV text.
func FormatCyclesCSV(cycles []Cycle) (string, error) {
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	_ = w.Write([]string{"coin", "direction", "status", "open_time_ms", "close_time_ms", "peak_size", "avg_entry_px", "avg_exit_px", "realized_pnl", "total_fees", "fill_count"})
	for _, c := range cycles {
		closeStr := ""
		if c.CloseTimeMs > 0 {
			closeStr = strconv.FormatInt(c.CloseTimeMs, 10)
		}
		if err := w.Write([]string{
			c.Coin, c.Direction, c.Status,
			strconv.FormatInt(c.OpenTimeMs, 10), closeStr,
			c.PeakSize, c.AvgEntryPx, c.AvgExitPx, c.RealizedPnL, c.TotalFees,
			strconv.Itoa(c.FillCount),
		}); err != nil {
			return "", err
		}
	}
	w.Flush()
	return buf.String(), w.Error()
}
