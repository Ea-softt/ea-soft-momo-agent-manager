import { useState, type Ref } from 'react';
import { Check } from 'lucide-react';
import { customerSuggestions, normalizeCustomerNumber } from '../utils/customerNumbers';
import { playConfirmationSound } from '../utils/confirmationSound';

export function CustomerNumberInput({ value, numbers, customerNames, onChange, onSelect, onRemember, onClear, inputRef, autoFocus = false, label = 'Customer Phone Number' }: {
  value: string; numbers: string[]; customerNames?: Record<string, string>; onChange: (phone: string) => void;
  onSelect: () => void; onRemember: (phone: string) => void;
  label?: string;
  onClear?: () => void;
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [inputError, setInputError] = useState('');
  const suggestions = customerSuggestions(numbers, value);
  const visible = open && suggestions.length > 0;
  const valid = /^0[0-9]{9}$/.test(value) && !inputError;
  const changePhone = (phone: string) => {
    onChange(phone);
    if (phone !== value && /^0[0-9]{9}$/.test(phone)) {
      void playConfirmationSound();
      onRemember(phone);
      setOpen(false); setHighlight(-1); setInputError(''); onSelect();
    }
  };
  const select = (phone: string) => {
    changePhone(phone); setOpen(false); setHighlight(-1); setInputError('');
    if (phone === value) { onRemember(phone); onSelect(); }
  };
  return <div style={{ marginBottom: '14px' }} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setOpen(false); onRemember(value); }
  }}>
    <label htmlFor="customer-phone" style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '4px' }}>{label}</label>
    <div style={{ position: 'relative' }}>
    <input ref={inputRef} autoFocus={autoFocus} id="customer-phone" className={valid ? 'customer-phone-valid' : undefined} type="tel" inputMode="numeric" autoComplete="off" placeholder="0241234567"
      maxLength={10} minLength={10} pattern="0[0-9]{9}" required aria-describedby="customer-phone-hint"
      value={value} role="combobox" aria-autocomplete="list" aria-expanded={visible} aria-controls="saved-customer-numbers"
      aria-activedescendant={visible && highlight >= 0 ? `saved-phone-${suggestions[highlight]}` : undefined}
      onFocus={() => { setOpen(true); setHighlight(-1); }}
      onChange={event => {
        const digits = event.target.value.replace(/[^0-9]/g, '');
        setInputError(''); setOpen(!/^0[0-9]{9}$/.test(digits)); setHighlight(-1);
        if (digits.length <= 10) changePhone(digits);
      }}
      onPaste={event => {
        event.preventDefault();
        const pasted = event.clipboardData.getData('text').trim();
        const normalized = normalizeCustomerNumber(pasted);
        if (normalized) {
          setInputError(''); setHighlight(-1); changePhone(normalized); setOpen(false);
        } else {
          setInputError('Paste a complete 10-digit customer number, starting with 0.');
        }
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') { setOpen(false); setHighlight(-1); }
        if (event.key === 'ArrowDown' && suggestions.length) { event.preventDefault(); setOpen(true); setHighlight(index => Math.min(index + 1, suggestions.length - 1)); }
        if (event.key === 'ArrowUp' && visible) { event.preventDefault(); setHighlight(index => Math.max(0, index - 1)); }
        if (event.key === 'Enter' && visible && highlight >= 0) { event.preventDefault(); select(suggestions[highlight]); }
      }}
      style={{ width: '100%', padding: '10px', borderRadius: '10px', border: `1px solid ${valid ? '#86efac' : 'var(--border)'}`, boxShadow: valid ? '0 0 0 1px #86efac' : undefined, fontSize: '16px' }} />
      {valid && <span role="img" aria-label="Valid 10-digit phone number" style={{ position: 'absolute', top: '-7px', right: '8px', width: '20px', height: '20px', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '50%', background: '#86efac', color: '#14532d', pointerEvents: 'none' }}>
        <Check size={14} strokeWidth={3} aria-hidden="true" />
      </span>}
    </div>
    <p style={{ marginTop: '6px', fontSize: '12px', color: 'var(--muted)' }}>
      <span id="customer-phone-hint" style={{ color: inputError ? 'var(--danger)' : 'var(--muted)' }}>{inputError || '10 digits, starting with 0.'}</span>
      {onClear && <button type="button" onClick={() => {
        setOpen(false); setHighlight(-1); setInputError(''); onClear();
      }} style={{ marginLeft: '6px', padding: '2px 6px', fontSize: 'inherit', border: '1px solid var(--danger)', borderRadius: '5px', background: 'var(--danger-soft)', color: 'var(--danger)', cursor: 'pointer' }}>Clear form</button>}
    </p>
    {visible && <>
      <p style={{ margin: '6px 0 4px', fontSize: '12px', color: 'var(--muted)' }}>Saved customers — select a number</p>
      <ul id="saved-customer-numbers" role="listbox" aria-label="Saved customer numbers" style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: '132px', overflowY: 'auto', border: '1px solid var(--border)', borderRadius: '8px' }}>



        {suggestions.map((phone, index) => {
          const name = customerNames?.[phone];
          return <li key={phone} role="presentation">
            <button id={`saved-phone-${phone}`} type="button" role="option" aria-selected={highlight === index}
              onMouseDown={event => event.preventDefault()} onClick={() => select(phone)}
              style={{ width: '100%', padding: '10px', textAlign: 'left', color: 'var(--heading)', background: highlight === index ? 'var(--selected-soft)' : 'var(--surface)', border: 'none', cursor: 'pointer', fontSize: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <span>{phone}</span>
              {name && <span style={{ fontSize: '13px', color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>}
            </button>
          </li>;
        })}

      </ul>
    </>}
  </div>;
}
