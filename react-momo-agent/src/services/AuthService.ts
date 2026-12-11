import { Capacitor, registerPlugin } from '@capacitor/core';
import { LocalAuth } from './localAuth';
import type { AuthStatus } from './localAuth';
export type { AuthStatus } from './localAuth';

interface AuthPlugin {
  getStatus(): Promise<AuthStatus>;
  createAccount(options: { phone?: string; password: string }): Promise<AuthStatus>;
  signIn(options: { phone?: string; password: string }): Promise<AuthStatus>;
  signOut(): Promise<AuthStatus>;
  signInBiometric(): Promise<AuthStatus>;
  setBiometric(options: { enabled: boolean }): Promise<AuthStatus>;
  exitApp(): Promise<void>;
}
const native = registerPlugin<AuthPlugin>('AgentAuth');
let preview: LocalAuth | undefined;
const service = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'
  ? native : (preview ??= new LocalAuth(localStorage));
export const AuthService = {
  getStatus: () => service().getStatus(),
  createAccount: (options: { phone?: string; password: string }) => service().createAccount(options),
  signIn: (options: { phone?: string; password: string }) => service().signIn(options),
  signOut: () => service().signOut(),
  signInBiometric: () => native.signInBiometric(),
  setBiometric: (enabled: boolean) => native.setBiometric({ enabled }),
  exitApp: () => service().exitApp()
};
