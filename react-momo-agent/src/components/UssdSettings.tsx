import React, { useEffect, useState } from 'react';
import { UssdService } from '../services/UssdService';
import { USSD_NETWORKS } from '../services/ussdProfiles';
import type { UssdAction, UssdNetwork } from '../services/ussdProfiles';
import { AccessibilityDisclosureModal } from './AccessibilityDisclosureModal';

export function UssdSettings() {
  const [network, setNetwork] = useState<UssdNetwork>('MTN');
  const [action, setAction] = useState<UssdAction>('CASH_IN');
  const [profiles, setProfiles] = useState(UssdService.loadProfiles);
  const [message, setMessage] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [simLabel, setSimLabel] = useState('Not selected');
  const [choosingSim, setChoosingSim] = useState(false);
  const [showDisclosure, setShowDisclosure] = useState(false);
  useEffect(() => {
    if (!UssdService.isAndroid()) return;
    let alive = true;
    setSimLabel('Not selected');
    void UssdService.getSimPreference(network).then(result => { if (alive) setSimLabel(result.label); }).catch(() => {});
    return () => { alive = false; };
  }, [network]);
  useEffect(() => {
    if (!UssdService.isAndroid()) return;
    let alive = true;
    const refresh = () => UssdService.getStatus().then(result => { if (alive) setEnabled(result.accessibilityEnabled); }).catch(() => {});
    void refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);
  const profile = profiles[network][action];
  const update = (field: 'code' | 'menu', value: string) => setProfiles(current => ({
    ...current, [network]: { ...current[network], [action]: { ...current[network][action], [field]: value } }
  }));
  const inputStyle = { width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)', marginTop: '6px' };
  return <section style={{ background: 'var(--surface)', color: 'var(--text)', padding: '20px', borderRadius: '16px', border: '1px solid var(--border)' }}>
    <h3>Android USSD</h3>
    <p style={{ margin: '10px 0', fontSize: '13px' }}>MTN uses *171#: cash-in option 3 or cash-out option 2, option 1 for Mobile Money User, customer number twice, amount, then the last four customer-number digits as reference. Adjust prompt labels if your phone displays different wording.</p>
    <p style={{ margin: '10px 0', fontSize: '13px' }}>Set up the exact agent menu for each network and transaction. Select the matching agent SIM when Android asks. Automatic entry stops before confirmation and PIN; you enter those in the carrier prompt.</p>
    <label>Agent SIM network
      <select value={network} onChange={e => setNetwork(e.target.value as UssdNetwork)} style={inputStyle}>
        {USSD_NETWORKS.map(value => <option key={value}>{value}</option>)}
      </select>
    </label>
    <label>Transaction
      <select value={action} onChange={e => setAction(e.target.value as UssdAction)} style={inputStyle}>
        <option value="CASH_IN">Cash in</option><option value="CASH_OUT">Cash out</option>
      </select>
    </label>
    <label>Verified agent shortcode
      <input value={profile.code} onChange={e => update('code', e.target.value)} placeholder="*171# (only if correct for this network)" style={inputStyle} />
    </label>
    <label>Menu steps before final confirmation / PIN
      <textarea value={profile.menu} onChange={e => update('menu', e.target.value)} rows={6}
        placeholder={'Cash In => 3\nMobile Money User => 1\nMobile Number => {{phone}}\nRe-enter => {{phoneConfirm}}\nAmount => {{amount}}\nReference => {{reference}}'} style={inputStyle} />
    </label>
    <p style={{ fontSize: '13px', margin: '10px 0' }}>One step per line: expected prompt text =&gt; menu option, {'{{phone}}'}, {'{{phoneConfirm}}'} (repeat the same number), {'{{amount}}'}, or {'{{reference}}'} (last four number digits). Final transaction confirmation and PIN stay manual. Never put a PIN in these settings.</p>
    <button onClick={() => {
      try { UssdService.saveProfile(network, action, profile); setMessage(`${network} ${action === 'CASH_IN' ? 'cash-in' : 'cash-out'} settings saved.`); }
      catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save settings.'); }
    }} style={{ ...inputStyle, background: '#0a2540', color: '#fff' }}>Save USSD settings</button>
    {UssdService.isAndroid() ? <>
      <p style={{ fontSize: '13px', margin: '10px 0' }}>{network} agent SIM: <b>{simLabel}</b>. Choose it on the first transaction; the app remembers it for this network.</p>
      <button style={inputStyle} disabled={choosingSim} onClick={async () => {
        setChoosingSim(true);
        try { const selection = await UssdService.chooseSim(network); setSimLabel(selection.label); setMessage(`${network} agent SIM saved.`); }
        catch (error) { setMessage(error instanceof Error ? error.message : 'Could not choose SIM.'); }
        finally { setChoosingSim(false); }
      }}>{choosingSim ? 'Choosing SIM…' : 'Choose / change agent SIM'}</button>
      <p style={{ fontSize: '13px', margin: '10px 0' }}>USSD assistance: {enabled ? 'enabled — starts automatically with each transaction' : 'enable once in Android settings'}. It enters the number, amount and reference, then recognizes clear carrier results for automatic recording. PIN fields and screen contents are never saved.</p>
      <button style={inputStyle} onClick={() => setShowDisclosure(true)}>Open Android Accessibility settings</button>
    </> : <p style={{ fontSize: '13px', margin: '10px 0' }}>USSD automation runs in the installed Android app. It is unavailable in the browser and on iPhone.</p>}
    {message && <p role="status" style={{ marginTop: '10px' }}>{message}</p>}
    <AccessibilityDisclosureModal
      isOpen={showDisclosure}
      onDecline={() => setShowDisclosure(false)}
      onAccept={() => {
        setShowDisclosure(false);
        UssdService.openSettings().catch(error => setMessage(error instanceof Error ? error.message : String(error)));
      }}
    />
  </section>;
}
