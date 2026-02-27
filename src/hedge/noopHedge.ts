import { IHedge } from './hedge';
import { logger } from '../utils/logger';

/**
 * NoopHedge – default implementation that does nothing.
 * Use when no external hedge is required.
 */
export class NoopHedge implements IHedge {
  async hedgeDelta(deltaBtc: number): Promise<void> {
    logger.debug({ deltaBtc }, '[NoopHedge] hedgeDelta called – no-op');
  }

  async close(): Promise<void> {
    // nothing to close
  }
}
