interface Listener { remove(): Promise<void> }
interface ConfirmationEvents {
  isVisible(): boolean;
  onVisible(callback: () => void): () => void;
  onResume(callback: () => void): Promise<Listener>;
  every(callback: () => void, milliseconds: number): () => void;
}

/** Recover a saved checkout on startup and keep checking delayed mobile-money payments. */
export function watchPaymentConfirmation(check: () => Promise<void>, events: ConfirmationEvents): () => void {
  let stopped = false;
  let running = false;
  let listener: Listener | undefined;
  const attempt = (resumed = false) => {
    if (stopped || running || (!resumed && !events.isVisible())) return;
    running = true;
    void check().catch(() => { /* The caller displays verification errors; a later check can retry. */ })
      .finally(() => { running = false; });
  };
  const offVisible = events.onVisible(() => attempt());
  const offTimer = events.every(() => attempt(), 6000);
  void events.onResume(() => attempt(true)).then(value => {
    if (stopped) void value.remove(); else listener = value;
  }).catch(() => { /* Visibility and polling still work if the native listener is unavailable. */ });
  attempt();
  return () => {
    stopped = true;
    offVisible(); offTimer();
    if (listener) void listener.remove();
  };
}
