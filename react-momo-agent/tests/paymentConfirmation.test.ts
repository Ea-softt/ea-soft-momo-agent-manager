import test from 'node:test';
import assert from 'node:assert/strict';
import { watchPaymentConfirmation } from '../src/services/paymentConfirmation.ts';

const flush = async () => { await new Promise(resolve => setImmediate(resolve)); };
function harness() {
  let visible = true;
  let visibility = () => {};
  let resume = () => {};
  let timer = () => {};
  let removed = 0;
  return {
    events: {
      isVisible: () => visible,
      onVisible(callback: () => void) { visibility = callback; return () => { visibility = () => {}; }; },
      async onResume(callback: () => void) { resume = callback; return { remove: async () => { removed++; resume = () => {}; } }; },
      every(callback: () => void, milliseconds: number) {
        assert.equal(milliseconds, 6000);
        timer = callback; return () => { timer = () => {}; };
      }
    },
    tick: () => timer(),
    resume: () => resume(),
    visible(value: boolean) { visible = value; visibility(); },
    removed: () => removed
  };
}

test('saved payment checks on startup and a payment completed after two minutes still confirms', async () => {
  const env = harness();
  let calls = 0;
  let paid = false;
  let unlocked = false;
  const stop = watchPaymentConfirmation(async () => { calls++; if (paid) unlocked = true; }, env.events);
  await flush();
  assert.equal(calls, 1);
  for (let tick = 0; tick < 25; tick++) { env.tick(); await flush(); }
  assert.equal(unlocked, false);
  paid = true;
  env.tick(); await flush();
  assert.equal(unlocked, true);
  stop();
});

test('returning from the native payment browser retries even without a visibility event', async () => {
  const env = harness();
  let calls = 0;
  const stop = watchPaymentConfirmation(async () => { calls++; }, env.events);
  await flush();
  env.resume(); await flush();
  assert.equal(calls, 2);
  env.visible(false); env.tick(); await flush();
  assert.equal(calls, 2);
  // Native resume is authoritative even if the WebView visibility is still stale.
  env.resume(); await flush();
  assert.equal(calls, 3);
  env.visible(true); await flush();
  assert.equal(calls, 4);
  stop(); await flush();
  env.tick(); env.resume(); env.visible(true); await flush();
  assert.equal(calls, 4);
  assert.equal(env.removed(), 1);
});

test('slow or failed verification does not overlap requests and a later attempt can retry', async () => {
  const env = harness();
  let calls = 0;
  let reject: (reason: Error) => void = () => {};
  const stop = watchPaymentConfirmation(() => {
    calls++;
    return new Promise<void>((_, failure) => { reject = failure; });
  }, env.events);
  env.tick(); env.resume();
  assert.equal(calls, 1);
  reject(new Error('Offline')); await flush();
  env.tick();
  assert.equal(calls, 2);
  reject(new Error('Offline')); await flush();
  stop();
});
