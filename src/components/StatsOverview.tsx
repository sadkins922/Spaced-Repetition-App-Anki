import { useEffect, useState, type FC } from 'react';
import { computeStatsSnapshot } from '../db/database';
import {
  INITIAL_OPTIMIZATION_THRESHOLD,
  optimizerManager,
  REOPTIMIZATION_INTERVAL,
} from '../services/optimizerManager';
import { loadAppSettings, updateAppSettings } from '../services/settingsStorage';
import type { AppSettings, OptimizerStatus, StatsSnapshot } from '../types/study';

interface StatsOverviewProps {
  refreshToken: number;
}

export const StatsOverview: FC<StatsOverviewProps> = ({ refreshToken }) => {
  const [stats, setStats] = useState<StatsSnapshot | null>(null);
  const [optimizerStatus, setOptimizerStatus] = useState<OptimizerStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings>(() => loadAppSettings());

  useEffect(() => {
    let active = true;
    void Promise.all([computeStatsSnapshot(), optimizerManager.getStatus()]).then(
      ([snapshot, optStatus]) => {
        if (!active) return;
        setStats(snapshot);
        setOptimizerStatus(optStatus);
        setSettings(loadAppSettings());
      },
    );

    const unsubscribe = optimizerManager.subscribe((nextStatus) => {
      if (active) {
        setOptimizerStatus(nextStatus);
        setSettings(loadAppSettings());
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [refreshToken]);

  const handleUpdateNewLimit = (value: number) => {
    const clamped = Math.max(1, Math.min(200, Math.floor(value || 20)));
    const next = updateAppSettings({ newCardsPerDay: clamped });
    setSettings(next);
  };

  const handleToggleAutoPlay = () => {
    const next = updateAppSettings({ autoPlayAudio: !settings.autoPlayAudio });
    setSettings(next);
  };

  const handleToggleShowExamplesOnFront = () => {
    const next = updateAppSettings({
      showExamplesOnFront: !settings.showExamplesOnFront,
    });
    setSettings(next);
  };

  if (!stats || !optimizerStatus) {
    return (
      <div className="mx-auto max-w-[1120px] px-6 py-10 text-sm text-[#A3A3A3]">
        Calculating study statistics...
      </div>
    );
  }

  const maxDailyReviews = Math.max(
    1,
    ...stats.dailyActivity.map((point) => point.total),
  );

  const totalCardsSafe = Math.max(1, stats.totalCards);
  const maturityRows = [
    { label: 'New', count: stats.stateCounts.new, color: '#7AA2C7' },
    { label: 'Learning', count: stats.stateCounts.learning, color: '#D4A66A' },
    { label: 'Review', count: stats.stateCounts.review, color: '#7FB88E' },
    { label: 'Relearning', count: stats.stateCounts.relearning, color: '#D98282' },
  ];

  const reviewsUntilNextOpt = Math.max(
    0,
    optimizerStatus.nextOptimizationAt - optimizerStatus.totalReviews,
  );
  const cycleSize = optimizerStatus.usingCustomWeights
    ? REOPTIMIZATION_INTERVAL
    : INITIAL_OPTIMIZATION_THRESHOLD;
  const cycleProgress = Math.min(
    100,
    Math.round(((cycleSize - reviewsUntilNextOpt) / cycleSize) * 100),
  );

  return (
    <div className="mx-auto max-w-[1120px] px-6 py-10 space-y-10">
      <section>
        <h1 className="font-display text-3xl font-medium text-[#E0E0E0]">
          Study Statistics & Retention
        </h1>
        <p className="mt-2 text-base text-[#A3A3A3]">
          All review logs are stored locally in IndexedDB and scheduled with FSRS-6 at 90% target retention.
        </p>
      </section>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-6">
          <p className="text-sm text-[#A3A3A3]">Reviewed Today</p>
          <p className="mt-2 font-mono text-3xl font-medium text-[#E0E0E0] tabular-nums">
            {stats.reviewedToday}
          </p>
          <p className="mt-2 text-xs text-[#808080] tabular-nums">
            {stats.todayAccuracy !== null
              ? `${stats.todayAccuracy}% recall today`
              : 'No reviews completed today'}
          </p>
        </div>

        <div className="rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-6">
          <p className="text-sm text-[#A3A3A3]">Observed Retention</p>
          <p className="mt-2 font-mono text-3xl font-medium text-[#E0E0E0] tabular-nums">
            {stats.observedRetention !== null ? `${stats.observedRetention}%` : '—'}
          </p>
          <p className="mt-2 text-xs text-[#808080] tabular-nums">
            Silent FSRS target: 90%
          </p>
        </div>

        <div className="rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-6">
          <p className="text-sm text-[#A3A3A3]">Study Streak</p>
          <p className="mt-2 font-mono text-3xl font-medium text-[#E0E0E0] tabular-nums">
            {stats.streakDays} {stats.streakDays === 1 ? 'day' : 'days'}
          </p>
          <p className="mt-2 text-xs text-[#808080] tabular-nums">
            {stats.totalReviewLogs} total reviews logged
          </p>
        </div>

        <div className="rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-6">
          <p className="text-sm text-[#A3A3A3]">Average Stability</p>
          <p className="mt-2 font-mono text-3xl font-medium text-[#E0E0E0] tabular-nums">
            {stats.averageStabilityDays > 0 ? `${stats.averageStabilityDays}d` : '—'}
          </p>
          <p className="mt-2 text-xs text-[#808080] tabular-nums">
            Across {stats.totalCards} cards in library
          </p>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        <div className="rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-6 lg:col-span-7">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="font-display text-lg font-medium text-[#E0E0E0]">
              Last 30 Days Activity
            </h2>
            <span className="font-mono text-xs text-[#A3A3A3] tabular-nums">
              Peak: {maxDailyReviews === 1 && stats.totalReviewLogs === 0 ? 0 : maxDailyReviews}{' '}
              reviews/day
            </span>
          </div>

          <div
            className="mt-6 flex h-44 items-end gap-1.5"
            role="img"
            aria-label="Bar chart of daily reviews over the past 30 days"
          >
            {stats.dailyActivity.map((day) => {
              const heightPct =
                day.total > 0 ? Math.max(8, Math.round((day.total / maxDailyReviews) * 100)) : 4;
              return (
                <div
                  key={day.dateKey}
                  title={`${day.label}: ${day.total} reviews`}
                  className="group relative flex h-full flex-1 items-end"
                >
                  <div
                    className={`w-full rounded-t transition-colors duration-150 ${
                      day.total > 0
                        ? 'bg-[#7AA2C7] group-hover:bg-[#95B8D8]'
                        : 'bg-[#262626]'
                    }`}
                    style={{ height: `${heightPct}%` }}
                  />
                </div>
              );
            })}
          </div>

          <div className="mt-3 flex items-center justify-between font-mono text-xs text-[#808080] tabular-nums">
            <span>{stats.dailyActivity[0]?.label}</span>
            <span>{stats.dailyActivity[14]?.label}</span>
            <span>{stats.dailyActivity[29]?.label}</span>
          </div>
        </div>

        <div className="rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-6 lg:col-span-5">
          <h2 className="font-display text-lg font-medium text-[#E0E0E0]">
            Card Maturity Breakdown
          </h2>

          <div className="mt-6 space-y-5">
            {maturityRows.map((row) => {
              const pct = Math.round((row.count / totalCardsSafe) * 100);
              return (
                <div key={row.label} className="space-y-2">
                  <div className="flex items-center justify-between text-sm tabular-nums">
                    <span className="text-[#E0E0E0]">{row.label}</span>
                    <span className="font-mono text-[#A3A3A3]">
                      {row.count} ({stats.totalCards > 0 ? pct : 0}%)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#262626]">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${stats.totalCards > 0 ? pct : 0}%`,
                        backgroundColor: row.color,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        <div className="rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-6 lg:col-span-7">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="font-display text-lg font-medium text-[#E0E0E0]">
              Adaptive FSRS Weights
            </h2>
            <span className="text-sm text-[#A3A3A3]">
              {optimizerStatus.running
                ? 'Optimizing in background worker...'
                : optimizerStatus.usingCustomWeights
                  ? 'Personalized WASM FSRS-6 active'
                  : 'Default FSRS-6 weights active'}
            </span>
          </div>

          <p className="mt-3 text-sm text-[#A3A3A3]">
            Weights automatically tune in a background Web Worker using the official WASM FSRS optimizer once 400 reviews are logged, then re-optimize every 500 reviews.
          </p>

          <div className="mt-5 space-y-2">
            <div className="flex items-center justify-between text-sm tabular-nums">
              <span className="text-[#E0E0E0]">
                {optimizerStatus.totalReviews} / {optimizerStatus.nextOptimizationAt} reviews
              </span>
              <span className="font-mono text-xs text-[#A3A3A3]">
                {reviewsUntilNextOpt === 0
                  ? 'Optimization eligible'
                  : `${reviewsUntilNextOpt} until next run`}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#262626]">
              <div
                className="h-full rounded-full bg-[#7FB88E] transition-[width] duration-200"
                style={{ width: `${cycleProgress}%` }}
              />
            </div>
            {optimizerStatus.lastOptimizedAt && (
              <p className="pt-1 text-xs text-[#808080]">
                Last optimized{' '}
                {new Date(optimizerStatus.lastOptimizedAt).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </p>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-[#2C2C2C] bg-[#1A1A1A] p-6 lg:col-span-5">
          <h2 className="font-display text-lg font-medium text-[#E0E0E0]">
            Study Preferences
          </h2>

          <div className="mt-5 space-y-5">
            <div className="flex items-center justify-between gap-4">
              <div>
                <label
                  htmlFor="new-cards-limit"
                  className="block text-sm font-medium text-[#E0E0E0]"
                >
                  New cards per day
                </label>
                <p className="text-xs text-[#A3A3A3]">
                  Applies per deck when introducing unseen cards
                </p>
              </div>
              <input
                id="new-cards-limit"
                type="number"
                min={1}
                max={200}
                value={settings.newCardsPerDay}
                onChange={(e) => handleUpdateNewLimit(Number(e.target.value))}
                className="min-h-[40px] w-20 rounded-lg border border-[#2C2C2C] bg-[#141414] px-3 py-1.5 text-right font-mono text-sm text-[#E0E0E0] tabular-nums focus:border-[#7AA2C7] focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-between gap-4 border-t border-[#262626] pt-5">
              <div>
                <p className="text-sm font-medium text-[#E0E0E0]">Auto-play card audio</p>
                <p className="text-xs text-[#A3A3A3]">
                  Plays embedded .apkg clips automatically on card load
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.autoPlayAudio}
                onClick={handleToggleAutoPlay}
                className={`min-h-[36px] rounded-lg border px-3.5 py-1.5 text-sm font-medium transition-colors duration-150 cursor-pointer ${
                  settings.autoPlayAudio
                    ? 'border-[#3A4A5A] bg-[#1D2630] text-[#E0E0E0]'
                    : 'border-[#2C2C2C] bg-[#141414] text-[#A3A3A3]'
                }`}
              >
                {settings.autoPlayAudio ? 'On' : 'Off'}
              </button>
            </div>

            <div className="flex items-center justify-between gap-4 border-t border-[#262626] pt-5">
              <div>
                <p className="text-sm font-medium text-[#E0E0E0]">Show examples on front</p>
                <p className="text-xs text-[#A3A3A3]">
                  Display example sentences before reveal on vocabulary cards
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.showExamplesOnFront}
                onClick={handleToggleShowExamplesOnFront}
                className={`min-h-[36px] rounded-lg border px-3.5 py-1.5 text-sm font-medium transition-colors duration-150 cursor-pointer ${
                  settings.showExamplesOnFront
                    ? 'border-[#3A4A5A] bg-[#1D2630] text-[#E0E0E0]'
                    : 'border-[#2C2C2C] bg-[#141414] text-[#A3A3A3]'
                }`}
              >
                {settings.showExamplesOnFront ? 'On' : 'Off'}
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
