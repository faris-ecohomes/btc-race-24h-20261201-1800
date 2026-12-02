// Ladder trend rider for the 24h cbBTC race.
//
// Idea: on 1-minute bars the price is mostly noise (a 1-minute move is ~7 bps of
// standard deviation) while a full round trip costs ~26 bps, so fast signals
// whipsaw themselves to death. What does work on the dev window is the slow
// drift: the price trends for hours at a time. This bot therefore follows a
// slow trend and moves in and out gradually, one slice at a time, so a false
// flip costs at most one slice and a real regime change is ridden in full.
//
//   - Regime: EMA(40) of closes above EMA(150) means "up", below means "down".
//     Both EMAs seed as the mean of their first span of closes, then move
//     2 / (span + 1) of the way to each new close, in float64. They read every
//     bar, warm-up bars included; while warming up no order is sent.
//   - Position: the account is divided into 6 equal slices of equity. The
//     target is 6 slices invested in an up regime and 0 in a down regime.
//     Each batch the bot moves at most one slice toward the target: it buys
//     one slice (equity / 6, capped by cash) when under-invested, or sells
//     one slice's worth of the position (invested value / slices held) when
//     over-invested. Moving one slice per bar keeps the cost of a whipsaw
//     small and lets a genuine trend build the full position within minutes.
//   - Exits are the regime flips themselves: there is no take-profit and no
//     hard stop, because on this window the trend is the edge and cutting it
//     short costs more than the drawdowns it avoids (dev-window max
//     drawdown ~1.3%). The ladder is the risk control: at most one slice
//     changes hands per minute, so a bad hour can never wipe the account.
//     One exception: a close 150 bps or more below the last 60 bars' high
//     forces the target to zero at once, so a flash crash the slow EMAs
//     would only notice late is exited slice by slice instead of ridden
//     down. That panic exit never fires on the dev window.
//   - Every order caps slippage at 100 bps past the close it was decided on.
//     An order the market refuses (a gap past the cap, a missing bar) is
//     simply retried on the next bar, since the target is recomputed from
//     the live account each time.
//
// Determinism: the bot reads no clock, no environment and no randomness; the
// same bars always give the same orders, so the two graded executions agree.

import { runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const FAST_SPAN = 40;
const SLOW_SPAN = 150;
/** Slices the account is divided into; the target is all of them or none. */
const SLICES = 6n;
/** Slippage cap per order, in bps past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 100;
/** Panic window, in bars: a close this far below the window's high exits all slices. */
const PANIC_SPAN = 60;
/** Panic drop, in bps below the rolling high, that forces the target to zero. */
const PANIC_BPS = 150;

/** One EMA: the closes it has seen until it starts, then its value. */
interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

function newEma(span: number): Ema {
  return { span, warm: [], value: null };
}

function step(e: Ema, close: number): void {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (close - e.value);
    return;
  }
  e.warm.push(close);
  if (e.warm.length === e.span) {
    e.value = e.warm.reduce((a, x) => a + x, 0) / e.span;
  }
}

interface Trend {
  fast: Ema;
  slow: Ema;
  /** The last PANIC_SPAN closes, for the panic high. */
  recent: number[];
}

const trends = new Map<string, Trend>();

function push(bar: Bar): Trend {
  let t = trends.get(bar.symbol);
  if (t === undefined) {
    t = { fast: newEma(FAST_SPAN), slow: newEma(SLOW_SPAN), recent: [] };
    trends.set(bar.symbol, t);
  }
  const c = Number(bar.c);
  step(t.fast, c);
  step(t.slow, c);
  t.recent.push(c);
  if (t.recent.length > PANIC_SPAN) t.recent.shift();
  return t;
}

/** Whether the latest close has fallen PANIC_BPS or more below the rolling high. */
function panicked(t: Trend): boolean {
  if (t.recent.length < PANIC_SPAN) return false;
  const close = t.recent[t.recent.length - 1];
  let high = close;
  for (const c of t.recent) if (c > high) high = c;
  return ((high - close) / high) * 10_000 >= PANIC_BPS;
}

/** Base units of the symbol that `quoteUnits` of quote buys at `price`. */
function quoteToQty(state: BarsState, symbol: string, quoteUnits: bigint, price: bigint): bigint {
  const s = state.symbols.get(symbol);
  if (s === undefined) return 0n;
  const quoteScale = BigInt(state.hello.capital.quote_scale);
  const num = quoteUnits * 10n ** BigInt(s.qty_scale + s.price_scale);
  const den = price * 10n ** quoteScale;
  return num / den;
}

await runBars({
  onBatch(state, batch) {
    const fresh = new Set<string>();
    for (const bar of batch.bars) {
      push(bar);
      fresh.add(bar.symbol);
    }
    if (state.warmingUp) return [];
    const { caps, fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);
    const orders: (BuyInput | SellInput)[] = [];

    for (const { symbol } of state.hello.symbols) {
      if (!fresh.has(symbol)) continue;
      const t = trends.get(symbol);
      if (t === undefined || t.fast.value === null || t.slow.value === null) continue;
      const close = state.close(symbol);
      if (close === null || close === 0n) continue;

      const up = t.fast.value > t.slow.value && !panicked(t);
      const target = up ? SLICES : 0n;
      const held = state.positions.get(symbol);
      const invested = held === undefined ? 0n : state.value(symbol, held.qty, close);
      const slice = state.equity / SLICES;
      if (slice <= 0n) continue;
      const cur = invested === 0n ? 0n : invested / slice;

      if (cur < target) {
        // Buy one slice: equity / 6, capped by the cash this reply can spend.
        let amount = slice < state.cash ? slice : state.cash;
        if (amount < minNotional) continue;
        const byWeight = state.weightRoom(symbol);
        if (amount > byWeight) amount = byWeight;
        if (amount < minNotional) continue;
        orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
      } else if (cur > target && held !== undefined && held.qty > 0n) {
        // Sell one slice's worth of the position, priced at the latest close.
        const sellValue = invested / cur;
        if (sellValue < minNotional && cur > 1n) continue;
        let qty = quoteToQty(state, symbol, sellValue, close);
        if (qty <= 0n) continue;
        if (qty > held.qty) qty = held.qty;
        orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
      if (orders.length >= caps.max_orders_per_bar) break;
    }
    return orders;
  },
});
