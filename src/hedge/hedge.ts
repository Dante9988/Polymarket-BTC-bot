/**
 * Hedge module interface.
 * Implement this to route delta hedges to any perp exchange.
 */
export interface IHedge {
  /** Hedge `deltaBtc` units of BTC exposure. Positive = go long, negative = go short. */
  hedgeDelta(deltaBtc: number): Promise<void>;
  close(): Promise<void>;
}
