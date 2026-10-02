export function normalizeCustomerNumber(value: string): string | null {
  const digits = value.replace(/[\s()+-]/g, '');
  if (/^0[0-9]{9}$/.test(digits)) return digits;
  if (/^233[0-9]{9}$/.test(digits)) return '0' + digits.slice(3);
  return null;
}

export function uniqueCustomerNumbers(values: unknown[]): string[] {
  return [...new Set(values.flatMap(value => {
    const phone = typeof value === 'string' ? normalizeCustomerNumber(value) : null;
    return phone ? [phone] : [];
  }))];
}

export function customerSuggestions(numbers: string[], query: string): string[] {
  let digits = query.replace(/[\s()+-]/g, '');
  if (digits.startsWith('233')) digits = '0' + digits.slice(3);
  if (!/^[0-9]*$/.test(digits)) return [];
  return uniqueCustomerNumbers(numbers).filter(number => number.startsWith(digits)).slice(0, 8);
}
