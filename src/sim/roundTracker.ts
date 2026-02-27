import { BookSummary, Outcome } from '../polymarket/types';
import { computeFairValue } from '../strategy/fairValue';
import { logger } from '../utils/logger';
import { round, clamp } from '../utils/math';

export interface SimRound {
  roundId: number;
  timestamp: string;
  market: string;
  endDate: string;
  /** Always YES or NO — no skip; one bet per round */
  sideTaken: Outcome;
  entryPrice: number;
  betSize: number;
  /** Confidence at entry: abs(p_fair - 0.5) * 2, range 0..1 */
  confidence: number;
  btcPriceAtEntry: number | null;
  btcPriceAtResolve: number | null;
  btcReturn: string | null;
  bookAtEntry: { bid: number | null; ask: number | null; mid: number | null; spread: number | null };
  pFairAtEntry: number;
  winningOutcome: string | null;
  result: 'WIN' | 'LOSS' | 'PENDING';
  pnl: number;
  fee: number;
  runningPnl: number;
}

export interface RoundTrackerConfig {
  betSizeUsd: number;
  feeRate: number;
  /** Max position size per round (clamp bet size to this) */
  maxPositionUsd: number;
}

/**
 * RoundTracker manages the round-based simulation lifecycle.
 *
 * ALWAYS one bet per round: p_fair >= 0.5 → YES, else NO.
 * Position size scales with confidence: size = baseSize * (0.25 + 0.75 * conf).
 * Entry price uses bestAsk + slippage for realistic execution.
 */
export class RoundTracker {
  private rounds: SimRound[] = [];
  private currentRound: SimRound | null = null;
  private runningPnl = 0;
  private roundCounter = 0;
  /** Last round we started (ensures one bet per round only) */
  get lastRoundId(): number {
    return this.roundCounter;
  }
  /** For max drawdown: peak of running PnL seen so far */
  private peakRunningPnl = 0;
  private maxDrawdown = 0;
  private currentLossStreak = 0;
  private longestLossStreak = 0;

  constructor(private cfg: RoundTrackerConfig) {}

  /**
   * Start a new round. Always places one bet: YES if p_fair >= 0.5, else NO.
   * Fair value uses microstructure: book imbalance, trade flow, BTC mean reversion, vol scaling.
   */
  startRound(
    market: string,
    endDate: string,
    book: BookSummary,
    _ret5m: number,
    btcPrice: number | null,
    ret1m: number,
    vol1m: number,
    tradeFlow: number
  ): SimRound {
    this.roundCounter++;

    const fv = computeFairValue({
      mid: book.mid,
      imbalanceTop1: book.imbalanceTop1 ?? null,
      imbalanceTop10: book.imbalanceTop10 ?? null,
      tradeFlow,
      ret1m,
      vol1m,
    });
    const pFair = clamp(fv.pFair, 0.01, 0.99);

    // Decision rule: p_fair >= 0.5 → YES, else NO (no skip)
    const deviation = pFair - 0.5;
    const sideTaken: Outcome = deviation >= 0 ? 'YES' : 'NO';

    // Confidence in [0, 1]: conf = abs(p_fair - 0.5) * 2
    const confidence = Math.abs(deviation) * 2;

    // Position size: baseSize * (0.25 + 0.75 * conf); min 25% of base, scale up with confidence
    const baseSize = this.cfg.betSizeUsd;
    const rawSize = baseSize * (0.25 + 0.75 * confidence);
    const betSize = round(
      Math.min(rawSize, this.cfg.maxPositionUsd),
      4
    );

    // Realistic entry: bestAsk + slippage. Slippage = max(0.002, spread * 0.25)
    const spread = book.spread ?? 0;
    const slippage = Math.max(0.002, spread * 0.25);
    const bestBidYes = book.bestBid ?? book.mid ?? 0.5;
    const bestAskYes = book.bestAsk ?? book.mid ?? 0.5;
    const bestAskNo = 1 - bestBidYes; // NO ask in binary = 1 - YES bid

    const entryPriceRaw =
      sideTaken === 'YES'
        ? bestAskYes + slippage
        : bestAskNo + slippage;
    const entryPrice = round(clamp(entryPriceRaw, 0.01, 0.99), 4);

    const r: SimRound = {
      roundId: this.roundCounter,
      timestamp: new Date().toISOString(),
      market,
      endDate,
      sideTaken,
      entryPrice,
      betSize,
      confidence: round(confidence, 4),
      btcPriceAtEntry: btcPrice ? round(btcPrice, 2) : null,
      btcPriceAtResolve: null,
      btcReturn: null,
      bookAtEntry: {
        bid: book.bestBid ? round(book.bestBid, 4) : null,
        ask: book.bestAsk ? round(book.bestAsk, 4) : null,
        mid: book.mid ? round(book.mid, 4) : null,
        spread: book.spread ? round(book.spread, 4) : null,
      },
      pFairAtEntry: round(pFair, 4),
      winningOutcome: null,
      result: 'PENDING',
      pnl: 0,
      fee: 0,
      runningPnl: this.runningPnl,
    };

    this.currentRound = r;

    // Structured per-round log (entry) — include fair-value inputs for evaluation
    logger.info({
      event: 'round_start',
      roundId: r.roundId,
      p_fair: r.pFairAtEntry,
      imbalanceTop1: fv.imbalanceTop1,
      imbalanceTop10: fv.imbalanceTop10,
      tradeFlow: fv.tradeFlow,
      ret1m: fv.ret1m,
      vol1m: fv.vol1m,
      side: r.sideTaken,
      confidence: r.confidence,
      size: r.betSize,
      bestBid: r.bookAtEntry.bid,
      bestAsk: r.bookAtEntry.ask,
      spread: r.bookAtEntry.spread,
      entryPrice: r.entryPrice,
    }, `Round ${r.roundId} — BET ${r.sideTaken} @ ${r.entryPrice} (size $${r.betSize}, conf ${(r.confidence * 100).toFixed(1)}%)`);

    return r;
  }

  /**
   * Resolve the current round when market outcome is known.
   * Updates running PnL, drawdown, and loss streak.
   */
  resolve(winningOutcome: string, btcPrice: number | null): SimRound | null {
    if (!this.currentRound || this.currentRound.result !== 'PENDING') {
      return null;
    }

    const r = this.currentRound;
    r.winningOutcome = winningOutcome;
    r.btcPriceAtResolve = btcPrice ? round(btcPrice, 2) : null;

    if (r.btcPriceAtEntry && r.btcPriceAtResolve) {
      const btcRet =
        ((r.btcPriceAtResolve - r.btcPriceAtEntry) / r.btcPriceAtEntry) * 100;
      r.btcReturn = `${btcRet >= 0 ? '+' : ''}${btcRet.toFixed(3)}%`;
    }

    const normalizedOutcome = winningOutcome.toUpperCase();
    const won =
      (r.sideTaken === 'YES' &&
        (normalizedOutcome === 'YES' || normalizedOutcome === 'UP')) ||
      (r.sideTaken === 'NO' &&
        (normalizedOutcome === 'NO' || normalizedOutcome === 'DOWN'));

    const shares = r.betSize / r.entryPrice;
    r.fee = round(r.betSize * this.cfg.feeRate, 4);

    if (won) {
      r.result = 'WIN';
      r.pnl = round(shares * 1.0 - r.betSize - r.fee, 4);
      this.currentLossStreak = 0;
    } else {
      r.result = 'LOSS';
      r.pnl = round(-r.betSize - r.fee, 4);
      this.currentLossStreak++;
      this.longestLossStreak = Math.max(
        this.longestLossStreak,
        this.currentLossStreak
      );
    }

    this.runningPnl = round(this.runningPnl + r.pnl, 4);
    r.runningPnl = this.runningPnl;

    // Max drawdown: peak - current when we're below peak
    this.peakRunningPnl = Math.max(this.peakRunningPnl, this.runningPnl);
    const drawdown = this.peakRunningPnl - this.runningPnl;
    this.maxDrawdown = Math.max(this.maxDrawdown, drawdown);

    this.rounds.push(r);
    this.currentRound = null;

    // Structured per-round log (resolution)
    logger.info({
      event: 'round_resolve',
      roundId: r.roundId,
      p_fair: r.pFairAtEntry,
      side: r.sideTaken,
      confidence: r.confidence,
      size: r.betSize,
      bestBid: r.bookAtEntry.bid,
      bestAsk: r.bookAtEntry.ask,
      spread: r.bookAtEntry.spread,
      entryPrice: r.entryPrice,
      result: r.result,
      pnl: r.pnl,
      runningPnl: r.runningPnl,
    }, `Round ${r.roundId} — ${r.result} | P&L: ${r.pnl >= 0 ? '+' : ''}$${r.pnl.toFixed(2)}`);

    return r;
  }

  get active(): SimRound | null {
    return this.currentRound;
  }

  get completedRounds(): SimRound[] {
    return this.rounds;
  }

  /** Performance stats: total rounds, win rate, PnL, avg PnL, max drawdown, longest loss streak */
  get summary() {
    const bets = this.rounds.filter((r) => r.result !== 'PENDING');
    const wins = bets.filter((r) => r.result === 'WIN').length;
    const losses = bets.filter((r) => r.result === 'LOSS').length;
    const pnls = bets.map((r) => r.pnl);

    return {
      totalRounds: this.rounds.length,
      bets: bets.length,
      wins,
      losses,
      skipped: 0,
      winRate:
        bets.length > 0
          ? `${((wins / bets.length) * 100).toFixed(1)}%`
          : '0.0%',
      totalPnl: this.runningPnl,
      avgPnlPerRound:
        bets.length > 0 ? round(this.runningPnl / bets.length, 4) : 0,
      bestRound: pnls.length > 0 ? Math.max(...pnls) : 0,
      worstRound: pnls.length > 0 ? Math.min(...pnls) : 0,
      maxDrawdown: round(this.maxDrawdown, 4),
      longestLossStreak: this.longestLossStreak,
      pending: this.currentRound ? 1 : 0,
    };
  }

  toJSON() {
    return {
      summary: this.summary,
      rounds: [...this.rounds, ...(this.currentRound ? [this.currentRound] : [])],
    };
  }
}
