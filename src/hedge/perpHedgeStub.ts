import axios, { AxiosInstance } from 'axios';
import crypto from 'crypto';
import { IHedge } from './hedge';
import { logger } from '../utils/logger';

/**
 * PerpHedgeStub – example Bybit linear perp hedge.
 * TODO: Replace stub REST calls with real signed Bybit V5 API requests.
 * No real keys required to load – all calls are mocked.
 */
export class PerpHedgeStub implements IHedge {
  private http: AxiosInstance;
  private netDelta = 0; // cumulative BTC delta hedged

  constructor(
    private readonly apiKey: string,
    private readonly apiSecret: string,
    private readonly baseUrl = 'https://api.bybit.com'
  ) {
    this.http = axios.create({ baseURL: baseUrl, timeout: 10_000 });
  }

  async hedgeDelta(deltaBtc: number): Promise<void> {
    if (Math.abs(deltaBtc) < 0.0001) {
      logger.debug('[PerpHedge] delta too small, skipping');
      return;
    }

    const side = deltaBtc > 0 ? 'Buy' : 'Sell';
    const qty = Math.abs(deltaBtc).toFixed(4);

    logger.info({ deltaBtc, side, qty }, '[PerpHedge] Placing hedge order');

    // TODO: Replace with real Bybit V5 signed request
    // const body = { category: 'linear', symbol: 'BTCUSDT', side, orderType: 'Market', qty };
    // const signed = this._sign(body);
    // const res = await this.http.post('/v5/order/create', signed);

    // ── MOCK ─────────────────────────────────────────────────────────────────
    logger.info({ side, qty }, '[PerpHedge][MOCK] Would place Bybit market order');
    this.netDelta += deltaBtc;
    logger.debug({ netDelta: this.netDelta }, '[PerpHedge] Net delta after hedge');
    // ── END MOCK ─────────────────────────────────────────────────────────────
  }

  async close(): Promise<void> {
    if (Math.abs(this.netDelta) < 0.0001) return;
    logger.info({ netDelta: this.netDelta }, '[PerpHedge] Closing hedge position');
    await this.hedgeDelta(-this.netDelta);
  }

  /** TODO: Implement Bybit HMAC-SHA256 signing */
  private _sign(body: Record<string, string>): Record<string, string> {
    const timestamp = Date.now().toString();
    const payload = timestamp + this.apiKey + JSON.stringify(body);
    const signature = crypto
      .createHmac('sha256', this.apiSecret)
      .update(payload)
      .digest('hex');
    return {
      ...body,
      'X-BAPI-API-KEY': this.apiKey,
      'X-BAPI-TIMESTAMP': timestamp,
      'X-BAPI-SIGN': signature,
    };
  }
}
