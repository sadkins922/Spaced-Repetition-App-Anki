import type { FC } from 'react';

export type AppView = 'decks' | 'study' | 'stats';

interface TopBarProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  onOpenImport: () => void;
}

export const TopBar: FC<TopBarProps> = ({ activeView, onNavigate, onOpenImport }) => {
  const navItems: Array<{ id: AppView; label: string }> = [
    { id: 'decks', label: 'Decks' },
    { id: 'study', label: 'Study' },
    { id: 'stats', label: 'Stats' },
  ];

  return (
    <header className="border-b border-[#2C2C2C] bg-[#121212]">
      <div className="mx-auto flex max-w-[1120px] items-center justify-between gap-8 px-6 py-4">
        <button
          type="button"
          onClick={() => onNavigate('decks')}
          className="font-display text-lg font-medium tracking-tight text-[#E0E0E0] transition-colors duration-150 hover:text-[#7AA2C7] whitespace-nowrap shrink-0 cursor-pointer"
        >
          Lexicon
        </button>

        <nav aria-label="Primary navigation" className="flex items-center gap-7">
          {navItems.map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative py-1 text-[15px] font-medium transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'text-[#E0E0E0]'
                    : 'text-[#A3A3A3] hover:text-[#E0E0E0]'
                }`}
              >
                {item.label}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-[17px] h-[2px] bg-[#7AA2C7]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="shrink-0">
          <button
            type="button"
            onClick={onOpenImport}
            className="min-h-[40px] rounded-lg border border-[#3A4A5A] bg-[#1D2630] px-4 py-2 text-sm font-medium text-[#E0E0E0] transition-colors duration-150 hover:border-[#7AA2C7] hover:bg-[#24303D] whitespace-nowrap shrink-0 cursor-pointer"
          >
            Import .apkg
          </button>
        </div>
      </div>
    </header>
  );
};
