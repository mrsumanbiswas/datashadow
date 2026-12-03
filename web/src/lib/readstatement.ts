import { StatementStream } from '@shared/importstream.ts';
import type { Tagger } from '@shared/tagger.ts';
import type { FileDraft } from '../state/store.ts';

/**
 * Reading a statement file in the browser, however big it is.
 *
 * The file is read as a stream, a piece at a time, so it never exists in memory as one string. The
 * page is given back to the browser every few milliseconds so it keeps painting and a progress bar
 * moves, and the work can be cancelled. Small files get the on-device model on every row. For a
 * large file the rules and the names list label every row, and the model then runs on the most
 * recent rows that could hold a name: those are the only ones a summary can send, and the model
 * costs about 13 ms a row.
 */
export const SMALL_FILE_BYTES = 2 * 1024 * 1024;
export const MODEL_ROWS_ON_LARGE_FILES = 1000;
const SLICE = 32 * 1024;
export const MAX_ROWS = 2_000_000;
export const MAX_FILE_BYTES = 400 * 1024 * 1024;

export interface Progress {
  phase: 'reading' | 'model';
  bytes: number;
  size: number;
  rows: number;
  done: number;
  of: number;
}

export type ReadOutcome = { draft: FileDraft } | { error: string } | { cancelled: true };

// One shared channel: posting a message gives the browser a turn to paint, without the 4 ms delay setTimeout adds.
const channel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
let waiting: (() => void) | null = null;
if (channel) {
  channel.port1.onmessage = () => {
    const w = waiting;
    waiting = null;
    w?.();
  };
}
export function yieldNow(): Promise<void> {
  if (!channel) return new Promise((r) => setTimeout(r, 0));
  return new Promise((r) => { waiting = r; channel.port2.postMessage(0); });
}

function draftOf(fileName: string, size: number, out: Exclude<ReturnType<StatementStream['finish']>, { error: string }>, ms: number, large: boolean, looked: number, candidates: number): FileDraft {
  return {
    fileName, size, header: out.header, preview: out.preview, count: out.transactions.length,
    skipped: out.skipped, skippedCount: out.skippedCount, classification: out.classifier.result(), directKeys: out.classifier.directKeys, transactions: out.transactions,
    stats: { ms, large, modelRows: looked, modelCandidates: candidates, distinctLimit: out.classifier.distinctLimitReached },
  };
}

/** For text that is already in memory, such as the built-in sample. */
export function readStatementText(text: string, fileName: string, tagger: Tagger | null): ReadOutcome {
  const t0 = performance.now();
  const s = new StatementStream({ tagger, maxRows: MAX_ROWS });
  s.push(text);
  const out = s.finish();
  if ('error' in out) return { error: out.error };
  return { draft: draftOf(fileName, text.length, out, Math.round(performance.now() - t0), false, 0, 0) };
}

export async function readStatementFile(file: File, tagger: Tagger | null, onProgress: (p: Progress) => void, signal: AbortSignal): Promise<ReadOutcome> {
  const t0 = performance.now();
  const large = file.size > SMALL_FILE_BYTES;
  const stream = new StatementStream({ tagger: large ? null : tagger, maxRows: MAX_ROWS });
  const reader = file.stream().getReader();
  const decoder = new TextDecoder('utf-8');
  let bytes = 0;
  let lastUi = 0;
  let lastYield = performance.now();
  const report = (phase: Progress['phase'], done = 0, of = 0) =>
    onProgress({ phase, bytes, size: file.size, rows: stream.rows, done, of });

  for (;;) {
    if (signal.aborted) { await reader.cancel().catch(() => undefined); return { cancelled: true }; }
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    const text = decoder.decode(value, { stream: true });
    // The browser can hand over a megabyte or more at a time. Working through it in small slices
    // keeps each stretch short, so the page can still respond in between.
    for (let at = 0; at < text.length; at += SLICE) {
      stream.push(text.slice(at, at + SLICE));
      const now = performance.now();
      if (now - lastUi > 80) { report('reading'); lastUi = now; }
      if (now - lastYield > 10) { await yieldNow(); lastYield = performance.now(); }
    }
  }
  stream.push(decoder.decode());
  const out = stream.finish();
  if ('error' in out) return { error: out.error };

  let looked = 0;
  let candidates = 0;
  if (large && tagger) {
    report('model', 0, 1);
    const r = await out.classifier.addModel(out.transactions, tagger, MODEL_ROWS_ON_LARGE_FILES, async (d, of) => {
      report('model', d, of);
      await yieldNow();
      return signal.aborted ? 'stop' : undefined;
    });
    if (signal.aborted) return { cancelled: true };
    looked = r.looked;
    candidates = r.candidates;
  }
  return { draft: draftOf(file.name, file.size, out, Math.round(performance.now() - t0), large, looked, candidates) };
}
