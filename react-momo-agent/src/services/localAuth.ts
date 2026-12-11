export interface AuthStatus {
  configured: boolean; authenticated: boolean; phone: string;
  biometricEnabled: boolean; biometricAvailable: boolean; biometricReason: string;
}
interface Credential {
  version: 1; phone: string; salt: string; hash: string; failures: number; blockedUntil: number;
}
const key = 'easoft_agent_login_v1';
const iterations = 600_000;
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const decode = (text: string) => Uint8Array.from(atob(text), char => char.charCodeAt(0));

/** Browser preview/desktop password login; Android uses its private native plugin. */
export class LocalAuth {
  private authenticated = false;
  private storage: Pick<Storage, 'getItem' | 'setItem'>;
  constructor(storage: Pick<Storage, 'getItem' | 'setItem'>) { this.storage = storage; }
  private read(): Credential | null {
    const raw = this.storage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Credential;
    if (value.version !== 1 || typeof value.phone !== 'string' || typeof value.salt !== 'string' ||
        typeof value.hash !== 'string' || !Number.isFinite(value.failures) || !Number.isFinite(value.blockedUntil)) {
      throw new Error('Could not read your saved login. Your records have not been reset.');
    }
    return value;
  }
  async getStatus(): Promise<AuthStatus> {
    const credential = this.read();
    return { configured: !!credential, authenticated: this.authenticated, phone: credential?.phone || '',
      biometricEnabled: false, biometricAvailable: false, biometricReason: 'Fingerprint sign-in is available in the Android app.' };
  }
  private async derive(password: string, salt: Uint8Array): Promise<Uint8Array> {
    if (!globalThis.crypto?.subtle) throw new Error('Secure sign-in requires the Android app or a secure browser connection.');
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: Uint8Array.from(salt), iterations, hash: 'SHA-256' }, material, 256));
  }
  async createAccount(options: { phone?: string; password: string }) {
    if (this.read()) throw new Error('An agent login already exists. Sign in with your app password.');
    const phone = options.phone?.trim() || '0241234567';
    if (!/^0\d{9}$/.test(phone)) throw new Error('Enter a valid Ghana phone number.');
    if (options.password.length < 8 || options.password.length > 128) throw new Error('Use an app password with 8 to 128 characters.');
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const hash = await this.derive(options.password, salt);
    this.storage.setItem(key, JSON.stringify({ version: 1, phone, salt: encode(salt), hash: encode(hash), failures: 0, blockedUntil: 0 }));
    this.authenticated = true;
    return this.getStatus();
  }
  async signIn(options: { phone?: string; password: string }) {
    const credential = this.read();
    if (!credential) throw new Error('Create your agent login first.');
    if (Date.now() < credential.blockedUntil) throw new Error(`Too many attempts. Try again in ${Math.ceil((credential.blockedUntil - Date.now()) / 1000)} seconds.`);
    if (options.password.length > 128) throw new Error('Phone number or password is incorrect.');
    const hash = await this.derive(options.password, decode(credential.salt));
    const expected = decode(credential.hash);
    let difference = hash.length ^ expected.length;
    for (let i = 0; i < hash.length; i++) difference |= hash[i] ^ (expected[i] ?? 0);
    const inputPhone = options.phone?.trim();
    if (difference !== 0 || (inputPhone && credential.phone && inputPhone !== credential.phone)) {
      credential.failures++;
      credential.blockedUntil = Date.now() + (credential.failures < 5 ? 0 : 30_000 * 2 ** Math.min(credential.failures - 5, 4));
      this.storage.setItem(key, JSON.stringify(credential));
      throw new Error('Phone number or password is incorrect.');
    }
    this.storage.setItem(key, JSON.stringify({ ...credential, failures: 0, blockedUntil: 0 }));
    this.authenticated = true;
    return this.getStatus();
  }
  async signOut() { this.authenticated = false; return this.getStatus(); }
  async exitApp() { try { window.close(); } catch { /* Fallback for web preview */ } }
}
