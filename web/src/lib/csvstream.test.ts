import { describe, expect, it } from 'vitest';
import { parseCsv } from '@shared/csv.ts';
import { CsvStream, parseCsvInPieces } from '@shared/csvstream.ts';
import sample from '../../public/demo/hdfc_statement_nov.csv?raw';


const TRICKY: Record<string, string> = {
  plain: 'a,b,c\n1,2,3\n',
  'no final newline': 'a,b\n1,2',
  crlf: 'a,b\r\n1,2\r\n3,4\r\n',
  'lone cr': 'a,b\r1,2\r3,4',
  'quoted comma': 'a,"x, y",c\n',
  'escaped quote': 'a,"he said ""hi""",c\n',
  'line break in a cell': 'a,"line one\nline two",c\nnext,row,here\n',
  'crlf in a cell': 'a,"one\r\ntwo",c\r\nx,y,z\r\n',
  'quote at the very end': 'a,"b"',
  'escaped quote at the very end': 'a,"b""',
  'empty rows between': 'a,b\n\n\n1,2\n   \n3,4\n',
  'spaces are trimmed': '  a , b  \n  1 ,2\n',
  'byte order mark': '﻿a,b\n1,2\n',
  semicolons: 'a;b;c\n1;2;3\n4;5;6\n',
  tabs: 'a\tb\n1\t2\n',
  pipes: 'a|b\n1|2\n',
  'quote in the middle of a cell': 'ab"cd,ef"gh,x\n',
  'unterminated quote': 'a,"never closed\nmore,text\n',
  'other scripts': 'तारीख,विवरण\n01/01/26,रमेश कुमार\n',
  'only blanks': '\n\n  \n',
  empty: '',
};

describe('the streaming CSV reader gives exactly the rows parseCsv gives', () => {
  for (const [name, text] of Object.entries(TRICKY)) {
    it(`${name}, cut at every size`, () => {
      const want = parseCsv(text);
      for (let size = 1; size <= Math.max(2, text.length + 1); size++) {
        expect(parseCsvInPieces(text, size), `piece size ${size}`).toEqual(want);
      }
    });
  }

  it('reads a real bank statement the same way in pieces of any size', () => {
    const want = parseCsv(sample);
    for (const size of [1, 2, 3, 7, 64, 100, 1000, 4096, sample.length]) {
      expect(parseCsvInPieces(sample, size), `piece size ${size}`).toEqual(want);
    }
  });

  it('agrees with parseCsv on thousands of random inputs cut at random places', () => {
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const alphabet = ['a', 'b', ' ', ',', ',', '"', '"', '\n', '\r', '\r\n', ';', 'é'];
    for (let t = 0; t < 3000; t++) {
      let text = '';
      const len = Math.floor(rnd() * 40);
      for (let i = 0; i < len; i++) text += alphabet[Math.floor(rnd() * alphabet.length)];
      const want = parseCsv(text);
      const size = 1 + Math.floor(rnd() * 6);
      expect(parseCsvInPieces(text, size), JSON.stringify({ text, size })).toEqual(want);
    }
  });

  it('hands rows over as they complete and keeps none', () => {
    const seen: string[][] = [];
    const s = new CsvStream((r) => seen.push(r));
    s.push('a,b\n1,');
    expect(seen).toEqual([]);          // still waiting to choose the delimiter
    s.push('2\n3,4\n');
    s.end();
    expect(seen).toEqual([['a', 'b'], ['1', '2'], ['3', '4']]);
  });

  it('reads a large file in bounded pieces, and quickly', () => {
    const lines: string[] = ['Date,Narration,Ref,Debit,Credit'];
    for (let i = 0; i < 200_000; i++) lines.push(`01/01/26,"UPI/DR/${i}/SOME NAME, X/name${i}@ybl/gift",${i},${i}.00,`);
    const text = lines.join('\n');
    let count = 0;
    const t0 = performance.now();
    const s = new CsvStream(() => { count++; });
    for (let i = 0; i < text.length; i += 65536) s.push(text.slice(i, i + 65536));
    s.end();
    const ms = performance.now() - t0;
    expect(count).toBe(200_001);
    expect(ms).toBeLessThan(5000);
  });
});
