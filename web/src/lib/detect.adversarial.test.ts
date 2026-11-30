import { describe, expect, it } from 'vitest';
import { verhoeffValid } from '@shared/checksums.ts';
import { detect, type DetectionKind } from '@shared/detect.ts';

/**
 * Hand-written cases modelled on real bank statement narrations (not produced by
 * our generator), so the detector is checked on inputs it was not built around.
 * `gaps` lists what the rule layer is known NOT to catch; those are the model's
 * job, and the test fails if one starts being caught so the list stays honest.
 */
const AADHAAR = (() => {
  for (let i = 0; i < 10; i++) if (verhoeffValid(`23456789012${i}`)) return `23456789012${i}`;
  throw new Error('no valid check digit');
})();
const AADHAAR_SPACED = `${AADHAAR.slice(0, 4)} ${AADHAAR.slice(4, 8)} ${AADHAAR.slice(8)}`;
const CARD = '4539578763621486';

type Expect = [DetectionKind, string];

const found: { name: string; text: string; expect: Expect[] }[] = [
  { name: 'HDFC UPI line', text: 'UPI-RAHUL KUMAR-RAHULK@YBL-YESB0YBLUPI-412345678901-PAYMENT', expect: [['UPI_ID', 'RAHULK@YBL'], ['IFSC', 'YESB0YBLUPI']] },
  { name: 'ICICI UPI line', text: 'UPI/412345678901/PAYMENT FROM PHONE/rahul.k@okicici/SBIN0000456', expect: [['UPI_ID', 'rahul.k@okicici'], ['IFSC', 'SBIN0000456']] },
  { name: 'IMPS with phone and IFSC', text: 'IMPS-412345678901-9876543210-SBIN0001234-RENT', expect: [['PHONE', '9876543210'], ['IFSC', 'SBIN0001234']] },
  { name: 'NEFT star-separated', text: 'NEFT*HDFC0001234*N412345678*ACME*SALARY', expect: [['IFSC', 'HDFC0001234']] },
  { name: 'bill payment with phone', text: 'BIL/ONL/412345678901/AIRTEL 9876543210', expect: [['PHONE', '9876543210']] },
  { name: 'phone with +91 and dashes', text: 'Ph: +91-98765-43210', expect: [['PHONE', '91-98765-43210']] },
  { name: 'phone with dots', text: 'call 98765.43210 after 5', expect: [['PHONE', '98765.43210']] },
  { name: 'digits separated by single spaces', text: 'mob 9 8 7 6 5 4 3 2 1 0', expect: [['PHONE', '9 8 7 6 5 4 3 2 1 0']] },
  { name: 'Aadhaar in a sentence', text: `my aadhaar is ${AADHAAR_SPACED}`, expect: [['AADHAAR', AADHAAR_SPACED]] },
  { name: 'Aadhaar with dashes', text: `UID ${AADHAAR_SPACED.replaceAll(' ', '-')}`, expect: [['AADHAAR', AADHAAR_SPACED.replaceAll(' ', '-')]] },
  { name: 'account number after A/c', text: 'A/c 50100123456789 HDFC', expect: [['ACCOUNT', '50100123456789']] },
  { name: 'lowercase PAN', text: 'Pan no. abcpd1234e', expect: [['PAN', 'abcpd1234e']] },
  { name: 'card number in text', text: `paid using card ${CARD} today`, expect: [['CARD', CARD]] },
  { name: 'email in a memo', text: 'refund to suman.b@example.com', expect: [['EMAIL', 'suman.b@example.com']] },
  { name: 'DOB in a form line', text: 'Name: S Biswas DOB: 14/03/1998', expect: [['DOB', '14/03/1998']] },
];

const clean: { name: string; text: string }[] = [
  { name: 'salary reference', text: 'SALARY CREDIT NOV 2026 REF 20261101' },
  { name: 'EMI line', text: 'EMI 3/12 LOAN 8812345' },
  { name: 'SIP', text: 'MUTUAL FUND SIP 5000' },
  { name: 'rent', text: 'RENT 38000' },
  { name: 'ATM', text: 'ATM WDL 5000 KOCHI' },
  { name: 'masked card', text: 'ATW-512345XXXXXX1234-KOCHI' },
  { name: 'RRN that is 16 digits', text: 'RRN 6123456789012345' },
  { name: 'ticket number', text: 'IRCTC PNR 4521897365 TKT' },
  { name: 'order id', text: 'AMAZON PAY ORDER 402-1234567-8901234' },
];

const gaps: { name: string; text: string; why: string }[] = [
  { name: 'PAN with spaced letters', text: 'PAN A B C P D 1 2 3 4 E', why: 'letters separated by spaces' },
  { name: 'phone in words', text: 'call nine eight seven six five four three two one zero', why: 'digits spelled out' },
  { name: 'email with [at]/[dot]', text: 'suman[dot]b[at]example[dot]com', why: 'obfuscated separators' },
  { name: 'bare PIN code', text: 'delivered to Kochi 682030', why: 'a bare 6-digit number is too ambiguous without a label' },
  { name: 'UPI ID containing a hyphen', text: 'paid to rahul-k@ybl', why: 'hyphens are field separators in statements, so they are not treated as part of an ID' },
];

describe('adversarial narrations', () => {
  it.each(found)('finds identifiers in: $name', ({ text, expect: want }) => {
    const got = detect(text).map((d) => [d.kind, d.text]);
    expect(got).toEqual(want);
  });

  it.each(clean)('stays quiet on: $name', ({ text }) => {
    expect(detect(text).map((d) => [d.kind, d.text])).toEqual([]);
  });

  it.each(gaps)('known gap (not caught): $name', ({ text }) => {
    expect(detect(text)).toEqual([]);
  });

  it('prefers recall: a bare transaction number shaped like a mobile is still flagged', () => {
    // Accepted trade-off. A 10-digit number starting 6-9 is far more often a phone than a reference.
    expect(detect('TXN 9123456789').map((d) => d.kind)).toEqual(['PHONE']);
  });
});
