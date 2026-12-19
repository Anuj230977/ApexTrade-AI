import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getApiModeIdentity,
  clearAuthSession,
  reconcilePendingStateIntents,
  setApiMode,
  switchApiModeAndClearAuth,
} from '../src/services/api.js';

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

class LockHarness {
  requests = [];
  denyActivity = false;
  pauseActivity = false;
  resumeActivity = null;

  async request(name, options, callback) {
    this.requests.push({ name, mode: options.mode, ifAvailable: options.ifAvailable });
    if (name === 'apextrade-order-activity' && this.denyActivity && options.ifAvailable) {
      return callback(null);
    }
    if (name === 'apextrade-order-activity' && this.pauseActivity) {
      await new Promise((resolve) => { this.resumeActivity = resolve; });
    }
    return callback({ name, mode: options.mode });
  }
}

class QueuedExclusiveLocks {
  states = new Map();
  requests = [];

  async request(name, options, callback) {
    this.requests.push({ name, mode: options.mode, ifAvailable: options.ifAvailable });
    const state = this.states.get(name) || { locked: false, waiters: [] };
    this.states.set(name, state);
    if (options.ifAvailable && state.locked) return callback(null);
    if (state.locked) await new Promise((resolve) => state.waiters.push(resolve));
    state.locked = true;
    try {
      return await callback({ name, mode: options.mode });
    } finally {
      const next = state.waiters.shift();
      if (next) next();
      else state.locked = false;
    }
  }
}

const local = new MemoryStorage();
const session = new MemoryStorage();
const previousGlobals = {
  localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
  sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'),
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
};

function installGlobals(locks) {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: local });
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: session });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
  const events = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { dispatchEvent: (event) => events.push(event.type) },
  });
  return events;
}

function seedAuthenticatedLiveState() {
  local.setItem('apex_api_mode', 'LIVE');
  local.setItem('apex_api_mode_state', JSON.stringify({ mode: 'LIVE', revision: 4, nonce: 'mode-old' }));
  local.setItem('apex_auth_session_state', JSON.stringify({
    authRevision: 'auth-old', authIntent: 'auth-old', sessionId: 'session-old',
    userId: 'user-old', username: 'Trader', token: 'token-old',
  }));
  local.setItem('apex_auth_revision', 'auth-old');
  local.setItem('apex_auth_intent', 'auth-old');
  local.setItem('apex_auth_session_id', 'session-old');
  local.setItem('apex_user_id', 'user-old');
  local.setItem('apex_username', 'Trader');
  local.setItem('apex_token', 'token-old');
}

afterEach(() => {
  local.values.clear();
  session.values.clear();
  for (const [key, descriptor] of Object.entries(previousGlobals)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});

test('mode switch and logout commit atomically under global then session-state locks', async () => {
  seedAuthenticatedLiveState();
  const locks = new LockHarness();
  const events = installGlobals(locks);
  const changed = await switchApiModeAndClearAuth('SANDBOX');

  assert.equal(changed, true);
  assert.deepEqual(locks.requests.map(({ name, mode }) => ({ name, mode })), [
    { name: 'apextrade-order-activity', mode: 'exclusive' },
    { name: 'apextrade-auth-mode-state', mode: 'exclusive' },
  ]);
  assert.equal(locks.requests[0].ifAvailable, true);
  assert.equal(getApiModeIdentity().mode, 'SANDBOX');
  const auth = JSON.parse(local.getItem('apex_auth_session_state'));
  assert.equal(auth.sessionId, null);
  assert.equal(auth.userId, null);
  assert.equal(auth.token, null);
  assert.equal(local.getItem('apex_token'), null);
  assert.equal(local.getItem('apex_api_mode_intent'), null);
  assert.equal(local.getItem('apex_auth_intent'), auth.authIntent);
  assert.deepEqual(events, ['apex-api-mode-changed']);
});

test('mode switch fails closed without changing mode or auth when an order owns the activity lock', async () => {
  seedAuthenticatedLiveState();
  const locks = new LockHarness();
  locks.denyActivity = true;
  installGlobals(locks);

  const changed = await switchApiModeAndClearAuth('SANDBOX');
  assert.equal(changed, false);
  assert.equal(getApiModeIdentity().mode, 'LIVE');
  assert.equal(JSON.parse(local.getItem('apex_auth_session_state')).userId, 'user-old');
  assert.equal(local.getItem('apex_api_mode_intent'), null);
  assert.equal(locks.requests.length, 1);
});

test('mode switch cannot enter while an order holds the shared global activity lock', async () => {
  seedAuthenticatedLiveState();
  const locks = new QueuedExclusiveLocks();
  installGlobals(locks);
  let releaseOrder;
  let orderLockStarted;
  const orderStarted = new Promise((resolve) => { orderLockStarted = resolve; });
  const orderActivity = locks.request(
    'apextrade-order-activity',
    { mode: 'shared' },
    async () => {
      orderLockStarted();
      await new Promise((resolve) => { releaseOrder = resolve; });
    }
  );
  await orderStarted;

  const changed = await switchApiModeAndClearAuth('SANDBOX');
  assert.equal(changed, false);
  assert.equal(getApiModeIdentity().mode, 'LIVE');
  assert.equal(JSON.parse(local.getItem('apex_auth_session_state')).userId, 'user-old');

  releaseOrder();
  await orderActivity;
});

test('mode intent is not exposed before acquiring transition locks', async () => {
  seedAuthenticatedLiveState();
  const locks = new LockHarness();
  locks.pauseActivity = true;
  installGlobals(locks);

  let completed = false;
  const transition = setApiMode('SANDBOX').then((value) => {
    completed = true;
    return value;
  });
  await Promise.resolve();
  assert.equal(locks.requests.length, 1);
  assert.equal(local.getItem('apex_api_mode_intent'), null);
  assert.equal(completed, false);

  locks.pauseActivity = false;
  locks.resumeActivity();
  assert.equal(await transition, true);
  assert.equal(getApiModeIdentity().mode, 'SANDBOX');
});

test('reconciliation cannot consume a live transition intent while a mode change owns the locks', async () => {
  seedAuthenticatedLiveState();
  const locks = new QueuedExclusiveLocks();
  installGlobals(locks);
  let releaseSessionLock;
  let sessionLockStarted;
  const sessionStarted = new Promise((resolve) => { sessionLockStarted = resolve; });
  const heldSession = locks.request(
    'apextrade-auth-mode-state',
    { mode: 'exclusive' },
    async () => {
      sessionLockStarted();
      await new Promise((resolve) => { releaseSessionLock = resolve; });
    }
  );
  await sessionStarted;

  const transition = setApiMode('SANDBOX');
  await Promise.resolve();
  const reconciliation = reconcilePendingStateIntents();
  await Promise.resolve();
  assert.equal(local.getItem('apex_api_mode_intent'), null);

  releaseSessionLock();
  await heldSession;
  assert.equal(await transition, true);
  await reconciliation;
  assert.equal(getApiModeIdentity().mode, 'SANDBOX');
  assert.equal(local.getItem('apex_api_mode_intent'), null);
});

test('reconciliation repairs interrupted atomic mode/logout intents conservatively', async () => {
  seedAuthenticatedLiveState();
  installGlobals(new LockHarness());
  local.setItem('apex_api_mode_intent', 'transition-interrupted');
  local.setItem('apex_auth_intent', 'transition-interrupted');

  await reconcilePendingStateIntents();

  assert.equal(local.getItem('apex_api_mode_intent'), null);
  const auth = JSON.parse(local.getItem('apex_auth_session_state'));
  assert.equal(auth.sessionId, null);
  assert.equal(auth.userId, null);
  assert.equal(auth.token, null);
  assert.equal(auth.authIntent, 'transition-interrupted');
});

test('reconciliation clears a legacy session interrupted before its versioned auth state write', async () => {
  installGlobals(new LockHarness());
  local.setItem('apex_api_mode', 'LIVE');
  local.setItem('apex_api_mode_state', JSON.stringify({ mode: 'LIVE', revision: 1, nonce: 'mode-old' }));
  local.setItem('apex_auth_revision', 'legacy-auth-revision');
  local.setItem('apex_auth_intent', 'interrupted-logout');
  local.setItem('apex_auth_session_id', 'legacy-session');
  local.setItem('apex_user_id', 'legacy-user');
  local.setItem('apex_token', 'legacy-token');

  await reconcilePendingStateIntents();

  const auth = JSON.parse(local.getItem('apex_auth_session_state'));
  assert.equal(auth.sessionId, null);
  assert.equal(auth.userId, null);
  assert.equal(auth.token, null);
  assert.equal(local.getItem('apex_token'), null);
});

test('reconciliation removes stale token mirrors when logout committed state before cleanup', async () => {
  installGlobals(new LockHarness());
  local.setItem('apex_auth_intent', 'completed-logout-intent');
  local.setItem('apex_auth_session_state', JSON.stringify({
    authRevision: 'logged-out-revision',
    authIntent: 'completed-logout-intent',
    sessionId: null,
    userId: null,
    username: null,
    token: null,
  }));
  local.setItem('apex_token', 'stale-token-mirror');
  local.setItem('apex_auth_session_id', 'stale-session-mirror');
  local.setItem('apex_user_id', 'stale-user-mirror');

  await reconcilePendingStateIntents();

  assert.equal(local.getItem('apex_token'), null);
  assert.equal(local.getItem('apex_auth_session_id'), null);
  assert.equal(local.getItem('apex_user_id'), null);
});

test('logout fails closed without Web Locks and preserves the authenticated session', async () => {
  seedAuthenticatedLiveState();
  installGlobals(null);
  const before = new Map(local.values);

  await assert.rejects(clearAuthSession());

  assert.deepEqual(new Map(local.values), before);
  assert.equal(JSON.parse(local.getItem('apex_auth_session_state')).userId, 'user-old');
  assert.equal(local.getItem('apex_token'), 'token-old');
  assert.equal(local.getItem('apex_auth_session_id'), 'session-old');
});
