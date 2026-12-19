import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canRetryRecovery,
  classifyTradeFailure,
  formatTradeSuccess,
  getOrderLockName,
  isVerifiedTradeResult,
  matchesRecoveryOrder,
  ORDER_ACTIVITY_LOCK,
} from '../src/services/tradeRecovery.js';

const order = {
  idempotencyKey: 'key-1',
  operation: 'BUY',
  symbol: 'AAPL',
  quantity: 2,
  mode: 'LIVE',
  userId: 'live-user-1',
};

const validResult = {
  symbol: 'AAPL', quantity: 2, price: 10, totalCost: 20, remainingBalance: 80,
};

test('recovery requires exact mode, account, key, and immutable payload match', () => {
  assert.equal(matchesRecoveryOrder({ ...order, status: 'UNKNOWN' }, order), true);
  for (const change of [
    { idempotencyKey: 'key-2' },
    { quantity: 3 },
    { operation: 'SELL' },
    { symbol: 'MSFT' },
    { mode: 'SANDBOX' },
    { userId: 'sandbox-user-1' },
  ]) {
    assert.equal(matchesRecoveryOrder({ ...order, ...change }, order), false);
  }
});

test('only unresolved valid records are retryable', () => {
  assert.equal(canRetryRecovery({ ...order, status: 'UNKNOWN' }), true);
  assert.equal(canRetryRecovery({ ...order, status: 'SUBMITTING' }), true);
  assert.equal(canRetryRecovery({ ...order, status: 'COMPLETED' }), false);
  assert.equal(canRetryRecovery({ ...order, status: 'CONFLICT' }), false);
  assert.equal(canRetryRecovery({ ...order, status: 'UNKNOWN', invalidRecord: true }), false);
});

test('failure policy distinguishes conflict, pre-send, definitive rejection, and uncertain outcomes', () => {
  assert.equal(classifyTradeFailure({ code: 'IDEMPOTENCY_CONFLICT', requestSent: true }), 'conflict');
  assert.equal(classifyTradeFailure({ code: 'INVALID_IDEMPOTENCY_KEY', requestSent: true }), 'conflict');
  assert.equal(classifyTradeFailure({ code: 'STALE_CONTEXT', requestSent: false }), 'pre-send');
  assert.equal(classifyTradeFailure({ status: 401, responseStatus: 401, responseReceived: true, requestSent: true }), 'definitive-rejection');
  assert.equal(classifyTradeFailure({ status: 503, responseStatus: 503, responseReceived: true, requestSent: true }), 'unknown');
  assert.equal(classifyTradeFailure({ code: 'NETWORK_ERROR', requestSent: true }), 'unknown');
});

test('result validation and formatting reject malformed or mismatched 2xx payloads', () => {
  assert.equal(isVerifiedTradeResult(order, validResult), true);
  assert.match(formatTradeSuccess(order, validResult), /Successfully bought 2 AAPL/);
  assert.equal(formatTradeSuccess(order, { ...validResult, totalCost: undefined }), null);
  assert.equal(isVerifiedTradeResult(order, { ...validResult, quantity: 1 }), false);
  assert.equal(isVerifiedTradeResult(order, { ...validResult, symbol: 'MSFT' }), false);
});

test('lock names isolate mode-local accounts while activity lock is global', () => {
  assert.equal(ORDER_ACTIVITY_LOCK, 'apextrade-order-activity');
  assert.equal(getOrderLockName('LIVE', 'user-1'), 'apextrade-order:LIVE:user-1');
  assert.equal(getOrderLockName('SANDBOX', 'user_1'), 'apextrade-order:SANDBOX:user_1');
});
