/// <reference lib="webworker" />

import {
  instantiate,
  type WasiBinding,
} from '@open-spaced-repetition/binding-wasm32-wasip1/workerd';
import wasmAssetUrl from '@open-spaced-repetition/binding-wasm32-wasip1/wasm?url';

export interface OptimizerRevlogInput {
  cardId: string;
  rating: number;
  reviewTime: number;
}

export interface OptimizerWorkerRequest {
  type: 'OPTIMIZE';
  logs: OptimizerRevlogInput[];
  expectedWeightCount: number;
}

export interface OptimizerWorkerResponse {
  type: 'COMPLETE' | 'ERROR';
  weights?: number[];
  error?: string;
}

let cachedBindingPromise: Promise<WasiBinding> | null = null;

async function getWasmBinding(): Promise<WasiBinding> {
  if (!cachedBindingPromise) {
    cachedBindingPromise = (async () => {
      const response = await fetch(wasmAssetUrl);
      if (!response.ok) {
        throw new Error(`Failed to fetch FSRS WASM binary (${response.status})`);
      }
      const bytes = await response.arrayBuffer();
      const module = await WebAssembly.compile(bytes);
      return instantiate(module);
    })();
  }
  return cachedBindingPromise;
}

function buildFsrsItems(binding: WasiBinding, logs: OptimizerRevlogInput[]) {
  const byCard = new Map<string, OptimizerRevlogInput[]>();
  for (const log of logs) {
    if (log.rating < 1 || log.rating > 4 || !Number.isFinite(log.reviewTime)) {
      continue;
    }
    const list = byCard.get(log.cardId);
    if (list) {
      list.push(log);
    } else {
      byCard.set(log.cardId, [log]);
    }
  }

  const items: InstanceType<WasiBinding['FSRSBindingItem']>[] = [];
  const DAY_MS = 86400000;

  for (const cardLogs of byCard.values()) {
    cardLogs.sort((a, b) => a.reviewTime - b.reviewTime);
    if (cardLogs.length < 2) {
      continue;
    }

    const prefixReviews: InstanceType<WasiBinding['FSRSBindingReview']>[] = [];
    let prevTime = cardLogs[0].reviewTime;

    for (let i = 0; i < cardLogs.length; i++) {
      const entry = cardLogs[i];
      const deltaDays = i === 0 ? 0 : Math.max(0, Math.round((entry.reviewTime - prevTime) / DAY_MS));
      prefixReviews.push(new binding.FSRSBindingReview(entry.rating, deltaDays));
      prevTime = entry.reviewTime;

      // Emit training items once at least one elapsed-day transition exists
      if (i > 0) {
        items.push(new binding.FSRSBindingItem([...prefixReviews]));
      }
    }
  }

  return items;
}

self.addEventListener('message', async (event: MessageEvent<OptimizerWorkerRequest>) => {
  const payload = event.data;
  if (!payload || payload.type !== 'OPTIMIZE') {
    return;
  }

  try {
    const binding = await getWasmBinding();
    const items = buildFsrsItems(binding, payload.logs);

    if (items.length < 32) {
      const response: OptimizerWorkerResponse = {
        type: 'ERROR',
        error: 'Not enough multi-review card sequences for parameter optimization yet.',
      };
      self.postMessage(response);
      return;
    }

    const rawWeights = await binding.computeParameters(items, {
      modelVersion: 'FSRS-6',
      enableShortTerm: true,
      numRelearningSteps: 1,
    });

    const weights = Array.from(rawWeights);
    if (
      weights.length !== payload.expectedWeightCount ||
      !weights.every((val) => typeof val === 'number' && Number.isFinite(val))
    ) {
      const response: OptimizerWorkerResponse = {
        type: 'ERROR',
        error: `Unexpected FSRS parameter length (${weights.length}, expected ${payload.expectedWeightCount}).`,
      };
      self.postMessage(response);
      return;
    }

    const response: OptimizerWorkerResponse = {
      type: 'COMPLETE',
      weights,
    };
    self.postMessage(response);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'FSRS WASM optimization failed.';
    const response: OptimizerWorkerResponse = {
      type: 'ERROR',
      error: message,
    };
    self.postMessage(response);
  }
});
