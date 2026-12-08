import { useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
let now = Date.now();
let timer: number;

function clockSecond() {
  return Math.ceil(Date.now() / 1000) * 1000;
}

function refresh() {
  if (document.hidden) return;
  now = clockSecond();
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    now = clockSecond();
    timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    }
  };
}

const noSubscription = () => () => {};
const unusedTime = () => 0;
const snapshot = () => listeners.size ? now : clockSecond();

export function useResourceClock(enabled = true) {
  return useSyncExternalStore(enabled ? subscribe : noSubscription, enabled ? snapshot : unusedTime);
}
