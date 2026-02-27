// ── Polymarket CLOB Types ───────────────────────────────────────────────────

export type Side = 'BUY' | 'SELL';
export type Outcome = 'YES' | 'NO';
export type OrderType = 'GTC' | 'GTD' | 'FOK';
export type OrderStatus = 'OPEN' | 'MATCHED' | 'CANCELLED' | 'EXPIRED';

export interface PriceLevel {
  price: number; // 0–1 probability
  size: number;  // USDC notional
}

export interface L2OrderBook {
  assetId: string;
  timestamp: number;
  bids: PriceLevel[]; // sorted descending
  asks: PriceLevel[]; // sorted ascending
}

export interface BookSummary {
  bestBid: number | null;
  bestAsk: number | null;
  mid: number | null;
  spread: number | null;
  /** Top-5 imbalance (legacy); (bidSize - askSize) / (bidSize + askSize), [-1, 1] */
  imbalance: number | null;
  imbalanceTop1: number | null;
  imbalanceTop5: number | null;
  imbalanceTop10: number | null;
}

// ── Order Interfaces ────────────────────────────────────────────────────────

export interface PlaceOrderParams {
  side: Side;
  outcome: Outcome;
  price: number;   // limit price in [0, 1]
  size: number;    // USDC notional
  type: OrderType;
  clientOrderId?: string;
}

export interface Order {
  id: string;
  clientOrderId?: string;
  side: Side;
  outcome: Outcome;
  price: number;
  size: number;
  filledSize: number;
  status: OrderStatus;
  createdAt: number;
}

export interface Fill {
  orderId: string;
  outcome: Outcome;
  side: Side;
  price: number;
  size: number;
  timestamp: number;
  fee: number;
}

// ── WebSocket Message Types ──────────────────────────────────────────────────

export interface WsBookMessage {
  event_type: 'book';
  asset_id: string;
  market: string;
  bids: Array<{ price: string; size: string }>;
  asks: Array<{ price: string; size: string }>;
  timestamp: string;
  hash: string;
}

export interface WsPriceChangeMessage {
  event_type: 'price_change';
  market: string;
  asset_id?: string;
  price_changes: Array<{
    asset_id: string;
    side: 'BUY' | 'SELL';
    price: string;
    size: string;
  }>;
  timestamp: string;
}

export interface WsTradeMessage {
  event_type: 'trade';
  trade_id: string;
  outcome: Outcome;
  price: string;
  size: string;
  side: Side;
  timestamp: string;
}

export interface WsLastTradePriceMessage {
  event_type: 'last_trade_price';
  asset_id: string;
  price: string;
  timestamp: string;
}

export interface WsMarketResolvedMessage {
  event_type: 'market_resolved';
  market: string;
  winning_outcome: string;
  timestamp: string;
}

export interface WsNewMarketMessage {
  event_type: 'new_market';
  condition_id: string;
  tokens: Array<{ token_id: string; outcome: string }>;
  timestamp: string;
}

export type WsMessage =
  | WsBookMessage
  | WsPriceChangeMessage
  | WsTradeMessage
  | WsLastTradePriceMessage
  | WsMarketResolvedMessage
  | WsNewMarketMessage;

// ── Inventory ───────────────────────────────────────────────────────────────

export interface Inventory {
  yes: number;  // shares held (positive = long)
  no: number;   // shares held
  realizedPnl: number;
  unrealizedPnl: number;
}
