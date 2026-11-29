import { FileUp, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type DragEvent, type FC } from 'react';
import { importApkgFile } from '../services/apkg/apkgParser';
import { optimizerManager } from '../services/optimizerManager';
import type { ImportProgress, ImportSummary } from '../types/study';

interface ApkgImportModalProps {
  isOpen: boolean;
  initialFile?: File | null;
  onClose: () => void;
  onImported: (summary: ImportSummary, startStudying: boolean) => void;
}

export const ApkgImportModal: FC<ApkgImportModalProps> = ({
  isOpen,
  initialFile,
  onClose,
  onImported,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<ImportProgress>({
    stage: 'idle',
    message: '',
    percent: 0,
  });
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isBusy =
    progress.stage !== 'idle' &&
    progress.stage !== 'complete' &&
    progress.stage !== 'error';

  const resetState = useCallback(() => {
    setProgress({ stage: 'idle', message: '', percent: 0 });
    setSummary(null);
    setErrorMessage(null);
    setDragging(false);
  }, []);

  const processFile = useCallback(async (file: File) => {
    setErrorMessage(null);
    setSummary(null);
    try {
      const result = await importApkgFile(file, (p) => {
        setProgress(p);
      });
      setSummary(result);
      // Silently check if imported revlog pushed total count past 400+ optimization threshold
      void optimizerManager.checkAndTriggerIfEligible();
    } catch (err) {
      console.error('[Lexicon APKG Import]', err);
      const msg =
        err instanceof Error ? err.message : 'Unable to import this .apkg file.';
      setErrorMessage(msg);
      setProgress({ stage: 'error', message: msg, percent: 0 });
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      resetState();
      return;
    }
    if (initialFile) {
      void processFile(initialFile);
    }
  }, [isOpen, initialFile, processFile, resetState]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isBusy, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!isBusy) setDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (isBusy) return;
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) {
      void processFile(dropped);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="apkg-import-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-4 py-6"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isBusy) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-xl rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2
              id="apkg-import-title"
              className="font-display text-xl font-medium text-[#E0E0E0]"
            >
              Import Anki Package
            </h2>
            <p className="mt-1 text-sm text-[#A3A3A3]">
              Everything parses locally in your browser and saves to IndexedDB.
            </p>
          </div>
          {!isBusy && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close import dialog"
              className="flex h-10 w-10 items-center justify-center rounded-lg text-[#A3A3A3] transition-colors duration-150 hover:bg-[#242424] hover:text-[#E0E0E0] cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        <div className="mt-6">
          {summary ? (
            <div className="space-y-6">
              <div className="rounded-lg border border-[#2C2C2C] bg-[#151515] p-5">
                <p className="text-base font-medium text-[#E0E0E0]">
                  {summary.primaryDeckName}
                </p>
                <p className="mt-2 text-sm text-[#A3A3A3] tabular-nums">
                  {summary.cardsImported} cards · {summary.mediaStored} media files ·{' '}
                  {summary.revlogsImported} review logs · {summary.formatDetected} format
                </p>
                {summary.decksImported > 1 && (
                  <p className="mt-2 text-sm text-[#A3A3A3]">
                    Imported {summary.decksImported} decks from this package.
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => onImported(summary, false)}
                  className="min-h-[42px] rounded-lg border border-[#2C2C2C] bg-[#1E1E1E] px-4 py-2 text-sm font-medium text-[#E0E0E0] transition-colors duration-150 hover:border-[#3A3A3A] hover:bg-[#242424] whitespace-nowrap cursor-pointer"
                >
                  View Decks
                </button>
                <button
                  type="button"
                  onClick={() => onImported(summary, true)}
                  className="min-h-[42px] rounded-lg border border-[#3A4A5A] bg-[#1D2630] px-5 py-2 text-sm font-medium text-[#E0E0E0] transition-colors duration-150 hover:border-[#7AA2C7] hover:bg-[#24303D] whitespace-nowrap cursor-pointer"
                >
                  Study Imported Deck
                </button>
              </div>
            </div>
          ) : isBusy ? (
            <div className="space-y-4 py-6">
              <div className="flex items-center justify-between text-sm">
                <span className="text-[#E0E0E0]">{progress.message}</span>
                <span className="font-mono text-[#A3A3A3] tabular-nums">
                  {progress.percent}%
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-[#242424]">
                <div
                  className="h-full rounded-full bg-[#7AA2C7] transition-[width] duration-200"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
              <p className="text-xs text-[#A3A3A3]">
                Large media packages may take a few seconds while images and audio are stored.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                className={`flex flex-col items-center justify-center rounded-lg border border-dashed px-6 py-10 text-center transition-colors duration-150 ${
                  dragging
                    ? 'border-[#7AA2C7] bg-[#1D2630]/50'
                    : 'border-[#3A3A3A] bg-[#151515] hover:border-[#555555]'
                }`}
              >
                <FileUp className="h-7 w-7 text-[#7AA2C7]" aria-hidden="true" />
                <p className="mt-4 text-base font-medium text-[#E0E0E0]">
                  Drop an Anki .apkg file here
                </p>
                <p className="mt-1 text-sm text-[#A3A3A3]">
                  Supports legacy anki2, anki21, and modern zstd-compressed anki21b decks with media and review history.
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".apkg,.colpkg"
                  className="sr-only"
                  onChange={(e) => {
                    const selected = e.target.files?.[0];
                    if (selected) {
                      void processFile(selected);
                    }
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-5 min-h-[42px] rounded-lg border border-[#3A4A5A] bg-[#1D2630] px-5 py-2 text-sm font-medium text-[#E0E0E0] transition-colors duration-150 hover:border-[#7AA2C7] hover:bg-[#24303D] whitespace-nowrap cursor-pointer"
                >
                  Choose .apkg File
                </button>
              </div>

              {errorMessage && (
                <div
                  role="alert"
                  className="rounded-lg border border-[#D98282]/40 bg-[#261A1A] px-4 py-3 text-sm text-[#E8B8B8]"
                >
                  {errorMessage}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
