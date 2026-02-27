import { BookSummary } from '../polymarket/types';
import { SimRound, RoundTracker } from './roundTracker';
import { round } from '../utils/math';

export interface DisplayState {
  market: string;
  endDate: string;
  book: BookSummary;
  pFair: number | null;
  vol1m: number;
  ret5m: number;
  btcPrice: number | null;
  tracker: RoundTracker;
  outputFile: string;
}

const W = 62;
const SEP = '─'.repeat(W);
const DSEP = '═'.repeat(W);

function g(v: number): string {
  const s = (v >= 0 ? '+' : '') + '$' + Math.abs(v).toFixed(2);
  return v >= 0 ? `\x1b[32m${s}\x1b[0m` : `\x1b[31m${s}\x1b[0m`;
}

function timeUntil(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return '\x1b[31mEXPIRED / RESOLVING...\x1b[0m';
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const sec = s % 60;
  const t = m > 0 ? `${m}m ${sec.toString().padStart(2, '0')}s` : `${sec}s`;
  return ms < 30_000 ? `\x1b[33m${t}\x1b[0m` : `\x1b[32m${t}\x1b[0m`;
}

function sideColor(side: string): string {
  if (side === 'YES') return '\x1b[32m▲ YES\x1b[0m';
  if (side === 'NO') return '\x1b[31m▼ NO\x1b[0m';
  return side;
}

function resultColor(r: SimRound): string {
  if (r.result === 'WIN') return `\x1b[32m✓ WIN  ${g(r.pnl)}\x1b[0m`;
  if (r.result === 'LOSS') return `\x1b[31m✗ LOSS ${g(r.pnl)}\x1b[0m`;
  return '\x1b[33m⏳ PENDING\x1b[0m';
}

export function renderDisplay(s: DisplayState): void {
  const out: string[] = [];
  const ln = (x: string) => out.push(x);
  const active = s.tracker.active;
  const summary = s.tracker.summary;
  const recentRounds = s.tracker.completedRounds.slice(-5);

  ln('\x1B[2J\x1B[0f');

  ln(`\x1b[36m${DSEP}\x1b[0m`);
  ln(`\x1b[1m\x1b[36m  🤖  POLYMARKET SIM — BTC UP/DOWN 5M\x1b[0m`);
  ln(`\x1b[36m${DSEP}\x1b[0m`);

  // Market info
  const q = s.market.length > W - 12 ? s.market.slice(0, W - 15) + '...' : s.market;
  ln(`  \x1b[1mMarket :\x1b[0m ${q}`);
  ln(`  \x1b[1mExpires:\x1b[0m ${timeUntil(s.endDate)}`);

  ln(`\x1b[36m${SEP}\x1b[0m`);

  // Market data
  ln(`  \x1b[1mMARKET DATA\x1b[0m`);
  const bb = s.book.bestBid !== null ? s.book.bestBid.toFixed(3) : '---';
  const ba = s.book.bestAsk !== null ? s.book.bestAsk.toFixed(3) : '---';
  const bm = s.book.mid !== null ? s.book.mid.toFixed(3) : '---';
  const bs = s.book.spread !== null ? s.book.spread.toFixed(3) : '---';
  ln(`  YES   bid: \x1b[33m${bb}\x1b[0m  ask: \x1b[33m${ba}\x1b[0m  mid: ${bm}  spread: ${bs}`);

  const fairStr = s.pFair !== null ? s.pFair.toFixed(4) : '---';
  const volPct = (s.vol1m * 100).toFixed(1) + '%';
  const retPct = (s.ret5m * 100 >= 0 ? '+' : '') + (s.ret5m * 100).toFixed(3) + '%';
  const retColor = s.ret5m >= 0 ? '\x1b[32m' : '\x1b[31m';
  ln(`  p_fair: \x1b[35m${fairStr}\x1b[0m   vol: ${volPct}   5m ret: ${retColor}${retPct}\x1b[0m`);

  if (s.btcPrice !== null) {
    ln(`  BTC: \x1b[1m$${s.btcPrice.toLocaleString('en-US', { minimumFractionDigits: 2 })}\x1b[0m`);
  }

  ln(`\x1b[36m${SEP}\x1b[0m`);

  // Current round
  ln(`  \x1b[1mCURRENT ROUND\x1b[0m  #${summary.totalRounds + (active ? 0 : 1)}`);
  if (active) {
    ln(`  Side : ${sideColor(active.sideTaken)}`);
    ln(`  Entry: \x1b[33m${active.entryPrice.toFixed(3)}\x1b[0m  Bet: $${active.betSize}`);
    if (active.btcPriceAtEntry) {
      ln(`  BTC at entry: $${active.btcPriceAtEntry.toLocaleString('en-US', { minimumFractionDigits: 2 })}`);
    }
    ln(`  Status: \x1b[33m⏳ Waiting for resolution...\x1b[0m`);
  } else {
    ln(`  \x1b[90mWaiting for next market...\x1b[0m`);
  }

  ln(`\x1b[36m${SEP}\x1b[0m`);

  // Results summary
  ln(`  \x1b[1mRESULTS\x1b[0m`);
  ln(`  Rounds: ${summary.totalRounds}   Bets: ${summary.bets}   Wins: \x1b[32m${summary.wins}\x1b[0m   Losses: \x1b[31m${summary.losses}\x1b[0m`);
  ln(`  Win rate: \x1b[1m${summary.winRate}\x1b[0m`);
  ln(`  Total P&L: \x1b[1m${g(summary.totalPnl)}\x1b[0m   Avg/round: ${g(summary.avgPnlPerRound)}`);
  ln(`  Best: ${g(summary.bestRound)}   Worst: ${g(summary.worstRound)}   MaxDD: \x1b[31m$${summary.maxDrawdown.toFixed(2)}\x1b[0m   Loss streak: ${summary.longestLossStreak}`);

  // Recent rounds (side is always YES or NO — no skip)
  if (recentRounds.length > 0) {
    ln(`\x1b[36m${SEP}\x1b[0m`);
    ln(`  \x1b[1mRECENT ROUNDS\x1b[0m`);
    for (const r of recentRounds) {
      const side = r.sideTaken === 'YES' ? '▲YES' : '▼NO ';
      ln(`  #${r.roundId.toString().padStart(3)}  ${side}  @ ${r.entryPrice.toFixed(3)}  ${resultColor(r)}`);
    }
  }

  ln(`\x1b[36m${DSEP}\x1b[0m`);
  ln(`  \x1b[2mResults → ${s.outputFile}\x1b[0m`);
  ln(`\x1b[36m${DSEP}\x1b[0m`);

  process.stdout.write(out.join('\n') + '\n');
}
