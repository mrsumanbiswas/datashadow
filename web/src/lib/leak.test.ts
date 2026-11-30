import { describe, expect, it } from 'vitest';
import { scanPayload, sensitiveValuesOf } from '@shared/leak.ts';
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
