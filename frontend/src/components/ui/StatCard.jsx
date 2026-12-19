import { Badge } from './Badge';

const TONES = {
  neutral: {
    value: 'text-ink',
    chip: 'border-line/60 bg-surface/70 text-ink-muted',
  },
  up: {
    value: 'text-up',
    chip: 'border-up/25 bg-up/10 text-up',
  },
  down: {
    value: 'text-down',
    chip: 'border-down/25 bg-down/10 text-down',
  },
  info: {
    value: 'text-ink',
    chip: 'border-info/25 bg-info/10 text-info',
  },
};

export const StatCard = ({
  label,
  value,
  caption,
  delta,
  tone = 'neutral',
  icon: Icon,
  isLoading = false,
  className = '',
}) => {
  const palette = TONES[tone] ?? TONES.neutral;

  return (
    <div
      className={`group relative overflow-hidden rounded-xl border border-line/60 bg-gradient-to-br from-surface-2/85 to-surface/90 p-4 shadow-[0_24px_60px_-48px_rgba(0,0,0,0.95)] ${className}`}
    >
      <div className="pointer-events-none absolute -right-8 -top-8 h-24 w-24 rounded-full bg-up/10 blur-2xl transition-opacity duration-300 group-hover:opacity-80" />

      <div className="flex items-center justify-between gap-3">
        <span className="text-[10px] font-mono font-bold uppercase tracking-[0.16em] text-ink-faint">
          {label}
        </span>
        {Icon && (
          <span
            className={`grid h-8 w-8 place-items-center rounded-lg border ${palette.chip}`}
          >
            <Icon size={15} />
          </span>
        )}
      </div>

      <div className="mt-4 flex items-end justify-between gap-2">
        {isLoading ? (
          <span className="h-7 w-28 animate-pulse rounded bg-line/50" />
        ) : (
          <span
            className={`font-mono text-2xl font-bold leading-none tracking-tight ${palette.value}`}
          >
            {value}
          </span>
        )}
        {!isLoading && delta && <Badge tone={tone}>{delta}</Badge>}
      </div>

      {caption && (
        <p className="mt-2 truncate text-[11px] text-ink-faint">{caption}</p>
      )}
    </div>
  );
};
