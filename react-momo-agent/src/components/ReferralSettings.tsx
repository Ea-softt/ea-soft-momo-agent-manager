import { useEffect, useState } from 'react';
import { AuthService } from '../services/AuthService';
import { ReferralService, referralUpdated, type ReferralStatus } from '../services/ReferralService';
import { AdminService } from '../services/AdminService';

export function ReferralSettings() {
  const [phone, setPhone] = useState('');
  const [status, setStatus] = useState<ReferralStatus | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const refresh = async (number: string) => {
    if (!number) return;
    setBusy(true); setError('');
    try {
      const config = await AdminService.config();
      if (!config.referralsEnabled) throw new Error('Referrals will be available after the server is updated.');
      setStatus(await ReferralService.register(number)); setPending(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Connect to check your referral code.'); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    let alive = true;
    void AuthService.getStatus().then(session => {
      if (!alive || !session.authenticated) return;
      setPhone(session.phone); setStatus(ReferralService.cached(session.phone));
      const saved = ReferralService.pendingCode(session.phone);
      setPending(saved); setCode(saved || '');
    }).catch(() => setError('Could not read the signed-in account.'));
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    if (!phone) return;
    const update = () => { setStatus(ReferralService.cached(phone)); setPending(ReferralService.pendingCode(phone)); };
    window.addEventListener(referralUpdated, update);
    void refresh(phone);
    return () => window.removeEventListener(referralUpdated, update);
  }, [phone]);
  return <section className="account-card">
    <h3 style={{ fontSize: '16px', marginBottom: '6px' }}>Refer a new agent</h3>
    <p className="account-hint">Share your code. When a new agent enters it during registration and completes their first Premium payment, you both get 3 extra days.</p>
    {status ? <>
      <p style={{ fontSize: '22px', fontWeight: 'bold', letterSpacing: '1px', margin: '12px 0', overflowWrap: 'anywhere' }}>{status.code}</p>
      <button type="button" className="account-secondary" onClick={() => {
        if (!navigator.clipboard) { setError('Select and copy the referral code above.'); return; }
        void navigator.clipboard.writeText(status.code).then(() => setMessage('Referral code copied.')).catch(() => setError('Could not copy. Select and copy the code above.'));
      }}>Copy referral code</button>
      <p className="account-hint">Successful referrals: {status.qualifiedReferrals} · Bonus days earned: {status.earnedDays}</p>
      {status.awaitingFirstPayment && <p className="account-hint">Your referral is saved. Complete your first Premium payment to unlock 3 extra days for both of you.</p>}
    </> : <p className="account-hint">Connect to receive your personal referral code.</p>}
    {pending !== null && <form className="account-form" onSubmit={event => {
      event.preventDefault(); setMessage('');
      try { ReferralService.saveSignup(phone, code); void refresh(phone); }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save the code.'); }
    }}>
      <label htmlFor="pending-referral">Registration referral code (optional)<input id="pending-referral" inputMode="numeric" value={code} maxLength={3} disabled={busy} placeholder="231" onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 3))} /></label>
      <button type="submit" className="account-secondary" disabled={busy}>Check code</button>
      <button type="button" className="account-secondary" disabled={busy} onClick={() => { ReferralService.saveSignup(phone, ''); setCode(''); void refresh(phone); }}>Continue without a referral</button>
    </form>}
    <button type="button" className="account-secondary" disabled={busy || !phone} onClick={() => void refresh(phone)}>{busy ? 'Checking…' : 'Refresh referral details'}</button>
    {message && <p role="status" className="account-hint">{message}</p>}
    {error && <p role="alert" className="account-error">{error}</p>}
  </section>;
}
