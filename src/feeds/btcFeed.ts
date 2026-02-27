import WebSocket from 'ws';
import { EventEmitter } from 'events';
import { logger } from '../utils/logger';
import { sleep } from '../utils/sleep';

export interface BtcTick {
  timestamp: number;
  open: number;
  close: number;
  high: number;
  low: number;
  isClosed: boolean;
}

/**
 * BtcFeed — streams 1-minute OHLC candles for BTC/USD.
 *
 * Supports two feed sources (detected from wsUrl):
 *   • Kraken  wss://ws.kraken.com              (default — no geo-restrictions)
 *   • Binance wss://stream.binance.com:9443/ws/ (may be geo-blocked)
 *
 * Emits:
 *   'tick'  BtcTick               — every candle update
 *   'vol'   {vol1m, ret5m}        — after each closed candle
 *   'fatal' Error                 — unrecoverable error
 */
export class BtcFeed extends EventEmitter {
  private ws: WebSocket | null = null;
  private destroyed = false;
  private reconnectAttempts = 0;
  private readonly maxReconnects = 10;

  private closes: number[] = [];
  private readonly windowSize = 10;

  private readonly isKraken: boolean;

  constructor(private readonly wsUrl: string) {
    super();
    this.isKraken = wsUrl.includes('kraken');
  }

  get latestClose(): number | null {
    return this.closes.at(-1) ?? null;
  }

  get realizedVol1m(): number {
    if (this.closes.length < 2) return 0;
    const returns: number[] = [];
    for (let i = 1; i < this.closes.length; i++) {
      returns.push(Math.log(this.closes[i] / this.closes[i - 1]));
    }
    const m = returns.reduce((a, b) => a + b, 0) / returns.length;
    const variance = returns.reduce((s, r) => s + (r - m) ** 2, 0) / returns.length;
    return Math.sqrt(variance) * Math.sqrt(525_600);
  }

  get ret5m(): number {
    if (this.closes.length < 5) return 0;
    const oldest = this.closes[this.closes.length - 5];
    const newest = this.closes[this.closes.length - 1];
    return Math.log(newest / oldest);
  }

  /** 1-minute log return (last closed candle). For mean reversion: reversion = -ret1m */
  get ret1m(): number {
    if (this.closes.length < 2) return 0;
    const prev = this.closes[this.closes.length - 2];
    const last = this.closes[this.closes.length - 1];
    return Math.log(last / prev);
  }

  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      logger.info({ url: this.wsUrl, type: this.isKraken ? 'Kraken' : 'Binance' }, 'Connecting to BTC feed WS');
      this.ws = new WebSocket(this.wsUrl);

      this.ws.on('open', () => {
        this.reconnectAttempts = 0;
        logger.info('BTC feed WS connected');
        this._sendSubscription();
        resolve();
      });

      this.ws.on('message', (raw: WebSocket.RawData) => {
        this._onMessage(raw.toString());
      });

      this.ws.on('error', (err) => {
        logger.error({ err }, 'BTC feed WS error');
        reject(err);
      });

      this.ws.on('close', async (code) => {
        logger.warn({ code }, 'BTC feed WS closed');
        if (!this.destroyed) await this._reconnect();
      });

      setTimeout(() => reject(new Error('BTC WS connect timeout')), 15_000);
    });
  }

  private _sendSubscription(): void {
    if (!this.ws) return;
    if (this.isKraken) {
      const sub = {
        event: 'subscribe',
        pair: ['XBT/USD'],
        subscription: { name: 'ohlc', interval: 1 },
      };
      this.ws.send(JSON.stringify(sub));
    } else {
      // Binance stream already subscribed via URL (btcusdt@kline_1m)
    }
  }

  private _onMessage(raw: string): void {
    try {
      if (this.isKraken) {
        this._handleKraken(raw);
      } else {
        this._handleBinance(raw);
      }
    } catch (err) {
      logger.warn({ raw: raw.slice(0, 200), err }, 'Failed to parse BTC feed message');
    }
  }

  // ── Kraken OHLC ──────────────────────────────────────────────────────────

  private _handleKraken(raw: string): void {
    const msg = JSON.parse(raw);

    // Ignore subscription status / heartbeat events
    if (!Array.isArray(msg)) return;
    if (msg.length < 4) return;

    const channelName: string = msg[2];
    if (!channelName.startsWith('ohlc')) return;

    // msg[1] = [time, etime, open, high, low, close, vwap, volume, count]
    const d: string[] = msg[1];
    if (!Array.isArray(d) || d.length < 6) return;

    const openTime  = parseFloat(d[0]) * 1000;
    const closeTime = parseFloat(d[1]) * 1000;
    const open  = parseFloat(d[2]);
    const high  = parseFloat(d[3]);
    const low   = parseFloat(d[4]);
    const close = parseFloat(d[5]);

    // Kraken sends updates live within the minute; treat as "closed" when etime <= now
    const isClosed = closeTime <= Date.now();

    const tick: BtcTick = { timestamp: openTime, open, close, high, low, isClosed };

    if (isClosed) {
      this.closes.push(close);
      if (this.closes.length > this.windowSize) this.closes.shift();
    }

    this.emit('tick', tick);
    this.emit('vol', { vol1m: this.realizedVol1m, ret5m: this.ret5m, ret1m: this.ret1m });
  }

  // ── Binance kline ─────────────────────────────────────────────────────────

  private _handleBinance(raw: string): void {
    const data = JSON.parse(raw);
    if (!data.k) return;

    const k = data.k;
    const tick: BtcTick = {
      timestamp: k.t,
      open:  parseFloat(k.o),
      close: parseFloat(k.c),
      high:  parseFloat(k.h),
      low:   parseFloat(k.l),
      isClosed: k.x,
    };

    if (tick.isClosed) {
      this.closes.push(tick.close);
      if (this.closes.length > this.windowSize) this.closes.shift();
    }

    this.emit('tick', tick);
    this.emit('vol', { vol1m: this.realizedVol1m, ret5m: this.ret5m, ret1m: this.ret1m });
  }

  private async _reconnect(): Promise<void> {
    if (this.reconnectAttempts >= this.maxReconnects) {
      logger.error('BTC feed: max reconnects reached');
      this.emit('fatal', new Error('BTC feed max reconnects'));
      return;
    }
    const delay = Math.min(1000 * 2 ** this.reconnectAttempts, 30_000);
    this.reconnectAttempts++;
    logger.info({ attempt: this.reconnectAttempts, delay }, 'BTC feed reconnecting');
    await sleep(delay);
    await this.connect();
  }

  destroy(): void {
    this.destroyed = true;
    this.ws?.close();
  }
}
