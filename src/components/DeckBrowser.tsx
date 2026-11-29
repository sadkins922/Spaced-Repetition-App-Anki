import { BookOpen, FileUp, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, type DragEvent, type FC } from 'react';
import {
  deleteDeckCascade,
  deleteSingleCard,
  getCardsForDeck,
  renameDeck,
  restoreStarterDeck,
} from '../db/database';
import type { CardRecord, DeckWithCounts } from '../types/study';
import { htmlToPlainText } from '../utils/cardRender';

interface DeckBrowserProps {
  decks: DeckWithCounts[];
  loading: boolean;
  onStartStudy: (deckId: string) => void;
  onRefresh: () => Promise<void>;
  onOpenImport: (file?: File) => void;
}

function formatLastStudied(ms: number | null): string {
  if (!ms) return 'Not studied yet';
  const diffHours = Math.floor((Date.now() - ms) / 3600000);
  if (diffHours < 1) return 'Studied just now';
  if (diffHours < 24) return `Studied ${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'Studied yesterday';
  if (diffDays < 30) return `Studied ${diffDays}d ago`;
  return `Studied ${new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

function formatCardState(state: CardRecord['state']): string {
  if (state === 0) return 'New';
  if (state === 1) return 'Learning';
  if (state === 2) return 'Review';
  return 'Relearning';
}

export const DeckBrowser: FC<DeckBrowserProps> = ({
  decks,
  loading,
  onStartStudy,
  onRefresh,
  onOpenImport,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [inspectDeckId, setInspectDeckId] = useState<string | null>(null);
  const [inspectCards, setInspectCards] = useState<CardRecord[]>([]);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [cardSearch, setCardSearch] = useState('');
  const [confirmDeleteDeckId, setConfirmDeleteDeckId] = useState<string | null>(null);
  const [renamingDeckId, setRenamingDeckId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [draggingOverDropzone, setDraggingOverDropzone] = useState(false);

  const filteredDecks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return decks;
    return decks.filter(
      (deck) =>
        deck.name.toLowerCase().includes(q) ||
        deck.description.toLowerCase().includes(q),
    );
  }, [decks, searchQuery]);

  const totalReadyCount = useMemo(
    () => decks.reduce((acc, d) => acc + d.dueCount + d.learningCount + d.newCount, 0),
    [decks],
  );

  useEffect(() => {
    if (!inspectDeckId) {
      setInspectCards([]);
      return;
    }
    let active = true;
    setInspectLoading(true);
    void getCardsForDeck(inspectDeckId).then((cards) => {
      if (active) {
        setInspectCards(cards);
        setInspectLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, [inspectDeckId, decks]);

  const filteredInspectCards = useMemo(() => {
    const q = cardSearch.trim().toLowerCase();
    if (!q) return inspectCards;
    return inspectCards.filter((card) => {
      const prompt = card.plainPromptText.toLowerCase();
      const back = htmlToPlainText(card.backHtml).toLowerCase();
      const tags = card.tags.join(' ').toLowerCase();
      return prompt.includes(q) || back.includes(q) || tags.includes(q);
    });
  }, [inspectCards, cardSearch]);

  const handleConfirmDeleteDeck = async (deckId: string) => {
    await deleteDeckCascade(deckId);
    if (inspectDeckId === deckId) {
      setInspectDeckId(null);
    }
    setConfirmDeleteDeckId(null);
    await onRefresh();
  };

  const handleSaveRename = async (deckId: string) => {
    if (renameDraft.trim()) {
      await renameDeck(deckId, renameDraft.trim());
      await onRefresh();
    }
    setRenamingDeckId(null);
    setRenameDraft('');
  };

  const handleDeleteCard = async (cardId: string) => {
    await deleteSingleCard(cardId);
    setInspectCards((prev) => prev.filter((c) => c.id !== cardId));
    await onRefresh();
  };

  const handleDropFile = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingOverDropzone(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onOpenImport(file);
    }
  };

  const inspectedDeck = decks.find((d) => d.id === inspectDeckId) ?? null;

  return (
    <div className="mx-auto max-w-[1120px] px-6 py-10">
      <section className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-medium text-[#E0E0E0]">
            Study Library
          </h1>
          <p className="mt-2 text-base text-[#A3A3A3] tabular-nums">
            {decks.length} {decks.length === 1 ? 'deck' : 'decks'} stored locally ·{' '}
            {totalReadyCount} cards ready for review
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#808080]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter decks..."
            aria-label="Filter decks"
            className="min-h-[42px] w-full rounded-lg border border-[#2C2C2C] bg-[#181818] py-2 pl-10 pr-4 text-sm text-[#E0E0E0] placeholder-[#808080] transition-colors duration-150 focus:border-[#7AA2C7] focus:outline-none"
          />
        </div>
      </section>

      <section className="mt-8">
        {loading ? (
          <div className="rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-8 text-sm text-[#A3A3A3]">
            Loading local decks from IndexedDB...
          </div>
        ) : filteredDecks.length === 0 ? (
          <div className="rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-10 text-center">
            <BookOpen className="mx-auto h-7 w-7 text-[#808080]" aria-hidden="true" />
            <p className="mt-4 text-base font-medium text-[#E0E0E0]">
              {decks.length === 0 ? 'No decks in your browser yet' : 'No decks match your filter'}
            </p>
            <p className="mt-2 text-sm text-[#A3A3A3]">
              {decks.length === 0
                ? 'Import an Anki .apkg deck or restore the built-in English starter deck.'
                : 'Try clearing your search query to view all local decks.'}
            </p>
            {decks.length === 0 && (
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => onOpenImport()}
                  className="min-h-[42px] rounded-lg border border-[#3A4A5A] bg-[#1D2630] px-5 py-2 text-sm font-medium text-[#E0E0E0] transition-colors duration-150 hover:border-[#7AA2C7] hover:bg-[#24303D] cursor-pointer"
                >
                  Import .apkg
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await restoreStarterDeck();
                    await onRefresh();
                  }}
                  className="min-h-[42px] rounded-lg border border-[#2C2C2C] bg-[#1E1E1E] px-5 py-2 text-sm font-medium text-[#E0E0E0] transition-colors duration-150 hover:border-[#3A3A3A] hover:bg-[#242424] cursor-pointer"
                >
                  Restore Starter Deck
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="divide-y divide-[#262626] rounded-xl border border-[#2C2C2C] bg-[#1A1A1A]">
            {filteredDecks.map((deck) => {
              const readyCount = deck.dueCount + deck.learningCount + deck.newCount;
              const isInspecting = inspectDeckId === deck.id;
              const isConfirmingDelete = confirmDeleteDeckId === deck.id;
              const isRenaming = renamingDeckId === deck.id;

              return (
                <div key={deck.id} className="p-6">
                  <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
                    <div className="min-w-0 flex-1">
                      {isRenaming ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleSaveRename(deck.id);
                          }}
                          className="flex flex-wrap items-center gap-2"
                        >
                          <input
                            type="text"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            aria-label="Deck name"
                            autoFocus
                            className="min-h-[40px] w-full max-w-sm rounded-lg border border-[#7AA2C7] bg-[#141414] px-3 py-1.5 text-base text-[#E0E0E0] focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="min-h-[40px] rounded-lg border border-[#3A4A5A] bg-[#1D2630] px-3.5 py-1.5 text-sm font-medium text-[#E0E0E0] hover:border-[#7AA2C7] cursor-pointer"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingDeckId(null);
                              setRenameDraft('');
                            }}
                            className="min-h-[40px] rounded-lg px-3 py-1.5 text-sm text-[#A3A3A3] hover:text-[#E0E0E0] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </form>
                      ) : (
                        <h2 className="font-display text-lg font-medium text-[#E0E0E0]">
                          {deck.name}
                        </h2>
                      )}

                      <p className="mt-1.5 text-sm text-[#A3A3A3]">{deck.description}</p>

                      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm tabular-nums">
                        <span className="text-[#7AA2C7]">{deck.newCount} new</span>
                        <span aria-hidden="true" className="text-[#4A4A4A]">
                          ·
                        </span>
                        <span className="text-[#7FB88E]">
                          {deck.dueCount + deck.learningCount} due
                        </span>
                        <span aria-hidden="true" className="text-[#4A4A4A]">
                          ·
                        </span>
                        <span className="text-[#A3A3A3]">{deck.totalCards} total</span>
                        <span aria-hidden="true" className="text-[#4A4A4A]">
                          ·
                        </span>
                        <span className="text-[#808080]">
                          {formatLastStudied(deck.lastStudiedAt)}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      {isConfirmingDelete ? (
                        <div className="flex items-center gap-2">
                          <span className="text-sm text-[#D98282]">Delete deck and media?</span>
                          <button
                            type="button"
                            onClick={() => void handleConfirmDeleteDeck(deck.id)}
                            className="min-h-[40px] rounded-lg border border-[#D98282]/50 bg-[#2A1B1B] px-3.5 py-1.5 text-sm font-medium text-[#E8B8B8] hover:border-[#D98282] whitespace-nowrap cursor-pointer"
                          >
                            Confirm Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteDeckId(null)}
                            className="min-h-[40px] rounded-lg px-3 py-1.5 text-sm text-[#A3A3A3] hover:text-[#E0E0E0] whitespace-nowrap cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setInspectDeckId(isInspecting ? null : deck.id)
                            }
                            className="min-h-[40px] rounded-lg border border-[#2C2C2C] bg-[#161616] px-3.5 py-2 text-sm text-[#C8C8C8] transition-colors duration-150 hover:border-[#3A3A3A] hover:text-[#E0E0E0] whitespace-nowrap cursor-pointer"
                          >
                            {isInspecting ? 'Hide Cards' : 'Browse Cards'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingDeckId(deck.id);
                              setRenameDraft(deck.name);
                            }}
                            className="min-h-[40px] rounded-lg px-3 py-2 text-sm text-[#A3A3A3] transition-colors duration-150 hover:text-[#E0E0E0] whitespace-nowrap cursor-pointer"
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteDeckId(deck.id)}
                            aria-label={`Delete ${deck.name}`}
                            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-[#808080] transition-colors duration-150 hover:bg-[#241A1A] hover:text-[#D98282] cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onStartStudy(deck.id)}
                            className="min-h-[42px] rounded-lg border border-[#3A4A5A] bg-[#1D2630] px-5 py-2 text-sm font-medium text-[#E0E0E0] transition-colors duration-150 hover:border-[#7AA2C7] hover:bg-[#24303D] whitespace-nowrap cursor-pointer"
                          >
                            {readyCount > 0 ? 'Study Now' : 'Review Deck'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {isInspecting && inspectedDeck && (
                    <div className="mt-6 border-t border-[#262626] pt-6">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <p className="text-sm font-medium text-[#E0E0E0] tabular-nums">
                          Cards in {inspectedDeck.name} ({filteredInspectCards.length})
                        </p>
                        <input
                          type="search"
                          value={cardSearch}
                          onChange={(e) => setCardSearch(e.target.value)}
                          placeholder="Search cards or tags..."
                          aria-label="Search cards in deck"
                          className="min-h-[38px] w-full sm:w-64 rounded-lg border border-[#2C2C2C] bg-[#141414] px-3 py-1.5 text-sm text-[#E0E0E0] placeholder-[#808080] focus:border-[#7AA2C7] focus:outline-none"
                        />
                      </div>

                      {inspectLoading ? (
                        <p className="mt-4 text-sm text-[#A3A3A3]">Loading cards...</p>
                      ) : filteredInspectCards.length === 0 ? (
                        <p className="mt-4 text-sm text-[#A3A3A3]">No matching cards found.</p>
                      ) : (
                        <div className="mt-4 max-h-80 overflow-y-auto rounded-lg border border-[#262626] bg-[#141414]">
                          <table className="w-full border-collapse text-left text-sm">
                            <thead>
                              <tr className="border-b border-[#262626] text-[#A3A3A3]">
                                <th className="px-4 py-3 font-medium">Prompt</th>
                                <th className="px-4 py-3 font-medium whitespace-nowrap">Format</th>
                                <th className="px-4 py-3 font-medium whitespace-nowrap">State</th>
                                <th className="px-4 py-3 font-medium whitespace-nowrap text-right">
                                  Stability
                                </th>
                                <th className="px-4 py-3 font-medium text-right">Action</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#222222]">
                              {filteredInspectCards.slice(0, 100).map((card) => (
                                <tr key={card.id} className="hover:bg-[#191919]">
                                  <td className="max-w-md truncate px-4 py-3 text-[#E0E0E0]">
                                    {card.plainPromptText || 'Formatted card'}
                                  </td>
                                  <td className="px-4 py-3 text-[#A3A3A3] capitalize whitespace-nowrap">
                                    {card.cardType}
                                  </td>
                                  <td className="px-4 py-3 text-[#A3A3A3] whitespace-nowrap">
                                    {formatCardState(card.state)}
                                  </td>
                                  <td className="px-4 py-3 text-right font-mono text-[#A3A3A3] tabular-nums whitespace-nowrap">
                                    {card.stability > 0 ? `${card.stability.toFixed(1)}d` : '—'}
                                  </td>
                                  <td className="px-4 py-3 text-right">
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteCard(card.id)}
                                      className="text-xs text-[#A3A3A3] hover:text-[#D98282] cursor-pointer"
                                    >
                                      Remove
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          {filteredInspectCards.length > 100 && (
                            <p className="border-t border-[#262626] px-4 py-2.5 text-xs text-[#808080]">
                              Showing first 100 of {filteredInspectCards.length} matching cards.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="mt-8">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDraggingOverDropzone(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            setDraggingOverDropzone(false);
          }}
          onDrop={handleDropFile}
          className={`flex flex-col items-center justify-between gap-4 rounded-xl border border-dashed px-6 py-6 sm:flex-row transition-colors duration-150 ${
            draggingOverDropzone
              ? 'border-[#7AA2C7] bg-[#1D2630]/40'
              : 'border-[#2C2C2C] bg-[#161616]'
          }`}
        >
          <div className="flex items-center gap-4">
            <FileUp className="h-5 w-5 shrink-0 text-[#7AA2C7]" aria-hidden="true" />
            <div>
              <p className="text-sm font-medium text-[#E0E0E0]">
                Drop an Anki .apkg package anywhere here to add a deck
              </p>
              <p className="mt-0.5 text-sm text-[#A3A3A3]">
                Images, audio clips, cloze templates, and existing review logs stay private in your browser.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onOpenImport()}
            className="min-h-[40px] rounded-lg border border-[#2C2C2C] bg-[#1E1E1E] px-4 py-2 text-sm font-medium text-[#E0E0E0] transition-colors duration-150 hover:border-[#3A3A3A] hover:bg-[#242424] whitespace-nowrap shrink-0 cursor-pointer"
          >
            Select File
          </button>
        </div>
      </section>
    </div>
  );
};
