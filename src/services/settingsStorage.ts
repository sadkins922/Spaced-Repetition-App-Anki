import { default_w } from 'ts-fsrs';
import { checkFSRS6Parameters } from 'ts-fsrs/models/fsrs-6';
import type { AppSettings } from '../types/study';

const STORAGE_KEY = 'lexicon_settings_v1';

export const EXPECTED_FSRS_WEIGHT_COUNT = default_w.length;

export const DEFAULT_APP_SETTINGS: AppSettings = {
  fsrsWeights: null,
  lastOptimizedReviewCount: 0,
  lastOptimizedAt: null,
  newCardsPerDay: 20,
  autoPlayAudio: true,
  showExamplesOnFront: false,
};

export function validateFsrsWeights(weights: unknown): number[] | null {
  if (!Array.isArray(weights) || weights.length !== EXPECTED_FSRS_WEIGHT_COUNT) {
    return null;
  }
  const numeric: number[] = [];
  for (const item of weights) {
    if (typeof item !== 'number' || !Number.isFinite(item)) {
      return null;
    }
    numeric.push(item);
  }
  try {
    const checked = checkFSRS6Parameters(numeric);
    if (checked.length !== EXPECTED_FSRS_WEIGHT_COUNT) {
      return null;
    }
    return Array.from(checked);
  } catch {
    return null;
  }
}

export function loadAppSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_APP_SETTINGS };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const validatedWeights =
      parsed.fsrsWeights !== undefined && parsed.fsrsWeights !== null
        ? validateFsrsWeights(parsed.fsrsWeights)
        : null;

    return {
      fsrsWeights: validatedWeights,
      lastOptimizedReviewCount:
        typeof parsed.lastOptimizedReviewCount === 'number' &&
        Number.isFinite(parsed.lastOptimizedReviewCount) &&
        parsed.lastOptimizedReviewCount >= 0
          ? Math.floor(parsed.lastOptimizedReviewCount)
          : 0,
      lastOptimizedAt:
        typeof parsed.lastOptimizedAt === 'number' && Number.isFinite(parsed.lastOptimizedAt)
          ? parsed.lastOptimizedAt
          : null,
      newCardsPerDay:
        typeof parsed.newCardsPerDay === 'number' &&
        Number.isFinite(parsed.newCardsPerDay) &&
        parsed.newCardsPerDay >= 1 &&
        parsed.newCardsPerDay <= 200
          ? Math.floor(parsed.newCardsPerDay)
          : DEFAULT_APP_SETTINGS.newCardsPerDay,
      autoPlayAudio:
        typeof parsed.autoPlayAudio === 'boolean'
          ? parsed.autoPlayAudio
          : DEFAULT_APP_SETTINGS.autoPlayAudio,
      showExamplesOnFront:
        typeof parsed.showExamplesOnFront === 'boolean'
          ? parsed.showExamplesOnFront
          : DEFAULT_APP_SETTINGS.showExamplesOnFront,
    };
  } catch {
    return { ...DEFAULT_APP_SETTINGS };
  }
}

export function saveAppSettings(next: AppSettings): void {
  const sanitized: AppSettings = {
    ...next,
    fsrsWeights: next.fsrsWeights ? validateFsrsWeights(next.fsrsWeights) : null,
  };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota errors on lightweight settings
  }
}

export function updateAppSettings(patch: Partial<AppSettings>): AppSettings {
  const current = loadAppSettings();
  const merged: AppSettings = {
    ...current,
    ...patch,
  };
  if ('fsrsWeights' in patch) {
    merged.fsrsWeights = patch.fsrsWeights ? validateFsrsWeights(patch.fsrsWeights) : null;
  }
  saveAppSettings(merged);
  return merged;
}
