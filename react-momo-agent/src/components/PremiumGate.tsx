import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PremiumService, premiumConfigured, premiumRemaining, PremiumError, type PremiumAccess } from '../services/PremiumService';
import { PremiumContext } from '../services/PremiumContext';
import { hasPaidAccess } from '../services/premiumAccess';
import { isPurchaseSession } from '../services/paymentCapability';
import { watchPaymentConfirmation } from '../services/paymentConfirmation';
import { AdminService, appRequest } from '../services/AdminService';
import { db } from '../database/database';
import { ReferralService } from '../services/ReferralService';
import { UssdService } from '../services/UssdService';

const DAY = 86_400_000;
type PendingPurchase = { kind: 'mtn'; claimToken: string; pricePesewas: number; recipient: string; expiresAt: number; recordReference: string; submitted: boolean }
  | { kind: 'paystack'; purchaseToken: string; url: string };
function pendingPurchase(value: unknown): PendingPurchase | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.kind === 'mtn' && typeof candidate.claimToken === 'string' &&
      /^[A-Za-z0-9_-]{43}$/.test(candidate.claimToken) && Number.isSafeInteger(candidate.pricePesewas) &&
      (candidate.pricePesewas as number) > 0 && candidate.recipient === '0541021978' &&
      Number.isSafeInteger(candidate.expiresAt) && typeof candidate.recordReference === 'string' &&
      /^EA-[0-9]{8}-[0-9]{6}$/.test(candidate.recordReference) && typeof candidate.submitted === 'boolean')
    return candidate as PendingPurchase;
  if (isPurchaseSession(candidate.purchaseToken) && typeof candidate.url === 'string')
    return { kind: 'paystack', purchaseToken: candidate.purchaseToken, url: candidate.url };
  return null;
}
function newRecordReference() {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
  return `EA-${date}-${suffix}`;
}
export function PremiumGate({ phone, onSignOut, children }: {
  phone: string; onSignOut: () => Promise<void>; children: ReactNode;
}) {
  const pendingKey = `momo_direct_purchase:${phone}`;
  const [pending, setPending] = useState<PendingPurchase | null>(() => {
    try {
      return pendingPurchase(JSON.parse(localStorage.getItem(pendingKey) || 'null'));
    } catch { return null; }
  });
  const [access, setAccess] = useState<PremiumAccess | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [paymentMessage, setPaymentMessage] = useState('');
  const [currentPrice, setCurrentPrice] = useState<number | null>(null);
  const [transactionId, setTransactionId] = useState('');
  const [signingOut, setSigningOut] = useState(false);
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const checkedAt = useRef(0);
  const accessRevision = useRef(0);
  const apply = async (value: PremiumAccess, revision = accessRevision.current) => {
    const tick = await PremiumService.clock();
    if (!mounted.current || revision !== accessRevision.current) return;
    checkedAt.current = tick; setAccess(value); setRemaining(premiumRemaining(value, tick, tick));
  };
  const readLocal = async () => {
    const revision = accessRevision.current;
    try {
      const cached = await PremiumService.offlineAccess(phone);
      if (cached) await apply(cached, revision);
    } catch { /* Missing access keeps services locked; payment remains available. */ }
  };
  const verify = async () => {
    if (!pending || inFlight.current) return;
    inFlight.current = true;
    if (mounted.current) { setChecking(true); setError(''); }
    try {
      if (pending.kind === 'paystack') {
        const paid = await PremiumService.verifyPurchase(phone, pending.purchaseToken);
        if (!paid) {
          if (mounted.current) setPaymentMessage('Waiting for Paystack to confirm payment.');
          return;
        }
        accessRevision.current++;
        await apply(paid);
        localStorage.removeItem(pendingKey);
        if (mounted.current) { setPending(null); setChecking(false); setError(''); setPaymentMessage('Premium is active for 30 days.'); }
        try {
          const rewarded = await PremiumService.syncReferralRewards(phone);
          if (rewarded) { accessRevision.current++; await apply(rewarded); }
        } catch { /* The saved bonus is retried on the next online sync. */ }
        return;
      }
      if (!pending.submitted) {
        const snapshot = await UssdService.getStatus();
        if (snapshot.recordReference !== pending.recordReference) return;
        if (snapshot.outcome === 'FAILED') {
          await UssdService.acknowledgeResult(pending.recordReference);
          localStorage.removeItem(pendingKey);
          if (mounted.current) {
            setPending(null);
            setPaymentMessage('MTN reported that the payment failed. No Premium claim was sent.');
          }
          return;
        }
        if (snapshot.outcome === 'SUCCESSFUL' && mounted.current)
          setPaymentMessage('Payment completed. Copy the MTN transaction ID from your receipt and paste it below for admin approval.');
        return;
      }
      const result = await PremiumService.verifyManualPurchase(phone, pending.claimToken);
      if (result.status === 'approved' && result.access) {
        accessRevision.current++;
        await apply(result.access);
        localStorage.removeItem(pendingKey);
        if (mounted.current) {
          setPending(null); setError('');
          setPaymentMessage('Payment approved. Premium is active for 30 days.');
        }
        try {
          const rewarded = await PremiumService.syncReferralRewards(phone);
          if (rewarded) { accessRevision.current++; await apply(rewarded); }
        } catch { /* The saved bonus is retried on the next online sync. */ }
      } else if (result.status === 'rejected' || result.status === 'expired') {
        localStorage.removeItem(pendingKey);
        if (mounted.current) {
          setPending(null);
          setPaymentMessage(result.status === 'rejected'
            ? 'The admin could not verify this payment. Contact the company with your MTN transaction ID.'
            : 'This payment session expired. Start a new payment if you still want Premium.');
        }
      } else if (mounted.current) {
        setPaymentMessage(result.status === 'pending_review'
          ? 'Transaction ID sent. Premium will activate after an admin approves the payment.'
          : 'Complete the MTN payment on your phone. Enter your PIN and confirm the transfer manually.');
      }
    } catch (cause) {
      if (cause instanceof PremiumError && [403, 410].includes(cause.status) && pending.kind === 'paystack') {
        localStorage.removeItem(pendingKey);
        if (mounted.current) { setPending(null); setChecking(false); }
      }
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Connect to the internet to confirm payment.');
    } finally {
      inFlight.current = false;
      if (mounted.current) setChecking(false);
    }
  };
  useEffect(() => {
    let alive = true, reporting = false;
    const sync = async () => {
      if (!premiumConfigured || reporting || document.visibilityState === 'hidden') return;
      reporting = true;
      try {
        const config = await AdminService.config();
        if (!alive) return;
        if (Number.isSafeInteger(config.pricePesewas) && config.pricePesewas > 0) setCurrentPrice(config.pricePesewas);
        if (config.referralsEnabled) {
          try {
            await ReferralService.register(phone);
            if (!inFlight.current) {
              const rewarded = await PremiumService.syncReferralRewards(phone);
              if (alive && rewarded) { accessRevision.current++; await apply(rewarded); }
            }
          } catch (cause) {
            if (cause instanceof Error && /referral code was not found/i.test(cause.message)) ReferralService.discardPending(phone);
            // Do not register a new user's device as an existing user before their code is accepted.
            else if (ReferralService.pendingCode(phone) !== null) return;
          }
        }
        if (!config.referralsEnabled && ReferralService.pendingCode(phone)) return;
        if (config.reportingEnabled) {
          const deviceId = await PremiumService.deviceIdentity();
          const localAccess = await PremiumService.offlineAccess(phone);
          const premiumRemainingMs = localAccess?.plan === 'PREMIUM' ? Math.max(0, Math.floor(localAccess.expiresAt - localAccess.serverNow)) : 0;
          const settings = db.getSettings();
          if (alive) await appRequest('/app/heartbeat', { phone, deviceId, companyName: settings.companyName, email: settings.email, premiumRemainingMs });
        }
      } catch { /* Reporting must never prevent offline sign-in or transactions. */ }
      finally { reporting = false; }
    };
    void sync();
    const timer = window.setInterval(() => void sync(), 5 * 60_000);
    const visible = () => { if (document.visibilityState === 'visible') void sync(); };
    document.addEventListener('visibilitychange', visible);
    const resume = PremiumService.onResume(visible).catch(() => null);
    return () => { alive = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); void resume.then(listener => listener?.remove()); };
  }, [phone]);
  useEffect(() => {
    mounted.current = true;
    if (premiumConfigured) void readLocal();
    const timer = window.setInterval(() => { if (!inFlight.current) void readLocal(); }, 60_000);
    const resume = () => {
      if (document.visibilityState === 'visible' && !inFlight.current) void readLocal();
    };
    document.addEventListener('visibilitychange', resume);
    return () => { mounted.current = false; clearInterval(timer); document.removeEventListener('visibilitychange', resume); };
  }, [phone]);
  useEffect(() => {
    if (!access) return;
    const timer = window.setInterval(() => void PremiumService.clock().then(tick => {
      if (mounted.current) setRemaining(premiumRemaining(access, checkedAt.current, tick));
    }).catch(() => { if (mounted.current) setRemaining(0); }), 1000);
    return () => clearInterval(timer);
  }, [access]);
  useEffect(() => {
    if (!pending) return;
    return watchPaymentConfirmation(verify, {
      isVisible: () => document.visibilityState === 'visible',
      onVisible: callback => {
        document.addEventListener('visibilitychange', callback);
        return () => document.removeEventListener('visibilitychange', callback);
      },
      onResume: PremiumService.onResume,
      every: (callback, milliseconds) => {
        const interval = pending.kind === 'mtn' && !pending.submitted ? 1500 : milliseconds;
        const timer = window.setInterval(callback, interval);
        return () => window.clearInterval(timer);
      }
    });
  }, [phone, pending]);
  useEffect(() => {
    const offline = () => {
      if (pending?.kind === 'mtn' && !pending.submitted)
        setPaymentMessage('Internet is off. Your MTN payment is not lost: reconnect, enter the transaction ID, and send it for admin approval.');
    };
    window.addEventListener('offline', offline);
    if (!navigator.onLine) offline();
    return () => window.removeEventListener('offline', offline);
  }, [pending]);
  const submitTransactionId = async () => {
    if (busy || pending?.kind !== 'mtn' || pending.submitted) return;
    const value = transactionId.trim();
    if (!/^[0-9]{8,20}$/.test(value)) {
      setError('Enter the 8–20 digit MTN transaction ID from your payment receipt.');
      return;
    }
    setBusy(true); setError(''); setPaymentMessage('');
    try {
      const result = await PremiumService.submitManualPurchase(phone, pending.claimToken, value);
      if (result.status !== 'pending_review') throw new Error('The billing server did not accept the payment for review.');
      const submitted = { ...pending, submitted: true };
      localStorage.setItem(pendingKey, JSON.stringify(submitted));
      setPending(submitted);
      setTransactionId('');
      setPaymentMessage('Transaction ID sent. Premium will activate after an admin approves the payment.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not send the transaction ID for approval.');
    } finally {
      setBusy(false);
    }
  };
  const pay = async () => {
    if (busy) return;
    if (pending?.kind === 'mtn' && pending.submitted) return;
    setBusy(true); setError(''); setPaymentMessage('');
    try {
      if (pending?.kind === 'paystack') {
        await PremiumService.openPurchase(pending.url);
        return;
      }
      if (!UssdService.isAndroid()) throw new Error('Use the installed Android app for MTN payment.');
      const readiness = await UssdService.getStatus();
      if (!readiness.accessibilityEnabled) {
        await UssdService.openSettings();
        setPaymentMessage('Enable MoMo Agent Manager USSD assistance, then return and tap Pay with MTN again.');
        return;
      }
      let purchase = pending;
      let current = await UssdService.getStatus();
      const activeStatuses = ['running', 'awaiting_authorization', 'needs_attention', 'timed_out'];
      if (activeStatuses.includes(current.status)) {
        if (current.serviceAction !== 'PREMIUM_CASH_IN') throw new Error('Finish the current transaction first.');
        await UssdService.cancelPremiumCashIn();
        if (purchase?.kind === 'mtn') {
          purchase = { ...purchase, recordReference: newRecordReference() };
          localStorage.setItem(pendingKey, JSON.stringify(purchase));
          setPending(purchase);
        }
      } else if (current.recordReference) {
        if (pending?.kind === 'mtn' && current.recordReference === pending.recordReference &&
            current.outcome === 'FAILED') {
          await UssdService.acknowledgeResult(current.recordReference);
          purchase = { ...pending, recordReference: newRecordReference() };
          localStorage.setItem(pendingKey, JSON.stringify(purchase));
          setPending(purchase);
        } else if (pending?.kind === 'mtn' && current.recordReference === pending.recordReference &&
            current.outcome === 'SUCCESSFUL') {
          await UssdService.acknowledgeResult(current.recordReference);
          purchase = { ...pending, recordReference: newRecordReference() };
          localStorage.setItem(pendingKey, JSON.stringify(purchase));
          setPending(purchase);
        } else {
          throw new Error('Save the previous carrier result before starting another transaction.');
        }
      }
      if (!purchase) {
        try { await ReferralService.beforePurchase(phone); }
        catch { ReferralService.discardPending(phone); }
        const started = await PremiumService.startManualPurchase(phone);
        purchase = { kind: 'mtn', ...started, recordReference: newRecordReference(), submitted: false };
        localStorage.setItem(pendingKey, JSON.stringify(purchase));
        setPending(purchase);
      }
      if (purchase.kind !== 'mtn') return;
      await UssdService.startPremiumCashIn((purchase.pricePesewas / 100).toFixed(2), purchase.recordReference);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not start the MTN payment.'); }
    finally { setBusy(false); }
  };
  const active = premiumConfigured && hasPaidAccess(access, remaining);
  const pricePesewas = pending?.kind === 'mtn' ? pending.pricePesewas : currentPrice ?? access?.pricePesewas;
  const price = pricePesewas ? `GHS ${(pricePesewas / 100).toFixed(2)}` : 'Premium';
  return <PremiumContext.Provider value={active}>
    <div className="premium-content">
      {(!active || remaining <= 5 * DAY) && <div className="premium-banner premium-reminder">
        <div className="premium-banner-topline">
          <span>{active ? `Premium: ${Math.ceil(remaining / DAY)} days left` : 'Premium: 0 days. Cash In (Deposit) is available.'}</span>
          <button type="button" className="premium-signout" disabled={signingOut} onClick={async () => {
            if (signingOut) return;
            setSigningOut(true); setError('');
            try { await onSignOut(); }
            catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not sign out.'); }
            finally { setSigningOut(false); }
          }}>{signingOut ? 'Signing out…' : 'Sign out'}</button>
        </div>
        <button disabled={busy || (pending?.kind === 'mtn' && pending.submitted)} onClick={() => void pay()}>
          {busy ? 'Starting MTN…' : pending?.kind === 'mtn' && pending.submitted ? 'Awaiting admin approval' : pending?.kind === 'paystack' ? 'Continue previous Paystack payment' : `${active ? 'Renew with MTN' : 'Pay with MTN'} ${price}`}
        </button>
        {pending?.kind === 'mtn' && !pending.submitted && <form className="account-form" onSubmit={event => {
          event.preventDefault();
          void submitTransactionId();
        }}>
          <label htmlFor="premium-transaction-id">Copy the MTN transaction ID from your receipt and paste it below
            <input id="premium-transaction-id" type="text" inputMode="numeric" autoComplete="off" maxLength={20}
              disabled={busy} value={transactionId} placeholder="Paste transaction ID here"
              onChange={event => setTransactionId(event.target.value.replace(/\D/g, ''))} />
          </label>
          <button type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send for admin approval'}</button>
        </form>}
        {checking && <span role="status">{pending?.kind === 'mtn' && pending.submitted ? 'Checking approval…' : 'Checking carrier result…'}</span>}
        {!checking && !error && paymentMessage && <span role="status">{paymentMessage}</span>}
        {error && <span role="alert">{error}</span>}
      </div>}
      {children}
    </div>
  </PremiumContext.Provider>;
}
