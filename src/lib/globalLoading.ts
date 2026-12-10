import { useEffect, useState } from 'react';

type Listener = (count: number) => void;

let activeCount = 0;
const listeners = new Set<Listener>();

function notify() {
  for (const fn of listeners) {
    try {
      fn(activeCount);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function beginGlobalLoading(): () => void {
  activeCount += 1;
  notify();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    activeCount = Math.max(0, activeCount - 1);
    notify();
  };
}

export function getGlobalLoadingCount(): number {
  return activeCount;
}

export async function trackGlobalLoading<T>(promise: Promise<T>): Promise<T> {
  const done = beginGlobalLoading();
  try {
    return await promise;
  } finally {
    done();
  }
}

export function useGlobalLoading(): boolean {
  const [count, setCount] = useState<number>(() => activeCount);

  useEffect(() => {
    setCount(activeCount);
    listeners.add(setCount);
    return () => {
      listeners.delete(setCount);
    };
  }, []);

  return count > 0;
}
