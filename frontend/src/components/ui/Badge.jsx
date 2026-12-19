const TONES = {
  neutral: 'border-line/70 bg-surface/60 text-ink-muted',
  up: 'border-up/30 bg-up/10 text-up',
  down: 'border-down/30 bg-down/10 text-down',
  warn: 'border-warn/30 bg-warn/10 text-warn',
  info: 'border-info/30 bg-info/10 text-info',
};

export const Badge = ({ tone = 'neutral', className = '', children }) => (
  <span
    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-mono font-bold uppercase tracking-wider ${
      TONES[tone] ?? TONES.neutral
    } ${className}`}
  >
    {children}
  </span>
);
