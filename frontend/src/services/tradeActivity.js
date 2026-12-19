import { useSyncExternalStore } from 'react';

// Tracks whether any order submission is currently in flight in this tab.
// Exposed as a tiny external store so the mode toggle can disable switching
// without modifying trade submission logic.

let active = false;
const listeners = new Set();

function emit() {
  listeners.forEach((listener) => listener());
}

export function setTradeSubmissionActive(next) {
  const value = Boolean(next);
  if (active === value) return;
  active = value;
  emit();
}

export function isTradeSubmissionActive() {
  return active;
}

function subscribe(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTradeSubmissionActive() {
  return useSyncExternalStore(subscribe, isTradeSubmissionActive, () => false);
}
