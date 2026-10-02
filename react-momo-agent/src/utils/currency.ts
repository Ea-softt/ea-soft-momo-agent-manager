/**
 * EA-Soft Currency Utility
 * Exact integer PESEWAS financial calculations without floating-point errors.
 * GH₵ 1.00 = 100 pesewas
 * GH₵ 10.50 = 1050 pesewas
 * GH₵ 500.00 = 50000 pesewas
 */

export function pesewasToGhc(pesewas: number, includeSymbol: boolean = true): string {
  const sign = pesewas < 0 ? '-' : '';
  const abs = Math.abs(Math.round(pesewas));
  const cedis = Math.floor(abs / 100);
  const remainder = abs % 100;
  const formatted = `${sign}${cedis.toLocaleString('en-US')}.${remainder.toString().padStart(2, '0')}`;
  return includeSymbol ? `GH₵ ${formatted}` : formatted;
}

export function ghcInputToPesewas(input: string): number {
  if (!input || input.trim() === '') return 0;
  const clean = input
    .replace(/GH[₵S]/gi, '')
    .replace(/,/g, '')
    .replace(/\s/g, '')
    .trim();

  if (!clean) return 0;
  const isNegative = clean.startsWith('-');
  const unsigned = isNegative ? clean.substring(1) : clean;

  const parts = unsigned.split('.');
  const cedi = parseInt(parts[0] || '0', 10) || 0;
  let pesewa = 0;
  if (parts.length > 1) {
    const frac = parts[1];
    if (frac.length === 1) {
      pesewa = parseInt(frac + '0', 10) || 0;
    } else {
      pesewa = parseInt(frac.substring(0, 2), 10) || 0;
    }
  }

  const total = cedi * 100 + pesewa;
  return isNegative ? -total : total;
}

export const PRESET_AMOUNTS_CEDIS = [20, 50, 100, 200, 500, 1000];
