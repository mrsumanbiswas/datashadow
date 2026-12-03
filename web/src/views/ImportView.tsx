import { Fragment, useMemo, useRef, type ReactNode } from 'react';
import type { CellFinding, ColumnProfile } from '@shared/sensitivity.ts';
import { Button, Card, ClassTag } from '../components/ui.tsx';
import { cancelImport, discardImport, importFiles, loadSampleStatement, previewMerge, removeImportFile, saveImport, setActiveImportFile } from '../state/actions.ts';
import { useStore, type FileDraft, type ImportProgress } from '../state/store.ts';

const PREVIEW_ROWS = 8;

function Cell({ text, findings, profile }: { text: string; findings: CellFinding[]; profile: ColumnProfile }) {
  const own = findings.filter((f) => f.cls === 'direct_identifier').sort((a, b) => a.start - b.start);
  const parts: ReactNode[] = [];
  let pos = 0;
  own.forEach((f, i) => {
    parts.push(<Fragment key={`t${i}`}>{text.slice(pos, f.start)}</Fragment>);
    parts.push(
      <mark key={`m${i}`} className="flag" title={`${f.kind} · found by ${f.layer} · ${f.reason}`}>{text.slice(f.start, f.end)}</mark>,
    );
    pos = f.end;
  });
  parts.push(<Fragment key="end">{text.slice(pos)}</Fragment>);
  const tone = profile.cls === 'quasi_identifier' ? 'cell--quasi' : profile.cls === 'sensitive_attribute' ? 'cell--sens' : '';
  return <td className={`t-mono-sm cell ${tone}`}>{parts}</td>;
}

function Preview({ d }: { d: FileDraft }) {
  const { header, classification: c } = d;
  const shown = d.preview.slice(0, PREVIEW_ROWS);
  return (
    <div className="preview-scroll">
      <table className="stmt">
        <thead>
          <tr>
            {c.columns.map((p) => (
              <th key={p.col}>
                <div className="t-label muted">{header.labels[p.col]}</div>
                <ClassTag cls={p.cls} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.row}>
              {c.columns.map((p) => (
                <Cell key={p.col} text={r.raw[p.col] ?? ''} profile={p}
                  findings={c.findings.filter((f) => f.row === r.row - 1 && f.col === p.col)} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const mb = (b: number) => (b / 1048576).toFixed(b >= 10 * 1048576 ? 0 : 1);

/** A read or a save that takes a while: what it is doing, how far along, and a way to stop it. */
function Progress({ p }: { p: ImportProgress }) {
  const share = p.phase === 'reading' ? (p.size ? p.bytes / p.size : 0) : p.phase === 'model' ? (p.of ? p.done / p.of : 0) : 0;
  const what = p.phase === 'reading'
    ? `Reading ${p.fileName}${p.fileCount > 1 ? ` (${p.fileIndex + 1} of ${p.fileCount})` : ''}: ${mb(p.bytes)} of ${mb(p.size)} MB, ${p.rows.toLocaleString('en-IN')} transactions`
    : p.phase === 'model'
      ? `Checking the most recent rows with the on-device model: ${p.done.toLocaleString('en-IN')} of ${p.of.toLocaleString('en-IN')}`
      : 'Putting the statements together…';
  return (
    <div className="progress" role="status" aria-live="polite">
      <div className="progress__text t-body">{what}</div>
      <div className="progress__bar" aria-hidden="true"><span style={{ width: `${Math.max(2, Math.round(share * 100))}%` }} /></div>
      <div className="progress__foot">
        <span className="t-body-sm muted">Everything happens in this browser. Nothing is uploaded.</span>
        {p.phase !== 'saving' && <Button onClick={cancelImport}>Cancel</Button>}
      </div>
    </div>
  );
}

function Drop() {
  const input = useRef<HTMLInputElement>(null);
  const error = useStore((s) => s.importError);
  const progress = useStore((s) => s.importProgress);
  return (
    <Card className="drop">
      <h2 className="t-heading">Import a bank statement</h2>
      <p className="t-body muted">
        Choose one or more statements exported as CSV from your bank: several months, or several accounts. They are read and checked for sensitive details in this browser. Nothing is uploaded.
      </p>
      <div className="drop__actions">
        <input
          ref={input} type="file" accept=".csv,.txt,text/csv" multiple aria-label="Statement file" className="visually-hidden"
          onChange={(e) => { const f = Array.from(e.target.files ?? []); if (f.length) void importFiles(f); e.target.value = ''; }}
        />
        <Button variant="primary" onClick={() => input.current?.click()}>Choose CSV files</Button>
        <Button onClick={() => void loadSampleStatement()}>Use the sample statement</Button>
      </div>
      {progress && <Progress p={progress} />}
      {error && <p className="t-body notice notice--bad" role="alert">{error}</p>}
    </Card>
  );
}

/** Identifiers counted once even when the same phone or UPI ID turns up in several files. */
function distinctDirect(files: FileDraft[]): number {
  if (files.length === 1) return files[0]!.classification.summary.directValues;
  const seen = new Set<string>();
  for (const f of files) for (const k of f.directKeys) seen.add(k);
  return seen.size;
}

function FileStrip({ files, active, onAdd }: { files: FileDraft[]; active: number; onAdd: () => void }) {
  return (
    <div className="filestrip" role="tablist" aria-label="Statements chosen">
      {files.map((f, i) => (
        <span key={`${f.fileName}-${i}`} className={`filetab ${i === active ? 'is-on' : ''}`}>
          <button type="button" role="tab" aria-selected={i === active} className="filetab__name" onClick={() => setActiveImportFile(i)}>
            {f.fileName} <span className="t-mono-sm">· {f.count.toLocaleString('en-IN')} rows</span>
          </button>
          <button type="button" className="filetab__x" aria-label={`Remove ${f.fileName}`} onClick={() => removeImportFile(i)}>×</button>
        </span>
      ))}
      <Button onClick={onAdd}>Add more files</Button>
    </div>
  );
}

export function ImportView() {
  const d = useStore((s) => s.importDraft);
  const model = useStore((s) => s.tagger);
  const vault = useStore((s) => s.vault);
  const progress = useStore((s) => s.importProgress);
  const more = useRef<HTMLInputElement>(null);
  const existing = vault?.source === 'imported' ? vault : null;
  // Working out repeats between files can be slow for a big import, so it is done once per change, not per render.
  const alone = useMemo(() => (d ? previewMerge(d, null) : null), [d]);
  const withExisting = useMemo(() => (d && existing ? previewMerge(d, existing.transactions) : null), [d, existing]);

  if (!d || !alone) {
    return (
      <div className="view">
        <header className="view__head">
          <div>
            <p className="t-label muted">Import</p>
            <h1 className="t-display-l">Bring your own statements</h1>
          </div>
        </header>
        <Drop />
      </div>
    );
  }

  const f = d.files[d.active]!;
  const many = d.files.length > 1;
  const { summary: s, columns } = f.classification;
  const direct = many ? distinctDirect(d.files) : s.directValues;
  const quasi = Math.max(...d.files.map((x) => x.classification.summary.quasiColumns));
  const sens = Math.max(...d.files.map((x) => x.classification.summary.sensitiveColumns));
  const total = direct + quasi + sens;
  const kinds = Object.entries(s.byKind).map(([k, n]) => `${n} ${k.replace('_', ' ')}`).join(' · ');

  const n = (v: number) => v.toLocaleString('en-IN');
  // What saving would do, said before it happens.
  const saveNote = existing && withExisting
    ? withExisting.added !== null && withExisting.unique !== null
      ? `Adding gives ${n(withExisting.unique)} transactions: ${n(withExisting.added)} new, ${n(alone.total - withExisting.added)} already in your data and not added twice. Replacing keeps only these ${n(alone.unique ?? alone.total)}.`
      : `Adding joins ${n(alone.total)} transactions to the ${n(existing.transactions.length)} you already have. Any that are in both are counted once when you save.`
    : many
      ? alone.unique !== null
        ? `${n(alone.unique)} transactions in all${(alone.duplicates ?? 0) > 0 ? `; ${n(alone.duplicates!)} repeated ${alone.duplicates === 1 ? 'row is' : 'rows are'} counted once` : ''}.`
        : `${n(alone.total)} transactions in all. Any that are in more than one file are counted once when you save.`
      : `${n(alone.total)} transactions.`;

  return (
    <div className="view">
      <header className="view__head">
        <div>
          <p className="t-label muted">Import · {many ? `${d.files.length} files` : f.fileName}</p>
          <h1 className="t-display-l">We found {total} sensitive items, before anything left this device</h1>
          <p className="t-body muted share__lead">Detection ran in your browser. Nothing has been uploaded.{many ? ' Identifiers that appear in more than one file are counted once.' : ''}</p>
        </div>
      </header>

      <input
        ref={more} type="file" accept=".csv,.txt,text/csv" multiple aria-label="More statement files" className="visually-hidden"
        onChange={(e) => { const x = Array.from(e.target.files ?? []); if (x.length) void importFiles(x, true); e.target.value = ''; }}
      />
      <FileStrip files={d.files} active={d.active} onAdd={() => more.current?.click()} />
      {progress && <Progress p={progress} />}
      {d.failed.map((x) => (
        <p key={x.fileName} className="t-body-sm notice notice--bad" role="alert"><strong>{x.fileName}</strong> was not imported. {x.message}</p>
      ))}

      <div className="chips">
        <ClassTag cls="direct_identifier" label={`${direct} direct identifiers`} />
        <ClassTag cls="quasi_identifier" label={`${quasi} quasi-identifier columns`} />
        <ClassTag cls="sensitive_attribute" label={`${sens} sensitive columns`} />
        <span className="chips__note t-body-sm muted">Tuned for recall: it flags when unsure.</span>
      </div>

      <div className="import-grid">
        <Card className="stmt-card">
          <div className="fields__head">
            <h2 className="t-heading">{many ? `Preview of ${f.fileName}` : 'Statement preview'}</h2>
            <span className="t-body-sm muted">showing {Math.min(PREVIEW_ROWS, f.count)} of {f.count.toLocaleString('en-IN')} transactions</span>
          </div>
          <Preview d={f} />
          <p className="t-body-sm muted">Highlights show what was flagged. Hover one to see which layer found it and why.</p>
          {f.skippedCount > 0 && (
            <p className="t-body-sm muted">
              {f.skippedCount.toLocaleString('en-IN')} {f.skippedCount === 1 ? 'row was' : 'rows were'} not imported ({[...new Set(f.skipped.map((x) => x.reason))].join(', ')}), such as opening and closing balance lines.
            </p>
          )}
        </Card>

        <Card className="layers">
          <h2 className="t-heading">{many ? `How each item was caught in ${f.fileName}` : 'How each item was caught'}</h2>
          {[
            ['1', 'Validators', 'Aadhaar (checksum), PAN, phone, UPI, card, email, IFSC', `${s.byLayer.validators} found`, 'local'],
            model.status === 'ready'
              ? ['2', 'On-device model', `Names and employers, including ones no list knows. ${(model.bytes / 1024).toFixed(0)} KB, about ${(model.latencyMs ?? 0).toFixed(1)} ms per line, run here.`, `${s.byLayer.model} found`, 'hybrid']
              : ['2', 'Names list', 'A list of common first names. The on-device model was not loaded.', `${s.byLayer.names} found`, 'hybrid'],
            ['3', 'Column profile', 'What a column is, from its heading and what is in it', `${columns.filter((p) => p.cls !== 'non_sensitive').length} columns`, 'derived'],
          ].map(([n, t, desc, count, tone]) => (
            <div key={n} className="layer">
              <span className={`layer__n layer__n--${tone}`}>{n}</span>
              <div className="layer__text">
                <div className="t-body">{t}</div>
                <div className="t-body-sm muted">{desc}</div>
              </div>
              <span className="t-mono-sm muted">{count}</span>
            </div>
          ))}
          {model.status === 'ready' && (
            <p className="t-body-sm muted">The names list also ran as a backstop and found {s.byLayer.names} more.</p>
          )}
          <div className="rule">
            <div className="t-label muted">Most cautious result wins</div>
            <div className="t-body-sm">If two layers disagree, the stricter class is kept.</div>
          </div>
          {kinds && <p className="t-body-sm muted">Found in text: {kinds}.</p>}

          {f.stats.large && (
            <div className="rule" role="note">
              <div className="t-label muted">Large file</div>
              <div className="t-body-sm">
                Read in {(f.stats.ms / 1000).toFixed(1)} s. The rules and the names list checked all {f.count.toLocaleString('en-IN')} rows. The on-device model checked the {f.stats.modelRows.toLocaleString('en-IN')} most recent of the {f.stats.modelCandidates.toLocaleString('en-IN')} rows that could hold a name, because those are the ones a summary can send.
              </div>
            </div>
          )}
          <div className="rule savenote" role="status">
            <div className="t-label muted">If you save</div>
            <div className="t-body-sm">{saveNote}</div>
          </div>
          <div className="drop__actions">
            <Button onClick={discardImport}>Choose another file</Button>
            {existing ? (
              <>
                <Button onClick={() => void saveImport('replace')} disabled={!!progress}>Replace my data</Button>
                <Button variant="primary" onClick={() => void saveImport('add')} disabled={!!progress}>Add to my existing data</Button>
              </>
            ) : (
              <Button variant="primary" onClick={() => void saveImport('replace')} disabled={!!progress}>Save to vault</Button>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
