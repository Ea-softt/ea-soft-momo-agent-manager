import { forwardRef, useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { playConfirmationSound } from '../utils/confirmationSound';

const validAmount = (value: string) => /^[0-9]{1,9}(?:\.[0-9]{1,2})?$/.test(value) && Number(value) > 0;

export const TransactionAmountInput = forwardRef<HTMLInputElement, { value: string; phoneConfirmed: boolean; onChange: (value: string) => void }>(function TransactionAmountInput({ value, phoneConfirmed, onChange }, ref) {
  const [focused, setFocused] = useState(false);
  const valid = validAmount(value);
  const attention = (focused || phoneConfirmed) && !valid;
  useEffect(() => {
    if (!focused || valid) return;
    const alert = () => { if (document.visibilityState !== 'hidden') void playConfirmationSound('attention'); };
    const first = window.setTimeout(alert, 800);
    const reminder = window.setInterval(alert, 3000);
    return () => { window.clearTimeout(first); window.clearInterval(reminder); };
  }, [focused, valid]);
  const border = valid ? '#86efac' : attention ? '#fca5a5' : 'var(--border)';
  return <div style={{ marginBottom: '14px' }}>
    <label htmlFor="transaction-amount" style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '4px' }}>Amount (GH₵)</label>
    <div style={{ position: 'relative' }}>
      <input ref={ref} id="transaction-amount" className={valid ? 'transaction-amount-valid' : attention ? 'transaction-amount-attention' : undefined}
        inputMode="decimal" type="number" min="0.01" step="0.01" required placeholder="0.00" value={value}
        aria-invalid={attention || undefined} aria-describedby={attention ? 'transaction-amount-hint' : undefined}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onChange={event => {
          const next = event.target.value;
          onChange(next);
          if (!valid && validAmount(next)) void playConfirmationSound();
        }}
        style={{ width: '100%', padding: '10px', borderRadius: '10px', border: `1px solid ${border}`, boxShadow: valid || attention ? `0 0 0 1px ${border}` : undefined,
          background: valid ? 'var(--success-soft)' : attention ? 'var(--danger-soft)' : 'var(--surface)', fontSize: '20px', fontWeight: 'bold' }} />
      {valid && <span role="img" aria-label="Valid amount" style={{ position: 'absolute', top: '-7px', right: '8px', width: '20px', height: '20px', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '50%', background: '#86efac', color: '#14532d', pointerEvents: 'none' }}>
        <Check size={14} strokeWidth={3} aria-hidden="true" />
      </span>}
    </div>
    {attention && <p id="transaction-amount-hint" style={{ marginTop: '6px', fontSize: '12px', color: 'var(--danger)' }}>Enter an amount greater than 0.</p>}
  </div>;
});
