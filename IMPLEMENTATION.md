# Polymarket BTC 5-Minute Simulator — Implementation Guide

This document describes **what** the simulator does and **how** it is implemented: data flow, formulas, modules, and design choices.

---

## 1. What We’re Doing

- **Product:** A **round-based simulator** for Polymarket’s **BTC Up/Down in 5 Minutes** binary market.
- **Behavior:** For each 5-minute market round we:
  1. Compute a **fair value** (probability of YES) from order book, trade flow, and BTC signals.
  2. **Decide side:** YES if `p_fair >= 0.5`, else NO.
  3. **Size** the bet by confidence: `size = baseSize * (0.25 + 0.75 * confidence)`.
  4. Use **realistic entry:** best ask + slippage (no mid-price assumption).
  5. When the market **resolves**, we score win/loss and PnL, then move to the next round.

- **Goal:** Continuous participation (one bet every round), realistic pricing, and a **microstructure-based** fair value so we can evaluate strategy performance over time.

---

## 2. High-Level Flow

```
Start
  → Discover current BTC 5m market (Gamma API)
  → Connect Polymarket WS (book + trades) and BTC feed WS
  → Wait for stable book (~5s)
  → startNewRound(client)
        → computeFairValue(book, tradeFlow, ret1m, vol1m)
        → side = p_fair >= 0.5 ? YES : NO
        → size = baseSize * (0.25 + 0.75 * confidence)
        → entryPrice = bestAsk + slippage (YES or NO)
        → Log round_start, store current round
  → On WS event "market_resolved"
        → resolve(winningOutcome) → PnL, win/loss
        → Rotate to next market (resubscribe)
        → Sleep 5s → startNewRound(client) again
  → Display loop: refresh TUI with book, p_fair, stats
  → Periodic (60s): log performance_stats (win rate, PnL, drawdown, loss streak)
```

- **One bet per round:** We only call `startRound` once per market; when it resolves we move to the next market and start the next round. No skip/deadzone: we always bet.

---

## 3. Project Structure

```
src/
├── index.ts                 # Entry, main loop, round trigger, display, shutdown
├── config.ts                # Env-based config (sim, polymarket, btc, strategy, risk, hedge)
├── polymarket/
│   ├── client.ts            # Polymarket WS (book, trades, market_resolved) + TradeFlow
│   ├── orderbook.ts         # L2 book: snapshot/delta, summary with imbalanceTop1/5/10
│   ├── tradeFlow.ts         # Rolling 120s trade flow: (buy - sell) / (buy + sell)
│   ├── types.ts             # BookSummary, WsMessage, Order, etc.
│   └── marketDiscovery.ts   # Gamma API: fetch current BTC 5m market
├── feeds/
│   └── btcFeed.ts           # BTC 1m OHLC (Binance/Kraken), vol1m, ret5m, ret1m
├── strategy/
│   └── fairValue.ts         # computeFairValue (microstructure + vol scaling)
├── sim/
│   ├── roundTracker.ts      # startRound / resolve, PnL, drawdown, loss streak
│   ├── pnlLogger.ts         # Write sim results to JSON
│   └── display.ts           # TUI: market, book, p_fair, current round, stats
└── utils/
    ├── logger.ts            # Pino
    ├── sleep.ts             # Promise sleep
    └── math.ts              # clamp, round, mean, stddev
```

---

## 4. Data Sources and How We Use Them

| Source | What we get | Where used |
|--------|-------------|------------|
| **Polymarket WS** | Book snapshots + `price_change` deltas, `trade` events, `market_resolved` | OrderBook, TradeFlow, round start/resolve, market rotation |
| **Gamma API** | Current BTC 5m market (conditionId, yesTokenId, endDate, question) | Market discovery and resubscribe after resolve |
| **BTC feed (Binance/Kraken)** | 1m OHLC, closes[] | vol1m, ret5m, ret1m for fair value and display |

---

## 5. Fair Value Model (Microstructure-Based)

**File:** `src/strategy/fairValue.ts`

**Inputs:**

- `mid` — Order book mid (YES token): implied probability.
- `imbalanceTop1` — (bidSize − askSize) / (bidSize + askSize) for top 1 level.
- `imbalanceTop10` — Same for top 10 levels.
- `tradeFlow` — From TradeFlow: (buyNotional − sellNotional) / (buyNotional + sellNotional), range [-1, 1].
- `ret1m` — 1-minute log return of BTC (last two closed candles).
- `vol1m` — 1m realized vol (annualized).

**Formula:**

```text
p_base = mid ?? 0.5

p = p_base
  + imbalanceTop1 * 0.05
  + imbalanceTop10 * 0.03
  + tradeFlow * 0.06
  + (-ret1m) * 0.04        # mean reversion: reversion = -ret1m

scale = 1 / (1 + vol1m * 20)
p = 0.5 + (p - 0.5) * scale   # pull toward 0.5 in high vol

p_fair = clamp(p, 0.02, 0.98)
```

- **Order book:** Tighter (Top1) and deeper (Top10) pressure.
- **Trade flow:** Recent buying/selling pressure from matched trades.
- **Short-term reversion:** Positive ret1m → reduce P(UP); negative ret1m → increase P(UP).
- **Volatility:** High vol reduces deviation from 0.5 (scale &lt; 1).

---

## 6. Trade Flow

**File:** `src/polymarket/tradeFlow.ts`

- **Rolling window:** Last **120 seconds** of Polymarket trades.
- **Per trade:** `addTrade(side, price, size, timestampMs)`; notional = price × size.
- **Aggregation:**
  - buyNotional = sum(price × size) for BUY  
  - sellNotional = sum(price × size) for SELL  
- **Output:**  
  `tradeFlow = (buyNotional - sellNotional) / (buyNotional + sellNotional)`  
  clamped to **[-1, 1]**; 0 if no trades.
- **Client:** On each `trade` WS message, client parses and calls `tradeFlow.addTrade(...)`. On `resubscribe` we call `tradeFlow.reset()`.

---

## 7. Order Book and Imbalance

**File:** `src/polymarket/orderbook.ts`

- **Updates:** Full snapshot on `book` event; incremental `price_change` deltas by asset.
- **Summary:** bestBid, bestAsk, mid, spread, and:
  - **imbalanceTop1** — (bidSize − askSize) / (bidSize + askSize) for **top 1** level.
  - **imbalanceTop5** — same for **top 5** (also exposed as legacy `imbalance`).
  - **imbalanceTop10** — same for **top 10**.

All imbalance values are in [-1, 1].

---

## 8. BTC Feed

**File:** `src/feeds/btcFeed.ts`

- **Sources:** Binance or Kraken 1m OHLC (detected from URL).
- **State:** Rolling `closes[]` (last 10 closed candles).
- **Outputs:**
  - **vol1m:** Realized vol from 1m returns, annualized (√variance × √525_600).
  - **ret5m:** Log return over last 5 closes: `log(newest/oldest)`.
  - **ret1m:** Log return over last 2 closes: `log(last/prev)` (for mean reversion).
- **Events:** `tick` (each candle update), `vol` (vol1m, ret5m, ret1m), `fatal` on unrecoverable error.

---

## 9. Round Lifecycle (RoundTracker)

**File:** `src/sim/roundTracker.ts`

### 9.1 Start round

- **Inputs:** market, endDate, book, ret5m, btcPrice, **ret1m, vol1m, tradeFlow**.
- **Fair value:** `computeFairValue(mid, imbalanceTop1, imbalanceTop10, tradeFlow, ret1m, vol1m)`.
- **Decision:**  
  - `p_fair >= 0.5` → **YES**  
  - else → **NO**  
  (no skip; we always bet.)
- **Confidence:** `confidence = |p_fair - 0.5| * 2` (0..1).
- **Size:** `size = baseSize * (0.25 + 0.75 * confidence)`, clamped to `maxPositionUsd`.
- **Entry price (realistic):**
  - Slippage: `slippage = max(0.002, spread * 0.25)`.
  - **YES:** `entryPrice = bestAskYes + slippage`.
  - **NO:** `bestAskNo = 1 - bestBidYes` (binary), then `entryPrice = bestAskNo + slippage`.
  - Entry clamped to [0.01, 0.99].
- **Log:** `round_start` with roundId, p_fair, imbalanceTop1, imbalanceTop10, tradeFlow, ret1m, vol1m, side, confidence, size, bestBid, bestAsk, spread, entryPrice.

### 9.2 Resolve round

- **Trigger:** WS `market_resolved` with winning outcome (YES/UP or NO/DOWN).
- **Win rule:** (side === YES and outcome in YES/UP) or (side === NO and outcome in NO/DOWN).
- **PnL:**
  - shares = betSize / entryPrice  
  - fee = betSize × feeRate  
  - **WIN:** pnl = shares × 1 − betSize − fee  
  - **LOSS:** pnl = −betSize − fee  
- **State:** Update running PnL, max drawdown (peak − current), current/longest loss streak.
- **Log:** `round_resolve` with roundId, p_fair, side, confidence, size, bestBid, bestAsk, spread, entryPrice, result, pnl, runningPnl.

### 9.3 Performance stats (summary)

- totalRounds, bets, wins, losses, winRate  
- totalPnl, avgPnlPerRound, bestRound, worstRound  
- **maxDrawdown** (peak running PnL − current, maximized over time)  
- **longestLossStreak**  
- skipped = 0 (always bet)

---

## 10. Main Entry and Wiring

**File:** `src/index.ts`

- **Config:** RoundTracker gets `betSizeUsd`, `feeRate`, `maxPositionUsd` from config.
- **State:** `vol1m`, `ret5m`, `ret1m`, `latestBook`, `currentMarket`, `btcPrice`.
- **Startup:**
  1. Discover market via `fetchCurrentBtcMarket()`.
  2. Create Polymarket client and BtcFeed; subscribe to `book`, `marketResolved`, `fatal`, and `vol`/`tick`.
  3. Connect both WS; wait 5s for book.
  4. `startNewRound(client)` → first round.
- **Round start:** Only skip if market already expired (`timeLeft < 0`). Pass `ret1m`, `vol1m`, `client.getTradeFlow()` into `tracker.startRound(...)`.
- **On resolve:** `tracker.resolve(winningOutcome, btcPrice)` → `rotateToNextMarket(client)` → sleep 5s → `startNewRound(client)`.
- **Display:** Every `displayRefreshMs`, compute `pFair` with `computeFairValue(latestBook, client.getTradeFlow(), ret1m, vol1m)` and render TUI.
- **Periodic:** Every 60s log `performance_stats` (totalRounds, wins, losses, winRate, totalPnl, avgPnlPerRound, maxDrawdown, longestLossStreak).
- **Shutdown:** SIGINT/SIGTERM → flush PnL, print final summary (including max drawdown and longest loss streak), exit.

---

## 11. Configuration (Env)

**File:** `src/config.ts`

- **Sim:** `SIM_MODE`, `DISPLAY_REFRESH_MS`, `SIM_BET_SIZE` (fallback `ORDER_SIZE_USD`), `SIM_FEE_RATE`.
- **Polymarket:** `POLYMARKET_WS_URL`, `POLYMARKET_REST_URL`, `MARKET_ID`, `ASSET_ID`, keys, `CHAIN_ID`.
- **BTC:** `BTC_FEED_WS_URL` (Binance default).
- **Strategy:** `ORDER_SIZE_USD`, `MAX_POSITION_USD`, `MAX_GROSS_USD`, `EDGE_BPS`, `REQUOTE_MS`, `TP_BPS`.
- **Risk:** `VOL_PAUSE_THRESHOLD`, `SPREAD_PAUSE_THRESHOLD`, `MAX_CONSECUTIVE_ERRORS`, `MAX_OPEN_ORDERS`.
- **Hedge:** `HEDGE_ENABLED`, `HEDGE_EXCHANGE`, `HEDGE_API_KEY`, `HEDGE_API_SECRET`.

Market/asset are auto-discovered if not set; sim uses `betSizeUsd` and `maxPositionUsd` for sizing and cap.

---

## 12. Logging

- **Round start:** `event: 'round_start'` + roundId, p_fair, imbalanceTop1, imbalanceTop10, tradeFlow, ret1m, vol1m, side, confidence, size, bestBid, bestAsk, spread, entryPrice.
- **Round resolve:** `event: 'round_resolve'` + same identifiers + result, pnl, runningPnl.
- **Performance:** `event: 'performance_stats'` every 60s with aggregate stats and maxDrawdown, longestLossStreak.
- All via Pino (structured JSON in prod, pretty in dev).

---

## 13. Output and Persistence

- **TUI:** `sim/display.ts` — market, expiry, book, p_fair, vol/ret, current round, results summary, recent rounds, max drawdown, loss streak, path to results file.
- **JSON:** `sim/pnlLogger.ts` — after each round start/resolve, writes `sim_results_<timestamp>.json` with full summary and rounds (for analysis/backtest).

---

## 14. Safety and Constraints

- **p_fair:** Clamped to [0.02, 0.98] in fair value; [0.01, 0.99] in round start.
- **Size:** Capped by `maxPositionUsd`; minimum effective size from confidence (25% of base).
- **Entry:** Clamped to [0.01, 0.99].
- **No ML:** Fair value is a fixed formula (weights and vol scaling only).
- **One bet per round:** Single `currentRound`; new round only after resolve and market rotation.

---

## 15. Summary Table

| Component | Responsibility |
|-----------|----------------|
| **TradeFlow** | 120s rolling buy/sell notional → tradeFlow in [-1, 1]. |
| **OrderBook** | L2 book + imbalanceTop1/Top5/Top10. |
| **BtcFeed** | 1m OHLC → vol1m, ret5m, ret1m. |
| **computeFairValue** | mid + book pressure + trade flow + mean reversion + vol scale → p_fair. |
| **RoundTracker** | startRound (decision, size, entry) → resolve (PnL, drawdown, streak) → summary. |
| **index** | Discovery, WS wiring, startNewRound(client), display, periodic stats, shutdown. |

This is the full implementation picture: what we do (continuous, one-bet-per-round simulation with a microstructure fair value) and how we do it (data sources, formulas, and module roles).
