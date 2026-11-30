import { useEffect, useState, type FormEvent } from 'react';
import { OPERATIONS } from '@shared/registry.ts';
import type { Txn } from '@shared/types.ts';
import { Button, Card } from '../components/ui.tsx';
import { dayMonth, kb, monthLong, monthShort, rupees, signedRupees } from '../lib/format.ts';
import type { ExportResult, InsightsResult, SearchResult, SummaryResult } from '../ops/results.ts';
import { runOperation } from '../state/actions.ts';
import { getState, setState, useStore } from '../state/store.ts';

const BAR_AREA = 150;

function downloadCsv(csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'transactions.csv';
  a.click();
  URL.revokeObjectURL(url);
}

function Receipt() {
  const last = useStore((s) => s.outbound[s.outbound.length - 1]);
  if (!last) {
    return (
      <div className="strip">
        <span className="t-label">Privacy receipt</span>
        <span className="t-body">No requests sent yet.</span>
      </div>
    );
  }
  const leaked = last.leak.hits.length > 0;
  return (
    <div className={`strip ${leaked ? 'strip--leak' : 'strip--ok'}`}>
      <span className="t-label">Privacy receipt</span>
      <span className="chip chip--leak">NAIVE</span>
      <span className="t-body strip__text">
        {OPERATIONS[last.op].label} sent {last.leak.hits.length} sensitive values ({last.leak.bytes.toLocaleString('en-IN')} bytes) to the server in
        a {kb(last.bytes)} request.
      </span>
      <button type="button" className="link" onClick={() => setState({ view: 'inspector' })}>
        Open full inspector →
      </button>
    </div>
  );
}

function Insights() {
  const data = useStore((s) => s.results.insights) as InsightsResult | undefined;
  const summary = useStore((s) => s.results.summary) as SummaryResult | undefined;
  const busy = useStore((s) => s.busy);
  const error = useStore((s) => s.errors.insights);

  if (error) {
    return (
      <Card className="insights">
        <h2 className="t-heading">Spending by month</h2>
        <p className="t-body notice notice--bad">
          Couldn't reach the server ({error}). The naive build has no offline mode: insights need the server.
        </p>
        <Button onClick={() => void runOperation('insights')}>Try again</Button>
      </Card>
    );
  }
  if (!data) {
    return (
      <Card className="insights">
        <h2 className="t-heading">Spending by month</h2>
        <p className="t-body muted">{busy.insights ? 'Asking the server…' : 'No data yet.'}</p>
      </Card>
    );
  }

  const latest = data.months[data.months.length - 1];
  const prev = data.months[data.months.length - 2];
  const delta = latest && prev && prev.spent > 0 ? Math.round(((latest.spent - prev.spent) / prev.spent) * 100) : null;
  const maxSpent = Math.max(...data.months.map((m) => m.spent), 1);
  const maxCat = Math.max(...data.categories.map((c) => c.spent), 1);

  return (
    <Card className="insights">
      <div>
        <h2 className="t-heading">Spending by month</h2>
        <p className="t-body-sm muted">Computed by the server from the full records you sent.</p>
      </div>
      <div className="insights__big">
        <span className="t-display-xl">{rupees(latest?.spent ?? 0)}</span>
        <span className="t-body muted">
          spent in {monthShort(data.latest_month)}
          {delta !== null && ` · ${delta >= 0 ? 'up' : 'down'} ${Math.abs(delta)}% on ${monthShort(prev!.month)}`}
        </span>
      </div>
      <div className="bars" role="img" aria-label="Spending by month">
        {data.months.map((m) => (
          <div key={m.month} className="bars__col">
            <div
              className={`bars__bar ${m.month === data.latest_month ? 'is-latest' : ''}`}
              style={{ height: Math.max(4, (m.spent / maxSpent) * BAR_AREA) }}
              title={`${monthLong(m.month)}: ${rupees(m.spent)}`}
            />
            <span className="t-mono-sm bars__label">{monthShort(m.month)}</span>
          </div>
        ))}
      </div>
      <div className="cats">
        {data.categories.slice(0, 5).map((c) => (
          <div key={c.name} className="cats__row">
            <span className="t-body cats__name">{c.name}</span>
            <span className="cats__track">
              <span className="cats__fill" style={{ width: `${(c.spent / maxCat) * 100}%` }} />
            </span>
            <span className="t-mono cats__amt">{rupees(c.spent)}</span>
          </div>
        ))}
      </div>
      <div className="summary">
        <Button onClick={() => void runOperation('summary')} disabled={busy.summary}>
          {busy.summary ? 'Writing…' : 'Write monthly summary'}
        </Button>
        {summary && <p className="t-body summary__text">{summary.text}</p>}
      </div>
    </Card>
  );
}

function TxnRow({ t }: { t: Txn }) {
  return (
    <div className="txn">
      <div className="txn__main">
        <div className="t-body txn__name">{t.narration}</div>
        <div className="t-mono-sm muted">
          {dayMonth(t.date)} · {t.category} · {signedRupees(t.amount)}
        </div>
      </div>
      <div className="txn__shadow">
        <div className="t-mono-strong txn__raw">{t.narration}</div>
        <div className="t-mono-sm muted">{t.date} · {signedRupees(t.amount)}</div>
      </div>
    </div>
  );
}

function Transactions() {
  const vault = useStore((s) => s.vault);
  const search = useStore((s) => s.results.search) as SearchResult | undefined;
  const busy = useStore((s) => s.busy.search);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setActive(query.trim());
    if (query.trim()) void runOperation('search', query.trim());
  };

  const rows: Txn[] = active && search ? search.matches.slice(0, 6) : (vault?.transactions ?? []).slice(-6).reverse();

  return (
    <Card className="txns">
      <div className="txns__head">
        <h2 className="t-heading">Recent transactions</h2>
        <span className="chip chip--leak">SHADOW LENS · NAIVE</span>
      </div>
      <form className="search" onSubmit={submit} role="search">
        <input
          className="search__input t-body"
          placeholder="Search records (try “meera”)"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search records"
        />
        <Button type="submit" disabled={busy}>{busy ? 'Searching…' : 'Search'}</Button>
      </form>
      <div className="lens-head">
        <span className="t-label muted">You see</span>
        <span className="t-label leak-text">Server sees</span>
      </div>
      <div className="lens">
        {rows.map((t) => <TxnRow key={t.id} t={t} />)}
      </div>
      {active && search && <p className="t-body-sm muted">{search.total} matches for “{active}”.</p>}
      <p className="t-body-sm muted">
        Naive mode: the server saw exactly what you see, character for character. Protection arrives with the policy engine.
      </p>
    </Card>
  );
}

export function VaultView() {
  const latest = useStore((s) => (s.results.insights as InsightsResult | undefined)?.latest_month);
  const busy = useStore((s) => s.busy);

  useEffect(() => {
    const { results, busy: inFlight } = getState();
    if (!results.insights && !inFlight.insights) void runOperation('insights');
  }, []);

  const doExport = async () => {
    const r = (await runOperation('export')) as ExportResult | undefined;
    if (r?.csv) downloadCsv(r.csv);
  };
  const doShare = async () => {
    await runOperation('share');
    setState({ view: 'inspector' });
  };

  return (
    <div className="view">
      <header className="view__head">
        <div>
          <p className="t-label muted">Vault{latest ? ` · ${monthLong(latest)}` : ''}</p>
          <h1 className="t-display-l">Where your money went</h1>
        </div>
        <div className="view__actions">
          <Button onClick={() => setState({ view: 'import' })}>Import statement</Button>
          <Button onClick={() => void doExport()} disabled={busy.export}>Export</Button>
          <Button variant="primary" onClick={() => void doShare()} disabled={busy.share}>Share report</Button>
        </div>
      </header>
      <Receipt />
      <div className="vault-grid">
        <Insights />
        <Transactions />
      </div>
    </div>
  );
}
