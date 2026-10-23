import { useEffect, useRef, useState } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { AdminService, AdminApiError, type AdminSession, type AdminDashboardData } from '../services/AdminService';
import { pesewasToGhc, ghcInputToPesewas } from '../utils/currency';

interface AdminNotificationNative { show(options: { title: string; body: string }): Promise<void> }
const nativeNotifications = registerPlugin<AdminNotificationNative>('AgentAdminNotifications');

export function AdminDashboard({ session, onSignOut }: { session: AdminSession; onSignOut: () => void }) {
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [price, setPrice] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [reviewMessage, setReviewMessage] = useState('');
  const [editing, setEditing] = useState<{ phone: string; companyName: string; email: string } | null>(null);
  const notificationCursor = useRef<number | null>(null);
  const handleError = (cause: unknown) => {
    if (cause instanceof AdminApiError && cause.status === 401) { onSignOut(); return; }
    setError(cause instanceof Error ? cause.message : 'Could not load admin data.');
  };
  useEffect(() => {
    let mounted = true;
    const refresh = async () => {
      try {
        const next = await AdminService.dashboard(session.token);
        if (mounted) { setData(next); setError(''); }
      } catch (cause) { if (mounted) handleError(cause); }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 60_000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, [session.token]);
  useEffect(() => {
    let mounted = true;
    const check = async () => {
      try {
        const result = await AdminService.notifications(session.token, notificationCursor.current ?? 0);
        if (!mounted) return;
        if (notificationCursor.current !== null) {
          for (const notification of result.notifications) {
            const title = notification.type === 'premium_payment' ? 'Premium payment awaiting approval' : 'New user registered';
            const body = notification.type === 'premium_payment'
              ? `${notification.phone}: transaction ID ${notification.transactionId}`
              : `${notification.phone}${notification.companyName ? `: ${notification.companyName}` : ''}`;
            if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
              void nativeNotifications.show({ title, body }).catch(() => setReviewMessage('Allow Android notifications to receive admin alerts.'));
            } else if (Notification.permission === 'granted') new Notification(title, { body });
            setReviewMessage(`${title}: ${body}`);
          }
        }
        notificationCursor.current = result.latest;
      } catch (cause) { if (mounted) handleError(cause); }
    };
    if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
    void check();
    const timer = window.setInterval(() => void check(), 30_000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, [session.token]);
  const users = data?.users.filter(user => `${user.phone} ${user.companyName} ${user.email || ''} ${user.referralCode || ''} ${user.referredByCode || ''}`.toLowerCase().includes(search.toLowerCase())) || [];
  return <main className="app-shell admin-dashboard">
    <header className="agent-service-heading"><div><h1>Admin</h1><p className="account-hint">Signed in as {session.phone}</p></div>
      <button type="button" className="account-secondary" onClick={onSignOut}>Sign out</button></header>
    {error && <p role="alert" className="account-error">{error}</p>}
    {!data ? <p role="status">Loading user information…</p> : <>
      <div className="admin-stats">
        <section className="account-card"><p>Total users</p><strong>{data.totals.users}</strong></section>
        <section className="account-card"><p>Active in 24 hours</p><strong>{data.totals.active}</strong></section>
        <section className="account-card"><p>Valid Premium</p><strong>{data.totals.premium}</strong></section>
      </div>
      <section className="account-card">
        <h2>Premium price</h2><p className="account-hint">Current price: {pesewasToGhc(data.pricePesewas)} for 30 days. Changes apply to new checkouts.</p>
        <form className="account-form" onSubmit={async event => {
          event.preventDefault(); if (busy) return;
          if (!/^[0-9]{1,7}(?:\.[0-9]{1,2})?$/.test(price) || ghcInputToPesewas(price) < 1 || ghcInputToPesewas(price) > 100_000_000) { setError('Enter a price from GH₵0.01 to GH₵1,000,000.00 with at most two decimal places.'); return; }
          setBusy(true); setError(''); setMessage('');
          try {
            const saved = await AdminService.setPrice(session.token, ghcInputToPesewas(price));
            setData(current => current && { ...current, pricePesewas: saved.pricePesewas });
            setPrice(''); setMessage('Premium price updated.');
          } catch (cause) { handleError(cause); } finally { setBusy(false); }
        }}>
          <label htmlFor="admin-price">New price (GH₵)<input id="admin-price" type="number" inputMode="decimal" min="0.01" max="1000000" step="0.01" required disabled={busy} value={price} placeholder={(data.pricePesewas / 100).toFixed(2)} onChange={event => setPrice(event.target.value)} /></label>
          <button type="submit" className="account-primary" disabled={busy}>{busy ? 'Saving…' : 'Save price'}</button>
        </form>
        {message && <p role="status" className="account-hint">{message}</p>}
      </section>
      <section className="account-card">
        <h2>MTN Premium payment review</h2>
        <p className="account-hint">Check each transaction in the company’s MTN merchant records before approving. A carrier prompt or user claim is not proof of payment.</p>
        {(data.pendingManualPayments || []).length ? <div className="admin-table-scroll"><table className="admin-users-table">
          <thead><tr><th>Agent phone</th><th>Amount</th><th>Recipient</th><th>Carrier transaction ID</th><th>Submitted (UTC)</th><th>Review</th></tr></thead>
          <tbody>{(data.pendingManualPayments || []).map(payment => <tr key={payment.claimId}>
            <td>{payment.phone}</td><td>{pesewasToGhc(payment.amountPesewas)}</td><td>{payment.recipient}</td>
            <td>{payment.transactionId}</td><td>{new Date(payment.submittedAt).toLocaleString(undefined, { timeZone: 'UTC' })}</td>
            <td><button type="button" className="account-primary" disabled={busy} onClick={async () => {
              if (!window.confirm(`Approve only after independently confirming transaction ${payment.transactionId} for ${pesewasToGhc(payment.amountPesewas)} to ${payment.recipient} in the MTN merchant records.`)) return;
              setBusy(true); setError(''); setMessage('');
              try {
                await AdminService.reviewManualPayment(session.token, payment.claimId, 'approve');
                setData(await AdminService.dashboard(session.token)); setReviewMessage(`Payment for ${payment.phone} approved; Premium access is available on their installation.`);
              } catch (cause) { handleError(cause); } finally { setBusy(false); }
            }}>Approve</button>{' '}<button type="button" className="account-secondary" disabled={busy} onClick={async () => {
              setBusy(true); setError(''); setMessage('');
              try {
                await AdminService.reviewManualPayment(session.token, payment.claimId, 'reject');
                setData(await AdminService.dashboard(session.token)); setReviewMessage(`Payment claim for ${payment.phone} rejected.`);
              } catch (cause) { handleError(cause); } finally { setBusy(false); }
            }}>Reject</button></td>
          </tr>)}</tbody></table></div> : <p className="account-hint">No MTN payment claims need review.</p>}
        {reviewMessage && <p role="status" className="account-hint">{reviewMessage}</p>}
      </section>
      <section className="account-card">
        <h2>Users</h2><p className="account-hint">Active means seen in the last 24 hours. Premium shows the latest app report or verified payment, as labelled. Offline updates appear after reconnection. Counts cover apps connected to this server.</p>
        <label className="admin-search" htmlFor="admin-search">Search users<input id="admin-search" type="search" placeholder="Phone, company, email or referral code" value={search} onChange={event => setSearch(event.target.value)} /></label>
        <div className="admin-table-scroll"><table className="admin-users-table"><thead><tr><th>User</th><th>Email</th><th>Referral code</th><th>Referred by code</th><th>Premium</th><th>Days left</th><th>Expires (UTC)</th><th>Activity</th><th>Last seen (UTC)</th><th>Installations</th><th>Actions</th></tr></thead><tbody>
          {users.map(user => <tr key={user.phone}><td><strong>{user.phone}</strong><br />{user.companyName || '—'}</td><td>{user.email || '—'}</td><td>{user.referralCode || '—'}</td><td>{user.referredByCode || '—'}</td><td>{user.premium === 'ACTIVE' ? 'Valid' : user.premium === 'EXPIRED' ? 'Expired' : user.premium === 'UNKNOWN' ? 'Unknown' : 'Unpaid'}<br /><small>{user.premiumSource === 'APP_REPORTED' ? 'App reported' : user.premiumSource === 'PAYMENT_VERIFIED' ? 'Payment verified' : 'Awaiting status'}</small></td><td>{user.daysLeft}</td><td>{user.expiresAt ? new Date(user.expiresAt).toLocaleDateString(undefined, { timeZone: 'UTC' }) : '—'}</td><td>{user.active ? 'Active' : 'Inactive'}</td><td>{new Date(user.lastSeenAt).toLocaleString(undefined, { timeZone: 'UTC' })}</td><td>{user.installations}</td><td><button type="button" className="account-secondary" disabled={busy} onClick={() => setEditing({ phone: user.phone, companyName: user.companyName, email: user.email })}>Edit</button>{' '}<button type="button" className="account-secondary" disabled={busy} onClick={async () => {
            if (!window.confirm(`Permanently delete ${user.phone}, including all Premium, payment and referral records? This cannot be undone.`)) return;
            setBusy(true); setError('');
            try { await AdminService.deleteUser(session.token, user.phone); setData(await AdminService.dashboard(session.token)); setReviewMessage(`Deleted ${user.phone} and all related records.`); }
            catch (cause) { handleError(cause); } finally { setBusy(false); }
          }}>Delete</button></td></tr>)}
        </tbody></table></div>
        {!users.length && <p className="account-hint">{search ? 'No matching users.' : 'Users will appear after they sign in with the updated app and connect.'}</p>}
        {editing && <form className="account-form" onSubmit={async event => {
          event.preventDefault(); if (busy) return;
          setBusy(true); setError('');
          try { await AdminService.updateUser(session.token, editing.phone, editing.companyName, editing.email); setData(await AdminService.dashboard(session.token)); setEditing(null); setReviewMessage(`Updated ${editing.phone}.`); }
          catch (cause) { handleError(cause); } finally { setBusy(false); }
        }}><h3>Edit {editing.phone}</h3>
          <label>Company name<input value={editing.companyName} maxLength={250} disabled={busy} onChange={event => setEditing({ ...editing, companyName: event.target.value })} /></label>
          <label>Email<input type="email" value={editing.email} maxLength={250} disabled={busy} onChange={event => setEditing({ ...editing, email: event.target.value })} /></label>
          <button type="submit" className="account-primary" disabled={busy}>Save user</button>
          <button type="button" className="account-secondary" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
        </form>}
      </section>
    </>}
  </main>;
}
