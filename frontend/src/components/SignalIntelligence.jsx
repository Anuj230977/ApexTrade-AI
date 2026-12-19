import { Brain, Cpu, ShieldAlert, Sparkles, TrendingUp, TrendingDown, HelpCircle } from 'lucide-react';

export const SignalIntelligence = ({
  symbol,
  signalData,
  isLoading,
  error,
}) => {
  if (isLoading) {
    return (
      <div className="flex h-full animate-pulse flex-col self-start rounded-xl border border-line/60 bg-surface-2/60 p-5" id="signal-loading">
        <div className="flex items-center justify-between mb-4">
          <div className="h-4 bg-[#334155] w-1/3 rounded"></div>
          <div className="h-5 bg-[#334155] w-8 rounded"></div>
        </div>
        <div className="flex items-center justify-between py-6 border-b border-[#334155]/50">
          <div className="space-y-2 w-1/2">
            <div className="h-7 bg-[#334155] w-3/4 rounded"></div>
            <div className="h-4 bg-[#334155] w-1/2 rounded"></div>
          </div>
          <div className="w-16 h-16 rounded-full bg-[#334155]"></div>
        </div>
        <div className="space-y-2 mt-4 flex-1">
          <div className="h-3 bg-[#334155] w-full rounded"></div>
          <div className="h-3 bg-[#334155] w-11/12 rounded"></div>
          <div className="h-3 bg-[#334155] w-4/5 rounded"></div>
        </div>
      </div>
    );
  }

  if (!signalData && error) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center self-start rounded-xl border border-warn/30 bg-warn/10 p-5 text-center"
        id="signal-error"
      >
        <ShieldAlert size={40} className="mb-2 text-warn" />
        <h3 className="text-sm font-semibold text-white">AI Signal Unavailable</h3>
        <p className="mt-1 text-xs leading-relaxed text-ink-muted">{error}</p>
        <p className="mt-3 font-mono text-[10px] uppercase tracking-wider text-ink-faint">
          {symbol} · price history unaffected
        </p>
      </div>
    );
  }

  if (!signalData) {
    return (
      <div className="flex h-full flex-col items-center justify-center self-start rounded-xl border border-line/60 bg-surface-2/60 p-5 text-center" id="signal-empty">
        <HelpCircle size={40} className="text-[#64748b] mb-2" />
        <h3 className="text-sm font-semibold text-white">No AI Signal Loaded</h3>
        <p className="text-xs text-[#94a3b8] mt-1">Select a ticker to analyze with ApexTrade AI</p>
      </div>
    );
  }

  const { signal, confidence, reasoning, price } = signalData;

  // Visual assets matching signals
  let badgeColor = 'bg-[#f59e0b]/15 text-[#f59e0b] border-[#f59e0b]/40';
  let textColor = 'text-[#f59e0b]';
  let icon = <Sparkles className="text-[#f59e0b]" size={16} />;
  let glowColor = 'shadow-[0_0_15px_-3px_rgba(245,158,11,0.2)]';

  if (signal === 'BUY') {
    badgeColor = 'bg-[#10b981]/15 text-[#10b981] border-[#10b981]/40';
    textColor = 'text-[#10b981]';
    icon = <TrendingUp className="text-[#10b981]" size={16} />;
    glowColor = 'shadow-[0_0_15px_-3px_rgba(16,185,129,0.25)]';
  } else if (signal === 'SELL') {
    badgeColor = 'bg-[#ef4444]/15 text-[#ef4444] border-[#ef4444]/40';
    textColor = 'text-[#ef4444]';
    icon = <TrendingDown className="text-[#ef4444]" size={16} />;
    glowColor = 'shadow-[0_0_15px_-3px_rgba(239,68,68,0.25)]';
  }

  // Circular progress calculations for confidence
  const confidenceScore =
    typeof confidence === 'number'
      ? confidence
      : { HIGH: 0.9, MEDIUM: 0.6, LOW: 0.3 }[String(confidence).toUpperCase()] ?? 0;
  const pctConfidence = Math.min(Math.max(confidenceScore * 100, 0), 100);
  const radius = 24;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (pctConfidence / 100) * circumference;

  return (
    <div
      className={`flex h-full flex-col self-start rounded-xl border border-line/60 bg-surface-2/60 p-5 shadow-[0_24px_60px_-48px_rgba(0,0,0,0.95)] backdrop-blur-sm transition-all duration-300 ${glowColor}`}
      id="signal-intelligence-card"
    >
      {/* Card Header */}
      <div className="flex items-center justify-between border-b border-[#334155]/50 pb-3 mb-4">
        <div className="flex items-center gap-2">
          <Brain size={16} className="text-[#3b82f6]" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#94a3b8]">
            AI Signal Intelligence
          </h3>
        </div>
        <div className="flex items-center gap-1.5 text-[10px] font-mono text-[#64748b]">
          <Cpu size={10} className="text-[#64748b]" />
          GROQ MODEL ACTIVE
        </div>
      </div>

      {/* Main Signal Display */}
      <div className="flex flex-wrap items-center justify-between gap-y-3 py-2 mb-4 sm:flex-nowrap">
        <div className="space-y-1">
          <div className="text-[10px] font-mono text-[#94a3b8] uppercase tracking-wider">
            SYSTEM RECOMMENDATION
          </div>
          <div className="flex items-center gap-2.5">
            <span
              className={`text-lg font-extrabold font-sans tracking-widest px-3 py-1 border rounded-md uppercase ${badgeColor} flex items-center gap-1.5`}
            >
              {icon}
              {signal}
            </span>
            <div className="text-xs text-[#94a3b8] font-mono">
              at <span className="text-white font-semibold">${price.toFixed(2)}</span>
            </div>
          </div>
        </div>

        {/* Circular Confidence Meter */}
        <div className="flex items-center gap-3 bg-[#0f172a]/40 border border-[#334155]/30 p-2 rounded-lg">
          <div className="relative flex items-center justify-center w-14 h-14">
            <svg className="w-full h-full transform -rotate-90">
              {/* Background circle */}
              <circle
                cx="28"
                cy="28"
                r={radius}
                className="stroke-[#334155]"
                strokeWidth="4.5"
                fill="transparent"
              />
              {/* Animated Foreground circle */}
              <circle
                cx="28"
                cy="28"
                r={radius}
                className="transition-all duration-1000 ease-out"
                stroke={signal === 'BUY' ? '#10b981' : signal === 'SELL' ? '#ef4444' : '#f59e0b'}
                strokeWidth="4.5"
                strokeDasharray={circumference}
                strokeDashoffset={strokeDashoffset}
                strokeLinecap="round"
                fill="transparent"
              />
            </svg>
            <span className="absolute text-xs font-mono font-bold text-white">
              {Math.round(pctConfidence)}%
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-[9px] font-mono text-[#64748b] uppercase tracking-wider leading-none">
              AI TRUST
            </span>
            <span className="text-xs font-bold text-white font-mono mt-0.5">SCORE</span>
          </div>
        </div>
      </div>

      {/* Reasoning Typography Block */}
      <div className="flex-1 bg-[#0f172a] border border-[#334155] rounded-md p-4 flex flex-col justify-start overflow-y-auto max-h-[160px] md:max-h-none">
        <div>
          <span className="text-[9px] font-mono text-[#64748b] uppercase tracking-wider block mb-2">
            ANALYST REASONING LOG
          </span>
          <p className="text-xs text-[#cbd5e1] leading-relaxed font-sans select-none">
            {reasoning}
          </p>
        </div>
        <div className="flex items-center gap-1 text-[9px] font-mono text-[#475569] mt-3 pt-2 border-t border-[#334155]/40">
          <ShieldAlert size={10} />
          Trading involves high risk. AI signals are indicative only.
        </div>
      </div>
    </div>
  );
};
