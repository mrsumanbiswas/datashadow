import type { OperationId } from '@shared/registry.ts';
import type { DemoVault, Person, Txn } from '@shared/types.ts';

/** Naive baseline: every field the UI holds goes over the wire untouched. */

export function wireTxn(t: Txn) {
  return {
    id: t.id, person_id: t.person_id, date: t.date, amount: t.amount,
    category: t.category, channel: t.channel, narration: t.narration,
  };
}

export function wireProfile(p: Person) {
  return {
    full_name: p.full_name, dob: p.dob, phone: p.phone, email: p.email, aadhaar: p.aadhaar,
    pan: p.pan, upi: p.upi, card: p.card, city: p.city, pin: p.pin, employer: p.employer,
    monthly_income: p.monthly_income,
  };
}

export function naiveBody(op: OperationId, vault: DemoVault, query = ''): unknown {
  const transactions = vault.transactions.map(wireTxn);
  switch (op) {
    case 'search':
      return { transactions, query };
    case 'share':
      return { profile: wireProfile(vault.person), transactions };
    default:
      return { transactions };
  }
}
