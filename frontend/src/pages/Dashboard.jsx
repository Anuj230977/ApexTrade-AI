import { useState, useEffect, useRef } from 'react';
import { api, isApiRequestIdentityCurrent } from '../services/api';
import { useAuth } from '../hooks/useAuth';
import { AppShell } from '../components/layout/AppShell';
import { CandleChart } from '../components/CandleChart';
import { SignalIntelligence } from '../components/SignalIntelligence';
import { TradingPanel } from '../components/TradingPanel';
import { PortfolioTable } from '../components/PortfolioTable';
import { TransactionHistory } from '../components/TransactionHistory';
import { PortfolioSummary } from '../components/dashboard/PortfolioSummary';
import { Badge } from '../components/ui/Badge';
import { Shield, Sparkles, CloudOff } from 'lucide-react';

// Only transport/gateway failures indicate an unreachable backend. HTTP errors
// such as 400 or 401 mean the backend answered, so they must not raise the
// global outage banner.
const isConnectivityFailure = (error) => {
  if (!error) return false;
  if (error.code === 'NETWORK_ERROR' || error.outcomeUnknown) return true;
  const status = error.status;
  return status === 0 || status === 502 || status === 503 || status === 504;
};

export const Dashboard = () => {
  const { requestIdentity } = useAuth();
  // State for current symbol being actively analyzed/traded
  const [symbol, setSymbol] = useState('AAPL');

  // Historical chart configs
  const [period, setPeriod] = useState('1mo');
  const [interval, setInterval] = useState('1d');

  // Backend Data States
  const [walletBalance, setWalletBalance] = useState(null);
  const [portfolio, setPortfolio] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [historyData, setHistoryData] = useState([]);
  const [signalData, setSignalData] = useState(null);

  // Loading States
  const [isWalletLoading, setIsWalletLoading] = useState(true);
  const [isPortfolioLoading, setIsPortfolioLoading] = useState(true);
  const [isTransactionsLoading, setIsTransactionsLoading] = useState(true);
  const [isHistoryLoading, setIsHistoryLoading] = useState(true);
  const [isSignalLoading, setIsSignalLoading] = useState(true);

  // Keep each financial request's failure independent so retries cannot mask
  // another section's error.
  const [recordErrors, setRecordErrors] = useState({
    wallet: null,
    portfolio: null,
    transactions: null,
  });
  const [historyError, setHistoryError] = useState(null);
  const [signalError, setSignalError] = useState(null);
  const [activeSection, setActiveSection] = useState('terminal');

  const terminalSectionRef = useRef(null);
  const analyticsSectionRef = useRef(null);
  const portfolioSectionRef = useRef(null);
  const activitySectionRef = useRef(null);
  const recordsRequestIdRef = useRef(0);
  const marketRequestIdRef = useRef(0);

  const formatRequestError = (error, fallback) => {
    if (error?.status === 401) return 'Your session is no longer authorized. Sign in again.';
    return error?.error || error?.message || fallback;
  };

  // 1. Fetch User Financial Records (Wallet, Portfolio, Transactions)
  const fetchUserRecords = async (identity = requestIdentity) => {
    if (!identity || !isApiRequestIdentityCurrent(identity, true)) return;
    const requestId = ++recordsRequestIdRef.current;

    setIsWalletLoading(true);
    setIsPortfolioLoading(true);
    setIsTransactionsLoading(true);

    const [walletResult, portfolioResult, transactionsResult] =
      await Promise.allSettled([
        api.wallet.getBalance(identity),
        api.portfolio.getPortfolio(identity),
        api.transactions.getTransactions(identity),
      ]);

    // Ignore superseded results and any response from another account/session.
    if (requestId !== recordsRequestIdRef.current) return;
    if (!isApiRequestIdentityCurrent(identity, true)) return;

    if (walletResult.status === 'fulfilled') {
      setWalletBalance(walletResult.value);
      setRecordErrors((previous) => ({ ...previous, wallet: null }));
    } else {
      console.warn('[Dashboard] Error gathering wallet balance.', walletResult.reason);
      setWalletBalance(null);
      setRecordErrors((previous) => ({
        ...previous,
        wallet: {
          message: formatRequestError(walletResult.reason, 'Wallet balance is unavailable.'),
          connectivity: isConnectivityFailure(walletResult.reason),
        },
      }));
    }

    if (portfolioResult.status === 'fulfilled') {
      setPortfolio(portfolioResult.value);
      setRecordErrors((previous) => ({ ...previous, portfolio: null }));
    } else {
      console.warn('[Dashboard] Error gathering portfolio.', portfolioResult.reason);
      setPortfolio(null);
      setRecordErrors((previous) => ({
        ...previous,
        portfolio: {
          message: formatRequestError(portfolioResult.reason, 'Portfolio is unavailable.'),
          connectivity: isConnectivityFailure(portfolioResult.reason),
        },
      }));
    }

    if (transactionsResult.status === 'fulfilled') {
      setTransactions(transactionsResult.value);
      setRecordErrors((previous) => ({ ...previous, transactions: null }));
    } else {
      console.warn('[Dashboard] Error gathering transaction history.', transactionsResult.reason);
      setTransactions([]);
      setRecordErrors((previous) => ({
        ...previous,
        transactions: {
          message: formatRequestError(transactionsResult.reason, 'Transactions are unavailable.'),
          connectivity: isConnectivityFailure(transactionsResult.reason),
        },
      }));
    }

    setIsWalletLoading(false);
    setIsPortfolioLoading(false);
    setIsTransactionsLoading(false);
  };

  // 2. Fetch Market Data for Selected Symbol (Price history + AI Signal)
  const fetchMarketData = async (identity = requestIdentity) => {
    if (!identity || !isApiRequestIdentityCurrent(identity, true)) return;
    const requestId = ++marketRequestIdRef.current;

    setIsHistoryLoading(true);
    setIsSignalLoading(true);

    const [historyResult, signalResult] = await Promise.allSettled([
      api.market.getHistory(symbol, period, interval, identity),
      api.market.getSignal(symbol, identity),
    ]);

    // Ignore a superseded request or one that belongs to a previous environment.
    if (requestId !== marketRequestIdRef.current) return;
    if (!isApiRequestIdentityCurrent(identity, true)) return;

    if (historyResult.status === 'fulfilled') {
      setHistoryData(historyResult.value.data || []);
      setHistoryError(null);
    } else {
      console.warn(`[Dashboard] Error retrieving price history for ${symbol}.`, historyResult.reason);
      setHistoryData([]);
      setHistoryError({
        message: formatRequestError(historyResult.reason, 'Price history is unavailable.'),
        connectivity: isConnectivityFailure(historyResult.reason),
      });
    }

    if (signalResult.status === 'fulfilled') {
      setSignalData(signalResult.value);
      setSignalError(null);
    } else {
      console.warn(`[Dashboard] Error retrieving AI signal for ${symbol}.`, signalResult.reason);
      setSignalData(null);
      setSignalError(formatRequestError(signalResult.reason, 'AI signal is unavailable.'));
      // Signal failures stay local to the signal card and never mark the
      // entire backend offline.
    }

    setIsHistoryLoading(false);
    setIsSignalLoading(false);
  };

  // Dispatchers
  useEffect(() => {
    if (requestIdentity) fetchUserRecords(requestIdentity);
  }, [requestIdentity]);

  useEffect(() => {
    if (requestIdentity) fetchMarketData(requestIdentity);
  }, [symbol, period, interval, requestIdentity]);

  // Handler for successful trades: triggers instant reload of user balances/allocations
  const handleTradeSuccess = () => {
    fetchUserRecords(requestIdentity);
  };

  const handleSectionNavigate = (section) => {
    setActiveSection(section);

    const refMap = {
      terminal: terminalSectionRef,
      analytics: analyticsSectionRef,
      portfolio: portfolioSectionRef,
      activity: activitySectionRef,
    };

    refMap[section]?.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // The outage banner appears only when an independent request group actually
  // failed with a connectivity error. A success in one group cannot hide a
  // failure in the other, and signal errors stay in the signal card.
  const recordConnectivityError = Object.values(recordErrors).find(
    (error) => error?.connectivity
  );
  const isConnectivityIssue = Boolean(recordConnectivityError || historyError?.connectivity);
  const offlineMessage = recordConnectivityError?.message || historyError?.message;

  return (
    <AppShell activeSection={activeSection} onNavigate={handleSectionNavigate}>
      <div ref={terminalSectionRef} className="space-y-5">
        {/* Offline Alert Bar */}
        {isConnectivityIssue && (
          <div className="apex-fade-up flex flex-col gap-2 rounded-xl border border-warn/30 bg-warn/10 p-3 text-xs text-warn sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2">
              <CloudOff size={16} className="mt-0.5 shrink-0 animate-pulse" />
              <span className="leading-relaxed">
                <strong className="font-semibold">System notice:</strong>{' '}
                {offlineMessage || 'The selected API is unavailable.'}{' '}
                The current mode was preserved; no automatic switch to local demo mode occurred.
              </span>
            </div>
            <Badge tone="warn" className="w-fit shrink-0">
              API unavailable
            </Badge>
          </div>
        )}

        {/* Gateway status strip */}
        <section className="apex-fade-up overflow-hidden rounded-xl border border-line/50 bg-gradient-to-r from-surface/80 via-surface-2/40 to-surface/80 px-4 py-3">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 font-mono text-[10px] uppercase tracking-wider text-ink-muted">
              <span className="inline-flex items-center gap-1.5">
                <Shield size={13} className="text-info" />
                Secure client gateway
              </span>
              <span className="inline-flex items-center gap-1.5 text-ink">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-up" />
                Paper trading environment
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Sparkles size={13} className="text-up" />
                AI models active
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone="info">Paper only</Badge>
              <span className="text-[10px] font-mono uppercase tracking-wider text-ink-faint">
                No real funds at risk
              </span>
            </div>
          </div>
        </section>

        {/* Portfolio KPI cards */}
        <PortfolioSummary
          portfolio={portfolio}
          walletBalance={walletBalance}
          isLoading={isPortfolioLoading || isWalletLoading}
          walletError={recordErrors.wallet}
          portfolioError={recordErrors.portfolio}
        />

        {/* Main analytics + execution grid */}
        <div
          ref={analyticsSectionRef}
          className="grid grid-cols-1 items-start gap-5 xl:grid-cols-3"
        >
          {/* Chart + holdings */}
          <div className="min-w-0 space-y-5 xl:col-span-2">
            <div className="h-[520px] min-w-0">
              <CandleChart
                symbol={symbol}
                historyData={historyData}
                isLoading={isHistoryLoading}
                error={historyError?.message}
                period={period}
                interval={interval}
                onPeriodChange={setPeriod}
                onIntervalChange={setInterval}
                onRefresh={() => fetchMarketData(requestIdentity)}
              />
            </div>

            <div ref={portfolioSectionRef} className="min-w-0">
              <PortfolioTable
                portfolio={portfolio}
                isLoading={isPortfolioLoading}
                error={recordErrors.portfolio}
                onSelectSymbol={setSymbol}
                onRefresh={() => fetchUserRecords(requestIdentity)}
                activeSymbol={symbol}
              />
            </div>
          </div>

          {/* Execution desk + AI signal */}
          <div className="min-w-0 space-y-5">
            <TradingPanel
              activeSymbol={symbol}
              onSymbolChange={setSymbol}
              walletBalance={walletBalance}
              portfolio={portfolio}
              onTradeSuccess={handleTradeSuccess}
              requestIdentity={requestIdentity}
            />

            <SignalIntelligence
              symbol={symbol}
              signalData={signalData}
              isLoading={isSignalLoading}
                error={signalError}
            />
          </div>
        </div>

        {/* Chronological transaction audit logs */}
        <div ref={activitySectionRef} className="min-w-0">
          <TransactionHistory
            transactions={transactions}
            isLoading={isTransactionsLoading}
            error={recordErrors.transactions}
            onRefresh={() => fetchUserRecords(requestIdentity)}
          />
        </div>
      </div>
    </AppShell>
  );
};
