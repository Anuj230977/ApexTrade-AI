export const ORDER_ACTIVITY_LOCK = 'apextrade-order-activity';

export function getOrderLockName(mode, userId) {
  return `apextrade-order:${mode}:${encodeURIComponent(userId || '')}`;
}

export function matchesRecoveryOrder(record, order) {
  return Boolean(
    record && order &&
    record.mode === order.mode &&
    record.userId === order.userId &&
    record.idempotencyKey === order.idempotencyKey &&
    record.operation === order.operation &&
    record.symbol === order.symbol &&
    record.quantity === order.quantity
  );
}

export function canRetryRecovery(record) {
  return Boolean(
    record && !record.invalidRecord &&
    ['UNKNOWN', 'SUBMITTING'].includes(record.status) &&
    typeof record.idempotencyKey === 'string' && record.idempotencyKey.length > 0 &&
    ['BUY', 'SELL'].includes(record.operation) &&
    typeof record.symbol === 'string' && /^[A-Z]{1,10}$/.test(record.symbol) &&
    Number.isFinite(record.quantity) && record.quantity > 0
  );
}

export function classifyTradeFailure(error) {
  const code = error?.responseError?.code || error?.code;
  if (code === 'IDEMPOTENCY_CONFLICT' || code === 'INVALID_IDEMPOTENCY_KEY') {
    return 'conflict';
  }
  if (!error?.requestSent) return 'pre-send';

  const status = error?.responseStatus ?? error?.status;
  if (error?.responseReceived && [400, 401, 403, 422].includes(status)) {
    return 'definitive-rejection';
  }
  return 'unknown';
}

export function isVerifiedTradeResult(order, result) {
  if (
    !order || !result || typeof result !== 'object' || Array.isArray(result) ||
    !['BUY', 'SELL'].includes(order.operation) ||
    typeof order.symbol !== 'string' || !/^[A-Z]{1,10}$/.test(order.symbol) ||
    !Number.isFinite(order.quantity) || order.quantity <= 0
  ) return false;
  const amount = order.operation === 'BUY' ? result.totalCost : result.totalProceeds;
  return (
    result.symbol === order.symbol &&
    Number.isFinite(result.quantity) && result.quantity === order.quantity &&
    Number.isFinite(result.price) && result.price > 0 &&
    Number.isFinite(amount) && amount > 0 &&
    Number.isFinite(result.remainingBalance) && result.remainingBalance >= 0
  );
}

export function formatTradeSuccess(order, result) {
  if (!isVerifiedTradeResult(order, result)) return null;
  return order.operation === 'BUY'
    ? `Successfully bought ${order.quantity} ${order.symbol} at $${result.price.toFixed(2)} for a total of $${result.totalCost.toFixed(2)}`
    : `Successfully sold ${order.quantity} ${order.symbol} at $${result.price.toFixed(2)} for total proceeds of $${result.totalProceeds.toFixed(2)}`;
}
