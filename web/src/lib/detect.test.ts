import { describe, expect, it } from 'vitest';
import { aadhaarValid, luhnValid, verhoeffValid } from '@shared/checksums.ts';
import { detect, type DetectionKind } from '@shared/detect.ts';
import type { DemoVault, SpanLabel } from '@shared/types.ts';
import demo from '../../public/demo/suman.json';

const kinds = (text: string): DetectionKind[] => detect(text).map((d) => d.kind);

describe('checksums', () => {
  it('matches the published Verhoeff vector', () => {
    expect(verhoeffValid('2363')).toBe(true);
    expect(verhoeffValid('2364')).toBe(false);
  });
  it('matches a known Luhn number', () => {
    expect(luhnValid('4539578763621486')).toBe(true);
    expect(luhnValid('4539578763621487')).toBe(false);
  });
  it('requires 12 digits, a leading 2-9 and a valid check digit for Aadhaar', () => {
    expect(aadhaarValid('234567890124')).toBe(verhoeffValid('234567890124'));
    expect(aadhaarValid('034567890124')).toBe(false);
    expect(aadhaarValid('2345678901')).toBe(false);
  });
});

// A valid Aadhaar and card for the tests below (checksums verified above).
const AADHAAR = (() => {
  for (let i = 0; i < 10; i++) if (verhoeffValid(`23456789012${i}`)) return `23456789012${i}`;
  throw new Error('no valid check digit');
})();
const CARD = '4539578763621486';

describe('structured identifiers in text', () => {
  it('finds Aadhaar with or without separators', () => {
    const spaced = `${AADHAAR.slice(0, 4)} ${AADHAAR.slice(4, 8)} ${AADHAAR.slice(8)}`;
    expect(kinds(`KYC ${AADHAAR}`)).toEqual(['AADHAAR']);
    expect(kinds(`KYC ${spaced}`)).toEqual(['AADHAAR']);
    expect(kinds(`KYC ${spaced.replaceAll(' ', '-')}`)).toEqual(['AADHAAR']);
  });
  it('does not flag 12 digits that fail the Aadhaar checksum', () => {
    const bad = AADHAAR.slice(0, 11) + String((Number(AADHAAR[11]) + 1) % 10);
    expect(kinds(`ref ${bad}`)).toEqual([]);
  });
  it('treats a checksum-valid number next to a transaction reference as low confidence', () => {
    expect(detect(`UTR ${AADHAAR}`)).toEqual([]);
    expect(detect(`UTR ${AADHAAR}`, 0.4)[0]?.kind).toBe('AADHAAR');
  });
  it('finds mobile numbers in several shapes', () => {
    for (const t of ['9876543210', '98765 43210', '+91 98765 43210', '+919876543210', '09876543210', '98765-43210']) {
      expect(kinds(`AIRTEL ${t} BILL`), t).toEqual(['PHONE']);
    }
  });
  it('finds cards by Luhn, spaced or not', () => {
    expect(kinds(`CARD ${CARD}`)).toEqual(['CARD']);
    expect(kinds(`CARD ${CARD.replace(/(\d{4})(?=\d)/g, '$1 ')}`)).toEqual(['CARD']);
  });
  it('finds PAN, including odd casing at lower confidence', () => {
    expect(kinds('PAN ABCPD1234E KYC UPDT')).toEqual(['PAN']);
    expect(detect('pan abcpd1234e')[0]?.confidence).toBeLessThan(0.97);
    expect(kinds('ABCXD1234E')).toEqual(['PAN']); // unusual entity letter, still flagged for recall
  });
  it('tells UPI IDs from emails', () => {
    expect(detect('UPI/ARJUN/arjun@okaxis/123456789').map((d) => [d.kind, d.text])).toEqual([['UPI_ID', 'arjun@okaxis']]);
    expect(detect('mail suman.b@example.com now').map((d) => [d.kind, d.text])).toEqual([['EMAIL', 'suman.b@example.com']]);
  });
  it('finds IFSC and context-gated PIN, DOB and account numbers', () => {
    expect(kinds('IFSC HDFC0AB12CD')).toEqual(['IFSC']);
    expect(detect('PIN 682030')[0]).toMatchObject({ kind: 'PIN', text: '682030' });
    expect(kinds('682030')).toEqual([]);
    expect(detect('DOB 14-03-1998')[0]).toMatchObject({ kind: 'DOB', text: '14-03-1998' });
    expect(kinds('2026-11-02')).toEqual([]);
    expect(detect('A/C NO 12345678901')[0]).toMatchObject({ kind: 'ACCOUNT', text: '12345678901' });
  });
});

describe('precision on ordinary narrations and amounts', () => {
  it.each([
    'ZOMATO ORDER 9981', 'BIGBASKET ORDER 2289', 'SPOTIFY', 'NEFT KESTREL LABS PVT LTD SALARY',
    'INDIGO AIRLINES 417', '−₹2,400.00', '₹1,42,860', 'Nov 2026', 'UPI 408812391', 'DR MEERA CLINIC',
  ])('flags nothing in %s', (text) => {
    expect(detect(text)).toEqual([]);
  });
});

describe('recall and precision on the demo vault', () => {
  const vault = demo as DemoVault;
  const covered: Partial<Record<SpanLabel, DetectionKind>> = { PHONE: 'PHONE', PAN: 'PAN', UPI_ID: 'UPI_ID' };

  it('finds every labelled phone, PAN and UPI ID, and nothing else', () => {
    const missed: string[] = [];
    const extra: string[] = [];
    let expected = 0;
    for (const t of vault.transactions) {
      const found = detect(t.narration);
      for (const s of t.spans) {
        const kind = covered[s.label];
        if (!kind) continue;
        expected++;
        if (!found.some((d) => d.kind === kind && d.start === s.start && d.end === s.end)) missed.push(`${s.label}: ${t.narration}`);
      }
      for (const d of found) {
        if (!t.spans.some((s) => s.start === d.start && s.end === d.end)) extra.push(`${d.kind}: ${t.narration}`);
      }
    }
    expect(expected).toBeGreaterThan(20);
    expect(missed).toEqual([]);
    expect(extra).toEqual([]);
  });

  it('does not claim to find names; that is the model\'s job', () => {
    const names = vault.transactions.flatMap((t) => t.spans.filter((s) => s.label === 'PERSON').map(() => t.narration));
    expect(names.length).toBeGreaterThan(5);
    expect(names.flatMap((n) => detect(n).filter((d) => d.kind !== 'UPI_ID'))).toEqual([]);
  });
});

describe('shared identifier vectors (also run by the Go firewall tests)', async () => {
  const vectors = (await import('../../../shared/identifier-vectors.json')).default as {
    flag: { name: string; text: string; kind: DetectionKind }[];
    pass: { name: string; text: string }[];
  };
  const enforced = new Set<DetectionKind>(['AADHAAR', 'CARD', 'PHONE', 'PAN', 'EMAIL', 'UPI_ID']);

  it.each(vectors.flag)('flags: $name', ({ text, kind }) => {
    expect(detect(text).map((d) => d.kind)).toContain(kind);
  });
  it.each(vectors.pass)('passes: $name', ({ text }) => {
    expect(detect(text).filter((d) => enforced.has(d.kind))).toEqual([]);
  });
});
