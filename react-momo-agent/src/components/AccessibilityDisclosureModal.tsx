import React, { useEffect } from 'react';
import { ShieldCheck } from 'lucide-react';

export interface AccessibilityDisclosureModalProps {
  isOpen: boolean;
  onAccept: () => void;
  onDecline: () => void;
}

export function AccessibilityDisclosureModal({
  isOpen,
  onAccept,
  onDecline,
}: AccessibilityDisclosureModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onDecline();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onDecline]);

  if (!isOpen) return null;

  return (
    <div
      className="modal-backdrop"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.65)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 99999,
        padding: '16px',
        boxSizing: 'border-box',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onDecline();
        }
      }}
    >
      <div
        className="account-card"
        style={{
          maxWidth: '520px',
          width: '100%',
          maxHeight: '85vh',
          overflowY: 'auto',
          borderRadius: '16px',
          padding: '24px',
          backgroundColor: 'var(--surface, #ffffff)',
          color: 'var(--text, #111827)',
          boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.3)',
          boxSizing: 'border-box',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            marginBottom: '16px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '40px',
              height: '40px',
              borderRadius: '10px',
              backgroundColor: 'rgba(10, 37, 64, 0.1)',
              color: 'var(--primary, #0a2540)',
              flexShrink: 0,
            }}
          >
            <ShieldCheck size={24} aria-hidden="true" />
          </div>
          <h2 style={{ fontSize: '20px', fontWeight: 700, margin: 0, color: 'var(--text)' }}>
            Accessibility Service Disclosure
          </h2>
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            fontSize: '14px',
            lineHeight: '1.6',
            color: 'var(--text)',
            marginBottom: '24px',
          }}
        >
          <p style={{ margin: 0 }}>
            <strong>MoMo Agent Manager</strong> uses the <strong>AccessibilityService API</strong> to automatically capture Mobile Money USSD confirmation popups and transaction dialogs on-screen.
          </p>
          <p style={{ margin: 0 }}>
            <strong>Data Accessed:</strong> The service monitors on-screen window state changes and reads Mobile Money USSD confirmation popups and dialog text (specifically transaction amounts, customer numbers, reference IDs, and updated balances).
          </p>
          <p style={{ margin: 0 }}>
            <strong>How &amp; Why Used:</strong> This data is accessed solely to automatically parse and log cash-in, cash-out, and transfer records into your local offline SQLite ledger without requiring manual typing.
          </p>
          <p style={{ margin: 0 }}>
            <strong>Data Storage &amp; Privacy:</strong> All reading and parsing occur strictly on-device in your local offline SQLite database. No screen content, personal data, or financial records are collected off-device, transmitted to external servers, or shared with third parties.
          </p>
          <p style={{ margin: 0, color: 'var(--muted, #6b7280)', fontSize: '13px' }}>
            <strong>User Control:</strong> You can enable or disable this service at any time in Android's Accessibility Settings.
          </p>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '12px',
          }}
        >
          <button
            type="button"
            className="account-secondary"
            style={{
              padding: '12px',
              fontSize: '14px',
              fontWeight: 600,
              borderRadius: '8px',
              border: '1px solid var(--border, #d1d5db)',
              background: 'transparent',
              color: 'var(--text)',
              cursor: 'pointer',
            }}
            onClick={onDecline}
          >
            Decline
          </button>
          <button
            type="button"
            className="account-primary"
            style={{
              padding: '12px',
              fontSize: '14px',
              fontWeight: 600,
              borderRadius: '8px',
              border: 'none',
              background: 'var(--primary, #0a2540)',
              color: '#ffffff',
              cursor: 'pointer',
            }}
            onClick={onAccept}
          >
            Accept
          </button>
        </div>
      </div>
    </div>
  );
}
