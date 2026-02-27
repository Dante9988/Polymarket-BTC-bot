import axios from 'axios';
import { logger } from '../utils/logger';

const GAMMA_API = 'https://gamma-api.polymarket.com';

export interface MarketInfo {
  conditionId: string;
  yesTokenId: string;
  noTokenId: string;
  question: string;
  endDate: string;
  liquidity: number;
}

/**
 * Fetch the current most-liquid active BTC Up/Down 5m market.
 * Retries up to `retries` times with a delay between attempts.
 */
export async function fetchCurrentBtcMarket(retries = 5, delayMs = 3_000): Promise<MarketInfo> {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await axios.get(`${GAMMA_API}/markets`, {
        params: { active: true, closed: false, limit: 200, order: 'liquidity', ascending: false },
        timeout: 10_000,
      });

      const markets: any[] = Array.isArray(res.data) ? res.data : [];

      const btcMarkets = markets.filter((m) =>
        m.acceptingOrders &&
        m.enableOrderBook &&
        !m.closed &&
        m.active &&
        (
          m.question?.toLowerCase().includes('bitcoin up or down') ||
          (m.slug?.includes('btc-updown-5m'))
        )
      );

      if (btcMarkets.length === 0) {
        logger.warn({ attempt }, 'No active BTC Up/Down 5m markets found, retrying...');
      } else {
        btcMarkets.sort((a, b) => (b.liquidityNum ?? 0) - (a.liquidityNum ?? 0));
        const m = btcMarkets[0];
        const tokenIds: string[] = JSON.parse(m.clobTokenIds ?? '[]');

        if (tokenIds.length < 2) {
          logger.warn({ m }, 'Market missing token IDs, retrying...');
        } else {
          const info: MarketInfo = {
            conditionId: m.conditionId,
            yesTokenId: tokenIds[0],
            noTokenId: tokenIds[1],
            question: m.question ?? '',
            endDate: m.endDate ?? m.endDateIso ?? '',
            liquidity: m.liquidityNum ?? 0,
          };
          logger.info({ info }, 'Discovered BTC Up/Down 5m market');
          return info;
        }
      }
    } catch (err) {
      logger.error({ err, attempt }, 'Error fetching BTC market from Gamma API');
    }

    if (attempt < retries) {
      logger.info({ delayMs, attempt }, 'Waiting before retry...');
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  throw new Error('Could not discover an active BTC Up/Down 5m market after all retries');
}
