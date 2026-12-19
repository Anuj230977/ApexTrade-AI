import { forwardRef, useEffect, useState } from 'react';
import { Clock, Menu } from 'lucide-react';
import { ModeToggle } from './ModeToggle';

const SECTION_META = {
  terminal: { title: 'Terminal', hint: 'Chart & order execution' },
  portfolio: { title: 'Portfolio', hint: 'Holdings & performance' },
  analytics: { title: 'Analytics', hint: 'AI signal intelligence' },
  activity: { title: 'Activity', hint: 'Transaction audit log' },
};

export const Topbar = forwardRef(function Topbar(
  { activeSection, onOpenMenu, isMenuOpen = false },
  menuButtonRef
) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const meta = SECTION_META[activeSection] || SECTION_META.terminal;
  const utcTime = now.toLocaleTimeString('en-GB', {
    timeZone: 'UTC',
    hour12: false,
  });

  return (
    <header className="sticky top-0 z-30 border-b border-line/50 bg-canvas/80 backdrop-blur-xl">
      <div className="flex h-16 items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-3">
          <button
            ref={menuButtonRef}
            type="button"
            onClick={onOpenMenu}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line/60 bg-surface/60 text-ink-muted transition hover:text-ink lg:hidden"
            aria-label="Open navigation"
            aria-haspopup="dialog"
            aria-expanded={isMenuOpen}
            aria-controls="mobile-navigation-drawer"
          >
            <Menu size={16} />
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-[0.2em] text-ink-faint">
              <span className="hidden sm:inline">ApexTrade AI</span>
              <span className="hidden sm:inline">/</span>
              <span className="text-up">Paper</span>
            </div>
            <div className="flex items-baseline gap-2">
              <h1 className="truncate text-sm font-semibold text-ink">
                {meta.title}
              </h1>
              <span className="hidden truncate text-[11px] text-ink-faint md:inline">
                {meta.hint}
              </span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 sm:gap-3">
          <div className="hidden items-center gap-2 rounded-lg border border-line/60 bg-surface/50 px-3 py-1.5 font-mono text-[11px] text-ink-muted md:flex">
            <Clock size={12} className="text-ink-faint" />
            <span className="tabular-nums">{utcTime}</span>
            <span className="text-[9px] font-bold uppercase tracking-wider text-ink-faint">
              UTC
            </span>
          </div>

          <ModeToggle />
        </div>
      </div>
    </header>
  );
});

Topbar.displayName = 'Topbar';
