export interface ActivationCredential { password: string; email?: string; register?: boolean }

/** Reinstall must recover the existing account, never replace its trial dates. */
export async function activateWithLogin<T>(
  phone: string, credential: ActivationCredential,
  authenticate: (phone: string, password: string, email?: string, register?: boolean) => Promise<T>
): Promise<T> {
  try { return credential.register && credential.email === undefined
    ? await authenticate(phone, credential.password, undefined, true)
    : await authenticate(phone, credential.password, credential.email); }
  catch (error) {
    if ((credential.register || credential.email !== undefined) && error instanceof Error && 'status' in error && error.status === 409) {
      return authenticate(phone, credential.password);
    }
    throw error;
  }
}
