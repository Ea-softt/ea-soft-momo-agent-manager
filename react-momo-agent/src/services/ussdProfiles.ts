export const USSD_NETWORKS = ['MTN', 'Telecel', 'AT'] as const;
export type UssdNetwork = typeof USSD_NETWORKS[number];
export type UssdAction = 'CASH_IN' | 'CASH_OUT';
export interface UssdStep { prompt: string; reply: string }
export interface UssdProfile { code: string; menu: string }
export type UssdProfiles = Record<UssdNetwork, Record<UssdAction, UssdProfile>>;

const protectedPrompt = /\b(pin|password|passcode|secret|confirm|confirmation|authorize|authorise|approve|approval)\b/i;
export function isPhoneConfirmation(prompt: string): boolean {
  return /\b(re[ -]?enter|repeat|confirm|confirmation)\b/i.test(prompt) &&
    /\b(mobile|customer|phone)\s+(number|no\b)/i.test(prompt) &&
    !/\b(pin|password|passcode|secret|authorize|authorise|approve|approval|amount|payment|transaction|transfer|withdrawal)\b/i.test(prompt);
}

export function emptyProfiles(): UssdProfiles {
  const profiles = Object.fromEntries(USSD_NETWORKS.map(network => [network, {
    CASH_IN: { code: '', menu: '' }, CASH_OUT: { code: '', menu: '' }
  }])) as UssdProfiles;
  // User supplied this MTN sequence. Labels remain editable for handset variations.
  const details = '\nMobile Money User => 1\nMobile Number => {{phone}}\nRe-enter => {{phoneConfirm}}\nAmount => {{amount}}\nReference => {{reference}}';
  profiles.MTN.CASH_IN = { code: '*171#', menu: 'Cash In => 3' + details };
  profiles.MTN.CASH_OUT = { code: '*171#', menu: 'Cash Out => 2' + details };
  return profiles;
}

export function parseMenu(menu: string): UssdStep[] {
  const lines = menu.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length < 1 || lines.length > 12) throw new Error('Configure 1 to 12 menu steps.');
  return lines.map((line, index) => {
    const parts = line.split('=>');
    if (parts.length !== 2) throw new Error(`Step ${index + 1}: use prompt text => reply.`);
    const [prompt, reply] = parts.map(part => part.trim());
    if (prompt.length < 4 || prompt.length > 160 || (protectedPrompt.test(prompt) && !(reply === '{{phoneConfirm}}' && isPhoneConfirmation(prompt)))) {
      throw new Error(`Step ${index + 1}: use a specific menu prompt; stop before confirmation or PIN.`);
    }
    if (!/^[0-9]{1,2}$/.test(reply) && !['{{phone}}', '{{phoneConfirm}}', '{{amount}}', '{{reference}}'].includes(reply)) {
      throw new Error(`Step ${index + 1}: use a menu option, {{phone}}, {{phoneConfirm}}, {{amount}}, or {{reference}}. Never enter a PIN.`);
    }
    return { prompt, reply };
  });
}

export function upgradeMtnProfile(profile: UssdProfile, action: UssdAction): UssdProfile {
  if (profile.code.trim() !== '*171#') return profile;
  const defaults = emptyProfiles().MTN[action];
  try {
    const steps = parseMenu(profile.menu);
    const option = action === 'CASH_IN' ? '3' : '2';
    if (steps.length === 1 && steps[0].reply === option) return defaults;
    if (steps.map(step => step.reply).join(',') === `${option},{{phone}},{{amount}},{{reference}}`) {
      steps.splice(1, 0, { prompt: 'Mobile Money User', reply: '1' });
      steps.splice(3, 0, { prompt: 'Re-enter', reply: '{{phoneConfirm}}' });
      return { code: '*171#', menu: steps.map(step => `${step.prompt} => ${step.reply}`).join('\n') };
    }
  } catch { /* Invalid custom menus remain visible for correction. */ }
  return profile;
}

export function validateProfile(profile: UssdProfile, action?: UssdAction): UssdStep[] {
  if (!/^\*[0-9]{2,8}#$/.test(profile.code.trim())) throw new Error('Enter the verified agent shortcode with its final #.');
  const steps = parseMenu(profile.menu);
  if (steps.filter(step => step.reply === '{{phone}}').length !== 1 || steps.filter(step => step.reply === '{{amount}}').length !== 1) {
    throw new Error('Add the exact customer-number and amount prompts using {{phone}} and {{amount}}, once each, before confirmation or PIN.');
  }
  const references = steps.filter(step => step.reply === '{{reference}}');
  if (steps.filter(step => step.reply === '{{phoneConfirm}}').length > 1) throw new Error('Repeat the customer number only once.');
  if (references.length > 1) throw new Error('Use the last-four-digit reference only once.');
  if (profile.code.trim() === '*171#') {
    if (action && steps[0].reply !== (action === 'CASH_IN' ? '3' : '2')) throw new Error('MTN uses option 3 for cash in and option 2 for cash out.');
    if (steps.length !== 6 || !['2', '3'].includes(steps[0].reply) ||
      steps.slice(1).map(step => step.reply).join(',') !== '1,{{phone}},{{phoneConfirm}},{{amount}},{{reference}}') {
      throw new Error('MTN requires option 2 (cash out) or 3 (cash in), option 1, number, repeated number, amount, then reference.');
    }
  }
  return steps;
}

export function transactionFields(phone: string, pesewas: number, reference: string) {
  const normalized = phone.replace(/[\s()+-]/g, '');
  if (!/^(0[0-9]{9}|233[0-9]{9})$/.test(normalized)) throw new Error('Enter a valid Ghana customer number.');
  if (!Number.isSafeInteger(pesewas) || pesewas <= 0 || pesewas > 99_999_999_999) throw new Error('Enter a valid transaction amount.');
  if (!/^EA-[0-9]{8}-[0-9]{6}$/.test(reference)) throw new Error('Invalid generated transaction reference.');
  return { phone: normalized.startsWith('233') ? '0' + normalized.slice(3) : normalized,
    amount: `${Math.floor(pesewas / 100)}.${String(pesewas % 100).padStart(2, '0')}`, reference: normalized.slice(-4) };
}
