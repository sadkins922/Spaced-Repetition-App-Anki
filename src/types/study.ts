export type CardType = 'basic' | 'cloze' | 'type-in' | 'vocab';

export type DeckSource = 'starter' | 'apkg' | 'custom';

export type FsrsRatingValue = 1 | 2 | 3 | 4; // 1=Again, 2=Hard, 3=Good, 4=Easy

export type FsrsStateValue = 0 | 1 | 2 | 3; // 0=New, 1=Learning, 2=Review, 3=Relearning

export interface VocabLabeledField {
  label: string;
  html: string;
}

export interface VocabCardData {
  wordHtml: string;
  wordPlain: string;
  pos?: string;
  phonetic?: string;
  translations: VocabLabeledField[];
  examples: VocabLabeledField[];
  extraFields: VocabLabeledField[];
}

export interface DeckRecord {
  id: string;
  name: string;
  description: string;
  source: DeckSource;
  createdAt: number;
  lastStudiedAt: number | null;
}

export interface CardRecord {
  id: string;
  deckId: string;
  noteId: string;
  cardType: CardType;
  frontHtml: string;
  backHtml: string;
  plainPromptText: string;
  clozeText?: string;
  clozeIndex?: number;
  expectedAnswer?: string;
  vocab?: VocabCardData;
  tags: string[];
  audioRefs: string[];
  mediaRefs: string[];
  // FSRS scheduling state (mirrors ts-fsrs Card fields serialized for IndexedDB)
  due: number; // epoch ms
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  state: FsrsStateValue;
  last_review: number | null; // epoch ms
}

export interface RevlogRecord {
  id?: number;
  cardId: string;
  deckId: string;
  rating: FsrsRatingValue;
  reviewTime: number; // epoch ms
  elapsedDays: number;
  scheduledDays: number;
  state: FsrsStateValue;
  source: 'local' | 'apkg';
}

export interface MediaRecord {
  key: string; // `${deckId}:${normalizedFilename}`
  deckId: string;
  filename: string;
  mimeType: string;
  blob: Blob;
}

export interface AppSettings {
  fsrsWeights: number[] | null;
  lastOptimizedReviewCount: number;
  lastOptimizedAt: number | null;
  newCardsPerDay: number;
  autoPlayAudio: boolean;
  showExamplesOnFront: boolean;
}

export interface DeckWithCounts extends DeckRecord {
  totalCards: number;
  newCount: number;
  dueCount: number;
  learningCount: number;
}

export type ImportStage =
  | 'idle'
  | 'unzipping'
  | 'database'
  | 'media'
  | 'cards'
  | 'saving'
  | 'complete'
  | 'error';

export interface ImportProgress {
  stage: ImportStage;
  message: string;
  percent: number;
}

export interface ImportSummary {
  decksImported: number;
  primaryDeckId: string;
  primaryDeckName: string;
  cardsImported: number;
  mediaStored: number;
  revlogsImported: number;
  formatDetected: 'anki21b' | 'anki21' | 'anki2';
}

export interface OptimizerStatus {
  running: boolean;
  totalReviews: number;
  threshold: number;
  nextOptimizationAt: number;
  usingCustomWeights: boolean;
  lastOptimizedAt: number | null;
  lastError: string | null;
}

export interface DailyActivityPoint {
  dateKey: string; // YYYY-MM-DD
  label: string;
  total: number;
  passed: number;
}

export interface StatsSnapshot {
  reviewedToday: number;
  todayAccuracy: number | null;
  observedRetention: number | null;
  totalReviewLogs: number;
  totalCards: number;
  stateCounts: {
    new: number;
    learning: number;
    review: number;
    relearning: number;
  };
  averageStabilityDays: number;
  dailyActivity: DailyActivityPoint[];
  streakDays: number;
}
