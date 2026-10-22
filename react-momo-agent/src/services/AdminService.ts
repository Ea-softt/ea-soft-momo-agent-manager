import { premiumServerUrl } from './PremiumService';

export interface AdminSession { token: string; expiresAt: number; phone: string }
export interface AdminUser {
  phone: string; companyName: string; email: string; joinedAt: number; lastSeenAt: number;
  expiresAt: number; installations: number; active: boolean; premium: 'ACTIVE' | 'EXPIRED' | 'UNPAID' | 'UNKNOWN';
  premiumSource: 'APP_REPORTED' | 'PAYMENT_VERIFIED' | 'UNKNOWN';
}
export interface AdminDashboardData {
  pricePesewas: number; serverNow: number; activityWindowHours: number;
  totals: { users: number; active: number; premium: number }; users: AdminUser[];
  pendingManualPayments: AdminManualPayment[];
}
export interface AdminManualPayment {
  claimId: string; phone: string; amountPesewas: number; recipient: string; transactionId: string; submittedAt: number;
}
export interface AppServerConfig { pricePesewas: number; reportingEnabled: boolean; adminEnabled: boolean; referralsEnabled?: boolean }
export class AdminApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}
export async function appRequest<T>(path: string, body?: object, token?: string): Promise<T> {
  if (!premiumServerUrl) throw new Error('The Premium server is not configured.');
  if (new URL(premiumServerUrl).protocol !== 'https:') throw new Error('Admin access requires a secure server.');
  const response = await fetch(`${premiumServerUrl}${path}`, {
    method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(15_000),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  if (!response.ok) throw new AdminApiError(data.error || 'Could not reach the server.', response.status);
  return data as T;
}
export const AdminService = {
  signIn: (phone: string, password: string) => appRequest<AdminSession>('/admin/login', { phone, password }),
  dashboard: (token: string) => appRequest<AdminDashboardData>('/admin/dashboard', undefined, token),
  setPrice: (token: string, pricePesewas: number) => appRequest<{ pricePesewas: number }>('/admin/price', { pricePesewas }, token),
  reviewManualPayment: (token: string, claimId: string, decision: 'approve' | 'reject') =>
    appRequest<{ status: string }>('/admin/manual-payments/review', { claimId, decision }, token),
  config: () => appRequest<AppServerConfig>('/app/config')
};
