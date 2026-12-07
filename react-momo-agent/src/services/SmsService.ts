import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import type { MomoDatabaseManager } from '../database/database';
import { pesewasToGhc } from '../utils/currency.ts';
import { normalizeCustomerNumber } from '../utils/customerNumbers.ts';
import { isMobileMoneySender, isPremiumRecipientPaymentSms, parseMomoSms } from './smsParsers.ts';
import type { ParsedMomoSms } from './smsParsers.ts';
import type { PendingTransaction } from './pendingTransaction.ts';

export interface SmsPermissionStatus {
  smsGranted: boolean;
  phoneGranted: boolean;
  phoneAndSmsGranted: boolean;
  overlayGranted: boolean;
  accessibilityEnabled: boolean;
}

export interface RawSmsMessage {
  id: string;
  sender: string;
  body: string;
  receivedAtMs: number;
}

interface AgentSmsPlugin {
  getPermissionStatus(): Promise<SmsPermissionStatus>;
  requestPhoneAndSmsPermissions(): Promise<SmsPermissionStatus>;
  openOverlaySettings(): Promise<void>;
  openAccessibilitySettings(): Promise<void>;
  getPendingSms(): Promise<{ messages: RawSmsMessage[] }>;
  acknowledgeSms(options: { ids: string[] }): Promise<void>;
  scanRecentSms(options?: { limit?: number }): Promise<{ messages: RawSmsMessage[] }>;
  showOverlayConfirmation(options: { title: string; subtitle: string }): Promise<{ shown: boolean }>;
  addListener(event: 'smsReceived', callback: (message: RawSmsMessage) => void): Promise<PluginListenerHandle>;
}

const native = registerPlugin<AgentSmsPlugin>('AgentSms');
const AUTO_DETECT_KEY = 'easoft_sms_autodetect_enabled_v1';

export interface SmsSyncResult {
  saved: ParsedMomoSms[];
  duplicates: number;
  ignored: number;
}

export class SmsService {
  static isAndroid(): boolean {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  }

  static isAutoDetectEnabled(): boolean {
    try {
      const value = localStorage.getItem(AUTO_DETECT_KEY);
      return value === null ? true : value === 'true';
    } catch {
      return true;
    }
  }

  static setAutoDetectEnabled(enabled: boolean): void {
    localStorage.setItem(AUTO_DETECT_KEY, String(enabled));
  }

  static getPermissionStatus(): Promise<SmsPermissionStatus> {
    if (!this.isAndroid()) {
      return Promise.resolve({
        smsGranted: false,
        phoneGranted: false,
        phoneAndSmsGranted: false,
        overlayGranted: false,
        accessibilityEnabled: false
      });
    }
    return native.getPermissionStatus();
  }

  static requestPhoneAndSmsPermissions(): Promise<SmsPermissionStatus> {
    if (!this.isAndroid()) return this.getPermissionStatus();
    return native.requestPhoneAndSmsPermissions();
  }

  static openOverlaySettings(): Promise<void> {
    if (!this.isAndroid()) return Promise.reject(new Error('Overlay settings are only available on Android.'));
    return native.openOverlaySettings();
  }

  static openAccessibilitySettings(): Promise<void> {
    if (!this.isAndroid()) return Promise.reject(new Error('Accessibility settings are only available on Android.'));
    return native.openAccessibilitySettings();
  }

  static onSmsReceived(callback: (message: RawSmsMessage) => void): Promise<PluginListenerHandle> {
    return native.addListener('smsReceived', callback);
  }

  static async processMessage(
    db: MomoDatabaseManager,
    message: RawSmsMessage,
    showOverlay = false,
    customerPhone = '',
    pendingTransaction?: PendingTransaction
  ): Promise<'saved' | 'duplicate' | 'ignored'> {
    if (isPremiumRecipientPaymentSms(message.sender, message.body)) return 'ignored';
    const parsed = parseMomoSms(message.sender, message.body, message.receivedAtMs);
    if (!parsed) return 'ignored';
    const matchedPending = pendingTransaction &&
      parsed.amountPesewas === pendingTransaction.amountPesewas &&
      parsed.provider.toLowerCase() === pendingTransaction.provider.toLowerCase()
      ? pendingTransaction
      : null;

    const res = await db.recordSmsTransactionAtomic({
      type: matchedPending?.type ?? parsed.transactionType,
      customerPhone: normalizeCustomerNumber(matchedPending?.phone || customerPhone) ||
        normalizeCustomerNumber(customerPhone) || parsed.customerPhone,
      customerName: parsed.customerName,
      amountPesewas: parsed.amountPesewas,
      provider: parsed.provider,
      networkLabel: parsed.networkLabel,
      smsTransactionLabel: parsed.smsTransactionLabel,
      externalTransactionId: parsed.externalTransactionId,
      smsDate: parsed.smsDate,
      smsTime: parsed.smsTime,
      walletBalancePesewas: parsed.walletBalancePesewas,
      rawSmsBody: parsed.rawBody,
      notes: `Auto-detected from ${parsed.networkLabel} SMS (${parsed.externalTransactionId})`,
      reference: matchedPending?.reference
    });

    if (res.duplicate) return 'duplicate';
    if (res.success) {
      if (showOverlay && this.isAndroid()) {
        const who = parsed.customerName || parsed.customerPhone || 'Customer';
        void native.showOverlayConfirmation({
          title: `${parsed.networkLabel} • ${parsed.smsTransactionLabel}`,
          subtitle: `${pesewasToGhc(parsed.amountPesewas)} • ${who} • ID: ${parsed.externalTransactionId}`
        }).catch(() => {});
      }
      return 'saved';
    }
    return 'ignored';
  }

  static async drainPendingSms(
    db: MomoDatabaseManager,
    customerPhone = '',
    pendingTransaction?: PendingTransaction
  ): Promise<SmsSyncResult> {
    if (!this.isAndroid() || !this.isAutoDetectEnabled()) {
      return { saved: [], duplicates: 0, ignored: 0 };
    }
    const { messages } = await native.getPendingSms();
    if (!messages.length) return { saved: [], duplicates: 0, ignored: 0 };

    const saved: ParsedMomoSms[] = [];
    let duplicates = 0;
    let ignored = 0;
    const processedIds: string[] = [];

    for (const msg of messages) {
      const parsed = parseMomoSms(msg.sender, msg.body, msg.receivedAtMs);
      const outcome = await this.processMessage(db, msg, false, customerPhone, pendingTransaction);
      if (outcome === 'saved' && parsed) saved.push(parsed);
      else if (outcome === 'duplicate') duplicates++;
      else ignored++;
      if (outcome !== 'ignored' || !isMobileMoneySender(msg.sender)) {
        processedIds.push(msg.id);
      }
    }

    if (processedIds.length) {
      await native.acknowledgeSms({ ids: processedIds }).catch(() => {});
    }
    return { saved, duplicates, ignored };
  }

  static async scanRecentSms(db: MomoDatabaseManager, limit = 50, customerPhone = ''): Promise<SmsSyncResult> {
    if (!this.isAndroid()) {
      throw new Error('SMS inbox scanning is only available in the installed Android app.');
    }
    const { messages } = await native.scanRecentSms({ limit });
    const saved: ParsedMomoSms[] = [];
    let duplicates = 0;
    let ignored = 0;

    for (const msg of messages) {
      const parsed = parseMomoSms(msg.sender, msg.body, msg.receivedAtMs);
      const outcome = await this.processMessage(db, msg, false, customerPhone);
      if (outcome === 'saved' && parsed) saved.push(parsed);
      else if (outcome === 'duplicate') duplicates++;
      else ignored++;
    }
    return { saved, duplicates, ignored };
  }

  static async scanRecentMessages(limit = 50): Promise<RawSmsMessage[]> {
    if (!this.isAndroid()) {
      throw new Error('SMS inbox scanning is only available in the installed Android app.');
    }
    const { messages } = await native.scanRecentSms({ limit });
    return messages;
  }

  static async acknowledgeIds(ids: string[]): Promise<void> {
    if (!this.isAndroid() || !ids.length) return;
    await native.acknowledgeSms({ ids }).catch(() => {});
  }
}
