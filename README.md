# Polymarket Market-Making Bot

A production-grade TypeScript skeleton for market-making the **BTC Up/Down in 5 Minutes** binary market on Polymarket's CLOB.

> ⚠️ **Disclaimer**: This bot does not guarantee profits. Market-making in binary prediction markets carries significant risk. Fees, spread costs, adverse selection, and inventory risk can all lead to losses. Tune all parameters carefully and paper-trade before using real funds.

---

## Architecture

```
src/
├── config.ts              # Typed env config
├── index.ts               # Main loop + bot orchestration
├── polymarket/
│   ├── client.ts          # WS + REST client (mocked order endpoints)
│   ├── orderbook.ts       # In-memory L2 order book
│   └── types.ts           # All TypeScript types
├── feeds/
│   └── btcFeed.ts         # Binance 1m kline WebSocket feed
├── strategy/
│   ├── fairValue.ts       # Fair probability computation
│   ├── quoting.ts         # Quote generation + take-profit
│   └── risk.ts            # Risk checks, inventory tracking, kill-switch
├── hedge/
│   ├── hedge.ts           # IHedge interface
│   ├── noopHedge.ts       # Default no-op hedge
│   └── perpHedgeStub.ts   # Bybit perp stub (mock, wire real keys later)
└── utils/
    ├── logger.ts           # Pino structured logger
    ├── sleep.ts            # Promise-based sleep
    └── math.ts             # clamp, round, stddev, etc.
```

---

## Install & Run

### Prerequisites
- Node.js 20+
- WSL/Linux or macOS

### Setup

```bash
cd /root/Projects/polymarket-bot
npm install

# Copy and fill in env vars
cp .env.example .env
nano .env

# Build TypeScript
npm run build

# Run (production)
npm start

# Run (dev with ts-node, no build step)
npm run dev
```

---

## How Quoting Works

Each `REQUOTE_MS` interval, the bot:

1. **Reads the L2 book** from the Polymarket CLOB WebSocket (full snapshot + delta updates).

2. **Computes fair probability** (`p_fair`) for the YES outcome:
   ```
   p_base        = mid price of YES token (direct probability read)
   adj_imbalance = imbalance × IMBALANCE_WEIGHT   (default 0.03)
   adj_btc_ret   = tanh(ret5m × 50) × BTC_WEIGHT  (default 0.05)
   p_fair        = clamp(p_base + adj_imbalance + adj_btc_ret, 0.01, 0.99)
   ```

3. **Generates two limit orders**:
   - **Buy YES** at `p_fair - EDGE_BPS/10000`
   - **Buy NO** at `(1 - p_fair) - EDGE_BPS/10000`
   
   This effectively creates a two-sided market. If both sides fill you are delta-neutral (holding YES + NO = $1 payout guaranteed), capturing 2× edge minus fees.

4. **Cancels old quotes** before placing new ones (cancel-replace pattern).

5. On **fills**: places a take-profit SELL at `fill_price + TP_BPS/10000`, and calls `hedge.hedgeDelta()`.

---

## Risk Controls

| Control | Env Var | Description |
|---|---|---|
| Spread pause | `SPREAD_PAUSE_THRESHOLD` | Halt quoting if YES book spread > threshold (e.g. 0.15 = 15¢) |
| Volatility pause | `VOL_PAUSE_THRESHOLD` | Halt if BTC 1m realized annualized vol > threshold (e.g. 2.0 = 200%) |
| Max position | `MAX_POSITION_USD` | Max USD exposure per side (YES or NO) |
| Max gross | `MAX_GROSS_USD` | Max total YES + NO exposure |
| Max open orders | `MAX_OPEN_ORDERS` | Kill new quotes if too many open orders |
| Kill-switch | `MAX_CONSECUTIVE_ERRORS` | Auto-shutdown after N consecutive errors |
| Take-profit | `TP_BPS` | Auto-exit fills at fill_price + X bps |

### Where to Tune

- **`EDGE_BPS`**: Your minimum profit margin per trade. Too low → fees eat you. Too high → no fills.
- **`REQUOTE_MS`**: How often to refresh quotes. Shorter = more responsive but more API load.
- **`SPREAD_PAUSE_THRESHOLD`**: In wide/illiquid books you get adversely selected. Pause when spread is large.
- **`VOL_PAUSE_THRESHOLD`**: During BTC volatility spikes, binary markets misprice quickly. Pause and wait.
- **`ORDER_SIZE_USD`**: Start small (e.g. $5–$20) until you understand fill patterns.

---

## Optional Hedge

By default the bot uses `NoopHedge` (does nothing). To enable:

```env
HEDGE_ENABLED=true
HEDGE_EXCHANGE=bybit
HEDGE_API_KEY=your_key
HEDGE_API_SECRET=your_secret
```

Then implement `PerpHedgeStub` by filling in the real Bybit V5 API calls (marked with `TODO:`).

---

## Wiring Real Polymarket API

The order management functions in `src/polymarket/client.ts` are mocked and clearly marked with `// TODO:`. To go live:

1. Implement EIP-712 L2 order signing using your `PRIVATE_KEY`
2. Wire `placeOrder()` to `POST /order`
3. Wire `cancelOrder()` to `DELETE /order/:id`
4. Wire `listOpenOrders()` to `GET /orders?market=...&status=OPEN`
5. Subscribe to the authenticated fill channel on the WS to receive real fills (emit `'fill'` events on the client)

Refer to the [Polymarket CLOB API docs](https://docs.polymarket.com) for auth details.

---

## Disclaimer

This software is provided for educational and research purposes only. It is not financial advice. Trading on prediction markets involves substantial risk of loss. The authors are not responsible for any financial losses incurred from using this code. Always test in a paper/testnet environment first.
