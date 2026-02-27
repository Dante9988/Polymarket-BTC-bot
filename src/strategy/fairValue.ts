import { clamp } from '../utils/math';

export interface FairValueInputs {
  mid: number | null;
  imbalanceTop1: number | null;
  imbalanceTop10: number | null;
  tradeFlow: number;
  ret1m: number;
  vol1m: number;
}

export interface FairValueResult {
  pFair: number;
  pBase: number;
  scale: number;
  /** For logging */
  imbalanceTop1: number;
  imbalanceTop10: number;
  tradeFlow: number;
  ret1m: number;
  vol1m: number;
}

/**
 * Microstructure-based fair probability for YES outcome.
 *
 * - Base: mid (order book implied prob)
 * - Order book pressure: imbalanceTop1 * 0.05, imbalanceTop10 * 0.03
 * - Trade flow: tradeFlow * 0.06
 * - BTC short-term mean reversion: (-ret1m) * 0.04
 * - Volatility scaling: p = 0.5 + (p - 0.5) * scale, scale = 1 / (1 + vol1m * 20)
 * - Clamp to [0.02, 0.98]
 */
export function computeFairValue(inputs: FairValueInputs): FairValueResult {
  const { mid, imbalanceTop1, imbalanceTop10, tradeFlow, ret1m, vol1m } = inputs;

  const pBase = mid ?? 0.5;
  let p = pBase;

  p += (imbalanceTop1 ?? 0) * 0.05;
  p += (imbalanceTop10 ?? 0) * 0.03;
  p += tradeFlow * 0.06;
  const reversion = -ret1m;
  p += reversion * 0.04;

  const scale = 1 / (1 + vol1m * 20);
  p = 0.5 + (p - 0.5) * scale;

  const pFair = clamp(p, 0.02, 0.98);

  return {
    pFair,
    pBase,
    scale,
    imbalanceTop1: imbalanceTop1 ?? 0,
    imbalanceTop10: imbalanceTop10 ?? 0,
    tradeFlow,
    ret1m,
    vol1m,
  };
}
