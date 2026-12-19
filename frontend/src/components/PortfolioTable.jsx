import { ArrowDownRight, ArrowUpRight, Briefcase, RefreshCw, Wallet } from 'lucide-react';
import { Card, CardHeader } from './ui/Card';

const money = (value) => {
  const n = Number(value) || 0;
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
};

export const PortfolioTable = ({
  portfolio,
  isLoading,
  onSelectSymbol,
  onRefresh,
  activeSymbol,
  error = null,
}) => {
  if (isLoading) {
    return (
      <Card id="portfolio-loading" className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-line/50 px-5 py-4">
          <div className="h-4 w-32 animate-pulse rounded bg-line/50" />
          <div className="h-7 w-7 animate-pulse rounded bg-line/50" />
        </div>
        <div className="space-y-2 p-5">
          <div className="h-10 animate-pulse rounded bg-line/40" />
          <div className="h-10 animate-pulse rounded bg-line/40" />
          <div className="h-10 animate-pulse rounded bg-line/40" />
        </div>
      </Card>
    );
  }

  const positions = Array.isArray(portfolio?.positions) ? portfolio.positions : [];
  const selectedSymbol = (activeSymbol || '').toUpperCase();

  return (
    <Card id="portfolio-card" className="overflow-hidden">
      <CardHeader
        title="Holdings"
        subtitle="Open positions and live P&L"
        icon={Briefcase}
        action={
          <button
            type="button"
            onClick={onRefresh}
            className="grid h-8 w-8 place-items-center rounded-lg border border-line/60 bg-surface/60 text-ink-muted transition hover:text-ink"
            title="Refresh portfolio"
            aria-label="Refresh portfolio"
          >
            <RefreshCw size={13} />
          </button>
        }
      />

      <div className="overflow-x-auto">
        {error ? (
          <div role="alert" className="px-5 py-8 text-center text-sm text-warn">
            {error.connectivity
              ? 'Holdings could not be loaded. See the system notice above.'
              : error.message}
          </div>
        ) : positions.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <div className="grid h-12 w-12 place-items-center rounded-xl border border-line/60 bg-surface/60 text-ink-faint">
              <Wallet size={20} />
            </div>
            <p className="mt-3 text-sm font-medium text-ink-muted">
              No open positions
            </p>
            <p className="mt-1 text-xs text-ink-faint">
              Execute a BUY order to start building your portfolio.
            </p>
          </div>
        ) : (
          <table className="w-full min-w-[780px] text-left font-mono text-sm">
            <thead className="bg-surface/40">
              <tr className="text-[10px] uppercase tracking-wider text-ink-faint">
                <th className="px-5 py-3 font-semibold">Symbol</th>
                <th className="px-4 py-3 text-right font-semibold">Quantity</th>
                <th className="px-4 py-3 text-right font-semibold">Avg. cost</th>
                <th className="px-4 py-3 text-right font-semibold">Last price</th>
                <th className="px-4 py-3 text-right font-semibold">Gap</th>
                <th className="px-4 py-3 text-right font-semibold">Market value</th>
                <th className="px-5 py-3 text-right font-semibold">Unrealized P&L</th>
              </tr>
            </thead>
            <tbody>
              {positions.map((pos) => {
                const gap = pos.currentPrice - pos.averageCost;
                const gapPercent = pos.averageCost > 0 ? (gap / pos.averageCost) * 100 : 0;
                const isBullish = gap >= 0;
                const isActive = selectedSymbol === pos.symbol.toUpperCase();

                return (
                  <tr
                    key={pos.symbol}
                    onClick={() => onSelectSymbol(pos.symbol)}
                    className={`cursor-pointer border-t border-line/30 transition select-none ${
                      isActive
                        ? 'bg-surface/50 shadow-[inset_2px_0_0_0_#10b981]'
                        : 'hover:bg-surface/30'
                    }`}
                  >
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            isActive ? 'bg-up' : 'bg-info'
                          }`}
                        />
                        <span className="font-sans text-sm font-bold text-ink">
                          {pos.symbol}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-medium text-ink-muted">
                      {pos.quantity}
                    </td>
                    <td className="px-4 py-3 text-right text-ink-muted">
                      {money(pos.averageCost)}
                    </td>
                    <td className="px-4 py-3 text-right text-ink">
                      {money(pos.currentPrice)}
                    </td>
                    <td
                      className={`px-4 py-3 text-right font-bold ${
                        isBullish ? 'text-up' : 'text-down'
                      }`}
                    >
                      <span className="inline-flex items-center justify-end gap-0.5">
                        {isBullish ? (
                          <ArrowUpRight size={12} />
                        ) : (
                          <ArrowDownRight size={12} />
                        )}
                        {isBullish ? '+' : ''}
                        {money(gap)}
                      </span>
                      <span className="block text-[9px] font-medium opacity-80">
                        ({isBullish ? '+' : ''}
                        {gapPercent.toFixed(2)}%)
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-ink">
                      {money(pos.marketValue)}
                    </td>
                    <td
                      className={`px-5 py-3 text-right font-extrabold ${
                        pos.unrealizedPnL >= 0 ? 'text-up' : 'text-down'
                      }`}
                    >
                      {pos.unrealizedPnL >= 0 ? '+' : ''}
                      {money(pos.unrealizedPnL)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </Card>
  );
};
