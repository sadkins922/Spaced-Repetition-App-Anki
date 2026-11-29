import { ArrowLeft, CheckCircle2, RotateCcw, Volume2 } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FC,
  type FormEvent,
} from 'react';
import {
  commitCardReview,
  getCardsForDeck,
  getMediaBlobsForCard,
  getStudyQueueForDeck,
} from '../db/database';
import { studyAudio } from '../services/audioService';
import { applyFsrsReview, getRatingPreviews } from '../services/fsrsService';
import { optimizerManager } from '../services/optimizerManager';
import { loadAppSettings, updateAppSettings } from '../services/settingsStorage';
import type { CardRecord, DeckWithCounts, FsrsRatingValue } from '../types/study';
import {
  bindMediaUrlsToHtml,
  compareTypedAnswer,
  renderClozeHtml,
} from '../utils/cardRender';

interface StudySessionProps {
  decks: DeckWithCounts[];
  activeDeckId: string | null;
  onSelectDeck: (deckId: string) => void;
  onBackToDecks: () => void;
  onOpenStats: () => void;
  onReviewCommitted: () => Promise<void>;
}

const RATING_BUTTON_STYLES: Record<
  FsrsRatingValue,
  { border: string; hover: string; accent: string }
> = {
  1: {
    border: 'border-[#D98282]/35',
    hover: 'hover:border-[#D98282] hover:bg-[#261B1B]',
    accent: 'text-[#D98282]',
  },
  2: {
    border: 'border-[#D4A66A]/35',
    hover: 'hover:border-[#D4A66A] hover:bg-[#262018]',
    accent: 'text-[#D4A66A]',
  },
  3: {
    border: 'border-[#7FB88E]/35',
    hover: 'hover:border-[#7FB88E] hover:bg-[#1B261E]',
    accent: 'text-[#7FB88E]',
  },
  4: {
    border: 'border-[#7AA2C7]/35',
    hover: 'hover:border-[#7AA2C7] hover:bg-[#1A232C]',
    accent: 'text-[#7AA2C7]',
  },
};

export const StudySession: FC<StudySessionProps> = ({
  decks,
  activeDeckId,
  onSelectDeck,
  onBackToDecks,
  onOpenStats,
  onReviewCommitted,
}) => {
  const effectiveDeckId = activeDeckId ?? decks[0]?.id ?? null;
  const activeDeck = decks.find((d) => d.id === effectiveDeckId) ?? null;

  const [queue, setQueue] = useState<CardRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [practiceAllMode, setPracticeAllMode] = useState(false);

  const [revealed, setRevealed] = useState(false);
  const [typedInput, setTypedInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [mediaBlobMap, setMediaBlobMap] = useState<Map<string, Blob>>(new Map());
  const [imageUrlMap, setImageUrlMap] = useState<Map<string, string>>(new Map());

  const [sessionReviewed, setSessionReviewed] = useState(0);
  const [sessionPassed, setSessionPassed] = useState(0);
  const [ratingCounts, setRatingCounts] = useState<Record<FsrsRatingValue, number>>({
    1: 0,
    2: 0,
    3: 0,
    4: 0,
  });

  const [showExamplesOnFront, setShowExamplesOnFront] = useState(
    () => loadAppSettings().showExamplesOnFront,
  );

  const typeInputRef = useRef<HTMLInputElement | null>(null);
  const currentCard = queue[0] ?? null;

  const handleToggleExamplesOnFront = useCallback(() => {
    setShowExamplesOnFront((prev) => {
      const next = !prev;
      updateAppSettings({ showExamplesOnFront: next });
      return next;
    });
  }, []);

  const loadQueue = useCallback(
    async (deckId: string, includeAllCards = false) => {
      setLoading(true);
      setRevealed(false);
      setTypedInput('');
      setPracticeAllMode(includeAllCards);
      const dueCards = await getStudyQueueForDeck(deckId);
      if (dueCards.length > 0 || !includeAllCards) {
        setQueue(dueCards);
      } else {
        const all = await getCardsForDeck(deckId);
        all.sort((a, b) => a.due - b.due);
        setQueue(all);
      }
      setLoading(false);
    },
    [],
  );

  useEffect(() => {
    studyAudio.stop();
    setSessionReviewed(0);
    setSessionPassed(0);
    setRatingCounts({ 1: 0, 2: 0, 3: 0, 4: 0 });
    if (effectiveDeckId) {
      void loadQueue(effectiveDeckId, false);
    } else {
      setQueue([]);
      setLoading(false);
    }
    return () => {
      studyAudio.stop();
    };
  }, [effectiveDeckId, loadQueue]);

  // Load media blobs on demand for the active card and revoke all object URLs on card change or unmount
  useEffect(() => {
    let cancelled = false;
    const createdUrls: string[] = [];

    studyAudio.stop();

    if (!currentCard || currentCard.mediaRefs.length === 0) {
      setMediaBlobMap(new Map());
      setImageUrlMap(new Map());
      return () => {
        studyAudio.stop();
      };
    }

    void getMediaBlobsForCard(currentCard.deckId, currentCard.mediaRefs).then((blobs) => {
      if (cancelled) return;
      const nextImgUrls = new Map<string, string>();
      blobs.forEach((blob, filename) => {
        if (!currentCard.audioRefs.includes(filename)) {
          const objUrl = URL.createObjectURL(blob);
          createdUrls.push(objUrl);
          nextImgUrls.set(filename, objUrl);
        }
      });
      setMediaBlobMap(blobs);
      setImageUrlMap(nextImgUrls);

      // Auto-play embedded [sound:...] audio when enabled in settings
      const settings = loadAppSettings();
      if (settings.autoPlayAudio && currentCard.audioRefs.length > 0) {
        const primaryAudioBlob = blobs.get(currentCard.audioRefs[0]);
        if (primaryAudioBlob) {
          void studyAudio.playEmbeddedBlob(primaryAudioBlob);
        }
      }
    });

    return () => {
      cancelled = true;
      studyAudio.stop();
      for (const url of createdUrls) {
        URL.revokeObjectURL(url);
      }
    };
  }, [currentCard]);

  // Focus type-in input automatically on type-in cards
  useEffect(() => {
    if (currentCard?.cardType === 'type-in' && !revealed) {
      typeInputRef.current?.focus();
    }
  }, [currentCard, revealed]);

  const hasEmbeddedAudio = useMemo(() => {
    if (!currentCard || currentCard.audioRefs.length === 0) return false;
    return currentCard.audioRefs.some((ref) => mediaBlobMap.has(ref));
  }, [currentCard, mediaBlobMap]);

  const handlePlayAudio = useCallback(() => {
    if (!currentCard) return;

    // 1. Prioritize embedded [sound:...] media blob
    for (const ref of currentCard.audioRefs) {
      const blob = mediaBlobMap.get(ref);
      if (blob) {
        void studyAudio.playEmbeddedBlob(blob);
        return;
      }
    }

    // 2. Fallback to browser Web Speech API (speechSynthesis)
    const textToSpeak =
      currentCard.cardType === 'type-in' && !revealed
        ? currentCard.expectedAnswer || currentCard.plainPromptText
        : currentCard.plainPromptText;

    studyAudio.speakText(textToSpeak);
  }, [currentCard, mediaBlobMap, revealed]);

  const ratingPreviews = useMemo(() => {
    if (!currentCard || !revealed) return [];
    return getRatingPreviews(currentCard, Date.now());
  }, [currentCard, revealed]);

  const typeComparison = useMemo(() => {
    if (!currentCard || currentCard.cardType !== 'type-in' || !revealed) {
      return null;
    }
    return compareTypedAnswer(currentCard.expectedAnswer ?? '', typedInput);
  }, [currentCard, revealed, typedInput]);

  const handleRate = useCallback(
    async (rating: FsrsRatingValue) => {
      if (!currentCard || !revealed || submitting) return;
      setSubmitting(true);
      studyAudio.stop();

      try {
        const nowMs = Date.now();
        const { updatedCard, revlogEntry } = applyFsrsReview(currentCard, rating, nowMs);
        const totalReviews = await commitCardReview(updatedCard, revlogEntry);

        setSessionReviewed((n) => n + 1);
        if (rating >= 2) {
          setSessionPassed((n) => n + 1);
        }
        setRatingCounts((prev) => ({
          ...prev,
          [rating]: prev[rating] + 1,
        }));

        // Requeue short-term learning / Again cards due within 15 minutes inside this session
        const shouldRequeue =
          rating === 1 || updatedCard.due <= nowMs + 15 * 60 * 1000;

        setQueue((prev) => {
          const rest = prev.slice(1);
          if (!shouldRequeue) return rest;
          const insertAt = Math.min(rest.length, 2);
          return [...rest.slice(0, insertAt), updatedCard, ...rest.slice(insertAt)];
        });

        setRevealed(false);
        setTypedInput('');

        // Refresh deck counts and silently evaluate 400 / +500 WASM optimization milestone
        void onReviewCommitted();
        void optimizerManager.checkAndTriggerIfEligible(totalReviews);
      } finally {
        setSubmitting(false);
      }
    },
    [currentCard, revealed, submitting, onReviewCommitted],
  );

  // Global keyboard shortcuts: Space to reveal, R to play audio/TTS, 1-4 to rate
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!currentCard) return;
      const target = e.target as HTMLElement | null;
      const isTypingField =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT';

      if (isTypingField) {
        return;
      }

      if (e.code === 'Space' && !revealed) {
        e.preventDefault();
        setRevealed(true);
        return;
      }

      if ((e.key === 'r' || e.key === 'R') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        handlePlayAudio();
        return;
      }

      if (revealed && !submitting) {
        if (e.key === '1') {
          e.preventDefault();
          void handleRate(1);
        } else if (e.key === '2') {
          e.preventDefault();
          void handleRate(2);
        } else if (e.key === '3') {
          e.preventDefault();
          void handleRate(3);
        } else if (e.key === '4') {
          e.preventDefault();
          void handleRate(4);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentCard, revealed, submitting, handlePlayAudio, handleRate]);

  const renderedFrontHtml = useMemo(() => {
    if (!currentCard) return '';
    if (currentCard.cardType === 'cloze' && currentCard.clozeText) {
      const clozeHtml = renderClozeHtml(
        currentCard.clozeText,
        currentCard.clozeIndex ?? 1,
        revealed,
      );
      return bindMediaUrlsToHtml(clozeHtml, imageUrlMap);
    }
    return bindMediaUrlsToHtml(currentCard.frontHtml, imageUrlMap);
  }, [currentCard, revealed, imageUrlMap]);

  const renderedBackHtml = useMemo(() => {
    if (!currentCard) return '';
    return bindMediaUrlsToHtml(currentCard.backHtml, imageUrlMap);
  }, [currentCard, imageUrlMap]);

  const renderedVocab = useMemo(() => {
    if (!currentCard || currentCard.cardType !== 'vocab' || !currentCard.vocab) {
      return null;
    }
    const v = currentCard.vocab;
    return {
      wordHtml: bindMediaUrlsToHtml(v.wordHtml, imageUrlMap),
      pos: v.pos,
      phonetic: v.phonetic,
      translations: v.translations.map((item) => ({
        label: item.label,
        html: bindMediaUrlsToHtml(item.html, imageUrlMap),
      })),
      examples: v.examples.map((item) => ({
        label: item.label,
        html: bindMediaUrlsToHtml(item.html, imageUrlMap),
      })),
      extraFields: v.extraFields.map((item) => ({
        label: item.label,
        html: bindMediaUrlsToHtml(item.html, imageUrlMap),
      })),
    };
  }, [currentCard, imageUrlMap]);

  const sessionAccuracy =
    sessionReviewed > 0 ? Math.round((sessionPassed / sessionReviewed) * 100) : null;

  const handleTypeSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!revealed) {
      setRevealed(true);
    }
  };

  if (!activeDeck) {
    return (
      <div className="mx-auto max-w-2xl px-6 py-16 text-center">
        <h1 className="font-display text-2xl font-medium text-[#E0E0E0]">
          No Deck Selected
        </h1>
        <p className="mt-3 text-base text-[#A3A3A3]">
          Choose a deck from your library or import an Anki .apkg file to begin studying.
        </p>
        <button
          type="button"
          onClick={onBackToDecks}
          className="mt-6 min-h-[42px] rounded-lg border border-[#3A4A5A] bg-[#1D2630] px-5 py-2 text-sm font-medium text-[#E0E0E0] hover:border-[#7AA2C7] cursor-pointer"
        >
          Go to Decks
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#262626] pb-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBackToDecks}
            className="flex min-h-[38px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm text-[#A3A3A3] transition-colors duration-150 hover:bg-[#1A1A1A] hover:text-[#E0E0E0] cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Decks
          </button>
          <span aria-hidden="true" className="text-[#404040]">
            /
          </span>
          {decks.length > 1 ? (
            <select
              aria-label="Switch study deck"
              value={activeDeck.id}
              onChange={(e) => onSelectDeck(e.target.value)}
              className="min-h-[38px] max-w-[260px] truncate rounded-lg border border-[#2C2C2C] bg-[#181818] px-3 py-1 text-sm font-medium text-[#E0E0E0] focus:border-[#7AA2C7] focus:outline-none"
            >
              {decks.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-sm font-medium text-[#E0E0E0]">{activeDeck.name}</span>
          )}
        </div>

        <div className="flex items-center gap-3 text-sm text-[#A3A3A3] tabular-nums">
          <span>{queue.length} remaining</span>
          {sessionAccuracy !== null && (
            <>
              <span aria-hidden="true" className="text-[#4A4A4A]">
                ·
              </span>
              <span>{sessionAccuracy}% accuracy</span>
            </>
          )}
        </div>
      </div>

      {loading ? (
        <div className="mt-10 rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-10 text-center text-sm text-[#A3A3A3]">
          Preparing FSRS study queue...
        </div>
      ) : !currentCard ? (
        <div className="mt-10 rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-10 text-center">
          <CheckCircle2 className="mx-auto h-9 w-9 text-[#7FB88E]" aria-hidden="true" />
          <h2 className="mt-4 font-display text-2xl font-medium text-[#E0E0E0]">
            {sessionReviewed > 0 ? 'Session Complete' : 'All Caught Up'}
          </h2>
          <p className="mx-auto mt-2 max-w-md text-base text-[#A3A3A3]">
            {sessionReviewed > 0
              ? `You completed ${sessionReviewed} ${sessionReviewed === 1 ? 'review' : 'reviews'} in ${activeDeck.name} with ${sessionAccuracy ?? 100}% recall.`
              : `No cards are due right now in ${activeDeck.name}. FSRS will surface each card right before you forget it.`}
          </p>

          {sessionReviewed > 0 && (
            <div className="mx-auto mt-6 flex max-w-md flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm tabular-nums">
              <span className="text-[#D98282]">Again: {ratingCounts[1]}</span>
              <span className="text-[#D4A66A]">Hard: {ratingCounts[2]}</span>
              <span className="text-[#7FB88E]">Good: {ratingCounts[3]}</span>
              <span className="text-[#7AA2C7]">Easy: {ratingCounts[4]}</span>
            </div>
          )}

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={onBackToDecks}
              className="min-h-[42px] rounded-lg border border-[#3A4A5A] bg-[#1D2630] px-5 py-2 text-sm font-medium text-[#E0E0E0] hover:border-[#7AA2C7] cursor-pointer"
            >
              Back to Decks
            </button>
            <button
              type="button"
              onClick={onOpenStats}
              className="min-h-[42px] rounded-lg border border-[#2C2C2C] bg-[#1E1E1E] px-5 py-2 text-sm font-medium text-[#E0E0E0] hover:border-[#3A3A3A] cursor-pointer"
            >
              View Stats
            </button>
            {activeDeck.totalCards > 0 && !practiceAllMode && (
              <button
                type="button"
                onClick={() => void loadQueue(activeDeck.id, true)}
                className="flex min-h-[42px] items-center gap-2 rounded-lg px-4 py-2 text-sm text-[#A3A3A3] hover:text-[#E0E0E0] cursor-pointer"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                Practice Ahead
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="mt-8 space-y-6">
          <article className="rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-7 sm:p-10">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#262626] pb-4">
              <div className="flex items-center gap-2.5 text-xs text-[#A3A3A3]">
                <span>
                  {currentCard.cardType === 'vocab'
                    ? 'Vocabulary card'
                    : `${currentCard.cardType.charAt(0).toUpperCase()}${currentCard.cardType.slice(1)} card`}
                </span>
                {currentCard.tags.length > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{currentCard.tags.slice(0, 3).join(', ')}</span>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {renderedVocab && renderedVocab.examples.length > 0 && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={showExamplesOnFront}
                    onClick={handleToggleExamplesOnFront}
                    className={`min-h-[38px] rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors duration-150 whitespace-nowrap cursor-pointer ${
                      showExamplesOnFront
                        ? 'border-[#3A4A5A] bg-[#1D2630] text-[#E0E0E0]'
                        : 'border-[#2C2C2C] bg-[#161616] text-[#A3A3A3] hover:border-[#3A3A3A] hover:text-[#E0E0E0]'
                    }`}
                  >
                    Example on front: {showExamplesOnFront ? 'On' : 'Off'}
                  </button>
                )}

                <button
                  type="button"
                  onClick={handlePlayAudio}
                  className="flex min-h-[38px] items-center gap-2 rounded-lg border border-[#2C2C2C] bg-[#161616] px-3.5 py-1.5 text-sm text-[#E0E0E0] transition-colors duration-150 hover:border-[#7AA2C7] hover:bg-[#1E242B] whitespace-nowrap cursor-pointer"
                >
                  <Volume2 className="h-4 w-4 text-[#7AA2C7]" aria-hidden="true" />
                  <span>{hasEmbeddedAudio ? 'Play Audio' : 'Listen'}</span>
                  <span className="font-mono text-xs text-[#808080]">R</span>
                </button>
              </div>
            </div>

            {renderedVocab ? (
              <>
                <div className="mt-7 max-w-[65ch]">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <div
                      className="font-display text-3xl font-medium text-[#E0E0E0] leading-snug"
                      dangerouslySetInnerHTML={{ __html: renderedVocab.wordHtml }}
                    />
                    {renderedVocab.pos && (
                      <span className="text-base text-[#A3A3A3]">
                        <span aria-hidden="true" className="mr-2 text-[#555555]">
                          ·
                        </span>
                        {renderedVocab.pos}
                      </span>
                    )}
                  </div>

                  {renderedVocab.phonetic && (
                    <p className="mt-2 font-mono text-sm text-[#A3A3A3]">
                      {renderedVocab.phonetic}
                    </p>
                  )}

                  {showExamplesOnFront && renderedVocab.examples.length > 0 && (
                    <div className="mt-6 rounded-lg border border-[#2C2C2C] bg-[#151515] p-5 space-y-4">
                      {renderedVocab.examples.map((ex, idx) => (
                        <div key={`${ex.label}-${idx}`}>
                          <p className="text-xs text-[#808080]">{ex.label}</p>
                          <div
                            className="card-html-content mt-1 text-base"
                            dangerouslySetInnerHTML={{ __html: ex.html }}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {revealed && (
                  <div className="mt-8 border-t border-[#2C2C2C] pt-7 space-y-6 max-w-[65ch]">
                    {renderedVocab.translations.length > 0 && (
                      <div className="space-y-4">
                        {renderedVocab.translations.map((tr, idx) => (
                          <div key={`${tr.label}-${idx}`}>
                            <p className="text-xs text-[#A3A3A3]">{tr.label}</p>
                            <div
                              className="card-html-content mt-1 text-xl font-medium text-[#ECECEC]"
                              dangerouslySetInnerHTML={{ __html: tr.html }}
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    {!showExamplesOnFront && renderedVocab.examples.length > 0 && (
                      <div className="rounded-lg border border-[#2C2C2C] bg-[#151515] p-5 space-y-4">
                        {renderedVocab.examples.map((ex, idx) => (
                          <div key={`${ex.label}-${idx}`}>
                            <p className="text-xs text-[#808080]">{ex.label}</p>
                            <div
                              className="card-html-content mt-1 text-base"
                              dangerouslySetInnerHTML={{ __html: ex.html }}
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    {renderedVocab.extraFields.length > 0 && (
                      <dl className="divide-y divide-[#262626] border-t border-[#262626] pt-4">
                        {renderedVocab.extraFields.map((extra, idx) => (
                          <div
                            key={`${extra.label}-${idx}`}
                            className="grid grid-cols-1 gap-1 py-3 sm:grid-cols-12 sm:gap-4"
                          >
                            <dt className="text-xs text-[#A3A3A3] sm:col-span-3 sm:pt-1">
                              {extra.label}
                            </dt>
                            <dd
                              className="card-html-content text-sm text-[#D6D6D6] sm:col-span-9"
                              dangerouslySetInnerHTML={{ __html: extra.html }}
                            />
                          </div>
                        ))}
                      </dl>
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="mt-7 max-w-[65ch]">
                  <div
                    className="card-html-content"
                    dangerouslySetInnerHTML={{ __html: renderedFrontHtml }}
                  />
                </div>

                {currentCard.cardType === 'type-in' && !revealed && (
                  <form onSubmit={handleTypeSubmit} className="mt-7 max-w-lg space-y-3">
                    <label
                      htmlFor="type-answer-input"
                      className="block text-sm text-[#A3A3A3]"
                    >
                      Type your answer and press Enter
                    </label>
                    <div className="flex flex-col gap-3 sm:flex-row">
                      <input
                        id="type-answer-input"
                        ref={typeInputRef}
                        type="text"
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={typedInput}
                        onChange={(e) => setTypedInput(e.target.value)}
                        placeholder="Type the word..."
                        className="min-h-[44px] flex-1 rounded-lg border border-[#3A3A3A] bg-[#141414] px-4 py-2.5 text-base text-[#E0E0E0] placeholder-[#707070] focus:border-[#7AA2C7] focus:outline-none"
                      />
                      <button
                        type="submit"
                        className="min-h-[44px] rounded-lg border border-[#3A4A5A] bg-[#1D2630] px-5 py-2 text-sm font-medium text-[#E0E0E0] hover:border-[#7AA2C7] whitespace-nowrap cursor-pointer"
                      >
                        Check Answer
                      </button>
                    </div>
                  </form>
                )}

                {revealed && (
                  <div className="mt-8 border-t border-[#2C2C2C] pt-7">
                    {typeComparison && (
                      <div className="mb-6 rounded-lg border border-[#2C2C2C] bg-[#151515] p-5">
                        <div className="flex items-center justify-between gap-4">
                          <span className="text-sm font-medium text-[#E0E0E0]">
                            {typeComparison.isExactMatch
                              ? 'Exact spelling match'
                              : 'Spelling comparison'}
                          </span>
                          <span
                            className={`text-xs font-medium ${
                              typeComparison.isExactMatch ? 'text-[#7FB88E]' : 'text-[#D4A66A]'
                            }`}
                          >
                            {typeComparison.isExactMatch ? 'Correct' : 'Review differences'}
                          </span>
                        </div>

                        <div className="mt-4 space-y-2.5 font-mono text-base">
                          <div>
                            <span className="mr-3 text-xs text-[#808080]">Typed:</span>
                            {typedInput.trim().length === 0 ? (
                              <span className="text-[#808080]">(empty)</span>
                            ) : (
                              typeComparison.typedSegments.map((seg, idx) => (
                                <span
                                  key={idx}
                                  className={
                                    seg.status === 'match'
                                      ? 'text-[#7FB88E]'
                                      : 'rounded bg-[#2E1B1B] px-0.5 text-[#E8A0A0] underline decoration-[#D98282]'
                                  }
                                >
                                  {seg.text}
                                </span>
                              ))
                            )}
                          </div>

                          <div>
                            <span className="mr-3 text-xs text-[#808080]">Expected:</span>
                            {typeComparison.expectedSegments.map((seg, idx) => (
                              <span
                                key={idx}
                                className={
                                  seg.status === 'match'
                                    ? 'text-[#E0E0E0]'
                                    : 'rounded bg-[#1B2A20] px-0.5 text-[#9FD4AE] underline decoration-[#7FB88E]'
                                }
                              >
                                {seg.text}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}

                    {renderedBackHtml && (
                      <div className="max-w-[65ch]">
                        <div
                          className="card-html-content"
                          dangerouslySetInnerHTML={{ __html: renderedBackHtml }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </article>

          <div className="pt-1">
            {!revealed ? (
              <div className="flex flex-col items-center gap-3">
                <button
                  type="button"
                  onClick={() => setRevealed(true)}
                  className="min-h-[48px] w-full max-w-sm rounded-lg border border-[#3A4A5A] bg-[#1D2630] px-6 py-3 text-base font-medium text-[#E0E0E0] transition-colors duration-150 hover:border-[#7AA2C7] hover:bg-[#24303D] cursor-pointer"
                >
                  Show Answer
                </button>
                <p className="text-xs text-[#808080]">
                  Press <span className="font-mono text-[#A3A3A3]">Space</span> to reveal ·{' '}
                  <span className="font-mono text-[#A3A3A3]">R</span> for audio
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {ratingPreviews.map((item) => {
                    const style = RATING_BUTTON_STYLES[item.rating];
                    return (
                      <button
                        key={item.rating}
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleRate(item.rating)}
                        className={`flex min-h-[68px] flex-col items-center justify-center rounded-lg border bg-[#1A1A1A] px-4 py-3 transition-colors duration-150 disabled:opacity-50 cursor-pointer ${style.border} ${style.hover}`}
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-[#808080]">
                            {item.shortcut}
                          </span>
                          <span className={`text-base font-medium ${style.accent}`}>
                            {item.label}
                          </span>
                        </div>
                        <span className="mt-1 font-mono text-xs text-[#A3A3A3] tabular-nums">
                          {item.intervalText}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="text-center text-xs text-[#808080]">
                  Keys <span className="font-mono text-[#A3A3A3]">1–4</span> to rate ·{' '}
                  <span className="font-mono text-[#A3A3A3]">R</span> to replay pronunciation
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
