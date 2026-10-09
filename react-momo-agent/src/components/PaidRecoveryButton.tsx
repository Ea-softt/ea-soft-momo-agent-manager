import { useEffect, useState } from 'react';
import { RecoveryService } from '../services/RecoveryService';
import type { PendingRecovery } from '../services/RecoveryService';
import type { AuthStatus } from '../services/AuthService';
import { normalizeCustomerNumber } from '../utils/customerNumbers';
import { AdminService } from '../services/AdminService';
import { pesewasToGhc } from '../utils/currency';

export function PaidRecoveryButton({ phone, disabled, onRecovered }: {
  phone: string; disabled?: boolean; onRecovered: (status: AuthStatus) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [number, setNumber] = useState(phone);
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState<PendingRecovery | null>(null);
  const [paid, setPaid] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [currentPrice, setCurrentPrice] = useState<number | null>(null);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void AdminService.config().then(config => {
      if (alive && Number.isSafeInteger(config.pricePesewas) && config.pricePesewas > 0) setCurrentPrice(config.pricePesewas);
    }).catch(() => {});
    return () => { alive = false; };
  }, [open]);
  const price = pending?.pricePesewas || currentPrice;
  const run = async (operation: () => Promise<void>) => {
    if (busy) return; setBusy(true); setError('');
    try { await operation(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Recovery failed.'); }
    finally { setBusy(false); }
  };
  return <>
    <button className="account-secondary" type="button" disabled={disabled} onClick={() => {
      const saved = RecoveryService.saved(phone); setPending(saved); setNumber(saved?.phone || phone); setPaid(false);
      setPassword(''); setConfirmation(''); setError(''); setOpen(true);
    }}>Forgot password? Pay to regain access</button>
    {open && <div className="paid-recovery-overlay">
      <section className="account-card agent-service-dialog" role="dialog" aria-modal="true" aria-labelledby="paid-recovery-title">
        <h2 id="paid-recovery-title">Repay & recover access</h2>
        <p className="account-hint">Pay {price ? pesewasToGhc(price) : 'the current Premium price'} for another 30 days, then choose a new app password on this phone. Use your saved sign-in number. Your records are kept.</p>
        {!pending ? <form className="account-form" onSubmit={event => { event.preventDefault(); void run(async () => {
          const normalized = normalizeCustomerNumber(number); if (!normalized) throw new Error('Enter your 10-digit sign-in number.');
          setPending(await RecoveryService.start(normalized, email.trim()));
        }); }}>
          <label>Sign-in phone number<input type="tel" required value={number} disabled={busy || !!phone} onChange={event => setNumber(event.target.value)} /></label>
          <label>Payment email<input type="email" required maxLength={254} value={email} disabled={busy} onChange={event => setEmail(event.target.value)} /></label>
          <button className="account-primary" disabled={busy}>{busy ? 'Opening…' : `Pay ${price ? `${pesewasToGhc(price)} ` : ''}with Paystack`}</button>
        </form> : !paid ? <>
          <p className="account-hint">Complete payment in Paystack, then confirm it here. Closing this screen does not start another charge.</p>
          <button className="account-primary" disabled={busy} onClick={() => void run(async () => {
            const result = await RecoveryService.verify(pending); if (!result.paid) throw new Error('Payment is not yet successful. Complete it in Paystack and check again.');
            setPaid(true);
          })}>{busy ? 'Checking…' : 'I have paid · verify payment'}</button>
          <button className="account-secondary" disabled={busy} onClick={() => void run(async () => { await RecoveryService.open(pending); })}>Reopen payment</button>
          <button className="account-secondary" disabled={busy} onClick={() => { setPending(null); setError(''); }}>Start a different recovery payment</button>
        </> : <form className="account-form" onSubmit={event => { event.preventDefault(); void run(async () => {
          if (password !== confirmation) throw new Error('The passwords do not match.');
          const result = await RecoveryService.complete(pending, password);
          setPassword(''); setConfirmation(''); await onRecovered(result); setOpen(false);
        }); }}>
          <label>New app password<input type="password" autoComplete="new-password" required minLength={8} maxLength={128} value={password} disabled={busy} onChange={event => setPassword(event.target.value)} /></label>
          <label>Confirm new password<input type="password" autoComplete="new-password" required minLength={8} maxLength={128} value={confirmation} disabled={busy} onChange={event => setConfirmation(event.target.value)} /></label>
          <button className="account-primary" disabled={busy}>{busy ? 'Restoring…' : 'Save password & open app'}</button>
        </form>}
        {error && <p className="account-error" role="alert">{error}</p>}
        <button className="account-secondary" disabled={busy} onClick={() => { setPassword(''); setConfirmation(''); setOpen(false); }}>Back to sign in</button>
      </section>
    </div>}
  </>;
}
