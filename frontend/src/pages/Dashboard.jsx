import { useState, useEffect, useRef } from 'react';
import { api } from '../services/api';
import { AppShell } from '../components/layout/AppShell';
import { CandleChart } from '../components/CandleChart';
import { SignalIntelligence } from '../components/SignalIntelligence';
import { TradingPanel } from '../components/TradingPanel';
import { PortfolioTable } from '../components/PortfolioTable';
import { TransactionHistory } from '../components/TransactionHistory';
import { PortfolioSummary } from '../components/dashboard/PortfolioSummary';
import { Badge } from '../components/ui/Badge';
import { Shield, Sparkles, CloudOff } from 'lucide-react';

export const Dashboard = () => {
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

  // Track connection failures without changing the selected API mode
  const [isBackendOffline, setIsBackendOffline] = useState(false);
  const [recordsError, setRecordsError] = useState(null);
  const [historyError, setHistoryError] = useState(null);
  const [signalError, setSignalError] = useState(null);
  const [activeSection, setActiveSection] = useState('terminal');

  const terminalSectionRef = useRef(null);
  const analyticsSectionRef = useRef(null);
  const portfolioSectionRef = useRef(null);
  const activitySectionRef = useRef(null);

  // 1. Fetch User Financial Records (Wallet, Portfolio, Transactions)
  const fetchUserRecords = async () => {
    setIsWalletLoading(true);
    setIsPortfolioLoading(true);
    setIsTransactionsLoading(true);
    setRecordsError(null);

    try {
      const [walletRes, portfolioRes, transactionsRes] = await Promise.all([
        api.wallet.getBalance(),
        api.portfolio.getPortfolio(),
        api.transactions.getTransactions(),
      ]);

      setWalletBalance(walletRes);
      setPortfolio(portfolioRes);
      setTransactions(transactionsRes);
      setIsBackendOffline(false);
    } catch (err) {
      console.warn('[Dashboard] Error gathering financial records.', err);
      setIsBackendOffline(true);
      setRecordsError('The selected API is unavailable. Your current mode was not changed.');
    } finally {
      setIsWalletLoading(false);
      setIsPortfolioLoading(false);
      setIsTransactionsLoading(false);
    }
  };

  // 2. Fetch Market Data for Selected Symbol (Price history + AI Signal)
  const fetchMarketData = async () => {
    setIsHistoryLoading(true);
    setIsSignalLoading(true);
    setHistoryError(null);
    setSignalError(null);

    const [historyResult, signalResult] = await Promise.allSettled([
      api.market.getHistory(symbol, period, interval),
      api.market.getSignal(symbol),
    ]);

    if (historyResult.status === 'fulfilled') {
      setHistoryData(historyResult.value.data || []);
      setIsBackendOffline(false);
    } else {
      console.warn(`[Dashboard] Error retrieving price history for ${symbol}.`, historyResult.reason);
      setIsBackendOffline(true);
      setHistoryData([]);
      setHistoryError(
        historyResult.reason?.message || historyResult.reason?.error || 'Price history is unavailable.'
      );
    }

    if (signalResult.status === 'fulfilled') {
      setSignalData(signalResult.value);
    } else {
      console.warn(`[Dashboard] Error retrieving AI signal for ${symbol}.`, signalResult.reason);
      setSignalData(null);
      setSignalError(
        signalResult.reason?.message || signalResult.reason?.error || 'AI signal is unavailable.'
      );
    }

    setIsHistoryLoading(false);
    setIsSignalLoading(false);
  };

  // Dispatchers
  useEffect(() => {
    fetchUserRecords();
  }, []);

  useEffect(() => {
    fetchMarketData();
  }, [symbol, period, interval]);

  // Handler for successful trades: triggers instant reload of user balances/allocations
  const handleTradeSuccess = () => {
    fetchUserRecords();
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

  return (
    <AppShell activeSection={activeSection} onNavigate={handleSectionNavigate}>
      <div ref={terminalSectionRef} className="space-y-5">
        {/* Offline Alert Bar */}
        {isBackendOffline && (
          <div className="apex-fade-up flex flex-col gap-2 rounded-xl border border-warn/30 bg-warn/10 p-3 text-xs text-warn sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2">
              <CloudOff size={16} className="mt-0.5 shrink-0 animate-pulse" />
              <span className="leading-relaxed">
                <strong className="font-semibold">System notice:</strong>{' '}
                {recordsError || historyError || 'The selected API is unavailable.'}{' '}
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
                error={historyError}
                period={period}
                interval={interval}
                onPeriodChange={setPeriod}
                onIntervalChange={setInterval}
                onRefresh={fetchMarketData}
              />
            </div>

            <div ref={portfolioSectionRef} className="min-w-0">
              <PortfolioTable
                portfolio={portfolio}
                isLoading={isPortfolioLoading}
                onSelectSymbol={setSymbol}
                onRefresh={fetchUserRecords}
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
            onRefresh={fetchUserRecords}
          />
        </div>
      </div>
    </AppShell>
  );
};
