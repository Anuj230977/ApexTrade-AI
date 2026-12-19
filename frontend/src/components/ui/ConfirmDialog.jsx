import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, LogOut } from 'lucide-react';

const TONES = {
  live: {
    icon: 'border-up/30 bg-up/10 text-up',
    confirm: 'bg-up text-canvas hover:bg-up/90',
  },
  warn: {
    icon: 'border-warn/30 bg-warn/10 text-warn',
    confirm: 'bg-warn text-canvas hover:bg-warn/90',
  },
};

/**
 * Accessible confirmation dialog rendered into document.body so sticky or
 * backdrop-filtered ancestors cannot trap its fixed positioning.
 */
export const ConfirmDialog = ({
  open,
  title,
  description,
  bullets = [],
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'warn',
  confirmDisabled = false,
  disabledNote,
  onConfirm,
  onCancel,
}) => {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef(null);
  const cancelRef = useRef(null);
  const onCancelRef = useRef(onCancel);

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    if (!open) return undefined;

    const previouslyFocused = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    cancelRef.current?.focus();

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCancelRef.current?.();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusable = Array.from(
        dialogRef.current?.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ) ?? []
      ).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      // Pull focus back inside if it ever escaped the dialog.
      if (!dialogRef.current?.contains(active)) {
        event.preventDefault();
        first.focus();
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

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.body.style.overflow = previousOverflow;
      if (
        previouslyFocused &&
        previouslyFocused.isConnected &&
        typeof previouslyFocused.focus === 'function'
      ) {
        previouslyFocused.focus();
      }
    };
  }, [open]);

  if (!open) return null;

  const toneClasses = TONES[tone] || TONES.warn;

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancelRef.current?.();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        className="w-full max-w-md rounded-xl border border-line/70 bg-surface p-5 shadow-2xl sm:p-6"
      >
        <div className="flex items-start gap-3">
          <div
            className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg border ${toneClasses.icon}`}
          >
            <AlertTriangle size={16} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-sm font-semibold text-ink">
              {title}
            </h2>
            {description && (
              <p id={descId} className="mt-1.5 text-xs leading-relaxed text-ink-muted">
                {description}
              </p>
            )}
          </div>
        </div>

        {bullets.length > 0 && (
          <ul className="mt-4 list-disc space-y-1.5 rounded-lg border border-line/60 bg-surface-2/60 py-3 pl-8 pr-4 text-xs leading-relaxed text-ink-muted marker:text-ink-faint">
            {bullets.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}

        {disabledNote && (
          <p
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="mt-3 rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-[11px] text-warn"
          >
            {disabledNote}
          </p>
        )}

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            ref={cancelRef}
            type="button"
            onClick={() => onCancelRef.current?.()}
            className="inline-flex min-h-10 items-center justify-center rounded-lg border border-line/60 bg-surface-2/60 px-4 py-2 text-[11px] font-mono font-bold uppercase tracking-wider text-ink-muted transition motion-reduce:transition-none hover:border-line hover:text-ink"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={confirmDisabled}
            onClick={() => onConfirm?.()}
            className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 py-2 text-[11px] font-mono font-bold uppercase tracking-wider transition motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-40 ${toneClasses.confirm}`}
          >
            <LogOut size={12} />
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
