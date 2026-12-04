import { useEffect, useState } from 'react';
import { Fingerprint, LogOut } from 'lucide-react';
import { AuthService } from '../services/AuthService';
import type { AuthStatus } from '../services/AuthService';

export function SecuritySettings({ onSignOut, transactionPending }: { onSignOut: () => Promise<void>; transactionPending: boolean }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { void AuthService.getStatus().then(setStatus).catch(cause => setError(cause instanceof Error ? cause.message : 'Could not read sign-in settings.')); }, []);
  return <section className="account-card">
    <h2>Sign-in & security</h2>
    {status?.phone && status.phone !== '0241234567' && <p className="account-hint">Sign-in phone: {status.phone}. Your contact number can be edited separately above.</p>}
    <p className="account-hint">{status?.biometricEnabled ? 'Fingerprint sign-in is enabled. Your app password remains available.' : 'Use your enrolled fingerprint for faster sign-in.'}</p>
    {status && <button type="button" className="account-secondary biometric-button"
      disabled={busy || transactionPending || (!status.biometricAvailable && !status.biometricEnabled)} onClick={async () => {
        if (busy) return; setBusy(true); setError('');
        try { setStatus(await AuthService.setBiometric(!status.biometricEnabled)); }
        catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not change fingerprint sign-in.'); }
        finally { setBusy(false); }
      }}><Fingerprint size={22} aria-hidden="true" />{busy ? 'Please wait…' : status.biometricEnabled ? 'Disable fingerprint sign-in' : 'Enable fingerprint sign-in'}</button>}
    {status && !status.biometricAvailable && <p className="account-hint">{status.biometricReason}</p>}
    <button type="button" className="account-secondary biometric-button" disabled={busy || transactionPending} onClick={async () => {
      if (busy) return; setBusy(true); setError('');
      try { await onSignOut(); }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not sign out.'); setBusy(false); }
    }}><LogOut size={20} aria-hidden="true" /> Sign out</button>
    {transactionPending && <p className="account-hint">Finish saving your current transaction before signing out.</p>}
    {error && <p role="alert" className="account-error">{error}</p>}
  </section>;
}
