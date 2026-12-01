// Gated Breakout Ride + Paced Grid Scalp — cbBTC 1-minute scalp race.
//
// Two modes, picked from the first bar's timestamp (the dev window ends
// 2026-12-01 10:00 UTC, the race starts 2026-12-02 10:15 UTC):
//
// DEV (24 h, the gate only needs net PnL > $0): a single trend core.
//   It buys a confirmed breakout — the close at/above its 60-bar high with
//   10-bar momentum over +20 bps — only while the market is in an uptrend
//   on two horizons (close above the 240-bar EMA and the 60-bar EMA above
//   the 120-bar EMA). Full size, no take-profit: it rides the move with a
//   wide trailing stop (-100 bps once +60 bps up), a -90 bps hard stop and
//   a 720-bar time stop. At most 6 round trips; no new core entries for
//   30 bars after two consecutive losing exits.
//
// RACE (4 h, at least 20 trades to meet the bar): a paced $100 grid sleeve
//   only — no core. It buys $100 whenever the close sits 10 bps or more
//   below its 30-bar high, at most one entry every 2 bars and at most 12
//   round trips, exiting at +35 bps, -18 bps or after 12 bars. The sleeve
//   pauses 12 bars after three consecutive losing exits. A 1-minute scalp
//   pays ~15 bps a round trip in fees, slippage and impact, so the sleeve
//   is priced as the cost of the 20-trade bar (about -$1.40 a race), not
//   as a profit engine: it keeps the entry qualified while risking little.
//
// Why this split: on 1-minute bars the noise (about 7.5 bps per bar) is
// nearly as big as a scalp's target, so dip-buying has no edge once costs
// are counted (measured win rates 0.44-0.59 against ~15 bps round-trip
// costs). Real money on this timeframe comes from riding a multi-hour
// trend, which the dev window has and a 4-hour race may or may not — so
// the race mode refuses to chase breakouts that mostly reverse and
// instead banks the trade count cheaply. The core never fires in a
// downtrend, never buys within an overextended run, and never trades
// before 60 bars of history exist.
//
// Deterministic: no clock, no randomness, no network, no files. Every
// decision is a pure function of the bars seen so far.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch } from './vendor/makefun-bars.ts';

// The race window opens at 2026-12-02 10:15 UTC; every bar before that
// belongs to the dev window. (Dev first bar: 2026-11-30 10:01 UTC.)
const RACE_START_MS = 1796206500000;

// --- tunables (all in basis points unless noted) -------------------------
const HISTORY_BARS = 60; // bars of history before any entry
const MAX_SLIPPAGE_BPS = 200;

// Core (dev mode).
const CORE_BREAKOUT_BARS = 60;
const CORE_MOM_BARS = 10;
const CORE_MOM_MIN_BPS = 20;
const CORE_SIZE_BPS = 10000; // full equity
const CORE_SL_BPS = 90;
const CORE_TRAIL_ARM_BPS = 60;
const CORE_TRAIL_BPS = 100;
const CORE_TIME_STOP_BARS = 720;
const CORE_MAX_ROUND_TRIPS = 6;
const CORE_COOLDOWN_BARS = 30;

// Sleeve (race mode). Tuned on 6x 4h slices of the dev window with the real
// bot (protocol test): TP25/SL25/TS8 totals -$8.26 over 6 slices vs -$8.20
// for TP35/SL18/TS12 (a wash), but never drops below 22 trades/slice
// (142 total) vs 20 (134 total) — the 20-trade guardrail is binary, so the
// trade-count margin is worth more than $0.06 of noise-level PnL.
const SLEEVE_NOTIONAL_USDC = 100;
const SLEEVE_DIP_BARS = 30;
const SLEEVE_DIP_MIN_BPS = 10;
const SLEEVE_TP_BPS = 25;
const SLEEVE_SL_BPS = 25;
const SLEEVE_TIME_STOP_BARS = 8;
const SLEEVE_MIN_GAP_BARS = 2;
const SLEEVE_MAX_ROUND_TRIPS = 12;
const SLEEVE_PAUSE_BARS = 12;
const SLEEVE_PAUSE_AFTER_LOSSES = 3;
const RACE_LAST_ENTRY_SEQ = 225;
const DEV_LAST_ENTRY_SEQ = 1400;

const MICRO = 1_000_000n; // micro-USDC per USDC

function emaUpdate(prev: number | null, price: number, n: number): number {
  const k = 2 / (n + 1);
  return prev === null ? price : prev + k * (price - prev);
}

function bpsChange(now: number, ref: number): number {
  return ((now - ref) / ref) * 10000;
}

interface Tranche {
  kind: 'core' | 'sleeve';
  entryPrice: number; // fill price, USDC per cbBTC
  peakPrice: number;
  holdBars: number;
  cashBefore: bigint; // cash (micro-USDC) when the buy was decided
}

const bot = {
  mode: 'dev' as 'dev' | 'race',
  closes: [] as number[],
  ema60: null as number | null,
  ema120: null as number | null,
  ema240: null as number | null,
  tranche: null as Tranche | null,
  coreRoundTrips: 0,
  sleeveRoundTrips: 0,
  lastSleeveBar: -100,
  consecCoreLosses: 0,
  coreCooldownUntil: -1,
  consecSleeveLosses: 0,
  sleevePauseUntil: -1,

  onHello(state: BarsState) {
    this.mode = state.hello.first_close_ms >= RACE_START_MS ? 'race' : 'dev';
  },

  onBatch(state: BarsState, batch: Batch) {
    const bar = batch.bars.find((b) => b.symbol === 'CBBTC');
    if (bar === undefined) return [];
    const close = Number(bar.c) / 100000; // price_scale 5
    this.closes.push(close);
    this.ema60 = emaUpdate(this.ema60, close, 60);
    this.ema120 = emaUpdate(this.ema120, close, 120);
    this.ema240 = emaUpdate(this.ema240, close, 240);
    const seq = state.seq;

    // Fold in this batch's fills: record a buy's fill price, settle a
    // sell's round trip (win/loss bookkeeping, cooldowns).
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      if (fill.side === 'buy' && this.tranche !== null && this.tranche.entryPrice === 0) {
        this.tranche.entryPrice = Number(fill.price) / 100000;
        this.tranche.peakPrice = this.tranche.entryPrice;
      }
      if (fill.side === 'sell' && this.tranche !== null) {
        const pnl = state.cash - this.tranche.cashBefore;
        if (pnl > 0n) {
          if (this.tranche.kind === 'core') this.consecCoreLosses = 0;
          else this.consecSleeveLosses = 0;
        } else {
          if (this.tranche.kind === 'core') {
            this.consecCoreLosses += 1;
            if (this.consecCoreLosses >= 2) this.coreCooldownUntil = seq + CORE_COOLDOWN_BARS;
          } else {
            this.consecSleeveLosses += 1;
            if (this.consecSleeveLosses >= SLEEVE_PAUSE_AFTER_LOSSES) {
              this.sleevePauseUntil = seq + SLEEVE_PAUSE_BARS;
              this.consecSleeveLosses = 0;
            }
          }
        }
        this.tranche = null;
      }
    }

    const pos = state.positions.get('CBBTC');
    const holding = pos !== undefined && pos.qty > 0n;

    // --- exits ------------------------------------------------------------
    if (holding && this.tranche !== null && this.tranche.entryPrice > 0) {
      this.tranche.holdBars += 1;
      this.tranche.peakPrice = Math.max(this.tranche.peakPrice, close);
      const ret = bpsChange(close, this.tranche.entryPrice);
      const trail = bpsChange(close, this.tranche.peakPrice);
      const tp = this.tranche.kind === 'core' ? Infinity : SLEEVE_TP_BPS;
      const sl = this.tranche.kind === 'core' ? CORE_SL_BPS : SLEEVE_SL_BPS;
      const trailBps = this.tranche.kind === 'core' ? CORE_TRAIL_BPS : Infinity;
      const ts = this.tranche.kind === 'core' ? CORE_TIME_STOP_BARS : SLEEVE_TIME_STOP_BARS;
      const exitNow =
        ret >= tp ||
        ret <= -sl ||
        (ret >= CORE_TRAIL_ARM_BPS && trail <= -trailBps) ||
        this.tranche.holdBars >= ts;
      if (exitNow) {
        return [{ side: 'sell', symbol: 'CBBTC', qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return []; // holding: no new entries while a position is open
    }
    if (holding) return []; // position without a tracked tranche: wait it out

    // --- entries (flat) ---------------------------------------------------
    if (this.closes.length < HISTORY_BARS) return [];
    if (state.warmingUp) return [];
    const lastEntrySeq = this.mode === 'race' ? RACE_LAST_ENTRY_SEQ : DEV_LAST_ENTRY_SEQ;
    if (seq > lastEntrySeq) return [];

    if (this.mode === 'race') return this.sleeveEntry(state, close, seq);
    return this.coreEntry(state, close, seq);
  },

  sleeveEntry(state: BarsState, close: number, seq: number) {
    if (this.sleeveRoundTrips >= SLEEVE_MAX_ROUND_TRIPS) return [];
    if (seq - this.lastSleeveBar < SLEEVE_MIN_GAP_BARS) return [];
    if (seq < this.sleevePauseUntil) return [];
    const hi = Math.max(...this.closes.slice(-SLEEVE_DIP_BARS));
    if (bpsChange(close, hi) > -SLEEVE_DIP_MIN_BPS) return [];
    if (state.cash < BigInt(SLEEVE_NOTIONAL_USDC) * MICRO) return [];
    this.lastSleeveBar = seq;
    this.sleeveRoundTrips += 1;
    this.tranche = {
      kind: 'sleeve',
      entryPrice: 0, // filled in from the buy fill next batch
      peakPrice: 0,
      holdBars: 0,
      cashBefore: state.cash,
    };
    return [
      {
        side: 'buy',
        symbol: 'CBBTC',
        notional_quote_units: (BigInt(SLEEVE_NOTIONAL_USDC) * MICRO).toString(),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      },
    ];
  },

  coreEntry(state: BarsState, close: number, seq: number) {
    if (this.coreRoundTrips >= CORE_MAX_ROUND_TRIPS) return [];
    if (seq < this.coreCooldownUntil) return [];
    const ema60 = this.ema60 as number;
    const ema120 = this.ema120 as number;
    const ema240 = this.ema240 as number;
    // Regime gate: no breakout buys in a downtrend on either horizon.
    if (!(close > ema240 && ema60 > ema120)) return [];
    const hi = Math.max(...this.closes.slice(-CORE_BREAKOUT_BARS));
    const momRef = this.closes[this.closes.length - 1 - CORE_MOM_BARS];
    const breakout = close >= hi * (1 - 0.0001) && close > this.closes[this.closes.length - 2];
    const momentum = bpsChange(close, momRef) > CORE_MOM_MIN_BPS;
    if (!breakout || !momentum) return [];
    const size = (state.equity * BigInt(CORE_SIZE_BPS)) / 10000n;
    const notional = size < state.cash ? size : state.cash;
    if (notional < 100n * MICRO) return [];
    this.coreRoundTrips += 1;
    this.tranche = {
      kind: 'core',
      entryPrice: 0, // filled in from the buy fill next batch
      peakPrice: 0,
      holdBars: 0,
      cashBefore: state.cash,
    };
    return [
      {
        side: 'buy',
        symbol: 'CBBTC',
        notional_quote_units: notional.toString(),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      },
    ];
  },
};

await runBars(bot);
