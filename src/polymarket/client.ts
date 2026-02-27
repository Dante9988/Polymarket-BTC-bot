import WebSocket from 'ws';
import axios, { AxiosInstance } from 'axios';
import { EventEmitter } from 'events';
import { Config } from '../config';
import { logger } from '../utils/logger';
import { sleep } from '../utils/sleep';
import {
  WsMessage,
  WsBookMessage,
  WsPriceChangeMessage,
  WsMarketResolvedMessage,
  WsTradeMessage,
  PlaceOrderParams,
  Order,
  Fill,
} from './types';
import { OrderBook } from './orderbook';
import { TradeFlow } from './tradeFlow';

/**
 * PolymarketClient
 * - Manages WebSocket subscription to CLOB market data
 * - Provides REST methods for order management (mocked — wire real EIP-712 auth for live trading)
 *
 * Events emitted:
 *   'book'            BookSummary      — on every order book update
 *   'trade'           WsMessage        — on every matched trade
 *   'fill'            Fill             — on order fill (real or simulated)
 *   'marketResolved'  string           — winning_outcome when market resolves
 *   'fatal'           Error            — unrecoverable WS error
 */
export class PolymarketClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private http: AxiosInstance;
  private reconnectAttempts = 0;
  private readonly maxReconnectAttempts = 10;
  private destroyed = false;

  private currentConditionId: string;
  private currentAssetId: string;

  public book: OrderBook;
  private readonly tradeFlow: TradeFlow;

  constructor(private cfg: Config, conditionId: string, assetId: string) {
    super();
    this.currentConditionId = conditionId;
    this.currentAssetId = assetId;
    this.book = new OrderBook(assetId);
    this.tradeFlow = new TradeFlow(120_000); // 120s rolling window

    this.http = axios.create({
      baseURL: cfg.polymarket.restUrl,
      timeout: 10_000,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // ── WebSocket ──────────────────────────────────────────────────────────────

  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const url = this.cfg.polymarket.wsUrl;
      logger.info({ url }, 'Connecting to Polymarket WS');

      this.ws = new WebSocket(url);

      this.ws.on('open', () => {
        this.reconnectAttempts = 0;
        logger.info('Polymarket WS connected');
        this._subscribe(this.currentConditionId, this.currentAssetId);
        resolve();
      });

      this.ws.on('message', (raw: WebSocket.RawData) => {
        this._onMessage(raw.toString());
      });

      this.ws.on('error', (err) => {
        logger.error({ err }, 'Polymarket WS error');
        this.emit('error', err);
      });

      this.ws.on('close', async (code, reason) => {
        logger.warn({ code, reason: reason.toString() }, 'Polymarket WS closed');
        if (!this.destroyed) await this._reconnect();
      });

      setTimeout(() => reject(new Error('WS connect timeout')), 15_000);
    });
  }

  /**
   * Resubscribe to a new market on the existing WS connection.
   * Used for market rotation when the current 5m market resolves.
   */
  resubscribe(conditionId: string, assetId: string): void {
    this.currentConditionId = conditionId;
    this.currentAssetId = assetId;
    this.book = new OrderBook(assetId);
    this.tradeFlow.reset();
    logger.info({ conditionId, assetId }, 'Resubscribing to new market');
    this._subscribe(conditionId, assetId);
  }

  /** Trade flow (buy - sell) / (buy + sell) over last 120s, range [-1, 1]. */
  getTradeFlow(): number {
    return this.tradeFlow.getFlow();
  }

  private _subscribe(conditionId: string, assetId: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const sub = {
      assets_ids: [assetId],
      type: 'market',
      custom_feature_enabled: true, // enables market_resolved + new_market events
    };
    this.ws.send(JSON.stringify(sub));
    logger.info({ conditionId, assetId }, 'Sent WS subscription');
  }

  private _onMessage(raw: string): void {
    try {
      const parsed = JSON.parse(raw);
      const messages: WsMessage[] = Array.isArray(parsed) ? parsed : [parsed];
      for (const msg of messages) {
        this._handleMessage(msg);
      }
    } catch (err) {
      logger.warn({ raw: raw.slice(0, 200), err }, 'Failed to parse WS message');
    }
  }

  private _handleMessage(msg: WsMessage): void {
    switch (msg.event_type) {
      case 'book': {
        const m = msg as WsBookMessage;
        this.book.applySnapshot(m.bids, m.asks, parseInt(m.timestamp, 10));
        this.emit('book', this.book.summary());
        break;
      }
      case 'price_change': {
        const m = msg as WsPriceChangeMessage;
        const ts = parseInt(m.timestamp, 10);
        for (const change of m.price_changes) {
          // Only apply deltas for the token we're tracking
          if (change.asset_id === this.currentAssetId) {
            this.book.applyDelta(change.side, change.price, change.size, ts);
          }
        }
        this.emit('book', this.book.summary());
        break;
      }
      case 'trade': {
        const m = msg as WsTradeMessage;
        const ts = parseInt(m.timestamp, 10) || Date.now();
        this.tradeFlow.addTrade(m.side, parseFloat(m.price), parseFloat(m.size), ts);
        this.emit('trade', msg);
        break;
      }
      case 'last_trade_price': {
        this.emit('lastTradePrice', msg);
        break;
      }
      case 'market_resolved': {
        const m = msg as WsMarketResolvedMessage;
        logger.info({ winning_outcome: m.winning_outcome, market: m.market }, 'Market resolved');
        this.emit('marketResolved', m.winning_outcome);
        break;
      }
      case 'new_market': {
        logger.info({ msg }, 'New market event received');
        this.emit('newMarket', msg);
        break;
      }
      default: {
        logger.debug({ event_type: (msg as any).event_type }, 'Unhandled WS event');
      }
    }
  }

  private async _reconnect(): Promise<void> {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      logger.error('Max reconnect attempts reached');
      this.emit('fatal', new Error('Max WS reconnects exceeded'));
      return;
    }
    const delay = Math.min(1000 * 2 ** this.reconnectAttempts, 30_000);
    this.reconnectAttempts++;
    logger.info({ attempt: this.reconnectAttempts, delay }, 'Reconnecting WS');
    await sleep(delay);
    await this.connect();
  }

  destroy(): void {
    this.destroyed = true;
    this.ws?.close();
  }

  // ── REST: Order Management (mocked — replace with real EIP-712 for live trading) ──

  async placeOrder(params: PlaceOrderParams): Promise<Order> {
    const mockOrder: Order = {
      id: `sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      clientOrderId: params.clientOrderId,
      side: params.side,
      outcome: params.outcome,
      price: params.price,
      size: params.size,
      filledSize: 0,
      status: 'OPEN',
      createdAt: Date.now(),
    };
    return mockOrder;
  }

  async cancelOrder(orderId: string): Promise<void> {
    logger.debug({ orderId }, '[SIM] cancelOrder');
  }

  async listOpenOrders(): Promise<Order[]> {
    return [];
  }

  async cancelAllOrders(): Promise<void> {
    // In sim mode, cancel tracking is handled by FillEngine in index.ts
  }
}
