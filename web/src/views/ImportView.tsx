import { Fragment, useRef, type ReactNode } from 'react';
import type { CellFinding, ColumnProfile } from '@shared/sensitivity.ts';
import { Button, Card, ClassTag } from '../components/ui.tsx';
import { discardImport, importFiles, loadSampleStatement, previewMerge, removeImportFile, saveImport, setActiveImportFile } from '../state/actions.ts';
import { useStore, type FileDraft } from '../state/store.ts';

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
  const { header, imported, classification: c } = d;
  const shown = imported.slice(0, PREVIEW_ROWS);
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

function Drop() {
  const input = useRef<HTMLInputElement>(null);
  const error = useStore((s) => s.importError);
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
      {error && <p className="t-body notice notice--bad" role="alert">{error}</p>}
    </Card>
  );
}

/** Identifiers counted once even when the same phone or UPI ID turns up in several files. */
function distinctDirect(files: FileDraft[]): number {
  const seen = new Set<string>();
  for (const f of files) for (const x of f.classification.findings) if (x.cls === 'direct_identifier') seen.add(`${x.kind}\u0000${x.text}`);
  return seen.size;
}

function FileStrip({ files, active, onAdd }: { files: FileDraft[]; active: number; onAdd: () => void }) {
  return (
    <div className="filestrip" role="tablist" aria-label="Statements chosen">
      {files.map((f, i) => (
        <span key={`${f.fileName}-${i}`} className={`filetab ${i === active ? 'is-on' : ''}`}>
          <button type="button" role="tab" aria-selected={i === active} className="filetab__name" onClick={() => setActiveImportFile(i)}>
            {f.fileName} <span className="t-mono-sm">· {f.imported.length} rows</span>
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
  const more = useRef<HTMLInputElement>(null);

  if (!d) {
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

  // What saving would do, said before it happens.
  const existing = vault?.source === 'imported' ? vault : null;
  const alone = previewMerge(d, null);
  const withExisting = existing ? previewMerge(d, existing.transactions) : null;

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
            <span className="t-body-sm muted">showing {Math.min(PREVIEW_ROWS, f.imported.length)} of {f.imported.length} transactions</span>
          </div>
          <Preview d={f} />
          <p className="t-body-sm muted">Highlights show what was flagged. Hover one to see which layer found it and why.</p>
          {f.skipped.length > 0 && (
            <p className="t-body-sm muted">
              {f.skipped.length} {f.skipped.length === 1 ? 'row was' : 'rows were'} not imported ({[...new Set(f.skipped.map((x) => x.reason))].join(', ')}), such as opening and closing balance lines.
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

          <div className="rule savenote" role="status">
            <div className="t-label muted">If you save</div>
            <div className="t-body-sm">
              {existing && withExisting
                ? `Adding gives ${withExisting.merged.length.toLocaleString('en-IN')} transactions: ${withExisting.added.toLocaleString('en-IN')} new, ${(alone.merged.length - withExisting.added).toLocaleString('en-IN')} already in your data and not added twice. Replacing keeps only these ${alone.merged.length.toLocaleString('en-IN')}.`
                : many
                  ? `${alone.merged.length.toLocaleString('en-IN')} transactions in all${alone.duplicates > 0 ? `; ${alone.duplicates.toLocaleString('en-IN')} repeated ${alone.duplicates === 1 ? 'row is' : 'rows are'} counted once` : ''}.`
                  : `${alone.merged.length.toLocaleString('en-IN')} transactions.`}
            </div>
          </div>
          <div className="drop__actions">
            <Button onClick={discardImport}>Choose another file</Button>
            {existing ? (
              <>
                <Button onClick={() => saveImport('replace')}>Replace my data</Button>
                <Button variant="primary" onClick={() => saveImport('add')}>Add to my existing data</Button>
              </>
            ) : (
              <Button variant="primary" onClick={() => saveImport('replace')}>Save to vault</Button>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
