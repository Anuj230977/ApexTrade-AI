import { useCallback, useEffect, useRef } from 'react';
import {
  BarChart3,
  Briefcase,
  History,
  LogOut,
  Radio,
  Sparkles,
  X,
} from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';

const NAV_ITEMS = [
  { id: 'terminal', label: 'Terminal', hint: 'Charts & execution', icon: BarChart3 },
  { id: 'portfolio', label: 'Portfolio', hint: 'Holdings & P&L', icon: Briefcase },
  { id: 'analytics', label: 'Analytics', hint: 'AI signal intelligence', icon: Sparkles },
  { id: 'activity', label: 'Activity', hint: 'Transaction audit log', icon: History },
];

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const getFocusableElements = (container) =>
  Array.from(container?.querySelectorAll(FOCUSABLE_SELECTOR) ?? []).filter(
    (element) =>
      element.getClientRects().length > 0 && !element.hasAttribute('inert')
  );

const SidebarContent = ({
  activeSection,
  onNavigate,
  onClose,
  closeButtonRef,
}) => {
  const { username, logout, apiMode } = useAuth();

  return (
    <>
      {/* Brand */}
      <div className="flex h-16 shrink-0 items-center gap-3 border-b border-line/50 px-5">
        <div className="grid h-9 w-9 place-items-center rounded-lg bg-gradient-to-br from-up to-emerald-600 text-sm font-extrabold text-canvas shadow-lg shadow-up/10">
          A
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold uppercase tracking-wider text-ink">
            ApexTrade <span className="text-up">AI</span>
          </p>
          <p className="truncate text-[10px] font-mono uppercase tracking-[0.2em] text-ink-faint">
            Paper Trading
          </p>
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          onClick={onClose}
          className="ml-auto grid h-8 w-8 place-items-center rounded-lg border border-line/60 bg-surface/60 text-ink-muted transition hover:text-ink lg:hidden"
          aria-label="Close navigation"
        >
          <X size={15} />
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
        <p className="px-2 pb-2 text-[10px] font-mono font-bold uppercase tracking-[0.2em] text-ink-faint">
          Workspace
        </p>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onNavigate?.(item.id);
                onClose?.();
              }}
              aria-current={active ? 'page' : undefined}
              className={`group flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition ${
                active
                  ? 'border-up/20 bg-up/10 text-ink'
                  : 'border-transparent text-ink-muted hover:border-line/60 hover:bg-surface/60 hover:text-ink'
              }`}
            >
              <span
                className={`grid h-8 w-8 shrink-0 place-items-center rounded-md border transition ${
                  active
                    ? 'border-up/30 bg-up/10 text-up'
                    : 'border-line/50 bg-surface/60 text-ink-faint group-hover:text-ink-muted'
                }`}
              >
                <Icon size={15} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold">
                  {item.label}
                </span>
                <span className="block truncate text-[10px] text-ink-faint">
                  {item.hint}
                </span>
              </span>
              {active && <span className="h-5 w-1 rounded-full bg-up" />}
            </button>
          );
        })}
      </nav>

      {/* Footer */}
      <div className="shrink-0 space-y-2 border-t border-line/50 p-3">
        <div
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-[10px] font-mono font-bold uppercase tracking-wider ${
            apiMode === 'LIVE'
              ? 'border-up/30 bg-up/10 text-up'
              : 'border-warn/30 bg-warn/10 text-warn'
          }`}
        >
          <Radio size={12} className={apiMode === 'LIVE' ? 'animate-pulse' : ''} />
          <span className="truncate">
            {apiMode === 'LIVE' ? 'Live gateway' : 'Sandbox mode'}
          </span>
        </div>

        {username && (
          <div className="flex items-center gap-3 rounded-lg border border-line/50 bg-surface/50 px-3 py-2">
            <div className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line bg-surface-2 text-xs font-bold font-mono uppercase text-ink-muted">
              {username[0] || 'U'}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-ink">{username}</p>
              <p className="truncate text-[10px] text-ink-faint">Authenticated</p>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={logout}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-line/60 px-3 py-2 text-[10px] font-mono font-bold uppercase tracking-wider text-ink-muted transition hover:border-down/40 hover:bg-down/10 hover:text-down"
        >
          <LogOut size={12} />
          Sign out
        </button>
      </div>
    </>
  );
};

export const Sidebar = ({
  open = false,
  onClose,
  activeSection,
  onNavigate,
  menuTriggerRef,
}) => {
  const drawerRef = useRef(null);
  const closeButtonRef = useRef(null);
  const onCloseRef = useRef(onClose);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const restoreTriggerFocus = useCallback(() => {
    const trigger = menuTriggerRef?.current;
    if (trigger?.isConnected && typeof trigger.focus === 'function') {
      trigger.focus();
    }
  }, [menuTriggerRef]);

  // Lock body scrolling while open and restore the exact previous inline value.
  useEffect(() => {
    if (!open) return undefined;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  // Move focus into the drawer on open; restore it only when the drawer closes.
  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      const target = closeButtonRef.current || drawerRef.current;
      target?.focus();
      return undefined;
    }

    if (!wasOpenRef.current) return undefined;

    wasOpenRef.current = false;
    restoreTriggerFocus();
    return undefined;
  }, [open, restoreTriggerFocus]);

  // Handle unmount while the drawer is open (e.g. sign-out route transition).
  useEffect(
    () => () => {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        const trigger = menuTriggerRef?.current;
        if (trigger?.isConnected && typeof trigger.focus === 'function') {
          trigger.focus();
        }
      }
    },
    [menuTriggerRef]
  );

  // Trap focus in the drawer, close on Escape, and leave other modals alone.
  useEffect(() => {
    if (!open) return undefined;

    const handleKeyDown = (event) => {
      const anotherModalOpen = Array.from(
        document.querySelectorAll('[role="dialog"][aria-modal="true"]')
      ).some(
        (dialog) =>
          dialog !== drawerRef.current &&
          dialog.getClientRects().length > 0
      );

      if (anotherModalOpen) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current?.();
        return;
      }

      if (event.key !== 'Tab') return;

      const drawer = drawerRef.current;
      if (!drawer) return;

      const focusable = getFocusableElements(drawer);
      if (focusable.length === 0) {
        event.preventDefault();
        drawer.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (active === drawer || !drawer.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }

      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  return (
    <>
      <aside className="sticky top-0 hidden h-screen w-[268px] shrink-0 flex-col border-r border-line/50 bg-canvas/80 backdrop-blur-xl lg:flex">
        <SidebarContent
          activeSection={activeSection}
          onNavigate={onNavigate}
          onClose={onClose}
        />
      </aside>

      {/* Mobile drawer */}
      <div
        className={`fixed inset-0 z-50 lg:hidden ${
          open ? '' : 'pointer-events-none'
        }`}
        aria-hidden={open ? undefined : true}
        inert={open ? undefined : true}
      >
        <div
          aria-hidden="true"
          onClick={onClose}
          className={`absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity duration-300 motion-reduce:transition-none ${
            open ? 'opacity-100' : 'opacity-0'
          }`}
        />
        <aside
          ref={drawerRef}
          id="mobile-navigation-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
          tabIndex={-1}
          className={`absolute left-0 top-0 flex h-full w-[280px] flex-col border-r border-line/60 bg-canvas shadow-2xl transition-transform duration-300 motion-reduce:transition-none ${
            open ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          <SidebarContent
            activeSection={activeSection}
            onNavigate={onNavigate}
            onClose={onClose}
            closeButtonRef={closeButtonRef}
          />
        </aside>
      </div>
    </>
  );
};
