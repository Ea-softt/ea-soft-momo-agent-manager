import { Capacitor, registerPlugin } from '@capacitor/core';
import { emptyProfiles, transactionFields, upgradeMtnProfile, validateProfile, USSD_NETWORKS } from './ussdProfiles';
import type { UssdAction, UssdNetwork, UssdProfiles, UssdStep, UssdProfile } from './ussdProfiles';

export type UssdStatus = 'idle' | 'running' | 'awaiting_authorization' | 'needs_attention' | 'timed_out' | 'stopped';
interface AgentUssdPlugin {
  start(options: { code: string; phone: string; amount: string; reference: string; steps: UssdStep[] }): Promise<{ status: UssdStatus }>;
  getStatus(): Promise<{ status: UssdStatus; accessibilityEnabled: boolean }>;
  stop(): Promise<void>;
  openAccessibilitySettings(): Promise<void>;
}
const native = registerPlugin<AgentUssdPlugin>('AgentUssd');
const storageKey = 'easoft_ussd_profiles_v1';

export const USSD_STATUS_MESSAGES: Record<UssdStatus, string> = {
  idle: 'USSD assistance is ready.',
  running: 'Entering the configured USSD steps. Complete carrier confirmation and PIN on your phone when prompted.',
  awaiting_authorization: 'Automatic entry has stopped. Complete confirmation and PIN in the carrier prompt, then verify the result.',
  needs_attention: 'The phone menu did not match the configured steps. Automatic entry stopped. Complete or cancel the session on your phone.',
  timed_out: 'Automatic entry timed out. Check the carrier result before retrying or recording anything.',
  stopped: 'Automatic entry stopped. Check or cancel the carrier session on your phone.'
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
    return native.start({ code: profile.code.trim(), steps, ...transactionFields(phone, pesewas, reference) });
  }

  static getStatus() { return native.getStatus(); }
  static openSettings() { return native.openAccessibilitySettings(); }
  static async stop() { if (this.isAndroid()) await native.stop(); }
}
