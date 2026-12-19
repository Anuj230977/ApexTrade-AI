import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { getPendingTrade, savePendingTrade } from '../src/services/api.js';
import { executeTradeOrder } from '../src/services/tradeExecution.js';

class MemoryStorage {
  values = new Map();
  failReads = false;
  failWrites = false;

  getItem(key) {
    if (this.failReads) throw new Error('storage unavailable');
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

class ImmediateLocks {
  async request(name, options, callback) {
    return callback({ name, mode: options.mode });
  }
}

const storage = new MemoryStorage();
const identity = {
  authenticated: true,
  mode: { mode: 'LIVE', revision: 1, nonce: 'mode-nonce', intent: 'mode-nonce' },
  userId: 'pending-user',
};
const order = {
  idempotencyKey: 'preserved-key',
  operation: 'BUY',
  symbol: 'AAPL',
  quantity: 2,
  mode: 'LIVE',
  userId: 'pending-user',
  status: 'UNKNOWN',
};
const storageKey = 'apex_pending_trade:LIVE:pending-user';

function saveRaw(raw) {
  storage.values.set(storageKey, raw);
}

afterEach(() => {
  storage.values.clear();
  storage.failReads = false;
  storage.failWrites = false;
  globalThis.localStorage = undefined;
});

test('corrupt and malformed pending entries become visible blocking conflicts without rewriting bytes', () => {
  globalThis.localStorage = storage;
  for (const raw of ['{broken', 'null', JSON.stringify({ ...order, operation: 'BUY', status: 'UNKNOWN', quantity: -1 })]) {
    saveRaw(raw);
    const record = getPendingTrade(identity);
    assert.equal(record.status, 'CONFLICT');
    assert.equal(record.invalidRecord, true);
    assert.equal(savePendingTrade(identity, { ...order, status: 'SUBMITTING' }), false);
    assert.equal(storage.values.get(storageKey), raw);
  }
});

test('corrupt record blocks a fresh order and preserves its original raw bytes', async () => {
  globalThis.localStorage = storage;
  const raw = '{corrupt-but-preserved';
  saveRaw(raw);
  let postCount = 0;
  const outcome = await executeTradeOrder({
    order: { ...order, idempotencyKey: 'replacement-key' },
    identity,
    dependencies: {
      locks: new ImmediateLocks(),
      getPending: getPendingTrade,
      isIdentityCurrent: () => true,
      apiClient: { trade: { buy: async () => { postCount += 1; } } },
    },
  });
  assert.equal(outcome.type, 'blocked');
  assert.equal(postCount, 0);
  assert.equal(storage.values.get(storageKey), raw);
});

test('storage read errors are not mistaken for an empty slot and fail closed before POST', async () => {
  globalThis.localStorage = storage;
  storage.failReads = true;
  const record = getPendingTrade(identity);
  assert.equal(record.status, 'CONFLICT');
  assert.equal(record.invalidRecord, true);
  assert.equal(record.invalidReason, 'storage-unavailable');

  let postCount = 0;
  const outcome = await executeTradeOrder({
    order,
    identity,
    dependencies: {
      locks: new ImmediateLocks(),
      getPending: getPendingTrade,
      isIdentityCurrent: () => true,
      apiClient: { trade: { buy: async () => { postCount += 1; } } },
    },
  });
  assert.equal(outcome.type, 'blocked');
  assert.equal(postCount, 0);
});

test('completed records with incomplete or mismatched result data are blocked', () => {
  globalThis.localStorage = storage;
  const malformedCompleted = {
    ...order,
    status: 'COMPLETED',
    result: { symbol: 'AAPL', quantity: 2, price: 10 },
  };
  saveRaw(JSON.stringify(malformedCompleted));
  const record = getPendingTrade(identity);
  assert.equal(record.status, 'CONFLICT');
  assert.equal(record.invalidRecord, true);
});

test('pending writes reject identity mismatches and invalid required fields without changing storage', () => {
  globalThis.localStorage = storage;
  const invalidRecords = [
    { ...order, mode: 'SANDBOX' },
    { ...order, userId: 'other-user' },
    { ...order, symbol: 'aapl' },
    { ...order, symbol: 'TOO-LONG-SYM' },
    { ...order, operation: 'HOLD' },
    { ...order, quantity: 0 },
    { ...order, quantity: Number.NaN },
    { ...order, idempotencyKey: '' },
    { ...order, status: 'PENDING' },
  ];

  for (const invalid of invalidRecords) {
    assert.equal(savePendingTrade(identity, invalid), false);
    assert.equal(storage.getItem(storageKey), null);
  }
});

test('pending writes require a verified result for COMPLETED records', () => {
  globalThis.localStorage = storage;
  const invalidCompleted = {
    ...order,
    status: 'COMPLETED',
    result: { symbol: 'AAPL', quantity: 2, price: 10 },
  };
  assert.equal(savePendingTrade(identity, invalidCompleted), false);
  assert.equal(storage.getItem(storageKey), null);

  const validCompleted = {
    ...order,
    status: 'COMPLETED',
    result: {
      symbol: 'AAPL', quantity: 2, price: 10, totalCost: 20, remainingBalance: 80,
    },
  };
  assert.equal(savePendingTrade(identity, validCompleted), true);
  assert.equal(getPendingTrade(identity).status, 'COMPLETED');
});

test('pending writes allow legitimate transitions and reject status downgrades', () => {
  globalThis.localStorage = storage;
  const validResult = {
    symbol: 'AAPL', quantity: 2, price: 10, totalCost: 20, remainingBalance: 80,
  };
  const transitions = [
    ['SUBMITTING', 'UNKNOWN', true],
    ['SUBMITTING', 'CONFLICT', true],
    ['UNKNOWN', 'UNKNOWN', true],
    ['UNKNOWN', 'CONFLICT', true],
    ['UNKNOWN', 'SUBMITTING', false],
    ['UNKNOWN', 'COMPLETED', true],
    ['COMPLETED', 'COMPLETED', true],
    ['COMPLETED', 'UNKNOWN', false],
    ['COMPLETED', 'CONFLICT', false],
    ['CONFLICT', 'CONFLICT', true],
    ['CONFLICT', 'UNKNOWN', false],
    ['CONFLICT', 'COMPLETED', false],
  ];

  for (const [fromStatus, toStatus, allowed] of transitions) {
    storage.values.clear();
    const existing = {
      ...order,
      status: fromStatus,
      ...(fromStatus === 'COMPLETED' ? { result: validResult } : {}),
    };
    saveRaw(JSON.stringify(existing));
    const next = {
      ...existing,
      status: toStatus,
      ...(toStatus === 'COMPLETED' ? { result: validResult } : {}),
    };
    const original = storage.getItem(storageKey);

    assert.equal(savePendingTrade(identity, next), allowed, `${fromStatus} -> ${toStatus}`);
    if (!allowed) assert.equal(storage.getItem(storageKey), original);
    else assert.equal(getPendingTrade(identity).status, toStatus);
  }
});

test('valid writes never replace a corrupt or parseable-invalid stored record', () => {
  globalThis.localStorage = storage;
  for (const raw of [
    '{corrupt-bytes',
    JSON.stringify({ ...order, status: 'COMPLETED', result: { symbol: 'AAPL' } }),
  ]) {
    saveRaw(raw);
    assert.equal(savePendingTrade(identity, { ...order, status: 'UNKNOWN' }), false);
    assert.equal(storage.getItem(storageKey), raw);
    storage.values.clear();
  }
});
