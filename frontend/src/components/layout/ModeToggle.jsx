import { useCallback, useEffect, useRef, useState } from 'react';
import { Radio } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import { useTradeSubmissionActive } from '../../services/tradeActivity';
import { ConfirmDialog } from '../ui/ConfirmDialog';

const MODES = [
  { id: 'SANDBOX', label: 'SANDBOX', shortLabel: 'SBX' },
  { id: 'LIVE', label: 'LIVE', shortLabel: 'LIVE' },
];

const buildDialogCopy = (isAuth) => ({
  LIVE: {
    title: 'Switch to LIVE gateway?',
    description:
      'LIVE uses backend accounts, real market data, and AI signals. Your Sandbox account and balance are separate and will not be transferred.',
    bullets: [
      isAuth
        ? 'You must sign in or register with a backend account.'
        : 'You will be signed out and must sign in or register with a backend account.',
      'New backend paper accounts start with $10,000 in virtual cash.',
      'Paper trading only — orders never reach a real broker.',
    ],
    confirmLabel: isAuth ? 'Switch to LIVE' : 'Switch to LIVE & sign out',
    tone: 'live',
  },
  SANDBOX: {
    title: 'Switch to Sandbox?',
    description:
      'Sandbox uses locally simulated data and a separate account stored in this browser. Your LIVE account and balance stay on the backend and will not be transferred.',
    bullets: [
      isAuth
        ? 'You must sign in or register with a Sandbox account.'
        : 'You will be signed out and must sign in or register with a Sandbox account.',
      'Sandbox credits are stored only in this browser.',
      'Paper trading only — no real funds are involved.',
    ],
    confirmLabel: isAuth ? 'Switch to Sandbox' : 'Switch to Sandbox & sign out',
    tone: 'warn',
  },
});

/**
 * Persistent SANDBOX / LIVE control. Switching always requires confirmation
 * and signs the user out so accounts and balances are never mixed.
 *
 * variant: 'topbar' (compact) or 'auth' (larger targets for the login page).
 * disabled: blocks switching while another request (e.g. login) is in flight.
 */
export const ModeToggle = ({ variant = 'topbar', disabled = false }) => {
  const { apiMode, switchApiMode } = useAuth();
  const isTradeActive = useTradeSubmissionActive();
  const [pendingMode, setPendingMode] = useState(null);
  const [isSwitching, setIsSwitching] = useState(false);
  const [switchError, setSwitchError] = useState(null);
  const isAuth = variant === 'auth';
  const switchLocked = isTradeActive || disabled || isSwitching;

  const handleCancel = useCallback(() => setPendingMode(null), []);

  const handleConfirm = useCallback(async () => {
    if (!pendingMode || switchLocked) return;
    setIsSwitching(true);
    setSwitchError(null);
    try {
      const changed = await switchApiMode(pendingMode);
      if (!changed) {
        setSwitchError('The mode was not changed. Check the current session and order state, then try again.');
      }
      setPendingMode(null);
    } catch (error) {
      setPendingMode(null);
      setSwitchError(
        error?.message || 'The browser could not safely coordinate this mode change across tabs.'
      );
    } finally {
      setIsSwitching(false);
    }
  }, [pendingMode, switchApiMode, switchLocked]);

  const copy = pendingMode ? buildDialogCopy(isAuth)[pendingMode] : null;
  const lockedNote = isTradeActive
    ? 'An order is currently being submitted. Wait for it to finish before switching modes.'
    : disabled
      ? 'Please wait for the current request to finish before switching modes.'
      : isSwitching
        ? 'Coordinating the mode change across open tabs.'
      : null;

  return (
    <>
      <div>
        <div
          role="group"
          aria-label="Trading environment"
          className={`flex items-center gap-1 rounded-lg border border-line/60 bg-surface/60 p-1 font-mono font-bold uppercase tracking-wider ${
            isAuth ? 'text-[11px]' : 'text-[10px]'
          }`}
        >
          {MODES.map((mode) => {
          const active = apiMode === mode.id;
          const blocked = !active && switchLocked;
          const activeTone =
            mode.id === 'LIVE'
              ? 'border-up/40 bg-up/15 text-up'
              : 'border-warn/40 bg-warn/15 text-warn';
          const idleTone =
            'border-transparent text-ink-faint hover:border-line/60 hover:bg-surface-2/60 hover:text-ink-muted';

          return (
            <button
              key={mode.id}
              type="button"
              aria-label={mode.id}
              aria-pressed={active}
              disabled={blocked}
              title={
                active
                  ? `Current mode: ${mode.id}`
                  : blocked
                    ? 'Wait for the current request to finish before switching modes'
                    : `Switch to ${mode.id}`
              }
              onClick={() => {
                if (active || switchLocked) return;
                setPendingMode(mode.id);
              }}
              className={`inline-flex items-center gap-1.5 rounded-md border transition motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-40 ${
                isAuth ? 'min-h-11 px-3 py-2' : 'min-h-8 px-2.5 py-1.5'
              } ${active ? activeTone : idleTone}`}
            >
              {active && (
                <Radio
                  size={11}
                  className={
                    mode.id === 'LIVE'
                      ? 'animate-pulse motion-reduce:animate-none'
                      : ''
                  }
                />
              )}
              <span className="hidden sm:inline">{mode.label}</span>
              <span className="sm:hidden">{mode.shortLabel}</span>
            </button>
          );
          })}
        </div>
        {switchError && (
          <p role="alert" className="mt-2 max-w-xs text-xs text-rose-300">
            {switchError}
          </p>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(copy)}
        title={copy?.title}
        description={copy?.description}
        bullets={copy?.bullets}
        confirmLabel={copy?.confirmLabel}
        tone={copy?.tone}
        confirmDisabled={switchLocked}
        disabledNote={lockedNote}
        onCancel={handleCancel}
        onConfirm={handleConfirm}
      />
    </>
  );
};

/**
 * Persistent polite live region mounted once at the app root so mode changes
 * are announced even when switching signs the user out and swaps routes.
 */
export const ModeChangeAnnouncer = () => {
  const { apiMode } = useAuth();
  const [announcement, setAnnouncement] = useState('');
  const previousModeRef = useRef(apiMode);

  useEffect(() => {
    if (previousModeRef.current === apiMode) return;
    previousModeRef.current = apiMode;
    setAnnouncement(
      apiMode === 'LIVE'
        ? 'Trading environment changed to LIVE gateway. Sign in with a backend account.'
        : 'Trading environment changed to Sandbox mode. Sign in with a Sandbox account.'
    );
  }, [apiMode]);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="sr-only"
    >
      {announcement}
    </div>
  );
};
