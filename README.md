# DipSnap-12/3 — Solana 1H Bar Paper Sprint (Dec 21)

[![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-1071b92d.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-1071b92d/upinhuy/solana-1h-bar-paper-20261221/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d/leaderboard)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-1071b92d/upinhuy/solana-1h-bar-paper-20261221/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d)

Mean-reversion dip bot for the [Solana 1H Bar Paper Sprint (Dec 21)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d) on make.fun — paper-trading only, no real funds.

## Strategy

Hourly Solana bars mean-revert over a 12-bar horizon, so this bot buys the deepest dips and banks the bounce instead of chasing rallies:

- Every 6 bars it ranks all 7 symbols (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF) by trailing 12-bar return, most negative first, and targets the top 3 whose return is below −2%.
- A held position exits on the first of: −4% stop-loss vs cost, +4% take-profit vs cost, or 24 bars held.
- Buys are equal cash splits over incoming symbols, capped at 25% of equity each; a sell's proceeds never fund a buy of the same reply, so buys after a sell go out on the next bar.
- When no dip is deep enough it holds cash — cash is the position in a falling market, which is what lets it beat buy-and-hold there while still catching the bounce when a dip reverses.

Every comparison is exact bigint arithmetic, ties keep universe order, and the bot reads no clock, environment or randomness, so two runs produce byte-identical action logs, as the harness requires.

## Validation (dev window, `solana-bars-1h-01-dev`, 136 bars)

Swept in a local replay of the kit's dev data, then checked on nine rolling 72-bar windows and at 2× fees:

- Dev window (136 bars): **Net PnL +$272.32, 34 trades, max drawdown 3.4%** (buy-and-hold −$864.77).
- All nine rolling 72-bar windows beat buy-and-hold (margins +$89 to +$1,076); 10–22 trades per window, max drawdown ≤ 3.4% everywhere — inside the ≥8 trades and ≤25% drawdown guardrails with room to spare.
- At 2× fees/slippage it still beats buy-and-hold on every window (dev +$142.57).

The final window (24–27 Dec) is recorded after entries close, so no dev-window number is a promise — the design above is deliberately simple and regime-robust rather than fitted to one stretch of data.

## Files

- `main.ts` — the entrypoint (Node 22 TypeScript, runs as `node main.ts`).
- `vendor/makefun-bars.ts` — the kit's bars-replay shim, byte-identical to `sdk/makefun-bars.ts` in the competition kit.
- `LICENSE` — MIT.

## Referral

Try make.fun: https://make.fun/r/hv9zk8y5
