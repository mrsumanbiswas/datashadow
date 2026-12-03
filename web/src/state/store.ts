import { useSyncExternalStore } from 'react';
import type { LeakReport, SensitiveValue } from '@shared/leak.ts';
import type { FieldAction } from '@shared/policy.ts';
import type { OperationId } from '@shared/registry.ts';
import type { ReferenceTable } from '@shared/kanon.ts';
import type { Decision, DemoVault, PolicyMode, PrivacyLevel } from '@shared/types.ts';
import type { Classification } from '@shared/sensitivity.ts';
import type { Header, ImportedRow } from '@shared/statement.ts';
import { freshShare, type ShareState } from '../ops/share.ts';

export type View = 'vault' | 'import' | 'share' | 'inspector' | 'evaluation';

/** One statement that has been read and classified on the device. */
export interface FileDraft {
  fileName: string;
  rows: string[][];
  header: Header;
  imported: ImportedRow[];
  skipped: { row: number; reason: string }[];
  classification: Classification;
}

/** The statements chosen so far, read and classified on the device but not yet saved. */
export interface ImportDraft {
  files: FileDraft[];
  /** Which file the preview shows. */
  active: number;
  /** Files that could not be read, and why. The others are still imported. */
  failed: { fileName: string; message: string }[];
}

/**
 * One action and what became of it. In protected mode the policy's decision, rule and
 * reason are recorded even when nothing was sent (a LOCAL operation sends 0 bytes).
 */
export interface OutboundRecord {
  id: number;
  op: OperationId;
  mode: PolicyMode;
  /** Where it went, or 'on this device' when nothing left. */
  path: string;
  /** False when the work stayed on the device, was blocked, or is waiting in the queue. */
  sent: boolean;
  bytes: number;
  at: number;
  /** Milliseconds spent building the request (masking, noising), measured. */
  prepMs: number;
  ok: boolean;
  body: string;
  leak: LeakReport;
  /** Protected mode only. */
  decision?: Decision;
  ruleId?: string;
  reason?: string;
  queued?: boolean;
  actions?: Record<string, FieldAction>;
  /** Epsilon this action spent, if any. */
  epsilon?: number;
  /** True when the answer came from an earlier release, so nothing was sent or spent. */
  cached?: boolean;
  /** Bytes of public data downloaded to do the work on the device. Nothing about the user was sent. */
  fetchedBytes?: number;
}

/** One request as the server reports receiving it (debug stream). */
export interface ServerEntry {
  id: number;
  time: string;
  method: string;
  path: string;
  bytes: number;
  truncated: boolean;
  /** The privacy firewall's answer for this request. */
  verdict: 'ACCEPTED' | 'REJECTED' | 'NO_FIREWALL';
  findings?: string[];
  body: unknown;
}

export interface State {
  view: View;
  vault: DemoVault | null;
  /** False until the browser has been asked for a saved vault; after that, a null vault means there is none. */
  vaultReady: boolean;
  sensitive: SensitiveValue[];
  mode: PolicyMode;
  level: PrivacyLevel;
  online: boolean;
  serverUp: boolean | null;
  outbound: OutboundRecord[];
  serverEntries: ServerEntry[];
  results: Partial<Record<OperationId, unknown>>;
  busy: Partial<Record<OperationId, boolean>>;
  errors: Partial<Record<OperationId, string>>;
  /** Privacy budget: epsilon released so far, and the most that may be released. */
  budget: { spent: number; limit: number };
  /** Server-bound work held until the connection returns. */
  queue: OperationId[];
  /** What the user has chosen to share, and how far they have widened the income band. */
  share: ShareState;
  /** Public sample used to count how many people match a set of generalised details. */
  reference: ReferenceTable | null;
  importDraft: ImportDraft | null;
  importError: string | null;
  /** True after the user stopped sharing, until they share again. */
  shareStopped: boolean;
  /** Whether the user's own vault is remembered in this browser (false: storage is blocked). */
  remembered: boolean | null;
  /** The on-device model: whether it loaded, how big it is and how long it took. */
  tagger: { status: 'idle' | 'ready' | 'missing'; bytes: number; loadMs: number; latencyMs: number | null };
}

let state: State = {
  view: 'vault',
  vault: null,
  vaultReady: false,
  sensitive: [],
  mode: 'protected',
  level: 'balanced',
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  serverUp: null,
  outbound: [],
  serverEntries: [],
  results: {},
  busy: {},
  errors: {},
  budget: { spent: 0, limit: 20 },
  queue: [],
  share: freshShare(),
  reference: null,
  importDraft: null,
  importError: null,
  shareStopped: false,
  remembered: null,
  tagger: { status: 'idle', bytes: 0, loadMs: 0, latencyMs: null },
};

const listeners = new Set<() => void>();

export const getState = (): State => state;

export function setState(patch: Partial<State> | ((s: State) => Partial<State>)): void {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  listeners.forEach((l) => l());
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Selectors must return primitives or stable references. */
export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}
