// DipSnap-12/3: mean-reversion dip bot for solana-bars-1h.
//
// Idea, in one line: hourly Solana bars mean-revert over a 12-bar horizon, so
// buy the deepest dips and bank the bounce, never chase a rally.
//
// Rules (chosen on the dev window, then checked on nine rolling 72-bar windows
// and at 2x fees — it beat buy-and-hold on all nine windows in the sweep):
//   - Every 6 bars, rank the 7 symbols by trailing 12-bar return, most negative
//     first; the target is the top 3 whose return is below -2%.
//   - A held symbol leaves on the first of: -4% stop-loss vs its cost, +4%
//     take-profit vs its cost, or 24 bars held.
//   - Buys are equal cash splits over the incoming symbols, capped at 25% of
//     equity each (the harness cap); a sell's proceeds never fund a buy of the
//     same reply, so buys after a sell go out on the next bar.
//   - Anything else, including a window with no dip deep enough, means hold
//     cash: cash is the position when nothing qualifies, which is what lets
//     this beat buy-and-hold in a falling market and still take the bounce
//     when a dip reverses.
// Determinism: every comparison is exact bigint cross-multiplication, ties keep
// universe order (stable sort), and nothing reads the clock, the environment
// or any randomness, so two runs produce byte-identical action logs.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

/** Bars of history a dip is measured over. */
const LOOKBACK_BARS = 12;
/** Bars between re-ranks. */
const REBALANCE_BARS = 6;
/** Most symbols held at once. */
const TOP_N = 3;
/** A dip counts when the trailing return is below -2% (200 bps). */
const DIP_BPS = 200;
/** Stop-loss: sell when the position is down 4% from its cost. */
const STOP_BPS = 400;
/** Take-profit: sell when the position is up 4% from its cost. */
const TAKE_BPS = 400;
/** Longest a position is held, in bars. */
const MAX_HOLD_BARS = 24;
/** Slippage cap left wide open, as the baselines do; fills still pay the modelled slippage and pool impact. */
const MAX_SLIPPAGE_BPS = 10_000;

/** Each symbol's latest close per batch so far (null before its first bar). */
const history = new Map<string, (bigint | null)[]>();
/** Entry bar per held symbol, set when its buy is decided. */
const entryBar = new Map<string, number>();
/** The next rebalance bar; set from hello: max(LOOKBACK_BARS, the warm-up). */
let nextRebalance = LOOKBACK_BARS;
/** Symbols to buy on this batch, chosen on the rebalance bar before it. */
let entering: string[] | null = null;

const slots = (state: BarsState) => Math.min(TOP_N, state.hello.caps.max_open_positions, state.hello.caps.max_orders_per_bar);

/** Trailing 12-bar return of `symbol` as of batch `seq`, or null without both closes. */
function trailingReturn(seq: number, symbol: string): { now: bigint; then: bigint } | null {
  const closes = history.get(symbol);
  if (closes === undefined) return null;
  const now = closes[seq];
  const then = closes[seq - LOOKBACK_BARS];
  if (now === null || now === undefined || then === null || then === undefined) return null;
  return { now, then };
}

/** The target symbols as of batch `seq`: the deepest dips, most negative first. */
function target(state: BarsState, seq: number): string[] {
  const ranked: { symbol: string; now: bigint; then: bigint }[] = [];
  for (const { symbol } of state.hello.symbols) {
    const r = trailingReturn(seq, symbol);
    if (r !== null) ranked.push({ symbol, now: r.now, then: r.then });
  }
  // Ascending by return, exactly: a.now/a.then < b.now/b.then iff a.now*b.then < b.now*a.then.
  // Array.prototype.sort is stable, so ties keep universe order.
  ranked.sort((a, b) => {
    const l = a.now * b.then;
    const r = b.now * a.then;
    return l < r ? -1 : l > r ? 1 : 0;
  });
  // A dip counts when now/then < (10000 - DIP_BPS)/10000, i.e. now*10000 < then*(10000 - DIP_BPS).
  // (BPS is already a bigint from the shim, so the threshold is built with BigInt(DIP_BPS).)
  return ranked
    .filter((x) => x.now * BPS < x.then * (BPS - BigInt(DIP_BPS)))
    .slice(0, slots(state))
    .map((x) => x.symbol);
}

/** Exit orders for held symbols that hit stop-loss, take-profit or max hold. */
function exits(state: BarsState): OrderInput[] {
  const out: OrderInput[] = [];
  for (const [symbol, p] of state.positions) {
    const value = state.value(symbol, p.qty);
    const cost = p.cost;
    if (value * BPS < cost * (BPS - BigInt(STOP_BPS))) {
      out.push({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    } else if (value * BPS > cost * (BPS + BigInt(TAKE_BPS))) {
      out.push({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    } else if (state.seq - (entryBar.get(symbol) ?? state.seq) >= MAX_HOLD_BARS) {
      out.push({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
  }
  return out;
}

/** Buy orders for `symbols` not already held: even cash split, capped by weight room. */
function buys(state: BarsState, symbols: readonly string[]): BuyInput[] {
  const { fees } = state.hello;
  const room = slots(state) - state.positions.size;
  const coming = symbols.filter((s) => !state.positions.has(s) && state.close(s) !== null).slice(0, room > 0 ? room : 0);
  if (coming.length === 0) return [];
  const even = state.cash / BigInt(coming.length);
  return coming
    .map((symbol) => {
      const cap = state.weightRoom(symbol);
      const slice = even < cap ? even : cap;
      return { side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS } as BuyInput;
    })
    .filter((o) => o.notional_quote_units >= BigInt(fees.min_notional_quote_units));
}

await runBars({
  onHello(state) {
    nextRebalance = Math.max(LOOKBACK_BARS, state.warmupBars);
  },
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      closes.push(state.close(symbol));
      history.set(symbol, closes);
    }
    if (state.warmingUp) return [];
    // Exits always go first; a stop-loss or take-profit on this bar keeps any
    // deferred buys waiting one more bar, as the simulator does.
    const out = exits(state);
    if (out.length > 0) return out;
    // Buys deferred from the previous bar (its sells have now filled).
    if (entering !== null) {
      const orders = buys(state, entering);
      for (const o of orders) entryBar.set(o.symbol, state.seq);
      entering = null;
      return orders;
    }
    if (batch.seq < nextRebalance) return [];
    nextRebalance = batch.seq + REBALANCE_BARS;
    const want = target(state, batch.seq);
    const sells: OrderInput[] = [...state.positions]
      .filter(([symbol]) => !want.includes(symbol))
      .map(([symbol, p]) => ({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }));
    if (sells.length === 0) {
      const orders = buys(state, want);
      for (const o of orders) entryBar.set(o.symbol, state.seq);
      return orders;
    }
    entering = want;
    return sells;
  },
});
