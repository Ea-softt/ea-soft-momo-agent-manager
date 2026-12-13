import React, { useEffect, useState } from 'react';
import type { MomoDatabaseManager } from '../database/database';
import { SmsService } from '../services/SmsService';
import type { SmsPermissionStatus } from '../services/SmsService';
import { AccessibilityDisclosureModal } from './AccessibilityDisclosureModal';

interface SmsAutoDetectSettingsProps {
  db: MomoDatabaseManager;
  onTransactionsSynced: () => void;
  customerPhone: string;
  onAutoDetectChanged?: (enabled: boolean) => void;
}

export function SmsAutoDetectSettings({ db, onTransactionsSynced, customerPhone, onAutoDetectChanged }: SmsAutoDetectSettingsProps) {
  const [autoDetect, setAutoDetect] = useState(SmsService.isAutoDetectEnabled);
  const [perms, setPerms] = useState<SmsPermissionStatus>({
    smsGranted: false,
    phoneGranted: false,
    phoneAndSmsGranted: false,
    overlayGranted: false,
    accessibilityEnabled: false
  });
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [showAccessibilityDisclosure, setShowAccessibilityDisclosure] = useState(false);

  useEffect(() => {
    if (!SmsService.isAndroid()) return;
    let alive = true;
    const refresh = () => {
      void SmsService.getPermissionStatus()
        .then(next => { if (alive) setPerms(next); })
        .catch(() => {});
    };
    refresh();
    const timer = window.setInterval(refresh, 2500);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);

  const rowStyle: React.CSSProperties = {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
    padding: '12px',
    borderRadius: '10px',
    border: '1px solid var(--border)',
    marginTop: '10px'
  };

  const badgeStyle = (ok: boolean, optional = false): React.CSSProperties => ({
    display: 'inline-block',
    fontSize: '11px',
    fontWeight: 600,
    padding: '2px 8px',
    borderRadius: '999px',
    marginLeft: '8px',
    background: ok ? '#dcfce7' : optional ? '#fef3c7' : '#fee2e2',
    color: ok ? '#166534' : optional ? '#92400e' : '#991b1b'
  });

  const btnStyle: React.CSSProperties = {
    padding: '8px 12px',
    borderRadius: '8px',
    border: '1px solid var(--border)',
    background: 'var(--surface)',
    color: 'var(--text)',
    fontSize: '12px',
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap'
  };

  return (
    <section className="account-card">
      <h3 style={{ fontSize: '16px', fontWeight: 'bold', marginBottom: '6px' }}>
        Automatic SMS Transaction Detection
      </h3>
      <p className="account-hint">
        Automatically detects incoming MobileMoney confirmation SMS messages and saves them to SQLite without manual entry.
      </p>

      <div style={{ marginTop: '10px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <button
          type="button"
          role="switch"
          aria-checked={autoDetect}
          className="account-secondary"
          onClick={() => {
            const next = !autoDetect;
            setAutoDetect(next);
            SmsService.setAutoDetectEnabled(next);
            onAutoDetectChanged?.(next);
            setStatusMessage(next ? 'Background SMS auto-detection enabled.' : 'Background SMS auto-detection paused.');
          }}
        >
          {autoDetect ? '✅ Auto-detect SMS: ON' : '⏸️ Auto-detect SMS: OFF'}
        </button>

        {SmsService.isAndroid() && (
          <button
            type="button"
            className="account-secondary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setStatusMessage('');
              try {
                const res = await SmsService.scanRecentSms(db, 50, customerPhone);
                if (res.saved.length > 0) {
                  onTransactionsSynced();
                  setStatusMessage(`Imported ${res.saved.length} MoMo transaction(s) from recent SMS (${res.duplicates} already recorded).`);
                } else {
                  setStatusMessage(`No new MoMo transactions found in recent SMS (${res.duplicates} already recorded).`);
                }
              } catch (err) {
                setStatusMessage(err instanceof Error ? err.message : 'Could not scan SMS inbox.');
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Scanning SMS…' : '📥 Scan recent SMS'}
          </button>
        )}
      </div>

      {SmsService.isAndroid() ? (
        <div style={{ marginTop: '12px' }}>
          <div style={rowStyle}>
            <div>
              <div style={{ fontWeight: 600, fontSize: '14px' }}>
                Phone &amp; SMS
                <span style={badgeStyle(perms.phoneAndSmsGranted)}>
                  {perms.phoneAndSmsGranted ? 'Granted' : 'Required'}
                </span>
              </div>
              <div style={{ fontSize: '12px', opacity: 0.8, marginTop: '2px' }}>
                Allows the app to receive and read SMS messages, subject to Android permission restrictions.
              </div>
            </div>
            <button
              type="button"
              style={btnStyle}
              onClick={async () => {
                try {
                  const next = await SmsService.requestPhoneAndSmsPermissions();
                  setPerms(next);
                  setStatusMessage(next.phoneAndSmsGranted ? 'Phone & SMS permissions granted.' : 'Please allow Phone & SMS permissions to auto-detect transactions.');
                } catch (err) {
                  setStatusMessage(err instanceof Error ? err.message : 'Could not request permissions.');
                }
              }}
            >
              {perms.phoneAndSmsGranted ? 'Granted' : 'Grant'}
            </button>
          </div>

          <div style={rowStyle}>
            <div>
              <div style={{ fontWeight: 600, fontSize: '14px' }}>
                Draw Over Apps
                <span style={badgeStyle(perms.overlayGranted, true)}>
                  {perms.overlayGranted ? 'Granted' : 'Optional'}
                </span>
              </div>
              <div style={{ fontSize: '12px', opacity: 0.8, marginTop: '2px' }}>
                Allows your app to display a confirmation or PIN interface over a USSD session.
              </div>
            </div>
            <button
              type="button"
              style={btnStyle}
              onClick={() => SmsService.openOverlaySettings().catch(err => setStatusMessage(err.message))}
            >
              {perms.overlayGranted ? 'Manage' : 'Enable'}
            </button>
          </div>

          <div style={rowStyle}>
            <div>
              <div style={{ fontWeight: 600, fontSize: '14px' }}>
                Accessibility Service
                <span style={badgeStyle(perms.accessibilityEnabled)}>
                  {perms.accessibilityEnabled ? 'Enabled' : 'Required for USSD'}
                </span>
              </div>
              <div style={{ fontSize: '12px', opacity: 0.8, marginTop: '2px' }}>
                Reads USSD dialog text and can interact with the USSD interface, subject to Android restrictions.
              </div>
            </div>
            <button
              type="button"
              style={btnStyle}
              onClick={() => setShowAccessibilityDisclosure(true)}
            >
              {perms.accessibilityEnabled ? 'Manage' : 'Enable'}
            </button>
          </div>
        </div>
      ) : (
        <p className="account-hint" style={{ marginTop: '10px' }}>
          Android SMS permissions (Phone &amp; SMS, Draw Over Apps, Accessibility Service) are active in the installed Android app.
        </p>
      )}

      {statusMessage && (
        <p role="status" style={{ fontSize: '13px', marginTop: '10px', fontWeight: 500 }}>
          {statusMessage}
        </p>
      )}

      <AccessibilityDisclosureModal
        isOpen={showAccessibilityDisclosure}
        onDecline={() => setShowAccessibilityDisclosure(false)}
        onAccept={() => {
          setShowAccessibilityDisclosure(false);
          SmsService.openAccessibilitySettings().catch(err => setStatusMessage(err instanceof Error ? err.message : String(err)));
        }}
      />
    </section>
  );
}
