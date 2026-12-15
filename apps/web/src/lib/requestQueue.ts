const MAX_IN_FLIGHT = 2;
let inFlight = 0;
let retrying = 0;
const pending: (() => void)[] = [];
const listeners = new Set<() => void>();

export const hasQueuedRequests = () => pending.length + retrying > 0;
export const subscribeToQueue = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function notify() {
  listeners.forEach((listener) => listener());
}

export async function withRequestSlot<T>(send: () => Promise<T>): Promise<T> {
  if (typeof window === 'undefined') return send();
  if (inFlight < MAX_IN_FLIGHT) {
    inFlight += 1;
  } else {
    await new Promise<void>((resolve) => {
      pending.push(resolve);
      notify();
    });
  }
  try {
    return await send();
  } finally {
    const next = pending.shift();
    if (next) next();
    else inFlight -= 1;
    notify();
  }
}

export async function waitToRetry(delay: number) {
  retrying += 1;
  notify();
  try {
    await new Promise((resolve) => setTimeout(resolve, delay));
  } finally {
    retrying -= 1;
    notify();
  }
}
