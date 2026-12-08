import type { MomoProvider, TransactionType } from '../types';

export interface ParsedMomoSms {
  provider: Extract<MomoProvider, 'MTN' | 'Telecel' | 'AT'>;
  networkLabel: 'MTN MoMo' | 'Telecel Cash' | 'AT Money';
  transactionType: TransactionType;
  smsTransactionLabel: string;
  amountPesewas: number;
  customerName?: string;
  customerPhone: string;
  externalTransactionId: string;
  smsDate: string;
  smsTime: string;
  walletBalancePesewas?: number;
  rawBody: string;
}

const CURRENCY_RE = '(?:GHS|GH[₵¢c]|GHC)';
const AMOUNT_NUM_RE = '((?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\\.[0-9]{1,2})?)(?![0-9,])';
const PHONE_RE = /(?<![0-9])(?:\+?233|0)([235][0-9X*]{8})(?![0-9])/i;

const IGNORE_PATTERNS = [
  /\b(?:otp|one[- ]time\s+password|verification\s+code|pin\s+reset|secret\s+code)\b/i,
  /\b(?:failed|unsuccessful|declined|rejected|cancelled|canceled|insufficient\s+(?:funds|balance)|reversed)\b/i,
  /\b(?:pending|awaiting\s+approval|approve\s+on\s+your\s+phone|please\s+enter\s+your\s+pin)\b/i
];

function normalizeSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function shouldIgnoreMessage(body: string): boolean {
  return IGNORE_PATTERNS.some(pattern => pattern.test(body));
}

function isAgentServiceTransactionMessage(body: string): boolean {
  return [
    /\bcash[- ]?in\s+(?:made|of)\b/i,
    /\bcash[- ]?out\b/i,
    /\bdeposit\b/i,
    /\bwithdrawal\b/i,
    /\bcommission\b/i,
    /\bpayment\s+made\s+for\b/i,
    /\byour\s+payment\s+of\b/i,
    /\bpayment\s+for\b/i,
    /\bpayment\s+received\b/i,
    /\bairtime\s+(?:purchased|bought|top-?up)\s+for\b/i,
    /\b(?:airtime|top-?up)\b/i
  ].some(pattern => pattern.test(body));
}

function toPesewas(rawAmount: string | undefined, allowZero = false): number | undefined {
  if (!rawAmount) return undefined;
  const cleaned = rawAmount.replace(/,/g, '').trim();
  if (!/^[0-9]+(?:\.[0-9]{1,2})?$/.test(cleaned)) return undefined;
  const [whole, frac = ''] = cleaned.split('.');
  const pesewas = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return Number.isSafeInteger(pesewas) && (allowZero ? pesewas >= 0 : pesewas > 0) ? pesewas : undefined;
}

function extractPhone(text: string): string {
  const match = PHONE_RE.exec(text);
  if (!match) return '';
  return `0${match[1].toUpperCase()}`;
}

function cleanCustomerName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/\b(?:on|at|with|for|ref|reference|fee|fees|txid|trans|transaction)\b.*$/i, '')
    .replace(/[().,:;/-]+$/g, '')
    .replace(/^[().,:;/-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || /^[0-9X*+\s-]+$/i.test(cleaned)) return undefined;
  return cleaned;
}

function extractCustomerName(text: string, direction: 'from' | 'to' | 'by' | 'any'): string | undefined {
  const prepositions = direction === 'any' ? '(?:from|to|by|for)' : direction;
  const patterns = [
    // "from 0241234567 (KWAME MENSAH)"
    new RegExp(`\\b${prepositions}\\s+(?:\\+?233|0)[235][0-9X*]{8}\\s*\\(([A-Za-z][A-Za-z.'\\- ]{1,50}?)\\)`, 'i'),
    // "from KWAME MENSAH (0241234567)" or "from KWAME MENSAH."
    new RegExp(`\\b${prepositions}\\s+([A-Za-z][A-Za-z.'\\- ]{1,50}?)\\s*(?:\\((?:\\+?233|0)[0-9X*]{8,10}\\)|\\.|,|\\bon\\b|\\bwith\\b|\\bcurrent\\b|\\bnew\\b|\\bfee\\b|\\btrans|\\btxid|$)`, 'i'),
    // "from 0241234567 - KWAME MENSAH" or "by 0241234567 KWAME MENSAH"
    new RegExp(`\\b${prepositions}\\s+(?:\\+?233|0)[235][0-9X*]{8}\\s*(?:-|–|:)?\\s*([A-Za-z][A-Za-z.'\\- ]{1,50}?)(?:\\.|,|\\bon\\b|\\bsuccessful\\b|\\bcompleted\\b|\\bfee\\b|\\bfinancial\\b|\\btrans|\\btxid|\\bnew\\b|\\bcurrent\\b|$)`, 'i')
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const candidate = cleanCustomerName(match?.[1]);
    if (candidate) return candidate;
  }
  return undefined;
}

function extractWalletBalance(text: string): number | undefined {
  const match = new RegExp(
    `(?:new\\s+(?:telecel\\s+cash\\s+|momo\\s+|at\\s+money\\s+|wallet\\s+)?balance(?:\\s+is)?|available\\s+balance|current\\s+balance|wallet\\s+balance|balance(?:\\s+is)?)\\s*[:=]?\\s*${CURRENCY_RE}\\s*${AMOUNT_NUM_RE}`,
    'i'
  ).exec(text);
  return toPesewas(match?.[1], true);
}

function extractTransactionAmount(text: string): number | undefined {
  const regex = new RegExp(`${CURRENCY_RE}\\s*${AMOUNT_NUM_RE}`, 'gi');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const prefix = text.slice(Math.max(0, match.index - 45), match.index);
    if (/\b(?:balance|fee|fees|charge|charges|e-?levy|tax|commission)\b[^.;]*$/i.test(prefix)) {
      continue;
    }
    const pesewas = toPesewas(match[1]);
    if (pesewas) return pesewas;
  }
  return undefined;
}

function extractTransactionId(text: string, fallbackPatterns: RegExp[] = []): string | undefined {
  const patterns = [
    /\bfinancial\s+transaction\s+id\s*(?:is|[:#-])?\s*([A-Z0-9-]{6,30})\b/i,
    /\b(?:transaction|trans\.?|txn|tx)\s*id\s*(?:is|[:#-])?\s*([A-Z0-9-]{6,30})\b/i,
    /\btxid\s*(?:is|[:#-])?\s*([A-Z0-9-]{6,30})\b/i,
    ...fallbackPatterns,
    /\bref(?:erence)?\s*(?:is|[:#-])?\s*([A-Z0-9-]{6,30})\b/i
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match?.[1]) return match[1].trim();
  }
  return undefined;
}

function formatDateFromMs(ms: number): { date: string; time: string } {
  const d = new Date(ms);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return { date: `${dd}/${mm}/${yyyy}`, time: `${hours}:${minutes} ${ampm}` };
}

function normalizeTime(rawTime: string): string {
  const ampmMatch = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i.exec(rawTime.trim());
  if (ampmMatch) {
    const h = parseInt(ampmMatch[1], 10);
    return `${h === 0 ? 12 : h}:${ampmMatch[2]} ${ampmMatch[3].toUpperCase()}`;
  }
  const h24Match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(rawTime.trim());
  if (h24Match) {
    let h = parseInt(h24Match[1], 10);
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${h24Match[2]} ${ampm}`;
  }
  return rawTime.trim();
}

function extractDateTime(text: string, receivedAtMs = Date.now()): { smsDate: string; smsTime: string } {
  const fallback = formatDateFromMs(receivedAtMs);
  let smsDate = fallback.date;
  let smsTime = fallback.time;

  // DD/MM/YYYY or DD-MM-YYYY
  const dmy = /\b(\d{2})[\/-](\d{2})[\/-](\d{4})\b/.exec(text);
  // YYYY-MM-DD
  const ymd = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (dmy) {
    smsDate = `${dmy[1]}/${dmy[2]}/${dmy[3]}`;
  } else if (ymd) {
    smsDate = `${ymd[3]}/${ymd[2]}/${ymd[1]}`;
  }

  const timeMatch = /\b(\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?)\b/i.exec(text);
  if (timeMatch) {
    smsTime = normalizeTime(timeMatch[1]);
  }
  return { smsDate, smsTime };
}

/**
 * Parser 1: MTN MoMo Ghana
 */
export function parseMtnMomoSms(sender: string, body: string, receivedAtMs = Date.now()): ParsedMomoSms | null {
  const clean = normalizeSpaces(body);
  if (!clean || shouldIgnoreMessage(clean)) return null;

  const isMtnContext =
    /\b(?:mtn|mobilemoney|mobile money|m-money|momo)\b/i.test(sender) ||
    /\b(?:financial transaction id|mtn momo|mobilemoney)\b/i.test(clean) ||
    /\b(?:payment received for|cash[- ]?(?:in|out)|you have received)\b/i.test(clean);
  if (!isMtnContext) return null;

  let transactionType: TransactionType | null = null;
  let smsTransactionLabel = '';
  let nameDirection: 'from' | 'to' | 'by' | 'any' = 'any';

  if (/\b(?:payment received for|you have received|cash[- ]?out|withdrawal)\b/i.test(clean)) {
    transactionType = 'CASH_OUT';
    smsTransactionLabel = 'Cash received';
    nameDirection = 'any';
  } else if (/\b(?:cash[- ]?in|deposit|payment made for|your payment of|you have sent|transfer of|transferred to)\b/i.test(clean)) {
    transactionType = 'CASH_IN';
    smsTransactionLabel = 'Cash sent';
    nameDirection = 'to';
  } else if (/\b(?:airtime|purchased airtime|top-?up)\b/i.test(clean)) {
    transactionType = 'AIRTIME';
    smsTransactionLabel = 'Airtime';
    nameDirection = 'any';
  } else if (/\bcommission\b/i.test(clean)) {
    transactionType = 'WITHDRAW_COMMISSION';
    smsTransactionLabel = 'Commission';
  }

  if (!transactionType) return null;

  const amountPesewas = extractTransactionAmount(clean);
  const externalTransactionId = extractTransactionId(clean);
  if (!amountPesewas || !externalTransactionId) return null;

  const customerPhone = extractPhone(clean);
  const customerName = extractCustomerName(clean, nameDirection);
  const walletBalancePesewas = extractWalletBalance(clean);
  const { smsDate, smsTime } = extractDateTime(clean, receivedAtMs);

  return {
    provider: 'MTN',
    networkLabel: 'MTN MoMo',
    transactionType,
    smsTransactionLabel,
    amountPesewas,
    customerName,
    customerPhone,
    externalTransactionId,
    smsDate,
    smsTime,
    walletBalancePesewas,
    rawBody: clean
  };
}

/**
 * Parser 2: Telecel Cash (formerly Vodafone Cash) Ghana
 */
export function parseTelecelCashSms(sender: string, body: string, receivedAtMs = Date.now()): ParsedMomoSms | null {
  const clean = normalizeSpaces(body);
  if (!clean || shouldIgnoreMessage(clean)) return null;

  const isTelecelContext =
    /\b(?:telecel|vodafone|v-cash|vcash|t-cash)\b/i.test(sender) ||
    /\b(?:telecel cash|vodafone cash)\b/i.test(clean) ||
    /^[A-Z0-9]{8,20}\s+confirmed\./i.test(clean);
  if (!isTelecelContext) return null;

  let transactionType: TransactionType | null = null;
  let smsTransactionLabel = '';
  let nameDirection: 'from' | 'to' | 'by' | 'any' = 'any';

  if (/\b(?:you have received|cash[- ]?out|withdrawal)\b/i.test(clean)) {
    transactionType = 'CASH_OUT';
    smsTransactionLabel = 'Cash received';
    nameDirection = 'from';
  } else if (/\b(?:sent to|cash[- ]?in|you have sent|transfer to)\b/i.test(clean)) {
    transactionType = 'CASH_IN';
    smsTransactionLabel = 'Cash sent';
    nameDirection = 'to';
  } else if (/\b(?:airtime|recharge)\b/i.test(clean)) {
    transactionType = 'AIRTIME';
    smsTransactionLabel = 'Airtime';
  }

  if (!transactionType) return null;

  const amountPesewas = extractTransactionAmount(clean);
  const externalTransactionId = extractTransactionId(clean, [/^([A-Z0-9]{8,20})\s+confirmed\./i]);
  if (!amountPesewas || !externalTransactionId) return null;

  const customerPhone = extractPhone(clean);
  const customerName = extractCustomerName(clean, nameDirection);
  const walletBalancePesewas = extractWalletBalance(clean);
  const { smsDate, smsTime } = extractDateTime(clean, receivedAtMs);

  return {
    provider: 'Telecel',
    networkLabel: 'Telecel Cash',
    transactionType,
    smsTransactionLabel,
    amountPesewas,
    customerName,
    customerPhone,
    externalTransactionId,
    smsDate,
    smsTime,
    walletBalancePesewas,
    rawBody: clean
  };
}

/**
 * Parser 3: AT Money (formerly AirtelTigo Money) Ghana
 */
export function parseAtMoneySms(sender: string, body: string, receivedAtMs = Date.now()): ParsedMomoSms | null {
  const clean = normalizeSpaces(body);
  if (!clean || shouldIgnoreMessage(clean)) return null;

  const isAtContext =
    /\b(?:atmoney|at money|airteltigo|tigocash|airtelmoney|^at$)\b/i.test(sender.trim()) ||
    /\b(?:at money|airteltigo|tigo cash|airtel money|wallet balance)\b/i.test(clean) ||
    /\btxid\s*:/i.test(clean);
  if (!isAtContext) return null;

  let transactionType: TransactionType | null = null;
  let smsTransactionLabel = '';
  let nameDirection: 'from' | 'to' | 'by' | 'any' = 'any';

  if (/\b(?:you have received|cash[- ]?out|withdrawal)\b/i.test(clean)) {
    transactionType = 'CASH_OUT';
    smsTransactionLabel = 'Cash received';
    nameDirection = 'from';
  } else if (/\b(?:you have sent|cash[- ]?in|sent to|transfer)\b/i.test(clean)) {
    transactionType = 'CASH_IN';
    smsTransactionLabel = 'Cash sent';
    nameDirection = 'to';
  } else if (/\bairtime\b/i.test(clean)) {
    transactionType = 'AIRTIME';
    smsTransactionLabel = 'Airtime';
  }

  if (!transactionType) return null;

  const amountPesewas = extractTransactionAmount(clean);
  const externalTransactionId = extractTransactionId(clean);
  if (!amountPesewas || !externalTransactionId) return null;

  const customerPhone = extractPhone(clean);
  const customerName = extractCustomerName(clean, nameDirection);
  const walletBalancePesewas = extractWalletBalance(clean);
  const { smsDate, smsTime } = extractDateTime(clean, receivedAtMs);

  return {
    provider: 'AT',
    networkLabel: 'AT Money',
    transactionType,
    smsTransactionLabel,
    amountPesewas,
    customerName,
    customerPhone,
    externalTransactionId,
    smsDate,
    smsTime,
    walletBalancePesewas,
    rawBody: clean
  };
}

const PERSONAL_PHONE_RE = /^(?:\+?233|0)[235][0-9]{8}$/;

export function isMobileMoneySender(sender: string): boolean {
  const s = sender.trim();
  const digits = s.replace(/[^0-9]/g, '');
  if (PERSONAL_PHONE_RE.test(s.replace(/[\s()-]+/g, ''))) return false;
  if ((s.startsWith('+233') || s.startsWith('233')) && digits.length === 12) return false;
  if (s.startsWith('0') && digits.length === 10) return false;

  return /\b(?:mobile\s*money|m-?money|momo|mtn|telecel(?:cash)?|telecel\s+cash|vodafone(?:cash)?|vodafone\s+cash|v-?cash|t-?cash|at(?:money)?|at\s+money|airteltigo(?:cash)?|airtelmoney|^at$)\b/i.test(s);
}

export function isPremiumRecipientPaymentSms(sender: string, body: string, expectedAmountPesewas = 550): boolean {
  return isMobileMoneySender(sender) &&
    /\bEMMANUEL[\s.]+ACKAH\b/i.test(body) &&
    /\b(?:you have (?:successfully )?(?:sent|transferred)|sent to|transfer(?:red)? to|cash[- ]?in made for|payment made for)\b/i.test(body) &&
    extractTransactionAmount(body) === expectedAmountPesewas;
}

/**
 * Routes an incoming SMS to the matching network parser, with ordered fallback.
 */
export function parseMomoSms(sender: string, body: string, receivedAtMs = Date.now()): ParsedMomoSms | null {
  if (!isMobileMoneySender(sender)) return null;
  if (!isAgentServiceTransactionMessage(body)) return null;

  const s = sender.trim();
  if (/\b(?:telecel|vodafone|vcash|v-cash|t-cash)\b/i.test(s)) {
    return parseTelecelCashSms(sender, body, receivedAtMs);
  }
  if (/\b(?:atmoney|at money|airteltigo|tigocash|airtelmoney|^at$)\b/i.test(s)) {
    return parseAtMoneySms(sender, body, receivedAtMs);
  }
  if (/\b(?:mtn|mobile\s*money|momo|m-money)\b/i.test(s)) {
    return parseMtnMomoSms(sender, body, receivedAtMs);
  }
  return (
    parseMtnMomoSms(sender, body, receivedAtMs) ||
    parseTelecelCashSms(sender, body, receivedAtMs) ||
    parseAtMoneySms(sender, body, receivedAtMs)
  );
}
