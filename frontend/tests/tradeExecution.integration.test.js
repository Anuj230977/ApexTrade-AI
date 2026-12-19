import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getPendingTrade,
  savePendingTrade,
} from '../src/services/api.js';
import {
  acknowledgeCompletedTrade,
  executeTradeOrder,
} from '../src/services/tradeExecution.js';
import { getOrderLockName, ORDER_ACTIVITY_LOCK } from '../src/services/tradeRecovery.js';

class MemoryStorage {
  values = new Map();
  failWrites = false;

  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }

  setItem(key, value) {
    if (this.failWrites) throw new Error('storage unavailable');
    this.values.set(key, String(value));
  }

  removeItem(key) {
    this.values.delete(key);
  }
}

class FakeLocks {
  active = new Map();
  requests = [];

  async request(name, options, callback) {
    const mode = options?.mode || 'exclusive';
    this.requests.push({ name, mode, ifAvailable: options?.ifAvailable });
    if (!['shared', 'exclusive'].includes(mode)) throw new Error(`Unsupported lock mode: ${mode}`);

    const holders = this.active.get(name) || [];
    const conflicts = mode === 'exclusive'
      ? holders.length > 0
      : holders.some((holder) => holder.mode === 'exclusive');
    if (conflicts && options?.ifAvailable) return callback(null);
    if (conflicts) throw new Error('Test lock manager only supports ifAvailable requests');

    const holder = { mode };
    holders.push(holder);
    this.active.set(name, holders);
    try {
      return await callback({ name, mode });
    } finally {
      const current = this.active.get(name) || [];
      const remaining = current.filter((entry) => entry !== holder);
      if (remaining.length) this.active.set(name, remaining);
      else this.active.delete(name);
    }
  }
}

const storage = new MemoryStorage();
const identity = {
  authenticated: true,
  mode: { mode: 'LIVE', revision: 1, nonce: 'mode-nonce', intent: 'mode-nonce' },
  userId: 'account-A',
};
const baseOrder = {
  idempotencyKey: 'key-original',
  operation: 'BUY',
  symbol: 'AAPL',
  quantity: 2,
  mode: 'LIVE',
  userId: 'account-A',
  status: 'UNKNOWN',
  createdAt: '2026-01-02T03:04:05.000Z',
};
const successResult = {
  symbol: 'AAPL', quantity: 2, price: 10, totalCost: 20, remainingBalance: 80,
};

function pendingKey(forIdentity = identity) {
  return `apex_pending_trade:${forIdentity.mode.mode}:${encodeURIComponent(forIdentity.userId)}`;
}

function storeRecord(record = baseOrder) {
  storage.setItem(pendingKey(), JSON.stringify(record));
  return storage.getItem(pendingKey());
}

function harness({ locks = new FakeLocks(), trade = {} } = {}) {
  let postCount = 0;
  const apiClient = {
    trade: {
      buy: async (...args) => {
        postCount += 1;
        if (trade.buy) return trade.buy(...args);
        return successResult;
      },
      sell: async (...args) => {
        postCount += 1;
        if (trade.sell) return trade.sell(...args);
        return { ...successResult, totalCost: undefined, totalProceeds: 20 };
      },
    },
  };
  return {
    locks,
    getPostCount: () => postCount,
    dependencies: {
      apiClient,
      getPending: getPendingTrade,
      savePending: savePendingTrade,
      isIdentityCurrent: () => true,
      locks,
      now: () => '2026-01-02T03:04:05.000Z',
    },
  };
}

afterEach(() => {
  storage.values.clear();
  storage.failWrites = false;
  globalThis.localStorage = undefined;
});

test('TradingPanel execution service sends zero POSTs when recovery key differs from storage', async () => {
  globalThis.localStorage = storage;
  const original = storeRecord({ ...baseOrder, idempotencyKey: 'newer-key' });
  const h = harness();
  const outcome = await executeTradeOrder({
    order: baseOrder,
    identity,
    isRecovery: true,
    dependencies: h.dependencies,
  });
  assert.equal(outcome.type, 'blocked');
  assert.equal(h.getPostCount(), 0);
  assert.equal(storage.getItem(pendingKey()), original);
});

test('TradingPanel execution service sends zero POSTs when recovery payload differs', async () => {
  globalThis.localStorage = storage;
  const original = storeRecord();
  const h = harness();
  const outcome = await executeTradeOrder({
    order: { ...baseOrder, quantity: 3 },
    identity,
    isRecovery: true,
    dependencies: h.dependencies,
  });
  assert.equal(outcome.type, 'blocked');
  assert.equal(h.getPostCount(), 0);
  assert.equal(storage.getItem(pendingKey()), original);
});

test('all recovery errors preserve the exact pending record across a simulated reload', async () => {
  globalThis.localStorage = storage;
  const errors = [
    { status: 400, responseStatus: 400, responseReceived: true, requestSent: true, message: 'bad request' },
    { status: 401, responseStatus: 401, responseReceived: true, requestSent: true, message: 'unauthorized' },
    { status: 403, responseStatus: 403, responseReceived: true, requestSent: true, message: 'forbidden' },
    { status: 422, responseStatus: 422, responseReceived: true, requestSent: true, message: 'invalid' },
    { code: 'STALE_CONTEXT', requestSent: false, message: 'stale before send' },
    { code: 'NETWORK_ERROR', requestSent: true, responseReceived: false, message: 'network' },
    { status: 503, responseStatus: 503, responseReceived: true, requestSent: true, message: 'unavailable' },
    { status: 409, responseStatus: 409, responseReceived: true, requestSent: true, code: 'IDEMPOTENCY_CONFLICT', message: 'conflict' },
  ];

  for (const error of errors) {
    const original = storeRecord();
    const h = harness({ trade: { buy: async () => { throw error; } } });
    const outcome = await executeTradeOrder({
      order: baseOrder,
      identity,
      isRecovery: true,
      dependencies: h.dependencies,
    });
    assert.equal(outcome.type, 'error');
    assert.equal(h.getPostCount(), 1);
    assert.equal(storage.getItem(pendingKey()), original);
    const reloaded = getPendingTrade(identity);
    assert.equal(reloaded.idempotencyKey, baseOrder.idempotencyKey);
    assert.equal(reloaded.operation, baseOrder.operation);
    assert.equal(reloaded.symbol, baseOrder.symbol);
    assert.equal(reloaded.quantity, baseOrder.quantity);
    assert.equal(reloaded.status, 'UNKNOWN');
  }
});

test('malformed 2xx recovery is unverified and does not clear or mutate the record', async () => {
  globalThis.localStorage = storage;
  const original = storeRecord();
  const h = harness({ trade: { buy: async () => ({ symbol: 'AAPL', price: 10 }) } });
  const outcome = await executeTradeOrder({
    order: baseOrder,
    identity,
    isRecovery: true,
    dependencies: h.dependencies,
  });
  assert.equal(outcome.type, 'unverified');
  assert.equal(h.getPostCount(), 1);
  assert.equal(storage.getItem(pendingKey()), original);
});

test('malformed 2xx initial response keeps its original key in unresolved storage', async () => {
  globalThis.localStorage = storage;
  const h = harness({ trade: { buy: async () => ({ symbol: 'AAPL', price: 10 }) } });
  const outcome = await executeTradeOrder({
    order: { ...baseOrder, idempotencyKey: 'malformed-response-key' },
    identity,
    dependencies: h.dependencies,
  });
  assert.equal(outcome.type, 'unverified');
  assert.equal(h.getPostCount(), 1);
  const persisted = getPendingTrade(identity);
  assert.equal(persisted.idempotencyKey, 'malformed-response-key');
  assert.equal(persisted.operation, baseOrder.operation);
  assert.equal(persisted.symbol, baseOrder.symbol);
  assert.equal(persisted.quantity, baseOrder.quantity);
  assert.equal(persisted.status, 'UNKNOWN');
});

test('failed pending storage write prevents new order dispatch', async () => {
  globalThis.localStorage = storage;
  storage.failWrites = true;
  const h = harness();
  const newOrder = { ...baseOrder, idempotencyKey: 'new-order-key' };
  const outcome = await executeTradeOrder({
    order: newOrder,
    identity,
    dependencies: h.dependencies,
  });
  assert.equal(outcome.type, 'error');
  assert.equal(outcome.code, 'PENDING_ORDER_SAVE_FAILED');
  assert.equal(h.getPostCount(), 0);
  assert.equal(storage.getItem(pendingKey()), null);
});

test('concurrent recovery cannot replace the record or dispatch twice', async () => {
  globalThis.localStorage = storage;
  const original = storeRecord();
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  let finishRequest;
  const requestGate = new Promise((resolve) => { finishRequest = resolve; });
  const locks = new FakeLocks();
  const h = harness({
    locks,
    trade: {
      buy: async () => {
        started();
        await requestGate;
        throw { code: 'NETWORK_ERROR', requestSent: true, message: 'uncertain' };
      },
    },
  });
  const first = executeTradeOrder({ order: baseOrder, identity, isRecovery: true, dependencies: h.dependencies });
  await startedPromise;
  assert.equal(storage.getItem(pendingKey()), original);

  const second = await executeTradeOrder({
    order: { ...baseOrder, idempotencyKey: 'different-key' },
    identity,
    isRecovery: true,
    dependencies: h.dependencies,
  });
  assert.equal(second.type, 'busy');
  assert.equal(h.getPostCount(), 1);
  assert.equal(storage.getItem(pendingKey()), original);

  finishRequest();
  const firstOutcome = await first;
  assert.equal(firstOutcome.type, 'error');
  assert.equal(storage.getItem(pendingKey()), original);
  assert.equal(h.getPostCount(), 1);
});

test('order dispatch requests shared activity and exclusive account locks; missing lock support fails closed', async () => {
  globalThis.localStorage = storage;
  storeRecord();
  const h = harness();
  await executeTradeOrder({ order: baseOrder, identity, isRecovery: true, dependencies: h.dependencies });
  assert.ok(h.locks.requests.some((request) => request.name === ORDER_ACTIVITY_LOCK && request.mode === 'shared'));
  assert.ok(h.locks.requests.some((request) => request.name === getOrderLockName('LIVE', 'account-A') && request.mode === 'exclusive'));

  const noLocks = harness({ locks: null });
  const outcome = await executeTradeOrder({
    order: baseOrder,
    identity,
    isRecovery: true,
    dependencies: { ...noLocks.dependencies, locks: null },
  });
  assert.equal(outcome.code, 'CROSS_TAB_LOCK_UNAVAILABLE');
  assert.equal(noLocks.getPostCount(), 0);

  for (const unsupportedMode of ['shared', 'exclusive']) {
    const unsupportedLocks = {
      async request(name, options, callback) {
        if (options.mode === unsupportedMode) throw new Error(`Unsupported ${unsupportedMode} locks`);
        return callback({ name, mode: options.mode });
      },
    };
    const unsupported = harness({ locks: unsupportedLocks });
    const unsupportedOutcome = await executeTradeOrder({
      order: baseOrder,
      identity,
      isRecovery: true,
      dependencies: unsupported.dependencies,
    });
    assert.equal(unsupportedOutcome.code, 'CROSS_TAB_LOCK_UNAVAILABLE');
    assert.equal(unsupported.getPostCount(), 0);
  }
});

test('verified initial completion is the only automatic clear path', async () => {
  globalThis.localStorage = storage;
  const h = harness();
  const newOrder = { ...baseOrder, idempotencyKey: 'brand-new-key' };
  const outcome = await executeTradeOrder({ order: newOrder, identity, dependencies: h.dependencies });
  assert.equal(outcome.type, 'success');
  assert.equal(h.getPostCount(), 1);
  assert.equal(storage.getItem(pendingKey()), null);
});

test('verified completion distinguishes trade success from failed local cleanup', async () => {
  globalThis.localStorage = storage;
  const original = storeRecord({ ...baseOrder, idempotencyKey: 'cleanup-key' });
  const h = harness();
  const outcome = await executeTradeOrder({
    order: { ...baseOrder, idempotencyKey: 'cleanup-key' },
    identity,
    isRecovery: true,
    dependencies: { ...h.dependencies, clearPending: () => false },
  });
  assert.equal(outcome.type, 'success');
  assert.equal(outcome.message.includes('order completed'), true);
  assert.equal(outcome.message.includes('recovery record could not be removed'), true);
  assert.equal(storage.getItem(pendingKey()), original);
});

test('pending storage guard refuses different keys, payload changes, corrupt bytes, and write failures', () => {
  globalThis.localStorage = storage;
  const original = storeRecord();
  assert.equal(savePendingTrade(identity, { ...baseOrder, idempotencyKey: 'other', status: 'SUBMITTING' }), false);
  assert.equal(savePendingTrade(identity, { ...baseOrder, quantity: 5, status: 'SUBMITTING' }), false);
  assert.equal(storage.getItem(pendingKey()), original);

  storage.setItem(pendingKey(), '{not-json');
  assert.equal(savePendingTrade(identity, { ...baseOrder, status: 'SUBMITTING' }), false);
  storage.failWrites = true;
  assert.equal(savePendingTrade(identity, { ...baseOrder, status: 'SUBMITTING' }), false);
});

test('mount initialization changes SUBMITTING to UNKNOWN only while holding both order locks', async () => {
  globalThis.localStorage = storage;
  const submitting = { ...baseOrder, status: 'SUBMITTING' };
  storeRecord(submitting);
  const locks = new FakeLocks();
  const { initializePendingTrade } = await import('../src/services/tradeExecution.js');
  const outcome = await initializePendingTrade(identity, {
    locks,
    getPending: getPendingTrade,
    savePending: savePendingTrade,
    isIdentityCurrent: () => true,
  });

  assert.equal(outcome.type, 'ready');
  assert.equal(outcome.record.status, 'UNKNOWN');
  assert.equal(getPendingTrade(identity).status, 'UNKNOWN');
  assert.deepEqual(locks.requests.slice(0, 2).map(({ name, mode }) => ({ name, mode })), [
    { name: ORDER_ACTIVITY_LOCK, mode: 'shared' },
    { name: getOrderLockName('LIVE', 'account-A'), mode: 'exclusive' },
  ]);
  assert.equal(locks.active.size, 0);
});

test('mount initialization leaves SUBMITTING unchanged if the account lock is busy', async () => {
  globalThis.localStorage = storage;
  const submitting = { ...baseOrder, status: 'SUBMITTING' };
  const original = storeRecord(submitting);
  const locks = new FakeLocks();
  const accountLock = getOrderLockName('LIVE', 'account-A');
  locks.active.set(accountLock, [{ mode: 'exclusive' }]);
  const { initializePendingTrade } = await import('../src/services/tradeExecution.js');
  const outcome = await initializePendingTrade(identity, {
    locks,
    getPending: getPendingTrade,
    savePending: savePendingTrade,
    isIdentityCurrent: () => true,
  });

  assert.equal(outcome.type, 'busy');
  assert.equal(outcome.record.status, 'SUBMITTING');
  assert.equal(storage.getItem(pendingKey()), original);
  assert.equal(locks.active.get(ORDER_ACTIVITY_LOCK), undefined);
});

test('completed acknowledgment locks global activity then account and clears only a matching completion', async () => {
  globalThis.localStorage = storage;
  const completed = {
    ...baseOrder,
    idempotencyKey: 'completed-ack-key',
    status: 'COMPLETED',
    result: successResult,
  };
  storeRecord(completed);
  const locks = new FakeLocks();
  const outcome = await acknowledgeCompletedTrade(identity, completed.idempotencyKey, {
    locks,
    isIdentityCurrent: () => true,
  });

  assert.equal(outcome.type, 'cleared');
  assert.equal(outcome.cleared, true);
  assert.equal(storage.getItem(pendingKey()), null);
  assert.deepEqual(locks.requests.slice(0, 2).map(({ name, mode, ifAvailable }) => ({ name, mode, ifAvailable })), [
    { name: ORDER_ACTIVITY_LOCK, mode: 'shared', ifAvailable: true },
    { name: getOrderLockName('LIVE', 'account-A'), mode: 'exclusive', ifAvailable: true },
  ]);
});

test('completed acknowledgment fails closed on global or account lock contention', async () => {
  globalThis.localStorage = storage;
  const completed = {
    ...baseOrder,
    idempotencyKey: 'contended-ack-key',
    status: 'COMPLETED',
    result: successResult,
  };
  const original = storeRecord(completed);

  for (const lockName of [
    ORDER_ACTIVITY_LOCK,
    getOrderLockName('LIVE', 'account-A'),
  ]) {
    const locks = new FakeLocks();
    locks.active.set(lockName, [{ mode: 'exclusive' }]);
    const outcome = await acknowledgeCompletedTrade(identity, completed.idempotencyKey, {
      locks,
      isIdentityCurrent: () => true,
    });
    assert.equal(outcome.cleared, false);
    assert.equal(outcome.type, 'busy');
    assert.equal(storage.getItem(pendingKey()), original);
  }
});

test('completed acknowledgment fails closed without locks or for corrupt completion data', async () => {
  globalThis.localStorage = storage;
  const completed = {
    ...baseOrder,
    idempotencyKey: 'invalid-ack-key',
    status: 'COMPLETED',
    result: successResult,
  };
  const original = storeRecord(completed);
  const noLocks = await acknowledgeCompletedTrade(identity, completed.idempotencyKey, {
    locks: null,
    isIdentityCurrent: () => true,
  });
  assert.equal(noLocks.cleared, false);
  assert.equal(noLocks.type, 'error');
  assert.equal(storage.getItem(pendingKey()), original);

  const corruptCompletion = JSON.stringify({
    ...completed,
    result: { symbol: 'AAPL', quantity: 2, price: 10 },
  });
  storage.setItem(pendingKey(), corruptCompletion);
  const corruptOutcome = await acknowledgeCompletedTrade(identity, completed.idempotencyKey, {
    locks: new FakeLocks(),
    isIdentityCurrent: () => true,
  });
  assert.equal(corruptOutcome.cleared, false);
  assert.equal(corruptOutcome.type, 'blocked');
  assert.equal(storage.getItem(pendingKey()), corruptCompletion);
});

test('completed acknowledgment rejects stale identity and preserves the record', async () => {
  globalThis.localStorage = storage;
  const completed = {
    ...baseOrder,
    idempotencyKey: 'stale-ack-key',
    status: 'COMPLETED',
    result: successResult,
  };
  const original = storeRecord(completed);
  const locks = new FakeLocks();
  const outcome = await acknowledgeCompletedTrade(identity, completed.idempotencyKey, {
    locks,
    isIdentityCurrent: () => false,
  });

  assert.equal(outcome.type, 'stale');
  assert.equal(outcome.cleared, false);
  assert.equal(locks.requests.length, 0);
  assert.equal(storage.getItem(pendingKey()), original);
});

test('completed acknowledgment rechecks identity under locks and refuses unresolved or mismatched records', async () => {
  globalThis.localStorage = storage;
  const unresolved = { ...baseOrder, idempotencyKey: 'unresolved-ack-key', status: 'UNKNOWN' };
  const original = storeRecord(unresolved);
  let identityChecks = 0;
  const outcome = await acknowledgeCompletedTrade(identity, unresolved.idempotencyKey, {
    locks: new FakeLocks(),
    isIdentityCurrent: () => ++identityChecks === 1,
  });
  assert.equal(outcome.type, 'stale');
  assert.equal(outcome.cleared, false);
  assert.equal(identityChecks, 2);
  assert.equal(storage.getItem(pendingKey()), original);

  const wrongKeyOutcome = await acknowledgeCompletedTrade(identity, 'different-key', {
    locks: new FakeLocks(),
    isIdentityCurrent: () => true,
  });
  assert.equal(wrongKeyOutcome.type, 'blocked');
  assert.equal(storage.getItem(pendingKey()), original);
});

test('acknowledging an already-cleared record is safe and does not write or clear', async () => {
  globalThis.localStorage = storage;
  let clearCount = 0;
  const locks = new FakeLocks();
  const outcome = await acknowledgeCompletedTrade(identity, 'already-cleared-key', {
    locks,
    isIdentityCurrent: () => true,
    clearPending: () => { clearCount += 1; return true; },
  });

  assert.equal(outcome.type, 'cleared');
  assert.equal(outcome.cleared, true);
  assert.equal(outcome.record, null);
  assert.equal(clearCount, 0);
  assert.equal(storage.getItem(pendingKey()), null);
});

test('new order identity and lock guards fail closed in LIVE and SANDBOX', async () => {
  globalThis.localStorage = storage;
  for (const mode of ['LIVE', 'SANDBOX']) {
    const modeIdentity = {
      ...identity,
      mode: { ...identity.mode, mode },
    };
    const order = { ...baseOrder, mode, userId: identity.userId, idempotencyKey: `guard-${mode}` };
    const h = harness();
    const mismatch = await executeTradeOrder({
      order: { ...order, mode: mode === 'LIVE' ? 'SANDBOX' : 'LIVE' },
      identity: modeIdentity,
      dependencies: h.dependencies,
    });
    assert.equal(mismatch.type, 'blocked');
    assert.equal(h.getPostCount(), 0);

    const staleHarness = harness();
    const stale = await executeTradeOrder({
      order,
      identity: modeIdentity,
      dependencies: { ...staleHarness.dependencies, isIdentityCurrent: () => false },
    });
    assert.equal(stale.code, 'STALE_CONTEXT');
    assert.equal(staleHarness.getPostCount(), 0);

    const noLockHarness = harness({ locks: null });
    const noLocks = await executeTradeOrder({
      order,
      identity: modeIdentity,
      dependencies: { ...noLockHarness.dependencies, locks: null },
    });
    assert.equal(noLocks.code, 'CROSS_TAB_LOCK_UNAVAILABLE');
    assert.equal(noLockHarness.getPostCount(), 0);
  }
});

test('SANDBOX new order succeeds without persisting a pending recovery record', async () => {
  globalThis.localStorage = storage;
  const sandboxIdentity = {
    ...identity,
    mode: { ...identity.mode, mode: 'SANDBOX' },
  };
  const sandboxOrder = { ...baseOrder, mode: 'SANDBOX', idempotencyKey: 'sandbox-new-order' };
  const h = harness();
  const outcome = await executeTradeOrder({
    order: sandboxOrder,
    identity: sandboxIdentity,
    dependencies: h.dependencies,
  });

  assert.equal(outcome.type, 'success');
  assert.equal(h.getPostCount(), 1);
  assert.equal(storage.getItem(pendingKey(sandboxIdentity)), null);
});
