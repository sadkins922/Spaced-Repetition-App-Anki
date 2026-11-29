/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { ApkgImportModal } from './components/ApkgImportModal';
import { DeckBrowser } from './components/DeckBrowser';
import { StatsOverview } from './components/StatsOverview';
import { StudySession } from './components/StudySession';
import { TopBar, type AppView } from './components/TopBar';
import { ensureStarterDeckSeeded, listDecksWithCounts } from './db/database';
import { optimizerManager } from './services/optimizerManager';
import type { DeckWithCounts, ImportSummary } from './types/study';

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('decks');
  const [decks, setDecks] = useState<DeckWithCounts[]>([]);
  const [loadingDecks, setLoadingDecks] = useState(true);
  const [activeDeckId, setActiveDeckId] = useState<string | null>(null);
  const [statsRefreshToken, setStatsRefreshToken] = useState(0);

  const [importModalOpen, setImportModalOpen] = useState(false);
  const [pendingImportFile, setPendingImportFile] = useState<File | null>(null);

  const refreshDecks = useCallback(async () => {
    const list = await listDecksWithCounts();
    setDecks(list);
    setActiveDeckId((prev) => {
      if (prev && list.some((d) => d.id === prev)) {
        return prev;
      }
      return list[0]?.id ?? null;
    });
    setStatsRefreshToken((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      await ensureStarterDeckSeeded();
      if (!active) return;
      await refreshDecks();
      if (!active) return;
      setLoadingDecks(false);
      void optimizerManager.checkAndTriggerIfEligible();
    })();
    return () => {
      active = false;
    };
  }, [refreshDecks]);

  const handleOpenImport = useCallback((file?: File) => {
    setPendingImportFile(file ?? null);
    setImportModalOpen(true);
  }, []);

  const handleCloseImport = useCallback(() => {
    setImportModalOpen(false);
    setPendingImportFile(null);
  }, []);

  const handleImported = useCallback(
    async (summary: ImportSummary, startStudying: boolean) => {
      await refreshDecks();
      setImportModalOpen(false);
      setPendingImportFile(null);
      if (startStudying) {
        setActiveDeckId(summary.primaryDeckId);
        setActiveView('study');
      } else {
        setActiveView('decks');
      }
    },
    [refreshDecks],
  );

  const handleStartStudy = useCallback((deckId: string) => {
    setActiveDeckId(deckId);
    setActiveView('study');
  }, []);

  return (
    <div className="min-h-screen bg-[#121212] text-[#E0E0E0] flex flex-col">
      <TopBar
        activeView={activeView}
        onNavigate={setActiveView}
        onOpenImport={() => handleOpenImport()}
      />

      <main className="flex-1">
        {activeView === 'decks' && (
          <DeckBrowser
            decks={decks}
            loading={loadingDecks}
            onStartStudy={handleStartStudy}
            onRefresh={refreshDecks}
            onOpenImport={handleOpenImport}
          />
        )}

        {activeView === 'study' && (
          <StudySession
            decks={decks}
            activeDeckId={activeDeckId}
            onSelectDeck={setActiveDeckId}
            onBackToDecks={() => setActiveView('decks')}
            onOpenStats={() => setActiveView('stats')}
            onReviewCommitted={refreshDecks}
          />
        )}

        {activeView === 'stats' && <StatsOverview refreshToken={statsRefreshToken} />}
      </main>

      <ApkgImportModal
        isOpen={importModalOpen}
        initialFile={pendingImportFile}
        onClose={handleCloseImport}
        onImported={(summary, start) => {
          void handleImported(summary, start);
        }}
      />
    </div>
  );
}
