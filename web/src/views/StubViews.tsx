import { Button, Card } from '../components/ui.tsx';
import { dayMonth, signedRupees } from '../lib/format.ts';
import { runOperation } from '../state/actions.ts';
import { setState, useStore } from '../state/store.ts';
import type { ShareResult } from '../ops/results.ts';

function Soon({ title, label, children }: { title: string; label: string; children: React.ReactNode }) {
  return (
    <div className="view">
      <header className="view__head">
        <div>
          <p className="t-label muted">{label}</p>
          <h1 className="t-display-l">{title}</h1>
        </div>
      </header>
      {children}
    </div>
  );
}

export function ImportView() {
  const vault = useStore((s) => s.vault);
  const rows = (vault?.transactions ?? []).slice(-6);
  return (
    <Soon label="Import · demo statement" title="Your statement, as imported">
      <Card>
        <p className="t-body muted">Sensitive-field detection runs here once the on-device detector is built. For now this shows the raw rows.</p>
        <div className="mini">
          {rows.map((t) => (
            <div key={t.id} className="mini__row t-mono-sm">
              <span>{dayMonth(t.date)}</span>
              <span className="mini__nar">{t.narration}</span>
              <span>{signedRupees(t.amount)}</span>
            </div>
          ))}
        </div>
      </Card>
    </Soon>
  );
}

export function ShareNaive() {
  const share = useStore((s) => s.results.share) as ShareResult | undefined;
  const busy = useStore((s) => s.busy.share);
  const mode = useStore((s) => s.mode);
  return (
    <Soon label="Share · accountant report" title="Share with your accountant">
      <Card>
        <p className="t-body muted">
          {mode === 'protected'
            ? 'Sharing needs the server to deliver the report, and an exact name or PAN needs your explicit consent. That consent flow is next; until then protected mode will not send a report.'
            : 'Naive baseline: the whole profile and every transaction go to the server to build the report.'}
        </p>
        <div className="view__actions">
          <Button variant="primary" disabled={busy} onClick={() => void runOperation('share')}>Build report</Button>
          <Button onClick={() => setState({ view: 'inspector' })}>See what was sent</Button>
        </div>
        {share && (
          <p className="t-mono">
            {share.report_id} · {share.name} · {share.transactions} transactions
          </p>
        )}
      </Card>
    </Soon>
  );
}

export function EvaluationView() {
  const outbound = useStore((s) => s.outbound);
  const total = outbound.reduce((n, r) => n + r.leak.bytes, 0);
  return (
    <Soon label="Evaluation" title="Measured, not claimed">
      <Card>
        <p className="t-body muted">
          Nothing is measured yet. The first number will be the naive baseline: raw sensitive bytes sent this session.
        </p>
        <p className="t-display-m">{total.toLocaleString('en-IN')} bytes</p>
      </Card>
    </Soon>
  );
}
