import { BarChart3, Landmark, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import { StatCard } from '../ui/StatCard';

const money = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `$${n.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
};

const signedMoney = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const sign = n >= 0 ? '+' : '-';
  return `${sign}$${Math.abs(n).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
};

const signedPercent = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
};

/**
 * Read-only portfolio KPI strip. Derives values from the existing
 * portfolio/wallet payloads and never mutates or refetches.
 */
export const PortfolioSummary = ({
  portfolio,
  walletBalance,
  isLoading = false,
  walletError = null,
  portfolioError = null,
}) => {
  const positions = Array.isArray(portfolio?.positions)
    ? portfolio.positions
    : [];

  const totalValue = Number(portfolio?.totalValue) || 0;
  const cashBalance =
    Number(portfolio?.cashBalance ?? walletBalance?.balance) || 0;
  const unrealizedPnL = positions.reduce(
    (sum, position) => sum + (Number(position?.unrealizedPnL) || 0),
    0
  );
  const returnPercent = Number(portfolio?.totalReturnPercent) || 0;

  const pnlTone = unrealizedPnL >= 0 ? 'up' : 'down';
  const returnTone = returnPercent >= 0 ? 'up' : 'down';
  const PnlIcon = unrealizedPnL >= 0 ? TrendingUp : TrendingDown;

  return (
    <section
      className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
      aria-label="Portfolio summary"
    >
      <StatCard
        label="Total equity"
        value={portfolioError ? 'Unavailable' : money(totalValue)}
        caption={`Cash + ${positions.length} open position${positions.length === 1 ? '' : 's'}`}
        icon={Wallet}
        tone="neutral"
        isLoading={isLoading}
        className="apex-fade-up"
      />
      <StatCard
        label="Available cash"
        value={walletError && portfolioError ? 'Unavailable' : money(cashBalance)}
        caption="Buying power ready to deploy"
        icon={Landmark}
        tone="info"
        isLoading={isLoading}
        className="apex-fade-up"
      />
      <StatCard
        label="Unrealized P&L"
        value={portfolioError ? 'Unavailable' : signedMoney(unrealizedPnL)}
        caption="Across all open positions"
        icon={PnlIcon}
        tone={pnlTone}
        isLoading={isLoading}
        className="apex-fade-up"
      />
      <StatCard
        label="Total return"
        value={portfolioError ? 'Unavailable' : signedPercent(returnPercent)}
        caption="Since account inception"
        icon={BarChart3}
        tone={returnTone}
        isLoading={isLoading}
        className="apex-fade-up"
      />
      {walletError && (
        <p role="status" className="text-xs text-warn sm:col-span-2 xl:col-span-4">
          {walletError.connectivity
            ? 'Wallet balance could not be loaded. See the system notice above.'
            : `Wallet balance unavailable: ${walletError.message}`}
        </p>
      )}
    </section>
  );
};
