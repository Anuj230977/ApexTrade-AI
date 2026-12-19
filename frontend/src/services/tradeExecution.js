import {
  api,
  clearPendingTrade,
  getPendingTrade,
  isApiRequestIdentityCurrent,
  savePendingTrade,
} from './api.js';
import {
  canRetryRecovery,
  classifyTradeFailure,
  getOrderLockName,
  isVerifiedTradeResult,
  matchesRecoveryOrder,
  ORDER_ACTIVITY_LOCK,
} from './tradeRecovery.js';

function currentLocks() {
  if (typeof navigator === 'undefined') return null;
  return navigator.locks || null;
}

function getCurrentRecord(identity, getPending) {
  try {
    return getPending(identity);
  } catch {
    // Storage read failure must never be treated as an empty recovery slot.
    return { invalidRecord: true, mode: identity?.mode?.mode, userId: identity?.userId };
  }
}

function errorText(error) {
  return error?.responseError?.message || error?.message || error?.error ||
    'The order could not be safely confirmed. Its recovery key has been preserved.';
}

/** Read and initialize a persisted recovery record while holding the same
 * global/account lock pair used for actual order execution. */
export async function initializePendingTrade(identity, dependencies = {}) {
  const deps = {
    getPending: getPendingTrade,
    savePending: savePendingTrade,
    isIdentityCurrent: isApiRequestIdentityCurrent,
    locks: currentLocks(),
    ...dependencies,
  };
  const recordNow = () => getCurrentRecord(identity, deps.getPending);
  if (!identity || !deps.locks || typeof deps.locks.request !== 'function') {
    return {
      type: 'error',
      record: recordNow(),
      code: 'CROSS_TAB_LOCK_UNAVAILABLE',
    };
  }

  try {
    return await deps.locks.request(
      ORDER_ACTIVITY_LOCK,
      { mode: 'shared', ifAvailable: true },
      async (activityLock) => {
        if (!activityLock) return { type: 'busy', record: recordNow() };
        return deps.locks.request(
          getOrderLockName(identity.mode?.mode, identity.userId),
          { mode: 'exclusive', ifAvailable: true },
          async (orderLock) => {
            if (!orderLock) return { type: 'busy', record: recordNow() };
            let current = false;
            try {
              current = deps.isIdentityCurrent(identity, true);
            } catch {
              current = false;
            }
            if (!current) return { type: 'stale', record: null };

            const existing = recordNow();
            if (!existing || existing.invalidRecord || existing.status !== 'SUBMITTING') {
              return { type: 'ready', record: existing };
            }
            const initialized = { ...existing, status: 'UNKNOWN' };
            if (!deps.savePending(identity, initialized)) {
              return { type: 'error', code: 'PENDING_ORDER_SAVE_FAILED', record: existing };
            }
            return { type: 'ready', record: initialized };
          }
        );
      }
    );
  } catch (error) {
    return {
      type: 'error',
      code: 'CROSS_TAB_LOCK_UNAVAILABLE',
      error,
      record: recordNow(),
    };
  }
}

/** Clear a previously verified completion only while holding the same
 * global/account lock pair used for order activity. */
export async function acknowledgeCompletedTrade(identity, idempotencyKey, dependencies = {}) {
  const deps = {
    getPending: getPendingTrade,
    clearPending: clearPendingTrade,
    isIdentityCurrent: isApiRequestIdentityCurrent,
    locks: currentLocks(),
    ...dependencies,
  };
  const recordNow = () => getCurrentRecord(identity, deps.getPending);
  const failure = (type, message, record = recordNow()) => ({
    type,
    cleared: false,
    message,
    record,
  });

  if (
    !identity || !identity.mode?.mode || !identity.userId ||
    typeof idempotencyKey !== 'string' || idempotencyKey.length === 0
  ) {
    return failure('blocked', 'The account session or confirmation key is unavailable. The recovery record was preserved.');
  }
  if (!deps.locks || typeof deps.locks.request !== 'function') {
    return failure('error', 'This browser cannot safely coordinate order cleanup across tabs. The recovery record was preserved.');
  }

  const identityIsCurrent = () => {
    try {
      return deps.isIdentityCurrent(identity, true);
    } catch {
      return false;
    }
  };
  if (!identityIsCurrent()) {
    return failure('stale', 'The account session changed. The confirmed order record was preserved.');
  }

  try {
    return await deps.locks.request(
      ORDER_ACTIVITY_LOCK,
      { mode: 'shared', ifAvailable: true },
      async (activityLock) => {
        if (!activityLock) {
          return failure('busy', 'Order activity is in progress. The confirmed order record was preserved.');
        }
        return deps.locks.request(
          getOrderLockName(identity.mode.mode, identity.userId),
          { mode: 'exclusive', ifAvailable: true },
          async (orderLock) => {
            if (!orderLock) {
              return failure('busy', 'An order is active for this account in another tab. The confirmed order record was preserved.');
            }
            if (!identityIsCurrent()) {
              return failure('stale', 'The account session changed. The confirmed order record was preserved.');
            }

            const existing = recordNow();
            if (!existing) {
              // Another tab may already have acknowledged this exact completion.
              // Absence is safe: do not write or clear anything further.
              return { type: 'cleared', cleared: true, record: null };
            }
            if (
              existing.invalidRecord ||
              existing.status !== 'COMPLETED' ||
              existing.idempotencyKey !== idempotencyKey
            ) {
              return failure(
                'blocked',
                'The stored order is unresolved or no longer matches this confirmation. Its recovery record was preserved.',
                existing
              );
            }

            if (!deps.clearPending(identity, idempotencyKey)) {
              return failure(
                'error',
                'The confirmed order could not be dismissed. Its recovery record was preserved.',
                recordNow()
              );
            }
            return { type: 'cleared', cleared: true, record: null };
          }
        );
      }
    );
  } catch (error) {
    return failure(
      'error',
      error?.message || 'Order cleanup could not be safely coordinated. The recovery record was preserved.'
    );
  }
}

export async function executeTradeOrder({
  order,
  identity,
  isRecovery = false,
  onPendingRecord,
  dependencies = {},
}) {
  const deps = {
    apiClient: api,
    getPending: getPendingTrade,
    savePending: savePendingTrade,
    clearPending: clearPendingTrade,
    isIdentityCurrent: isApiRequestIdentityCurrent,
    locks: currentLocks(),
    now: () => new Date().toISOString(),
    ...dependencies,
  };

  if (!deps.locks || typeof deps.locks.request !== 'function') {
    return {
      type: 'error',
      code: 'CROSS_TAB_LOCK_UNAVAILABLE',
      message: 'This browser cannot safely coordinate order submissions across tabs, so the order was not sent.',
    };
  }

  if (
    !identity || !order ||
    identity.mode?.mode !== order.mode || identity.userId !== order.userId
  ) {
    return {
      type: 'blocked',
      code: 'IDENTITY_MISMATCH',
      message: 'This order belongs to a different account or trading mode.',
    };
  }

  const identityIsCurrent = () => {
    try {
      return deps.isIdentityCurrent(identity, true);
    } catch {
      return false;
    }
  };

  if (!identityIsCurrent()) {
    return {
      type: 'error',
      code: 'STALE_CONTEXT',
      message: 'The account session changed. Sign in again before placing an order.',
    };
  }

  try {
    return await deps.locks.request(
      ORDER_ACTIVITY_LOCK,
      { mode: 'shared', ifAvailable: true },
      async (activityLock) => {
        if (!activityLock) {
          return { type: 'busy', message: 'An order is being submitted. Wait before trying again.' };
        }

        return deps.locks.request(
          getOrderLockName(order.mode, order.userId),
          { mode: 'exclusive', ifAvailable: true },
          async (orderLock) => {
            if (!orderLock) {
              return {
                type: 'busy',
                message: 'An order is already being submitted for this account in another tab. Wait before trying again.',
              };
            }
            if (!identityIsCurrent()) {
              return {
                type: 'error',
                code: 'STALE_CONTEXT',
                message: 'The account session changed. Sign in again before placing an order.',
              };
            }

            const existing = getCurrentRecord(identity, deps.getPending);
            let persistedOrder;

            if (isRecovery) {
              if (!matchesRecoveryOrder(existing, order) || !canRetryRecovery(existing)) {
                return {
                  type: 'blocked',
                  code: 'RECOVERY_RECORD_MISMATCH',
                  record: existing,
                  message: existing
                    ? 'The saved recovery order no longer matches this order. No request was sent.'
                    : 'The saved recovery order is unavailable. No request was sent.',
                };
              }
              // The persisted record is authoritative. Recovery does not write
              // SUBMITTING or otherwise mutate it before dispatch.
              persistedOrder = existing;
            } else {
              if (existing) {
                return {
                  type: 'blocked',
                  code: 'PENDING_ORDER_EXISTS',
                  record: existing,
                  message: 'An unresolved order already exists for this account and mode.',
                };
              }
              persistedOrder = {
                ...order,
                status: 'SUBMITTING',
                createdAt: order.createdAt || deps.now(),
              };
              if (order.mode === 'LIVE' && !deps.savePending(identity, persistedOrder)) {
                return {
                  type: 'error',
                  code: 'PENDING_ORDER_SAVE_FAILED',
                  message: 'The order could not be saved for safe recovery, so it was not sent.',
                };
              }
              if (order.mode === 'LIVE') onPendingRecord?.(persistedOrder);
            }

            try {
              const result = persistedOrder.operation === 'BUY'
                ? await deps.apiClient.trade.buy(
                  persistedOrder.symbol,
                  persistedOrder.quantity,
                  persistedOrder.idempotencyKey,
                  identity
                )
                : await deps.apiClient.trade.sell(
                  persistedOrder.symbol,
                  persistedOrder.quantity,
                  persistedOrder.idempotencyKey,
                  identity
                );

              // A 2xx response is not enough to resolve an order: only a valid
              // response matching the exact submitted request may clear it.
              if (!isVerifiedTradeResult(persistedOrder, result)) {
                let unresolved = persistedOrder;
                if (!isRecovery && order.mode === 'LIVE') {
                  const unknown = { ...persistedOrder, status: 'UNKNOWN' };
                  if (deps.savePending(identity, unknown)) unresolved = unknown;
                }
                return {
                  type: 'unverified',
                  record: getCurrentRecord(identity, deps.getPending) || unresolved,
                  message: 'The server response did not confirm the order details. The original recovery key was preserved.',
                };
              }

              if (!identityIsCurrent()) {
                return {
                  type: 'stale-completion',
                  record: getCurrentRecord(identity, deps.getPending) || persistedOrder,
                  message: 'The order response was received after the account context changed. Its recovery key was preserved.',
                };
              }

              const cleared = order.mode !== 'LIVE' ||
                deps.clearPending(identity, persistedOrder.idempotencyKey);
              return {
                type: 'success',
                result,
                order: persistedOrder,
                record: cleared ? null : getCurrentRecord(identity, deps.getPending),
                message: cleared
                  ? null
                  : 'The order completed, but its recovery record could not be removed. It remains available for safe reconciliation.',
              };
            } catch (error) {
              if (isRecovery) {
                // Recovery errors are strictly read-only with respect to the
                // pending record, including pre-send and definitive 4xx cases.
                return {
                  type: 'error',
                  code: 'RECOVERY_RETRY_FAILED',
                  error,
                  record: existing,
                  message: errorText(error),
                };
              }

              if (order.mode === 'LIVE') {
                const category = classifyTradeFailure(error);
                if (category === 'pre-send' || category === 'definitive-rejection') {
                  deps.clearPending(identity, persistedOrder.idempotencyKey);
                } else {
                  const status = category === 'conflict' ? 'CONFLICT' : 'UNKNOWN';
                  deps.savePending(identity, { ...persistedOrder, status });
                }
              }
              return {
                type: 'error',
                code: 'ORDER_FAILED',
                error,
                record: getCurrentRecord(identity, deps.getPending),
                message: errorText(error),
              };
            }
          }
        );
      }
    );
  } catch (error) {
    return {
      type: 'error',
      code: 'CROSS_TAB_LOCK_UNAVAILABLE',
      error,
      message: 'This browser could not safely coordinate the order, so no order was sent.',
    };
  }
}
