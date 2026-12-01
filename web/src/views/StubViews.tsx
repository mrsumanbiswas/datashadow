import { Button, Card } from '../components/ui.tsx';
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
