import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PremiumService, premiumConfigured, premiumRemaining, PremiumError, type PremiumAccess } from '../services/PremiumService';
import { activateWithLogin, type ActivationCredential } from '../services/premiumActivation';
import { db } from '../database/database';
import { PaidRecoveryButton } from './PaidRecoveryButton';

const DAY = 86_400_000;
export function PremiumGate({ phone, onSignOut, children, initialCredential, onCredentialConsumed }: {
  phone: string; onSignOut: () => Promise<void>; children: ReactNode;
  initialCredential?: ActivationCredential | null; onCredentialConsumed?: () => void;
}) {
  const [access, setAccess] = useState<PremiumAccess | null>(null);
  const [checkedAt, setCheckedAt] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [stage, setStage] = useState<'loading' | 'account' | 'activation' | 'access'>('loading');
  const [registering, setRegistering] = useState(!!initialCredential?.register || !!initialCredential?.email);
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState(() => initialCredential?.email || db.getSettings().email);
  const [requestEmail, setRequestEmail] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [paying, setPaying] = useState(false);
  const pendingKey = `momo_premium_payment_pending:${phone}`;
  const [paymentPending, setPaymentPending] = useState(() => localStorage.getItem(pendingKey) === 'yes');
  const mounted = useRef(true);
  const startupCredential = useRef(initialCredential);
  const inFlight = useRef(false);
  const credentialReady = useRef(false);
  const payingRef = useRef(false);
  const checkoutExpiry = useRef<number | null>(null);
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const apply = async (value: PremiumAccess, verified = false) => {
    const tick = await PremiumService.clock();
    if (!mounted.current) return;
    setAccess(value); setCheckedAt(tick); setRemaining(premiumRemaining(value, tick, tick));
    setStage('access'); setError('');
    if (verified && checkoutExpiry.current !== null && value.expiresAt > checkoutExpiry.current) {
      checkoutExpiry.current = null; payingRef.current = false; setPaying(false); setPaymentPending(false);
      localStorage.removeItem(pendingKey);
    }
  };
  const readLocal = async () => {
    try {
      const cached = await PremiumService.offlineAccess(phone);
      if (cached && !PremiumService.isDeviceBound()) {
        if (mounted.current) setStage(credentialReady.current ? 'activation' : 'account');
        return false;
      }
      if (cached && checkoutExpiry.current === null && localStorage.getItem(pendingKey) === 'yes') checkoutExpiry.current = cached.expiresAt;
      if (cached && !inFlight.current && (stageRef.current === 'loading' || stageRef.current === 'access')) await apply(cached);
      else if (cached) return true;
      else if (mounted.current) setStage(credentialReady.current ? 'activation' : 'account');
      return !!cached;
    } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : 'Could not read offline access.'); return false; }
  };
  // Network calls are restricted to explicit activation/restore and payment verification.
  const verifyPayment = async () => {
    if (inFlight.current) return;
    if (!credentialReady.current) { setStage('account'); return; }
    inFlight.current = true; setBusy(true);
    try { await apply(await PremiumService.verify(phone), true); }
    catch (cause) {
      if (!mounted.current) return;
      if (cause instanceof PremiumError && cause.status === 401) {
        credentialReady.current = false;
        payingRef.current = false; setPaying(false);
        try { await PremiumService.clear(phone); } catch { /* Local sign-out may already have locked storage. */ }
        if (mounted.current) setStage('account');
      }
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Connect to the internet to confirm payment.');
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  };
  useEffect(() => {
    mounted.current = true;
    if (!premiumConfigured) { startupCredential.current = null; onCredentialConsumed?.(); return; }
    let alive = true;
    void (async () => {
      try {
        credentialReady.current = await PremiumService.restore(phone); // Private storage only.
        if (!alive) return;
        const hasOfflineAccess = await readLocal();
        if (!alive) return;
        const credential = startupCredential.current;
        startupCredential.current = null;
        if (!hasOfflineAccess && credential && !inFlight.current) {
          inFlight.current = true; setBusy(true); setStage('loading');
          try {
            const value = await activateWithLogin(phone, credential, PremiumService.authenticate);
            credentialReady.current = true;
            if (alive) await apply(value, true);
          } catch (cause) {
            if (alive) { setStage('account'); setError(cause instanceof Error ? cause.message : 'Connect to the internet to activate the app.'); }
          } finally { inFlight.current = false; if (alive) setBusy(false); }
        }
      } catch (cause) { if (alive) setError(cause instanceof Error ? cause.message : 'Could not open offline Premium.'); }
      finally { if (alive) { startupCredential.current = null; onCredentialConsumed?.(); } }
    })();
    const interval = window.setInterval(() => { if (!inFlight.current) void readLocal(); }, 60_000);
    const resume = () => {
      if (document.visibilityState !== 'visible') return;
      if (payingRef.current) void verifyPayment(); else void readLocal();
    };
    document.addEventListener('visibilitychange', resume);
    return () => { alive = false; mounted.current = false; clearInterval(interval); document.removeEventListener('visibilitychange', resume); };
  }, [phone]);
  useEffect(() => {
    if (!premiumConfigured || !access) return;
    let alive = true;
    const update = () => void PremiumService.clock().then(tick => {
      if (alive) setRemaining(premiumRemaining(access, checkedAt, tick));
    }).catch(() => { if (alive) setRemaining(0); });
    const timer = window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  }, [access, checkedAt]);
  useEffect(() => {
    if (!paying) return;
    const timer = window.setInterval(() => void verifyPayment(), 6000);
    const timeout = window.setTimeout(() => { payingRef.current = false; setPaying(false); }, 120_000);
    return () => { clearInterval(timer); clearTimeout(timeout); };
  }, [paying]);
  const authenticate = async () => {
    setBusy(true); setError('');
    try {
      const value = await activateWithLogin(phone, { password, register: registering }, PremiumService.authenticate);
      credentialReady.current = true; await apply(value, true); setPassword('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not activate Premium.'); }
    finally { setBusy(false); }
  };
  const pay = async (receiptEmail?: string) => {
    if (!credentialReady.current) { setStage('account'); return; }
    setBusy(true); setError('');
    try {
      checkoutExpiry.current = access?.expiresAt ?? null;
      await PremiumService.pay(receiptEmail);
      setRequestEmail(false);
      localStorage.setItem(pendingKey, 'yes'); setPaymentPending(true); payingRef.current = true; setPaying(true);
    } catch (cause) {
      if (cause instanceof PremiumError && cause.status === 428) { setRequestEmail(true); setError(''); return; }
      if (cause instanceof PremiumError && cause.status === 401) {
        credentialReady.current = false;
        try { await PremiumService.clear(phone); } catch { /* Preserve the offline entitlement. */ }
        setStage('account');
      }
      setError(cause instanceof Error ? cause.message : 'Connect to the internet to open Paystack.');
    }
    finally { setBusy(false); }
  };
  if (!premiumConfigured) return <>{children}</>;
  const valid = !!access && remaining > 0;
  const active = valid && stage === 'access' && !requestEmail;
  const days = Math.ceil(remaining / DAY);
  const price = access ? `GH₵${(access.pricePesewas / 100).toFixed(2)}` : 'GH₵5.50';
  return <>
    {/* Preserve an in-flight carrier transaction so its receipt can still be saved. */}
    <div className="premium-content" ref={element => element?.toggleAttribute('inert', !active)} aria-hidden={!active ? true : undefined}>
      {active && <div className={`premium-banner ${remaining <= 5 * DAY ? 'premium-reminder' : ''}`}>
        <span><strong>{access.plan === 'TRIAL' ? 'Premium trial' : 'Premium'}</strong> · {days} day{days === 1 ? '' : 's'} left
          {remaining <= 5 * DAY && ' · Renew before access expires'}</span>
        <button type="button" disabled={busy} onClick={() => void pay()}>Renew {price}</button>
        {paymentPending && <button type="button" disabled={busy} onClick={() => { checkoutExpiry.current = access.expiresAt; void verifyPayment(); }}>Check payment</button>}
        {error && <span role="status">{error}</span>}
      </div>}
      {children}
    </div>
    {!active && <div className="premium-lock" role="dialog" aria-modal="true" aria-labelledby="premium-title">
      <section className="account-card">
        <p className="login-brand">MoMo Agent Manager · Premium</p>
        <h1 id="premium-title">{requestEmail ? 'Pay with Paystack' : stage === 'account' || stage === 'activation' ? 'Activate the app' : stage === 'loading' ? 'Opening the app' : 'Renew Premium'}</h1>
        {!requestEmail && (stage === 'account' || stage === 'activation') && <p className="account-hint">Internet is needed for first activation. Daily use works offline.</p>}
        {requestEmail ? <>
          <p className="account-hint">Enter your email for the payment receipt. It is saved for future renewals.</p>
          <form className="account-form" onSubmit={event => { event.preventDefault(); void pay(email.trim()); }}>
            <label>Payment email<input type="email" required maxLength={254} autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} disabled={busy} /></label>
            <button className="account-primary" disabled={busy}>{busy ? 'Opening…' : `Continue to Paystack · ${price}`}</button>
            <button type="button" className="account-secondary" disabled={busy} onClick={() => { setRequestEmail(false); setError(''); }}>Cancel</button>
          </form>
        </> : stage === 'account' ? <>
          <p className="account-hint">Sign-in number: {phone}</p>
          <form className="account-form" onSubmit={event => { event.preventDefault(); void authenticate(); }}>
            <label>App password<input type="password" required minLength={8} maxLength={128} autoComplete={registering ? 'new-password' : 'current-password'} value={password} onChange={event => setPassword(event.target.value)} disabled={busy} /></label>
            <button className="account-primary" disabled={busy}>{busy ? 'Please wait…' : 'Activate the app'}</button>
          </form>
          <button className="account-secondary" disabled={busy} onClick={() => { setRegistering(!registering); setError(''); setPassword(''); }}>{registering ? 'Already have Premium? Sign in' : 'First time? Start free trial'}</button>
          <PaidRecoveryButton phone={phone} disabled={busy} onRecovered={async () => {
            credentialReady.current = await PremiumService.restore(phone);
            const cached = await PremiumService.offlineAccess(phone);
            if (!cached) throw new Error('Could not open the recovered access.');
            setPassword(''); await apply(cached, true);
          }} />
          {valid && <button className="account-secondary" onClick={() => setStage('access')}>Continue offline</button>}
        </> : <>
          {stage !== 'activation' && <p className="account-hint">{stage === 'loading' ? 'Please wait…' : `Your ${access?.plan === 'TRIAL' ? 'free month' : 'Premium access'} has ended. Pay ${price} with Paystack for another 30 days. Your records are kept.`}</p>}
          {stage === 'access' && <button className="account-primary" disabled={busy} onClick={() => void pay()}>{busy ? 'Opening…' : `Pay ${price} · 30 days`}</button>}
          {stage === 'activation' && <button className="account-primary" disabled={busy} onClick={() => void verifyPayment()}>Activate the app</button>}
          {paymentPending && <button className="account-secondary" disabled={busy} onClick={() => { checkoutExpiry.current = access?.expiresAt ?? null; void verifyPayment(); }}>I have paid · confirm payment</button>}
          {stage === 'loading' && <button className="account-secondary" disabled={busy} onClick={() => void readLocal()}>Retry offline check</button>}
          {stage === 'loading' && error && <button className="account-secondary" disabled={busy} onClick={() => void verifyPayment()}>Activate the app</button>}
          {paying && <p className="account-hint">Complete payment in your browser, then return here. After verification, the new expiry is saved for offline use.</p>}
        </>}
        {error && <p className="account-error" role="alert">{error}</p>}
        <button className="account-secondary" disabled={busy} onClick={() => void onSignOut().catch(cause => setError(cause.message))}>Sign out</button>
      </section>
    </div>}
  </>;
}
