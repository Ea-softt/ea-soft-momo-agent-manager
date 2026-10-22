import { useEffect, useState } from 'react';
import { AdminService, AdminApiError, type AdminSession, type AdminDashboardData } from '../services/AdminService';
import { pesewasToGhc, ghcInputToPesewas } from '../utils/currency';

export function AdminDashboard({ session, onSignOut }: { session: AdminSession; onSignOut: () => void }) {
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [price, setPrice] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [reviewMessage, setReviewMessage] = useState('');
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
  const users = data?.users.filter(user => `${user.phone} ${user.companyName} ${user.email || ''}`.toLowerCase().includes(search.toLowerCase())) || [];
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
        <label className="admin-search" htmlFor="admin-search">Search users<input id="admin-search" type="search" placeholder="Phone, company or email" value={search} onChange={event => setSearch(event.target.value)} /></label>
        <div className="admin-table-scroll"><table className="admin-users-table"><thead><tr><th>User</th><th>Email</th><th>Premium</th><th>Expires (UTC)</th><th>Activity</th><th>Last seen (UTC)</th><th>Installations</th></tr></thead><tbody>
          {users.map(user => <tr key={user.phone}><td><strong>{user.phone}</strong><br />{user.companyName || '—'}</td><td>{user.email || '—'}</td><td>{user.premium === 'ACTIVE' ? 'Valid' : user.premium === 'EXPIRED' ? 'Expired' : user.premium === 'UNKNOWN' ? 'Unknown' : 'Unpaid'}<br /><small>{user.premiumSource === 'APP_REPORTED' ? 'App reported' : user.premiumSource === 'PAYMENT_VERIFIED' ? 'Payment verified' : 'Awaiting status'}</small></td><td>{user.expiresAt ? new Date(user.expiresAt).toLocaleDateString(undefined, { timeZone: 'UTC' }) : '—'}</td><td>{user.active ? 'Active' : 'Inactive'}</td><td>{new Date(user.lastSeenAt).toLocaleString(undefined, { timeZone: 'UTC' })}</td><td>{user.installations}</td></tr>)}
        </tbody></table></div>
        {!users.length && <p className="account-hint">{search ? 'No matching users.' : 'Users will appear after they sign in with the updated app and connect.'}</p>}
      </section>
    </>}
  </main>;
}
