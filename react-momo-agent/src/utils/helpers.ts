let counter = 1;

/**
 * Generates an automatic, unique EA-Soft reference.
 * Format: EA-YYYYMMDD-XXXXXX
 * Example: EA-20261001-000001
 * Note: Internal EA-Soft reference, NOT an official telco transaction ID.
 */
export function generateReference(seqIndex?: number): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = (now.getMonth() + 1).toString().padStart(2, '0');
  const day = now.getDate().toString().padStart(2, '0');
  const dateStr = `${year}${month}${day}`;

  const num = seqIndex !== undefined ? seqIndex : counter++;
  const padded = (num % 1000000).toString().padStart(6, '0');
  return `EA-${dateStr}-${padded}`;
}

export function todayDateString(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = (d.getMonth() + 1).toString().padStart(2, '0');
  const day = d.getDate().toString().padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function yesterdayDateString(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const year = d.getFullYear();
  const month = (d.getMonth() + 1).toString().padStart(2, '0');
  const day = d.getDate().toString().padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function daysAgoDateString(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const year = d.getFullYear();
  const month = (d.getMonth() + 1).toString().padStart(2, '0');
  const day = d.getDate().toString().padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function firstDayOfMonthDateString(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = (d.getMonth() + 1).toString().padStart(2, '0');
  return `${year}-${month}-01`;
}

export function formatDisplayDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('en-US', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return iso;
  }
}

export function formatTimeOnly(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso;
  }
}

export function detectProvider(phone: string): 'MTN' | 'Telecel' | 'AT' | 'Other' {
  const clean = phone.replace(/[\s()+-]/g, '').replace(/^233/, '');
  const national = clean.startsWith('0') ? clean : '0' + clean;

  if (/^(024|054|055|059|053)/.test(national)) return 'MTN';
  if (/^(020|050)/.test(national)) return 'Telecel';
  if (/^(027|057|026|056)/.test(national)) return 'AT';
  return 'Other';
}
