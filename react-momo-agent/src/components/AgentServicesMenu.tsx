import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { Menu, Send, Smartphone, Wallet, Coins, ReceiptText, X } from 'lucide-react';
import { UssdService, USSD_STATUS_MESSAGES } from '../services/UssdService';
import type { UssdStatus } from '../services/UssdService';
import { CustomerNumberInput } from './CustomerNumberInput';
import { db } from '../database/database';
import { USSD_NETWORKS } from '../services/ussdProfiles';
import { usePremiumActive } from '../services/PremiumContext';
import type { UssdNetwork } from '../services/ussdProfiles';

const services = [
  { label: 'Pay To Agent', action: 'PAY_TO_AGENT', icon: Send },
  { label: 'Airtime', action: 'AIRTIME', icon: Smartphone },
  { label: 'Balance', action: 'BALANCE', icon: Wallet },
  { label: 'Cash In Commission', action: 'CASH_IN_COMMISSION', icon: Coins },
  { label: 'Cash Out Commission', action: 'CASH_OUT_COMMISSION', icon: Coins },
  { label: 'Small Statement', action: 'SMALL_STATEMENT', icon: ReceiptText }
] as const;

const savedCodesKey = 'momo_agent_service_codes';
function codeFor(network: UssdNetwork) {
  try {
    const saved = JSON.parse(localStorage.getItem(savedCodesKey) || '{}');
    if (typeof saved[network] === 'string' && /^\*[0-9]{2,8}#$/.test(saved[network])) return saved[network];
  } catch { /* Use the verified transaction setup instead. */ }
  const profiles = UssdService.loadProfiles()[network];
  return profiles.CASH_IN.code || profiles.CASH_OUT.code || '';
}

export interface AgentServicesMenuHandle {
  openAirtime: (phone: string, amount: string, network: UssdNetwork) => void;
}

export const AgentServicesMenu = forwardRef<AgentServicesMenuHandle, {
  transactionPending: boolean; defaultNetwork?: string;
  navigation?: ReactNode;
  onStartFinancial: (action: 'PAY_TO_AGENT' | 'AIRTIME', network: UssdNetwork, phone: string, amount: string) => Promise<void>;
}>(function AgentServicesMenu({ transactionPending, defaultNetwork = 'MTN', onStartFinancial, navigation }, ref) {
  const premiumActive = usePremiumActive();
  const initialNetwork = USSD_NETWORKS.includes(defaultNetwork as UssdNetwork) ? defaultNetwork as UssdNetwork : 'MTN';
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [network, setNetwork] = useState<UssdNetwork>(initialNetwork);
  const [code, setCode] = useState(() => codeFor(initialNetwork));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [launched, setLaunched] = useState(false);
  const [phone, setPhone] = useState('');
  const [amount, setAmount] = useState('');
  const [serviceStatus, setServiceStatus] = useState<UssdStatus>('idle');
  const action = services.find(service => service.label === selected)?.action;
  const automatic = network === 'MTN';
  const needsDetails = automatic && (action === 'PAY_TO_AGENT' || action === 'AIRTIME');
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const amountField = useRef<HTMLInputElement>(null);
  const autoStarted = useRef('');
  useImperativeHandle(ref, () => ({
    openAirtime: (customerPhone, customerAmount, customerNetwork) => {
      if (!premiumActive || transactionPending || busy || selected) return;
      setNetwork(customerNetwork); setCode(codeFor(customerNetwork));
      setSelected('Airtime'); setOpen(false); setError(''); setLaunched(false);
      setPhone(customerPhone); setAmount(customerAmount); setServiceStatus('idle');
      autoStarted.current = '';
    }
  }));
  useEffect(() => {
    if (premiumActive && selected && automatic && action && !needsDetails && !transactionPending && UssdService.isAndroid() && autoStarted.current !== action) {
      autoStarted.current = action;
      form.current?.requestSubmit();
    }
  }, [premiumActive, selected, automatic, action, needsDetails, transactionPending]);
  useEffect(() => {
    if (!open && !selected) return;
    const outside = (event: PointerEvent) => {
      if (open && !container.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) { void close(); }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open, selected, busy, launched, network]);
  useEffect(() => { if (open) firstItem.current?.focus(); }, [open]);
  useEffect(() => { if (selected) closeButton.current?.focus(); }, [selected]);
  useEffect(() => {
    if (!launched || !selected || !automatic) return;
    let alive = true;
    const receive = (snapshot: Awaited<ReturnType<typeof UssdService.getStatus>>) => {
      if (alive && snapshot.serviceAction === action) setServiceStatus(snapshot.status);
    };
    const listener = UssdService.onStatus(receive).catch(() => null);
    const refresh = () => UssdService.getStatus().then(receive).catch(() => { if (alive) setServiceStatus('needs_attention'); });
    void refresh();
    const timer = window.setInterval(refresh, 400);
    return () => { alive = false; window.clearInterval(timer); void listener.then(handle => handle?.remove()).catch(() => {}); };
  }, [launched, selected, automatic, action]);
  const close = async () => {
    if (busy) return;
    if (launched && automatic) {
      setBusy(true);
      try {
        const snapshot = await UssdService.getStatus();
        if (snapshot.serviceAction === action) await UssdService.stop();
      } catch { setError('Could not stop assistance. Close the carrier session on your phone and try again.'); setBusy(false); return; }
      setBusy(false);
    }
    setOpen(false); setSelected(null); setLaunched(false); trigger.current?.focus();
  };
  return <>
    <div className="agent-services-menu" ref={container} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
    }}>
      <button ref={trigger} type="button" className="agent-menu-trigger" aria-label="Open agent services"
        aria-expanded={open} aria-controls="agent-service-options" onClick={() => setOpen(!open)}>
        <Menu size={22} aria-hidden="true" />
      </button>
      {open && <nav id="agent-service-options" className="agent-service-options" aria-label="Agent services">
        {services.map((service, index) => <button key={service.label} ref={index === 0 ? firstItem : undefined}
          type="button" disabled={!premiumActive || transactionPending} onClick={() => {
            setSelected(service.label); setOpen(false); setError(''); setLaunched(false);
            setPhone(''); setAmount(''); setServiceStatus('idle');
            autoStarted.current = '';
            setCode(codeFor(network));
          }}><service.icon size={19} aria-hidden="true" /><span>{service.label}</span></button>)}
        {!premiumActive && <p className="account-hint">Pay for Premium to unlock these services.</p>}
        {transactionPending && <p className="account-hint">Finish the current transaction first.</p>}
        {navigation && <div className="agent-menu-navigation" onClick={() => setOpen(false)}>{navigation}</div>}
      </nav>}
    </div>
    {selected && <div className="agent-service-overlay" onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <section className="account-card agent-service-dialog" role="dialog" aria-modal="true" aria-labelledby="agent-service-title"
        onKeyDown={event => {
          if (event.key !== 'Tab') return;
          const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)')];
          const first = focusable[0], last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }}>
        <div className="agent-service-heading">
          <h2 id="agent-service-title">{selected}</h2>
          <button ref={closeButton} type="button" className="agent-menu-trigger" aria-label="Close agent service" disabled={busy} onClick={close}><X size={22} /></button>
        </div>
        <p className="account-hint">{automatic ? 'The app enters the MTN steps automatically. Enter your PIN on the phone when prompted.' : `Open your agent USSD menu and choose ${selected}. Follow the carrier prompts.`}</p>
        <form ref={form} className="account-form" onSubmit={async event => {
          event.preventDefault(); if (!premiumActive || busy || transactionPending) return;
          setBusy(true); setError(''); setLaunched(false);
          try {
            if (automatic && action) {
              if (needsDetails && (!/^0[0-9]{9}$/.test(phone) || !/^[0-9]{1,9}(?:\.[0-9]{1,2})?$/.test(amount) || Number(amount) <= 0)) {
                throw new Error('Enter a 10-digit phone number starting with 0 and an amount greater than 0, with at most two decimal places.');
              }
              const status = await UssdService.getStatus();
              if (action !== 'AIRTIME' && !status.accessibilityEnabled) {
                await UssdService.openSettings();
                throw new Error('Enable USSD assistance once in Android settings, then return and start the service.');
              }
              if (action === 'PAY_TO_AGENT' || action === 'AIRTIME') {
                await onStartFinancial(action, network, phone, amount);
                setSelected(null); setOpen(false);
                return;
              }
              const started = await UssdService.startAgentService(action, network, needsDetails ? phone : undefined, needsDetails ? amount : undefined);
              setServiceStatus(started.status);
            } else {
              if (!/^\*[0-9]{2,8}#$/.test(code.trim())) throw new Error('Enter the verified root agent shortcode, including #.');
              await UssdService.openAgentMenu(network, code.trim());
            }
            try { if (!automatic) {
              const saved = JSON.parse(localStorage.getItem(savedCodesKey) || '{}');
              localStorage.setItem(savedCodesKey, JSON.stringify({ ...saved, [network]: code.trim() }));
            }
            } catch { /* A storage failure must not relaunch the carrier session. */ }
            setLaunched(true);
          } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not open the agent menu.'); }
          finally { setBusy(false); }
        }}>
          <label htmlFor="service-network">Agent SIM network
            <select id="service-network" value={network} disabled={busy || launched} onChange={event => {
              const next = event.target.value as UssdNetwork; setNetwork(next); setCode(codeFor(next)); setError(''); setLaunched(false);
            }}>{USSD_NETWORKS.map(item => <option key={item}>{item}</option>)}</select>
          </label>
          {!automatic && <label htmlFor="service-code">Verified agent shortcode
            <input id="service-code" value={code} disabled={busy} required maxLength={10} placeholder="Enter your verified agent shortcode"
              onChange={event => { setCode(event.target.value); setLaunched(false); }} />
          </label>}
          {needsDetails && !launched && <>
            <CustomerNumberInput label={action === 'PAY_TO_AGENT' ? 'Agent phone number' : 'Airtime recipient number'}
              value={phone} numbers={db.getSavedCustomerNumbers()} onChange={setPhone} onSelect={() => amountField.current?.focus()}
              onRemember={() => {}} />
            <label htmlFor="service-amount">Amount (GH₵)
              <input ref={amountField} id="service-amount" type="number" inputMode="decimal" min="0.01" step="0.01" required value={amount}
                disabled={busy} onChange={event => setAmount(event.target.value)} />
            </label>
          </>}
          {needsDetails && launched && <p className="account-hint">Number: {phone} · Amount: GH₵ {amount}</p>}
          <p className="account-hint">The app uses your saved agent SIM choice, or asks you to choose it the first time.</p>
          {error && <p role="alert" className="account-error">{error}</p>}
          {launched && <p role="status" className="account-hint">{automatic ? USSD_STATUS_MESSAGES[serviceStatus] : `Agent menu opened. Complete ${selected} in the carrier prompt.`}</p>}
          <button type="submit" className="account-primary" disabled={!premiumActive || busy || transactionPending || launched || !UssdService.isAndroid()}>
            {busy ? 'Starting…' : launched ? 'Service started' : automatic ? `Start ${selected}` : 'Open agent USSD menu'}
          </button>
          {!UssdService.isAndroid() && <p className="account-hint">Open this service in the installed Android app.</p>}
        </form>
      </section>
    </div>}
  </>;
});
