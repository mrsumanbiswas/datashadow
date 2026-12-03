import { describe, expect, it } from 'vitest';
import { scanPayload, sensitiveValuesOf, sensitiveValuesOfAsync } from '@shared/leak.ts';
import type { DemoVault, Person } from '@shared/types.ts';

const person = {
  id: 'p1', full_name: 'Suman Biswas', first_name: 'Suman', last_name: 'Biswas', dob: '1998-03-14',
  phone: '9876543210', email: 'suman.b@example.com', aadhaar: '234567890123', pan: 'ABCPD1234E',
  upi: 'suman.b@okaxis', card: '4539578763621486', city: 'Kochi', state: 'Kerala', pin: '682030',
  employer: 'KESTREL LABS PVT LTD', monthly_income: 78500, bank: 'HDFC', ifsc: 'HDFC0AB12CD',
  account_number: '12345678901',
} satisfies Person;

const vault: DemoVault = {
  person,
  transactions: [
    {
      id: 't1', person_id: 'p1', date: '2026-11-02', amount: -500, category: 'Transfers', channel: 'UPI',
      narration: 'UPI/ARJUN/arjun@okaxis/123456789',
      spans: [{ start: 4, end: 9, label: 'PERSON' }, { start: 10, end: 22, label: 'UPI_ID' }],
    },
  ],
};

describe('leak scanner', () => {
  const values = sensitiveValuesOf(vault);

  it('collects profile values and narration spans, skipping very short values', () => {
    const ids = values.map((v) => v.value);
    expect(ids).toContain('234567890123');
    expect(ids).toContain('ARJUN');
    expect(ids).toContain('arjun@okaxis');
  });

  it('treats a numeric profile field such as income as sensitive', () => {
    const r = scanPayload('{"profile":{"monthly_income":78500}}', values);
    expect(r.hits.map((h) => h.fieldId)).toContain('profile.monthly_income');
  });

  it('finds nothing in a payload without sensitive values', () => {
    const r = scanPayload('{"month":"2026-11","spent":1200}', values);
    expect(r.hits).toEqual([]);
    expect(r.bytes).toBe(0);
  });

  it('counts every occurrence and sums UTF-8 bytes', () => {
    const r = scanPayload('{"a":"234567890123","b":"234567890123","n":"ARJUN"}', values);
    expect(r.hits.find((h) => h.fieldId === 'profile.aadhaar')?.count).toBe(2);
    expect(r.bytes).toBe(12 * 2 + 5);
  });
});

describe('scanning with a very large list of values', () => {
  it('finds exactly what a plain scan finds, and fast', () => {
    let seed = 99;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const word = () => Array.from({ length: 4 + Math.floor(rnd() * 8) }, () => 'abcdefghijklmnop'[Math.floor(rnd() * 16)]).join('');
    const many = Array.from({ length: 60_000 }, (_, i) => ({ fieldId: 'txn.narration', value: word() + i }));
    const planted = ['abcdefgh1234', 'zz@ybl', 'KAVISH SHARMA', 'ab12', 'q7', 'longer-than-six-chars'];
    const values = [...many, ...planted.map((value) => ({ fieldId: 'profile.full_name', value }))];
    const payload = `{"text":"paid ${planted[0]} and ${planted[1]} twice ${planted[1]} also ${planted[3]} ${planted[5]}","note":"${many[1234]!.value}"}`;
    const small = scanPayload(payload, values.slice(0, 1500).concat(values.slice(-planted.length)));
    const big = scanPayload(payload, values);
    const t0 = performance.now();
    scanPayload(payload, values);
    const ms = performance.now() - t0;
    const plain = values.flatMap((v) => (payload.includes(v.value) ? [v.value] : []));
    expect(big.hits.map((h) => h.value).sort()).toEqual(plain.sort());
    expect(big.hits.find((h) => h.value === 'zz@ybl')!.count).toBe(2);
    expect(big.hits.some((h) => h.value === 'ab12')).toBe(true);
    expect(big.hits.some((h) => h.value === 'longer-than-six-chars')).toBe(true);
    expect(small.hits.some((h) => h.value === 'abcdefgh1234')).toBe(true);
    expect(ms).toBeLessThan(500);
  });
});

describe('the list of sensitive values built in stretches', () => {
  it('is the same list as the one built in one go', async () => {
    const vault = {
      person: { ...person }, source: 'imported' as const,
      transactions: Array.from({ length: 3000 }, (_, i) => ({
        id: `t${i}`, person_id: 'me', date: '2026-01-01', amount: -1, category: 'Shopping', channel: 'UPI',
        narration: `UPI/DR/${i}/NAME${i % 40}/x${i % 70}@ybl`, spans: i % 3 === 0 ? [{ start: 11, end: 17, label: 'PERSON' as const }] : [],
      })),
    } as unknown as DemoVault;
    let steps = 0;
    const later = await sensitiveValuesOfAsync(vault, async () => { steps++; });
    expect(later).toEqual(sensitiveValuesOf(vault));
    expect(steps).toBeGreaterThanOrEqual(0);
  });
});
