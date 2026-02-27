import { PriceLevel, L2OrderBook, BookSummary } from './types';

/**
 * In-memory L2 order book.
 * Applies full snapshots and incremental delta updates.
 */
export class OrderBook {
  private bids: Map<number, number> = new Map(); // price -> size
  private asks: Map<number, number> = new Map();
  private _timestamp: number = 0;

  constructor(public readonly assetId: string) {}

  /** Replace the full book with a snapshot */
  applySnapshot(
    bids: Array<{ price: string; size: string }>,
    asks: Array<{ price: string; size: string }>,
    timestamp: number
  ): void {
    this.bids.clear();
    this.asks.clear();
    for (const b of bids) {
      const sz = parseFloat(b.size);
      if (sz > 0) this.bids.set(parseFloat(b.price), sz);
    }
    for (const a of asks) {
      const sz = parseFloat(a.size);
      if (sz > 0) this.asks.set(parseFloat(a.price), sz);
    }
    this._timestamp = timestamp;
  }

  /** Apply an incremental delta (price_change event) */
  applyDelta(
    side: 'BUY' | 'SELL',
    price: string,
    size: string,
    timestamp: number
  ): void {
    const p = parseFloat(price);
    const s = parseFloat(size);
    const book = side === 'BUY' ? this.bids : this.asks;
    if (s === 0) {
      book.delete(p);
    } else {
      book.set(p, s);
    }
    this._timestamp = timestamp;
  }

  /** Returns a sorted snapshot of the book */
  snapshot(): L2OrderBook {
    const bids: PriceLevel[] = Array.from(this.bids.entries())
      .map(([price, size]) => ({ price, size }))
      .sort((a, b) => b.price - a.price);

    const asks: PriceLevel[] = Array.from(this.asks.entries())
      .map(([price, size]) => ({ price, size }))
      .sort((a, b) => a.price - b.price);

    return {
      assetId: this.assetId,
      timestamp: this._timestamp,
      bids,
      asks,
    };
  }

  /** Compute summary statistics; imbalance = (bidSize - askSize) / (bidSize + askSize) per depth */
  summary(): BookSummary {
    const snap = this.snapshot();
    const bestBid = snap.bids[0]?.price ?? null;
    const bestAsk = snap.asks[0]?.price ?? null;

    const imb = (b: number, a: number) => {
      const total = b + a;
      return total > 0 ? (b - a) / total : 0;
    };

    const bid1 = snap.bids.slice(0, 1).reduce((s, l) => s + l.size, 0);
    const ask1 = snap.asks.slice(0, 1).reduce((s, l) => s + l.size, 0);
    const bid5 = snap.bids.slice(0, 5).reduce((s, l) => s + l.size, 0);
    const ask5 = snap.asks.slice(0, 5).reduce((s, l) => s + l.size, 0);
    const bid10 = snap.bids.slice(0, 10).reduce((s, l) => s + l.size, 0);
    const ask10 = snap.asks.slice(0, 10).reduce((s, l) => s + l.size, 0);

    const imbalanceTop1 = imb(bid1, ask1);
    const imbalanceTop5 = imb(bid5, ask5);
    const imbalanceTop10 = imb(bid10, ask10);

    if (bestBid === null || bestAsk === null) {
      return {
        bestBid,
        bestAsk,
        mid: null,
        spread: null,
        imbalance: imbalanceTop5,
        imbalanceTop1,
        imbalanceTop5,
        imbalanceTop10,
      };
    }

    const mid = (bestBid + bestAsk) / 2;
    const spread = bestAsk - bestBid;

    return {
      bestBid,
      bestAsk,
      mid,
      spread,
      imbalance: imbalanceTop5,
      imbalanceTop1,
      imbalanceTop5,
      imbalanceTop10,
    };
  }
}
