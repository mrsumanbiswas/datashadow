import { useSyncExternalStore } from 'react';
import type { LeakReport, SensitiveValue } from '@shared/leak.ts';
import type { OperationId } from '@shared/registry.ts';
import type { DemoVault, PolicyMode, PrivacyLevel } from '@shared/types.ts';

export type View = 'vault' | 'import' | 'share' | 'inspector' | 'evaluation';

/** One request the browser sent, with what it contained. */
export interface OutboundRecord {
  id: number;
  op: OperationId;
  mode: PolicyMode;
  path: string;
  bytes: number;
  at: number;
  prepMs: number;
  ok: boolean;
  body: string;
  leak: LeakReport;
}

/** One request as the server reports receiving it (debug stream). */
export interface ServerEntry {
  id: number;
  time: string;
  method: string;
  path: string;
  bytes: number;
  truncated: boolean;
  body: unknown;
}

export interface State {
  view: View;
  vault: DemoVault | null;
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
}

let state: State = {
  view: 'vault',
  vault: null,
  sensitive: [],
  mode: 'naive',
  level: 'balanced',
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  serverUp: null,
  outbound: [],
  serverEntries: [],
  results: {},
  busy: {},
  errors: {},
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
