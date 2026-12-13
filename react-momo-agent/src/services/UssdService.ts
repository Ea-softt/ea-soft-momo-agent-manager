import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { emptyProfiles, transactionFields, upgradeMtnProfile, validateProfile, USSD_NETWORKS } from './ussdProfiles';
import type { UssdAction, UssdNetwork, UssdProfiles, UssdStep, UssdProfile } from './ussdProfiles';

export type UssdStatus = 'idle' | 'running' | 'awaiting_authorization' | 'needs_attention' | 'timed_out' | 'stopped' | 'successful' | 'failed' | 'completed';
export type AgentServiceAction = 'PAY_TO_AGENT' | 'AIRTIME' | 'BUNDLE' | 'BALANCE' | 'CASH_IN_COMMISSION' | 'CASH_OUT_COMMISSION' | 'WITHDRAW_COMMISSION' | 'SMALL_STATEMENT' | 'PREMIUM_CASH_IN';
export interface UssdSnapshot { status: UssdStatus; accessibilityEnabled: boolean; recordReference?: string; outcome?: string; transactionId?: string; serviceAction?: string }
export interface SimPreference { configured: boolean; label: string }
interface AgentUssdPlugin {
  startAgentService(options: { action: AgentServiceAction; network: string; phone?: string; amount?: string; recordReference?: string }): Promise<UssdSnapshot>;
  cancelPremiumCashIn(): Promise<UssdSnapshot>;
  openAgentMenu(options: { code: string; network: string }): Promise<void>;
  start(options: { code: string; network: string; phone: string; amount: string; reference: string; recordReference: string; steps: UssdStep[] }): Promise<{ status: UssdStatus }>;
  getSimPreference(options: { network: string }): Promise<SimPreference>;
  chooseSim(options: { network: string }): Promise<SimPreference>;
  getStatus(): Promise<UssdSnapshot>;
  addListener(event: 'statusChanged', callback: (snapshot: UssdSnapshot) => void): Promise<PluginListenerHandle>;
  acknowledgeResult(options: { recordReference: string }): Promise<void>;
  stop(): Promise<UssdSnapshot>;
  openAccessibilitySettings(): Promise<void>;
}
const native = registerPlugin<AgentUssdPlugin>('AgentUssd');
const storageKey = 'easoft_ussd_profiles_v1';

export const USSD_STATUS_MESSAGES: Record<UssdStatus, string> = {
  idle: 'USSD assistance is ready.',
  running: 'Entering the configured USSD steps. Complete carrier confirmation and PIN on your phone when prompted.',
  awaiting_authorization: 'Enter your PIN and complete carrier confirmation. The app is watching for the transaction result.',
  successful: 'Carrier success detected. Saving the transaction automatically…',
  failed: 'Carrier failure detected. Recording it automatically; balances stay unchanged.',
  needs_attention: 'Check the message on your phone. Complete any remaining carrier steps; if finished, select its result below. The app is still watching for the result.',
  timed_out: 'Automatic entry timed out. Check the carrier result before retrying or recording anything.',
  stopped: 'Automatic entry stopped. Check or cancel the carrier session on your phone.',
  completed: 'Carrier session finished. Read the result on your phone.'
};

export class UssdService {
  static isAndroid() { return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'; }

  static loadProfiles(): UssdProfiles {
    const profiles = emptyProfiles();
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
      for (const network of USSD_NETWORKS) {
        for (const action of ['CASH_IN', 'CASH_OUT'] as const) {
          const profile = saved?.[network]?.[action];
          if (typeof profile?.code === 'string' && typeof profile?.menu === 'string') {
            profiles[network][action] = network === 'MTN' ? upgradeMtnProfile(profile, action) : profile;
          }
        }
      }
    } catch { /* Leave unconfigured rather than guessing carrier steps. */ }
    return profiles;
  }

  static saveProfile(network: UssdNetwork, action: UssdAction, profile: UssdProfile) {
    validateProfile(profile, action);
    const profiles = this.loadProfiles();
    profiles[network][action] = profile;
    localStorage.setItem(storageKey, JSON.stringify(profiles));
  }

  static configurationError(network: string, action: UssdAction): string | undefined {
    if (!USSD_NETWORKS.includes(network as UssdNetwork)) return 'Select your agent SIM network.';
    try { validateProfile(this.loadProfiles()[network as UssdNetwork][action], action); }
    catch (error) { return error instanceof Error ? error.message : 'Complete USSD setup first.'; }
  }

  static async start(network: string, action: UssdAction, phone: string, pesewas: number, reference: string) {
    if (!this.isAndroid()) throw new Error('Automatic USSD requires the installed Android app.');
    if (!USSD_NETWORKS.includes(network as UssdNetwork)) throw new Error('Select your agent SIM network.');
    const profile = this.loadProfiles()[network as UssdNetwork][action];
    if (!profile.code || !profile.menu) throw new Error(`Set up the verified ${network} ${action === 'CASH_IN' ? 'cash-in' : 'cash-out'} menu in Settings → Android USSD first.`);
    const steps = validateProfile(profile, action);
    return native.start({ code: profile.code.trim(), network, steps, recordReference: reference, ...transactionFields(phone, pesewas, reference) });
  }

  static getStatus() { return native.getStatus(); }
  static openAgentMenu(network: UssdNetwork, code: string) {
    if (!this.isAndroid()) return Promise.reject(new Error('Open agent services in the installed Android app.'));
    return native.openAgentMenu({ network, code });
  }
  static startAgentService(action: AgentServiceAction, network: UssdNetwork, phone?: string, amount?: string, recordReference?: string) {
    if (!this.isAndroid()) return Promise.reject(new Error('Open agent services in the installed Android app.'));
    return native.startAgentService({ action, network, phone, amount, recordReference });
  }
  static startPremiumCashIn(amount: string, recordReference: string) {
    return this.startAgentService('PREMIUM_CASH_IN', 'MTN', '0541021978', amount, recordReference);
  }
  static cancelPremiumCashIn() {
    if (!this.isAndroid()) return Promise.reject(new Error('Cancel the open MTN payment in the installed Android app.'));
    return native.cancelPremiumCashIn();
  }
  static getSimPreference(network: string) { return native.getSimPreference({ network }); }
  static chooseSim(network: string) { return native.chooseSim({ network }); }
  static onStatus(callback: (snapshot: UssdSnapshot) => void) { return native.addListener('statusChanged', callback); }
  static acknowledgeResult(recordReference: string) { return native.acknowledgeResult({ recordReference }); }
  static openSettings() { return native.openAccessibilitySettings(); }
  static async stop() { if (this.isAndroid()) return native.stop(); }
}
