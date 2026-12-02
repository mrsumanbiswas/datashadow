import { Fragment, useRef, type ReactNode } from 'react';
import type { CellFinding, ColumnProfile } from '@shared/sensitivity.ts';
import { Button, Card, ClassTag } from '../components/ui.tsx';
import { discardImport, importFile, saveImport, loadSampleStatement } from '../state/actions.ts';
import { useStore, type ImportDraft } from '../state/store.ts';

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

function Preview({ d }: { d: ImportDraft }) {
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
        Choose a statement exported as CSV from your bank. It is read and checked for sensitive details in this browser. Nothing is uploaded.
      </p>
      <div className="drop__actions">
        <input
          ref={input} type="file" accept=".csv,.txt,text/csv" aria-label="Statement file" className="visually-hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ''; }}
        />
        <Button variant="primary" onClick={() => input.current?.click()}>Choose a CSV file</Button>
        <Button onClick={() => void loadSampleStatement()}>Use the sample statement</Button>
      </div>
      {error && <p className="t-body notice notice--bad" role="alert">{error}</p>}
    </Card>
  );
}

export function ImportView() {
  const d = useStore((s) => s.importDraft);
  const model = useStore((s) => s.tagger);

  if (!d) {
    return (
      <div className="view">
        <header className="view__head">
          <div>
            <p className="t-label muted">Import</p>
            <h1 className="t-display-l">Bring your own statement</h1>
          </div>
        </header>
        <Drop />
      </div>
    );
  }

  const { summary: s, columns } = d.classification;
  const total = s.directValues + s.quasiColumns + s.sensitiveColumns;
  const kinds = Object.entries(s.byKind).map(([k, n]) => `${n} ${k.replace('_', ' ')}`).join(' · ');

  return (
    <div className="view">
      <header className="view__head">
        <div>
          <p className="t-label muted">Import · {d.fileName}</p>
          <h1 className="t-display-l">We found {total} sensitive items, before anything left this device</h1>
          <p className="t-body muted share__lead">Detection ran in your browser. Nothing has been uploaded.</p>
        </div>
      </header>

      <div className="chips">
        <ClassTag cls="direct_identifier" label={`${s.directValues} direct identifiers`} />
        <ClassTag cls="quasi_identifier" label={`${s.quasiColumns} quasi-identifier columns`} />
        <ClassTag cls="sensitive_attribute" label={`${s.sensitiveColumns} sensitive columns`} />
        <span className="chips__note t-body-sm muted">Tuned for recall: it flags when unsure.</span>
      </div>

      <div className="import-grid">
        <Card className="stmt-card">
          <div className="fields__head">
            <h2 className="t-heading">Statement preview</h2>
            <span className="t-body-sm muted">showing {Math.min(PREVIEW_ROWS, d.imported.length)} of {d.imported.length} transactions</span>
          </div>
          <Preview d={d} />
          <p className="t-body-sm muted">Highlights show what was flagged. Hover one to see which layer found it and why.</p>
          {d.skipped.length > 0 && (
            <p className="t-body-sm muted">
              {d.skipped.length} {d.skipped.length === 1 ? 'row was' : 'rows were'} not imported ({[...new Set(d.skipped.map((x) => x.reason))].join(', ')}), such as opening and closing balance lines.
            </p>
          )}
        </Card>

        <Card className="layers">
          <h2 className="t-heading">How each item was caught</h2>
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
          <div className="drop__actions">
            <Button onClick={discardImport}>Choose another file</Button>
            <Button variant="primary" onClick={saveImport}>Save to vault</Button>
          </div>
        </Card>
      </div>
    </div>
  );
}
