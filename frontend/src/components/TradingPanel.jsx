import { useMemo, useRef, useState, useEffect } from 'react';
import {
  api,
  AVAILABLE_SYMBOLS,
  getPendingTrade,
  isApiRequestIdentityCurrent,
} from '../services/api';
import {
  acknowledgeCompletedTrade,
  executeTradeOrder,
  initializePendingTrade,
} from '../services/tradeExecution';
import { formatTradeSuccess } from '../services/tradeRecovery';
import { setTradeSubmissionActive } from '../services/tradeActivity';
import { Landmark, CheckCircle2, AlertTriangle, ChevronDown, Search } from 'lucide-react';

function newIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error('Secure random number generation is unavailable');
}

export const TradingPanel = ({
  activeSymbol,
  onSymbolChange,
  walletBalance,
  portfolio,
  onTradeSuccess,
  requestIdentity,
}) => {
  const [tradeType, setTradeType] = useState('BUY');
  const [quantity, setQuantity] = useState(1);
  const [livePrice, setLivePrice] = useState(null);
  const [isFetchingPrice, setIsFetchingPrice] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);
  const [message, setMessage] = useState(null);
  const [symbolQuery, setSymbolQuery] = useState(activeSymbol);
  const [isSymbolMenuOpen, setIsSymbolMenuOpen] = useState(false);
  const inFlightRef = useRef(false);
  const priceRequestIdRef = useRef(0);
  const activeSymbolRef = useRef(activeSymbol);
  activeSymbolRef.current = activeSymbol;
  const requestIdentityRef = useRef(requestIdentity);
  requestIdentityRef.current = requestIdentity;
  const [priceError, setPriceError] = useState(null);
  const [recoveryRecord, setRecoveryRecord] = useState(null);
  const [isAcknowledging, setIsAcknowledging] = useState(false);

  const filteredSymbols = useMemo(() => {
    const query = symbolQuery.trim().toUpperCase();
    return AVAILABLE_SYMBOLS.filter((sym) => sym.toUpperCase().includes(query));
  }, [symbolQuery]);

  // Keep the pending order outside component state so a route change or reload
  // cannot discard an unresolved LIVE order.
  useEffect(() => {
    let active = true;
    if (!requestIdentity?.authenticated) {
      setRecoveryRecord(null);
      return () => { active = false; };
    }
    initializePendingTrade(requestIdentity)
      .then((outcome) => {
        if (active) setRecoveryRecord(outcome.record || null);
      })
      .catch(() => {
        if (active) setRecoveryRecord(getPendingTrade(requestIdentity));
      });
    return () => { active = false; };
  }, [requestIdentity]);

  // Fetch the current symbol's price; an old symbol/mode/session response can
  // never populate this widget.
  const fetchLivePrice = async () => {
    const requestId = ++priceRequestIdRef.current;
    const symbolAtStart = activeSymbol;
    const identityAtStart = requestIdentity;
    if (!identityAtStart || !isApiRequestIdentityCurrent(identityAtStart, true)) return;

    setLivePrice(null);
    setPriceError(null);
    setIsFetchingPrice(true);
    try {
      const res = await api.market.getPrice(symbolAtStart, identityAtStart);
      if (
        requestId !== priceRequestIdRef.current ||
        symbolAtStart !== activeSymbolRef.current ||
        requestIdentityRef.current !== identityAtStart ||
        !isApiRequestIdentityCurrent(identityAtStart, true)
      ) return;
      if (!Number.isFinite(res?.price) || res.price <= 0) {
        throw new Error('A valid market price is unavailable.');
      }
      setLivePrice(res.price);
    } catch (err) {
      if (
        requestId === priceRequestIdRef.current &&
        symbolAtStart === activeSymbolRef.current &&
        requestIdentityRef.current === identityAtStart &&
        isApiRequestIdentityCurrent(identityAtStart, true)
      ) {
        setLivePrice(null);
        setPriceError(err?.message || 'Market price is unavailable.');
      }
    } finally {
      if (requestId === priceRequestIdRef.current) setIsFetchingPrice(false);
    }
  };

  useEffect(() => {
    fetchLivePrice();
    return () => {
      priceRequestIdRef.current += 1;
    };
  }, [activeSymbol, requestIdentity]);

  useEffect(() => {
    setSymbolQuery(activeSymbol);
  }, [activeSymbol]);

  // Mirror the local submission state into the shared store so the mode
  // toggle can block switching while an order is in flight.
  useEffect(() => {
    setTradeSubmissionActive(isExecuting);
    return () => setTradeSubmissionActive(false);
  }, [isExecuting]);

  // Calculations
  const hasValidPrice = Number.isFinite(livePrice) && livePrice > 0;
  const priceToUse = hasValidPrice ? livePrice : 0;
  const estimatedTotal = hasValidPrice
    ? parseFloat((priceToUse * quantity).toFixed(2))
    : null;
  const availableBalance = walletBalance?.balance || 0;

  // Check how many shares of activeSymbol are owned
  const ownedPosition = portfolio?.positions.find(
    (pos) => pos.symbol.toUpperCase() === activeSymbol.toUpperCase()
  );
  const ownedQuantity = ownedPosition?.quantity || 0;

  const executeOrder = async (order, identity, isRecovery = false) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setTradeSubmissionActive(true);
    setIsExecuting(true);
    setMessage(null);
    try {
      const outcome = await executeTradeOrder({
        order,
        identity,
        isRecovery,
        onPendingRecord: setRecoveryRecord,
      });
      if (Object.hasOwn(outcome, 'record')) setRecoveryRecord(outcome.record || null);

      if (outcome.type === 'success') {
        setRecoveryRecord(outcome.record || null);
        setMessage({
          type: outcome.message ? 'warning' : 'success',
          title: outcome.message ? 'Trade completed; recovery-record cleanup needs attention.' : null,
          text: formatTradeSuccess(outcome.order, outcome.result) ||
            'The order completed, but its result details are unavailable.',
        });
        onTradeSuccess?.();
        setQuantity(1);
        if (outcome.message) {
          setMessage((current) => ({
            ...current,
            text: `${current.text} ${outcome.message}`,
          }));
        }
      } else if (outcome.type === 'blocked') {
        setMessage(outcome.record ? null : { type: 'error', text: outcome.message });
      } else {
        setMessage({ type: 'error', text: outcome.message });
      }
    } finally {
      inFlightRef.current = false;
      setTradeSubmissionActive(false);
      setIsExecuting(false);
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (inFlightRef.current) return;
    if (!hasValidPrice) {
      setMessage({ type: 'error', text: 'A valid current market price is required before submitting an order.' });
      return;
    }
    if (!requestIdentity || !isApiRequestIdentityCurrent(requestIdentity, true)) {
      setMessage({ type: 'error', text: 'The account session changed. Sign in again before placing an order.' });
      return;
    }
    if (quantity <= 0) return;

    const existing = getPendingTrade(requestIdentity);
    if (existing) {
      setRecoveryRecord(existing);
      setMessage(null);
      return;
    }

    let idempotencyKey;
    try {
      idempotencyKey = newIdempotencyKey();
    } catch {
      setMessage({
        type: 'error',
        text: 'Secure random number generation is unavailable, so the order was not sent.',
      });
      return;
    }

    await executeOrder({
      idempotencyKey,
      operation: tradeType,
      symbol: activeSymbol.toUpperCase(),
      quantity,
      mode: requestIdentity.mode.mode,
      userId: requestIdentity.userId,
    }, requestIdentity);
  };

  const handleRecovery = async () => {
    if (!recoveryRecord || recoveryRecord.status === 'CONFLICT') return;
    await executeOrder(recoveryRecord, requestIdentity, true);
  };

  const successText = (order, result) =>
    formatTradeSuccess(order, result) ||
    'The order was previously confirmed, but its result details are unavailable.';

  const acknowledgeCompletedOrder = async () => {
    if (
      isAcknowledging ||
      !recoveryRecord ||
      recoveryRecord.status !== 'COMPLETED'
    ) return;
    setIsAcknowledging(true);
    setMessage(null);
    try {
      const outcome = await acknowledgeCompletedTrade(
        requestIdentity,
        recoveryRecord.idempotencyKey
      );
      if (outcome.cleared) {
        setRecoveryRecord(null);
        return;
      }
      if (outcome.record) setRecoveryRecord(outcome.record);
      setMessage({
        type: 'error',
        text: outcome.message || 'The confirmed order could not be safely dismissed. Its recovery record was preserved.',
      });
    } catch (error) {
      setMessage({
        type: 'error',
        text: error?.message || 'The confirmed order could not be safely dismissed. Its recovery record was preserved.',
      });
    } finally {
      setIsAcknowledging(false);
    }
  };

  // Quick quantity setters
  const handlePercentSelect = (percent) => {
    if (tradeType === 'BUY') {
      if (priceToUse > 0) {
        const maxAffordable = Math.floor(availableBalance / priceToUse);
        const targetQty = Math.floor(maxAffordable * (percent / 100));
        setQuantity(Math.max(1, targetQty));
      }
    } else {
      const targetQty = Math.floor(ownedQuantity * (percent / 100));
      setQuantity(Math.max(1, targetQty));
    }
  };

  return (
    <div className="flex h-full flex-col self-start rounded-xl border border-line/60 bg-surface-2/60 p-5 shadow-[0_24px_60px_-48px_rgba(0,0,0,0.95)] backdrop-blur-sm" id="trading-panel-card">
      {/* Panel Title */}
      <div className="flex items-center justify-between border-b border-[#334155]/50 pb-3 mb-4">
        <h3 className="text-xs font-bold uppercase tracking-wider text-[#94a3b8]">
          Execution Desk
        </h3>
        <div className="flex items-center gap-2">
          <Landmark size={12} className="text-[#94a3b8]" />
          <span className="text-[10px] font-mono text-white font-semibold">
            BALANCE: ${availableBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
        </div>
      </div>

      {/* Buy/Sell Tabs */}
      <div className="grid grid-cols-2 gap-2 bg-[#0f172a] p-1.5 rounded-md border border-[#334155] text-sm mb-4">
        <button
          type="button"
          onClick={() => {
            setTradeType('BUY');
            setMessage(null);
          }}
          className={`py-2 px-4 rounded font-bold transition flex items-center justify-center gap-1.5 ${
            tradeType === 'BUY'
              ? 'bg-[#10b981] text-[#0f172a] shadow-md'
              : 'text-[#10b981] hover:bg-[#10b981]/5'
          }`}
        >
          BUY ORDER
        </button>
        <button
          type="button"
          onClick={() => {
            setTradeType('SELL');
            setMessage(null);
          }}
          className={`py-2 px-4 rounded font-bold transition flex items-center justify-center gap-1.5 ${
            tradeType === 'SELL'
              ? 'bg-[#ef4444] text-[#0f172a] shadow-md'
              : 'text-[#ef4444] hover:bg-[#ef4444]/5'
          }`}
        >
          SELL ORDER
        </button>
      </div>

      {recoveryRecord && (
        <div
          role="alert"
          className={`mb-4 rounded-lg border p-3 text-xs ${
            recoveryRecord.status === 'COMPLETED'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
          }`}
        >
          {recoveryRecord.status === 'COMPLETED' ? (
            <>
              <p className="font-semibold">{successText(recoveryRecord, recoveryRecord.result)}</p>
              <p className="mt-1">This confirms the order from the previous session.</p>
              <button
                type="button"
                onClick={acknowledgeCompletedOrder}
                disabled={isAcknowledging}
                className="mt-2 rounded border border-emerald-400/40 px-2.5 py-1.5 font-semibold hover:bg-emerald-500/10"
              >
                {isAcknowledging ? 'Checking order record...' : 'Dismiss confirmed result'}
              </button>
            </>
          ) : recoveryRecord.status === 'CONFLICT' ? (
            <>
              <p className="font-semibold">
                {recoveryRecord.invalidRecord
                  ? 'Saved recovery data is corrupt or unavailable.'
                  : 'This order could not be safely reconciled.'}
              </p>
              <p className="mt-1">
                {recoveryRecord.invalidRecord
                  ? 'No replacement order was sent. The stored recovery data was left untouched; contact support before clearing browser storage.'
                  : 'Do not submit a replacement order. The original intent remains reserved for this account and mode.'}
              </p>
            </>
          ) : (
            <>
              <p className="font-semibold">
                The {recoveryRecord.operation} {recoveryRecord.quantity} {recoveryRecord.symbol} order may have executed.
              </p>
              <p className="mt-1">It was not cancelled. Do not create a new order; recovery reuses the original request and idempotency key.</p>
              <button
                type="button"
                onClick={handleRecovery}
                disabled={isExecuting}
                className="mt-2 rounded border border-amber-300/50 px-2.5 py-1.5 font-semibold hover:bg-amber-400/10 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Retry same order safely
              </button>
            </>
          )}
        </div>
      )}

      {/* Main Form */}
      <form onSubmit={handleSubmit} className="space-y-4 flex flex-col gap-6 justify-start">
        <div className="space-y-3">
          {/* Ticker Selector */}
          <div>
            <label className="text-[10px] font-mono font-bold uppercase tracking-wider text-[#64748b] block mb-1.5">
              Select Instrument
            </label>
            <div className="relative">
              <div className="flex items-center gap-2 bg-[#0f172a] border border-[#334155] rounded px-3 py-2 focus-within:border-emerald-500 transition">
                <Search size={13} className="text-[#64748b] shrink-0" />
                <input
                  type="text"
                  value={symbolQuery}
                  onChange={(e) => {
                    setSymbolQuery(e.target.value);
                    setIsSymbolMenuOpen(true);
                  }}
                  onFocus={() => setIsSymbolMenuOpen(true)}
                  onBlur={() => {
                    window.setTimeout(() => setIsSymbolMenuOpen(false), 150);
                  }}
                  placeholder="Search symbol or asset"
                  className="w-full bg-transparent border-none outline-none text-sm text-white placeholder:text-[#64748b] font-mono"
                />
                <button
                  type="button"
                  onClick={() => setIsSymbolMenuOpen((open) => !open)}
                  className="text-[#94a3b8] hover:text-white transition"
                  aria-label="Open instrument list"
                >
                  <ChevronDown size={14} />
                </button>
              </div>

              {isSymbolMenuOpen && (
                <div className="absolute z-20 mt-2 w-full bg-[#0f172a] border border-[#334155] rounded-lg shadow-2xl overflow-hidden max-h-56 overflow-y-auto">
                  {filteredSymbols.length > 0 ? (
                    filteredSymbols.map((sym) => (
                      <button
                        key={sym}
                        type="button"
                        onClick={() => {
                          onSymbolChange(sym);
                          setSymbolQuery(sym);
                          setIsSymbolMenuOpen(false);
                          setMessage(null);
                        }}
                        className={`w-full text-left px-3 py-2 text-sm font-mono uppercase transition border-b border-[#334155]/40 last:border-b-0 ${
                          activeSymbol.toUpperCase() === sym.toUpperCase()
                            ? 'bg-[#3b82f6]/15 text-white'
                            : 'text-[#94a3b8] hover:bg-[#334155]/20 hover:text-white'
                        }`}
                      >
                        {sym}
                      </button>
                    ))
                  ) : (
                    <div className="px-3 py-3 text-xs font-mono text-[#64748b]">
                      No instruments match your search.
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Active Pricing Widget */}
          <div className="bg-[#0f172a] border border-[#334155] rounded p-3 flex items-center justify-between font-mono">
            <div>
              <span className="text-[9px] text-[#64748b] uppercase tracking-wider block">Live Price</span>
              <span className="text-white text-md font-bold">
                {isFetchingPrice ? (
                  <span className="inline-block w-16 h-4 bg-[#334155]/50 rounded animate-pulse" />
                ) : hasValidPrice ? (
                  `$${livePrice.toFixed(2)}`
                ) : (
                  <span className="text-amber-300">Unavailable</span>
                )}
              </span>
              {priceError && !isFetchingPrice && (
                <span className="mt-1 block max-w-36 text-[9px] leading-snug text-rose-300">
                  {priceError}
                </span>
              )}
            </div>
            <div className="text-right">
              <span className="text-[9px] text-[#64748b] uppercase tracking-wider block">Inventory</span>
              <span className="text-white text-xs font-bold">
                {ownedQuantity} {activeSymbol}
              </span>
            </div>
          </div>

          {/* Quantity Input */}
          <div>
            <label htmlFor="qty-input" className="text-[10px] font-mono font-bold uppercase tracking-wider text-[#64748b] block mb-1.5">
              Order Quantity
            </label>
            <div className="flex bg-[#0f172a] border border-[#334155] rounded focus-within:border-emerald-500 transition overflow-hidden">
              <button
                type="button"
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                className="px-4 py-2 bg-[#1e293b] hover:bg-[#334155] text-white font-bold transition font-mono border-r border-[#334155]"
              >
                -
              </button>
              <input
                id="qty-input"
                type="number"
                min="1"
                step="1"
                value={quantity}
                onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value) || 1))}
                className="min-w-0 flex-1 text-center bg-transparent border-none outline-none font-mono text-white text-sm focus:ring-0 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setQuantity((q) => q + 1)}
                className="px-4 py-2 bg-[#1e293b] hover:bg-[#334155] text-white font-bold transition font-mono border-l border-[#334155]"
              >
                +
              </button>
            </div>
            
            {/* Percentage Quick-selectors */}
            <div className="grid grid-cols-4 gap-1.5 mt-2 text-[10px] font-mono font-bold">
              {[25, 50, 75, 100].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => handlePercentSelect(pct)}
                  className="bg-[#1e293b]/50 hover:bg-[#334155] text-[#94a3b8] hover:text-white py-1.5 rounded text-center transition border border-[#334155]/40"
                >
                  {pct}%
                </button>
              ))}
            </div>
          </div>

          {/* Transaction Summary */}
          <div className="border-t border-[#334155]/40 pt-3 space-y-2 text-xs font-mono">
            <div className="flex justify-between">
              <span className="text-[#64748b]">Total Leverage Cost:</span>
              <span className="text-white">
                {estimatedTotal === null
                  ? 'Unavailable'
                  : `$${estimatedTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}`}
              </span>
            </div>
            <div className="flex justify-between border-b border-[#334155]/30 pb-2">
              <span className="text-[#64748b]">Est. Remaining Liquidity:</span>
              <span className="text-white">
                {estimatedTotal === null
                  ? 'Unavailable'
                  : `$${(tradeType === 'BUY'
                    ? availableBalance - estimatedTotal
                    : availableBalance + estimatedTotal
                  ).toLocaleString(undefined, { minimumFractionDigits: 2 })}`}
              </span>
            </div>
          </div>
        </div>

        {/* Feedback Messages & Submit Button */}
        <div className="mt-4 space-y-3">
          {message && (
            <div
              role={message.type === 'success' ? 'status' : 'alert'}
              className={`p-3 rounded text-xs flex gap-2 border ${
                message.type === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                  : message.type === 'warning'
                    ? 'bg-amber-500/10 border-amber-400/40 text-amber-200'
                    : 'bg-rose-500/10 border-rose-500/30 text-rose-400'
              }`}
            >
              {message.type === 'success' ? (
                <CheckCircle2 size={16} className="shrink-0 mt-0.5 animate-bounce" />
              ) : (
                <AlertTriangle size={16} className="shrink-0 mt-0.5" />
              )}
              <span className="leading-snug">
                {message.title && <strong className="mb-1 block">{message.title}</strong>}
                {message.text}
              </span>
            </div>
          )}

          <button
            type="submit"
            disabled={
              isExecuting ||
              isFetchingPrice ||
              !hasValidPrice ||
              Boolean(recoveryRecord) ||
              (tradeType === 'BUY' && estimatedTotal > availableBalance) ||
              (tradeType === 'SELL' && ownedQuantity < quantity)
            }
            className={`w-full py-3 rounded text-sm font-bold tracking-widest text-[#0f172a] shadow-lg cursor-pointer transition disabled:opacity-50 disabled:cursor-not-allowed ${
              tradeType === 'BUY'
                ? 'bg-emerald-500 hover:bg-emerald-400'
                : 'bg-rose-500 hover:bg-rose-400'
            }`}
          >
            {isExecuting
              ? 'ROUTE EXECUTION REQUEST...'
              : !hasValidPrice
              ? 'PRICE UNAVAILABLE'
              : tradeType === 'BUY'
              ? estimatedTotal > availableBalance
                ? 'INSUFFICIENT FUNDS'
                : `BUY ${quantity} ${activeSymbol.toUpperCase()}`
              : ownedQuantity < quantity
              ? 'INSUFFICIENT POSITION'
              : `SELL ${quantity} ${activeSymbol.toUpperCase()}`}
          </button>
        </div>
      </form>
    </div>
  );
};
