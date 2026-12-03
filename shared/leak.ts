import type { DemoVault } from './types.ts';

/**
 * Leak accounting. A "sensitive value" is a known identifier from the synthetic vault
 * (profile fields plus the labelled spans inside transaction narrations). Scanning an
 * outbound payload for these values gives "raw sensitive bytes sent", the headline
 * metric. The browser and the automated leak test both use this one implementation.
 */
export interface SensitiveValue {
  fieldId: string;
  value: string;
}

export interface LeakHit {
  fieldId: string;
  value: string;
  count: number;
}

export interface LeakReport {
  hits: LeakHit[];
  /** Total UTF-8 bytes of sensitive values found, counting every occurrence. */
  bytes: number;
}

const PROFILE_FIELDS = [
  'full_name', 'phone', 'email', 'aadhaar', 'pan', 'upi', 'card',
  'account_number', 'dob', 'pin', 'employer', 'ifsc', 'monthly_income',
] as const;

const MIN_LENGTH = 4;

export function sensitiveValuesOf(vault: DemoVault): SensitiveValue[] {
  const seen = new Set<string>();
  const out: SensitiveValue[] = [];
  const push = (fieldId: string, value: string) => {
    const key = `${fieldId}\u0000${value}`;
    if (value.length < MIN_LENGTH || seen.has(key)) return;
    seen.add(key);
    out.push({ fieldId, value });
  };
  for (const f of PROFILE_FIELDS) push(`profile.${f}`, String(vault.person[f]));
  for (const t of vault.transactions) {
    for (const s of t.spans) push('txn.narration', t.narration.slice(s.start, s.end));
  }
  return out;
}

/** The same list, built in short stretches with a turn given back in between, for a statement too large to do in one go. */
export async function sensitiveValuesOfAsync(vault: DemoVault, step: () => Promise<void>): Promise<SensitiveValue[]> {
  const seen = new Set<string>();
  const out: SensitiveValue[] = [];
  const push = (fieldId: string, value: string) => {
    const key = `${fieldId}\u0000${value}`;
    if (value.length < MIN_LENGTH || seen.has(key)) return;
    seen.add(key);
    out.push({ fieldId, value });
  };
  for (const f of PROFILE_FIELDS) push(`profile.${f}`, String(vault.person[f]));
  let t0 = performance.now();
  for (const t of vault.transactions) {
    for (const s of t.spans) push('txn.narration', t.narration.slice(s.start, s.end));
    if (performance.now() - t0 > 10) { await step(); t0 = performance.now(); }
  }
  return out;
}

const encoder = new TextEncoder();

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let from = 0;
  for (;;) {
    const i = haystack.indexOf(needle, from);
    if (i === -1) return count;
    count++;
    from = i + needle.length;
  }
}

/** Every run of n characters in the payload. A value can only be in the payload if its first n characters are. */
function grams(payload: string, n: number): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + n <= payload.length; i++) out.add(payload.slice(i, i + n));
  return out;
}

const MANY_VALUES = 2000;
const LONG = 6;

export function scanPayload(payload: string, values: SensitiveValue[]): LeakReport {
  const hits: LeakHit[] = [];
  let bytes = 0;
  // With hundreds of thousands of values (a large statement), looking each one up in the payload
  // would take seconds. Checking first whether its opening characters occur at all is exact,
  // because a value cannot occur without them, and rules out nearly all of them at once. Most
  // values are long enough to be checked on six characters, which are far more selective than three.
  const many = values.length > MANY_VALUES;
  const short = many ? grams(payload, 3) : null;
  const long = many ? grams(payload, LONG) : null;
  for (const v of values) {
    if (many && (v.value.length >= LONG ? !long!.has(v.value.slice(0, LONG)) : v.value.length >= 3 && !short!.has(v.value.slice(0, 3)))) continue;
    const count = countOccurrences(payload, v.value);
    if (count > 0) {
      hits.push({ fieldId: v.fieldId, value: v.value, count });
      bytes += count * encoder.encode(v.value).length;
    }
  }
  return { hits, bytes };
}
