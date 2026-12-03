import { useEffect, useState, type FormEvent } from 'react';
import { OPERATIONS } from '@shared/registry.ts';
import type { Txn } from '@shared/types.ts';
import { Button, Card, DecisionChip } from '../components/ui.tsx';
import { dayMonth, kb, monthLong, monthShort, rupees, signedRupees } from '../lib/format.ts';
import type { BenchmarkResult, ExportResult, InsightsResult, SearchResult, SummaryResult } from '../ops/results.ts';
import { removeMyData, runOperation, setMode } from '../state/actions.ts';
import { getState, setState, useStore, type OutboundRecord } from '../state/store.ts';

const BAR_AREA = 150;

/** Saves a CSV. The link is attached to the page and the file address is kept alive for a moment, because some browsers cancel the download if either is missing. */
function downloadCsv(csv: string, name = 'transactions.csv') {
  const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1000);
}

function exportName(fileName: string | undefined): string {
  if (!fileName) return 'transactions.csv';
  return `${fileName.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9._-]+/g, '_')}-export.csv`;
}

const NOUN: Record<string, string> = {
  benchmark: 'noised category totals',
  summary: 'masked text and amount bands',
};

/** One plain sentence about what became of the last action. */
function describe(r: OutboundRecord): string {
  const label = OPERATIONS[r.op].label;
  if (r.mode === 'naive') {
    return `${label} sent ${r.leak.hits.length} sensitive values (${r.leak.bytes.toLocaleString('en-IN')} bytes) to the server in a ${kb(r.bytes)} request.`;
  }
  if (r.decision === 'BLOCK') return `${label} was blocked, so nothing was sent.`;
  if (r.queued) return `${label} is waiting for a connection. Nothing has been sent.`;
  if (r.cached) return `${label} reused an earlier release. Nothing was sent and no privacy budget was spent.`;
  if (r.fetchedBytes) return `${label} downloaded ${kb(r.fetchedBytes)} of public cohort statistics and compared them on this device. Nothing about you was sent.`;
  if (!r.sent) return `${label} ran on this device. Nothing was sent.`;
  const sensitive = r.leak.hits.length === 0 ? '0 personal fields left this device' : `${r.leak.hits.length} sensitive values left this device`;
  return `${label} sent ${kb(r.bytes)} of ${NOUN[r.op] ?? 'derived data'}. ${sensitive}.`;
}

function Receipt() {
  const last = useStore((s) => s.outbound[s.outbound.length - 1]);
  if (!last) {
    return (
      <div className="strip">
        <span className="t-label">Privacy receipt</span>
        <span className="t-body">No actions yet.</span>
      </div>
    );
  }
  const leaked = last.leak.hits.length > 0;
  return (
    <div className={`strip ${leaked ? 'strip--leak' : 'strip--ok'}`}>
      <span className="t-label">Privacy receipt</span>
      {last.mode === 'naive' ? <span className="chip chip--leak">NAIVE</span> : last.decision && <DecisionChip decision={last.decision} />}
      <span className="strip__text">
        <span className="t-body">{describe(last)}</span>
        {last.reason && <span className="t-body-sm muted strip__reason">{last.reason}</span>}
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
  const mode = useStore((s) => s.mode);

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
        <p className="t-body muted">{busy.insights ? 'Working…' : 'No data yet.'}</p>
      </Card>
    );
  }

  const latest = data.months[data.months.length - 1];
  const prev = data.months[data.months.length - 2];
  const delta = latest && prev && prev.spent > 0 ? Math.round(((latest.spent - prev.spent) / prev.spent) * 100) : null;
  // A ten-year statement has 120 months, far more than a card has room for: show the latest year and say so.
  const SHOWN_MONTHS = 12;
  const shown = data.months.slice(-SHOWN_MONTHS);
  const maxSpent = Math.max(...shown.map((m) => m.spent), 1);
  const maxCat = Math.max(...data.categories.map((c) => c.spent), 1);

  return (
    <Card className="insights">
      <div>
        <h2 className="t-heading">Spending by month</h2>
        <p className="t-body-sm muted">
          {mode === 'protected'
            ? 'Computed on this device. Nothing was sent to a server.'
            : 'Computed by the server from the full records you sent.'}
        </p>
      </div>
      <div className="insights__big">
        <span className="t-display-xl">{rupees(latest?.spent ?? 0)}</span>
        <span className="t-body muted">
          spent in {monthShort(data.latest_month)}
          {delta !== null && ` · ${delta >= 0 ? 'up' : 'down'} ${Math.abs(delta)}% on ${monthShort(prev!.month)}`}
        </span>
      </div>
      <div className="bars" role="img" aria-label="Spending by month">
        {shown.map((m) => (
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
      {data.months.length > SHOWN_MONTHS && (
        <p className="t-body-sm muted">The latest {SHOWN_MONTHS} of {data.months.length} months. Search and export cover all of them.</p>
      )}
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

function Benchmark() {
  const result = useStore((s) => s.results.benchmark) as BenchmarkResult | undefined;
  const busy = useStore((s) => s.busy.benchmark);
  const error = useStore((s) => s.errors.benchmark);
  const queued = useStore((s) => s.queue.includes('benchmark'));
  const mode = useStore((s) => s.mode);
  const budget = useStore((s) => s.budget);

  return (
    <Card className="bench">
      <div className="bench__head">
        <div>
          <h2 className="t-heading">How you compare</h2>
          <p className="t-body-sm muted">
            {mode === 'protected'
              ? 'Public statistics about similar users are downloaded, and the comparison is made on this device. Nothing about you is sent.'
              : 'Naive: the server computed this from your full records.'}
          </p>
        </div>
        <Button onClick={() => void runOperation('benchmark')} disabled={busy}>
          {busy ? 'Comparing…' : 'Compare with peers'}
        </Button>
      </div>
      {queued && <p className="t-body notice">You are offline. This will run when you reconnect, and nothing has been sent yet.</p>}
      {error && <p className="t-body notice notice--bad">{error}</p>}
      {result && (
        <div className="bench__rows">
          {Object.entries(result.percentiles).sort((a, b) => b[1] - a[1]).map(([cat, p]) => (
            <div key={cat} className="bench__row">
              <span className="t-body bench__name">{cat}</span>
              <span className="bench__track">
                <span className="bench__mid" />
                <span className="bench__dot" style={{ left: `${p}%` }} />
              </span>
              <span className="t-mono bench__pct">{p}th</span>
            </div>
          ))}
          <p className="t-body-sm muted">
            Percentile among {result.cohort_size.toLocaleString('en-IN')} person-months for {monthLong(result.month)}.
            {mode === 'protected' && budget.spent > 0 && ` Privacy budget used: ${budget.spent} of ${budget.limit}.`}
          </p>
        </div>
      )}
    </Card>
  );
}

function TxnRow({ t, mode }: { t: Txn; mode: 'protected' | 'naive' }) {
  return (
    <div className="txn">
      <div className="txn__main">
        <div className="t-body txn__name">{t.narration}</div>
        <div className="t-mono-sm muted">
          {dayMonth(t.date)} · {t.category} · {signedRupees(t.amount)}
        </div>
      </div>
      {mode === 'naive' ? (
        <div className="txn__shadow">
          <div className="t-mono-strong txn__raw">{t.narration}</div>
          <div className="t-mono-sm muted">{t.date} · {signedRupees(t.amount)}</div>
        </div>
      ) : (
        <div className="txn__shadow txn__shadow--safe">
          <span className="redact" style={{ width: `${Math.min(Math.max(t.narration.length, 8), 24)}ch` }} aria-hidden="true" />
          <div className="t-mono-sm muted">not sent</div>
        </div>
      )}
    </div>
  );
}

function Transactions() {
  const vault = useStore((s) => s.vault);
  const search = useStore((s) => s.results.search) as SearchResult | undefined;
  const busy = useStore((s) => s.busy.search);
  const mode = useStore((s) => s.mode);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setActive(query.trim());
    if (query.trim()) void runOperation('search', query.trim());
  };

  const rows: Txn[] = active && search ? search.matches.slice(0, 6) : (vault?.transactions ?? []).slice(-6).reverse();
  const naive = mode === 'naive';

  return (
    <Card className="txns">
      <div className="txns__head">
        <h2 className="t-heading">Recent transactions</h2>
        <span className={`chip ${naive ? 'chip--leak' : 'chip--LOCAL'}`}>{naive ? 'SHADOW LENS · NAIVE' : 'SHADOW LENS'}</span>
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
        <span className={`t-label ${naive ? 'leak-text' : 'safe-text'}`}>Server sees</span>
      </div>
      <div className="lens">
        {rows.map((t) => <TxnRow key={t.id} t={t} mode={mode} />)}
      </div>
      {active && search && <p className="t-body-sm muted">{search.total} matches for “{active}”.</p>}
      <p className="t-body-sm muted">
        {naive
          ? 'Naive mode: the server saw exactly what you see, character for character.'
          : 'Search runs on this device, so the server sees nothing here.'}
      </p>
    </Card>
  );
}

export function VaultView() {
  const latest = useStore((s) => (s.results.insights as InsightsResult | undefined)?.latest_month);
  const busy = useStore((s) => s.busy);
  const mode = useStore((s) => s.mode);

  useEffect(() => {
    const { results, busy: inFlight } = getState();
    if (!results.insights && !inFlight.insights) void runOperation('insights');
  }, [mode]);

  const source = useStore((s) => s.vault?.source);
  const ownData = source === 'imported';
  const fileName = useStore((s) => s.vault?.fileName);
  const count = useStore((s) => s.vault?.transactions.length ?? 0);
  const remembered = useStore((s) => s.remembered);
  const saving = useStore((s) => s.saveProgress);
  const error = useStore((s) => s.errors.export);

  const doExport = async () => {
    const r = (await runOperation('export')) as ExportResult | undefined;
    if (r?.csv) downloadCsv(r.csv, exportName(fileName));
  };
  const doShare = async () => {
    if (getState().mode === 'protected') {
      setState({ view: 'share' });
      return;
    }
    await runOperation('share');
    setState({ view: 'inspector' });
  };

  return (
    <div className="view">
      <header className="view__head">
        <div>
          <p className="t-label muted">Vault{latest ? ` · ${monthLong(latest)}` : ''}</p>
          <h1 className="t-display-l">Spending</h1>
        </div>
        <div className="view__actions">
          <div className="seg" role="group" aria-label="Mode">
            <button type="button" className={`seg__btn ${mode === 'protected' ? 'is-on' : ''}`} aria-pressed={mode === 'protected'} onClick={() => setMode('protected')}>Protected</button>
            <button type="button" className={`seg__btn ${mode === 'naive' ? 'is-on' : ''}`} aria-pressed={mode === 'naive'} onClick={() => setMode('naive')} disabled={ownData} title={ownData ? 'Off for your own data: it would upload it' : undefined}>Naive mode</button>
          </div>
          <Button onClick={() => setState({ view: 'import' })}>Import statement</Button>
          <Button onClick={() => void doExport()} disabled={busy.export}>Export</Button>
          <Button variant="primary" onClick={() => void doShare()} disabled={busy.share}>Share report</Button>
        </div>
      </header>
      {source === 'imported' ? (
        <div className="banner banner--own" role="status">
          <span className="t-body banner__text">
            <strong>Your statement</strong> · {fileName} · {count.toLocaleString('en-IN')} transactions.{' '}
            {saving !== null
              ? `Saving to this device: ${Math.round(saving * 100)}%. Keep this page open until it finishes.`
              : remembered === false ? 'This browser would not store it, so it will be gone when you close the page.' : 'Kept only in this browser. Nothing was uploaded.'} Naive mode is off for your own data.
          </span>
          <Button onClick={() => { if (window.confirm('Remove your statement from this device and go back to the sample?')) void removeMyData(); }}>Remove my data</Button>
        </div>
      ) : (
        <div className="banner" role="status">
          <span className="t-body banner__text"><strong>Sample data</strong> · a made-up person, not yours. Import your own statement to use your own.</span>
          <Button onClick={() => setState({ view: 'import' })}>Import statement</Button>
          <Button onClick={() => void removeMyData()}>Clear sample</Button>
        </div>
      )}
      {mode === 'naive' && <p className="t-body notice" role="status">Demo only: naive mode sends the sample data to a deliberately leaky endpoint, to measure what leaks.</p>}
      {error && <p className="t-body notice notice--bad" role="alert">Export failed: {error}</p>}
      <Receipt />
      <div className="vault-grid">
        <Insights />
        <Transactions />
        <Benchmark />
      </div>
    </div>
  );
}
