import { FIELDS, OPERATIONS, type OperationId } from './registry.ts';
import type { Decision, PrivacyLevel } from './types.ts';

/**
 * Policy engine: decides, per operation, whether work runs on the device, on the server
 * with a derived representation, or both, and what each field must go through before it
 * may leave. Deterministic and rule-based, so every decision has a stated rule and reason.
 * It fails closed: if no rule applies the answer is BLOCK.
 */

export type FieldAction = 'keep' | 'tokenise' | 'drop' | 'generalise' | 'noise' | 'mask_text' | 'encrypt';

/** What the user chose to disclose for a field (used by the share operation). */
export type Disclosure = 'exact' | 'generalised' | 'withheld';

export interface LevelParams {
  /** Laplace privacy parameter per release. Smaller means more noise. */
  epsilon: number;
  /** PIN digits kept after generalising: 6 digits to this many. */
  pinDigits: 2 | 3 | 4;
  dob: 'decade' | 'year';
  /** How coarsely amounts are banded. */
  amountBand: 'coarse' | 'medium' | 'fine';
  /** Minimum group size a generalised combination must have (k-anonymity). */
  k: number;
}

/**
 * Epsilon comes from eval/results/curve.json. Against an attacker who already knows a
 * person's exact spending pattern, a noised vector is re-linked 6% of the time at
 * epsilon 1, 32% at 2 and 91% at 5, while the benchmark's percentile error falls from
 * 20 points to 13 to 6. There is no setting that is both private and accurate, which is
 * why the benchmark downloads public data instead of uploading a vector whenever it can.
 * These values only apply to the upload fallback.
 */
export const LEVELS: Record<PrivacyLevel, LevelParams> = {
  strict: { epsilon: 1, pinDigits: 2, dob: 'decade', amountBand: 'coarse', k: 10 },
  balanced: { epsilon: 2, pinDigits: 3, dob: 'decade', amountBand: 'medium', k: 5 },
  open: { epsilon: 5, pinDigits: 4, dob: 'year', amountBand: 'fine', k: 3 },
};

/** Public server data up to this size is downloaded and used on the device. */
export const DOWNLOAD_LIMIT_BYTES = 64 * 1024;

export interface PolicyInput {
  op: OperationId;
  online: boolean;
  level: PrivacyLevel;
  /** Privacy budget: total epsilon released so far, and the most that may be released. */
  budget: { spent: number; limit: number };
  /** True when this release was already made and is served from cache, so it costs nothing. */
  alreadyReleased?: boolean;
  /** True when the public data this operation needs has already been downloaded. */
  dataCached?: boolean;
  /**
   * For a share: how many people match the generalised combination, and the most a level
   * allows. Below the minimum the share is held back, because the combination could
   * single the person out.
   */
  k?: { value: number; required: number };
  /** The user knowingly sends a combination below the k minimum. */
  acceptRisk?: boolean;
  /** Overrides the registry's size of the public data (used to test the large-data path). */
  publicDataBytes?: number;
  consent?: Partial<Record<string, Disclosure>>;
}

export interface PolicyOutcome {
  decision: Decision;
  /** True when the request must wait for connectivity before it is sent. */
  queued: boolean;
  ruleId: string;
  reason: string;
  actions: Record<string, FieldAction>;
  params: LevelParams;
  /** Epsilon this decision will spend if it is carried out. */
  budgetCost: number;
  /** True when the device must first download public data from the server. */
  fetchesPublicData: boolean;
}

interface Ctx extends PolicyInput {
  params: LevelParams;
  cost: number;
  /** The server's data for this operation is public and small enough to download. */
  downloadable: boolean;
}

interface Verdict {
  decision: Decision;
  queued?: boolean;
  reason: string;
}

interface Rule {
  id: string;
  applies: (c: Ctx) => boolean;
  verdict: (c: Ctx) => Verdict;
}

/** Operations whose result is a noised aggregate spend epsilon. */
const SPENDS_BUDGET: ReadonlySet<OperationId> = new Set(['benchmark']);

const RULES: Rule[] = [
  {
    id: 'budget-exhausted',
    applies: (c) => c.cost > 0 && c.budget.spent + c.cost > c.budget.limit,
    verdict: (c) => ({
      decision: 'BLOCK',
      reason: `The privacy budget would be exceeded (${c.budget.spent.toFixed(1)} of ${c.budget.limit} used, this needs ${c.cost}). Repeated noisy releases can be averaged to undo the noise.`,
    }),
  },
  {
    id: 'local-computable',
    applies: (c) => !OPERATIONS[c.op].needsRemote,
    verdict: () => ({
      decision: 'LOCAL',
      reason: 'It can be computed on this device, so sending data would add risk and no benefit.',
    }),
  },
  {
    id: 'summary-offline-local',
    applies: (c) => c.op === 'summary' && !c.online,
    verdict: () => ({ decision: 'LOCAL', reason: "You are offline, so the summary is written on this device instead." }),
  },
  {
    id: 'download-cached',
    applies: (c) => c.downloadable && !!c.dataCached,
    verdict: () => ({
      decision: 'LOCAL',
      reason: 'The public statistics it needs are already on this device, so it is computed here and nothing is sent.',
    }),
  },
  {
    id: 'offline-queue',
    applies: (c) => !c.online,
    verdict: () => ({
      decision: 'REMOTE_DERIVED',
      queued: true,
      reason: 'It needs the server and you are offline. The derived request is held and sent when you reconnect.',
    }),
  },
  {
    id: 'summary-strict-local',
    applies: (c) => c.op === 'summary' && c.level === 'strict',
    verdict: () => ({ decision: 'LOCAL', reason: 'Strict mode keeps free text on this device, so the summary is written locally.' }),
  },
  {
    id: 'summary-hybrid',
    applies: (c) => c.op === 'summary',
    verdict: () => ({
      decision: 'HYBRID',
      reason: 'Names and numbers are replaced by tokens before sending, the server writes the text, and exact values are filled back in on this device.',
    }),
  },
  {
    id: 'download-instead',
    applies: (c) => c.downloadable,
    verdict: (c) => ({
      decision: 'LOCAL',
      reason: `The server only holds aggregate public statistics (about ${Math.round((c.publicDataBytes ?? OPERATIONS[c.op].publicDataBytes ?? 0) / 1000)} KB). They are downloaded and compared on this device, so nothing about you is sent.`,
    }),
  },
  {
    id: 'benchmark-derived',
    applies: (c) => c.op === 'benchmark',
    verdict: (c) => ({
      decision: 'REMOTE_DERIVED',
      reason: `The comparison data is too large to download, so only noised category totals leave (epsilon ${c.params.epsilon}). Noise does not make this safe against someone who knows your pattern.`,
    }),
  },
  {
    id: 'k-anonymity',
    applies: (c) => c.op === 'share' && !!c.k && c.k.value < c.k.required && !c.acceptRisk,
    verdict: (c) => ({
      decision: 'BLOCK',
      reason: `Only ${c.k!.value} ${c.k!.value === 1 ? 'person matches' : 'people match'} the details you chose to share, and ${c.k!.required} are needed so it cannot single you out. Widen a band or share less.`,
    }),
  },
  {
    id: 'share-derived',
    applies: (c) => c.op === 'share',
    verdict: (c) => ({
      decision: 'REMOTE_DERIVED',
      reason: c.acceptRisk && c.k && c.k.value < c.k.required
        ? `You chose to share although only ${c.k.value} ${c.k.value === 1 ? 'person matches' : 'people match'} these details (${c.k.required} recommended). Exact fields are encrypted for the recipient.`
        : 'Delivery to another party needs the server. Exact fields are encrypted for the recipient, and everything else is generalised or withheld as you chose.',
    }),
  },
];

function actionsFor(c: Ctx, decision: Decision): Record<string, FieldAction> {
  const out: Record<string, FieldAction> = {};
  for (const id of OPERATIONS[c.op].fields) {
    const f = FIELDS[id]!;
    if (decision === 'BLOCK') {
      out[id] = 'drop';
      continue;
    }
    if (decision === 'LOCAL') {
      out[id] = 'keep';
      continue;
    }
    const choice = c.consent?.[id];
    if (choice === 'exact') out[id] = 'encrypt';
    else if (choice === 'withheld') out[id] = 'drop';
    else if (f.freeText) out[id] = 'mask_text';
    else if (f.class === 'direct_identifier') out[id] = choice === 'generalised' ? 'tokenise' : 'drop';
    else if (f.class === 'quasi_identifier') out[id] = 'generalise';
    else if (f.class === 'sensitive_attribute') out[id] = OPERATIONS[c.op].compute === 'aggregate' ? 'noise' : 'generalise';
    else out[id] = 'keep';
  }
  return out;
}

export function decide(input: PolicyInput): PolicyOutcome {
  const params = LEVELS[input.level] ?? LEVELS.strict;
  if (!Object.hasOwn(OPERATIONS, input.op)) {
    return {
      decision: 'BLOCK', queued: false, ruleId: 'fail-closed',
      reason: 'This operation is not registered, so nothing is sent.',
      actions: {}, params, budgetCost: 0, fetchesPublicData: false,
    };
  }
  const publicBytes = input.publicDataBytes ?? OPERATIONS[input.op].publicDataBytes;
  const downloadable = publicBytes !== undefined && publicBytes <= DOWNLOAD_LIMIT_BYTES;
  const cost = SPENDS_BUDGET.has(input.op) && !downloadable && !input.alreadyReleased ? params.epsilon : 0;
  const ctx: Ctx = { ...input, params, cost, downloadable };
  const rule = RULES.find((r) => r.applies(ctx));
  if (!rule) {
    return {
      decision: 'BLOCK', queued: false, ruleId: 'fail-closed',
      reason: 'No rule allows this operation, so nothing is sent.',
      actions: actionsFor(ctx, 'BLOCK'), params, budgetCost: 0, fetchesPublicData: false,
    };
  }
  const v = rule.verdict(ctx);
  const spends = v.decision === 'REMOTE_DERIVED' || v.decision === 'HYBRID';
  return {
    decision: v.decision, queued: v.queued ?? false, ruleId: rule.id, reason: v.reason,
    actions: actionsFor(ctx, v.decision), params, budgetCost: spends ? cost : 0,
    fetchesPublicData: v.decision === 'LOCAL' && ctx.downloadable && !input.dataCached && v.queued !== true,
  };
}

export const RULE_IDS: readonly string[] = RULES.map((r) => r.id);
