export type CashTransactionType = 'CASH_IN' | 'CASH_OUT';
export type TransactionType = CashTransactionType | 'PAY_TO_AGENT' | 'AIRTIME' | 'BUNDLE' | 'WITHDRAW_COMMISSION';

export type RestoreMode = 'OVERWRITE' | 'MERGE';

export type TransactionStatus =
  | 'SUCCESSFUL'
  | 'FAILED'
  | 'CANCELLED'
  | 'REVERSED';

export type MomoProvider = 'MTN' | 'Telecel' | 'AT' | 'Other';

export interface MomoTransaction {
  id: number;
  reference: string;
  ussdReference?: string;
  transactionType: TransactionType;
  customerPhone: string;
  customerName?: string;
  externalTransactionId?: string;
  smsDate?: string;
  smsTime?: string;
  walletBalancePesewas?: number;
  networkLabel?: string;
  smsTransactionLabel?: string;
  rawSmsBody?: string;
  source?: 'MANUAL' | 'USSD' | 'SMS';
  amountPesewas: number;
  feePesewas: number;
  commissionPesewas: number;
  status: TransactionStatus;
  provider: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Balance {
  cashPesewas: number;
  floatPesewas: number;
}

export interface BalanceAdjustment {
  id: number;
  adjustmentType: string;
  cashDeltaPesewas: number;
  floatDeltaPesewas: number;
  reason: string;
  createdAt: string;
}

export interface DailyClosing {
  id: number;
  closingDate: string;
  expectedCashPesewas: number;
  countedCashPesewas: number;
  cashDifferencePesewas: number;
  expectedFloatPesewas: number;
  countedFloatPesewas: number;
  floatDifferencePesewas: number;
  totalCashInVolumePesewas: number;
  totalCashOutVolumePesewas: number;
  totalTransactionsCount: number;
  notes?: string;
  closedAt: string;
}

export interface BalanceLedgerEntry {
  id: number;
  entryType: 'TRANSACTION' | 'ADJUSTMENT' | 'CLOSING';
  reference: string;
  cashBeforePesewas: number;
  cashAfterPesewas: number;
  floatBeforePesewas: number;
  floatAfterPesewas: number;
  description: string;
  timestamp: string;
}

export type ThemeMode = 'SYSTEM' | 'LIGHT' | 'DARK';

export interface AppSettings {
  companyName: string;
  agentId: string;
  companyAddress: string;
  email: string;
  isAgentProfileCompleted: boolean;
  agentName: string;
  storeName: string;
  agentPhone: string;
  defaultProvider: string;
  isSetupCompleted: boolean;
  estimatedCommissionRate: number;
  themeMode: ThemeMode;
}

export interface AgentProfile {
  agentName: string;
  companyName: string;
  storeName: string;
  agentPhone: string;
  agentId: string;
  companyAddress: string;
  email: string;
}

export type DateRangePreset =
  | 'ALL_TIME'
  | 'TODAY'
  | 'YESTERDAY'
  | 'LAST_7_DAYS'
  | 'THIS_MONTH'
  | 'CUSTOM';

export interface DateRangeFilter {
  preset: DateRangePreset;
  customStartDate?: string;
  customEndDate?: string;
}
