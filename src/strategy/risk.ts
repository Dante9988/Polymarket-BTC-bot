import { Config } from '../config';
import { Inventory } from '../polymarket/types';
import { BookSummary } from '../polymarket/types';
import { logger } from '../utils/logger';

export interface RiskState {
  isPaused: boolean;
  pauseReason: string | null;
  consecutiveErrors: number;
  isKilled: boolean;
}

export function createRiskState(): RiskState {
  return { isPaused: false, pauseReason: null, consecutiveErrors: 0, isKilled: false };
}

/**
 * Run risk checks before quoting. Returns true if safe to quote.
 */
export function checkRisk(
  state: RiskState,
  book: BookSummary,
  inventory: Inventory,
  vol1m: number,
  cfg: Config
): boolean {
  if (state.isKilled) {
    logger.error('Kill-switch active – bot halted');
    return false;
  }

  // ── Spread pause ──────────────────────────────────────────────────────────
  if (book.spread !== null && book.spread > cfg.risk.spreadPauseThreshold) {
    state.isPaused = true;
    state.pauseReason = `spread ${book.spread.toFixed(4)} > threshold ${cfg.risk.spreadPauseThreshold}`;
    logger.warn({ spread: book.spread }, 'Risk: spread too wide, pausing');
    return false;
  }

  // ── Vol pause ─────────────────────────────────────────────────────────────
  if (vol1m > cfg.risk.volPauseThreshold) {
    state.isPaused = true;
    state.pauseReason = `BTC vol1m ${vol1m.toFixed(3)} > threshold ${cfg.risk.volPauseThreshold}`;
    logger.warn({ vol1m }, 'Risk: BTC vol spike, pausing');
    return false;
  }

  // ── Gross exposure ────────────────────────────────────────────────────────
  const grossExposure = inventory.yes + inventory.no;
  if (grossExposure >= cfg.strategy.maxGrossUsd) {
    state.isPaused = true;
    state.pauseReason = `gross exposure $${grossExposure.toFixed(2)} >= max $${cfg.strategy.maxGrossUsd}`;
    logger.warn({ grossExposure }, 'Risk: max gross exposure reached, pausing');
    return false;
  }

  // All clear
  state.isPaused = false;
  state.pauseReason = null;
  return true;
}

/**
 * Register an error. Triggers kill-switch if threshold exceeded.
 */
export function recordError(state: RiskState, cfg: Config, err: unknown): void {
  state.consecutiveErrors++;
  logger.error({ err, consecutiveErrors: state.consecutiveErrors }, 'Bot error recorded');
  if (state.consecutiveErrors >= cfg.risk.maxConsecutiveErrors) {
    state.isKilled = true;
    logger.error('KILL SWITCH TRIGGERED – too many consecutive errors');
  }
}

/**
 * Record a successful operation – resets consecutive error count.
 */
export function recordSuccess(state: RiskState): void {
  if (state.consecutiveErrors > 0) {
    logger.info({ was: state.consecutiveErrors }, 'Resetting consecutive error count');
    state.consecutiveErrors = 0;
  }
}

/**
 * Update inventory after a fill.
 * Tracks realized PnL using average cost basis (simplified).
 */
export function applyFill(
  inventory: Inventory,
  outcome: 'YES' | 'NO',
  side: 'BUY' | 'SELL',
  price: number,
  size: number,
  fee: number
): void {
  const notional = price * size;
  if (side === 'BUY') {
    if (outcome === 'YES') inventory.yes += size;
    else inventory.no += size;
    inventory.realizedPnl -= notional + fee;
  } else {
    if (outcome === 'YES') inventory.yes -= size;
    else inventory.no -= size;
    inventory.realizedPnl += notional - fee;
  }
}

/**
 * Estimate unrealized PnL given current mid price.
 * YES position is valued at mid; NO position at (1 - mid).
 */
export function estimateUnrealizedPnl(inventory: Inventory, mid: number | null): number {
  if (mid === null) return 0;
  return inventory.yes * mid + inventory.no * (1 - mid);
}
