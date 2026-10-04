// Read-only authentication check. Never log the key or create a transaction.
const key = process.env.PAYSTACK_SECRET_KEY;
if (!/^sk_(test|live)_/.test(key || '')) {
  console.error('Configure PAYSTACK_SECRET_KEY privately on the server first.');
  process.exitCode = 1;
} else {
  try {
    const response = await fetch('https://api.paystack.co/integration/payment_session_timeout', {
      headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000)
    });
    const result = await response.json();
    console.log(JSON.stringify({ mode: key.startsWith('sk_test_') ? 'test' : 'live',
      accepted: response.ok && result.status === true, httpStatus: response.status }));
    if (!response.ok || result.status !== true) process.exitCode = 1;
  } catch {
    console.error('Could not reach Paystack for the read-only key check. No payment was created.');
    process.exitCode = 2;
  }
}
