/**
 * Reconstruct flat-to-flat perpetual position cycles from Hyperliquid public `userFills`
 * using exact BigInt fixed-point decimal math, and format clean RFC-4180 CSV output.
 *
 * Live interactive tracker: https://holdwins.com/en/hyperliquid-tracker/
 */

const SCALE = 10n ** 18n;
const abs = (n) => (n < 0n ? -n : n);
const sign = (n) => (n > 0n ? 1 : n < 0n ? -1 : 0);

/** Parse a decimal string/number into scaled 18-decimal BigInt units. */
export function parseDecimal(input) {
  const str = String(input ?? '0').trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(str)) throw new Error(`Invalid decimal: ${input}`);
  const neg = str.startsWith('-');
  const clean = neg ? str.slice(1) : str;
  const [whole, frac = ''] = clean.split('.');
  const padded = (frac + '0'.repeat(18)).slice(0, 18);
  const units = BigInt(whole) * SCALE + BigInt(padded);
  return neg ? -units : units;
}

/** Format scaled 18-decimal BigInt units back into an exact decimal string. */
export function formatDecimal(units) {
  const n = abs(units);
  const whole = n / SCALE;
  const frac = String(n % SCALE).padStart(18, '0').replace(/0+$/, '');
  return `${units < 0n ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
}

function vwapString(notionalUnits, sizeUnits) {
  if (sizeUnits <= 0n) return '';
  return formatDecimal((notionalUnits * SCALE) / sizeUnits);
}

/** Skip spot fills (`@index` or `PURR/USDC`); keep native and HIP-3 builder perpetuals. */
export function isPerpFill(fill) {
  const coin = String(fill?.coin ?? '');
  return Boolean(coin) && !coin.startsWith('@') && !coin.includes('/');
}

/**
 * Reconstruct flat-to-flat position cycles per coin from Hyperliquid `userFills`.
 *
 * @param {Array<Object>} rawFills - Array from Hyperliquid `{ type: "userFills", user }`
 * @returns {Array<Object>} Reconstructed position cycles (newest first)
 */
export function groupPositionCycles(rawFills = []) {
  const perpFills = rawFills.filter(isPerpFill);
  const byCoin = new Map();

  for (const f of perpFills) {
    const sideStr = f.side === 'B' || f.side === 'buy' ? 'buy' : 'sell';
    const sz = parseDecimal(f.sz ?? f.size ?? '0');
    const px = parseDecimal(f.px ?? f.price ?? '0');
    if (sz <= 0n) continue;
    const before = f.startPosition !== undefined && f.startPosition !== null
      ? parseDecimal(f.startPosition)
      : null;
    const delta = sideStr === 'buy' ? sz : -sz;
    const after = before === null ? null : before + delta;
    const pnl = parseDecimal(f.closedPnl ?? '0');
    const fee = parseDecimal(f.fee ?? '0');
    const item = {
      coin: f.coin,
      time: Number(f.time ?? 0),
      tid: String(f.tid ?? f.id ?? '0'),
      side: sideStr,
      sz,
      px,
      before,
      after,
      pnl,
      fee,
      feeToken: String(f.feeToken ?? 'USDC'),
    };
    if (!byCoin.has(f.coin)) byCoin.set(f.coin, []);
    byCoin.get(f.coin).push(item);
  }

  const cycles = [];

  for (const [coin, events] of byCoin.entries()) {
    events.sort((a, b) => a.time - b.time || (BigInt(a.tid) < BigInt(b.tid) ? -1 : 1));
    let cur = null;

    const flush = (status = 'closed') => {
      if (!cur) return;
      cycles.push({
        coin: cur.coin,
        side: cur.side,
        status,
        openedAt: cur.openedAt ? new Date(cur.openedAt).toISOString() : '',
        closedAt: cur.closedAt ? new Date(cur.closedAt).toISOString() : '',
        openedSize: cur.openingKnown ? formatDecimal(cur.openedSz) : '',
        closedSize: formatDecimal(cur.closedSz),
        remainingSize: formatDecimal(abs(cur.pos)),
        avgEntryPx: cur.openingKnown ? vwapString(cur.entryNotional, cur.openedSz) : '',
        avgExitPx: vwapString(cur.exitNotional, cur.closedSz),
        realizedPnl: formatDecimal(cur.pnl),
        fees: formatDecimal(cur.fees),
        feeToken: cur.feeToken,
        fillsCount: cur.fills,
        complete: cur.openingKnown && status === 'closed',
      });
      cur = null;
    };

    const openCycle = (ev, side, known, openSz) => {
      cur = {
        coin,
        side,
        openedAt: known ? ev.time : null,
        closedAt: null,
        openingKnown: known,
        openedSz: openSz,
        closedSz: 0n,
        entryNotional: (openSz * ev.px) / SCALE,
        exitNotional: 0n,
        pnl: 0n,
        fees: 0n,
        feeToken: ev.feeToken,
        pos: side === 'long' ? openSz : -openSz,
        fills: 1,
      };
    };

    for (const ev of events) {
      if (ev.before === null) continue;
      if (!cur) {
        if (ev.before === 0n) {
          const newSide = ev.after > 0n ? 'long' : 'short';
          openCycle(ev, newSide, true, abs(ev.after));
          cur.pnl += ev.pnl;
          cur.fees += ev.fee;
        } else {
          // Window started mid-position
          const initSide = ev.before > 0n ? 'long' : 'short';
          cur = {
            coin,
            side: initSide,
            openedAt: null,
            closedAt: null,
            openingKnown: false,
            openedSz: 0n,
            closedSz: 0n,
            entryNotional: 0n,
            exitNotional: 0n,
            pnl: 0n,
            fees: 0n,
            feeToken: ev.feeToken,
            pos: ev.before,
            fills: 0,
          };
        }
        if (ev.before === 0n) continue;
      }

      const prevSign = sign(cur.pos);
      const nextSign = sign(ev.after);
      cur.fills += 1;

      if (nextSign === prevSign) {
        // Increasing or partially reducing same-side position
        if (abs(ev.after) > abs(cur.pos)) {
          const added = abs(ev.after) - abs(cur.pos);
          cur.openedSz += added;
          cur.entryNotional += (added * ev.px) / SCALE;
        } else {
          const closed = abs(cur.pos) - abs(ev.after);
          cur.closedSz += closed;
          cur.exitNotional += (closed * ev.px) / SCALE;
        }
        cur.pnl += ev.pnl;
        cur.fees += ev.fee;
        cur.pos = ev.after;
      } else if (ev.after === 0n) {
        // Exact flat close
        const closed = abs(cur.pos);
        cur.closedSz += closed;
        cur.exitNotional += (closed * ev.px) / SCALE;
        cur.pnl += ev.pnl;
        cur.fees += ev.fee;
        cur.pos = 0n;
        cur.closedAt = ev.time;
        flush('closed');
      } else {
        // Single-fill position reversal (e.g. long -> short in one order)
        const closedPart = abs(cur.pos);
        const openedPart = abs(ev.after);
        cur.closedSz += closedPart;
        cur.exitNotional += (closedPart * ev.px) / SCALE;
        cur.pnl += ev.pnl;
        cur.fees += ev.fee;
        cur.pos = 0n;
        cur.closedAt = ev.time;
        flush('closed');

        const revSide = ev.after > 0n ? 'long' : 'short';
        openCycle(ev, revSide, true, openedPart);
      }
    }

    if (cur) {
      flush('open');
    }
  }

  return cycles.sort((a, b) => String(b.closedAt || b.openedAt).localeCompare(String(a.closedAt || a.openedAt)));
}

function csvCell(val) {
  const s = String(val ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Serialize reconstructed position cycles into RFC-4180 CSV text. */
export function cyclesToCsv(cycles) {
  const headers = [
    'coin', 'side', 'status', 'opened_at', 'closed_at',
    'opened_size', 'closed_size', 'remaining_size',
    'avg_entry_px', 'avg_exit_px', 'realized_pnl', 'fees', 'fee_token',
    'fills_count', 'complete',
  ];
  const lines = [headers.join(',')];
  for (const c of cycles) {
    lines.push([
      c.coin, c.side, c.status, c.openedAt, c.closedAt,
      c.openedSize, c.closedSize, c.remainingSize,
      c.avgEntryPx, c.avgExitPx, c.realizedPnl, c.fees, c.feeToken,
      c.fillsCount, c.complete,
    ].map(csvCell).join(','));
  }
  return lines.join('\n') + '\n';
}

/** Fetch public `userFills` for an EVM address from Hyperliquid's official Info endpoint. */
export async function fetchHyperliquidUserFills(address, endpoint = 'https://api.hyperliquid.xyz/info') {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new Error(`Invalid 0x EVM address: ${address}`);
  }
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'userFills', user: address }),
  });
  if (!resp.ok) throw new Error(`Hyperliquid HTTP ${resp.status}`);
  return resp.json();
}
