import { useEffect, useState } from 'react';
import { Fingerprint, ShieldCheck, Eye, EyeOff } from 'lucide-react';
import App from '../App';
import { PremiumGate } from './PremiumGate';
import { AuthService } from '../services/AuthService';
import type { AuthStatus } from '../services/AuthService';
import { UssdService } from '../services/UssdService';
import { db } from '../database/database';
import { createPersistence } from '../database/persistence';

export function AuthGate() {
  const [disclosureAccepted, setDisclosureAccepted] = useState<boolean>(() => {
    try {
      return localStorage.getItem('momo_accessibility_disclosure_accepted') === 'true';
    } catch {
      return false;
    }
  });
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [stage, setStage] = useState<'loading' | 'login' | 'ready'>('loading');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const openRecords = async (session: AuthStatus) => {
    if (!session.authenticated) throw new Error('Sign in to continue.');
    setStatus(session); setPassword(''); setConfirmation(''); setVisible(false);
    await db.initialize(createPersistence(), localStorage);
    const settings = db.getSettings();
    document.body.classList.toggle('dark', settings.themeMode === 'DARK' ||
      (settings.themeMode === 'SYSTEM' && window.matchMedia('(prefers-color-scheme: dark)').matches));
    setStage('ready');
  };

  const checkLogin = async () => {
    setError(''); setBusy(true);
    try {
      const session = await AuthService.getStatus();
      setStatus(session);
      if (session.authenticated) await openRecords(session);
      else setStage('login');
    } catch (cause) { setStage('login'); setError(cause instanceof Error ? cause.message : 'Could not open sign-in.'); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    try {
      const theme = localStorage.getItem('easoft_theme_mode');
      document.body.classList.toggle('dark', theme === 'DARK' || (theme === 'SYSTEM' && window.matchMedia('(prefers-color-scheme: dark)').matches));
    } catch { /* Use the default appearance until signed in. */ }
    void checkLogin();
  }, []);

  const signIn = async (fingerprint = false) => {
    if (busy || !status) return;
    setError(''); setBusy(true);
    try {
      let session: AuthStatus;
      if (fingerprint) session = await AuthService.signInBiometric();
      else {
        if (!status.configured && password !== confirmation) throw new Error('The passwords do not match.');
        session = await (status.configured
          ? AuthService.signIn({ password })
          : AuthService.createAccount({ password }));
      }
      await openRecords(session);
    } catch (cause) {
      setPassword(''); setConfirmation('');
      setError(cause instanceof Error ? cause.message : 'Could not sign in.');
      // If account creation succeeded but opening records failed, keep that login.
      try { setStatus(await AuthService.getStatus()); } catch { /* Keep the original error. */ }
    } finally { setBusy(false); }
  };

  const signOut = async () => {
    const session = await AuthService.signOut();
    setStatus(session); setStage('login'); setError(''); setPassword(''); setConfirmation('');
  };

  if (!disclosureAccepted) {
    return (
      <main className="login-page">
        <section className="account-card login-card" style={{ maxWidth: '520px' }}>
          <div className="login-symbol">
            <ShieldCheck size={32} aria-hidden="true" />
          </div>
          <p className="login-brand">Adapted Prominent Disclosure</p>
          <h1 style={{ fontSize: '22px', marginBottom: '16px' }}>Accessibility Service Disclosure</h1>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', fontSize: '14px', lineHeight: '1.6', color: 'var(--text)', marginBottom: '24px' }}>
            <p>
              MoMo Agent Manager uses the AccessibilityService API to automatically capture Mobile Money USSD confirmation popups and transaction dialogs so you can log cash-in, cash-out, and transfer records into your ledger without manual typing.
            </p>
            <p>
              To do this, the service monitors on-screen window state changes and Mobile Money USSD dialog text (such as transaction amounts, customer numbers, reference IDs, and updated balances). All reading and parsing happen strictly on your device in your local offline SQLite database—no screen text, personal data, or financial records are transmitted to external servers or shared with third parties.
            </p>
            <p style={{ color: 'var(--muted)', fontSize: '13px' }}>
              You can disable this feature anytime in your device's Accessibility Settings.
            </p>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <button
              type="button"
              className="account-secondary"
              style={{ color: 'var(--danger)', borderColor: 'var(--border)' }}
              onClick={() => void AuthService.exitApp()}
            >
              Decline
            </button>
            <button
              type="button"
              className="account-primary"
              onClick={() => {
                try {
                  localStorage.setItem('momo_accessibility_disclosure_accepted', 'true');
                } catch { /* Ignore storage errors */ }
                setDisclosureAccepted(true);
                if (UssdService.isAndroid()) {
                  void UssdService.openSettings();
                }
              }}
            >
              Accept
            </button>
          </div>
        </section>
      </main>
    );
  }

  if (stage === 'ready') return <PremiumGate phone={status?.phone || '0241234567'} onSignOut={signOut}><App onSignOut={signOut} /></PremiumGate>;

  const creating = status && !status.configured;
  return <main className="login-page">
    <section className="account-card login-card">
      <div className="login-symbol"><ShieldCheck size={32} aria-hidden="true" /></div>
      <p className="login-brand">MoMo Agent Manager</p>
      <h1>{creating ? 'Set up your agent account' : 'Welcome back'}</h1>
      <p className="account-hint">{creating ? 'Create your app password to get started.' : 'Sign in to access your locally stored agent records.'}</p>
      {stage === 'loading' ? <p role="status">Opening sign-in…</p> : <>
        <form className="account-form" onSubmit={event => { event.preventDefault(); void signIn(); }}>
          <label htmlFor="login-password">App password
            <div className="password-field">
              <input id="login-password" type={visible ? 'text' : 'password'} autoComplete={creating ? 'new-password' : 'current-password'}
                required minLength={creating ? 8 : undefined} maxLength={128} value={password} disabled={busy}
                onChange={event => setPassword(event.target.value)} />
              <button type="button" aria-label={visible ? 'Hide password' : 'Show password'} disabled={busy}
                onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={20} /> : <Eye size={20} />}</button>
            </div>
          </label>
          {creating && <>
            <label htmlFor="login-confirm">Confirm app password
              <input id="login-confirm" type="password" autoComplete="new-password" required minLength={8} maxLength={128}
                value={confirmation} disabled={busy} onChange={event => setConfirmation(event.target.value)} />
            </label>
            <p className="account-hint">Use at least 8 characters. This is your app password; keep your MoMo PIN for the carrier prompt.</p>
            <p className="account-hint">Premium starts at 0 days after reinstalling. Purchase Premium to add 30 days on this installation.</p>
          </>}
          <button type="submit" className="account-primary" disabled={busy || !status}>{busy ? 'Please wait…' : creating ? 'Create account' : 'Sign in'}</button>
        </form>
        {status?.configured && status.biometricEnabled && <button type="button" className="account-secondary biometric-button"
          disabled={busy || !status.biometricAvailable} onClick={() => void signIn(true)}>
          <Fingerprint size={24} aria-hidden="true" /> Sign in with fingerprint
        </button>}
        {status?.configured && status.biometricEnabled && !status.biometricAvailable && <p className="account-hint">{status.biometricReason}</p>}
        {status?.configured && !status.biometricEnabled && <p className="account-hint">Enable fingerprint sign-in in Settings after signing in.</p>}
        {error && <p role="alert" className="account-error">{error}</p>}
        {(!status || status.authenticated) && <button type="button" className="account-secondary" disabled={busy} onClick={() => void checkLogin()}>Retry opening records</button>}
      </>}
    </section>
  </main>;
}
