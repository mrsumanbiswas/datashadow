import { describe, expect, it } from 'vitest';
import { decide, DOWNLOAD_LIMIT_BYTES, LEVELS, RULE_IDS, type PolicyInput } from '@shared/policy.ts';
import { OPERATIONS, type OperationId } from '@shared/registry.ts';
import type { PrivacyLevel } from '@shared/types.ts';

const base = (op: OperationId, over: Partial<PolicyInput> = {}): PolicyInput => ({
  op, online: true, level: 'balanced', budget: { spent: 0, limit: 20 }, ...over,
});

/** A benchmark whose server data is too large to download, so it must upload a derived vector. */
const LARGE = { publicDataBytes: 10_000_000 };

describe('decisions for each operation (balanced, online)', () => {
  it.each([
    ['insights', 'LOCAL', 'local-computable'],
    ['search', 'LOCAL', 'local-computable'],
    ['export', 'LOCAL', 'local-computable'],
    ['summary', 'HYBRID', 'summary-hybrid'],
    ['benchmark', 'LOCAL', 'download-instead'],
    ['share', 'REMOTE_DERIVED', 'share-derived'],
  ] as const)('%s -> %s via %s', (op, decision, rule) => {
    const o = decide(base(op));
    expect(o.decision).toBe(decision);
    expect(o.ruleId).toBe(rule);
    expect(o.reason.length).toBeGreaterThan(20);
  });

  it('keeps anything computable on the device local, whatever the level', () => {
    for (const level of ['strict', 'balanced', 'open'] as PrivacyLevel[]) {
      for (const op of ['insights', 'search', 'export'] as const) {
        expect(decide(base(op, { level })).decision).toBe('LOCAL');
      }
    }
  });

  it('never marks a local operation as sending anything', () => {
    const o = decide(base('insights'));
    expect(Object.values(o.actions).every((a) => a === 'keep')).toBe(true);
    expect(o.budgetCost).toBe(0);
  });
});

describe('download instead of upload', () => {
  it('downloads small public data and computes on the device, sending nothing about the user', () => {
    const o = decide(base('benchmark'));
    expect(o).toMatchObject({ decision: 'LOCAL', ruleId: 'download-instead', fetchesPublicData: true, budgetCost: 0 });
    expect(Object.values(o.actions).every((a) => a === 'keep')).toBe(true);
  });
  it('does not download twice', () => {
    expect(decide(base('benchmark', { dataCached: true }))).toMatchObject({ decision: 'LOCAL', ruleId: 'download-cached', fetchesPublicData: false });
  });
  it('still works offline once the data is on the device', () => {
    expect(decide(base('benchmark', { online: false, dataCached: true }))).toMatchObject({ decision: 'LOCAL', queued: false });
  });
  it('queues when offline and the data is not yet on the device', () => {
    expect(decide(base('benchmark', { online: false }))).toMatchObject({ decision: 'REMOTE_DERIVED', queued: true, ruleId: 'offline-queue' });
  });
  it('uploads a derived vector only when the data is too large to download', () => {
    const o = decide(base('benchmark', LARGE));
    expect(o).toMatchObject({ decision: 'REMOTE_DERIVED', ruleId: 'benchmark-derived', fetchesPublicData: false });
    expect(o.budgetCost).toBe(LEVELS.balanced.epsilon);
  });
  it('switches at the size limit', () => {
    expect(decide(base('benchmark', { publicDataBytes: DOWNLOAD_LIMIT_BYTES })).decision).toBe('LOCAL');
    expect(decide(base('benchmark', { publicDataBytes: DOWNLOAD_LIMIT_BYTES + 1 })).decision).toBe('REMOTE_DERIVED');
  });
  it('never downloads for operations with no public data', () => {
    expect(decide(base('summary')).fetchesPublicData).toBe(false);
    expect(decide(base('share')).fetchesPublicData).toBe(false);
  });
});

describe('connectivity', () => {
  it('writes the summary locally when offline', () => {
    const o = decide(base('summary', { online: false }));
    expect(o.decision).toBe('LOCAL');
    expect(o.ruleId).toBe('summary-offline-local');
  });
  it('queues server-bound work when offline', () => {
    for (const op of ['benchmark', 'share'] as const) {
      const o = decide(base(op, { online: false }));
      expect(o).toMatchObject({ decision: 'REMOTE_DERIVED', queued: true, ruleId: 'offline-queue' });
    }
  });
  it('does not queue local operations', () => {
    expect(decide(base('search', { online: false })).queued).toBe(false);
  });
});

describe('privacy level', () => {
  it('keeps free text on the device in strict mode', () => {
    expect(decide(base('summary', { level: 'strict' }))).toMatchObject({ decision: 'LOCAL', ruleId: 'summary-strict-local' });
  });
  it('gets stricter parameters as the level rises', () => {
    expect(LEVELS.strict.epsilon).toBeLessThan(LEVELS.balanced.epsilon);
    expect(LEVELS.balanced.epsilon).toBeLessThan(LEVELS.open.epsilon);
    expect(LEVELS.strict.k).toBeGreaterThan(LEVELS.open.k);
    expect(LEVELS.strict.pinDigits).toBeLessThan(LEVELS.open.pinDigits);
  });
  it('carries the level parameters in the outcome', () => {
    expect(decide(base('benchmark', { level: 'strict', ...LARGE })).params).toEqual(LEVELS.strict);
  });
});

describe('privacy budget', () => {
  it('blocks a noisy release that would exceed the budget', () => {
    const nearlyFull = { spent: 20 - LEVELS.balanced.epsilon + 1, limit: 20 }; // one unit too little room
    const o = decide(base('benchmark', { ...LARGE, budget: nearlyFull }));
    expect(o).toMatchObject({ decision: 'BLOCK', ruleId: 'budget-exhausted', budgetCost: 0 });
    // and exactly enough room is allowed
    expect(decide(base('benchmark', { ...LARGE, budget: { spent: 20 - LEVELS.balanced.epsilon, limit: 20 } })).decision).toBe('REMOTE_DERIVED');
    expect(Object.values(o.actions).every((a) => a === 'drop')).toBe(true);
  });
  it('charges epsilon for a fresh release and nothing for a cached one', () => {
    expect(decide(base('benchmark', LARGE)).budgetCost).toBe(LEVELS.balanced.epsilon);
    expect(decide(base('benchmark', { ...LARGE, alreadyReleased: true })).budgetCost).toBe(0);
  });
  it('lets a cached release through even when the budget is spent', () => {
    const o = decide(base('benchmark', { ...LARGE, budget: { spent: 20, limit: 20 }, alreadyReleased: true }));
    expect(o.decision).toBe('REMOTE_DERIVED');
  });
  it('does not charge operations that release no noised aggregate', () => {
    expect(decide(base('summary')).budgetCost).toBe(0);
    expect(decide(base('share')).budgetCost).toBe(0);
  });
});

describe('field actions', () => {
  it('drops direct identifiers and generalises quasi-identifiers in a share by default', () => {
    const a = decide(base('share')).actions;
    expect(a['profile.pan']).toBe('drop');
    expect(a['profile.full_name']).toBe('drop');
    expect(a['profile.dob']).toBe('generalise');
    expect(a['profile.pin']).toBe('generalise');
    expect(a['profile.monthly_income']).toBe('generalise');
  });
  it('encrypts a field for the recipient only when the user chose to share it exactly', () => {
    const o = decide(base('share', { consent: { 'profile.pan': 'exact', 'profile.full_name': 'exact' } }));
    expect(o.actions['profile.pan']).toBe('encrypt');
    expect(o.actions['profile.full_name']).toBe('encrypt');
    expect(o.actions['profile.dob']).toBe('generalise');
  });
  it('honours a withheld choice and tokenises a generalised direct identifier', () => {
    const o = decide(base('share', { consent: { 'profile.dob': 'withheld', 'profile.full_name': 'generalised' } }));
    expect(o.actions['profile.dob']).toBe('drop');
    expect(o.actions['profile.full_name']).toBe('tokenise');
  });
  it('masks free text in the summary and noises aggregated amounts in the benchmark', () => {
    expect(decide(base('summary')).actions['txn.narration']).toBe('mask_text');
    expect(decide(base('benchmark', LARGE)).actions['txn.amount']).toBe('noise');
  });
  it('covers every field the operation reads', () => {
    for (const op of Object.keys(OPERATIONS) as OperationId[]) {
      expect(Object.keys(decide(base(op)).actions).sort()).toEqual([...OPERATIONS[op].fields].sort());
    }
  });
});

describe('k-anonymity gate for a share', () => {
  const k = (value: number, required = 5) => ({ k: { value, required } });
  it('holds a share back when too few people match', () => {
    const o = decide(base('share', k(3)));
    expect(o).toMatchObject({ decision: 'BLOCK', ruleId: 'k-anonymity', budgetCost: 0 });
    expect(o.reason).toContain('Only 3 people');
    expect(decide(base('share', k(1))).reason).toContain('Only 1 person matches');
  });
  it('lets it through once enough people match', () => {
    expect(decide(base('share', k(5))).decision).toBe('REMOTE_DERIVED');
    expect(decide(base('share', k(40))).decision).toBe('REMOTE_DERIVED');
  });
  it('lets the user override knowingly, and says so', () => {
    const o = decide(base('share', { ...k(2), acceptRisk: true }));
    expect(o.decision).toBe('REMOTE_DERIVED');
    expect(o.reason).toContain('You chose to share');
  });
  it('does not apply to other operations or when no count is known', () => {
    expect(decide(base('summary', k(1))).decision).toBe('HYBRID');
    expect(decide(base('share')).ruleId).toBe('share-derived');
  });
  it('waits offline before it needs the count', () => {
    expect(decide(base('share', { ...k(1), online: false })).ruleId).toBe('offline-queue');
  });
});

describe('properties', () => {
  it('is deterministic', () => {
    const i = base('share', { consent: { 'profile.pan': 'exact' } });
    expect(decide(i)).toEqual(decide(i));
  });
  it('always answers with a known rule, a decision and a reason', () => {
    for (const op of Object.keys(OPERATIONS) as OperationId[]) {
      for (const level of ['strict', 'balanced', 'open'] as PrivacyLevel[]) {
        for (const online of [true, false]) {
          for (const spent of [0, 19, 25]) {
            const o = decide({ op, online, level, budget: { spent, limit: 20 } });
            expect([...RULE_IDS, 'fail-closed']).toContain(o.ruleId);
            expect(['LOCAL', 'REMOTE_DERIVED', 'HYBRID', 'BLOCK']).toContain(o.decision);
            expect(o.reason).not.toBe('');
          }
        }
      }
    }
  });
  it('fails closed for an operation that is not registered', () => {
    const o = decide({ op: 'nonsense' as OperationId, online: true, level: 'balanced', budget: { spent: 0, limit: 20 } });
    expect(o).toMatchObject({ decision: 'BLOCK', ruleId: 'fail-closed', queued: false, budgetCost: 0, actions: {} });
  });
  it('falls back to the strictest parameters for an unknown level', () => {
    const o = decide({ op: 'benchmark', online: true, level: 'bogus' as PrivacyLevel, budget: { spent: 0, limit: 20 }, ...LARGE });
    expect(o.params).toEqual(LEVELS.strict);
  });
});
