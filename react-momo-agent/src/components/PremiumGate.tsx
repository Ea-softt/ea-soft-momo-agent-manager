import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PremiumService, premiumConfigured, premiumRemaining, PremiumError, type PremiumAccess } from '../services/PremiumService';
import { PremiumContext } from '../services/PremiumContext';
import { hasPaidAccess } from '../services/premiumAccess';
import { isPurchaseSession } from '../services/paymentCapability';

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
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const checkedAt = useRef(0);
  const apply = async (value: PremiumAccess) => {
    const tick = await PremiumService.clock();
    if (!mounted.current) return;
    checkedAt.current = tick; setAccess(value); setRemaining(premiumRemaining(value, tick, tick));
  };
  const readLocal = async () => {
    try {
      const cached = await PremiumService.offlineAccess(phone);
      if (cached) await apply(cached);
    } catch { /* Missing access keeps services locked; payment remains available. */ }
  };
  const verify = async () => {
    if (!pending || inFlight.current) return;
    inFlight.current = true;
    try {
      const paid = await PremiumService.verifyPurchase(phone, pending.purchaseToken);
      if (paid) {
        await apply(paid);
        localStorage.removeItem(pendingKey);
        if (mounted.current) { setPending(null); setChecking(false); setError(''); }
      }
    } catch (cause) {
      if (cause instanceof PremiumError && [403, 410].includes(cause.status)) {
        localStorage.removeItem(pendingKey);
        if (mounted.current) { setPending(null); setChecking(false); }
      }
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Connect to the internet to confirm payment.');
    } finally { inFlight.current = false; }
  };
  useEffect(() => {
    mounted.current = true;
    if (premiumConfigured) void readLocal();
    const timer = window.setInterval(() => { if (!inFlight.current) void readLocal(); }, 60_000);
    const resume = () => {
      if (document.visibilityState === 'visible') { if (checking && pending) void verify(); else void readLocal(); }
    };
    document.addEventListener('visibilitychange', resume);
    return () => { mounted.current = false; clearInterval(timer); document.removeEventListener('visibilitychange', resume); };
  }, [phone, checking, pending]);
  useEffect(() => {
    if (!access) return;
    const timer = window.setInterval(() => void PremiumService.clock().then(tick => {
      if (mounted.current) setRemaining(premiumRemaining(access, checkedAt.current, tick));
    }).catch(() => { if (mounted.current) setRemaining(0); }), 1000);
    return () => clearInterval(timer);
  }, [access]);
  useEffect(() => {
    if (!checking || !pending) return;
    const timer = window.setInterval(() => void verify(), 6000);
    const timeout = window.setTimeout(() => setChecking(false), 120_000);
    return () => { clearInterval(timer); clearTimeout(timeout); };
  }, [checking, pending]);
  const pay = async () => {
    if (busy || inFlight.current) return;
    setBusy(true); setError('');
    try {
      let purchase = pending;
      if (!purchase) {
        purchase = await PremiumService.startPurchase(phone);
        localStorage.setItem(pendingKey, JSON.stringify(purchase));
        setPending(purchase);
      }
      await PremiumService.openPurchase(purchase.url);
      setChecking(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Connect to the internet to open Paystack.'); }
    finally { setBusy(false); }
  };
  const active = premiumConfigured && hasPaidAccess(access, remaining);
  const price = access ? `GHS ${(access.pricePesewas / 100).toFixed(2)}` : 'GHS 5.50';
  return <PremiumContext.Provider value={active}>
    <div className="premium-content">
      <div className={`premium-banner ${!active || remaining <= 5 * DAY ? 'premium-reminder' : ''}`}>
        <span>{active ? `Premium: ${Math.ceil(remaining / DAY)} days left` : 'Premium: 0 days. Cash In (Deposit) is available.'}</span>
        <button disabled={busy} onClick={() => void pay()}>{busy ? 'Opening Paystack...' : `${active ? 'Renew' : 'Pay'} ${price}`}</button>
        {pending && <button disabled={busy} onClick={() => { setChecking(true); void verify(); }}>Check payment</button>}
        {checking && <span role="status">Checking payment...</span>}
        {error && <span role="alert">{error}</span>}
      </div>
      {children}
    </div>
  </PremiumContext.Provider>;
}
