import { aadhaarValid, luhnValid } from './checksums.ts';
import type { SensitivityClass } from './types.ts';

/**
 * Layer 1 of the sensitivity engine: deterministic detectors for structured Indian
 * identifiers inside free text. Checksums keep precision high; a lower confidence
 * is reported when something looks like an identifier but fails its checksum, so the
 * policy can stay cautious. Names and addresses are the job of the on-device model.
 */
export type DetectionKind =
  | 'AADHAAR' | 'CARD' | 'PAN' | 'PHONE' | 'EMAIL' | 'UPI_ID' | 'IFSC' | 'PIN' | 'DOB' | 'ACCOUNT';

export interface Detection {
  kind: DetectionKind;
  start: number;
  end: number;
  text: string;
  confidence: number;
  reason: string;
}

export const KIND_CLASS: Record<DetectionKind, SensitivityClass> = {
  AADHAAR: 'direct_identifier', CARD: 'direct_identifier', PAN: 'direct_identifier',
  PHONE: 'direct_identifier', EMAIL: 'direct_identifier', UPI_ID: 'direct_identifier',
  ACCOUNT: 'direct_identifier', IFSC: 'quasi_identifier', PIN: 'quasi_identifier', DOB: 'quasi_identifier',
};

/** Detections below this are ignored by default. Tuned for recall, so it is low. */
export const DEFAULT_MIN_CONFIDENCE = 0.5;

const UPI_HANDLES = new Set([
  'okhdfcbank', 'okicici', 'oksbi', 'okaxis', 'ybl', 'ibl', 'axl', 'paytm', 'apl', 'upi', 'sbi',
  'icici', 'hdfcbank', 'axisbank', 'kotak', 'airtel', 'jio', 'freecharge', 'postbank', 'fbl', 'yesbank',
  'pnb', 'idfcbank', 'idfcfirst', 'okbizaxis', 'ikwik', 'aubank', 'rbl', 'cnrb', 'barodampay', 'unionbank', 'indus',
  'federal', 'kmbl', 'dbs', 'citi', 'hsbc', 'sc', 'pz', 'payzapp', 'yapl', 'abfspay', 'slice', 'navi', 'jupiteraxis', 'ezeepay',
  'cboi', 'centralbank', 'indianbank', 'iob', 'allbank', 'uboi', 'obc', 'lime', 'tapicici', 'dlb', 'kvb', 'tmb', 'csb', 'ubi',
]);
// Entity-type letters allowed in a PAN's 4th position.
const PAN_ENTITY = new Set([...'ABCFGHLJPTK']);
// A long number right after a payment channel is a reference, not an identity. Channels are often
// followed by a direction or a kind (UPI/DR/, UPI/CR/, IMPS-P2A-), which must not hide that.
const TXN_REF_CONTEXT = /(?:utr|ref(?:erence)?|rrn|imps|neft|rtgs|upi|txn|trf)(?:[\s:#/-]*(?:dr|cr|p2a|p2m|p2p|ecom|pos))*[\s:#/-]*$/i;
// ...unless the narration says outright that it is an Aadhaar number.
// A narration that names a payment channel earlier on: any long number after it is that payment's reference.
const CHANNEL_BEFORE = /\b(?:upi|imps|neft|rtgs|nach|ach|ecs)\b/i;
// Labels that say what a bare 10-digit number is, so it is not mistaken for a mobile number.
const NOT_A_PHONE = /(?:policy|loan|a\/c|acct?|account|invoice|consumer|customer|connection|meter|folio|cheque|chq|order|receipt)(?:\s*(?:no\.?|number|id|#))?[\s:#/-]*$/i;
const AADHAAR_CONTEXT = /(?:aadhaar|aadhar|uidai?|aeps)(?:\s+(?:wdl|withdrawal|no\.?|number|id))*[\s:#/-]*$/i;

function cand(text: string, kind: DetectionKind, start: number, end: number, confidence: number, reason: string): Detection {
  return { kind, start, end, text: text.slice(start, end), confidence, reason };
}

/** Groups of digits joined by a single space, dot or dash form one candidate number. */
function classify(text: string, start: number, end: number, digits: string, lens: number[]): Detection | null {
  const n = digits.length;
  const before = text[start - 1] ?? '';
  const lead = text.slice(Math.max(0, start - 24), start);
  const aadhaarContext = AADHAAR_CONTEXT.test(lead);
  const refContext = !aadhaarContext && (TXN_REF_CONTEXT.test(lead) || CHANNEL_BEFORE.test(text.slice(0, start)));
  // Digits stuck to a letter (N706965547305616, HDFCR123456789012) are an alphanumeric reference.
  const glued = /[A-Za-z]/.test(before);
  // Aadhaar and cards are printed in one block or in even groups of four. Anything else
  // (e.g. two ids joined by a dash) is not one number.
  const evenGroups = lens.length === 1 || lens.slice(0, -1).every((l) => l === 4);

  if (n === 10 && /^[6-9]/.test(digits)) {
    if (NOT_A_PHONE.test(lead)) return cand(text, 'PHONE', start, end, 0.45, '10 digits, but labelled as something other than a phone number');
    return cand(text, 'PHONE', start, end, 0.95, '10-digit mobile number');
  }
  if (n === 11 && /^0[6-9]/.test(digits)) return cand(text, 'PHONE', start, end, 0.9, 'mobile number with a leading 0');
  if (n === 12) {
    if (before === '+' && /^91[6-9]/.test(digits)) return cand(text, 'PHONE', start, end, 0.97, 'mobile number with +91');
    if (evenGroups && aadhaarValid(digits) && !glued) {
      return cand(text, 'AADHAAR', start, end, refContext ? 0.45 : 0.99, refContext ? 'valid checksum, but next to a transaction reference' : aadhaarContext ? 'valid Aadhaar checksum, after an Aadhaar label' : 'valid Aadhaar checksum');
    }
    if (/^91[6-9]/.test(digits) && !glued) return cand(text, 'PHONE', start, end, 0.8, 'mobile number with country code');
  }
  if (n >= 13 && n <= 19 && evenGroups && !glued) {
    if (luhnValid(digits)) return cand(text, 'CARD', start, end, 0.97, 'valid card checksum');
    if (n === 16 && !refContext) return cand(text, 'CARD', start, end, 0.5, '16 digits, checksum failed');
  }
  return null;
}

function digitRuns(text: string): Detection[] {
  const out: Detection[] = [];
  const groups = [...text.matchAll(/\d+/g)].map((m) => ({ start: m.index, end: m.index + m[0].length, digits: m[0] }));
  // Try every chain of neighbouring groups, so "412345678901-9876543210" yields both numbers.
  for (let i = 0; i < groups.length; i++) {
    let digits = '';
    const lens: number[] = [];
    for (let j = i; j < groups.length; j++) {
      if (j > i && !/^[ .\-]$/.test(text.slice(groups[j - 1]!.end, groups[j]!.start))) break;
      digits += groups[j]!.digits;
      lens.push(groups[j]!.digits.length);
      if (digits.length > 19) break;
      const d = classify(text, groups[i]!.start, groups[j]!.end, digits, lens);
      if (d) out.push(d);
    }
  }
  return out;
}

function regexAll(text: string, re: RegExp, make: (m: RegExpExecArray) => Detection | null): Detection[] {
  const out: Detection[] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const d = make(m);
    if (d) out.push(d);
  }
  return out;
}

function patterns(text: string): Detection[] {
  const out: Detection[] = [];

  out.push(...regexAll(text, /(?<![A-Za-z0-9])[A-Za-z]{5}\d{4}[A-Za-z](?![A-Za-z0-9])/g, (m) => {
    const upper = m[0] === m[0].toUpperCase();
    const valid = PAN_ENTITY.has(m[0][3]!.toUpperCase());
    const conf = upper ? (valid ? 0.97 : 0.6) : valid ? 0.75 : 0.45;
    return cand(text, 'PAN', m.index, m.index + m[0].length, conf, upper ? 'PAN format' : 'PAN format, unusual casing');
  }));

  out.push(...regexAll(text, /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?![A-Za-z0-9-])/g, (m) =>
    cand(text, 'EMAIL', m.index, m.index + m[0].length, 0.98, 'email address')));

  out.push(...regexAll(text, /(?<![A-Za-z0-9._%])[A-Za-z0-9._]{2,}@[A-Za-z]{2,}(?![A-Za-z0-9]|\.[A-Za-z])/g, (m) => {
    const at = m[0].indexOf('@');
    const handle = m[0].slice(at + 1).toLowerCase();
    if (/^[6-9]\d{9}$/.test(m[0].slice(0, at))) return cand(text, 'UPI_ID', m.index, m.index + m[0].length, 0.97, 'UPI ID made from a mobile number');
    return UPI_HANDLES.has(handle)
      ? cand(text, 'UPI_ID', m.index, m.index + m[0].length, 0.96, 'UPI ID with a known bank handle')
      : cand(text, 'UPI_ID', m.index, m.index + m[0].length, 0.75, 'looks like a UPI ID');
  }));

  out.push(...regexAll(text, /(?<![A-Za-z0-9])[A-Z]{4}0[A-Z0-9]{6}(?![A-Za-z0-9])/g, (m) =>
    cand(text, 'IFSC', m.index, m.index + m[0].length, 0.9, 'IFSC code format')));

  // Context-gated: a bare 6-digit number or a date is too common to flag on its own.
  out.push(...regexAll(text, /(?:pin(?:\s?code)?|postal\s?code|zip)\W{0,3}([1-9]\d{2}\s?\d{3})(?!\d)/gi, (m) => {
    const start = m.index + m[0].length - m[1]!.length;
    return cand(text, 'PIN', start, start + m[1]!.length, 0.85, 'PIN code after a PIN label');
  }));
  out.push(...regexAll(text, /(?:dob|d\.o\.b|date of birth|born(?: on)?)\W{0,3}(\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4})/gi, (m) => {
    const start = m.index + m[0].length - m[1]!.length;
    return cand(text, 'DOB', start, start + m[1]!.length, 0.95, 'date after a birth label');
  }));
  out.push(...regexAll(text, /(?:a\/c|acct?|account)(?:\s?(?:no|number|#))?\W{0,3}(\d{9,18})(?!\d)/gi, (m) => {
    const start = m.index + m[0].length - m[1]!.length;
    return cand(text, 'ACCOUNT', start, start + m[1]!.length, 0.98, 'number after an account label');
  }));

  return out;
}

/** Keeps the highest-confidence detection wherever two overlap. */
function resolve(all: Detection[]): Detection[] {
  const sorted = [...all].sort((a, b) => b.confidence - a.confidence || (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const kept: Detection[] = [];
  for (const d of sorted) {
    if (!kept.some((k) => d.start < k.end && k.start < d.end)) kept.push(d);
  }
  return kept.sort((a, b) => a.start - b.start);
}

export function detect(text: string, minConfidence = DEFAULT_MIN_CONFIDENCE): Detection[] {
  return resolve([...digitRuns(text), ...patterns(text)]).filter((d) => d.confidence >= minConfidence);
}
