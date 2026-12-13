import React, { useState, useEffect, useMemo, useRef } from 'react';
import { db } from './database/database';
import {
  MomoTransaction,
  Balance,
  AppSettings,
  TransactionType,
  CashTransactionType,
  TransactionStatus,
  DateRangePreset,
  RestoreMode,
  ThemeMode
} from './types';
import { pesewasToGhc, ghcInputToPesewas } from './utils/currency';
import { summarizeTransactions } from './utils/transactionSummary';
import {
  todayDateString,
  yesterdayDateString,
  daysAgoDateString,
  firstDayOfMonthDateString,
  formatDisplayDate,
  formatTimeOnly,
  detectProvider,
  generateReference
} from './utils/helpers';
import { UssdService } from './services/UssdService';
import type { UssdStatus } from './services/UssdService';
import { UssdSettings } from './components/UssdSettings';
import { SmsService } from './services/SmsService';
import { SmsAutoDetectSettings } from './components/SmsAutoDetectSettings';
import { clearPending, readPending, savePending } from './services/pendingTransaction';
import type { PendingTransaction } from './services/pendingTransaction';
import { matchedCarrierResult } from './services/carrierResult';
import { CustomerNumberInput } from './components/CustomerNumberInput';
import { TransactionAmountInput } from './components/TransactionAmountInput';
import { areAlarmsEnabled, setAlarmsEnabled } from './utils/confirmationSound';
import { History, ClipboardCheck, Settings, Sun, Moon, X } from 'lucide-react';
import { AgentProfileForm } from './components/AgentProfileForm';
import { SecuritySettings } from './components/SecuritySettings';
import { AgentServicesMenu } from './components/AgentServicesMenu';
import { usePremiumActive } from './services/PremiumContext';
import { AccessibilityDisclosureModal } from './components/AccessibilityDisclosureModal';

export default function App({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const premiumActive = usePremiumActive();
  const [tab, setTab] = useState<'home' | 'transactions' | 'closing' | 'settings'>('home');
  const [balance, setBalance] = useState<Balance>(db.getBalance());
  const [settings, setSettings] = useState<AppSettings>(db.getSettings());
  const [isDark, setIsDark] = useState(false);
  const [transactions, setTransactions] = useState<MomoTransaction[]>(db.getAllTransactions());

  // Search & Filtering State
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<TransactionType | null>(null);
  const [statusFilter, setStatusFilter] = useState<TransactionStatus | null>(null);
  const [datePreset, setDatePreset] = useState<DateRangePreset>('ALL_TIME');
  const [customStart, setCustomStart] = useState(todayDateString());
  const [customEnd, setCustomEnd] = useState(todayDateString());
  const [showCustomDateModal, setShowCustomDateModal] = useState(false);

  // Cash In / Cash Out Modal State
  const [activeAction, setActiveAction] = useState<CashTransactionType | null>(null);
  useEffect(() => {
    if (!premiumActive) {
      setTab('home');
      setActiveAction(action => action === 'CASH_OUT' ? null : action);
      setEditingTransaction(null); setRestoreModalData(null); setShowCustomDateModal(false);
    }
  }, [premiumActive]);
  const [editingTransaction, setEditingTransaction] = useState<MomoTransaction | null>(null);
  const [selectedTransaction, setSelectedTransaction] = useState<MomoTransaction | null>(null);
  const [editedStatus, setEditedStatus] = useState<TransactionStatus>('SUCCESSFUL');
  const [historyBusy, setHistoryBusy] = useState(false);
  const [phoneInput, setPhoneInput] = useState('');
  const [savedCustomers, setSavedCustomers] = useState(() => db.getSavedCustomerNumbers());
  const [savedCustomerNames, setSavedCustomerNames] = useState(() => db.getSavedCustomerNames());
  const amountFieldRef = useRef<HTMLInputElement>(null);
  const customerFieldRef = useRef<HTMLInputElement>(null);
  const [amountInput, setAmountInput] = useState('');
  const [amountLimitInput, setAmountLimitInput] = useState(() => {
    try { return localStorage.getItem('easoft_transaction_amount_limit_ghc_v1') || ''; } catch { return ''; }
  });
  const amountLimitPesewas = ghcInputToPesewas(amountLimitInput);
  const [alarmsEnabled, setAlarmPreference] = useState(areAlarmsEnabled);
  const [providerInput, setProviderInput] = useState<'MTN' | 'Telecel' | 'AT' | 'Other'>('MTN');
  const [notesInput, setNotesInput] = useState('');
  const [startingUssd, setStartingUssd] = useState(false);
  const startingRef = useRef(false);
  const checkingRef = useRef(false);
  const [showAccessibilityDisclosure, setShowAccessibilityDisclosure] = useState(false);
  const [ussdStatus, setUssdStatus] = useState<UssdStatus>('idle');
  const [savingTransaction, setSavingTransaction] = useState(false);
  const savingRef = useRef(false);
  const autoSavedRef = useRef('');
  const [carrierResult, setCarrierResult] = useState<{ recordReference?: string; outcome?: string }>({});
  const [autoDetectSmsEnabled, setAutoDetectSmsEnabled] = useState(SmsService.isAutoDetectEnabled());


  // Pending Confirmation Prompt
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingTransaction | null>(() => {
    const draft = readPending(localStorage);
    if (draft && db.getAllTransactions().some(tx => tx.reference === draft.reference)) {
      try { clearPending(localStorage); } catch { /* Already committed; never ask to send USSD again. */ }
      return null;
    }
    return draft;
  });
  const pendingConfirmationRef = useRef(pendingConfirmation);
  const phoneInputRef = useRef(phoneInput);
  pendingConfirmationRef.current = pendingConfirmation;
  phoneInputRef.current = phoneInput;

  useEffect(() => {
    if (!pendingConfirmation?.ussdStarted) return;
    let alive = true;
    const receive = (result: Awaited<ReturnType<typeof UssdService.getStatus>>) => {
      if (alive) { setUssdStatus(result.status); setCarrierResult(result); }
    };
    const listener = UssdService.onStatus(receive).catch(() => null);
    const refresh = () => UssdService.getStatus().then(result => {
      receive(result);
    }).catch(() => { if (alive) setUssdStatus('needs_attention'); });
    void refresh();
    const timer = window.setInterval(refresh, 400);
    return () => { alive = false; window.clearInterval(timer); void listener.then(handle => handle?.remove()).catch(() => {}); };
  }, [pendingConfirmation?.ussdStarted, pendingConfirmation?.reference]);

  useEffect(() => {
    if (!SmsService.isAndroid()) return;
    let alive = true;
    const syncQueued = () => {
      if (!SmsService.isAutoDetectEnabled()) return;
      const pending = pendingConfirmationRef.current;
      const customerPhone = pending?.phone || phoneInputRef.current;
      void SmsService.drainPendingSms(db, customerPhone, pending || undefined).then(result => {
        if (!alive || result.saved.length === 0) return;
        refreshData();
        const latest = result.saved[result.saved.length - 1];
        showToast(
          result.saved.length === 1
            ? `📩 ${latest.networkLabel}: ${latest.smsTransactionLabel} of ${pesewasToGhc(latest.amountPesewas)} saved automatically.`
            : `📩 ${result.saved.length} MoMo SMS transactions saved automatically.`
        );
      }).catch(() => {});
    };
    syncQueued();
    const listener = SmsService.onSmsReceived(msg => {
      if (!alive || !SmsService.isAutoDetectEnabled()) return;
      const pending = pendingConfirmationRef.current;
      const customerPhone = pending?.phone || phoneInputRef.current;
      void SmsService.processMessage(db, msg, true, customerPhone, pending || undefined).then(outcome => {
        if (outcome !== 'ignored') void SmsService.acknowledgeIds([msg.id]);
        if (alive && outcome === 'saved') {
          refreshData();
          showToast('📩 New MoMo SMS transaction saved to SQLite!');
        }
      }).catch(() => {});
    }).catch(() => null);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncQueued();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisibility);
      void listener.then(handle => handle?.remove()).catch(() => {});
    };
  }, [db]);

  // Daily Closing State
  const [countedCashText, setCountedCashText] = useState('');
  const [countedFloatText, setCountedFloatText] = useState('');
  const [closingNotes, setClosingNotes] = useState('');

  // Pending Restore Data
  const [restoreModalData, setRestoreModalData] = useState<any>(null);
  const [restoreMode, setRestoreMode] = useState<RestoreMode>('MERGE');

  // Notification message
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4000);
  };

  const rememberCustomer = (phone: string) => {
    void db.rememberCustomerNumber(phone).then(() => setSavedCustomers(db.getSavedCustomerNumbers()))
      .catch(() => showToast('Could not save this customer number. Your transaction can still continue.'));
  };

  const updateCustomerPhone = (phone: string) => {
    setPhoneInput(phone);
    const detected = detectProvider(phone);
    if (detected !== 'Other') setProviderInput(detected);
  };

  const clearTransactionForm = () => {
    setPhoneInput(''); setAmountInput('');
    customerFieldRef.current?.focus();
  };

  const saveTheme = async (mode: ThemeMode) => {
    try { await db.setSetting('theme_mode', mode); refreshData(); }
    catch (error) { showToast(error instanceof Error ? error.message : 'Could not save theme.'); }
  };

  const refreshData = () => {
    setSavedCustomers(db.getSavedCustomerNumbers());
    setSavedCustomerNames(db.getSavedCustomerNames());
    setBalance(db.getBalance());
    setSettings(db.getSettings());
    setTransactions(db.getAllTransactions());
  };

  // Sync theme
  useEffect(() => {
    try { localStorage.setItem('easoft_theme_mode', settings.themeMode); } catch { /* The saved database preference still applies. */ }
    const preference = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = settings.themeMode === 'DARK' || (settings.themeMode === 'SYSTEM' && preference.matches);
      document.body.classList.toggle('dark', dark);
      setIsDark(dark);
    };
    apply();
    preference.addEventListener('change', apply);
    return () => preference.removeEventListener('change', apply);
  }, [settings.themeMode]);

  // Filtered transactions
  const filteredTransactions = useMemo(() => {
    return transactions.filter(tx => {
      const q = searchQuery.toLowerCase().trim();
      const matchesQuery =
        !q ||
        tx.customerPhone.toLowerCase().includes(q) ||
        tx.reference.toLowerCase().includes(q) ||
        tx.provider.toLowerCase().includes(q) ||
        (tx.notes && tx.notes.toLowerCase().includes(q));

      const matchesType = !typeFilter || tx.transactionType === typeFilter;
      const matchesStatus = !statusFilter || tx.status === statusFilter;

      const txDate = tx.createdAt.substring(0, 10);
      let matchesDate = true;
      if (datePreset === 'TODAY') {
        matchesDate = txDate === todayDateString();
      } else if (datePreset === 'YESTERDAY') {
        matchesDate = txDate === yesterdayDateString();
      } else if (datePreset === 'LAST_7_DAYS') {
        matchesDate = txDate >= daysAgoDateString(7) && txDate <= todayDateString();
      } else if (datePreset === 'THIS_MONTH') {
        matchesDate = txDate >= firstDayOfMonthDateString() && txDate <= todayDateString();
      } else if (datePreset === 'CUSTOM') {
        matchesDate = txDate >= customStart && txDate <= customEnd;
      }

      return matchesQuery && matchesType && matchesStatus && matchesDate;
    });
  }, [transactions, searchQuery, typeFilter, statusFilter, datePreset, customStart, customEnd]);

  // Today Summary
  const todaySummary = useMemo(() => {
    return summarizeTransactions(transactions, todayDateString());
  }, [transactions]);

  // Handle Cash In / Cash Out Submit
  const handleInitiateTransaction = async (launchUssd: boolean, action: CashTransactionType | null = activeAction) => {
    if (!action || startingRef.current || checkingRef.current || savingRef.current || pendingConfirmation) return;
    if (action !== 'CASH_IN' && !premiumActive) return;
    const pesewas = ghcInputToPesewas(amountInput);
    if (pesewas <= 0) {
      showToast('❌ Please enter a valid amount greater than GH₵ 0.00');
      return;
    }
    if (!/^0[0-9]{9}$/.test(phoneInput)) {
      showToast('Enter exactly 10 customer phone digits, starting with 0.');
      return;
    }
    if (amountLimitPesewas > 0 && pesewas >= amountLimitPesewas) {
      const ok = window.confirm(
        `Amount ${pesewasToGhc(pesewas)} is at or above your ${pesewasToGhc(amountLimitPesewas)} limit. Continue with this transaction?`
      );
      if (!ok) return;
    }

    if (launchUssd) {
      checkingRef.current = true;
      setStartingUssd(true);
      try {
        const readiness = await UssdService.getStatus();
        if (readiness.serviceAction === 'PREMIUM_CASH_IN' || (readiness.recordReference && !pendingConfirmation)) {
          await UssdService.stop().catch(() => {});
          if (readiness.recordReference) await UssdService.acknowledgeResult(readiness.recordReference).catch(() => {});
        } else if (readiness.recordReference && db.getAllTransactions().some(tx => tx.reference === readiness.recordReference)) {
          await UssdService.acknowledgeResult(readiness.recordReference).catch(() => {});
        }
        if (!readiness.accessibilityEnabled) {
          setShowAccessibilityDisclosure(true);
          showToast('Enable MoMo Agent Manager USSD assistance to use automated USSD.');
          return;
        }
      } catch (error) { showToast(error instanceof Error ? error.message : 'Cannot check USSD assistance.'); return; }
      finally { checkingRef.current = false; setStartingUssd(false); }
    }
    let ref: string;
    checkingRef.current = true; setStartingUssd(true);
    try { ref = await db.reserveReference(); }
    catch { showToast('Could not save the transaction reference. Please try again.'); return; }
    finally { checkingRef.current = false; setStartingUssd(false); }
    const pending: PendingTransaction = {
      type: action, phone: phoneInput, amountPesewas: pesewas, provider: providerInput,
      reference: ref, ussdReference: launchUssd ? phoneInput.replace(/[\s()+-]/g, '').slice(-4) : undefined,
      notes: notesInput || undefined, ussdStarted: launchUssd
    };
    try { savePending(localStorage, pending); }
    catch { showToast('Could not keep a recovery draft. Free device storage before starting USSD.'); return; }
    rememberCustomer(phoneInput);

    if (launchUssd) {
      startingRef.current = true;
      setStartingUssd(true);
      try {
        const result = await UssdService.start(providerInput, action, phoneInput, pesewas, ref);
        setUssdStatus(result.status);
      } catch (error) {
        try { clearPending(localStorage); } catch { /* Keep the recovery draft if cleanup is unavailable. */ }
        showToast(error instanceof Error ? error.message : 'Could not start USSD.');
        return;
      } finally {
        startingRef.current = false;
        setStartingUssd(false);
      }
    }

    setPendingConfirmation(pending);


    setActiveAction(null);
  };

  const startCashTransaction = async (action: CashTransactionType) => {
    if (startingRef.current || checkingRef.current || savingRef.current || pendingConfirmation) return;
    if (action === 'CASH_OUT' && !premiumActive) return;
    if (UssdService.isAndroid()) {
      checkingRef.current = true; setStartingUssd(true);
      try {
        const readiness = await UssdService.getStatus();
        if (!readiness.accessibilityEnabled) {
          setShowAccessibilityDisclosure(true);
          showToast('Enable MoMo Agent Manager USSD assistance to use automated USSD.');
          return;
        }
      } catch { /* Fall through; the transaction flow reports its own errors. */ }
      finally { checkingRef.current = false; setStartingUssd(false); }
    }
    if (!/^0[0-9]{9}$/.test(phoneInput) || ghcInputToPesewas(amountInput) <= 0 ||
        !UssdService.isAndroid() || UssdService.configurationError(providerInput, action)) {
      setActiveAction(action);
      return;
    }
    void handleInitiateTransaction(true, action);
  };

  const startFinancialService = async (action: 'PAY_TO_AGENT' | 'AIRTIME' | 'BUNDLE' | 'WITHDRAW_COMMISSION', network: 'MTN' | 'Telecel' | 'AT', phone: string, amount: string) => {
    if (!premiumActive) throw new Error('Pay for Premium to use this service.');
    if (pendingConfirmation || startingRef.current || checkingRef.current || savingRef.current) throw new Error('Finish the current transaction first.');
    startingRef.current = true; setStartingUssd(true);
    try {
      const readiness = await UssdService.getStatus();
      if (!readiness.accessibilityEnabled) {
        setShowAccessibilityDisclosure(true);
        throw new Error('USSD assistance is disabled. Please enable it in Android Accessibility settings.');
      }
      if (readiness.serviceAction === 'PREMIUM_CASH_IN' || (readiness.recordReference && !pendingConfirmation)) {
        await UssdService.stop().catch(() => {});
        if (readiness.recordReference) await UssdService.acknowledgeResult(readiness.recordReference).catch(() => {});
      } else if (readiness.recordReference && db.getAllTransactions().some(tx => tx.reference === readiness.recordReference)) {
        await UssdService.acknowledgeResult(readiness.recordReference).catch(() => {});
      }
      const reference = await db.reserveReference();
      const pending: PendingTransaction = { type: action, phone, amountPesewas: ghcInputToPesewas(amount), provider: network, reference,
        ...(action === 'PAY_TO_AGENT' ? { ussdReference: phone.slice(-4) } : {}), ussdStarted: true };
      savePending(localStorage, pending);
      try {
        const snapshot = await UssdService.startAgentService(action, network, phone, amount, reference);
        setUssdStatus(snapshot.status); setCarrierResult(snapshot);
      } catch (error) { try { clearPending(localStorage); } catch {} throw error; }
      setPendingConfirmation(pending); if (phone) rememberCustomer(phone);
    } finally { startingRef.current = false; setStartingUssd(false); }
  };

  const startHomeFinancialService = async (action: 'PAY_TO_AGENT' | 'AIRTIME' | 'BUNDLE') => {
    if (!premiumActive || pendingConfirmation || startingRef.current || checkingRef.current || savingRef.current) return;
    const serviceName = action === 'PAY_TO_AGENT' ? 'Pay to Agent' : action === 'BUNDLE' ? 'bundle' : 'airtime';
    if (!/^0[0-9]{9}$/.test(phoneInput)) {
      showToast(action === 'PAY_TO_AGENT' ? 'Enter exactly 10 agent phone digits, starting with 0.' : 'Enter exactly 10 customer phone digits, starting with 0.');
      return;
    }
    if (!/^[0-9]{1,9}(?:\.[0-9]{1,2})?$/.test(amountInput) || Number(amountInput) <= 0) {
      showToast('Enter an amount greater than 0, with at most two decimal places.');
      amountFieldRef.current?.focus();
      return;
    }
    if (action === 'AIRTIME' && ghcInputToPesewas(amountInput) >= 10000 &&
        !window.confirm('Are you sure you want to transact airtime?')) return;
    if (!UssdService.isAndroid()) {
      showToast('Automatic USSD requires the installed Android app.');
      return;
    }
    if (providerInput !== 'MTN') {
      showToast(`Automatic ${serviceName} USSD is currently configured for MTN only.`);
      return;
    }
    try {
      await startFinancialService(action, providerInput, phoneInput, amountInput);
    } catch (error) {
      showToast(error instanceof Error ? error.message : `Could not start ${serviceName} USSD.`);
    }
  };

  const changeHistory = async (reference: string, status?: TransactionStatus) => {
    if (historyBusy) return;
    setHistoryBusy(true);
    try {
      const result = status === undefined ? await db.deleteTransactionAtomic(reference) : await db.updateTransactionStatusAtomic(reference, status);
      if (!result.success) { showToast(result.error || 'Could not update transaction.'); return; }
      refreshData(); setEditingTransaction(null);
      showToast(status === undefined ? 'Transaction deleted. Balances corrected.' : 'Transaction updated. Balances corrected.');
    } finally { setHistoryBusy(false); }
  };

  // Complete Transaction Confirmation
  const handleCompleteConfirmation = async (status: TransactionStatus) => {
    if (!pendingConfirmation || savingRef.current) return;

    const detected = matchedCarrierResult(carrierResult, pendingConfirmation.reference);
    if (detected) status = detected;
    savingRef.current = true;
    setSavingTransaction(true);
    if (pendingConfirmation.ussdStarted) {
      try {
        const finalResult = await UssdService.stop();
        const latest = finalResult && matchedCarrierResult(finalResult, pendingConfirmation.reference);
        if (latest) status = latest;
      } catch {
        savingRef.current = false;
        setSavingTransaction(false);
        showToast('Could not check the final carrier result. Your transaction remains pending.');
        return;
      }
    }
    const res = await db.recordTransactionAtomic({
      type: pendingConfirmation.type,
      customerPhone: pendingConfirmation.phone,
      amountPesewas: pendingConfirmation.amountPesewas,
      provider: pendingConfirmation.provider,
      status,
      notes: pendingConfirmation.notes,
      explicitReference: pendingConfirmation.reference,
      ussdReference: pendingConfirmation.ussdReference
    });

    savingRef.current = false;
    setSavingTransaction(false);

    if (res.success) {
      if (pendingConfirmation.ussdStarted) await UssdService.acknowledgeResult(pendingConfirmation.reference).catch(() => {});
      try { clearPending(localStorage); } catch { /* Startup ignores drafts already committed to SQLite. */ }
      setPendingConfirmation(null);
      refreshData();
      const savedStatus = res.transaction?.status || status;
      if (savedStatus === 'SUCCESSFUL') {
        clearTransactionForm();
        setNotesInput('');
        showToast(`✅ ${res.transaction?.transactionType} of ${pesewasToGhc(res.transaction?.amountPesewas || 0)} recorded!`);
      } else {
        setPhoneInput(pendingConfirmation.phone);
        setAmountInput(current => ghcInputToPesewas(current) === pendingConfirmation.amountPesewas
          ? current : (pendingConfirmation.amountPesewas / 100).toFixed(2));
        setProviderInput(pendingConfirmation.provider as typeof providerInput);
        setNotesInput(pendingConfirmation.notes || '');
        showToast(`⚠️ Transaction marked as ${savedStatus} (balances unchanged).`);
      }
    } else {
      showToast(`❌ Error: ${res.error}`);
    }
  };

  useEffect(() => {
    if (!pendingConfirmation?.ussdStarted || ussdStatus === 'running') return;
    const detected = matchedCarrierResult(carrierResult, pendingConfirmation.reference);
    if (!detected || autoSavedRef.current === pendingConfirmation.reference || savingRef.current) return;
    autoSavedRef.current = pendingConfirmation.reference;
    void handleCompleteConfirmation(detected);
  }, [carrierResult.outcome, carrierResult.recordReference, pendingConfirmation?.reference, ussdStatus]);

  // Export Backup File (lets user pick save location on Android, Desktop, or Mobile)
  const handleExportBackup = async () => {
    const json = db.exportFullBackupJson();
    const suggestedName = `MoMo-Agent-Manager-Backup-${todayDateString()}.json`;
    const cap = (window as unknown as {
      Capacitor?: {
        isNativePlatform?: () => boolean;
        getPlatform?: () => string;
        Plugins?: {
          AgentDatabase?: {
            saveBackupFile?: (opts: { fileName: string; content: string }) => Promise<{ saved?: boolean; cancelled?: boolean }>;
          };
        };
      };
    }).Capacitor;
    const androidSave = cap?.isNativePlatform?.() && cap?.getPlatform?.() === 'android'
      ? cap.Plugins?.AgentDatabase?.saveBackupFile
      : undefined;
    if (typeof androidSave === 'function') {
      try {
        const res = await androidSave({ fileName: suggestedName, content: json });
        if (res?.cancelled) return;
        if (res?.saved) {
          showToast('💾 Database backup saved successfully!');
          return;
        }
      } catch (err: any) {
        showToast('❌ Could not save backup: ' + (err?.message || 'Unknown error'));
        return;
      }
    }
    const savePicker = (window as unknown as {
      showSaveFilePicker?: (opts: {
        suggestedName: string;
        types: Array<{ description: string; accept: Record<string, string[]> }>;
      }) => Promise<{ createWritable: () => Promise<{ write: (data: string) => Promise<void>; close: () => Promise<void> }> }>;
    }).showSaveFilePicker;
    if (typeof savePicker === 'function') {
      try {
        const handle = await savePicker({
          suggestedName,
          types: [{ description: 'JSON Backup File', accept: { 'application/json': ['.json'] } }]
        });
        const writable = await handle.createWritable();
        await writable.write(json);
        await writable.close();
        showToast('💾 Database backup saved successfully!');
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
      }
    }
    const blob = new Blob([json], { type: 'application/json' });
    const file = new File([blob], suggestedName, { type: 'application/json' });
    if (typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'MoMo Agent Manager Backup' });
        showToast('💾 Database backup exported successfully!');
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = suggestedName;
    a.click();
    URL.revokeObjectURL(url);
    showToast('💾 Database backup downloaded successfully!');
  };

  // Import Backup File
  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = event => {
      try {
        const parsed = JSON.parse(event.target?.result as string);
        if (!parsed.transactions) {
          showToast('❌ Invalid backup format');
          return;
        }
        setRestoreModalData(parsed);
      } catch (err: any) {
        showToast('❌ Failed to read JSON file: ' + err.message);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Confirm Restore
  const handleConfirmRestore = async () => {
    if (!restoreModalData) return;
    const res = await db.restoreBackupAtomic(restoreModalData, restoreMode);
    setRestoreModalData(null);
    refreshData();
    if (res.success) {
      showToast(`🎉 ${res.message}`);
    } else {
      showToast(`❌ Restore failed: ${res.error}`);
    }
  };

  return (
    <div className="app-shell" style={{ maxWidth: '900px', margin: '0 auto', minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      {/* Toast Notification */}
      {toastMessage && (
        <div style={{
          position: 'fixed',
          top: '20px',
          left: '50%',
          transform: 'translateX(-50%)',
          backgroundColor: '#0a2540',
          color: '#ffd56b',
          padding: '12px 24px',
          borderRadius: '12px',
          fontWeight: 'bold',
          zIndex: 9999,
          boxShadow: '0 8px 24px rgba(0,0,0,0.3)'
        }}>
          {toastMessage}
        </div>
      )}

      {/* App Header */}
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AgentServicesMenu defaultNetwork={settings.defaultProvider} transactionPending={!!pendingConfirmation || startingUssd || savingTransaction} onStartFinancial={startFinancialService}
              navigation={<>
                {([
                  { id: 'transactions', label: 'History', icon: History },
                  { id: 'closing', label: 'Closing', icon: ClipboardCheck },
                  { id: 'settings', label: 'Settings', icon: Settings }
                ] as const).map(item => <button key={item.id} type="button" disabled={!premiumActive}
                  aria-current={tab === item.id ? 'page' : undefined} onClick={() => setTab(item.id)}>
                  <item.icon size={19} aria-hidden="true" /><span>{item.label}</span>
                </button>)}
                <button type="button" disabled={!premiumActive} aria-label={`Switch to ${isDark ? 'light' : 'dark'} mode`}
                  onClick={() => void saveTheme(isDark ? 'LIGHT' : 'DARK')}>
                  {isDark ? <Sun size={19} aria-hidden="true" /> : <Moon size={19} aria-hidden="true" />}
                  <span>{isDark ? 'Light' : 'Dark'}</span>
                </button>
              </>} />
            <h1 style={{ fontSize: '22px', fontWeight: '800', color: 'var(--heading)' }}>MoMo Agent Manager</h1>
          </div>
          <p style={{ fontSize: '13px', color: 'var(--muted)' }}>Agent: {settings.companyName || settings.agentName}</p>
        </div>
      </header>

      {/* TAB CONTENT: HOME */}
      {tab === 'home' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Working capital and transaction fields */}
          <div style={{ background: '#0a2540', color: '#fff', padding: '20px', borderRadius: '18px' }}>
            <div className="home-balance-row">
              <div>
                <p className="home-balance-label">TOTAL CAPITAL</p>
                <h2 className="home-capital-amount">{pesewasToGhc(balance.cashPesewas + balance.floatPesewas)}</h2>
              </div>
              <div>
                <p className="home-balance-label">PHYSICAL CASH</p>
                <p className="home-balance-amount">{pesewasToGhc(balance.cashPesewas)}</p>
              </div>
              <div>
                <p className="home-balance-label">MOMO FLOAT</p>
                <p className="home-balance-amount">{pesewasToGhc(balance.floatPesewas)}</p>
              </div>
            </div>
            {!activeAction && <div className="home-transaction-fields">
              <TransactionAmountInput ref={amountFieldRef} value={amountInput} phoneConfirmed={/^0[0-9]{9}$/.test(phoneInput)} onChange={setAmountInput} />
              <CustomerNumberInput inputRef={customerFieldRef} autoFocus value={phoneInput} numbers={savedCustomers} customerNames={savedCustomerNames} onChange={updateCustomerPhone}
                onRemember={rememberCustomer} onSelect={() => amountFieldRef.current?.focus()} onClear={clearTransactionForm} />
            </div>}
          </div>

          {/* Large Action Buttons */}
          <div className="home-action-buttons" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '12px' }}>
            <button
              disabled={startingUssd || savingTransaction || !!pendingConfirmation}
              onClick={() => startCashTransaction('CASH_IN')}
              style={{
                height: '70px',
                background: '#1b5e20',
                color: '#fff',
                border: 'none',
                borderRadius: '16px',
                fontSize: '18px',
                fontWeight: 'bold',
                cursor: 'pointer'
              }}
            >
              📥 CASH IN (Deposit)
            </button>
            <button disabled={!premiumActive || startingUssd || savingTransaction || !!pendingConfirmation}
              onClick={() => startCashTransaction('CASH_OUT')}
              style={{
                height: '70px',
                background: '#d84315',
                color: '#fff',
                border: 'none',
                borderRadius: '16px',
                fontSize: '18px',
                fontWeight: 'bold',
                cursor: 'pointer'
              }}
            >
              📤 CASH OUT (Withdraw)
            </button>
            <button type="button" disabled={!premiumActive || startingUssd || savingTransaction || !!pendingConfirmation}
              onClick={() => void startHomeFinancialService('AIRTIME')}
              style={{ height: '70px', background: '#0a2540', color: '#fff', border: 'none', borderRadius: '16px', fontSize: '18px', fontWeight: 'bold', cursor: 'pointer' }}>
              📱 AIRTIME
            </button>
            <button type="button" disabled={!premiumActive || startingUssd || savingTransaction || !!pendingConfirmation}
              onClick={() => void startHomeFinancialService('PAY_TO_AGENT')}
              style={{ height: '70px', background: '#0a2540', color: '#fff', border: 'none', borderRadius: '16px', fontSize: '18px', fontWeight: 'bold', cursor: 'pointer' }}>
              💸 PAY TO AGENT
            </button>
            <button type="button" disabled={!premiumActive || startingUssd || savingTransaction || !!pendingConfirmation}
              onClick={() => void startHomeFinancialService('BUNDLE')}
              style={{ gridColumn: '1 / -1', height: '70px', background: '#0a2540', color: '#fff', border: 'none', borderRadius: '16px', fontSize: '18px', fontWeight: 'bold', cursor: 'pointer' }}>
              📦 BUNDLE
            </button>
          </div>

          {/* Today's Summary */}
          <div style={{ background: 'var(--surface)', padding: '16px', borderRadius: '16px', border: '1px solid var(--border)' }}>
            <h3 style={{ fontSize: '15px', fontWeight: 'bold', marginBottom: '12px' }}>Today's Summary</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px' }}>
              <div>
                <span style={{ fontSize: '11px', color: 'var(--muted)' }}>Cash Received</span>
                <p style={{ fontSize: '16px', fontWeight: 'bold', color: 'var(--success)' }}>{pesewasToGhc(todaySummary.cashReceived)}</p>
              </div>
              <div>
                <span style={{ fontSize: '11px', color: 'var(--muted)' }}>Cash Paid</span>
                <p style={{ fontSize: '16px', fontWeight: 'bold', color: 'var(--cash-out)' }}>{pesewasToGhc(todaySummary.cashPaid)}</p>
              </div>
              <div>
                <span style={{ fontSize: '11px', color: 'var(--muted)' }}>Transactions</span>
                <p style={{ fontSize: '16px', fontWeight: 'bold' }}>{todaySummary.count}</p>
              </div>
              <div>
                <span style={{ fontSize: '11px', color: 'var(--muted)' }}>Airtime</span>
                <p style={{ fontSize: '16px', fontWeight: 'bold' }}>{pesewasToGhc(todaySummary.airtime)}</p>
              </div>
              <div>
                <span style={{ fontSize: '11px', color: 'var(--muted)' }}>Pay to Agent</span>
                <p style={{ fontSize: '16px', fontWeight: 'bold' }}>{pesewasToGhc(todaySummary.payToAgent)}</p>
              </div>
            </div>
          </div>

          {/* Recent 5 Transactions */}
          <div>
            <h3 style={{ fontSize: '16px', fontWeight: 'bold', marginBottom: '10px' }}>Recent Transactions</h3>
            {transactions.slice(0, 5).map(tx => (
              <div
                key={tx.id}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedTransaction(tx)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedTransaction(tx); } }}
                style={{
                  background: 'var(--surface)',
                  padding: '12px',
                  borderRadius: '12px',
                  border: '1px solid var(--border)',
                  marginBottom: '8px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  cursor: 'pointer'
                }}
              >
                <div>
                  <span style={{ fontWeight: 'bold', fontSize: '14px' }}>{tx.customerPhone || 'Withdraw Commission'} ({tx.provider})</span>
                  <p style={{ fontSize: '11px', color: 'var(--muted)' }}>
                    {tx.reference} • {tx.smsTime || formatTimeOnly(tx.createdAt)}
                    {tx.rawSmsBody ? ' • Tap for SMS detail' : ''}
                  </p>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <p style={{ fontWeight: 'bold', color: tx.transactionType === 'CASH_OUT' ? 'var(--cash-out)' : 'var(--success)' }}>
                    {tx.transactionType === 'CASH_OUT' ? '-' : '+'} {pesewasToGhc(tx.amountPesewas)}
                  </p>
                  <span style={{ fontSize: '10px', fontWeight: 'bold', padding: '2px 6px', borderRadius: '4px', background: tx.status === 'SUCCESSFUL' ? 'var(--success-soft)' : 'var(--danger-soft)', color: tx.status === 'SUCCESSFUL' ? 'var(--success)' : 'var(--danger)' }}>
                    {tx.status}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB CONTENT: TRANSACTIONS (Search & Filtering) */}
      {tab === 'transactions' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div className="agent-service-heading">
            <h2 style={{ fontSize: '18px', fontWeight: 'bold' }}>History</h2>
            <button type="button" className="agent-menu-trigger" aria-label="Close History" onClick={() => setTab('home')}><X size={22} aria-hidden="true" /></button>
          </div>
          {/* Search Box */}
          <input
            type="text"
            placeholder="Search by customer phone or reference (EA-...)"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            style={{
              width: '100%',
              padding: '12px',
              borderRadius: '12px',
              border: '1px solid var(--border)',
              fontSize: '14px'
            }}
          />

          {/* Filter Chips: Types */}
          <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '4px' }}>
            <button disabled={!premiumActive}
              onClick={() => setTypeFilter(null)}
              style={{ padding: '6px 12px', borderRadius: '20px', border: '1px solid var(--border)', background: typeFilter === null ? '#0a2540' : 'var(--surface)', color: typeFilter === null ? '#fff' : 'var(--text)', cursor: 'pointer' }}
            >
              All Types
            </button>
            <button disabled={!premiumActive}
              onClick={() => setTypeFilter('CASH_IN')}
              style={{ padding: '6px 12px', borderRadius: '20px', border: '1px solid var(--border)', background: typeFilter === 'CASH_IN' ? '#1b5e20' : 'var(--surface)', color: typeFilter === 'CASH_IN' ? '#fff' : 'var(--text)', cursor: 'pointer' }}
            >
              Cash In
            </button>
            <button disabled={!premiumActive}
              onClick={() => setTypeFilter('CASH_OUT')}
              style={{ padding: '6px 12px', borderRadius: '20px', border: '1px solid var(--border)', background: typeFilter === 'CASH_OUT' ? '#d84315' : 'var(--surface)', color: typeFilter === 'CASH_OUT' ? '#fff' : 'var(--text)', cursor: 'pointer' }}
            >
              Cash Out
            </button>
            {(['PAY_TO_AGENT', 'AIRTIME', 'WITHDRAW_COMMISSION'] as const).map(type => <button disabled={!premiumActive} key={type} onClick={() => setTypeFilter(type)}
              style={{ padding: '6px 12px', borderRadius: '20px', border: '1px solid var(--border)', background: typeFilter === type ? '#0a2540' : 'var(--surface)', color: typeFilter === type ? '#fff' : 'var(--text)' }}>
              {type === 'PAY_TO_AGENT' ? 'Pay To Agent' : type === 'WITHDRAW_COMMISSION' ? 'Withdraw Commission' : 'Airtime'}
            </button>)}
          </div>

          {/* Filter Chips: Date Range */}
          <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '4px' }}>
            {(['ALL_TIME', 'TODAY', 'YESTERDAY', 'LAST_7_DAYS', 'THIS_MONTH', 'CUSTOM'] as DateRangePreset[]).map(preset => (
              <button disabled={!premiumActive}
                key={preset}
                onClick={() => {
                  if (preset === 'CUSTOM') {
                    setShowCustomDateModal(true);
                  } else {
                    setDatePreset(preset);
                  }
                }}
                style={{
                  padding: '6px 12px',
                  borderRadius: '20px',
                  border: '1px solid var(--border)',
                  background: datePreset === preset ? '#e5a910' : 'var(--surface)',
                  color: datePreset === preset ? '#000' : 'var(--text)',
                  fontWeight: datePreset === preset ? 'bold' : 'normal',
                  cursor: 'pointer'
                }}
              >
                {preset === 'CUSTOM' ? `Custom: ${customStart}` : preset.replace('_', ' ')}
              </button>
            ))}
          </div>

          {/* Filter Summary Banner */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--surface-soft)', padding: '10px 14px', borderRadius: '10px', fontSize: '13px' }}>
            <span>Found <b>{filteredTransactions.length}</b> transactions</span>
            <span>Total Vol: <b>{pesewasToGhc(filteredTransactions.reduce((s, t) => s + (t.status === 'SUCCESSFUL' ? t.amountPesewas : 0), 0))}</b></span>
          </div>

          {/* Transactions List */}
          <div>
            {filteredTransactions.length === 0 ? (
              <p style={{ textAlign: 'center', padding: '40px', color: 'var(--muted)' }}>No matching transactions found.</p>
            ) : (
              filteredTransactions.map(tx => (
                <div
                  key={tx.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedTransaction(tx)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedTransaction(tx); } }}
                  style={{
                    background: 'var(--surface)',
                    padding: '14px',
                    borderRadius: '12px',
                    border: '1px solid var(--border)',
                    marginBottom: '8px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    cursor: 'pointer'
                  }}
                >
                  <div>
                    <span style={{ fontWeight: 'bold', fontSize: '15px' }}>
                      {tx.customerPhone || 'Withdraw Commission'} ({tx.networkLabel || tx.provider})
                    </span>
                    <p style={{ fontSize: '12px' }}>
                      {tx.transactionType.replace(/_/g, ' ')}
                      {tx.externalTransactionId ? ` • ID: ${tx.externalTransactionId}` : ''}
                    </p>
                    <p style={{ fontSize: '12px', color: 'var(--muted)', overflowWrap: 'break-word', wordBreak: 'break-word' }}>
                      {tx.reference} • {tx.smsDate && tx.smsTime ? `${tx.smsDate} ${tx.smsTime}` : formatDisplayDate(tx.createdAt)}
                      {tx.walletBalancePesewas !== undefined ? ` • Bal: ${pesewasToGhc(tx.walletBalancePesewas)}` : ''}
                    </p>
                    {tx.notes && <p style={{ fontSize: '11px', color: 'var(--muted)' }}>Note: {tx.notes}</p>}
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <p style={{ fontWeight: 'bold', fontSize: '16px', color: tx.transactionType === 'CASH_OUT' ? 'var(--cash-out)' : 'var(--success)' }}>
                      {tx.transactionType === 'CASH_OUT' ? '-' : '+'} {pesewasToGhc(tx.amountPesewas)}
                    </p>
                    <span style={{ fontSize: '10px', fontWeight: 'bold', padding: '3px 8px', borderRadius: '4px', background: tx.status === 'SUCCESSFUL' ? 'var(--success-soft)' : 'var(--danger-soft)', color: tx.status === 'SUCCESSFUL' ? 'var(--success)' : 'var(--danger)' }}>
                      {tx.status}
                    </span>
                    <div style={{ display: 'flex', gap: '8px', marginTop: '10px', justifyContent: 'flex-end' }} onClick={e => e.stopPropagation()}>
                      <button className="history-action" disabled={!premiumActive || (historyBusy)} onClick={() => { setEditingTransaction(tx); setEditedStatus(tx.status); }}>Edit</button>
                      <button className="history-action" disabled={!premiumActive || (historyBusy)} style={{ color: 'var(--danger)' }} onClick={() => {
                        if (window.confirm(`Delete ${tx.reference}? Its balance effect will be reversed. This changes your records only.`)) void changeHistory(tx.reference);
                      }}>Delete</button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB CONTENT: DAILY CLOSING */}
      {tab === 'closing' && (
        <div style={{ background: 'var(--surface)', padding: '20px', borderRadius: '16px', border: '1px solid var(--border)' }}>
          <div className="agent-service-heading">
            <h2 style={{ fontSize: '18px', fontWeight: 'bold' }}>Daily Reconciliation & Closing</h2>
            <button type="button" className="agent-menu-trigger" aria-label="Close Closing" onClick={() => setTab('home')}><X size={22} aria-hidden="true" /></button>
          </div>
          <p style={{ fontSize: '13px', color: 'var(--muted)', marginBottom: '16px' }}>Count your cash and check SIM float for {todayDateString()}.</p>

          <div style={{ marginBottom: '16px' }}>
            <label style={{ display: 'block', fontWeight: 'bold', fontSize: '14px', marginBottom: '6px' }}>
              Counted Physical Cash in Drawer (GH₵) (Book expected: {pesewasToGhc(balance.cashPesewas)})
            </label>
            <input
              type="number"
              placeholder={pesewasToGhc(balance.cashPesewas, false)}
              value={countedCashText}
              onChange={e => setCountedCashText(e.target.value)}
              style={{ width: '100%', padding: '12px', borderRadius: '10px', border: '1px solid var(--border)' }}
            />
          </div>

          <div style={{ marginBottom: '16px' }}>
            <label style={{ display: 'block', fontWeight: 'bold', fontSize: '14px', marginBottom: '6px' }}>
              Counted MoMo Float on SIM (GH₵) (Book expected: {pesewasToGhc(balance.floatPesewas)})
            </label>
            <input
              type="number"
              placeholder={pesewasToGhc(balance.floatPesewas, false)}
              value={countedFloatText}
              onChange={e => setCountedFloatText(e.target.value)}
              style={{ width: '100%', padding: '12px', borderRadius: '10px', border: '1px solid var(--border)' }}
            />
          </div>

          <div style={{ marginBottom: '16px' }}>
            <label style={{ display: 'block', fontWeight: 'bold', fontSize: '14px', marginBottom: '6px' }}>Closing Notes</label>
            <input
              type="text"
              placeholder="e.g. Reconciled with drawer"
              value={closingNotes}
              onChange={e => setClosingNotes(e.target.value)}
              style={{ width: '100%', padding: '12px', borderRadius: '10px', border: '1px solid var(--border)' }}
            />
          </div>

          <button disabled={!premiumActive}
            onClick={async () => {
              const cCash = countedCashText ? ghcInputToPesewas(countedCashText) : balance.cashPesewas;
              const cFloat = countedFloatText ? ghcInputToPesewas(countedFloatText) : balance.floatPesewas;
              const result = await db.recordDailyClosingAtomic({
                closingDate: todayDateString(),
                countedCashPesewas: cCash,
                countedFloatPesewas: cFloat,
                notes: closingNotes
              });
              if (!result.success) { showToast(result.error || 'Could not save closing.'); return; }
              refreshData();
              showToast('📋 Daily closing saved successfully!');
              setTab('home');
            }}
            style={{ width: '100%', padding: '14px', background: '#0a2540', color: '#fff', border: 'none', borderRadius: '12px', fontWeight: 'bold', cursor: 'pointer', fontSize: '16px' }}
          >
            Archive Daily Closing
          </button>
        </div>
      )}

      {/* TAB CONTENT: SETTINGS & BACKUP */}
      {tab === 'settings' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div className="agent-service-heading">
            <h2 style={{ fontSize: '18px', fontWeight: 'bold' }}>Settings</h2>
            <button type="button" className="agent-menu-trigger" aria-label="Close Settings" onClick={() => setTab('home')}><X size={22} aria-hidden="true" /></button>
          </div>
          <AgentProfileForm initial={settings} onSave={async profile => {
            await db.setAgentProfile(profile); refreshData();
          }} />
          <SecuritySettings onSignOut={onSignOut} transactionPending={!!pendingConfirmation || startingUssd || savingTransaction} />
          <SmsAutoDetectSettings db={db} customerPhone={phoneInput} onTransactionsSynced={refreshData} onAutoDetectChanged={setAutoDetectSmsEnabled} />
          <UssdSettings />
          <section className="account-card">
            <h3 style={{ fontSize: '16px', fontWeight: 'bold', marginBottom: '6px' }}>Input alarms</h3>
            <p className="account-hint">Sounds for customer number confirmation and amount reminders. Enabled by default.</p>
            <button type="button" role="switch" aria-checked={alarmsEnabled} aria-label="Input alarms"
              className="account-secondary" onClick={() => {
                try {
                  setAlarmsEnabled(!alarmsEnabled);
                  setAlarmPreference(!alarmsEnabled);
                } catch { showToast('Could not save the alarm setting. Please try again.'); }
              }}>{alarmsEnabled ? '🔔 Disable alarms' : '🔕 Enable alarms'}</button>
          </section>
          {/* Transaction Amount Limit Box */}
          <div style={{ background: 'var(--surface)', padding: '20px', borderRadius: '16px', border: '1px solid var(--border)' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 'bold', marginBottom: '6px' }}>⚠️ Transaction Amount Limit</h3>
            <p style={{ fontSize: '13px', color: 'var(--muted)', marginBottom: '12px' }}>
              Prompt for confirmation before continuing when a transaction is equal to or above this amount (leave empty to disable).
            </p>
            <label htmlFor="tx-amount-limit" style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>
              Limit Amount (GH₵)
            </label>
            <input
              id="tx-amount-limit"
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              placeholder="e.g. 1000"
              value={amountLimitInput}
              onChange={event => {
                const val = event.target.value;
                setAmountLimitInput(val);
                try { localStorage.setItem('easoft_transaction_amount_limit_ghc_v1', val); } catch { /* ignore */ }
              }}
              style={{ width: '100%', padding: '10px', borderRadius: '10px', border: '1px solid var(--border)', fontSize: '16px' }}
            />
          </div>

          {/* Backup & Restore Box */}
          <div style={{ background: 'var(--surface)', padding: '20px', borderRadius: '16px', border: '1px solid var(--border)' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 'bold', marginBottom: '6px' }}>💾 Backup & Restore Database</h3>
            <p style={{ fontSize: '13px', color: 'var(--muted)', marginBottom: '14px' }}>
              Download a backup of your records and restore it anytime.
            </p>

            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <button disabled={!premiumActive}
                onClick={handleExportBackup}
                style={{ padding: '12px 18px', background: '#0a2540', color: '#fff', border: 'none', borderRadius: '10px', fontWeight: 'bold', cursor: 'pointer' }}
              >
                📥 Download Backup (.json)
              </button>
              <label
                style={{
                  padding: '12px 18px',
                  background: '#1b5e20',
                  color: '#fff',
                  borderRadius: '10px',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  display: 'inline-block'
                }}
              >
                📤 Restore from Backup File
                <input type="file" accept=".json" onChange={handleFileImport} style={{ display: 'none' }}
                  onClick={async event => {
                    const openPicker = (window as unknown as {
                      showOpenFilePicker?: (opts: {
                        multiple?: boolean;
                        types: Array<{ description: string; accept: Record<string, string[]> }>;
                      }) => Promise<Array<{ getFile: () => Promise<File> }>>;
                    }).showOpenFilePicker;
                    if (typeof openPicker !== 'function') return;
                    event.preventDefault();
                    try {
                      const [handle] = await openPicker({
                        multiple: false,
                        types: [{ description: 'JSON Backup File', accept: { 'application/json': ['.json'] } }]
                      });
                      const file = await handle.getFile();
                      const text = await file.text();
                      const parsed = JSON.parse(text);
                      if (!parsed.transactions) {
                        showToast('❌ Invalid backup format');
                        return;
                      }
                      setRestoreModalData(parsed);
                    } catch (err: any) {
                      if (err?.name === 'AbortError') return;
                      showToast('❌ Failed to read JSON file: ' + (err?.message || 'Unknown error'));
                    }
                  }} />
              </label>
            </div>
          </div>

          {/* Theme Settings Box */}
          <div style={{ background: 'var(--surface)', padding: '20px', borderRadius: '16px', border: '1px solid var(--border)' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 'bold', marginBottom: '6px' }}>🎨 Theme Appearance</h3>
            <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
              {(['LIGHT', 'DARK', 'SYSTEM'] as ThemeMode[]).map(mode => (
                <button disabled={!premiumActive}
                  key={mode}
                  onClick={() => { void saveTheme(mode); }}
                  style={{
                    flex: 1,
                    padding: '12px',
                    borderRadius: '10px',
                    border: '1px solid var(--border)',
                    background: settings.themeMode === mode ? '#0a2540' : 'var(--surface)',
                    color: settings.themeMode === mode ? '#fff' : 'var(--text)',
                    fontWeight: 'bold',
                    cursor: 'pointer'
                  }}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          {/* Reset All Data */}
          <button disabled={!premiumActive}
            onClick={async () => {
              if (window.confirm('Are you sure you want to reset all your records? Export a backup first.')) {
                try { await db.resetAllData(); }
                catch (error) { showToast(error instanceof Error ? error.message : 'Could not reset data.'); return; }
                refreshData();
                showToast('All data has been reset.');
              }
            }}
            style={{ padding: '12px', background: 'transparent', color: 'var(--danger)', border: '1px solid var(--danger)', borderRadius: '10px', cursor: 'pointer', fontWeight: 'bold' }}
          >
            ⚠️ Reset Local Database
          </button>
        </div>
      )}

      {/* MODAL: CASH IN / CASH OUT FORM */}
      {editingTransaction && <div className="agent-service-overlay">
        <section className="account-card agent-service-dialog" role="dialog" aria-modal="true" aria-labelledby="edit-transaction-title">
          <h2 id="edit-transaction-title">Edit transaction</h2>
          <p className="account-hint">{editingTransaction.reference} · {pesewasToGhc(editingTransaction.amountPesewas)}</p>
          <p className="account-hint">Changing the status corrects your cash and float balances. It does not change the carrier transaction.</p>
          <form className="account-form" onSubmit={event => { event.preventDefault(); void changeHistory(editingTransaction.reference, editedStatus); }}>
            <label>Status<select autoFocus value={editedStatus} disabled={historyBusy} onChange={event => setEditedStatus(event.target.value as TransactionStatus)}>
              {(['SUCCESSFUL', 'FAILED', 'CANCELLED', 'REVERSED'] as const).map(status => <option key={status} value={status}>{status}</option>)}
            </select></label>
            <button className="account-primary" disabled={!premiumActive || (historyBusy)}>{historyBusy ? 'Saving…' : 'Save changes'}</button>
            <button type="button" className="account-secondary" disabled={!premiumActive || (historyBusy)} onClick={() => setEditingTransaction(null)}>Cancel</button>
          </form>
        </section>
      </div>}
      {activeAction && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '16px' }}>
          <div style={{ background: 'var(--surface)', width: '100%', maxWidth: '450px', maxHeight: '90dvh', overflowY: 'auto', padding: '24px', borderRadius: '20px', color: 'var(--text)' }}>
            <h2 style={{ fontSize: '20px', fontWeight: 'bold', marginBottom: '14px' }}>
              {activeAction === 'CASH_IN' ? '📥 Record Cash In (Deposit)' : '📤 Record Cash Out (Withdrawal)'}
            </h2>

            <div className="home-transaction-fields" style={{ marginBottom: '14px' }}>
              <TransactionAmountInput ref={amountFieldRef} value={amountInput} phoneConfirmed={/^0[0-9]{9}$/.test(phoneInput)} onChange={setAmountInput} />
              <CustomerNumberInput inputRef={customerFieldRef} autoFocus value={phoneInput} numbers={savedCustomers} customerNames={savedCustomerNames} onChange={updateCustomerPhone}
                onRemember={rememberCustomer} onSelect={() => amountFieldRef.current?.focus()} onClear={clearTransactionForm} />
            </div>

            <div style={{ marginBottom: '14px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '4px' }}>Detected network (check the agent SIM)</label>
              <div style={{ display: 'flex', gap: '8px' }}>
                {(['MTN', 'Telecel', 'AT'] as const).map(p => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setProviderInput(p)}
                    style={{
                      flex: 1,
                      padding: '8px',
                      borderRadius: '8px',
                      border: '1px solid var(--border)',
                      background: providerInput === p ? '#0a2540' : 'var(--surface)',
                      color: providerInput === p ? '#fff' : 'var(--text)',
                      fontWeight: 'bold',
                      cursor: 'pointer'
                    }}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '20px' }}>
              {UssdService.isAndroid() && UssdService.configurationError(providerInput, activeAction) && <div style={{ fontSize: '13px' }}>
                <p>{UssdService.configurationError(providerInput, activeAction)}</p>
                <button onClick={() => { setActiveAction(null); setTab('settings'); }}>Set up Android USSD</button>
              </div>}
              {!UssdService.isAndroid() && <p style={{ fontSize: '13px' }}>USSD assistance requires the installed Android app. You can record a completed transaction here manually.</p>}
              <button
                onClick={() => handleInitiateTransaction(true)}
                disabled={startingUssd || !UssdService.isAndroid() || !!UssdService.configurationError(providerInput, activeAction)}
                style={{ padding: '12px', background: activeAction === 'CASH_IN' ? '#1b5e20' : '#d84315', color: '#fff', border: 'none', borderRadius: '12px', fontWeight: 'bold', cursor: 'pointer' }}
              >
                {startingUssd ? 'Starting USSD…' : 'Start Android USSD'}
              </button>
              <button
                onClick={() => handleInitiateTransaction(false)}
                disabled={startingUssd}
                style={{ padding: '12px', background: '#0a2540', color: '#fff', border: 'none', borderRadius: '12px', fontWeight: 'bold', cursor: 'pointer' }}
              >
                Record Directly (No USSD)
              </button>
              <button
                onClick={() => setActiveAction(null)}
                disabled={startingUssd}
                style={{ padding: '10px', background: 'transparent', color: 'var(--muted)', border: 'none', cursor: 'pointer' }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: WAS THE TRANSACTION SUCCESSFUL? */}
      {pendingConfirmation && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2000, padding: '16px' }}>
          <div style={{ background: 'var(--surface)', width: '100%', maxWidth: '420px', padding: '24px', borderRadius: '20px', textAlign: 'center', color: 'var(--text)' }}>
            <h2 style={{ fontSize: '20px', fontWeight: 'bold', marginBottom: '8px' }}>Carrier result</h2>
            <div style={{ background: 'var(--surface-soft)', padding: '14px', borderRadius: '12px', textAlign: 'left', marginBottom: '16px', fontSize: '13px' }}>
              <p><b>Type:</b> {pendingConfirmation.type}</p>
              <p><b>{pendingConfirmation.type === 'WITHDRAW_COMMISSION' ? 'Account:' : 'Customer:'}</b> {pendingConfirmation.phone || 'Agent commission'} ({pendingConfirmation.provider})</p>
              <p><b>Amount:</b> <span style={{ fontSize: '16px', fontWeight: 'bold', color: 'var(--heading)' }}>{pesewasToGhc(pendingConfirmation.amountPesewas)}</span></p>
              <p><b>App reference:</b> {pendingConfirmation.reference}</p>
              {pendingConfirmation.ussdReference && <p><b>USSD Reference:</b> {pendingConfirmation.ussdReference}</p>}
            </div>

            {pendingConfirmation.ussdStarted && matchedCarrierResult(carrierResult, pendingConfirmation.reference) && <button disabled={savingTransaction} onClick={() => handleCompleteConfirmation(matchedCarrierResult(carrierResult, pendingConfirmation.reference)!)}>{savingTransaction ? 'Saving…' : 'Retry saving carrier result'}</button>}

            {(!matchedCarrierResult(carrierResult, pendingConfirmation.reference) || !autoDetectSmsEnabled) && <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <button
                onClick={() => handleCompleteConfirmation('SUCCESSFUL')}
                disabled={savingTransaction}
                style={{ padding: '14px', background: '#1b5e20', color: '#fff', border: 'none', borderRadius: '12px', fontWeight: 'bold', fontSize: '16px', cursor: 'pointer' }}
              >
                {savingTransaction ? 'Saving…' : 'Carrier says successful — Save'}
              </button>
              <button
                onClick={() => handleCompleteConfirmation('FAILED')}
                disabled={savingTransaction}
                style={{ padding: '12px', background: 'transparent', color: 'var(--danger)', border: '1px solid var(--danger)', borderRadius: '12px', fontWeight: 'bold', cursor: 'pointer' }}
              >
                FAILED / CANCELLED
              </button>
            </div>}
          </div>
        </div>
      )}

      {/* MODAL: CONFIRM RESTORE */}
      {restoreModalData && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2000, padding: '16px' }}>
          <div style={{ background: 'var(--surface)', width: '100%', maxWidth: '450px', padding: '24px', borderRadius: '20px', color: 'var(--text)' }}>
            <h2 style={{ fontSize: '18px', fontWeight: 'bold', marginBottom: '8px' }}>Confirm Database Restore</h2>
            <p style={{ fontSize: '13px', color: 'var(--muted)', marginBottom: '14px' }}>
              Found {restoreModalData.transactions?.length || 0} transactions in backup from {restoreModalData.exportedAt ? formatDisplayDate(restoreModalData.exportedAt) : 'unknown date'}.
            </p>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', marginBottom: '8px', cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="mode"
                  checked={restoreMode === 'MERGE'}
                  onChange={() => setRestoreMode('MERGE')}
                />
                <span style={{ marginLeft: '8px', fontWeight: 'bold' }}>Merge (Safe)</span>
                <p style={{ marginLeft: '24px', fontSize: '12px', color: 'var(--muted)' }}>Imports missing records, keeps existing.</p>
              </label>

              <label style={{ display: 'block', cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="mode"
                  checked={restoreMode === 'OVERWRITE'}
                  onChange={() => setRestoreMode('OVERWRITE')}
                />
                <span style={{ marginLeft: '8px', fontWeight: 'bold', color: 'var(--danger)' }}>Overwrite</span>
                <p style={{ marginLeft: '24px', fontSize: '12px', color: 'var(--muted)' }}>Wipes existing database and restores backup state.</p>
              </label>
            </div>

            <div style={{ display: 'flex', gap: '8px' }}>
              <button disabled={!premiumActive}
                onClick={handleConfirmRestore}
                style={{ flex: 1, padding: '12px', background: restoreMode === 'OVERWRITE' ? '#c62828' : '#0a2540', color: '#fff', border: 'none', borderRadius: '10px', fontWeight: 'bold', cursor: 'pointer' }}
              >
                Confirm Restore
              </button>
              <button disabled={!premiumActive}
                onClick={() => setRestoreModalData(null)}
                style={{ flex: 1, padding: '12px', background: 'var(--neutral)', border: 'none', borderRadius: '10px', cursor: 'pointer' }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: TRANSACTION DETAIL (AUTO MESSAGE & EXTRACTED FIELDS) */}
      {selectedTransaction && (
        <div
          onClick={() => setSelectedTransaction(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1500, padding: '16px' }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: 'var(--surface)', width: '100%', maxWidth: '420px', padding: '20px', borderRadius: '16px', color: 'var(--text)', border: '1px solid var(--border)' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 'bold' }}>Transaction Details</h3>
              <button type="button" className="agent-menu-trigger" aria-label="Close Details" onClick={() => setSelectedTransaction(null)}>
                <X size={20} aria-hidden="true" />
              </button>
            </div>

            {selectedTransaction.rawSmsBody && (
              <div style={{ padding: '12px', borderRadius: '10px', background: 'var(--neutral)', marginBottom: '14px', fontSize: '13px', lineHeight: 1.5 }}>
                <div style={{ fontSize: '11px', fontWeight: 'bold', color: 'var(--muted)', marginBottom: '4px' }}>AUTO MESSAGE (MobileMoney SMS)</div>
                <div>{selectedTransaction.rawSmsBody}</div>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', fontSize: '13px', marginBottom: '16px' }}>
              <div>
                <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>Customer Number</span>
                <strong>{selectedTransaction.customerPhone || 'Withdraw Commission'}</strong>
              </div>
              {selectedTransaction.customerName && (
                <div>
                  <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>Customer Name</span>
                  <strong>{selectedTransaction.customerName}</strong>
                </div>
              )}
              <div>
                <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>Transaction Type</span>
                <strong>{selectedTransaction.transactionType.replace(/_/g, ' ')}</strong>
              </div>
              <div>
                <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>Amount</span>
                <strong>{pesewasToGhc(selectedTransaction.amountPesewas)}</strong>
              </div>
              <div>
                <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>Network</span>
                <strong>{selectedTransaction.networkLabel || selectedTransaction.provider}</strong>
              </div>
              <div>
                <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>Status</span>
                <strong>{selectedTransaction.status}</strong>
              </div>
              {selectedTransaction.externalTransactionId && (
                <div>
                  <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>Transaction ID</span>
                  <strong>{selectedTransaction.externalTransactionId}</strong>
                </div>
              )}
              <div>
                <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>Local Reference</span>
                <strong>{selectedTransaction.reference}</strong>
              </div>
              <div>
                <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>Date &amp; Time</span>
                <strong>
                  {selectedTransaction.smsDate && selectedTransaction.smsTime
                    ? `${selectedTransaction.smsDate} ${selectedTransaction.smsTime}`
                    : formatDisplayDate(selectedTransaction.createdAt)}
                </strong>
              </div>
              {selectedTransaction.walletBalancePesewas !== undefined && (
                <div>
                  <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>New Wallet Balance</span>
                  <strong style={{ wordBreak: 'break-word', overflowWrap: 'break-word' }}>{pesewasToGhc(selectedTransaction.walletBalancePesewas)}</strong>
                </div>
              )}
            </div>

            {!selectedTransaction.rawSmsBody && selectedTransaction.notes && (
              <p style={{ fontSize: '12px', color: 'var(--muted)', marginBottom: '14px' }}>Note: {selectedTransaction.notes}</p>
            )}

            <button
              type="button"
              onClick={() => setSelectedTransaction(null)}
              style={{ width: '100%', padding: '10px', background: '#0a2540', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer' }}
            >
              Close
            </button>
          </div>
        </div>
      )}

      {/* MODAL: CUSTOM DATE RANGE */}
      {showCustomDateModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1500, padding: '16px' }}>
          <div style={{ background: 'var(--surface)', width: '100%', maxWidth: '380px', padding: '20px', borderRadius: '16px', color: 'var(--text)' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 'bold', marginBottom: '12px' }}>Custom Date Range</h3>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>From Date</label>
              <input
                type="date"
                value={customStart}
                onChange={e => setCustomStart(e.target.value)}
                style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)' }}
              />
            </div>
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>To Date</label>
              <input
                type="date"
                value={customEnd}
                onChange={e => setCustomEnd(e.target.value)}
                style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)' }}
              />
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button disabled={!premiumActive}
                onClick={() => {
                  setDatePreset('CUSTOM');
                  setShowCustomDateModal(false);
                }}
                style={{ flex: 1, padding: '10px', background: '#0a2540', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer' }}
              >
                Apply
              </button>
              <button disabled={!premiumActive}
                onClick={() => setShowCustomDateModal(false)}
                style={{ flex: 1, padding: '10px', background: 'var(--neutral)', border: 'none', borderRadius: '8px', cursor: 'pointer' }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <AccessibilityDisclosureModal
        isOpen={showAccessibilityDisclosure}
        onDecline={() => setShowAccessibilityDisclosure(false)}
        onAccept={() => {
          setShowAccessibilityDisclosure(false);
          void UssdService.openSettings();
        }}
      />
    </div>
  );
}
