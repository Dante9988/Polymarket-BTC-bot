import dotenv from 'dotenv';
dotenv.config();

function requireEnv(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}`);
  return val;
}

function optionalEnv(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

export const config = {
  sim: {
    // SIM_MODE=true → paper trading with fill simulation (no real orders sent)
    enabled: optionalEnv('SIM_MODE', 'true') !== 'false',
    displayRefreshMs: parseInt(optionalEnv('DISPLAY_REFRESH_MS', '2000'), 10),
    betSizeUsd: parseFloat(optionalEnv('SIM_BET_SIZE', optionalEnv('ORDER_SIZE_USD', '20'))),
    feeRate: parseFloat(optionalEnv('SIM_FEE_RATE', '0.02')),
  },
  polymarket: {
    wsUrl: optionalEnv('POLYMARKET_WS_URL', 'wss://ws-subscriptions-clob.polymarket.com/ws/market'),
    restUrl: optionalEnv('POLYMARKET_REST_URL', 'https://clob.polymarket.com'),
    // MARKET_ID / ASSET_ID are auto-discovered at startup if not set
    marketId: optionalEnv('MARKET_ID', ''),
    assetId: optionalEnv('ASSET_ID', ''),
    privateKey: optionalEnv('PRIVATE_KEY', ''),
    apiKey: optionalEnv('API_KEY', ''),
    apiSecret: optionalEnv('API_SECRET', ''),
    apiPassphrase: optionalEnv('API_PASSPHRASE', ''),
    chainId: parseInt(optionalEnv('CHAIN_ID', '137'), 10),
  },
  btc: {
    feedWsUrl: optionalEnv('BTC_FEED_WS_URL', 'wss://stream.binance.com:9443/ws/btcusdt@kline_1m'),
  },
  strategy: {
    edgeBps: parseInt(optionalEnv('EDGE_BPS', '150'), 10),
    orderSizeUsd: parseFloat(optionalEnv('ORDER_SIZE_USD', '20')),
    maxGrossUsd: parseFloat(optionalEnv('MAX_GROSS_USD', '200')),
    maxPositionUsd: parseFloat(optionalEnv('MAX_POSITION_USD', '100')),
    requoteMs: parseInt(optionalEnv('REQUOTE_MS', '5000'), 10),
    tpBps: parseInt(optionalEnv('TP_BPS', '200'), 10),
  },
  risk: {
    volPauseThreshold: parseFloat(optionalEnv('VOL_PAUSE_THRESHOLD', '2.0')),
    spreadPauseThreshold: parseFloat(optionalEnv('SPREAD_PAUSE_THRESHOLD', '0.15')),
    maxConsecutiveErrors: parseInt(optionalEnv('MAX_CONSECUTIVE_ERRORS', '5'), 10),
    maxOpenOrders: parseInt(optionalEnv('MAX_OPEN_ORDERS', '4'), 10),
  },
  hedge: {
    enabled: optionalEnv('HEDGE_ENABLED', 'false') === 'true',
    exchange: optionalEnv('HEDGE_EXCHANGE', 'bybit'),
    apiKey: optionalEnv('HEDGE_API_KEY', ''),
    apiSecret: optionalEnv('HEDGE_API_SECRET', ''),
  },
} as const;

export type Config = typeof config;
