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

export function scanPayload(payload: string, values: SensitiveValue[]): LeakReport {
  const hits: LeakHit[] = [];
  let bytes = 0;
  for (const v of values) {
    const count = countOccurrences(payload, v.value);
    if (count > 0) {
      hits.push({ fieldId: v.fieldId, value: v.value, count });
      bytes += count * encoder.encode(v.value).length;
    }
  }
  return { hits, bytes };
}
