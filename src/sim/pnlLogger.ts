import fs from 'fs';
import path from 'path';
import { RoundTracker } from './roundTracker';
import { logger } from '../utils/logger';

/**
 * PnlLogger — writes round-based simulation results to a JSON file.
 * Updates the file after every round completes.
 */
export class PnlLogger {
  private readonly outputPath: string;

  constructor(outputDir = process.cwd()) {
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    this.outputPath = path.join(outputDir, `sim_results_${ts}.json`);
  }

  get outputFile(): string {
    return this.outputPath;
  }

  /**
   * Write current state of the round tracker to JSON file.
   * Called after every round start/resolve.
   */
  flush(tracker: RoundTracker): void {
    try {
      const data = tracker.toJSON();
      fs.writeFileSync(this.outputPath, JSON.stringify(data, null, 2));
    } catch (err) {
      logger.warn({ err }, 'Failed to write sim results JSON');
    }
  }
}
