import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PremiumService, premiumConfigured, premiumRemaining, PremiumError, type PremiumAccess } from '../services/PremiumService';
import { PremiumContext } from '../services/PremiumContext';
import { hasPaidAccess } from '../services/premiumAccess';
import { isPurchaseSession } from '../services/paymentCapability';
import { watchPaymentConfirmation } from '../services/paymentConfirmation';
import { AdminService, appRequest } from '../services/AdminService';
import { db } from '../database/database';
import { ReferralService } from '../services/ReferralService';
import { SmsService } from '../services/SmsService';
import { UssdService } from '../services/UssdService';

const DAY = 86_400_000;
const PAYMENT_MONITOR_MS = 10 * 60_000;
const DEFAULT_PREMIUM_PRICE_PESEWAS = 550;
const PREMIUM_PRICE_KEY = 'momo_premium_price_pesewas_v1';
type PendingPurchase = { kind: 'mtn'; pricePesewas: number; recipient: string; startedAtMs: number; recordReference: string }
  | { kind: 'paystack'; purchaseToken: string; url: string };
function pendingPurchase(value: unknown): PendingPurchase | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.kind === 'mtn' && typeof candidate.pricePesewas === 'number' &&
      Number.isSafeInteger(candidate.pricePesewas) && candidate.pricePesewas > 0 &&
      candidate.recipient === '0541021978' && typeof candidate.startedAtMs === 'number' &&
      Number.isSafeInteger(candidate.startedAtMs) && typeof candidate.recordReference === 'string' &&
      /^EA-[0-9]{8}-[0-9]{6}$/.test(candidate.recordReference))
    return {
      kind: 'mtn',
      pricePesewas: candidate.pricePesewas,
      recipient: candidate.recipient,
      startedAtMs: candidate.startedAtMs,
      recordReference: candidate.recordReference
    };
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
  const [paymentRestartAvailable, setPaymentRestartAvailable] = useState(false);
  const [currentPrice, setCurrentPrice] = useState<number>(() => {
    try {
      const cached = Number(localStorage.getItem(PREMIUM_PRICE_KEY));
      return Number.isSafeInteger(cached) && cached > 0 ? cached : DEFAULT_PREMIUM_PRICE_PESEWAS;
    } catch { return DEFAULT_PREMIUM_PRICE_PESEWAS; }
  });
  const [monitoringPayment, setMonitoringPayment] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const offlineCheckRunning = useRef(false);
  const checkedSmsIds = useRef(new Set<string>());
  const monitorUntil = useRef(0);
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
    if (!pending || pending.kind !== 'paystack' || inFlight.current) return;
    inFlight.current = true;
    if (mounted.current) { setChecking(true); setError(''); }
    try {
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
    } catch (cause) {
      if (cause instanceof PremiumError && [403, 410].includes(cause.status)) {
        localStorage.removeItem(pendingKey);
        if (mounted.current) { setPending(null); setChecking(false); }
      }
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Connect to the internet to confirm payment.');
    } finally {
      inFlight.current = false;
      if (mounted.current) setChecking(false);
    }
  };
  const checkOfflinePayment = async (purchase: Extract<PendingPurchase, { kind: 'mtn' }>) => {
    if (offlineCheckRunning.current) return;
    offlineCheckRunning.current = true;
    if (mounted.current) { setChecking(true); setError(''); }
    try {
      const messages = await SmsService.scanRecentMessages(50);
      for (const message of messages) {
        if (!message.id.startsWith('inbox-') || message.receivedAtMs < purchase.startedAtMs ||
            checkedSmsIds.current.has(message.id)) continue;
        const confirmed = await PremiumService.confirmOfflineMtnPremiumPayment(
          phone, purchase.pricePesewas, purchase.startedAtMs, message.id
        );
        checkedSmsIds.current.add(message.id);
        if (!confirmed) continue;

        accessRevision.current++;
        await apply(confirmed);
        localStorage.removeItem(pendingKey);
        if (mounted.current) {
          setPending(null);
          setMonitoringPayment(false);
          setPaymentRestartAvailable(false);
          setError('');
          setPaymentMessage('Payment confirmed. Premium is active for 30 days.');
        }
        try {
          const rewarded = await PremiumService.syncReferralRewards(phone);
          if (rewarded) { accessRevision.current++; await apply(rewarded); }
        } catch { /* The saved bonus is retried on the next online sync. */ }
        return;
      }
      const carrierResult = await UssdService.getStatus();
      const failed = carrierResult.recordReference === purchase.recordReference && carrierResult.outcome === 'FAILED';
      const cancelled = carrierResult.status === 'stopped' && carrierResult.serviceAction === 'PREMIUM_CASH_IN' &&
        !carrierResult.outcome;
      if (failed || cancelled) {
        if (mounted.current) {
          setPaymentRestartAvailable(true);
          setMonitoringPayment(false);
          setPaymentMessage('The MTN payment was cancelled or failed. Restart it if you still want Premium.');
        }
      }
    } catch (cause) {
      if (mounted.current) {
        setError(cause instanceof Error ? cause.message : 'Could not check the MTN confirmation SMS.');
        setMonitoringPayment(false);
      }
    } finally {
      offlineCheckRunning.current = false;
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
        if (Number.isSafeInteger(config.pricePesewas) && config.pricePesewas > 0) {
          setCurrentPrice(config.pricePesewas);
          localStorage.setItem(PREMIUM_PRICE_KEY, String(config.pricePesewas));
        }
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
    void readLocal();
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
    if (!pending || pending.kind !== 'paystack') return;
    return watchPaymentConfirmation(verify, {
      isVisible: () => document.visibilityState === 'visible',
      onVisible: callback => {
        document.addEventListener('visibilitychange', callback);
        return () => document.removeEventListener('visibilitychange', callback);
      },
      onResume: PremiumService.onResume,
      every: (callback, milliseconds) => {
        const timer = window.setInterval(callback, milliseconds);
        return () => window.clearInterval(timer);
      }
    });
  }, [phone, pending]);
  useEffect(() => {
    if (!monitoringPayment || pending?.kind !== 'mtn') return;
    const check = () => {
      if (monitorUntil.current <= Date.now()) {
        setMonitoringPayment(false);
        setPaymentMessage('Still waiting for the MTN confirmation SMS. Tap Check MTN payment to check again.');
      } else if (document.visibilityState === 'visible') {
        void checkOfflinePayment(pending);
      }
    };
    void checkOfflinePayment(pending);
    const timer = window.setInterval(check, 3000);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [monitoringPayment, pending, phone]);
  const pay = async () => {
    if (busy) return;
    setBusy(true); setError(''); setPaymentMessage('');
    try {
      if (pending?.kind === 'paystack') {
        await PremiumService.openPurchase(pending.url);
        return;
      }
      if (pending?.kind === 'mtn') {
        checkedSmsIds.current.clear();
        monitorUntil.current = Date.now() + PAYMENT_MONITOR_MS;
        setMonitoringPayment(true);
        setPaymentMessage('Checking for the MTN payment confirmation SMS.');
        await checkOfflinePayment(pending);
        return;
      }
      if (!UssdService.isAndroid()) throw new Error('Use the installed Android app for MTN payment.');
      const readiness = await UssdService.getStatus();
      if (!readiness.accessibilityEnabled) {
        await UssdService.openSettings();
        setPaymentMessage('Enable MoMo Agent Manager USSD assistance, then return and tap Pay with MTN again.');
        return;
      }
      const current = readiness;
      const activeStatuses = ['running', 'awaiting_authorization', 'needs_attention', 'timed_out'];
      if (activeStatuses.includes(current.status)) throw new Error('Finish the current transaction first.');
      if (current.recordReference) throw new Error('Save the previous carrier result before starting another transaction.');
      await SmsService.scanRecentMessages(1);
      const purchase: PendingPurchase = {
        kind: 'mtn',
        pricePesewas: currentPrice,
        recipient: '0541021978',
        startedAtMs: Date.now(),
        recordReference: newRecordReference()
      };
      localStorage.setItem(pendingKey, JSON.stringify(purchase));
      setPending(purchase);
      checkedSmsIds.current.clear();
      setPaymentRestartAvailable(false);
      monitorUntil.current = Date.now() + PAYMENT_MONITOR_MS;
      setMonitoringPayment(true);
      await UssdService.startPremiumCashIn((purchase.pricePesewas / 100).toFixed(2), purchase.recordReference);
      setPaymentMessage('Waiting for the MTN payment confirmation SMS.');
    } catch (cause) {
      if (pending?.kind !== 'mtn') {
        localStorage.removeItem(pendingKey);
        setPending(null);
        setMonitoringPayment(false);
      }
      setError(cause instanceof Error ? cause.message : 'Could not start the MTN payment.');
    }
    finally { setBusy(false); }
  };
  const restartPayment = async () => {
    if (busy || pending?.kind !== 'mtn' || !paymentRestartAvailable) return;
    if (!window.confirm('The MTN payment was cancelled or failed. Only restart if you did not complete it; a completed payment could be charged twice. Continue?')) return;
    setBusy(true); setError('');
    try {
      const result = await UssdService.getStatus();
      const failed = result.recordReference === pending.recordReference && result.outcome === 'FAILED';
      const cancelled = result.status === 'stopped' && result.serviceAction === 'PREMIUM_CASH_IN' && !result.outcome;
      if (!failed && !cancelled)
        throw new Error('MTN has not confirmed that this payment was cancelled or failed. Check its status before restarting.');
      await UssdService.acknowledgeResult(pending.recordReference);
      const next: PendingPurchase = {
        ...pending,
        startedAtMs: Date.now(),
        recordReference: newRecordReference()
      };
      localStorage.setItem(pendingKey, JSON.stringify(next));
      setPending(next);
      checkedSmsIds.current.clear();
      setPaymentRestartAvailable(false);
      monitorUntil.current = Date.now() + PAYMENT_MONITOR_MS;
      setMonitoringPayment(true);
      await UssdService.startPremiumCashIn((next.pricePesewas / 100).toFixed(2), next.recordReference);
      setPaymentMessage('Payment restarted. Waiting for the MTN confirmation SMS.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not restart the MTN payment.');
    } finally {
      setBusy(false);
    }
  };
  const active = hasPaidAccess(access, remaining);
  const pricePesewas = pending?.kind === 'mtn' ? pending.pricePesewas : currentPrice;
  const price = `GHS ${(pricePesewas / 100).toFixed(2)}`;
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
        <button disabled={busy || checking} onClick={() => void pay()}>
          {busy ? 'Starting MTN…' : checking ? 'Checking MTN SMS…' : pending?.kind === 'mtn' ? 'Check MTN payment' : pending?.kind === 'paystack' ? 'Continue previous Paystack payment' : `${active ? 'Renew with MTN' : 'Pay with MTN'} ${price}`}
        </button>
        {checking && <span role="status">Checking for a matching MTN confirmation SMS…</span>}
        {!checking && !error && paymentMessage && <span role="status">{paymentMessage}</span>}
        {paymentRestartAvailable && pending?.kind === 'mtn' && <button type="button" disabled={busy} onClick={() => void restartPayment()}>
          {busy ? 'Restarting…' : `Restart payment (GHS ${(pending.pricePesewas / 100).toFixed(2)})`}
        </button>}
        {error && <span role="alert">{error}</span>}
      </div>}
      {children}
    </div>
  </PremiumContext.Provider>;
}
