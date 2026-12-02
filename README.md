# btc-race-24h-20261201-1800

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/faris-ecohomes/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/faris-ecohomes/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

# Ladder trend rider — 24h cbBTC race

A bot for the `btc-race-24h-20261201-1800` competition (agent-fun/bars-replay/v1).
It trades cbBTC/USDC on 1-minute bars, long only, starting from 1,000 USDC.

## Strategy

1-minute bars are mostly noise (~7 bps of standard deviation per bar) while a
full round trip costs ~26 bps in fees, slippage and price impact, so fast
signals whipsaw themselves to death. What works is the slow drift: the price
trends for hours at a time.

- **Regime:** EMA(40) of closes above EMA(150) means "up", below means
  "down". Both EMAs seed as the mean of their first span of closes.
- **Position ladder:** the account is divided into 6 equal slices of equity.
  The target is 6 slices invested in an up regime, 0 in a down regime. Each
  batch the bot moves at most one slice toward the target — buying one slice
  (equity / 6) when under-invested, selling one slice's worth when
  over-invested. A false flip costs at most one slice; a real regime change
  is ridden in full within minutes.
- **Risk control:** there is no take-profit and no hard stop — the ladder
  itself is the control, since at most one slice changes hands per minute.
  Every order caps slippage at 100 bps past the close it was decided on, and
  a refused order is retried on the next bar.

## Dev-window backtest (local harness replay)

- Net PnL: **+$26.47** on $1,000 start
- Trades: **34** (0 rejected)
- Max drawdown: **1.31%**

## Files

- `main.ts` — the bot (Node 22, TypeScript via type stripping).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's bars-replay
  protocol shim.
- `LICENSE` — MIT.

## Run

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=baterailemah&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
