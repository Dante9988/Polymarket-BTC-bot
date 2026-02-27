import { clamp } from '../utils/math';

interface TradeEntry {
  side: 'BUY' | 'SELL';
  price: number;
  size: number;
  timestamp: number;
}

/**
 * Rolling-window trade flow for the prediction market.
 * Tracks buy vs sell notional over the last windowMs; exposes flow in [-1, 1].
 */
export class TradeFlow {
  private entries: TradeEntry[] = [];
  private readonly windowMs: number;

  constructor(windowMs = 120_000) {
    this.windowMs = windowMs;
  }

  /** Add a trade (call on each Polymarket trade event). */
  addTrade(side: 'BUY' | 'SELL', price: number, size: number, timestampMs: number): void {
    this.entries.push({ side, price, size, timestamp: timestampMs });
    this._evict();
  }

  /** Clear history (e.g. on market resubscribe). */
  reset(): void {
    this.entries = [];
  }

  /**
   * tradeFlow = (buyNotional - sellNotional) / (buyNotional + sellNotional), range [-1, 1].
   * Returns 0 when no trades.
   */
  getFlow(): number {
    this._evict();
    let buyNotional = 0;
    let sellNotional = 0;
    for (const e of this.entries) {
      const notional = e.price * e.size;
      if (e.side === 'BUY') buyNotional += notional;
      else sellNotional += notional;
    }
    const total = buyNotional + sellNotional;
    if (total <= 0) return 0;
    return clamp((buyNotional - sellNotional) / total, -1, 1);
  }

  private _evict(): void {
    const cutoff = Date.now() - this.windowMs;
    this.entries = this.entries.filter((e) => e.timestamp >= cutoff);
  }
}
