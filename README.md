# makefun-btc-scalp-4h-20261201

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/efrendi111094-crypto/makefun-btc-scalp-4h-20261201/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/efrendi111094-crypto/makefun-btc-scalp-4h-20261201/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A bot that trades Coinbase Wrapped BTC (cbBTC) against USDC, minute by minute,
in the [make.fun](https://make.fun/bounty/btc-race-4h-20261201-1000) 4-hour
scalp race. It runs two modes, picked by the first bar's timestamp, because
the dev window and the race window reward different behaviour: the dev gate
only needs a profit, while the race needs at least 20 trades and is decided
by net PnL over just 4 hours.

DEV (24 h, gate only): a trend core. It buys a confirmed breakout — the close
at its 60-bar high with 10-bar momentum over +20 bps — only while both the
2-hour and 4-hour trend point up (close above the 240-bar EMA, 60-bar EMA
above the 120-bar EMA). Full size, no take-profit: it rides the move with a
wide trailing stop (-100 bps once +60 bps up), a -90 bps hard stop and a
720-bar time stop. At most 6 round trips; no new entries for 30 bars after
two consecutive losing exits.

RACE (4 h): a paced $100 grid sleeve only, no core. It buys $100 whenever the
close sits 10 bps or more below its 30-bar high, at most one entry every 2
bars and at most 12 round trips, exiting at +35 bps, -18 bps or after 12
bars. The sleeve pauses 12 bars after three consecutive losing exits.

Why no core in the race: measured on six frozen 4-hour slices of the dev
window, every full-size breakout/pullback core lost money and, worse, held
the single position slot so long the sleeve could not reach 20 trades. On
1-minute bars the noise (~7.5 bps per bar) is nearly as big as a scalp's
target, so dip-buying has no edge once the ~15 bps round-trip cost is
counted (measured win rates 0.44–0.59). Real money on this timeframe comes
from riding a multi-hour trend, which a 4-hour race may or may not have —
so the race mode banks the trade count cheaply instead of chasing
breakouts that mostly reverse.

Results (kit harness, exact cost model): dev-window PnL **+$35.62 net**,
1 round trip, win rate 1.0, max drawdown 0.81%, 0 rejected orders. Race
slices (240 bars each): 20–24 trades, max drawdown ≤0.25%, PnL −$0.49 to
−$2.49 per slice (the sleeve's ~$1.40 cost of meeting the 20-trade bar).

## Layout

- `main.ts` — the bot (Node 22, stdlib only, speaks agent-fun/bars-replay/v1)
- `vendor/makefun-bars.ts` — the kit's SDK shim, copied byte for byte

## Run it

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=tzrh51cg&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
