/**
 * ApexTrade AI - API Service Layer
 * Fully compliant with the Live Backend Blueprint.
 */

import {
  isVerifiedTradeResult,
  matchesRecoveryOrder,
  ORDER_ACTIVITY_LOCK,
} from './tradeRecovery.js';

// =============================================================================
// CONFIGURATION: Change this to 'http://java-service:8080/api' if running in Docker
// =============================================================================
const BASE_URL = 'http://localhost:8080/api'; 
// =============================================================================

const API_MODE_KEY = 'apex_api_mode';
const API_MODE_STATE_KEY = 'apex_api_mode_state';
const API_MODE_INTENT_KEY = 'apex_api_mode_intent';
const AUTH_SESSION_STATE_KEY = 'apex_auth_session_state';
const AUTH_REVISION_KEY = 'apex_auth_revision';
const AUTH_INTENT_KEY = 'apex_auth_intent';
const AUTH_SESSION_ID_KEY = 'apex_auth_session_id';
const AUTH_TOKEN_KEY = 'apex_token';
const AUTH_USER_ID_KEY = 'apex_user_id';
const AUTH_USERNAME_KEY = 'apex_username';
const SESSION_STATE_LOCK = 'apextrade-auth-mode-state';
const identityTokenSnapshots = new WeakMap();

function createNonce() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('Secure random identity generation is unavailable');
}

function withSessionStateLock(callback, { ifActivityUnavailable = false } = {}) {
  if (typeof navigator === 'undefined' || !navigator.locks?.request) {
    return Promise.reject({
      status: 503,
      code: 'CROSS_TAB_LOCK_UNAVAILABLE',
      message: 'This browser cannot safely coordinate account and mode changes across tabs.',
    });
  }
  return navigator.locks.request(
    ORDER_ACTIVITY_LOCK,
    {
      mode: 'exclusive',
      ...(ifActivityUnavailable ? { ifAvailable: true } : {}),
    },
    (activityLock) => {
      if (ifActivityUnavailable && !activityLock) return false;
      return navigator.locks.request(SESSION_STATE_LOCK, { mode: 'exclusive' }, callback);
    }
  );
}

function readModeIdentity() {
  try {
    const state = JSON.parse(localStorage.getItem(API_MODE_STATE_KEY) || 'null');
    if (
      state &&
      (state.mode === 'LIVE' || state.mode === 'SANDBOX') &&
      Number.isInteger(state.revision) &&
      typeof state.nonce === 'string'
    ) {
      return {
        ...state,
        intent: localStorage.getItem(API_MODE_INTENT_KEY) || state.nonce,
      };
    }
  } catch {
    // Migrate the original string-only storage format below.
  }

  return {
    mode: localStorage.getItem(API_MODE_KEY) === 'SANDBOX' ? 'SANDBOX' : 'LIVE',
    revision: 0,
    nonce: 'legacy-mode-state',
    intent: localStorage.getItem(API_MODE_INTENT_KEY) || 'legacy-mode-state',
  };
}

function readAuthState() {
  try {
    const state = JSON.parse(localStorage.getItem(AUTH_SESSION_STATE_KEY) || 'null');
    if (state && typeof state.authRevision === 'string') {
      const tokenMirror = localStorage.getItem(AUTH_TOKEN_KEY);
      return {
        ...state,
        token: state.token && tokenMirror === state.token ? state.token : null,
      };
    }
  } catch {
    // Continue with the pre-revision keys; they are not accepted without a
    // matching per-tab session marker.
  }
  return {
    authRevision: localStorage.getItem(AUTH_REVISION_KEY) || 'legacy-auth-state',
    // Keep the fallback independent from the mutable intent key so a crashed
    // logout/mode transition remains detectable during reconciliation.
    authIntent: 'legacy-auth-state',
    sessionId: localStorage.getItem(AUTH_SESSION_ID_KEY),
    userId: localStorage.getItem(AUTH_USER_ID_KEY),
    username: localStorage.getItem(AUTH_USERNAME_KEY),
    token: localStorage.getItem(AUTH_TOKEN_KEY),
  };
}

function readAuthSession() {
  const state = readAuthState();
  const authIntent = localStorage.getItem(AUTH_INTENT_KEY) || state.authIntent || state.authRevision;
  return {
    authRevision: state.authRevision,
    authIntent,
    sessionId: state.sessionId || null,
    userId: state.userId || null,
    authenticated: Boolean(
      state.token && state.sessionId && state.userId &&
      (!state.authIntent || state.authIntent === authIntent)
    ),
  };
}

function getToken() {
  return readAuthState().token || null;
}

export function getApiModeIdentity() {
  return { ...readModeIdentity() };
}

export function getApiMode() {
  return readModeIdentity().mode;
}

export function getApiRequestIdentity() {
  const identity = {
    mode: readModeIdentity(),
    ...readAuthSession(),
  };
  // Keep the credential snapshot private to this module. The identity object
  // shared with React contains no token, but direct token replacement still
  // invalidates requests and stale UI actions immediately.
  identityTokenSnapshots.set(identity, getToken());
  return identity;
}

function sameModeIdentity(left, right) {
  return Boolean(
    left && right &&
    left.mode === right.mode &&
    left.revision === right.revision &&
    left.nonce === right.nonce &&
    left.intent === right.intent
  );
}

function isAcceptedInThisTab(identity) {
  try {
    const marker = JSON.parse(sessionStorage.getItem('apex_accepted_session') || 'null');
    return Boolean(
      marker &&
      sameModeIdentity(marker.mode, identity.mode) &&
      marker.authRevision === identity.authRevision &&
      marker.authIntent === identity.authIntent &&
      marker.sessionId === identity.sessionId &&
      marker.userId === identity.userId
    );
  } catch {
    return false;
  }
}

export function isApiRequestIdentityCurrent(identity, requireAuth = false) {
  if (!identity || !sameModeIdentity(identity.mode, readModeIdentity())) return false;
  if (identity.mode.intent !== identity.mode.nonce) return false;
  if (
    !identityTokenSnapshots.has(identity) ||
    identityTokenSnapshots.get(identity) !== getToken()
  ) {
    return false;
  }
  const current = readAuthSession();
  if (
    identity.authRevision !== current.authRevision ||
    identity.authIntent !== current.authIntent ||
    identity.sessionId !== current.sessionId ||
    identity.userId !== current.userId
  ) {
    return false;
  }
  return !requireAuth || (
    identity.authenticated &&
    current.authenticated &&
    isAcceptedInThisTab(identity)
  );
}

export async function setApiMode(mode) {
  const nextMode = mode === 'SANDBOX' ? 'SANDBOX' : 'LIVE';
  const transitionNonce = createNonce();
  const changed = await withSessionStateLock(() => {
    const previous = readModeIdentity();
    if (nextMode === previous.mode) return false;

    // The intent is written only after both transition locks are held. A
    // reconciler therefore cannot mistake an in-progress transition for a
    // crashed one and remove its fence.
    localStorage.setItem(API_MODE_INTENT_KEY, transitionNonce);
    const next = {
      mode: nextMode,
      revision: previous.revision + 1,
      nonce: transitionNonce,
    };
    localStorage.setItem(API_MODE_STATE_KEY, JSON.stringify(next));
    localStorage.setItem(API_MODE_KEY, nextMode);
    localStorage.removeItem(API_MODE_INTENT_KEY);
    return true;
  }, { ifActivityUnavailable: true });
  if (changed) window.dispatchEvent(new Event('apex-api-mode-changed'));
  return changed;
}

function writeClearedAuthSession(intent) {
  const authRevision = createNonce();
  localStorage.setItem(AUTH_SESSION_STATE_KEY, JSON.stringify({
    authRevision,
    authIntent: intent,
    sessionId: null,
    userId: null,
    username: null,
    token: null,
  }));
  localStorage.setItem(AUTH_REVISION_KEY, authRevision);
  localStorage.removeItem(AUTH_SESSION_ID_KEY);
  localStorage.removeItem(AUTH_TOKEN_KEY);
  localStorage.removeItem(AUTH_USER_ID_KEY);
  localStorage.removeItem(AUTH_USERNAME_KEY);
}

/** Atomically switches mode and signs out while holding the global activity fence. */
export async function switchApiModeAndClearAuth(mode) {
  const nextMode = mode === 'SANDBOX' ? 'SANDBOX' : 'LIVE';
  const transitionNonce = createNonce();
  const changed = await withSessionStateLock(() => {
    const previous = readModeIdentity();
    if (nextMode === previous.mode) return false;

    // Both intents are published before either state is committed. A crash
    // midway is repaired conservatively as a signed-out state by reconciliation.
    localStorage.setItem(AUTH_INTENT_KEY, transitionNonce);
    localStorage.setItem(API_MODE_INTENT_KEY, transitionNonce);
    const next = {
      mode: nextMode,
      revision: previous.revision + 1,
      nonce: transitionNonce,
    };
    localStorage.setItem(API_MODE_STATE_KEY, JSON.stringify(next));
    localStorage.setItem(API_MODE_KEY, nextMode);
    writeClearedAuthSession(transitionNonce);
    localStorage.removeItem(API_MODE_INTENT_KEY);
    return true;
  }, { ifActivityUnavailable: true });

  if (changed) window.dispatchEvent(new Event('apex-api-mode-changed'));
  return changed;
}

export async function acceptAuthSession(res, expectedIdentity) {
  return withSessionStateLock(() => {
    if (expectedIdentity && !isApiRequestIdentityCurrent(expectedIdentity)) return null;
    const sessionId = createNonce();
    const authRevision = createNonce();
    const state = {
      authRevision,
      authIntent: expectedIdentity?.authIntent || localStorage.getItem(AUTH_INTENT_KEY) || authRevision,
      sessionId,
      userId: res.userId,
      username: res.username,
      token: res.token,
    };
    // Credentials and their non-secret identity commit atomically.
    localStorage.setItem(AUTH_SESSION_STATE_KEY, JSON.stringify(state));
    // Compatibility mirrors are not used to authorize requests.
    localStorage.setItem(AUTH_SESSION_ID_KEY, sessionId);
    localStorage.setItem(AUTH_REVISION_KEY, authRevision);
    localStorage.setItem(AUTH_USER_ID_KEY, res.userId);
    localStorage.setItem(AUTH_USERNAME_KEY, res.username);
    localStorage.setItem(AUTH_TOKEN_KEY, res.token);
    const acceptedIdentity = getApiRequestIdentity();
    if (
      acceptedIdentity.sessionId !== sessionId ||
      acceptedIdentity.authRevision !== authRevision ||
      acceptedIdentity.userId !== res.userId ||
      (expectedIdentity && (
        !sameModeIdentity(acceptedIdentity.mode, expectedIdentity.mode) ||
        acceptedIdentity.authIntent !== expectedIdentity.authIntent
      ))
    ) {
      return null;
    }
    return acceptedIdentity;
  });
}

export function clearAuthSession() {
  const intent = createNonce();
  return withSessionStateLock(() => {
    localStorage.setItem(AUTH_INTENT_KEY, intent);
    writeClearedAuthSession(intent);
    return true;
  });
}

export function reconcilePendingStateIntents() {
  return withSessionStateLock(() => {
    const mode = readModeIdentity();
    const modeIntent = localStorage.getItem(API_MODE_INTENT_KEY);
    if (modeIntent && (modeIntent === mode.nonce || mode.intent !== mode.nonce)) {
      localStorage.removeItem(API_MODE_INTENT_KEY);
    }

    const auth = readAuthState();
    const authIntent = localStorage.getItem(AUTH_INTENT_KEY) || auth.authIntent || auth.authRevision;
    if (auth.authIntent && auth.authIntent !== authIntent) {
      writeClearedAuthSession(authIntent);
    } else if (auth.sessionId || auth.userId || auth.token) {
      if (!auth.sessionId || !auth.userId || !auth.token) {
        // A crash during a multi-key credential commit must not leave a
        // partially authenticated identity usable after reconciliation.
        writeClearedAuthSession(authIntent);
      }
    } else {
      // Remove stale compatibility mirrors if a clear was interrupted after
      // the authoritative session record had already been written.
      localStorage.removeItem(AUTH_SESSION_ID_KEY);
      localStorage.removeItem(AUTH_TOKEN_KEY);
      localStorage.removeItem(AUTH_USER_ID_KEY);
      localStorage.removeItem(AUTH_USERNAME_KEY);
    }
  });
}

function staleContextError(context, details = {}) {
  return {
    status: 409,
    code: 'STALE_CONTEXT',
    message: 'The active mode or account session changed during this request.',
    ...details,
    context,
  };
}

function contextualizeFailure(error, identity, requireAuth = false, isTrade = false) {
  if (isApiRequestIdentityCurrent(identity, requireAuth)) return error;
  const requestSent = Boolean(error?.requestSent);
  const responseReceived = Boolean(error?.responseReceived);
  return staleContextError(identity, {
    requestSent,
    responseReceived,
    responseStatus: error?.responseStatus ?? error?.status ?? null,
    responseData: error?.responseData,
    responseError: error?.responseError,
    operationCompleted: error?.operationCompleted,
    outcomeUnknown:
      Boolean(error?.outcomeUnknown) ||
      Boolean(isTrade && requestSent && !responseReceived),
  });
}

function canUseSandboxFallback(identity, requireAuth = false) {
  return identity?.mode?.mode === 'SANDBOX' &&
    isApiRequestIdentityCurrent(identity, requireAuth);
}


function sanitizeLogValue(value) {
  if (Array.isArray(value)) return value.map(sanitizeLogValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      /password|token|secret|authorization/i.test(key)
        ? '[REDACTED]'
        : sanitizeLogValue(child),
    ])
  );
}

function logRequest(method, url, headers, body) {
  const safeHeaders = Object.fromEntries(
    Object.entries(headers).map(([name, value]) => {
      const sensitive = ['authorization', 'idempotency-key'].includes(name.toLowerCase());
      return [name, sensitive ? '[REDACTED]' : value];
    })
  );
  console.log(
    `%c[API OUTGOING REQUEST] %c${method} %c${url}`,
    'color: #38bdf8; font-weight: bold; background: #0f172a; padding: 2px 4px; border-radius: 4px;',
    'color: #f59e0b; font-weight: bold;',
    'color: #e2e8f0;',
    { headers: safeHeaders, body: body ? sanitizeLogValue(body) : undefined }
  );
}

function logResponse(url, status, data, isSandbox = false) {
  console.log(
    `%c[API INCOMING RESPONSE] %c${status} %c${url} ${isSandbox ? '(SANDBOX)' : ''}`,
    'color: #10b981; font-weight: bold; background: #0f172a; padding: 2px 4px; border-radius: 4px;',
    status >= 200 && status < 300 ? 'color: #10b981;' : 'color: #ef4444;',
    'color: #e2e8f0;',
    { data: data ? sanitizeLogValue(data) : undefined }
  );
}

async function request(method, path, body, isPublic = false, options = {}) {
  // FIXED: We no longer use window.location.origin. We use the fixed BASE_URL.
  const url = path.startsWith('http') ? path : `${BASE_URL}${path}`;
  
  const identity = options.identity || getApiRequestIdentity();
  const requireAuth = !isPublic;
  if (!isApiRequestIdentityCurrent(identity, requireAuth)) {
    throw staleContextError(identity, { requestSent: false });
  }

  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  if (requireAuth) {
    const token = getToken();
    headers['Authorization'] = `Bearer ${token}`;
  }

  logRequest(method, url, headers, body);

  if (identity.mode.mode === 'SANDBOX') {
    throw { code: 'SANDBOX_ACTIVE', message: 'Sandbox mode active', requestSent: false };
  }

  let requestSent = false;
  let responseStatus = null;
  try {
    if (!isApiRequestIdentityCurrent(identity, requireAuth)) {
      throw staleContextError(identity, { requestSent: false });
    }
    requestSent = true;
    const response = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    responseStatus = response.status;

    if (!response.ok) {
      const errorText = await response.text();
      let errorJson;
      try {
        errorJson = JSON.parse(errorText);
      } catch {
        errorJson = { error: errorText };
      }
      logResponse(url, response.status, errorJson);
      const responseError = {
        ...errorJson,
        status: response.status,
        requestSent: true,
        responseReceived: true,
        responseStatus: response.status,
      };
      if (!isApiRequestIdentityCurrent(identity, requireAuth)) {
        throw staleContextError(identity, {
          requestSent: true,
          responseReceived: true,
          responseStatus: response.status,
          responseError,
        });
      }
      throw responseError;
    }

    const data = await response.json();
    logResponse(url, response.status, data);
    if (!isApiRequestIdentityCurrent(identity, requireAuth)) {
      throw staleContextError(identity, {
        requestSent: true,
        responseReceived: true,
        responseStatus: response.status,
        responseData: path.startsWith('/auth/') ? undefined : data,
        operationCompleted: method === 'POST' && path.startsWith('/trade/'),
      });
    }
    return data;
  } catch (err) {
    if (err && (err.status || err.code === 'STALE_CONTEXT')) {
      throw err;
    }
    if (options.allowSandboxFallback === false) {
      // The request may have reached the server. Never switch modes or discard
      // the idempotency key after an unknown outcome.
      console.warn('[API Client] Trade request outcome is unknown; not switching to sandbox.', err);
      throw {
        status: 0,
        code: 'NETWORK_ERROR',
        outcomeUnknown: true,
        requestSent,
        responseReceived: responseStatus !== null,
        responseStatus,
        message: 'Trade outcome is unknown',
      };
    }
    console.warn('[API Client] API request failed; selected mode was preserved.', err);
    throw {
      status: 0,
      code: 'NETWORK_ERROR',
      requestSent,
      responseReceived: responseStatus !== null,
      responseStatus,
      message: 'The selected API is unavailable.',
    };
  }
}

// --- SANDBOX SIMULATED DATABASE ---
const initialSandboxDb = {
  users: [],
  wallets: {},
  portfolios: {},
  transactions: [],
};

function getSandboxDb() {
  const data = localStorage.getItem('apex_sandbox_db');
  if (!data) {
    localStorage.setItem('apex_sandbox_db', JSON.stringify(initialSandboxDb));
    return initialSandboxDb;
  }
  return JSON.parse(data);
}

function saveSandboxDb(db) {
  localStorage.setItem('apex_sandbox_db', JSON.stringify(db));
}

const pendingTradeKey = (identity) => {
  if (!identity?.mode?.mode || !identity.userId) return null;
  return `apex_pending_trade:${identity.mode.mode}:${encodeURIComponent(identity.userId)}`;
};

function invalidPendingTrade(identity, reason) {
  return {
    mode: identity?.mode?.mode,
    userId: identity?.userId,
    status: 'CONFLICT',
    operation: '',
    symbol: '',
    quantity: 0,
    idempotencyKey: '',
    invalidRecord: true,
    invalidReason: reason,
  };
}

function isValidPendingTradeRecord(record) {
  return Boolean(
    record && typeof record === 'object' && !Array.isArray(record) &&
    ['BUY', 'SELL'].includes(record.operation) &&
    typeof record.symbol === 'string' && /^[A-Z]{1,10}$/.test(record.symbol) &&
    Number.isFinite(record.quantity) && record.quantity > 0 &&
    typeof record.idempotencyKey === 'string' && record.idempotencyKey.length > 0 &&
    ['SUBMITTING', 'UNKNOWN', 'COMPLETED', 'CONFLICT'].includes(record.status) &&
    (record.status !== 'COMPLETED' || isVerifiedTradeResult(record, record.result))
  );
}

export function getPendingTrade(identity) {
  if (!identity?.authenticated) return null;
  const key = pendingTradeKey(identity);
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    let record;
    try {
      record = JSON.parse(raw);
    } catch {
      return invalidPendingTrade(identity, 'corrupt-json');
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      return invalidPendingTrade(identity, 'invalid-shape');
    }
    if (record.mode !== identity.mode.mode || record.userId !== identity.userId) {
      return invalidPendingTrade(identity, 'identity-mismatch');
    }
    if (!isValidPendingTradeRecord(record)) return invalidPendingTrade(identity, 'invalid-record');
    return record;
  } catch {
    // A storage read error is not equivalent to an empty recovery slot.
    return invalidPendingTrade(identity, 'storage-unavailable');
  }
}

export function savePendingTrade(identity, record) {
  const key = pendingTradeKey(identity);
  if (
    !key || !identity?.authenticated ||
    record?.mode !== identity.mode.mode || record?.userId !== identity.userId ||
    !isValidPendingTradeRecord(record)
  ) return false;
  const normalizedRecord = { ...record };
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      let existing;
      try {
        existing = JSON.parse(raw);
      } catch {
        return false;
      }
      if (
        !isValidPendingTradeRecord(existing) ||
        existing.mode !== identity.mode.mode || existing.userId !== identity.userId ||
        !matchesRecoveryOrder(existing, normalizedRecord) ||
        !['SUBMITTING', 'UNKNOWN', 'COMPLETED', 'CONFLICT'].includes(existing.status)
      ) return false;
      const allowedTransitions = {
        SUBMITTING: ['SUBMITTING', 'UNKNOWN', 'COMPLETED', 'CONFLICT'],
        UNKNOWN: ['UNKNOWN', 'COMPLETED', 'CONFLICT'],
        COMPLETED: ['COMPLETED'],
        CONFLICT: ['CONFLICT'],
      };
      if (!allowedTransitions[existing.status]?.includes(normalizedRecord.status)) return false;
    }
    localStorage.setItem(key, JSON.stringify({
      ...normalizedRecord,
      updatedAt: new Date().toISOString(),
    }));
    return true;
  } catch {
    // Persistence is part of the pre-dispatch safety boundary.
    return false;
  }
}

export function clearPendingTrade(identity, idempotencyKey) {
  const key = pendingTradeKey(identity);
  if (!key) return false;
  try {
    const current = getPendingTrade(identity);
    if (!current || current.idempotencyKey !== idempotencyKey) return false;
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

async function hashSandboxPassword(password) {
  const encoded = new TextEncoder().encode(password);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const STOCK_PRICES = {
  AAPL: 184.25,
  MSFT: 415.50,
  TSLA: 175.80,
  BTC: 68500.00,
  ETH: 3550.00,
  GOOGL: 152.30,
  NVDA: 875.20,
};

export const AVAILABLE_SYMBOLS = Object.keys(STOCK_PRICES);

function getMockPrice(symbol) {
  const basePrice = STOCK_PRICES[symbol.toUpperCase()] || 100.00;
  const randomFactor = 1 + (Math.random() - 0.5) * 0.002;
  return parseFloat((basePrice * randomFactor).toFixed(2));
}

export const api = {
  auth: {
    async register(username, email, password, identity = getApiRequestIdentity()) {
      try {
        return await request('POST', '/auth/register', { username, email, password }, true, {
          identity,
        });
      } catch (err) {
        if (canUseSandboxFallback(identity)) {
          const db = getSandboxDb();
          const userExists = db.users.some((u) => u.email === email);
          if (userExists) {
            logResponse('/api/auth/register', 400, { error: 'Email already exists' }, true);
            throw { status: 400, error: 'Email already exists' };
          }
          const userId = 'user_' + Math.random().toString(36).substr(2, 9);
          const passwordDigest = await hashSandboxPassword(password);
          if (!isApiRequestIdentityCurrent(identity)) {
            throw contextualizeFailure(err, identity);
          }
          const newUser = { id: userId, username, email, passwordDigest, role: 'LOCAL_DEMO', createdAt: new Date().toISOString() };
          db.users.push(newUser);
          db.wallets[userId] = { balance: 10000.00 };
          db.portfolios[userId] = { positions: [], cashBalance: 10000.00 };
          saveSandboxDb(db);
          const response = { message: 'User registered successfully', userId, username, walletBalance: 10000.00 };
          logResponse('/api/auth/register', 201, response, true);
          return response;
        }
        throw contextualizeFailure(err, identity);
      }
    },

    async login(email, password, identity = getApiRequestIdentity()) {
      try {
        return await request('POST', '/auth/login', { email, password }, true, {
          identity,
        });
      } catch (err) {
        if (canUseSandboxFallback(identity)) {
          const db = getSandboxDb();
          const user = db.users.find((u) => u.email === email);
          const passwordDigest = user ? await hashSandboxPassword(password) : null;
          if (!isApiRequestIdentityCurrent(identity)) {
            throw contextualizeFailure(err, identity);
          }
          if (!user || !user.passwordDigest || user.passwordDigest !== passwordDigest) {
            logResponse('/api/auth/login', 401, { error: 'Invalid email or password' }, true);
            throw { status: 401, error: 'Invalid email or password' };
          }
          const token = 'mock_jwt_token_for_' + user.id;
          const response = { token, userId: user.id, username: user.username };
          logResponse('/api/auth/login', 200, response, true);
          return response;
        }
        throw contextualizeFailure(err, identity);
      }
    },
  },

  market: {
    async getPrice(symbol, identity = getApiRequestIdentity()) {
      try {
        return await request('GET', `/market/price/${symbol.toUpperCase()}`, undefined, true, {
          identity,
        });
      } catch (err) {
        if (canUseSandboxFallback(identity)) {
          const price = getMockPrice(symbol);
          const response = { symbol: symbol.toUpperCase(), price, currency: 'USD' };
          logResponse(`/api/market/price/${symbol}`, 200, response, true);
          return response;
        }
        throw contextualizeFailure(err, identity);
      }
    },

    async getHistory(symbol, period = '1mo', interval = '1d', identity = getApiRequestIdentity()) {
      try {
        return await request('GET', `/market/history/${symbol.toUpperCase()}?period=${period}&interval=${interval}`, undefined, true, {
          identity,
        });
      } catch (err) {
        if (canUseSandboxFallback(identity)) {
          const basePrice = STOCK_PRICES[symbol.toUpperCase()] || 100.00;
          const data = [];
          let currentPrice = basePrice * 0.9;
          const days = period === '1mo' ? 30 : period === '3mo' ? 90 : period === '1y' ? 365 : period === '5d' ? 5 : 30;
          const now = new Date();
          for (let i = days; i >= 0; i--) {
            const date = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
            const dateStr = date.toISOString().split('T')[0];
            const dailyReturn = (Math.random() - 0.48) * 0.04;
            const open = parseFloat((currentPrice * (1 + (Math.random() - 0.5) * 0.005)).toFixed(2));
            const close = parseFloat((open * (1 + dailyReturn)).toFixed(2));
            const high = parseFloat((Math.max(open, close) * (1 + Math.random() * 0.015)).toFixed(2));
            const low = parseFloat((Math.min(open, close) * (1 - Math.random() * 0.015)).toFixed(2));
            const volume = Math.floor(1000000 + Math.random() * 9000000);
            data.push({ date: dateStr, open, high, low, close, volume });
            currentPrice = close;
          }
          const response = { symbol: symbol.toUpperCase(), period, interval, data };
          logResponse(`/api/market/history/${symbol}`, 200, response, true);
          return response;
        }
        throw contextualizeFailure(err, identity);
      }
    },

    async getSignal(symbol, identity = getApiRequestIdentity()) {
      try {
        return await request('GET', `/market/signal/${symbol.toUpperCase()}`, undefined, true, {
          identity,
        });
      } catch (err) {
        if (canUseSandboxFallback(identity)) {
          const price = getMockPrice(symbol);
          const signals = ['BUY', 'SELL', 'HOLD'];
          const signal = signals[Math.floor(Math.random() * signals.length)];
          const confidence = parseFloat((0.6 + Math.random() * 0.35).toFixed(2));
          let reasoning = signal === 'BUY' ? `Bullish momentum for ${symbol}...` : signal === 'SELL' ? `Correction imminent for ${symbol}...` : `Sideways consolidation...`;
          const response = { symbol: symbol.toUpperCase(), signal, confidence, reasoning, price };
          logResponse(`/api/market/signal/${symbol}`, 200, response, true);
          return response;
        }
        throw contextualizeFailure(err, identity);
      }
    },
  },

  portfolio: {
    async getPortfolio(identity = getApiRequestIdentity()) {
      try {
        return await request('GET', '/portfolio', undefined, false, {
          identity,
        });
      } catch (err) {
        if (canUseSandboxFallback(identity, true)) {
          const userId = identity.userId;
          const db = getSandboxDb();
          const portfolio = db.portfolios[userId] || { positions: [], cashBalance: 10000.00 };
          let totalPositionsValue = 0;
          const positions = portfolio.positions.map((pos) => {
            const currentPrice = getMockPrice(pos.symbol);
            const marketValue = parseFloat((pos.quantity * currentPrice).toFixed(2));
            const costBasis = pos.quantity * pos.averageCost;
            const unrealizedPnL = parseFloat((marketValue - costBasis).toFixed(2));
            totalPositionsValue += marketValue;
            return { symbol: pos.symbol, quantity: pos.quantity, averageCost: pos.averageCost, currentPrice, marketValue, unrealizedPnL };
          });
          const totalValue = parseFloat((portfolio.cashBalance + totalPositionsValue).toFixed(2));
          const totalCostBasis = portfolio.positions.reduce((acc, pos) => acc + (pos.quantity * pos.averageCost), 0) + portfolio.cashBalance;
          const totalReturnPercent = totalCostBasis > 0 ? parseFloat((((totalValue - totalCostBasis) / totalCostBasis) * 100).toFixed(2)) : 0.00;
          const response = { positions, cashBalance: portfolio.cashBalance, totalValue, totalReturnPercent };
          logResponse('/api/portfolio', 200, response, true);
          return response;
        }
        throw contextualizeFailure(err, identity, true);
      }
    },
  },

  wallet: {
    async getBalance(identity = getApiRequestIdentity()) {
      try {
        return await request('GET', '/wallet/balance', undefined, false, {
          identity,
        });
      } catch (err) {
        if (canUseSandboxFallback(identity, true)) {
          const userId = identity.userId;
          const db = getSandboxDb();
          const wallet = db.wallets[userId] || { balance: 10000.00 };
          const response = { userId, balance: wallet.balance };
          logResponse('/api/wallet/balance', 200, response, true);
          return response;
        }
        throw contextualizeFailure(err, identity, true);
      }
    },
  },

  transactions: {
    async getTransactions(identity = getApiRequestIdentity()) {
      try {
        return await request('GET', '/transactions', undefined, false, {
          identity,
        });
      } catch (err) {
        if (canUseSandboxFallback(identity, true)) {
          const userId = identity.userId;
          const db = getSandboxDb();
          const userTx = db.transactions.filter((tx) => tx.userId === userId).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          const response = userTx.map((tx) => ({ id: tx.id, symbol: tx.symbol, type: tx.transactionType, quantity: tx.quantity, price: tx.price, totalAmount: tx.totalAmount, createdAt: tx.createdAt }));
          logResponse('/api/transactions', 200, response, true);
          return response;
        }
        throw contextualizeFailure(err, identity, true);
      }
    },
  },

  trade: {
    async buy(symbol, quantity, idempotencyKey, identity = getApiRequestIdentity()) {
      try {
        return await request('POST', '/trade/buy', { symbol: symbol.toUpperCase(), quantity }, false, {
          headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
          allowSandboxFallback: false,
          identity,
        });
      } catch (err) {
        if (canUseSandboxFallback(identity, true)) {
          const userId = identity.userId;
          const db = getSandboxDb();
          const wallet = db.wallets[userId] || { balance: 10000.00 };
          const portfolio = db.portfolios[userId] || { positions: [], cashBalance: 10000.00 };
          const price = getMockPrice(symbol);
          const totalCost = parseFloat((price * quantity).toFixed(2));
          if (wallet.balance < totalCost) {
            logResponse('/api/trade/buy', 400, { error: 'Insufficient funds' }, true);
            throw { status: 400, error: 'Insufficient funds' };
          }
          wallet.balance = parseFloat((wallet.balance - totalCost).toFixed(2));
          portfolio.cashBalance = parseFloat((portfolio.cashBalance - totalCost).toFixed(2));
          const sym = symbol.toUpperCase();
          const existingPosIndex = portfolio.positions.findIndex((pos) => pos.symbol === sym);
          if (existingPosIndex > -1) {
            const existingPos = portfolio.positions[existingPosIndex];
            const newQty = existingPos.quantity + quantity;
            const newAvgCost = parseFloat((((existingPos.quantity * existingPos.averageCost) + totalCost) / newQty).toFixed(4));
            portfolio.positions[existingPosIndex] = { ...existingPos, quantity: newQty, averageCost: newAvgCost };
          } else {
            portfolio.positions.push({ id: 'pos_' + Math.random().toString(36).substr(2, 9), symbol: sym, quantity, averageCost: price });
          }
          const txId = 'tx_' + Math.random().toString(36).substr(2, 9);
          db.transactions.push({ id: txId, userId, symbol: sym, transactionType: 'BUY', quantity, price, totalAmount: totalCost, createdAt: new Date().toISOString() });
          saveSandboxDb(db);
          const response = { symbol: sym, quantity, price, totalCost, remainingBalance: wallet.balance };
          logResponse('/api/trade/buy', 200, response, true);
          return response;
        }
        throw contextualizeFailure(err, identity, true, true);
      }
    },

    async sell(symbol, quantity, idempotencyKey, identity = getApiRequestIdentity()) {
      try {
        return await request('POST', '/trade/sell', { symbol: symbol.toUpperCase(), quantity }, false, {
          headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
          allowSandboxFallback: false,
          identity,
        });
      } catch (err) {
        if (canUseSandboxFallback(identity, true)) {
          const userId = identity.userId;
          const db = getSandboxDb();
          const wallet = db.wallets[userId] || { balance: 10000.00 };
          const portfolio = db.portfolios[userId] || { positions: [], cashBalance: 10000.00 };
          const sym = symbol.toUpperCase();
          const existingPosIndex = portfolio.positions.findIndex((pos) => pos.symbol === sym);
          if (existingPosIndex === -1 || portfolio.positions[existingPosIndex].quantity < quantity) {
            logResponse('/api/trade/sell', 400, { error: 'Insufficient quantity' }, true);
            throw { status: 400, error: 'Insufficient quantity' };
          }
          const price = getMockPrice(symbol);
          const totalProceeds = parseFloat((price * quantity).toFixed(2));
          portfolio.positions[existingPosIndex].quantity -= quantity;
          if (portfolio.positions[existingPosIndex].quantity === 0) portfolio.positions.splice(existingPosIndex, 1);
          wallet.balance = parseFloat((wallet.balance + totalProceeds).toFixed(2));
          portfolio.cashBalance = parseFloat((portfolio.cashBalance + totalProceeds).toFixed(2));
          const txId = 'tx_' + Math.random().toString(36).substr(2, 9);
          db.transactions.push({ id: txId, userId, symbol: sym, transactionType: 'SELL', quantity, price, totalAmount: totalProceeds, createdAt: new Date().toISOString() });
          saveSandboxDb(db);
          const response = { symbol: sym, quantity, price, totalProceeds, remainingBalance: wallet.balance };
          logResponse('/api/trade/sell', 200, response, true);
          return response;
        }
        throw contextualizeFailure(err, identity, true, true);
      }
    },
  },

  user: {
    async getProfile(identity = getApiRequestIdentity()) {
      try {
        return await request('GET', '/user/profile', undefined, false, {
          identity,
        });
      } catch (err) {
        if (canUseSandboxFallback(identity, true)) {
          const userId = identity.userId;
          const db = getSandboxDb();
          const user = db.users.find((u) => u.id === userId);
          const response = user || { id: userId, username: 'Guest Trader', email: 'guest@apextrade.ai', role: 'USER', createdAt: new Date().toISOString() };
          logResponse('/api/user/profile', 200, response, true);
          return response;
        }
        throw contextualizeFailure(err, identity, true);
      }
    },
  },
};
