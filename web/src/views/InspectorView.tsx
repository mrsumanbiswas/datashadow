import { Fragment, useMemo, type ReactNode } from 'react';
import { FIELDS } from '@shared/registry.ts';
import type { Person } from '@shared/types.ts';
import { Card, ClassTag, Verdict } from '../components/ui.tsx';
import { kb } from '../lib/format.ts';
import { useStore, type OutboundRecord } from '../state/store.ts';

const PROFILE_ROWS: (keyof Person)[] = [
  'full_name', 'aadhaar', 'pan', 'phone', 'upi', 'card', 'dob', 'pin', 'employer', 'monthly_income',
];
const MAX_LINES = 46;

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

  const last: OutboundRecord | undefined = outbound[outbound.length - 1];
  const entry = serverEntries[serverEntries.length - 1];
  const values = useMemo(() => sensitive.map((v) => v.value), [sensitive]);

  const serverText = useMemo(() => {
    if (!entry) return '';
    const lines = JSON.stringify(entry.body, null, 1).split('\n');
    const shown = lines.slice(0, MAX_LINES).join('\n');
    return lines.length > MAX_LINES ? `${shown}\n… ${lines.length - MAX_LINES} more lines` : shown;
  }, [entry]);

  if (!vault) return <div className="view"><p className="t-body muted">Loading vault…</p></div>;
  const person = vault.person;

  const totalBytes = outbound.reduce((n, r) => n + r.leak.bytes, 0);
  const leakedValues = new Set(outbound.flatMap((r) => r.leak.hits.map((h) => h.value)));
  const leakedFieldIds = new Set(outbound.flatMap((r) => r.leak.hits.map((h) => h.fieldId)));
  const sentFor = (key: keyof Person) => !!last?.leak.hits.some((h) => h.fieldId === `profile.${key}` && h.value === String(person[key]));

  return (
    <div className="view">
      <header className="view__head">
        <div>
          <p className="t-label muted">Inspector{last ? ` · ${last.path}` : ''}</p>
          <h1 className="t-display-l">What actually left your browser</h1>
        </div>
        <div className="seg" role="group" aria-label="Mode">
          <button type="button" className="seg__btn" disabled title="Arrives with the policy engine">Protected</button>
          <button type="button" className="seg__btn is-on" aria-pressed="true">Naive mode</button>
        </div>
      </header>

      <div className="panels">
        <Panel title="On your device" sub="The real record. Never needs to leave.">
          {PROFILE_ROWS.map((k) => {
            const f = FIELDS[`profile.${k}`]!;
            return (
              <div key={k} className="frow">
                <span className="t-mono-sm faint frow__key">{f.label}</span>
                <span className="t-mono frow__val">{String(person[k])}</span>
                <ClassTag cls={f.class} />
              </div>
            );
          })}
        </Panel>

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

        <Panel title="Server received" sub={entry ? `${entry.method} ${entry.path} · ${kb(entry.bytes)}` : 'Waiting for the server debug stream.'} dark>
          <pre className="code t-mono">{entry ? highlight(serverText, values) : '—'}</pre>
          <p className="code__foot t-mono-sm">{entry ? '// firewall: none (naive endpoint)\n// verdict: ACCEPTED' : ''}</p>
        </Panel>
      </div>

      <div className="stats">
        <Stat label="Raw sensitive bytes sent" value={totalBytes.toLocaleString('en-IN')} note={`across ${outbound.length} request${outbound.length === 1 ? '' : 's'} this session`} tone={totalBytes > 0 ? 'leak' : undefined} />
        <Stat label="Distinct values leaked" value={String(leakedValues.size)} note={`${leakedFieldIds.size} field types`} tone={leakedValues.size > 0 ? 'leak' : undefined} />
        <Stat label="Fields transformed" value="0" note="naive mode transforms nothing" />
        <Stat label="Added latency (p95)" value={`${p95(outbound.map((r) => r.prepMs)).toFixed(1)} ms`} note="time to build the request, no protection work" />
      </div>

      {leakedValues.size > 0 && (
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
