import { RuntimeError } from './registry.mjs';

export function createEventBus(runId) {
  let sequence = 0; let closed = false;
  const queue = []; const waiters = [];
  return {
    emit(type, data = {}) {
      const event = Object.freeze({ sequence: ++sequence, type, runId, ...data });
      const waiter = waiters.shift();
      if (waiter) waiter(event); else queue.push(event);
    },
    close() { closed = true; for (const waiter of waiters.splice(0)) waiter(null); },
    async *events() {
      while (true) {
        const next = queue.length ? queue.shift() : closed ? null : await new Promise(resolve => waiters.push(resolve));
        if (next === null) return;
        yield next;
      }
    },
  };
}

export function encodeSse(event) {
  return `id: ${event.sequence}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

function waitForDrain(writable) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      writable.off('drain', onDrain);
      writable.off('close', onClose);
      writable.off('error', onClose);
    };
    const onDrain = () => { cleanup(); resolve(); };
    const onClose = () => { cleanup(); reject(new RuntimeError('SSE_DISCONNECTED')); };
    writable.once('drain', onDrain);
    writable.once('close', onClose);
    writable.once('error', onClose);
    if (writable.destroyed) onClose();
  });
}

export async function streamSse(events, writable) {
  for await (const event of events) {
    if (writable.destroyed) throw new RuntimeError('SSE_DISCONNECTED');
    if (!writable.write(encodeSse(event))) await waitForDrain(writable);
  }
  writable.end();
}
