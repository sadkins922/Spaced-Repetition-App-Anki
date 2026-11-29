import {
  createEmptyCard,
  default_w,
  fsrs,
  generatorParameters,
  Rating,
  State,
  type Card as TsFsrsCard,
  type Grade,
} from 'ts-fsrs';
import type { CardRecord, FsrsRatingValue, FsrsStateValue, RevlogRecord } from '../types/study';
import { loadAppSettings } from './settingsStorage';

export const SILENT_TARGET_RETENTION = 0.9;

export interface RatingPreview {
  rating: FsrsRatingValue;
  label: 'Again' | 'Hard' | 'Good' | 'Easy';
  shortcut: '1' | '2' | '3' | '4';
  intervalText: string;
  due: number;
}

export function createScheduler(customWeights?: number[] | null) {
  const weights =
    customWeights && customWeights.length === default_w.length ? customWeights : default_w;

  const params = generatorParameters({
    request_retention: SILENT_TARGET_RETENTION,
    enable_fuzz: true,
    enable_short_term: true,
    maximum_interval: 36500,
    w: weights,
  });

  return fsrs(params);
}

export function getActiveScheduler() {
  const settings = loadAppSettings();
  return createScheduler(settings.fsrsWeights);
}

export function toTsFsrsCard(record: CardRecord): TsFsrsCard {
  return {
    due: new Date(record.due),
    stability: record.stability,
    difficulty: record.difficulty,
    scheduled_days: record.scheduled_days,
    learning_steps: record.learning_steps,
    reps: record.reps,
    lapses: record.lapses,
    state: record.state as State,
    last_review: record.last_review !== null ? new Date(record.last_review) : undefined,
  };
}

export function createInitialFsrsFields(now = Date.now()) {
  const empty = createEmptyCard(new Date(now));
  return {
    due: empty.due.getTime(),
    stability: empty.stability,
    difficulty: empty.difficulty,
    elapsed_days: 0,
    scheduled_days: empty.scheduled_days,
    learning_steps: empty.learning_steps,
    reps: empty.reps,
    lapses: empty.lapses,
    state: empty.state as FsrsStateValue,
    last_review: null as number | null,
  };
}

export function formatIntervalDuration(fromMs: number, dueMs: number): string {
  const diffMs = Math.max(0, dueMs - fromMs);
  const minutes = Math.round(diffMs / 60000);
  if (minutes < 1) {
    return '<1m';
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.round(diffMs / 86400000);
  if (days < 30) {
    return `${days}d`;
  }
  if (days < 365) {
    const months = days / 30;
    return months >= 10 ? `${Math.round(months)}mo` : `${months.toFixed(1)}mo`;
  }
  const years = days / 365;
  return `${years.toFixed(1)}y`;
}

export function getRatingPreviews(card: CardRecord, nowMs = Date.now()): RatingPreview[] {
  const scheduler = getActiveScheduler();
  const fsrsCard = toTsFsrsCard(card);
  const nowDate = new Date(nowMs);
  const preview = scheduler.repeat(fsrsCard, nowDate);

  const items: Array<{
    grade: Grade;
    rating: FsrsRatingValue;
    label: RatingPreview['label'];
    shortcut: RatingPreview['shortcut'];
  }> = [
    { grade: Rating.Again, rating: 1, label: 'Again', shortcut: '1' },
    { grade: Rating.Hard, rating: 2, label: 'Hard', shortcut: '2' },
    { grade: Rating.Good, rating: 3, label: 'Good', shortcut: '3' },
    { grade: Rating.Easy, rating: 4, label: 'Easy', shortcut: '4' },
  ];

  return items.map((item) => {
    const nextCard = preview[item.grade].card;
    const dueMs = nextCard.due.getTime();
    return {
      rating: item.rating,
      label: item.label,
      shortcut: item.shortcut,
      intervalText: formatIntervalDuration(nowMs, dueMs),
      due: dueMs,
    };
  });
}

export function applyFsrsReview(
  card: CardRecord,
  rating: FsrsRatingValue,
  nowMs = Date.now(),
): { updatedCard: CardRecord; revlogEntry: Omit<RevlogRecord, 'id'> } {
  const scheduler = getActiveScheduler();
  const fsrsCard = toTsFsrsCard(card);
  const nowDate = new Date(nowMs);
  const grade = rating as Grade;

  const elapsedDays =
    card.last_review !== null
      ? Math.max(0, (nowMs - card.last_review) / 86400000)
      : 0;

  const result = scheduler.next(fsrsCard, nowDate, grade);
  const next = result.card;

  const updatedCard: CardRecord = {
    ...card,
    due: next.due.getTime(),
    stability: next.stability,
    difficulty: next.difficulty,
    elapsed_days: elapsedDays,
    scheduled_days: next.scheduled_days,
    learning_steps: next.learning_steps,
    reps: next.reps,
    lapses: next.lapses,
    state: next.state as FsrsStateValue,
    last_review: nowMs,
  };

  const revlogEntry: Omit<RevlogRecord, 'id'> = {
    cardId: card.id,
    deckId: card.deckId,
    rating,
    reviewTime: nowMs,
    elapsedDays: Math.round(elapsedDays * 100) / 100,
    scheduledDays: next.scheduled_days,
    state: card.state,
    source: 'local',
  };

  return { updatedCard, revlogEntry };
}

/**
 * Reconstructs FSRS scheduling state from imported Anki revlog history
 * by replaying chronological reviews through ts-fsrs.
 */
export function replayHistoryIntoFsrsCard(
  history: Array<{ rating: FsrsRatingValue; reviewTime: number }>,
  fallbackDueMs?: number,
): ReturnType<typeof createInitialFsrsFields> {
  if (history.length === 0) {
    return createInitialFsrsFields(fallbackDueMs ?? Date.now());
  }

  const sorted = [...history].sort((a, b) => a.reviewTime - b.reviewTime);
  const scheduler = createScheduler(null);
  let current = createEmptyCard(new Date(sorted[0].reviewTime));
  let lastReviewMs: number | null = null;
  let lastElapsedDays = 0;

  for (const entry of sorted) {
    const grade = entry.rating as Grade;
    if (lastReviewMs !== null) {
      lastElapsedDays = Math.max(0, (entry.reviewTime - lastReviewMs) / 86400000);
    }
    const res = scheduler.next(current, new Date(entry.reviewTime), grade);
    current = res.card;
    lastReviewMs = entry.reviewTime;
  }

  return {
    due: current.due.getTime(),
    stability: current.stability,
    difficulty: current.difficulty,
    elapsed_days: Math.round(lastElapsedDays * 100) / 100,
    scheduled_days: current.scheduled_days,
    learning_steps: current.learning_steps,
    reps: current.reps,
    lapses: current.lapses,
    state: current.state as FsrsStateValue,
    last_review: lastReviewMs,
  };
}
