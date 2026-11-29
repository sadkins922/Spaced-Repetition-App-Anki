import { db } from '../db/database';
import type { OptimizerStatus } from '../types/study';
import type {
  OptimizerWorkerRequest,
  OptimizerWorkerResponse,
} from '../workers/fsrsOptimizer.worker';
import {
  EXPECTED_FSRS_WEIGHT_COUNT,
  loadAppSettings,
  updateAppSettings,
  validateFsrsWeights,
} from './settingsStorage';

export const INITIAL_OPTIMIZATION_THRESHOLD = 400;
export const REOPTIMIZATION_INTERVAL = 500;

type StatusListener = (status: OptimizerStatus) => void;

class OptimizerManager {
  private worker: Worker | null = null;
  private running = false;
  private lastError: string | null = null;
  private listeners = new Set<StatusListener>();

  subscribe(listener: StatusListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async getStatus(): Promise<OptimizerStatus> {
    const totalReviews = await db.revlog.count();
    return this.buildStatus(totalReviews);
  }

  private buildStatus(totalReviews: number): OptimizerStatus {
    const settings = loadAppSettings();
    const nextOptimizationAt =
      settings.lastOptimizedReviewCount === 0
        ? INITIAL_OPTIMIZATION_THRESHOLD
        : settings.lastOptimizedReviewCount + REOPTIMIZATION_INTERVAL;

    return {
      running: this.running,
      totalReviews,
      threshold: INITIAL_OPTIMIZATION_THRESHOLD,
      nextOptimizationAt,
      usingCustomWeights: settings.fsrsWeights !== null,
      lastOptimizedAt: settings.lastOptimizedAt,
      lastError: this.lastError,
    };
  }

  private async emit(totalReviews?: number): Promise<void> {
    const count = totalReviews ?? (await db.revlog.count());
    const status = this.buildStatus(count);
    for (const listener of this.listeners) {
      listener(status);
    }
  }

  async checkAndTriggerIfEligible(knownTotalReviews?: number): Promise<void> {
    if (this.running) {
      return;
    }

    const totalReviews = knownTotalReviews ?? (await db.revlog.count());
    const settings = loadAppSettings();

    const shouldRun =
      totalReviews >= INITIAL_OPTIMIZATION_THRESHOLD &&
      (settings.lastOptimizedReviewCount === 0 ||
        totalReviews >= settings.lastOptimizedReviewCount + REOPTIMIZATION_INTERVAL);

    if (!shouldRun) {
      await this.emit(totalReviews);
      return;
    }

    this.startBackgroundOptimization(totalReviews);
  }

  private async startBackgroundOptimization(reviewCountAtStart: number): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.lastError = null;
    await this.emit(reviewCountAtStart);

    try {
      const allLogs = await db.revlog.orderBy('reviewTime').toArray();
      const compactLogs = allLogs.map((entry) => ({
        cardId: entry.cardId,
        rating: entry.rating,
        reviewTime: entry.reviewTime,
      }));

      if (!this.worker) {
        this.worker = new Worker(
          new URL('../workers/fsrsOptimizer.worker.ts', import.meta.url),
          { type: 'module' },
        );
      }

      const worker = this.worker;

      const weights = await new Promise<number[]>((resolve, reject) => {
        const handleMessage = (event: MessageEvent<OptimizerWorkerResponse>) => {
          cleanup();
          if (event.data?.type === 'COMPLETE' && event.data.weights) {
            resolve(event.data.weights);
          } else {
            reject(new Error(event.data?.error ?? 'FSRS optimization did not return weights.'));
          }
        };

        const handleError = (err: ErrorEvent) => {
          cleanup();
          reject(new Error(err.message || 'FSRS optimizer worker encountered an error.'));
        };

        const cleanup = () => {
          worker.removeEventListener('message', handleMessage);
          worker.removeEventListener('error', handleError);
        };

        worker.addEventListener('message', handleMessage);
        worker.addEventListener('error', handleError);

        const request: OptimizerWorkerRequest = {
          type: 'OPTIMIZE',
          logs: compactLogs,
          expectedWeightCount: EXPECTED_FSRS_WEIGHT_COUNT,
        };
        worker.postMessage(request);
      });

      // Strict validation against ts-fsrs expected w length & bounds before persisting
      const validated = validateFsrsWeights(weights);
      if (!validated) {
        throw new Error(
          `Optimized weights failed ts-fsrs validation (expected ${EXPECTED_FSRS_WEIGHT_COUNT} valid numbers).`,
        );
      }

      updateAppSettings({
        fsrsWeights: validated,
        lastOptimizedReviewCount: reviewCountAtStart,
        lastOptimizedAt: Date.now(),
      });
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Background optimization skipped.';
      // Advance checkpoint on non-fatal insufficient-sequence errors so it retries at the next milestone
      updateAppSettings({
        lastOptimizedReviewCount: reviewCountAtStart,
      });
    } finally {
      this.running = false;
      await this.emit();
    }
  }
}

export const optimizerManager = new OptimizerManager();
