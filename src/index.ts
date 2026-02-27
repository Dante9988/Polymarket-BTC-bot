import { config } from './config';
import { logger } from './utils/logger';
import { sleep } from './utils/sleep';
import { PolymarketClient } from './polymarket/client';
import { BtcFeed } from './feeds/btcFeed';
import { fetchCurrentBtcMarket, MarketInfo } from './polymarket/marketDiscovery';
import { computeFairValue } from './strategy/fairValue';
import { RoundTracker } from './sim/roundTracker';
import { PnlLogger } from './sim/pnlLogger';
import { renderDisplay, DisplayState } from './sim/display';
import { BookSummary } from './polymarket/types';

// ── State ──────────────────────────────────────────────────────────────────────

let vol1m = 0;
let ret5m = 0;
let ret1m = 0;
let latestBook: BookSummary = {
  bestBid: null,
  bestAsk: null,
  mid: null,
  spread: null,
  imbalance: null,
  imbalanceTop1: null,
  imbalanceTop5: null,
  imbalanceTop10: null,
};
let currentMarket: MarketInfo | null = null;
let btcPrice: number | null = null;

// ── Simulation components ──────────────────────────────────────────────────────

const tracker = new RoundTracker({
  betSizeUsd: config.sim.betSizeUsd,
  feeRate: config.sim.feeRate,
  maxPositionUsd: config.strategy.maxPositionUsd,
});

const pnlLogger = new PnlLogger(process.cwd());

// ── Main ───────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  logger.info('Starting Polymarket Round-Based Simulator');
  logger.info({
    betSize: config.sim.betSizeUsd,
    feeRate: config.sim.feeRate,
    maxPositionUsd: config.strategy.maxPositionUsd,
  }, 'Simulation config');
  logger.info(`Results will be saved to: ${pnlLogger.outputFile}`);

  // ── Discover current BTC Up/Down 5m market ─────────────────────────────────
  logger.info('Discovering current BTC Up/Down 5m market...');
  currentMarket = await fetchCurrentBtcMarket();
  logger.info({ market: currentMarket.question, endDate: currentMarket.endDate }, 'Market ready');

  // ── BTC feed ──────────────────────────────────────────────────────────────
  const btcFeed = new BtcFeed(config.btc.feedWsUrl);
  btcFeed.on('vol', (data: { vol1m: number; ret5m: number; ret1m: number }) => {
    vol1m = data.vol1m;
    ret5m = data.ret5m;
    ret1m = data.ret1m ?? 0;
  });
  btcFeed.on('tick', (tick: { close: number }) => {
    btcPrice = tick.close;
  });
  btcFeed.on('fatal', (err: Error) => {
    logger.error({ err }, 'BTC feed fatal');
    process.exit(1);
  });

  // ── Polymarket client ─────────────────────────────────────────────────────
  const client = new PolymarketClient(config, currentMarket.conditionId, currentMarket.yesTokenId);

  client.on('book', (summary: BookSummary) => {
    latestBook = summary;
  });

  // Handle market resolution → resolve current round and rotate
  client.on('marketResolved', async (winningOutcome: string) => {
    logger.info({ winningOutcome }, 'Market resolved!');

    // Resolve current round
    const completed = tracker.resolve(winningOutcome, btcPrice);
    if (completed) {
      pnlLogger.flush(tracker);
      logger.info({
        round: completed.roundId,
        result: completed.result,
        pnl: completed.pnl,
        runningPnl: completed.runningPnl,
      }, `Round ${completed.roundId} resolved`);
    }

    // Rotate to next market
    await rotateToNextMarket(client);

    // Wait a few seconds for stable book data, then start next round
    await sleep(5_000);
    startNewRound(client);
  });

  client.on('fatal', (err: Error) => {
    logger.error({ err }, 'Polymarket WS fatal');
    process.exit(1);
  });

  // ── Connect ────────────────────────────────────────────────────────────────
  logger.info('Connecting to feeds...');
  await Promise.all([client.connect(), btcFeed.connect()]);
  logger.info('All feeds connected');

  // Wait for initial book data
  logger.info('Waiting for stable book data...');
  await sleep(5_000);

  // Start first round
  startNewRound(client);

  // ── Periodic performance stats ─────────────────────────────────────────────
  const STATS_INTERVAL_MS = 60_000;
  setInterval(() => {
    const s = tracker.summary;
    logger.info({
      event: 'performance_stats',
      totalRounds: s.totalRounds,
      bets: s.bets,
      wins: s.wins,
      losses: s.losses,
      winRate: s.winRate,
      totalPnl: s.totalPnl,
      avgPnlPerRound: s.avgPnlPerRound,
      maxDrawdown: s.maxDrawdown,
      longestLossStreak: s.longestLossStreak,
    }, 'Performance stats');
  }, STATS_INTERVAL_MS);

  // ── Live display loop ──────────────────────────────────────────────────────
  const displayInterval = setInterval(() => {
    if (!currentMarket) return;

    const { pFair } = computeFairValue({
      mid: latestBook.mid,
      imbalanceTop1: latestBook.imbalanceTop1 ?? null,
      imbalanceTop10: latestBook.imbalanceTop10 ?? null,
      tradeFlow: client.getTradeFlow(),
      ret1m,
      vol1m,
    });

    const displayState: DisplayState = {
      market: currentMarket.question,
      endDate: currentMarket.endDate,
      book: latestBook,
      pFair,
      vol1m,
      ret5m,
      btcPrice,
      tracker,
      outputFile: pnlLogger.outputFile,
    };

    renderDisplay(displayState);
  }, config.sim.displayRefreshMs);

  // ── Keep alive ─────────────────────────────────────────────────────────────
  // The event loop stays alive via WebSocket connections and the display interval.
  // We just need to prevent main() from returning.
  await new Promise<void>(() => {
    // Never resolves — keeps the process alive
  });
}

// ── Round Management ──────────────────────────────────────────────────────────

function startNewRound(client: PolymarketClient): void {
  if (!currentMarket) return;

  // Only skip if market has already expired (no other skip logic — one bet per round)
  const timeLeft = new Date(currentMarket.endDate).getTime() - Date.now();
  if (timeLeft < 0) {
    logger.info({ timeLeftMs: timeLeft }, 'Market already expired, waiting for next one');
    return;
  }

  // One bet per round; fair value uses microstructure (book, trade flow, ret1m, vol scaling)
  tracker.startRound(
    currentMarket.question,
    currentMarket.endDate,
    latestBook,
    ret5m,
    btcPrice,
    ret1m,
    vol1m,
    client.getTradeFlow()
  );

  pnlLogger.flush(tracker);
}

// ── Market Rotation ────────────────────────────────────────────────────────────

async function rotateToNextMarket(client: PolymarketClient): Promise<void> {
  logger.info('Rotating to next BTC Up/Down 5m market...');

  for (let attempt = 1; attempt <= 30; attempt++) {
    await sleep(5_000);
    try {
      const next = await fetchCurrentBtcMarket();
      if (next.conditionId !== currentMarket?.conditionId) {
        currentMarket = next;
        client.resubscribe(next.conditionId, next.yesTokenId);
        logger.info({ question: next.question, endDate: next.endDate }, 'Rotated to new market');
        return;
      }
      logger.info({ attempt }, 'Same market still active, waiting...');
    } catch (err) {
      logger.warn({ err, attempt }, 'Error fetching next market, retrying...');
    }
  }

  logger.error('Failed to find next market after 30 attempts');
}

// ── Shutdown ──────────────────────────────────────────────────────────────────

function printFinalSummary(): void {
  const s = tracker.summary;
  console.log('\n\x1b[1mSimulation ended.\x1b[0m');
  console.log(`  Total rounds : ${s.totalRounds}`);
  console.log(`  Bets placed  : ${s.bets}`);
  console.log(`  Wins         : \x1b[32m${s.wins}\x1b[0m`);
  console.log(`  Losses       : \x1b[31m${s.losses}\x1b[0m`);
  console.log(`  Win rate     : \x1b[1m${s.winRate}\x1b[0m`);
  console.log(`  Total P&L    : ${s.totalPnl >= 0 ? '\x1b[32m+' : '\x1b[31m'}$${Math.abs(s.totalPnl).toFixed(2)}\x1b[0m`);
  console.log(`  Avg P&L/rnd  : ${s.avgPnlPerRound >= 0 ? '\x1b[32m+' : '\x1b[31m'}$${Math.abs(s.avgPnlPerRound).toFixed(2)}\x1b[0m`);
  console.log(`  Max drawdown : \x1b[31m$${s.maxDrawdown.toFixed(2)}\x1b[0m`);
  console.log(`  Longest loss streak : ${s.longestLossStreak}`);
  console.log(`  Results      : ${pnlLogger.outputFile}`);
  console.log('');
}

// ── Process Handlers ──────────────────────────────────────────────────────────

process.on('SIGINT', () => {
  logger.info('SIGINT received');
  pnlLogger.flush(tracker);
  printFinalSummary();
  process.exit(0);
});

process.on('SIGTERM', () => {
  logger.info('SIGTERM received');
  pnlLogger.flush(tracker);
  printFinalSummary();
  process.exit(0);
});

process.on('unhandledRejection', (reason) => {
  logger.error({ reason }, 'Unhandled rejection');
});

process.on('uncaughtException', (err) => {
  logger.error({ err }, 'Uncaught exception');
  pnlLogger.flush(tracker);
  process.exit(1);
});

// ── Entry ─────────────────────────────────────────────────────────────────────

main().catch((err) => {
  logger.error({ err }, 'Fatal startup error');
  process.exit(1);
});
