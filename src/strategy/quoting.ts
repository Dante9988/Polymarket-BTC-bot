import { Config } from '../config';
import { Inventory, PlaceOrderParams } from '../polymarket/types';
import { clamp } from '../utils/math';

export interface QuoteParams {
  pFair: number;
  inventory: Inventory;
  cfg: Config;
}

export interface QuoteSet {
  buyYes: PlaceOrderParams | null;
  buyNo: PlaceOrderParams | null;
}

/**
 * Compute the two limit orders to quote.
 *
 * For a binary outcome market:
 *  - Buy YES at (p_fair - edge)
 *  - Buy NO  at ((1 - p_fair) - edge)
 *    which equals selling YES at (p_fair + edge) implicitly
 *
 * Size is scaled down when approaching position limits.
 */
export function computeQuotes(params: QuoteParams): QuoteSet {
  const { pFair, inventory, cfg } = params;
  const edge = cfg.strategy.edgeBps / 10_000;
  const baseSize = cfg.strategy.orderSizeUsd;
  const maxPos = cfg.strategy.maxPositionUsd;

  // Scale YES size down if we already hold YES inventory
  const yesExposure = inventory.yes;
  const noExposure = inventory.no;

  const yesSizeRaw = baseSize * (1 - clamp(yesExposure / maxPos, 0, 1));
  const noSizeRaw = baseSize * (1 - clamp(noExposure / maxPos, 0, 1));

  const yesPrice = clamp(pFair - edge, 0.01, 0.99);
  const noPrice  = clamp((1 - pFair) - edge, 0.01, 0.99);

  const buyYes: PlaceOrderParams | null = yesSizeRaw >= 1
    ? { side: 'BUY', outcome: 'YES', price: yesPrice, size: Math.floor(yesSizeRaw), type: 'GTC' }
    : null;

  const buyNo: PlaceOrderParams | null = noSizeRaw >= 1
    ? { side: 'BUY', outcome: 'NO',  price: noPrice,  size: Math.floor(noSizeRaw),  type: 'GTC' }
    : null;

  return { buyYes, buyNo };
}

/**
 * Compute take-profit order after a fill.
 * Simple: place a SELL at fill_price + tp_bps.
 */
export function computeTakeProfit(
  outcome: 'YES' | 'NO',
  fillPrice: number,
  fillSize: number,
  tpBps: number
): PlaceOrderParams {
  const tp = clamp(fillPrice + tpBps / 10_000, 0.01, 0.99);
  return {
    side: 'SELL',
    outcome,
    price: tp,
    size: fillSize,
    type: 'GTC',
  };
}
