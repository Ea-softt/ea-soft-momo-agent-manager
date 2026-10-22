import { useEffect, useState } from 'react';
import { Fingerprint, ShieldCheck, Eye, EyeOff } from 'lucide-react';
import App from '../App';
import { PremiumGate } from './PremiumGate';
import { PaidRecoveryButton } from './PaidRecoveryButton';
import { AdminDashboard } from './AdminDashboard';
import { AdminService, type AdminSession } from '../services/AdminService';
import { ReferralService } from '../services/ReferralService';
import { AuthService } from '../services/AuthService';
import type { AuthStatus } from '../services/AuthService';
import { db } from '../database/database';
import { createPersistence } from '../database/persistence';
import { normalizeCustomerNumber } from '../utils/customerNumbers';
import { AgentProfileForm } from './AgentProfileForm';
import { validateAgentProfile } from '../utils/agentProfile';
import type { AgentProfile } from '../types';

export function AuthGate() {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [stage, setStage] = useState<'loading' | 'login' | 'profile' | 'ready'>('loading');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [email, setEmail] = useState('');
  const [referralCode, setReferralCode] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const adminLogin = normalizeCustomerNumber(phone) === '0541021978';
  const [adminSession, setAdminSession] = useState<AdminSession | null>(null);
  const openRecords = async (session: AuthStatus, newProfile?: AgentProfile) => {
    if (!session.authenticated) throw new Error('Sign in to continue.');
    if (normalizeCustomerNumber(session.phone) === '0541021978') throw new Error('The admin number requires server sign-in.');
    setStatus(session); setPassword(''); setConfirmation(''); setVisible(false);
    await db.initialize(createPersistence(), localStorage);
    if (newProfile) await db.setAgentProfile(newProfile);
    const settings = db.getSettings();
    document.body.classList.toggle('dark', settings.themeMode === 'DARK' ||
      (settings.themeMode === 'SYSTEM' && window.matchMedia('(prefers-color-scheme: dark)').matches));
    setStage(settings.isAgentProfileCompleted ? 'ready' : 'profile');
  };
  const checkLogin = async () => {
    setError(''); setBusy(true);
    try {
      const session = await AuthService.getStatus();
      setStatus(session); setPhone(session.phone);
      if (session.authenticated && normalizeCustomerNumber(session.phone) === '0541021978') {
        setStatus(await AuthService.signOut()); setStage('login');
      } else if (session.authenticated) await openRecords(session);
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
    if (busy || (!status && !adminLogin)) return;
    setError(''); setBusy(true);
    try {
      if (adminLogin) {
        const normalized = normalizeCustomerNumber(phone);
        if (!normalized) throw new Error('Enter a valid admin phone number.');
        const session = await AdminService.signIn(normalized, password);
        setPassword(''); setConfirmation(''); setAdminSession(session);
        return;
      }
      let session: AuthStatus;
      let newProfile: AgentProfile | undefined;
      if (fingerprint) session = await AuthService.signInBiometric();
      else {
        const normalized = normalizeCustomerNumber(phone);
        if (!normalized) throw new Error('Enter a valid Ghana sign-in phone number.');
        if (!status!.configured && password !== confirmation) throw new Error('The passwords do not match.');
        if (!status!.configured) {
          newProfile = validateAgentProfile({ agentName: '', companyName, storeName: '',
            agentPhone: normalized, email, agentId: '', companyAddress: '' });
          if (!newProfile.email) throw new Error('Enter your email address.');
          ReferralService.saveSignup(normalized, referralCode);
        }
        session = await (status!.configured ? AuthService.signIn : AuthService.createAccount)({ phone: normalized, password });
      }
      await openRecords(session, newProfile);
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
    setPhone(session.phone);
  };
  if (adminSession) return <AdminDashboard session={adminSession} onSignOut={() => { setAdminSession(null); setPassword(''); setStage('login'); }} />;
  if (stage === 'ready') return <PremiumGate phone={status?.phone || ''} onSignOut={signOut}><App onSignOut={signOut} /></PremiumGate>;
  if (stage === 'profile') {
    const settings = db.getSettings();
    return <main className="login-page"><AgentProfileForm firstUse initial={{ ...settings,
      agentPhone: settings.agentPhone === '0241234567' ? status?.phone || settings.agentPhone : settings.agentPhone }}
      onSave={async profile => { await db.setAgentProfile(profile); setStage('ready'); }} /></main>;
  }
  const creating = status && !status.configured && !adminLogin;
  return <main className="login-page">
    <section className="account-card login-card">
      <div className="login-symbol"><ShieldCheck size={32} aria-hidden="true" /></div>
      <p className="login-brand">MoMo Agent Manager</p>
      <h1>{adminLogin ? 'Admin sign in' : creating ? 'Set up your agent account' : 'Welcome back'}</h1>
      <p className="account-hint">{adminLogin ? 'Sign in to manage Premium pricing and view users.' : creating ? 'Enter your company name, email, contact number and password to get started.' : 'Sign in to access your agent records.'}</p>
      {stage === 'loading' ? <p role="status">Opening sign-in…</p> : <>
        <form className="account-form" onSubmit={event => { event.preventDefault(); void signIn(); }}>
          {creating && <>
            <label htmlFor="setup-company">Company name<input id="setup-company" autoComplete="organization" required maxLength={250} value={companyName} disabled={busy} onChange={event => setCompanyName(event.target.value)} /></label>
            <label htmlFor="setup-email">Email address<input id="setup-email" type="email" autoComplete="email" required maxLength={250} value={email} disabled={busy} onChange={event => setEmail(event.target.value)} /></label>
            <label htmlFor="setup-referral">Referral code (optional)<input id="setup-referral" inputMode="numeric" autoComplete="off" maxLength={3} value={referralCode} disabled={busy} placeholder="231" onChange={event => setReferralCode(event.target.value.replace(/\D/g, '').slice(0, 3))} /></label>
            <p className="account-hint">Use a friend's code and you both get 3 extra days after your first Premium payment.</p>
          </>}
          <label htmlFor="login-phone">Agent contact number
            <input id="login-phone" type="tel" autoComplete="username" inputMode="tel" required
              placeholder="024 123 4567" value={phone} disabled={busy} onChange={event => setPhone(event.target.value)} />
          </label>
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
          <button type="submit" className="account-primary" disabled={busy}>{busy ? 'Please wait…' : creating ? 'Create account' : 'Sign in'}</button>
        </form>
        {!adminLogin && status?.configured && <PaidRecoveryButton phone={status.phone} disabled={busy} onRecovered={openRecords} />}
        {!adminLogin && status?.configured && status.biometricEnabled && <button type="button" className="account-secondary biometric-button"
          disabled={busy || !status.biometricAvailable} onClick={() => void signIn(true)}>
          <Fingerprint size={24} aria-hidden="true" /> Sign in with fingerprint
        </button>}
        {!adminLogin && status?.configured && status.biometricEnabled && !status.biometricAvailable && <p className="account-hint">{status.biometricReason}</p>}
        {!adminLogin && status?.configured && !status.biometricEnabled && <p className="account-hint">Enable fingerprint sign-in in Settings after signing in.</p>}
        {error && <p role="alert" className="account-error">{error}</p>}
        {(!status || status.authenticated) && <button type="button" className="account-secondary" disabled={busy} onClick={() => void checkLogin()}>Retry opening records</button>}
      </>}
    </section>
  </main>;
}
