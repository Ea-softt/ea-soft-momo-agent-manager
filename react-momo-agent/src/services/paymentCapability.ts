/** Structural check only. The gateway verifies the HMAC signature and expiry. */
export function isPaymentCapability(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2048 && /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(value);
}

/** Older purchase endpoints issue opaque, installation-bound checkout tokens. */
export function isPurchaseSession(value: unknown): value is string {
  return isPaymentCapability(value) || (typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value));
}
