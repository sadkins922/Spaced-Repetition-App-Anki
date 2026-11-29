import Dexie, { type Table } from 'dexie';
import { buildStarterDeckData, STARTER_DECK_ID } from '../data/starterDeck';
import type {
  CardRecord,
  DailyActivityPoint,
  DeckRecord,
  DeckWithCounts,
  MediaRecord,
  RevlogRecord,
  StatsSnapshot,
} from '../types/study';
import { loadAppSettings } from '../services/settingsStorage';

export class LexiconDB extends Dexie {
  decks!: Table<DeckRecord, string>;
  cards!: Table<CardRecord, string>;
  revlog!: Table<RevlogRecord, number>;
  media!: Table<MediaRecord, string>;

  constructor() {
    super('LexiconSpacedRepetitionDB');
    this.version(1).stores({
      decks: 'id, name, createdAt, lastStudiedAt',
      cards: 'id, deckId, noteId, due, state, [deckId+due]',
      revlog: '++id, cardId, deckId, reviewTime, source',
      media: 'key, deckId, filename',
    });
    this.version(2).stores({
      decks: 'id, name, createdAt, lastStudiedAt',
      cards: 'id, deckId, noteId, cardType, due, state, [deckId+due]',
      revlog: '++id, cardId, deckId, reviewTime, source',
      media: 'key, deckId, filename',
    });
  }
}

export const db = new LexiconDB();

const STARTER_SEEDED_FLAG = 'lexicon_starter_seeded_v1';

export async function ensureStarterDeckSeeded(): Promise<void> {
  const existingDeckCount = await db.decks.count();
  const alreadySeeded = window.localStorage.getItem(STARTER_SEEDED_FLAG) === '1';

  if (existingDeckCount > 0 || alreadySeeded) {
    return;
  }

  const { deck, cards } = buildStarterDeckData();
  await db.transaction('rw', db.decks, db.cards, async () => {
    const stillEmpty = (await db.decks.count()) === 0;
    if (!stillEmpty) return;
    await db.decks.put(deck);
    await db.cards.bulkPut(cards);
  });

  try {
    window.localStorage.setItem(STARTER_SEEDED_FLAG, '1');
  } catch {
    // Ignore localStorage failures
  }
}

export async function restoreStarterDeck(): Promise<void> {
  const { deck, cards } = buildStarterDeckData();
  await db.transaction('rw', db.decks, db.cards, db.revlog, async () => {
    await db.decks.put(deck);
    await db.cards.where('deckId').equals(STARTER_DECK_ID).delete();
    await db.cards.bulkPut(cards);
  });
}

export async function listDecksWithCounts(nowMs = Date.now()): Promise<DeckWithCounts[]> {
  const [decks, allCards] = await Promise.all([
    db.decks.orderBy('createdAt').reverse().toArray(),
    db.cards.toArray(),
  ]);

  const map = new Map<
    string,
    { totalCards: number; newCount: number; dueCount: number; learningCount: number }
  >();

  for (const card of allCards) {
    let bucket = map.get(card.deckId);
    if (!bucket) {
      bucket = { totalCards: 0, newCount: 0, dueCount: 0, learningCount: 0 };
      map.set(card.deckId, bucket);
    }
    bucket.totalCards += 1;
    if (card.state === 0) {
      bucket.newCount += 1;
    } else if (card.due <= nowMs) {
      if (card.state === 1 || card.state === 3) {
        bucket.learningCount += 1;
      } else {
        bucket.dueCount += 1;
      }
    }
  }

  return decks.map((deck) => {
    const counts = map.get(deck.id) ?? {
      totalCards: 0,
      newCount: 0,
      dueCount: 0,
      learningCount: 0,
    };
    return {
      ...deck,
      ...counts,
    };
  });
}

export async function getStudyQueueForDeck(
  deckId: string,
  nowMs = Date.now(),
): Promise<CardRecord[]> {
  const settings = loadAppSettings();
  const deckCards = await db.cards.where('deckId').equals(deckId).toArray();

  const dueLearning: CardRecord[] = [];
  const dueReview: CardRecord[] = [];
  const newCards: CardRecord[] = [];

  for (const card of deckCards) {
    if (card.state === 0) {
      newCards.push(card);
    } else if (card.due <= nowMs) {
      if (card.state === 1 || card.state === 3) {
        dueLearning.push(card);
      } else {
        dueReview.push(card);
      }
    }
  }

  dueLearning.sort((a, b) => a.due - b.due);
  dueReview.sort((a, b) => a.due - b.due);
  newCards.sort((a, b) => a.due - b.due);

  // Count new cards already introduced today for this deck
  const startOfDay = new Date(nowMs);
  startOfDay.setHours(0, 0, 0, 0);
  const introducedToday = await db.revlog
    .where('reviewTime')
    .aboveOrEqual(startOfDay.getTime())
    .filter((entry) => entry.deckId === deckId && entry.state === 0)
    .count();

  const remainingNewQuota = Math.max(0, settings.newCardsPerDay - introducedToday);
  const selectedNew = newCards.slice(0, remainingNewQuota);

  return [...dueLearning, ...dueReview, ...selectedNew];
}

export async function commitCardReview(
  updatedCard: CardRecord,
  revlogEntry: Omit<RevlogRecord, 'id'>,
): Promise<number> {
  let totalRevlogCount = 0;
  await db.transaction('rw', db.cards, db.revlog, db.decks, async () => {
    await db.cards.put(updatedCard);
    await db.revlog.add(revlogEntry);
    await db.decks.update(updatedCard.deckId, { lastStudiedAt: revlogEntry.reviewTime });
    totalRevlogCount = await db.revlog.count();
  });
  return totalRevlogCount;
}

export async function deleteDeckCascade(deckId: string): Promise<void> {
  await db.transaction('rw', db.decks, db.cards, db.revlog, db.media, async () => {
    await db.cards.where('deckId').equals(deckId).delete();
    await db.revlog.where('deckId').equals(deckId).delete();
    await db.media.where('deckId').equals(deckId).delete();
    await db.decks.delete(deckId);
  });
}

export async function renameDeck(deckId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) return;
  await db.decks.update(deckId, { name: trimmed });
}

export async function deleteSingleCard(cardId: string): Promise<void> {
  await db.transaction('rw', db.cards, db.revlog, async () => {
    await db.revlog.where('cardId').equals(cardId).delete();
    await db.cards.delete(cardId);
  });
}

export async function getCardsForDeck(deckId: string): Promise<CardRecord[]> {
  return db.cards.where('deckId').equals(deckId).toArray();
}

export async function getMediaBlobForDeck(
  deckId: string,
  filename: string,
): Promise<MediaRecord | undefined> {
  return db.media.get(`${deckId}:${filename}`);
}

export async function getMediaBlobsForCard(
  deckId: string,
  filenames: string[],
): Promise<Map<string, Blob>> {
  const result = new Map<string, Blob>();
  if (filenames.length === 0) return result;
  const keys = filenames.map((name) => `${deckId}:${name}`);
  const records = await db.media.bulkGet(keys);
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (rec) {
      result.set(filenames[i], rec.blob);
    }
  }
  return result;
}

function toLocalDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function computeStatsSnapshot(nowMs = Date.now()): Promise<StatsSnapshot> {
  const [cards, logs] = await Promise.all([db.cards.toArray(), db.revlog.toArray()]);

  const stateCounts = {
    new: 0,
    learning: 0,
    review: 0,
    relearning: 0,
  };
  let stabilitySum = 0;
  let stabilityCount = 0;

  for (const card of cards) {
    if (card.state === 0) stateCounts.new += 1;
    else if (card.state === 1) stateCounts.learning += 1;
    else if (card.state === 2) stateCounts.review += 1;
    else stateCounts.relearning += 1;

    if (card.reps > 0 && card.stability > 0) {
      stabilitySum += card.stability;
      stabilityCount += 1;
    }
  }

  const todayKey = toLocalDateKey(nowMs);
  let reviewedToday = 0;
  let todayPassed = 0;
  let matureTotal = 0;
  let maturePassed = 0;

  const dailyBuckets = new Map<string, { total: number; passed: number }>();
  const activeDates = new Set<string>();

  for (const log of logs) {
    const key = toLocalDateKey(log.reviewTime);
    activeDates.add(key);

    const isPass = log.rating >= 2;
    if (key === todayKey) {
      reviewedToday += 1;
      if (isPass) todayPassed += 1;
    }

    // Observed retention: recall rate on Review-state cards (or all non-new cards if few review logs exist)
    if (log.state === 2) {
      matureTotal += 1;
      if (isPass) maturePassed += 1;
    }

    const bucket = dailyBuckets.get(key) ?? { total: 0, passed: 0 };
    bucket.total += 1;
    if (isPass) bucket.passed += 1;
    dailyBuckets.set(key, bucket);
  }

  // Fallback retention over all logged reviews if no mature (state=2) reviews exist yet
  let observedRetention: number | null = null;
  if (matureTotal > 0) {
    observedRetention = Math.round((maturePassed / matureTotal) * 100);
  } else if (logs.length > 0) {
    const allPassed = logs.filter((l) => l.rating >= 2).length;
    observedRetention = Math.round((allPassed / logs.length) * 100);
  }

  const todayAccuracy =
    reviewedToday > 0 ? Math.round((todayPassed / reviewedToday) * 100) : null;

  // Build last 30 days activity series
  const dailyActivity: DailyActivityPoint[] = [];
  const todayMidnight = new Date(nowMs);
  todayMidnight.setHours(0, 0, 0, 0);

  for (let offset = 29; offset >= 0; offset--) {
    const d = new Date(todayMidnight.getTime() - offset * 86400000);
    const key = toLocalDateKey(d.getTime());
    const bucket = dailyBuckets.get(key) ?? { total: 0, passed: 0 };
    const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    dailyActivity.push({
      dateKey: key,
      label,
      total: bucket.total,
      passed: bucket.passed,
    });
  }

  // Calculate consecutive study streak ending today or yesterday
  let streakDays = 0;
  let cursor = new Date(todayMidnight.getTime());
  if (!activeDates.has(toLocalDateKey(cursor.getTime()))) {
    cursor = new Date(cursor.getTime() - 86400000);
  }
  while (activeDates.has(toLocalDateKey(cursor.getTime()))) {
    streakDays += 1;
    cursor = new Date(cursor.getTime() - 86400000);
  }

  return {
    reviewedToday,
    todayAccuracy,
    observedRetention,
    totalReviewLogs: logs.length,
    totalCards: cards.length,
    stateCounts,
    averageStabilityDays: stabilityCount > 0 ? Math.round((stabilitySum / stabilityCount) * 10) / 10 : 0,
    dailyActivity,
    streakDays,
  };
}
