import type {
  Balance,
  MomoTransaction,
  DailyClosing,
  BalanceAdjustment,
  BalanceLedgerEntry,
  AppSettings,
  TransactionType,
  TransactionStatus,
  RestoreMode
} from '../types';
import { generateReference } from '../utils/helpers.ts';
import { normalizeCustomerNumber, uniqueCustomerNumbers } from '../utils/customerNumbers.ts';
import { validateAgentProfile } from '../utils/agentProfile.ts';
import type { AgentProfile } from '../types';

export interface DatabaseState {
  settings: Record<string, string>;
  transactions: MomoTransaction[];
  adjustments: BalanceAdjustment[];
  closings: DailyClosing[];
  ledger: BalanceLedgerEntry[];
}
export interface StatePersistence {
  migratesLegacy?: boolean;
  load(): Promise<DatabaseState | null>;
  save(state: DatabaseState): Promise<void>;
}

const TRANSACTION_CORRELATION_WINDOW_MS = 10 * 60 * 1000;

function matchesTransactionIdentity(
  transaction: MomoTransaction,
  candidate: { type: TransactionType; customerPhone: string; amountPesewas: number; provider: string }
): boolean {
  const candidatePhone = normalizeCustomerNumber(candidate.customerPhone);
  return (!candidatePhone || normalizeCustomerNumber(transaction.customerPhone) === candidatePhone) &&
    transaction.amountPesewas === candidate.amountPesewas &&
    transaction.provider.trim().toLowerCase() === candidate.provider.trim().toLowerCase() &&
    transaction.status === 'SUCCESSFUL';
}

function matchesRecentTransaction(
  transaction: MomoTransaction,
  candidate: { type: TransactionType; customerPhone: string; amountPesewas: number; provider: string }
): boolean {
  const createdAt = Date.parse(transaction.createdAt);
  return matchesTransactionIdentity(transaction, candidate) &&
    Number.isFinite(createdAt) &&
    Math.abs(Date.now() - createdAt) <= TRANSACTION_CORRELATION_WINDOW_MS;
}

/**
 * SQLite Local Database Manager for MoMo Agent Manager
 * Database Name: easoft_momo_agent.db
 */
export class MomoDatabaseManager {
  private storageKey = 'easoft_momo_agent_data';

  private state: DatabaseState;
  private persistence?: StatePersistence;
  private writes: Promise<unknown> = Promise.resolve();

  constructor() {
    this.state = this.initialState();
  }

  private initialState(): DatabaseState {
    return {
      settings: {
        physical_cash_pesewas: '0',
        momo_float_pesewas: '0',
        agent_name: 'MoMo Agent',
        storeName: '',
        agent_phone: '0241234567',
        default_provider: 'MTN',
        is_setup_done: 'true',
        theme_mode: 'SYSTEM'
      },
      transactions: [],
      adjustments: [
        {
          id: 1,
          adjustmentType: 'OPENING_BALANCE',
          cashDeltaPesewas: 0,
          floatDeltaPesewas: 0,
          reason: 'Initial setup opening working capital',
          createdAt: new Date().toISOString()
        }
      ],
      closings: [],
      ledger: [
        {
          id: 1,
          entryType: 'ADJUSTMENT',
          reference: 'INIT-SETUP',
          cashBeforePesewas: 0,
          cashAfterPesewas: 0,
          floatBeforePesewas: 0,
          floatAfterPesewas: 0,
          description: 'Opening Capital Recorded in SQLite',
          timestamp: new Date().toISOString()
        }
      ]
    };
  }

  public async initialize(persistence: StatePersistence, legacyStorage?: Pick<Storage, 'getItem' | 'removeItem'>) {
    let loaded = await persistence.load();
    let migrated = false;
    if (!loaded && persistence.migratesLegacy && legacyStorage) {
      const old = legacyStorage.getItem(this.storageKey);
      if (old) { loaded = JSON.parse(old); migrated = true; }
    }
    const candidate = loaded || this.initialState();
    if (!candidate.settings || typeof candidate.settings !== 'object' || Array.isArray(candidate.settings) ||
      !['transactions', 'adjustments', 'closings', 'ledger'].every(key => Array.isArray(candidate[key as keyof DatabaseState]))) {
      throw new Error('Stored records have an invalid format; data was not reset.');
    }
    candidate.settings = Object.fromEntries(Object.entries(candidate.settings).map(([key, value]) => [key, String(value)]));
    this.state = candidate;
    const repairedDuplicates = this.mergePersistedSmsCarrierDuplicates();
    if (!loaded || migrated || repairedDuplicates) await persistence.save(this.state);
    this.persistence = persistence;
    // Remove the legacy copy only after SQLite has committed its replacement.
    if (migrated) {
      try { legacyStorage?.removeItem(this.storageKey); } catch { /* SQLite is authoritative; leave the old copy if cleanup is unavailable. */ }
    }
  }

  private mergePersistedSmsCarrierDuplicates(): boolean {
    let changed = false;
    const smsTransactions = this.state.transactions.filter(transaction =>
      transaction.source === 'SMS' && !!transaction.externalTransactionId
    );

    for (const sms of smsTransactions) {
      const smsPhone = normalizeCustomerNumber(sms.customerPhone);
      const smsTime = Date.parse(sms.createdAt);
      const candidates = this.state.transactions.filter(transaction => {
        if (transaction.source === 'SMS' || transaction.externalTransactionId) return false;
        if (!matchesTransactionIdentity(transaction, {
          type: sms.transactionType,
          customerPhone: smsPhone || '',
          amountPesewas: sms.amountPesewas,
          provider: sms.provider
        })) return false;
        const transactionTime = Date.parse(transaction.createdAt);
        return Number.isFinite(smsTime) && Number.isFinite(transactionTime) &&
          Math.abs(smsTime - transactionTime) <= TRANSACTION_CORRELATION_WINDOW_MS;
      });
      const sameType = candidates.filter(transaction => transaction.transactionType === sms.transactionType);
      const matches = sameType.length ? sameType : candidates;
      if (matches.length !== 1) continue;

      const duplicate = matches[0];
      const smsReference = sms.reference;
      const balance = this.getBalance();
      this.state.settings.physical_cash_pesewas =
        (balance.cashPesewas - this.transactionCashEffect(duplicate)).toString();
      this.state.settings.momo_float_pesewas =
        (balance.floatPesewas - this.transactionFloatEffect(duplicate)).toString();
      sms.reference = duplicate.reference;
      if (duplicate.ussdReference) sms.ussdReference = duplicate.ussdReference;
      sms.updatedAt = new Date().toISOString();
      this.state.transactions = this.state.transactions.filter(transaction => transaction !== duplicate);
      this.state.ledger = this.state.ledger.filter(entry => entry.reference !== duplicate.reference);
      for (const entry of this.state.ledger) {
        if (entry.reference === smsReference) entry.reference = duplicate.reference;
      }
      this.rememberReference(duplicate.reference);
      changed = true;
    }

    return changed;
  }

  private perform<T>(operation: () => T): Promise<T> {
    const write = this.writes.then(async () => {
      if (!this.persistence) throw new Error('Database is not ready.');
      const committed = this.state;
      this.state = structuredClone(committed);
      try {
        const result = operation();
        const candidate = this.state;
        this.state = committed;
        if (result && typeof result === 'object' && 'success' in result && result.success === false) return result;
        await this.persistence.save(candidate);
        this.state = candidate;
        return result;
      } catch (error) { this.state = committed; throw error; }
    });
    this.writes = write.catch(() => {});
    return write;
  }

  public createReference(): string {
    const prefix = generateReference(1).slice(0, 12);
    let sequence = Number(this.state.settings[`reference_sequence_${prefix}`] || 0);
    for (const row of [...this.state.transactions, ...this.state.ledger]) {
      if (row.reference.startsWith(prefix) && /^EA-[0-9]{8}-[0-9]{6}$/.test(row.reference)) sequence = Math.max(sequence, Number(row.reference.slice(-6)));
    }
    if (sequence >= 999999) throw new Error('No unique reference is available today.');
    return generateReference(sequence + 1);
  }

  public reserveReference(): Promise<string> {
    return this.perform(() => { const reference = this.createReference(); this.rememberReference(reference); return reference; });
  }

  private rememberReference(reference: string) {
    if (!/^EA-[0-9]{8}-[0-9]{6}$/.test(reference)) return;
    const key = `reference_sequence_${reference.slice(0, 12)}`;
    this.state.settings[key] = String(Math.max(Number(this.state.settings[key] || 0), Number(reference.slice(-6))));
  }

  private transactionCashEffect(tx: { transactionType: TransactionType; status: TransactionStatus; amountPesewas: number }): number {
    if (tx.status !== 'SUCCESSFUL' || tx.transactionType === 'WITHDRAW_COMMISSION') return 0;
    return tx.transactionType === 'CASH_OUT' ? -tx.amountPesewas : tx.amountPesewas;
  }

  private transactionFloatEffect(tx: { transactionType: TransactionType; status: TransactionStatus; amountPesewas: number }): number {
    if (tx.status !== 'SUCCESSFUL') return 0;
    return tx.transactionType === 'WITHDRAW_COMMISSION' ? tx.amountPesewas : -this.transactionCashEffect(tx);
  }

  public updateTransactionStatusAtomic(reference: string, status: TransactionStatus) {
    return this.changeTransaction(reference, status);
  }

  public deleteTransactionAtomic(reference: string) { return this.changeTransaction(reference); }

  private changeTransaction(reference: string, status?: TransactionStatus): Promise<{ success: boolean; error?: string }> {
    return this.perform(() => {
      const tx = this.state.transactions.find(row => row.reference === reference);
      if (!tx) return { success: false, error: 'Transaction no longer exists.' };
      if (status !== undefined && !['SUCCESSFUL', 'FAILED', 'CANCELLED', 'REVERSED'].includes(status)) return { success: false, error: 'Invalid transaction status.' };
      const delta = (status === undefined ? 0 : this.transactionCashEffect({ ...tx, status })) - this.transactionCashEffect(tx);
      const floatDelta = (status === undefined ? 0 : this.transactionFloatEffect({ ...tx, status })) - this.transactionFloatEffect(tx);
      const before = this.getBalance();
      const cash = before.cashPesewas + delta, float = before.floatPesewas + floatDelta;
      if (![delta, cash, float].every(Number.isSafeInteger)) return { success: false, error: 'Balance would exceed safe integer pesewas.' };
      this.rememberReference(reference);
      this.state.settings.physical_cash_pesewas = String(cash);
      this.state.settings.momo_float_pesewas = String(float);
      const now = new Date().toISOString();
      this.state.ledger.push({ id: Math.max(0, ...this.state.ledger.map(row => row.id)) + 1, entryType: 'ADJUSTMENT', reference,
        cashBeforePesewas: before.cashPesewas, cashAfterPesewas: cash, floatBeforePesewas: before.floatPesewas, floatAfterPesewas: float,
        description: status === undefined ? `Deleted ${tx.transactionType} (${tx.status})` : `Changed ${tx.transactionType}: ${tx.status} → ${status}`, timestamp: now });
      if (status === undefined) this.state.transactions = this.state.transactions.filter(row => row.reference !== reference);
      else { tx.status = status; tx.updatedAt = now; }
      return { success: true };
    }).catch(error => ({ success: false, error: error instanceof Error ? error.message : 'Database save failed.' }));
  }

  public getBalance(): Balance {
    const cash = parseInt(this.state.settings.physical_cash_pesewas || '0', 10);
    const float = parseInt(this.state.settings.momo_float_pesewas || '0', 10);
    return { cashPesewas: cash, floatPesewas: float };
  }

  public getSettings(): AppSettings {
    return {
      companyName: this.state.settings.company_name || '',
      agentId: this.state.settings.agent_id || '',
      companyAddress: this.state.settings.company_address || '',
      email: this.state.settings.agent_email || '',
      isAgentProfileCompleted: this.state.settings.agent_profile_completed === 'true',
      agentName: this.state.settings.agent_name || 'MoMo Agent',
      storeName: ['EA-Soft MoMo Agency', 'EA-Soft Agency'].includes(this.state.settings.storeName) ? '' : this.state.settings.storeName || '',
      agentPhone: this.state.settings.agent_phone || '',
      defaultProvider: this.state.settings.default_provider || 'MTN',
      isSetupCompleted: this.state.settings.is_setup_done === 'true',
      estimatedCommissionRate: parseFloat(this.state.settings.commission_rate || '0.005'),
      themeMode: (this.state.settings.theme_mode as any) || 'SYSTEM'
    };
  }

  public setSetting(key: string, value: string): Promise<void> {
    return this.perform(() => { this.state.settings[key] = value; });
  }

  public setAgentProfile(profile: AgentProfile): Promise<void> {
    const clean = validateAgentProfile(profile);
    return this.perform(() => {
      Object.assign(this.state.settings, {
        agent_name: clean.agentName, company_name: clean.companyName, storeName: clean.storeName,
        agent_phone: clean.agentPhone, agent_id: clean.agentId, company_address: clean.companyAddress,
        agent_email: clean.email, agent_profile_completed: 'true'
      });
    });
  }

  public getSavedCustomerNumbers(): string[] {
    let saved: unknown[] = [];
    try {
      const value = JSON.parse(this.state.settings.saved_customer_numbers || '[]');
      if (Array.isArray(value)) saved = value;
    } catch { /* Existing transaction numbers remain available. */ }
    return uniqueCustomerNumbers([...saved, ...[...this.state.transactions].reverse().map(tx => tx.customerPhone)]);
  }

  public getSavedCustomerNames(): Record<string, string> {
    const names: Record<string, string> = {};
    for (let i = this.state.transactions.length - 1; i >= 0; i--) {
      const tx = this.state.transactions[i];
      const phone = normalizeCustomerNumber(tx.customerPhone);
      const name = tx.customerName?.trim();
      if (phone && name && !names[phone]) names[phone] = name;
    }
    return names;
  }

  public rememberCustomerNumber(value: string): Promise<void> {
    const phone = normalizeCustomerNumber(value);
    if (!phone || this.getSavedCustomerNumbers()[0] === phone) return Promise.resolve();
    return this.perform(() => {
      this.state.settings.saved_customer_numbers = JSON.stringify([phone, ...this.getSavedCustomerNumbers().filter(number => number !== phone)]);
    });
  }

  public getAllTransactions(): MomoTransaction[] {
    return [...this.state.transactions].reverse();
  }

  public getDailyClosings(): DailyClosing[] {
    return [...this.state.closings].reverse();
  }

  public getLedger(): BalanceLedgerEntry[] {
    return [...this.state.ledger].reverse();
  }

  /**
   * ATOMIC SQLite Transaction Execution:
   * Cash In:
   *   Physical Cash = Physical Cash + Amount
   *   MoMo Float = MoMo Float - Amount
   * Cash Out:
   *   Physical Cash = Physical Cash - Amount
   *   MoMo Float = MoMo Float + Amount
   *
   * Only SUCCESSFUL transactions modify balances!
   */
  public recordTransactionAtomic(params: Parameters<MomoDatabaseManager['recordTransaction']>[0]): Promise<ReturnType<MomoDatabaseManager['recordTransaction']>> {
    return this.perform(() => this.recordTransaction(params)).catch(error => ({ success: false, error: error instanceof Error ? error.message : 'Database save failed.' }));
  }

  public recordSmsTransactionAtomic(params: {
    type: TransactionType;
    customerPhone: string;
    customerName?: string;
    amountPesewas: number;
    provider: string;
    networkLabel?: string;
    smsTransactionLabel?: string;
    externalTransactionId: string;
    smsDate?: string;
    smsTime?: string;
    walletBalancePesewas?: number;
    rawSmsBody?: string;
    notes?: string;
    reference?: string;
  }): Promise<{ success: boolean; duplicate?: boolean; transaction?: MomoTransaction; error?: string }> {
    return this.perform(() => {
      const extId = params.externalTransactionId.trim();
      if (!extId) return { success: false, error: 'Transaction ID is required.' };
      const existing = this.state.transactions.find(
        t => t.externalTransactionId && t.externalTransactionId.toLowerCase() === extId.toLowerCase()
      );
      if (existing) {
        if (this.mergePersistedSmsCarrierDuplicates()) {
          return { success: true, duplicate: true, transaction: existing };
        }
        return { success: false, duplicate: true, transaction: existing, error: `Transaction ${extId} already recorded.` };
      }
      const customerPhone = normalizeCustomerNumber(params.customerPhone) || '';
      const candidate = { ...params, customerPhone };
      const transactionByReference = params.reference
        ? this.state.transactions.find(transaction =>
          transaction.reference === params.reference &&
          transaction.source !== 'SMS' &&
          !transaction.externalTransactionId &&
          matchesTransactionIdentity(transaction, candidate)
        )
        : undefined;
      const carrierMatches = transactionByReference ? [] : [...this.state.transactions].reverse().filter(transaction =>
        transaction.source !== 'SMS' &&
        !transaction.externalTransactionId &&
        matchesRecentTransaction(transaction, candidate)
      );
      const sameTypeMatches = carrierMatches.filter(transaction => transaction.transactionType === params.type);
      const preferredMatches = sameTypeMatches.length ? sameTypeMatches : carrierMatches;
      const carrierTransaction = transactionByReference || (preferredMatches.length === 1 ? preferredMatches[0] : undefined);
      if (carrierTransaction) {
        if (customerPhone) carrierTransaction.customerPhone = customerPhone;
        if (params.customerName) carrierTransaction.customerName = params.customerName;
        carrierTransaction.externalTransactionId = extId;
        if (params.smsDate) carrierTransaction.smsDate = params.smsDate;
        if (params.smsTime) carrierTransaction.smsTime = params.smsTime;
        if (params.walletBalancePesewas !== undefined) carrierTransaction.walletBalancePesewas = params.walletBalancePesewas;
        if (params.networkLabel) carrierTransaction.networkLabel = params.networkLabel;
        if (params.smsTransactionLabel) carrierTransaction.smsTransactionLabel = params.smsTransactionLabel;
        if (params.rawSmsBody) carrierTransaction.rawSmsBody = params.rawSmsBody;
        carrierTransaction.updatedAt = new Date().toISOString();
        return { success: true, transaction: carrierTransaction };
      }
      return this.recordTransaction({
        type: params.type,
        customerPhone: params.customerPhone,
        amountPesewas: params.amountPesewas,
        provider: params.provider,
        status: 'SUCCESSFUL',
        notes: params.notes,
        source: 'SMS',
        customerName: params.customerName,
        externalTransactionId: extId,
        smsDate: params.smsDate,
        smsTime: params.smsTime,
        walletBalancePesewas: params.walletBalancePesewas,
        explicitReference: params.reference,
        networkLabel: params.networkLabel,
        smsTransactionLabel: params.smsTransactionLabel,
        rawSmsBody: params.rawSmsBody
      });
    }).catch(error => ({ success: false, error: error instanceof Error ? error.message : 'Database save failed.' }));
  }

  private recordTransaction(params: {
    type: TransactionType;
    customerPhone: string;
    amountPesewas: number;
    provider: string;
    status: TransactionStatus;
    notes?: string;
    explicitReference?: string;
    ussdReference?: string;
    source?: 'MANUAL' | 'USSD' | 'SMS';
    customerName?: string;
    externalTransactionId?: string;
    smsDate?: string;
    smsTime?: string;
    walletBalancePesewas?: number;
    networkLabel?: string;
    smsTransactionLabel?: string;
    rawSmsBody?: string;
  }): { success: boolean; transaction?: MomoTransaction; error?: string } {
    const {
      type,
      customerPhone: enteredPhone,
      amountPesewas,
      provider,
      status,
      notes,
      explicitReference,
      ussdReference,
      source,
      customerName,
      externalTransactionId,
      smsDate,
      smsTime,
      walletBalancePesewas,
      networkLabel,
      smsTransactionLabel,
      rawSmsBody
    } = params;
    const normalizedPhone = normalizeCustomerNumber(enteredPhone);
    const customerPhone = normalizedPhone ?? (source === 'SMS' ? (enteredPhone.trim() || 'Unknown') : '');
    if (!['CASH_IN', 'CASH_OUT', 'PAY_TO_AGENT', 'AIRTIME', 'BUNDLE', 'WITHDRAW_COMMISSION'].includes(type) || !['SUCCESSFUL', 'FAILED', 'CANCELLED', 'REVERSED'].includes(status)) return { success: false, error: 'Invalid transaction type or status.' };
    if (!customerPhone && !(type === 'WITHDRAW_COMMISSION' && enteredPhone === '')) return { success: false, error: 'Customer phone must have exactly 10 digits, starting with 0.' };
    if (ussdReference !== undefined && (!/^[0-9]{4}$/.test(ussdReference) || ussdReference !== customerPhone.replace(/[\s()+-]/g, '').slice(-4))) return { success: false, error: 'Invalid USSD reference.' };

    if (!Number.isSafeInteger(amountPesewas) || amountPesewas <= 0) {
      return { success: false, error: 'Amount must be greater than 0 pesewas' };
    }

    const ref = explicitReference || this.createReference();

    // Duplicate reference check
    const existingReference = this.state.transactions.find(transaction => transaction.reference === ref);
    if (existingReference) {
      if (existingReference.source === 'SMS' &&
          matchesTransactionIdentity(existingReference, { type, customerPhone, amountPesewas, provider })) {
        if (ussdReference) existingReference.ussdReference = ussdReference;
        if (notes) existingReference.notes = notes;
        existingReference.updatedAt = new Date().toISOString();
        return { success: true, transaction: existingReference };
      }
      return { success: false, error: `Duplicate reference detected: ${ref}` };
    }

    const nowIso = new Date().toISOString();
    const candidate = { type, customerPhone, amountPesewas, provider };
    const smsByReference = explicitReference
      ? this.state.transactions.find(transaction =>
        transaction.reference === explicitReference &&
        transaction.source === 'SMS' &&
        matchesTransactionIdentity(transaction, candidate)
      )
      : undefined;
    const smsMatches = explicitReference && status === 'SUCCESSFUL' && customerPhone
      ? [...this.state.transactions].reverse().filter(transaction =>
        transaction.source === 'SMS' && matchesRecentTransaction(transaction, candidate)
      )
      : [];
    const sameTypeSmsMatches = smsMatches.filter(transaction => transaction.transactionType === type);
    const preferredSmsMatches = sameTypeSmsMatches.length ? sameTypeSmsMatches : smsMatches;
    const matchingSmsTransaction = smsByReference ||
      (preferredSmsMatches.length === 1 ? preferredSmsMatches[0] : undefined);
    if (matchingSmsTransaction) {
      const previousReference = matchingSmsTransaction.reference;
      matchingSmsTransaction.reference = ref;
      if (ussdReference) matchingSmsTransaction.ussdReference = ussdReference;
      if (notes) matchingSmsTransaction.notes = notes;
      matchingSmsTransaction.updatedAt = nowIso;
      for (const entry of this.state.ledger) {
        if (entry.reference === previousReference) entry.reference = ref;
      }
      this.rememberReference(ref);
      return { success: true, transaction: matchingSmsTransaction };
    }

    const currentCash = parseInt(this.state.settings.physical_cash_pesewas || '0', 10);
    const currentFloat = parseInt(this.state.settings.momo_float_pesewas || '0', 10);

    let newCash = currentCash;
    let newFloat = currentFloat;

    if (status === 'SUCCESSFUL') {
      if (type === 'CASH_IN' || type === 'PAY_TO_AGENT' || type === 'AIRTIME' || type === 'BUNDLE') {
        newCash = currentCash + amountPesewas;
        newFloat = currentFloat - amountPesewas;
      } else if (type === 'CASH_OUT') {
        newCash = currentCash - amountPesewas;
        newFloat = currentFloat + amountPesewas;
      } else if (type === 'WITHDRAW_COMMISSION') {
        newFloat = currentFloat + amountPesewas;
      }

      if (![currentCash, currentFloat, newCash, newFloat].every(Number.isSafeInteger)) {
        return { success: false, error: 'Balance would exceed safe integer pesewas.' };
      }

      this.state.settings.physical_cash_pesewas = newCash.toString();
      this.state.settings.momo_float_pesewas = newFloat.toString();

      this.state.ledger.push({
        id: this.state.ledger.length + 1,
        entryType: 'TRANSACTION',
        reference: ref,
        cashBeforePesewas: currentCash,
        cashAfterPesewas: newCash,
        floatBeforePesewas: currentFloat,
        floatAfterPesewas: newFloat,
        description: `${type.replace(/_/g, ' ')}: ${customerPhone} (${provider})`,
        timestamp: nowIso
      });
    }

    const newTx: MomoTransaction = {
      id: Math.max(0, ...this.state.transactions.map(tx => tx.id)) + 1,
      reference: ref,
      transactionType: type,
      ussdReference,
      customerPhone,
      ...(customerName ? { customerName } : {}),
      ...(externalTransactionId ? { externalTransactionId } : {}),
      ...(smsDate ? { smsDate } : {}),
      ...(smsTime ? { smsTime } : {}),
      ...(walletBalancePesewas !== undefined ? { walletBalancePesewas } : {}),
      ...(networkLabel ? { networkLabel } : {}),
      ...(smsTransactionLabel ? { smsTransactionLabel } : {}),
      ...(rawSmsBody ? { rawSmsBody } : {}),
      ...(source ? { source } : {}),
      amountPesewas,
      feePesewas: 0,
      commissionPesewas: 0,
      status,
      provider,
      notes,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    this.state.transactions.push(newTx);
    this.rememberReference(ref);

    return { success: true, transaction: newTx };
  }

  public recordDailyClosingAtomic(params: Parameters<MomoDatabaseManager['recordClosing']>[0]): Promise<ReturnType<MomoDatabaseManager['recordClosing']>> {
    return this.perform(() => this.recordClosing(params)).catch(error => ({ success: false, error: error instanceof Error ? error.message : 'Database save failed.' }));
  }

  private recordClosing(params: {
    closingDate: string;
    countedCashPesewas: number;
    countedFloatPesewas: number;
    notes?: string;
  }): { success: boolean; closing?: DailyClosing; error?: string } {
    if (![params.countedCashPesewas, params.countedFloatPesewas].every(value => Number.isSafeInteger(value) && value >= 0)) {
      return { success: false, error: 'Counted balances must be valid non-negative integer pesewas.' };
    }
    const currentCash = parseInt(this.state.settings.physical_cash_pesewas || '0', 10);
    const currentFloat = parseInt(this.state.settings.momo_float_pesewas || '0', 10);

    const cashDiff = params.countedCashPesewas - currentCash;
    const floatDiff = params.countedFloatPesewas - currentFloat;

    const todayTxs = this.state.transactions.filter(
      t => t.createdAt.startsWith(params.closingDate) && t.status === 'SUCCESSFUL'
    );
    const cashInVol = todayTxs
      .filter(t => t.transactionType === 'CASH_IN')
      .reduce((sum, t) => sum + t.amountPesewas, 0);
    const cashOutVol = todayTxs
      .filter(t => t.transactionType === 'CASH_OUT')
      .reduce((sum, t) => sum + t.amountPesewas, 0);

    const nowIso = new Date().toISOString();
    const closing: DailyClosing = {
      id: this.state.closings.length + 1,
      closingDate: params.closingDate,
      expectedCashPesewas: currentCash,
      countedCashPesewas: params.countedCashPesewas,
      cashDifferencePesewas: cashDiff,
      expectedFloatPesewas: currentFloat,
      countedFloatPesewas: params.countedFloatPesewas,
      floatDifferencePesewas: floatDiff,
      totalCashInVolumePesewas: cashInVol,
      totalCashOutVolumePesewas: cashOutVol,
      totalTransactionsCount: todayTxs.length,
      notes: params.notes,
      closedAt: nowIso
    };

    // Remove existing closing for same date if any
    this.state.closings = this.state.closings.filter(c => c.closingDate !== params.closingDate);
    this.state.closings.push(closing);

    // Update balances to counted
    this.state.settings.physical_cash_pesewas = params.countedCashPesewas.toString();
    this.state.settings.momo_float_pesewas = params.countedFloatPesewas.toString();

    this.state.ledger.push({
      id: this.state.ledger.length + 1,
      entryType: 'CLOSING',
      reference: `CLOSE-${params.closingDate}`,
      cashBeforePesewas: currentCash,
      cashAfterPesewas: params.countedCashPesewas,
      floatBeforePesewas: currentFloat,
      floatAfterPesewas: params.countedFloatPesewas,
      description: `Daily Closing reconciliation for ${params.closingDate}`,
      timestamp: nowIso
    });

    return { success: true, closing };
  }

  public exportFullBackupJson(): string {
    const payload = {
      version: 1,
      appName: 'MoMo Agent Manager',
      exportedAt: new Date().toISOString(),
      settings: this.getSettings(),
      balances: this.getBalance(),
      transactions: this.state.transactions,
      adjustments: this.state.adjustments,
      dailyClosings: this.state.closings,
      ledger: this.state.ledger,
      referenceSequences: Object.fromEntries(Object.entries(this.state.settings).filter(([key]) => key.startsWith('reference_sequence_')))
    };
    return JSON.stringify(payload, null, 2);
  }

  public restoreBackupAtomic(backupData: any, mode: RestoreMode): Promise<{ success: boolean; message?: string; error?: string }> {
    return this.perform(() => this.restoreBackup(backupData, mode)).catch(error => ({ success: false, error: error instanceof Error ? error.message : 'Database restore failed.' }));
  }

  private restoreBackup(backupData: any, mode: RestoreMode): { success: boolean; message?: string; error?: string } {
    try {
      if (!backupData || !backupData.transactions) {
        return { success: false, error: 'Invalid backup structure' };
      }
      for (const [key, value] of Object.entries(backupData.referenceSequences || {})) {
        if (/^reference_sequence_EA-[0-9]{8}-$/.test(key) && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 999999) {
          this.state.settings[key] = String(Math.max(Number(this.state.settings[key] || 0), Number(value)));
        }
      }

      if (mode === 'OVERWRITE') {
        this.state.transactions = backupData.transactions || [];
        this.state.adjustments = backupData.adjustments || [];
        this.state.closings = backupData.dailyClosings || [];
        this.state.ledger = backupData.ledger || [];
        if (backupData.balances) {
          this.state.settings.physical_cash_pesewas = backupData.balances.cashPesewas.toString();
          this.state.settings.momo_float_pesewas = backupData.balances.floatPesewas.toString();
        }
        if (backupData.settings) {
          const names: Record<string, string> = { agentName: 'agent_name', storeName: 'storeName', agentPhone: 'agent_phone', defaultProvider: 'default_provider', isSetupCompleted: 'is_setup_done', estimatedCommissionRate: 'commission_rate', themeMode: 'theme_mode', companyName: 'company_name', agentId: 'agent_id', companyAddress: 'company_address', email: 'agent_email', isAgentProfileCompleted: 'agent_profile_completed' };
          for (const [key, value] of Object.entries(backupData.settings)) {
            if (names[key]) this.state.settings[names[key]] = String(value);
          }
        }
        return { success: true, message: `Database completely overwritten with ${this.state.transactions.length} transactions.` };
      } else {
        // MERGE
        let imported = 0;
        let skipped = 0;
        for (const tx of backupData.transactions) {
          if (!this.state.transactions.some(t => t.reference === tx.reference)) {
            this.state.transactions.push({ ...tx, id: Math.max(0, ...this.state.transactions.map(existing => existing.id)) + 1 });
            imported++;
          } else {
            skipped++;
          }
        }
        if (backupData.dailyClosings) {
          for (const c of backupData.dailyClosings) {
            if (!this.state.closings.some(existing => existing.closingDate === c.closingDate)) {
              this.state.closings.push(c);
            }
          }
        }
        return { success: true, message: `Merge complete: ${imported} transactions imported (${skipped} duplicates skipped).` };
      }
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  public resetAllData(): Promise<void> {
    return this.perform(() => this.resetState());
  }

  private resetState() {
    this.state = {
      settings: {
        physical_cash_pesewas: '0',
        momo_float_pesewas: '0',
        agent_name: 'MoMo Agent',
        storeName: '',
        agent_phone: '',
        default_provider: 'MTN',
        is_setup_done: 'false',
        theme_mode: 'SYSTEM'
      },
      transactions: [],
      adjustments: [],
      closings: [],
      ledger: []
    };
  }
}

export const db = new MomoDatabaseManager();
