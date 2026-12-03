import { Fragment, useMemo, type ReactNode } from 'react';
import { scanPayload } from '@shared/leak.ts';
import type { FieldAction } from '@shared/policy.ts';
import { FIELDS, OPERATIONS } from '@shared/registry.ts';
import type { Decision, Person } from '@shared/types.ts';
import type { OperationId } from '@shared/registry.ts';
import { Button, Card, ClassTag, DecisionChip, Verdict, type VerdictKind } from '../components/ui.tsx';
import { kb } from '../lib/format.ts';
import { naiveBody } from '../ops/naive.ts';
import { runOperation, setMode } from '../state/actions.ts';
import { useStore, type OutboundRecord } from '../state/store.ts';

const PROFILE_ROWS: (keyof Person)[] = [
  'full_name', 'aadhaar', 'pan', 'phone', 'upi', 'card', 'dob', 'pin', 'employer', 'monthly_income',
];
const MAX_LINES = 46;

/** Actions that can be run from here, to put something in front of the Inspector. */
const TRY: OperationId[] = ['insights', 'summary', 'benchmark'];

const KIND_LABEL: Record<string, string> = {
  PERSON: 'Names', ORG: 'Employers', UPI_ID: 'UPI IDs', PHONE: 'Mobile numbers', PAN: 'PAN', AADHAAR: 'Aadhaar',
  CARD: 'Card numbers', EMAIL: 'Emails', ACCOUNT: 'Account numbers',
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Wraps every known sensitive value in a <mark> so leaks are visible at a glance. */
function highlight(text: string, values: string[]): ReactNode {
  if (values.length === 0) return text;
  const sorted = [...values].sort((a, b) => b.length - a.length).map(escapeRegExp);
  const parts = text.split(new RegExp(`(${sorted.join('|')})`, 'g'));
  return parts.map((p, i) => (i % 2 === 1 ? <mark key={i} className="leak-mark">{p}</mark> : <Fragment key={i}>{p}</Fragment>));
}

function p95(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]!;
}

const ACTION: Record<FieldAction, { label: string; kind: VerdictKind }> = {
  keep: { label: 'SENT AS-IS', kind: 'raw' },
  tokenise: { label: 'TOKENISED', kind: 'ok' },
  drop: { label: 'DROPPED', kind: 'none' },
  generalise: { label: 'GENERALISED', kind: 'derived' },
  noise: { label: 'NOISED', kind: 'noise' },
  mask_text: { label: 'MASKED', kind: 'ok' },
  encrypt: { label: 'ENCRYPTED', kind: 'ok' },
};

function actionChip(action: FieldAction, decision: Decision | undefined, nonSensitive = false) {
  if (action === 'keep' && decision === 'LOCAL') return <Verdict kind="ok">STAYS HERE</Verdict>;
  // A field that was never sensitive (a category name) is not a leak when it is sent.
  if (action === 'keep' && nonSensitive) return <Verdict kind="none">SENT · NOT SENSITIVE</Verdict>;
  const a = ACTION[action];
  return <Verdict kind={a.kind}>{a.label}</Verdict>;
}

function Panel({ title, sub, dark = false, children }: { title: string; sub: string; dark?: boolean; children: ReactNode }) {
  return (
    <Card className={`panel ${dark ? 'panel--dark' : ''}`}>
      <h2 className="t-heading">{title}</h2>
      <p className="t-body-sm panel__sub">{sub}</p>
      {children}
    </Card>
  );
}

function Stat({ label, value, note, tone }: { label: string; value: string; note: string; tone?: 'leak' | 'ok' }) {
  return (
    <Card className="stat">
      <div className="t-label muted">{label}</div>
      <div className={`t-display-l ${tone ? `tone-${tone}` : ''}`}>{value}</div>
      <div className="t-body-sm muted">{note}</div>
    </Card>
  );
}

export function InspectorView() {
  const vault = useStore((s) => s.vault);
  const outbound = useStore((s) => s.outbound);
  const serverEntries = useStore((s) => s.serverEntries);
  const sensitive = useStore((s) => s.sensitive);
  const mode = useStore((s) => s.mode);
  const budget = useStore((s) => s.budget);

  const busy = useStore((s) => s.busy);
  const last: OutboundRecord | undefined = outbound[outbound.length - 1];
  // What the statement itself contains, counted once per vault: a statement can have a million rows.
  const found = useMemo(() => {
    const out = new Map<string, { n: number; example: string }>();
    if (!vault) return out;
    for (const t of vault.transactions) {
      for (const s of t.spans) {
        const e = out.get(s.label);
        if (e) e.n++; else out.set(s.label, { n: 1, example: t.narration.slice(s.start, s.end) });
      }
    }
    return out;
  }, [vault]);
  const entry = last?.sent ? serverEntries[serverEntries.length - 1] : undefined;
  const values = useMemo(() => sensitive.map((v) => v.value), [sensitive]);

  const serverText = useMemo(() => {
    if (!entry) return '';
    const lines = JSON.stringify(entry.body, null, 1).split('\n');
    const shown = lines.slice(0, MAX_LINES).join('\n');
    return lines.length > MAX_LINES ? `${shown}\n… ${lines.length - MAX_LINES} more lines` : shown;
  }, [entry]);

  // What the naive build would have sent for the same action, measured without sending it.
  // For a very large statement that body would be tens of megabytes, so it is worked out from the latest rows only and says so.
  const NAIVE_SAMPLE = 150;
  const sampled = !!vault && vault.transactions.length > 5000;
  const naiveWould = useMemo(() => {
    if (!vault || !last) return null;
    const shown = vault.transactions.length > 5000 ? { ...vault, transactions: vault.transactions.slice(-NAIVE_SAMPLE) } : vault;
    const body = JSON.stringify(naiveBody(last.op, shown, ''));
    return scanPayload(body, sensitive);
  }, [vault, last, sensitive]);

  if (!vault) return <div className="view"><p className="t-body muted">Loading vault…</p></div>;
  const ownData = vault.source === 'imported';
  const person = vault.person;

  const totalBytes = outbound.reduce((n, r) => n + r.leak.bytes, 0);
  const sentRecords = outbound.filter((r) => r.sent);
  const leakedValues = new Set(outbound.flatMap((r) => r.leak.hits.map((h) => h.value)));
  const transformed = sentRecords.reduce((n, r) => n + Object.values(r.actions ?? {}).filter((a) => a !== 'keep' && a !== 'drop').length, 0);
  const counts = { LOCAL: 0, REMOTE_DERIVED: 0, HYBRID: 0, BLOCK: 0 } as Record<Decision, number>;
  for (const r of outbound) if (r.decision) counts[r.decision]++;
  const latency = p95(sentRecords.filter((r) => r.mode === mode).map((r) => r.prepMs));
  const sentFor = (key: keyof Person) => !!last?.leak.hits.some((h) => h.fieldId === `profile.${key}` && h.value === String(person[key]));
  const isProtected = mode === 'protected';

  return (
    <div className="view">
      <header className="view__head">
        <div>
          <p className="t-label muted">Inspector{last ? ` · ${OPERATIONS[last.op].label}` : ''}</p>
          <h1 className="t-display-l">What actually left your browser</h1>
        </div>
        <div className="seg" role="group" aria-label="Mode">
          <button type="button" className={`seg__btn ${isProtected ? 'is-on' : ''}`} aria-pressed={isProtected} onClick={() => setMode('protected')}>Protected</button>
          <button type="button" className={`seg__btn ${!isProtected ? 'is-on' : ''}`} aria-pressed={!isProtected} onClick={() => setMode('naive')} disabled={ownData} title={ownData ? 'Off for your own data: it would upload it' : undefined}>Naive mode</button>
        </div>
      </header>

      <div className="runbar">
        <span className="t-label">Try an action</span>
        {TRY.map((op) => (
          <Button key={op} onClick={() => void runOperation(op)} disabled={!!busy[op]}>{busy[op] ? 'Working…' : OPERATIONS[op].label}</Button>
        ))}
        <span className="t-body-sm muted">Each one shows up below: what the policy decided, and what the server received, if anything.</span>
      </div>

      <div className="panels">
        <Panel title="On your device" sub={vault.source === 'imported' ? `Your record from ${vault.fileName ?? 'your statement'}. Never needs to leave.` : 'A made-up sample person, shown until you import your own statement.'}>
          {ownData && (
            <>
              <p className="t-body-sm muted">
                {[...found.values()].reduce((n, e) => n + e.n, 0).toLocaleString('en-IN')} sensitive items found in {vault.transactions.length.toLocaleString('en-IN')} transactions. These are what the app protects.
              </p>
              {[...found].sort((x, y) => y[1].n - x[1].n).map(([kind, e]) => (
                <div key={kind} className="frow">
                  <span className="t-mono-sm faint frow__key">{KIND_LABEL[kind] ?? kind}</span>
                  <span className="t-mono frow__val">{e.n.toLocaleString('en-IN')} <span className="faint">· e.g. {e.example}</span></span>
                  <ClassTag cls="direct_identifier" />
                </div>
              ))}
              {found.size === 0 && <p className="t-body-sm muted">Nothing sensitive was found in the narrations.</p>}
            </>
          )}
          {PROFILE_ROWS.filter((k) => !ownData || (person[k] !== '' && person[k] !== 0)).map((k) => {
            const f = FIELDS[`profile.${k}`]!;
            return (
              <div key={k} className="frow">
                <span className="t-mono-sm faint frow__key">{f.label}</span>
                <span className="t-mono frow__val">{person[k] === '' || person[k] === 0 ? 'not provided' : String(person[k])}</span>
                <ClassTag cls={f.class} />
              </div>
            );
          })}
        </Panel>

        {last?.mode === 'protected' ? (
          <Panel title="What the policy decided" sub={last.sent ? `${last.path} · ${kb(last.bytes)}` : last.path}>
            <div className="decision">
              {last.decision && <DecisionChip decision={last.decision} />}
              <span className="t-mono-sm muted">rule: {last.ruleId}</span>
            </div>
            <p className="t-body-sm decision__reason">{last.reason}</p>
            {Object.entries(last.actions ?? {}).map(([id, action]) => (
              <div key={id} className="frow">
                <span className="t-mono-sm faint frow__key">{FIELDS[id]?.label ?? id}</span>
                <span className="t-mono frow__val faint">{id.split('.')[1]}</span>
                {actionChip(action, last.decision, FIELDS[id]?.class === 'non_sensitive')}
              </div>
            ))}
            {last.epsilon !== undefined && <p className="t-body-sm muted">Privacy budget spent by this release: ε {last.epsilon}.</p>}
          </Panel>
        ) : (
          <Panel title="Outbound payload" sub={last ? `${last.path} · ${kb(last.bytes)}` : 'Nothing sent yet. Run an action from the Vault.'}>
            {PROFILE_ROWS.map((k) => (
              <div key={k} className="frow">
                <span className="t-mono-sm faint frow__key">{FIELDS[`profile.${k}`]!.label}</span>
                <span className="t-mono frow__val">{last ? (sentFor(k) ? 'as-is' : '—') : '—'}</span>
                {last && (sentFor(k) ? <Verdict kind="raw">SENT RAW</Verdict> : <Verdict kind="none">NOT IN THIS REQUEST</Verdict>)}
              </div>
            ))}
            {last && last.leak.hits.some((h) => h.fieldId === 'txn.narration') && (
              <p className="t-body-sm leak-text">
                Also sent inside transaction narrations: {new Set(last.leak.hits.filter((h) => h.fieldId === 'txn.narration').map((h) => h.value)).size} names, numbers and IDs.
              </p>
            )}
          </Panel>
        )}

        <Panel
          title="Server received"
          sub={entry ? `${entry.method} ${entry.path} · ${kb(entry.bytes)}` : last && !last.sent ? 'Nothing was sent for this action.' : 'Waiting for the server debug stream.'}
          dark
        >
          <pre className="code t-mono">{entry ? highlight(serverText, values) : last && !last.sent
            ? '// no request was made.\n// the server saw 0 bytes for this action,\n// because it was worked out here.\n//\n// try Monthly summary above to see a\n// request that does leave, with the\n// names and numbers masked.'
            : '—'}</pre>
          <p className="code__foot t-mono-sm">
            {entry
              ? `// firewall: ${entry.verdict === 'ACCEPTED' ? '0 identifier matches' : entry.verdict === 'NO_FIREWALL' ? 'none (naive endpoint)' : `refused (${entry.findings?.join(', ')})`}\n// verdict: ${entry.verdict}`
              : ''}
          </p>
        </Panel>
      </div>

      <div className="stats">
        <Stat label="Raw sensitive bytes sent" value={totalBytes.toLocaleString('en-IN')} note={`across ${sentRecords.length} request${sentRecords.length === 1 ? '' : 's'} this session`} tone={totalBytes > 0 ? 'leak' : 'ok'} />
        <Stat label="Fields transformed" value={String(transformed)} note={isProtected ? 'generalised, noised, masked or tokenised' : 'naive mode transforms nothing'} />
        <Stat label="Decisions this session" value={String(outbound.filter((r) => r.decision).length)} note={`LOCAL ${counts.LOCAL} · DERIVED ${counts.REMOTE_DERIVED} · HYBRID ${counts.HYBRID} · BLOCK ${counts.BLOCK}`} />
        <Stat label="Added latency (p95)" value={`${latency.toFixed(1)} ms`} note={isProtected ? 'masking and noising, measured in the browser' : 'time to build the request'} />
        <Stat label="Privacy budget" value={`${budget.spent} / ${budget.limit}`} note="epsilon released; repeats are served from cache" />
      </div>

      {outbound.length > 0 && (
        <Card className="log">
          <h2 className="t-heading">This session, action by action</h2>
          <div className="table-scroll">
            <table className="data">
              <thead><tr><th>Time</th><th>Action</th><th>Decision</th><th>Where it ran</th><th>Sent</th><th>Sensitive bytes</th></tr></thead>
              <tbody>
                {[...outbound].reverse().slice(0, 15).map((r) => (
                  <tr key={r.id}>
                    <td className="t-mono-sm">{new Date(r.at).toLocaleTimeString('en-IN', { hour12: false })}</td>
                    <td>{OPERATIONS[r.op].label}</td>
                    <td>{r.mode === 'naive' ? <span className="chip chip--leak">NAIVE</span> : r.decision ? <DecisionChip decision={r.decision} /> : '—'}</td>
                    <td className="t-mono-sm">{r.path}</td>
                    <td className="t-mono-sm">{r.sent ? kb(r.bytes) : 'nothing'}</td>
                    <td className={`t-mono-sm ${r.leak.bytes > 0 ? 'tone-leak' : 'tone-ok'}`}>{r.leak.bytes.toLocaleString('en-IN')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {outbound.length > 15 && <p className="t-body-sm muted">The latest 15 of {outbound.length}.</p>}
        </Card>
      )}

      {isProtected && last && naiveWould && (
        <div className="strip strip--leak strip--col">
          <span className="t-label">In naive mode, “{OPERATIONS[last.op].label}” would have sent</span>
          <span className="t-mono">
            {naiveWould.bytes.toLocaleString('en-IN')} raw sensitive bytes ({naiveWould.hits.length} values), including{' '}
            {[...new Set(naiveWould.hits.map((h) => h.value))].slice(0, 4).join(' · ')}
          </span>
          {sampled && <span className="t-body-sm muted">Counted over the latest {NAIVE_SAMPLE} of {vault!.transactions.length.toLocaleString('en-IN')} transactions, because sending all of them would be far larger.</span>}
        </div>
      )}
      {!isProtected && leakedValues.size > 0 && (
        <div className="strip strip--leak strip--col">
          <span className="t-label">In naive mode the server has seen</span>
          <span className="t-mono">
            {PROFILE_ROWS.filter((k) => leakedValues.has(String(person[k]))).map((k) => String(person[k])).join(' · ')}
          </span>
        </div>
      )}
    </div>
  );
}
