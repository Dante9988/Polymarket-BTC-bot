import { BookSummary, Fill, Order } from '../polymarket/types';

/**
 * FillEngine — simulates order fills from real live order book data.
 *
 * Fill logic (binary YES/NO market, YES token book):
 *  - Buy YES  @ P → fills when bestAsk(YES)  <= P
 *  - Buy NO   @ P → fills when (1 - bestBid(YES)) <= P   [NO ask ≈ 1 - YES bid]
 *  - Sell YES @ P → fills when bestBid(YES)  >= P
 *  - Sell NO  @ P → fills when (1 - bestAsk(YES)) >= P   [NO bid ≈ 1 - YES ask]
 *
 * On a fill, the simulated execution price is the market price (taker model).
 * Fee: 1% of notional (Polymarket taker rate approximation).
 */
export class FillEngine {
  private pending: Map<string, Order> = new Map();
  private readonly FEE_RATE = 0.01;

  addOrder(order: Order): void {
    this.pending.set(order.id, order);
  }

  cancelOrder(id: string): void {
    this.pending.delete(id);
  }

  cancelAll(): void {
    this.pending.clear();
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  /**
   * Check all pending orders against the current book.
   * Returns any newly-filled orders and removes them from pending.
   */
  checkFills(book: BookSummary): Fill[] {
    if (book.bestBid === null && book.bestAsk === null) return [];

    const fills: Fill[] = [];

    for (const [id, order] of this.pending) {
      let fillPrice: number | null = null;

      if (order.side === 'BUY') {
        if (order.outcome === 'YES') {
          // Fill when market's ask drops to our bid
          if (book.bestAsk !== null && book.bestAsk <= order.price) {
            fillPrice = book.bestAsk;
          }
        } else {
          // NO ask ≈ 1 - YES bid
          if (book.bestBid !== null) {
            const noAsk = 1 - book.bestBid;
            if (noAsk <= order.price) {
              fillPrice = noAsk;
            }
          }
        }
      } else {
        // SELL
        if (order.outcome === 'YES') {
          // Fill when market's bid rises to our ask
          if (book.bestBid !== null && book.bestBid >= order.price) {
            fillPrice = book.bestBid;
          }
        } else {
          // NO bid ≈ 1 - YES ask
          if (book.bestAsk !== null) {
            const noBid = 1 - book.bestAsk;
            if (noBid >= order.price) {
              fillPrice = noBid;
            }
          }
        }
      }

      if (fillPrice !== null) {
        const fee = fillPrice * order.size * this.FEE_RATE;
        fills.push({
          orderId: id,
          outcome: order.outcome,
          side: order.side,
          price: fillPrice,
          size: order.size,
          timestamp: Date.now(),
          fee,
        });
        this.pending.delete(id);
      }
    }

    return fills;
  }

  /**
   * Compute settlement PnL when a market resolves.
   * Returns the USDC value of current inventory holdings.
   *  - YES shares: worth $1 if outcome is YES/Up, else $0
   *  - NO shares:  worth $1 if outcome is NO/Down, else $0
   */
  static settlePnl(
    yesShares: number,
    noShares: number,
    winningOutcome: string
  ): number {
    const yesWon = winningOutcome.toLowerCase() === 'yes' || winningOutcome.toLowerCase() === 'up';
    return yesShares * (yesWon ? 1 : 0) + noShares * (yesWon ? 0 : 1);
  }
}
