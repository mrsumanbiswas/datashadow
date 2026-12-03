import { BudgetExceeded, BudgetTracker } from '@shared/budget.ts';
import { compareLocally, tableMatchesClient, type CohortTable } from '@shared/cohort.ts';
import { scanPayload, sensitiveValuesOf, sensitiveValuesOfAsync } from '@shared/leak.ts';
import type { ReferenceTable } from '@shared/kanon.ts';
import { decide, LEVELS, type Disclosure, type PolicyOutcome } from '@shared/policy.ts';
import { OPERATIONS, type OperationId } from '@shared/registry.ts';
import { cryptoRng } from '@shared/transform.ts';
import { Tagger, type TaggerFile } from '@shared/tagger.ts';
import { mergeTransactions } from '@shared/statement.ts';
import type { DemoVault, PolicyMode, Person, Txn } from '@shared/types.ts';
import { clearSavedVault, loadSavedVault, saveVault } from '../lib/persist.ts';
import { computeInsightsLocal, exportCsvLocal, searchLocal, summaryLocal } from '../ops/local.ts';
import { naiveBody } from '../ops/naive.ts';
import { buildBenchmark, buildSummary, finishSummary, latestMonthOf, type BenchmarkRequest } from '../ops/protected.ts';
import type { BenchmarkResult } from '../ops/results.ts';
import { evaluateShare, freshShare, reportLink, sealShare } from '../ops/share.ts';
import { getState, setState, type FileDraft, type ImportDraft, type OutboundRecord, type ServerEntry, type State } from './store.ts';
import { MAX_FILE_BYTES, readStatementFile, readStatementText, yieldNow } from '../lib/readstatement.ts';

export const API_BASE: string = import.meta.env.VITE_API_BASE ?? 'http://localhost:8080';

const BUDGET_LIMIT = 20;
let nextOutboundId = 1;

/** Random per page load. It is the only key to this tab's server-received view. */
function newSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
export const SESSION_ID = newSessionId();

// Noised releases are remembered, so asking again returns the same values for free.
let budget = new BudgetTracker<BenchmarkRequest>(BUDGET_LIMIT);
const benchmarkCache = new Map<string, BenchmarkResult>();
// Public cohort statistics, downloaded once and kept on the device.
let cohortTable: CohortTable | null = null;
// The on-device tagger, loaded once from this app's own files.
let tagger: Tagger | null = null;
let taggerLoading: Promise<void> | null = null;

/** The loaded model, or null. */
export function getTagger(): Tagger | null {
  return tagger;
}

/** Loads the model if it is there. Anything that needs it works without it, with the names list. */
export function ensureTagger(): Promise<void> {
  if (tagger || getState().tagger.status === 'missing') return Promise.resolve();
  taggerLoading ??= (async () => {
    const t0 = performance.now();
    try {
      const res = await fetch('/model/tagger.json');
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) throw new Error('no model');
      const text = await res.text();
      tagger = new Tagger(JSON.parse(text) as TaggerFile);
      const loadMs = performance.now() - t0;
      const t1 = performance.now();
      for (let i = 0; i < 5; i++) tagger.spans('UPI/PRIYA/priya@okaxis/123456789');
      setState({ tagger: { status: 'ready', bytes: text.length, loadMs, latencyMs: (performance.now() - t1) / 5 } });
    } catch {
      setState({ tagger: { status: 'missing', bytes: 0, loadMs: 0, latencyMs: null } });
    }
  })();
  return taggerLoading;
}

/** A profile with nothing in it. Imported data never inherits the sample person's details. */
export function blankPerson(): Person {
  return {
    id: 'me', full_name: '', first_name: '', last_name: '', dob: '', phone: '', email: '', aadhaar: '', pan: '', upi: '', card: '',
    city: '', state: '', pin: '', employer: '', monthly_income: 0, bank: '', ifsc: '', account_number: '',
  };
}

async function fetchSample(): Promise<DemoVault> {
  const res = await fetch('/demo/suman.json');
  return { ...((await res.json()) as DemoVault), source: 'sample', savedAt: new Date().toISOString() };
}

function startFresh(vault: DemoVault | null): Partial<State> {
  budget = new BudgetTracker<BenchmarkRequest>(BUDGET_LIMIT);
  benchmarkCache.clear();
  return {
    vault, sensitive: vault ? sensitiveValuesOf(vault) : [], vaultReady: true, results: {}, errors: {}, outbound: [], serverEntries: [],
    budget: { spent: 0, limit: BUDGET_LIMIT }, queue: [], importDraft: null, importError: null,
    share: freshShare(), view: 'vault',
  };
}

/** Whatever the user put on this device before, or nothing. There is no built-in data. */
export async function loadVault(): Promise<void> {
  const saved = await loadSavedVault();
  setState({ vault: saved, sensitive: saved ? sensitiveValuesOf(saved) : [], vaultReady: true, remembered: saved ? true : null });
}

/** The made-up sample person, loaded only when the user asks for it. */
export async function loadSampleData(): Promise<void> {
  const vault = await fetchSample();
  setState({ ...startFresh(vault), remembered: null });
  setState({ remembered: await saveVault(vault) });
}

/** Forgets whatever is stored on this device. The app goes back to empty. */
export async function removeMyData(): Promise<void> {
  await clearSavedVault();
  setState({ ...startFresh(null), remembered: null });
}

/** Details the user types in for sharing. They stay in this browser with the rest of the vault. */
export async function updateProfile(patch: Partial<Person>): Promise<void> {
  const { vault } = getState();
  if (!vault || vault.source !== 'imported') return;
  const next: DemoVault = { ...vault, person: { ...vault.person, ...patch } };
  setState({ vault: next, sensitive: sensitiveValuesOf(next), share: { ...getState().share, acceptRisk: false } });
  setState({ remembered: await saveVault(next) });
}


let importAbort: AbortController | null = null;

/** Stops a read that is in progress. Files already read stay chosen. */
export function cancelImport(): void {
  importAbort?.abort();
}

/** The built-in sample statement and anything else that arrives as text. */
export async function readStatement(text: string, fileName: string): Promise<void> {
  await ensureTagger();
  const r = readStatementText(text, fileName, tagger);
  if ('error' in r) setState({ importDraft: null, importError: r.error });
  else if ('draft' in r) setState({ importDraft: { files: [r.draft], active: 0, failed: [] }, importError: null });
}

/**
 * Reads one or more statement files, a piece at a time, so a very large one does not freeze the
 * page or fill memory with its text. A file that cannot be read is reported by name and the
 * others still go through. With `append`, they join the statements already chosen.
 */
export async function importFiles(files: File[], append = false): Promise<void> {
  if (files.length === 0 || getState().importProgress) return;
  await ensureTagger();
  const ac = new AbortController();
  importAbort = ac;
  const drafts: FileDraft[] = [];
  const failed: { fileName: string; message: string }[] = [];
  let cancelled = false;
  try {
    for (let k = 0; k < files.length; k++) {
      const file = files[k]!;
      if (file.size > MAX_FILE_BYTES) {
        failed.push({ fileName: file.name, message: `That file is larger than ${MAX_FILE_BYTES / 1048576} MB, which is more than this page can read.` });
        continue;
      }
      const base = { fileName: file.name, fileIndex: k, fileCount: files.length };
      setState({ importProgress: { ...base, phase: 'reading', bytes: 0, size: file.size, rows: 0, done: 0, of: 0 } });
      await yieldNow();
      const r = await readStatementFile(file, tagger, (p) => setState({ importProgress: { ...base, ...p } }), ac.signal);
      if ('cancelled' in r) { cancelled = true; break; }
      if ('error' in r) failed.push({ fileName: file.name, message: r.error });
      else drafts.push(r.draft);
    }
  } finally {
    setState({ importProgress: null });
    importAbort = null;
  }
  if (cancelled) return;
  const before = append ? getState().importDraft : null;
  if (drafts.length === 0 && !before) {
    const message = failed.length === 1 ? failed[0]!.message : `None of the ${failed.length} files could be read. ${failed.map((f) => `${f.fileName}: ${f.message}`).join(' ')}`;
    setState({ importDraft: null, importError: message });
    return;
  }
  const all = [...(before?.files ?? []), ...drafts];
  setState({
    importDraft: { files: all, active: before ? Math.min(before.files.length, all.length - 1) : 0, failed: [...(before?.failed ?? []), ...failed] },
    importError: null,
  });
}

export async function loadSampleStatement(): Promise<void> {
  const res = await fetch('/demo/hdfc_statement_nov.csv');
  await readStatement(await res.text(), 'hdfc_statement_nov.csv');
}

export function discardImport(): void {
  setState({ importDraft: null, importError: null });
}

export function setActiveImportFile(i: number): void {
  setState((s) => (s.importDraft ? { importDraft: { ...s.importDraft, active: i } } : {}));
}

export function removeImportFile(i: number): void {
  const d = getState().importDraft;
  if (!d) return;
  const files = d.files.filter((_, k) => k !== i);
  if (files.length === 0) setState({ importDraft: null, importError: null });
  else setState({ importDraft: { ...d, files, active: Math.min(d.active, files.length - 1) } });
}

/** Past this many transactions, finding the repeats between files is left to the moment of saving. */
const EXACT_PREVIEW_LIMIT = 150_000;

export interface MergePreview {
  /** Transactions in all the chosen files, repeats included. */
  total: number;
  /** After repeats are counted once, or null when there are too many to check just to show a number. */
  unique: number | null;
  duplicates: number | null;
  /** How many would be new next to what is already there, or null as above. */
  added: number | null;
}

/** What saving would produce, so the screen can say it before it happens. */
export function previewMerge(d: ImportDraft, existing: Txn[] | null): MergePreview {
  const lists = d.files.map((f) => f.transactions);
  const total = lists.reduce((n, l) => n + l.length, 0);
  if (total + (existing?.length ?? 0) > EXACT_PREVIEW_LIMIT) return { total, unique: lists.length === 1 ? total : null, duplicates: lists.length === 1 ? 0 : null, added: existing ? null : total };
  const { merged, duplicates } = mergeTransactions([...(existing ? [existing] : []), ...lists]);
  return { total, unique: merged.length, duplicates, added: merged.length - (existing?.length ?? 0) };
}

/**
 * Saves the chosen statements. By default they replace the vault. With mode 'add' they join the
 * user's own data that is already there, and a transaction already present is not added twice.
 */
export async function saveImport(mode: 'replace' | 'add' = 'replace'): Promise<void> {
  const { importDraft: d, vault } = getState();
  if (!d || getState().importProgress) return;
  const big = d.files.reduce((n, f) => n + f.count, 0) > 50_000;
  if (big) {
    setState({ importProgress: { phase: 'saving', fileName: '', fileIndex: 0, fileCount: d.files.length, bytes: 0, size: 0, rows: 0, done: 0, of: 0 } });
    await yieldNow();
  }
  const keep = mode === 'add' && vault?.source === 'imported' ? vault : null;
  const { merged } = mergeTransactions([...(keep ? [keep.transactions] : []), ...d.files.map((f) => f.transactions)]);
  const names = [...new Set([...(keep ? (keep.fileNames ?? (keep.fileName ? [keep.fileName] : [])) : []), ...d.files.map((f) => f.fileName)])];
  // Only the statements' own data: the sample person's name, ids and income are never carried over.
  const next: DemoVault = {
    person: keep ? keep.person : blankPerson(), transactions: merged, source: 'imported',
    fileName: names.length === 1 ? names[0] : `${names.length} statements`, fileNames: names, savedAt: new Date().toISOString(),
  };
  // New data starts a new privacy budget and forgets releases made about the old data.
  budget = new BudgetTracker<BenchmarkRequest>(BUDGET_LIMIT);
  benchmarkCache.clear();
  const sensitiveList = big ? await sensitiveValuesOfAsync(next, yieldNow) : sensitiveValuesOf(next);
  setState({
    vault: next, sensitive: sensitiveList, results: {}, errors: {}, outbound: [],
    budget: { spent: 0, limit: BUDGET_LIMIT }, queue: [], importDraft: null, importError: null, importProgress: null, view: 'vault',
    serverEntries: [], share: freshShare(), mode: 'protected', shareStopped: false, saveProgress: big ? 0 : null,
  });
  const ok = await saveVault(next, big ? (f) => setState({ saveProgress: f }) : undefined);
  setState({ remembered: ok, saveProgress: null });
}

export function setChoice(rowId: string, choice: Disclosure): void {
  setState((s) => ({ share: { ...s.share, choices: { ...s.share.choices, [rowId]: choice }, acceptRisk: false } }));
}

export function widenIncomeBand(): void {
  setState((s) => ({ share: { ...s.share, widenSteps: s.share.widenSteps + 1, acceptRisk: false } }));
}

export function setAcceptRisk(v: boolean): void {
  setState((s) => ({ share: { ...s.share, acceptRisk: v } }));
}

/** Downloads the public reference sample once, so k-anonymity can be counted on the device. */
export async function loadReference(): Promise<void> {
  if (getState().reference || !getState().online) return;
  try {
    const res = await fetch(`${API_BASE}/v1/public/reference`);
    if (!res.ok) throw new Error(`server answered ${res.status}`);
    setState({ reference: (await res.json()) as ReferenceTable, serverUp: true });
  } catch {
    setState({ serverUp: false });
  }
}

export function setMode(mode: PolicyMode): void {
  // Naive mode sends raw records to a deliberately leaky endpoint, so it never runs on the user's own data.
  if (mode === 'naive' && getState().vault?.source === 'imported') return;
  setState({ mode, results: {}, errors: {}, queue: [] });
}

export function setMonths(months: number): void {
  setState((s) => ({ share: { ...s.share, months, acceptRisk: false } }));
}

export function setLifetime(seconds: number): void {
  setState((s) => ({ share: { ...s.share, lifetime: seconds } }));
}

/** Deletes the server's copy of the last share. Only the secret returned when it was made can do this. */
export async function stopSharing(): Promise<void> {
  const shared = getState().results.share as { id: string; deleteToken: string } | undefined;
  if (!shared) return;
  setError('share', undefined);
  try {
    const res = await fetch(`${API_BASE}/v1/derived/share/${shared.id}`, { method: 'DELETE', headers: { 'X-Delete-Token': shared.deleteToken } });
    // 404 means it is already gone, which is what was asked for.
    if (res.status !== 204 && res.status !== 404) throw new Error(`the server answered ${res.status}`);
    setState((s) => ({ results: { ...s.results, share: undefined }, shareStopped: true }));
  } catch (err) {
    setError('share', `Could not stop sharing: ${err instanceof Error ? err.message : 'request failed'}. The link still works until it expires.`);
  }
}

function addRecord(r: Omit<OutboundRecord, 'id' | 'at'>): OutboundRecord {
  const rec: OutboundRecord = { ...r, id: nextOutboundId++, at: Date.now() };
  setState((s) => ({ outbound: [...s.outbound, rec] }));
  return rec;
}

const setBusy = (op: OperationId, v: boolean) => setState((s) => ({ busy: { ...s.busy, [op]: v } }));
const setError = (op: OperationId, msg: string | undefined) => setState((s) => ({ errors: { ...s.errors, [op]: msg } }));
const setResult = (op: OperationId, v: unknown) => setState((s) => ({ results: { ...s.results, [op]: v } }));

async function post(path: string, body: string): Promise<{ status: number; json: unknown }> {
  const res = await fetch(API_BASE + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Session': SESSION_ID }, body,
  });
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    /* an empty or non-JSON body */
  }
  return { status: res.status, json };
}

const bytesOf = (s: string) => new TextEncoder().encode(s).length;

/** Runs an operation under the current mode. */
export async function runOperation(op: OperationId, query = ''): Promise<unknown> {
  if (!getState().vault) return undefined;
  setBusy(op, true);
  setError(op, undefined);
  try {
    return getState().mode === 'naive' ? await runNaive(op, query) : await runProtected(op, query);
  } finally {
    setBusy(op, false);
  }
}

// ------------------------------------------------------------------- naive

/** The baseline: raw data to the server, result from the server. Kept to measure against. */
async function runNaive(op: OperationId, query: string): Promise<unknown> {
  const { vault, sensitive } = getState();
  const spec = OPERATIONS[op];
  const t0 = performance.now();
  const body = JSON.stringify(naiveBody(op, vault!, query));
  const prepMs = performance.now() - t0;
  const base = {
    op, mode: 'naive' as const, path: spec.naivePath, sent: true, bytes: bytesOf(body), prepMs, body,
    leak: scanPayload(body, sensitive),
  };
  try {
    const { status, json } = await post(spec.naivePath, body);
    if (status !== 200) throw new Error(`server answered ${status}`);
    addRecord({ ...base, ok: true });
    setState({ serverUp: true });
    setResult(op, json);
    return json;
  } catch (err) {
    addRecord({ ...base, ok: false });
    setState({ serverUp: false });
    setError(op, err instanceof Error ? err.message : 'request failed');
    return undefined;
  }
}

// --------------------------------------------------------------- protected

function localResult(op: OperationId, query: string, vault: DemoVault): unknown {
  const t = vault.transactions;
  switch (op) {
    case 'insights': return computeInsightsLocal(t);
    case 'search': return searchLocal(t, query);
    case 'export': return { csv: exportCsvLocal(t) };
    case 'summary': return { text: summaryLocal(t) };
    default: return undefined;
  }
}

async function runProtected(op: OperationId, query: string): Promise<unknown> {
  const { vault, online, level, sensitive } = getState();
  const txns = vault!.transactions;
  const month = latestMonthOf(txns);
  const epsilon = LEVELS[level].epsilon;
  const key = `benchmark:${month}:${epsilon}`;

  if (op === 'share') await loadReference();
  const sharing = op === 'share'
    ? evaluateShare(vault!, { share: getState().share, level, online, budget: { spent: budget.spent, limit: BUDGET_LIMIT }, reference: getState().reference })
    : null;

  const outcome: PolicyOutcome = sharing
    ? sharing.outcome
    : decide({
        op, online, level, budget: { spent: budget.spent, limit: BUDGET_LIMIT },
        alreadyReleased: op === 'benchmark' && budget.has(key),
        dataCached: cohortTable !== null,
      });
  const base = {
    op, mode: 'protected' as const, decision: outcome.decision, ruleId: outcome.ruleId, reason: outcome.reason,
    actions: outcome.actions, leak: { hits: [], bytes: 0 }, body: '',
  };
  const local = { ...base, path: 'on this device', sent: false, bytes: 0, ok: true };

  if (outcome.decision === 'BLOCK') {
    addRecord({ ...local, path: 'blocked', ok: false, prepMs: 0 });
    setError(op, outcome.reason);
    return undefined;
  }
  if (outcome.queued) {
    addRecord({ ...local, path: 'waiting for a connection', queued: true, prepMs: 0 });
    setState((s) => ({ queue: s.queue.includes(op) ? s.queue : [...s.queue, op] }));
    return undefined;
  }
  if (outcome.decision === 'LOCAL' && op === 'benchmark') return benchmarkOnDevice(local, txns, month);
  if (outcome.decision === 'LOCAL') {
    const t0 = performance.now();
    const result = localResult(op, query, vault!);
    addRecord({ ...local, prepMs: performance.now() - t0 });
    setResult(op, result);
    return result;
  }

  // REMOTE_DERIVED or HYBRID: build the derived request, send it, restore exact values.
  if (op === 'benchmark') {
    const cached = benchmarkCache.get(key);
    if (cached) {
      addRecord({ ...local, path: 'served from an earlier release', cached: true, prepMs: 0 });
      setResult(op, cached);
      return cached;
    }
    const t0 = performance.now();
    let req: BenchmarkRequest;
    try {
      req = budget.release(key, epsilon, () => buildBenchmark(txns, month, epsilon, cryptoRng));
    } catch (e) {
      if (!(e instanceof BudgetExceeded)) throw e;
      setError(op, e.message);
      return undefined;
    }
    setState({ budget: { spent: budget.spent, limit: BUDGET_LIMIT } });
    const body = JSON.stringify(req);
    const prepMs = performance.now() - t0;
    const sent = await sendDerived('/v1/derived/benchmark', op, body, prepMs, base, sensitive, epsilon);
    if (!sent) return undefined;
    const result = sent as BenchmarkResult;
    benchmarkCache.set(key, result);
    setResult(op, result);
    return result;
  }

  if (op === 'summary') {
    const t0 = performance.now();
    await ensureTagger();
    const plan = buildSummary(txns, tagger);
    const body = JSON.stringify(plan.request);
    const prepMs = performance.now() - t0;
    const sent = await sendDerived('/v1/derived/summary', op, body, prepMs, base, sensitive);
    if (!sent) return undefined;
    const { text, largest_ref } = sent as { text: string; largest_ref: string };
    const result = { text: finishSummary(plan, text, largest_ref) };
    setResult(op, result);
    return result;
  }

  if (op === 'share' && sharing) {
    const t0 = performance.now();
    const sealed = await sealShare(sharing.draft);
    const body = JSON.stringify({ ...sealed.request, ttl_seconds: getState().share.lifetime });
    const prepMs = performance.now() - t0;
    const sent = await sendDerived('/v1/derived/share', op, body, prepMs, base, sensitive);
    if (!sent) return undefined;
    const { id, delete_token: deleteToken, expires_at: expiresAt } = sent as { id: string; delete_token: string; expires_at: string };
    const result = {
      id, link: reportLink(id, sealed.keyLetters), encrypted: Object.keys(sharing.draft.exact),
      generalised: sharing.draft.generalised, k: sharing.k, expiresAt, deleteToken,
    };
    setState({ shareStopped: false });
    setResult(op, result);
    return result;
  }

  addRecord({ ...local, path: 'not available', ok: false, prepMs: 0 });
  setError(op, 'This operation has no protected path.');
  return undefined;
}

/**
 * Download the cohort's public statistics (once) and compare on the device. The request
 * is a plain GET with no body, so nothing about the user leaves.
 */
async function benchmarkOnDevice(
  local: Omit<OutboundRecord, 'id' | 'at' | 'prepMs'>, txns: Txn[], month: string,
): Promise<BenchmarkResult | undefined> {
  const t0 = performance.now();
  let fetched = 0;
  if (!cohortTable) {
    try {
      const res = await fetch(`${API_BASE}/v1/public/cohort`);
      if (!res.ok) throw new Error(`server answered ${res.status}`);
      const text = await res.text();
      const table = JSON.parse(text) as CohortTable;
      if (!tableMatchesClient(table)) throw new Error('the statistics do not match this version of the app');
      cohortTable = table;
      fetched = bytesOf(text);
      setState({ serverUp: true });
    } catch (err) {
      setState({ serverUp: false });
      addRecord({ ...local, path: 'download failed', ok: false, prepMs: performance.now() - t0 });
      setError('benchmark', err instanceof Error ? err.message : 'download failed');
      return undefined;
    }
  }
  const result: BenchmarkResult = {
    month, cohort_size: cohortTable.cohort_size, percentiles: compareLocally(cohortTable, txns, month),
  };
  addRecord({
    ...local, path: fetched ? 'downloaded public statistics, compared on this device' : 'on this device',
    fetchedBytes: fetched || undefined, prepMs: performance.now() - t0,
  });
  setResult('benchmark', result);
  return result;
}

async function sendDerived(
  path: string, op: OperationId, body: string, prepMs: number,
  base: Omit<OutboundRecord, 'id' | 'at' | 'path' | 'sent' | 'bytes' | 'ok' | 'prepMs'>,
  sensitive: ReturnType<typeof getState>['sensitive'], epsilon?: number,
): Promise<unknown | undefined> {
  const rec = { ...base, path, sent: true, bytes: bytesOf(body), prepMs, body, leak: scanPayload(body, sensitive), epsilon };
  try {
    const { status, json } = await post(path, body);
    if (status === 422) {
      const kinds = (json as { findings?: string[] } | null)?.findings?.join(', ') ?? 'identifiers';
      addRecord({ ...rec, ok: false });
      setError(op, `The server's privacy firewall refused this request (found: ${kinds}).`);
      return undefined;
    }
    if (status === 429) {
      addRecord({ ...rec, ok: false });
      setError(op, (json as { error?: string } | null)?.error ?? 'Too many requests from this network. Wait a moment and try again.');
      return undefined;
    }
    if (status !== 200) throw new Error(`server answered ${status}`);
    addRecord({ ...rec, ok: true });
    setState({ serverUp: true });
    return json;
  } catch (err) {
    addRecord({ ...rec, ok: false });
    setState({ serverUp: false });
    setError(op, err instanceof Error ? err.message : 'request failed');
    return undefined;
  }
}

/** Sends whatever was held while offline. */
export async function flushQueue(): Promise<void> {
  const q = getState().queue;
  if (q.length === 0 || !getState().online) return;
  setState({ queue: [] });
  for (const op of q) await runOperation(op);
}

// ----------------------------------------------------------- debug + network

/** Listens to the server's debug stream so the Inspector can show what it received. */
export function connectDebugStream(): () => void {
  let es: EventSource | null = null;
  let cancelled = false;
  const add = (e: ServerEntry) =>
    setState((s) => ({ serverEntries: [...s.serverEntries.filter((x) => x.id !== e.id), e].slice(-20) }));

  fetch(`${API_BASE}/v1/debug/entries?session=${SESSION_ID}`)
    .then((r) => r.json())
    .then((list: ServerEntry[]) => {
      if (!cancelled) setState({ serverEntries: list.slice(-20), serverUp: true });
    })
    .catch(() => setState({ serverUp: false }));

  es = new EventSource(`${API_BASE}/v1/debug/stream?session=${SESSION_ID}`);
  es.onmessage = (ev) => add(JSON.parse(ev.data) as ServerEntry);
  return () => {
    cancelled = true;
    es?.close();
  };
}

export function watchConnectivity(): () => void {
  const onOnline = () => {
    setState({ online: true });
    void flushQueue();
  };
  const onOffline = () => setState({ online: false });
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  return () => {
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
  };
}
