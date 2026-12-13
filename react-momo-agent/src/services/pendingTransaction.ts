import type { TransactionType } from '../types/index.ts';

export interface PendingTransaction {
  type: TransactionType;
  phone: string;
  amountPesewas: number;
  provider: string;
  reference: string;
  ussdReference?: string;
  notes?: string;
  ussdStarted?: boolean;
}
const key = 'easoft_pending_transaction_v1';
export function readPending(storage: Pick<Storage, 'getItem'>): PendingTransaction | null {
  try {
    const pending = JSON.parse(storage.getItem(key) || 'null');
    if (!pending || !['CASH_IN', 'CASH_OUT', 'PAY_TO_AGENT', 'AIRTIME', 'BUNDLE', 'WITHDRAW_COMMISSION'].includes(pending.type) || typeof pending.phone !== 'string' ||
      typeof pending.provider !== 'string' || !Number.isSafeInteger(pending.amountPesewas) || pending.amountPesewas <= 0 ||
      !/^EA-[0-9]{8}-[0-9]{6}$/.test(pending.reference) ||
      (pending.ussdReference !== undefined && (!/^[0-9]{4}$/.test(pending.ussdReference) || pending.ussdReference !== pending.phone.replace(/[\s()+-]/g, '').slice(-4)))) return null;
    return pending;
  } catch { return null; }
}
export function savePending(storage: Pick<Storage, 'setItem'>, pending: PendingTransaction) {
  // A recovery draft, not a completed transaction. No PIN or carrier screen text.
  storage.setItem(key, JSON.stringify(pending));
}
export function clearPending(storage: Pick<Storage, 'removeItem'>) { storage.removeItem(key); }
