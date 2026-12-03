import { detectDelimiter } from './csv.ts';

/**
 * The same CSV reading as parseCsv, but fed text in pieces, so a file far larger than memory
 * can be read as it arrives. Rows are handed to a callback the moment they are complete and
 * are not kept.
 *
 * It follows parseCsv exactly: a byte-order mark is dropped, quoted cells may hold commas,
 * quotes and line breaks, CRLF, CR and LF all end a row, every cell is trimmed, and a row with
 * nothing in it is skipped. The delimiter is chosen once, from the first part of the file.
 * A piece can end anywhere, even between the two quotes of an escaped quote or between the
 * CR and LF of a line ending; the tests cut text at every position to check that.
 */
const DETECT_AFTER = 64 * 1024;

export class CsvStream {
  private delimiter: number | null = null;
  private held = '';          // text kept back until the delimiter can be chosen
  private started = false;
  private cell = '';
  private row: string[] = [];
  private inQuotes = false;
  private quoteSeen = false;  // inside quotes, the last character was a quote not yet known to be an escape
  private crSeen = false;     // the last character was a CR, so an LF straight after belongs to it

  private onRow: (row: string[]) => void;

  constructor(onRow: (row: string[]) => void) {
    this.onRow = onRow;
  }

  push(chunk: string): void {
    if (chunk === '') return;
    if (this.delimiter === null) {
      this.held += chunk;
      const lines = this.held.split(/\r?\n/).filter((l) => l.trim() !== '').length;
      if (this.held.length < DETECT_AFTER && lines < 25) return;
      this.start();
      return;
    }
    this.scan(chunk);
  }

  /** Call once, after the last piece. */
  end(): void {
    if (this.delimiter === null) this.start();
    if (this.inQuotes && this.quoteSeen) this.inQuotes = false;   // a closing quote at the very end
    if (this.cell !== '' || this.row.length > 0) this.endRow();
  }

  private start(): void {
    let text = this.held;
    this.held = '';
    if (!this.started) {
      text = text.replace(/^﻿/, '');
      this.started = true;
    }
    this.delimiter = detectDelimiter(text).charCodeAt(0);
    this.scan(text);
  }

  private endCell(): void {
    this.row.push(this.cell.trim());
    this.cell = '';
  }

  private endRow(): void {
    this.endCell();
    const row = this.row;
    this.row = [];
    for (let i = 0; i < row.length; i++) if (row[i] !== '') { this.onRow(row); return; }
  }

  private scan(text: string): void {
    const d = this.delimiter!;
    const n = text.length;
    let seg = 0;           // start of the plain text not yet added to the cell
    let i = 0;

    // A decision left open at the end of the previous piece.
    if (this.quoteSeen) {
      this.quoteSeen = false;
      if (text.charCodeAt(0) === 34) { this.cell += '"'; i = 1; seg = 1; }
      else this.inQuotes = false;
    }
    if (this.crSeen) {
      this.crSeen = false;
      if (text.charCodeAt(i) === 10) { i++; seg = i; }
    }

    while (i < n) {
      const c = text.charCodeAt(i);
      if (this.inQuotes) {
        if (c === 34) {
          this.cell += text.slice(seg, i);
          if (i + 1 < n) {
            if (text.charCodeAt(i + 1) === 34) { this.cell += '"'; i += 2; seg = i; continue; }
            this.inQuotes = false;
            i++; seg = i;
          } else {
            this.quoteSeen = true;     // cannot tell yet whether this is an escape or the end
            i++; seg = i;
          }
        } else i++;
        continue;
      }
      if (c === 34) { this.cell += text.slice(seg, i); this.inQuotes = true; i++; seg = i; }
      else if (c === d) { this.cell += text.slice(seg, i); this.endCell(); i++; seg = i; }
      else if (c === 10) { this.cell += text.slice(seg, i); this.endRow(); i++; seg = i; }
      else if (c === 13) {
        this.cell += text.slice(seg, i);
        this.endRow();
        i++;
        if (i < n) { if (text.charCodeAt(i) === 10) i++; } else this.crSeen = true;
        seg = i;
      } else i++;
    }
    this.cell += text.slice(seg, n);
  }
}

/** Reads a whole string the same way, in pieces of `size`. For tests and small inputs. */
export function parseCsvInPieces(text: string, size: number): string[][] {
  const rows: string[][] = [];
  const s = new CsvStream((r) => rows.push(r));
  for (let i = 0; i < text.length; i += size) s.push(text.slice(i, i + size));
  s.end();
  return rows;
}
