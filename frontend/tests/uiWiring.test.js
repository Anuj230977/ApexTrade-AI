import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const tradingPanel = source('../src/components/TradingPanel.jsx');
const dashboard = source('../src/pages/Dashboard.jsx');
const candleChart = source('../src/components/CandleChart.jsx');
const tradeExecution = source('../src/services/tradeExecution.js');
const authHook = source('../src/hooks/useAuth.jsx');
const appShell = source('../src/components/layout/AppShell.jsx');

test('TradingPanel imports API and retains guarded market-price loading', () => {
  assert.match(tradingPanel, /\bapi\s*,[\s\S]*from ['"]\.\.\/services\/api['"]/);
  assert.match(tradingPanel, /api\.market\.getPrice\(symbolAtStart, identityAtStart\)/);
  assert.match(tradingPanel, /isApiRequestIdentityCurrent\(identityAtStart, true\)/);
  assert.match(tradingPanel, /symbolAtStart !== activeSymbolRef\.current/);
  assert.match(tradingPanel, /requestIdentityRef\.current !== identityAtStart/);
});

test('TradingPanel keeps price, session, and pending-record submission guards', () => {
  assert.match(tradingPanel, /if \(!hasValidPrice\)/);
  assert.match(tradingPanel, /!isApiRequestIdentityCurrent\(requestIdentity, true\)/);
  assert.match(tradingPanel, /const existing = getPendingTrade\(requestIdentity\)/);
  assert.match(tradingPanel, /!hasValidPrice \|\|/);
  assert.match(tradingPanel, /Boolean\(recoveryRecord\)/);
  assert.match(tradingPanel, /mode: requestIdentity\.mode\.mode/);
});

test('chart refresh invokes current-identity Dashboard callback without a click event', () => {
  assert.match(dashboard, /onRefresh=\{\(\) => fetchMarketData\(requestIdentity\)\}/);
  assert.doesNotMatch(dashboard, /onRefresh=\{fetchMarketData\}/);
  assert.match(candleChart, /onClick=\{\(\) => onRefresh\?\.\(\)\}/);
  assert.doesNotMatch(candleChart, /onClick=\{onRefresh\}/);
  assert.match(dashboard, /isApiRequestIdentityCurrent\(identity, true\)/);
});

test('completed acknowledgment is routed through lock-protected service', () => {
  assert.match(tradingPanel, /acknowledgeCompletedTrade\(/);
  assert.doesNotMatch(tradingPanel, /clearPendingTrade\(/);
  assert.match(tradeExecution, /export async function acknowledgeCompletedTrade\(/);
  assert.match(tradeExecution, /ORDER_ACTIVITY_LOCK,[\s\S]*mode: 'shared',[\s\S]*ifAvailable: true/);
  assert.match(tradeExecution, /getOrderLockName\(identity\.mode\.mode, identity\.userId\)/);
  assert.match(tradeExecution, /existing\.status !== 'COMPLETED'/);
  assert.match(tradeExecution, /existing\.idempotencyKey !== idempotencyKey/);
});

test('logout failure is visible in authenticated shell without resetting auth state', () => {
  assert.match(authHook, /if \(!cleared\)\s*\{\s*setSessionNotice\(/);
  assert.match(authHook, /catch \(error\)\s*\{\s*setSessionNotice\(/);
  assert.match(appShell, /const \{ sessionNotice \} = useAuth\(\)/);
  assert.match(appShell, /\{sessionNotice && \(/);
  assert.match(appShell, /role="alert"/);
  assert.match(appShell, /aria-live="assertive"/);
});
