import { useState } from 'react';
import type { AgentProfile } from '../types';
import { validateAgentProfile } from '../utils/agentProfile';

export function AgentProfileForm({ initial, onSave, firstUse = false }: {
  initial: AgentProfile; onSave: (profile: AgentProfile) => Promise<void>; firstUse?: boolean;
}) {
  const [profile, setProfile] = useState<AgentProfile>({
    agentName: initial.agentName, companyName: initial.companyName, storeName: initial.storeName,
    agentPhone: initial.agentPhone, agentId: initial.agentId, companyAddress: initial.companyAddress, email: initial.email
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const fields: { key: keyof AgentProfile; label: string; type?: string; required?: boolean; autoComplete?: string }[] = [
    { key: 'agentName', label: 'Agent full name', required: true, autoComplete: 'name' },
    { key: 'companyName', label: 'Company name', required: true, autoComplete: 'organization' },
    { key: 'storeName', label: 'Shop / branch name', required: true },
    { key: 'agentPhone', label: 'Agent contact number', type: 'tel', required: true, autoComplete: 'tel' },
    { key: 'agentId', label: 'Agent / merchant ID (optional)' },
    { key: 'companyAddress', label: 'Company / shop address (optional)', autoComplete: 'street-address' },
    { key: 'email', label: 'Email address (optional)', type: 'email', autoComplete: 'email' }
  ];
  return <section className="account-card">
    <h2>Agent & company information</h2>
    <p className="account-hint">{firstUse ? 'Complete your details to start using the app.' : 'Your contact and company details appear with your agent profile.'}</p>
    <form className="account-form" onSubmit={async event => {
      event.preventDefault(); if (busy) return;
      setError(''); setSaved(false); setBusy(true);
      try { await onSave(validateAgentProfile(profile)); setSaved(true); }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save agent details.'); }
      finally { setBusy(false); }
    }}>
      {fields.map(field => <label key={field.key} htmlFor={`agent-${field.key}`}>
        {field.label}
        <input id={`agent-${field.key}`} type={field.type || 'text'} required={field.required}
          autoComplete={field.autoComplete} maxLength={250} value={profile[field.key]} disabled={busy}
          onChange={event => { setProfile({ ...profile, [field.key]: event.target.value }); setSaved(false); }} />
      </label>)}
      {error && <p role="alert" className="account-error">{error}</p>}
      {saved && !firstUse && <p role="status" className="account-hint">Agent details saved.</p>}
      <button type="submit" className="account-primary" disabled={busy}>{busy ? 'Saving…' : firstUse ? 'Save & continue' : 'Save agent information'}</button>
    </form>
  </section>;
}
