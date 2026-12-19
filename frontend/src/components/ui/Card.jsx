/**
 * Surface primitives for the ApexTrade dashboard.
 * Purely presentational: no data, auth, or trading behavior lives here.
 */

export const Card = ({ className = '', children, ...props }) => (
  <div
    className={`relative rounded-xl border border-line/60 bg-surface-2/60 shadow-[0_24px_60px_-48px_rgba(0,0,0,0.95)] backdrop-blur-sm ${className}`}
    {...props}
  >
    {children}
  </div>
);

export const CardHeader = ({
  title,
  subtitle,
  icon: Icon,
  action,
  className = '',
}) => (
  <div
    className={`flex items-start justify-between gap-3 border-b border-line/50 px-5 py-4 ${className}`}
  >
    <div className="flex min-w-0 items-center gap-2.5">
      {Icon && (
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line/60 bg-surface/70 text-info">
          <Icon size={15} />
        </span>
      )}
      <div className="min-w-0">
        <h3 className="truncate text-[13px] font-semibold uppercase tracking-wider text-ink-muted">
          {title}
        </h3>
        {subtitle && (
          <p className="truncate text-[11px] text-ink-faint">{subtitle}</p>
        )}
      </div>
    </div>
    {action}
  </div>
);
