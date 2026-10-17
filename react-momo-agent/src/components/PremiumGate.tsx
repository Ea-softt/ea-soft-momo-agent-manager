import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PremiumService, premiumConfigured, premiumRemaining, PremiumError, type PremiumAccess } from '../services/PremiumService';
import { PremiumContext } from '../services/PremiumContext';
import { hasPaidAccess } from '../services/premiumAccess';
import { isPurchaseSession } from '../services/paymentCapability';
import { watchPaymentConfirmation } from '../services/paymentConfirmation';
import { AdminService, appRequest } from '../services/AdminService';
import { db } from '../database/database';
import { ReferralService } from '../services/ReferralService';

const DAY = 86_400_000;
interface PendingPurchase { purchaseToken: string; url: string }
export function PremiumGate({ phone, children }: {
  phone: string; onSignOut: () => Promise<void>; children: ReactNode;
}) {
  const pendingKey = `momo_direct_purchase:${phone}`;
  const [pending, setPending] = useState<PendingPurchase | null>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(pendingKey) || 'null');
      return value && isPurchaseSession(value.purchaseToken) && typeof value.url === 'string' ? value : null;
    } catch { return null; }
  });
  const [access, setAccess] = useState<PremiumAccess | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [paymentMessage, setPaymentMessage] = useState('');
  const [currentPrice, setCurrentPrice] = useState<number | null>(null);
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
      const paid = await PremiumService.verifyPurchase(phone, pending.purchaseToken);
      if (paid) {
        accessRevision.current++;
        await apply(paid);
        localStorage.removeItem(pendingKey);
        if (mounted.current) { setPending(null); setChecking(false); setError(''); setPaymentMessage(''); }
        try {
          const rewarded = await PremiumService.syncReferralRewards(phone);
          if (rewarded) { accessRevision.current++; await apply(rewarded); }
        } catch { /* The saved bonus is retried on the next online sync. */ }
      } else if (mounted.current) {
        setPaymentMessage('Waiting for payment confirmation. Premium will activate automatically.');
      }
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
          } catch {
            // Do not register a new user's device as an existing user before their code is accepted.
            if (ReferralService.pendingCode(phone) !== null) return;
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
        const timer = window.setInterval(callback, milliseconds);
        return () => window.clearInterval(timer);
      }
    });
  }, [phone, pending]);
  const pay = async () => {
    if (busy) return;
    setBusy(true); setError(''); setPaymentMessage('');
    try {
      let purchase = pending;
      if (!purchase) {
        await ReferralService.beforePurchase(phone);
        purchase = await PremiumService.startPurchase(phone);
        localStorage.setItem(pendingKey, JSON.stringify(purchase));
        setPending(purchase);
      }
      await PremiumService.openPurchase(purchase.url);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Connect to the internet to open Paystack.'); }
    finally { setBusy(false); }
  };
  const active = premiumConfigured && hasPaidAccess(access, remaining);
  const pricePesewas = currentPrice ?? access?.pricePesewas;
  const price = pricePesewas ? `GHS ${(pricePesewas / 100).toFixed(2)}` : 'Premium';
  return <PremiumContext.Provider value={active}>
    <div className="premium-content">
      {(!active || remaining <= 5 * DAY) && <div className="premium-banner premium-reminder">
        <span>{active ? `Premium: ${Math.ceil(remaining / DAY)} days left` : 'Premium: 0 days. Cash In (Deposit) is available.'}</span>
        <button disabled={busy} onClick={() => void pay()}>{busy ? 'Opening Paystack...' : `${active ? 'Renew' : 'Pay'} ${price}`}</button>
        {checking && <span role="status">Confirming payment automatically...</span>}
        {!checking && !error && paymentMessage && <span role="status">{paymentMessage}</span>}
        {error && <span role="alert">{error}</span>}
      </div>}
      {children}
    </div>
  </PremiumContext.Provider>;
}
