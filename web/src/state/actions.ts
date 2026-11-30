import { scanPayload, sensitiveValuesOf } from '@shared/leak.ts';
import { OPERATIONS, type OperationId } from '@shared/registry.ts';
import type { DemoVault } from '@shared/types.ts';
import { naiveBody } from '../ops/naive.ts';
import { getState, setState, type OutboundRecord, type ServerEntry } from './store.ts';

export const API_BASE: string = import.meta.env.VITE_API_BASE ?? 'http://localhost:8080';

let nextOutboundId = 1;

export async function loadVault(): Promise<void> {
  const res = await fetch('/demo/suman.json');
  const vault = (await res.json()) as DemoVault;
  setState({ vault, sensitive: sensitiveValuesOf(vault) });
}

/** Runs an operation on the naive path: raw data to the server, result from the server. */
export async function runOperation(op: OperationId, query = ''): Promise<unknown> {
  const { vault, sensitive, mode } = getState();
  if (!vault) return undefined;
  const spec = OPERATIONS[op];
  setState((s) => ({ busy: { ...s.busy, [op]: true }, errors: { ...s.errors, [op]: undefined } }));

  const t0 = performance.now();
  const body = JSON.stringify(naiveBody(op, vault, query));
  const prepMs = performance.now() - t0;
  const record: OutboundRecord = {
    id: nextOutboundId++, op, mode, path: spec.naivePath, bytes: new TextEncoder().encode(body).length,
    at: Date.now(), prepMs, ok: false, body, leak: scanPayload(body, sensitive),
  };
  try {
    const res = await fetch(API_BASE + spec.naivePath, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    });
    if (!res.ok) throw new Error(`server answered ${res.status}`);
    const result: unknown = await res.json();
    record.ok = true;
    setState((s) => ({
      results: { ...s.results, [op]: result }, outbound: [...s.outbound, record], serverUp: true,
      busy: { ...s.busy, [op]: false },
    }));
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'request failed';
    setState((s) => ({
      outbound: [...s.outbound, record], serverUp: false,
      busy: { ...s.busy, [op]: false }, errors: { ...s.errors, [op]: message },
    }));
    return undefined;
  }
}

/** Listens to the server's debug stream so the Inspector can show what it received. */
export function connectDebugStream(): () => void {
  let es: EventSource | null = null;
  let cancelled = false;
  const add = (e: ServerEntry) =>
    setState((s) => ({ serverEntries: [...s.serverEntries.filter((x) => x.id !== e.id), e].slice(-20) }));

  fetch(API_BASE + '/v1/debug/entries')
    .then((r) => r.json())
    .then((list: ServerEntry[]) => {
      if (!cancelled) setState({ serverEntries: list.slice(-20), serverUp: true });
    })
    .catch(() => setState({ serverUp: false }));

  es = new EventSource(API_BASE + '/v1/debug/stream');
  es.onmessage = (ev) => add(JSON.parse(ev.data) as ServerEntry);
  return () => {
    cancelled = true;
    es?.close();
  };
}

export function watchConnectivity(): () => void {
  const update = () => setState({ online: navigator.onLine });
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return () => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  };
}
