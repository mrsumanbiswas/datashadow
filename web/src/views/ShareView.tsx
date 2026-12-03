import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { aadhaarValid } from '@shared/checksums.ts';
import type { Person } from '@shared/types.ts';
import type { Disclosure } from '@shared/policy.ts';
import { FIELDS } from '@shared/registry.ts';
import { Button, Card, ClassTag, DecisionChip } from '../components/ui.tsx';
import { evaluateShare, LIFETIMES, MONTH_CHOICES, profileValue, SHARE_ROWS, WIDENING_LABEL } from '../ops/share.ts';
import { loadReference, runOperation, setAcceptRisk, setChoice, setLifetime, setMonths, stopSharing, updateProfile, widenIncomeBand } from '../state/actions.ts';
import { setState, useStore } from '../state/store.ts';
import { ShareNaive } from './StubViews.tsx';

const CHOICE_LABEL: Record<Disclosure, string> = { exact: 'Exact', generalised: 'Generalised', withheld: 'Withhold' };
const ROW_CLASS = {
  name: 'profile.full_name', pan: 'profile.pan', aadhaar: 'profile.aadhaar', phone: 'profile.phone',
  dob: 'profile.dob', pin: 'profile.pin', income: 'profile.monthly_income', txns: 'txn.amount',
} as const;

interface DetailField { key: keyof Person; label: string; hint: string; type?: string; check: (v: string) => boolean; normalise?: (v: string) => string }

const DETAIL_FIELDS: DetailField[] = [
  { key: 'full_name', label: 'Full name', hint: 'As on your PAN', check: (v) => v.trim().length >= 2 },
  { key: 'pan', label: 'PAN', hint: 'ABCDE1234F', check: (v) => /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v), normalise: (v) => v.toUpperCase().replace(/\s/g, '') },
  { key: 'aadhaar', label: 'Aadhaar', hint: '12 digits', check: (v) => /^\d{12}$/.test(v) && aadhaarValid(v), normalise: (v) => v.replace(/\D/g, '') },
  { key: 'phone', label: 'Mobile number', hint: '10 digits', check: (v) => /^[6-9]\d{9}$/.test(v), normalise: (v) => v.replace(/\D/g, '').slice(-10) },
  { key: 'dob', label: 'Date of birth', hint: '', type: 'date', check: (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) },
  { key: 'pin', label: 'PIN code', hint: '6 digits', check: (v) => /^\d{6}$/.test(v), normalise: (v) => v.replace(/\D/g, '') },
  { key: 'monthly_income', label: 'Monthly income (₹)', hint: 'Before tax', type: 'number', check: (v) => Number(v) > 0 },
];

/** For data the user imported, nothing about them is known until they say so. Stays on this device. */
function YourDetails({ person }: { person: Person }): ReactNode {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const shown = (f: DetailField) => draft[f.key] ?? (f.key === 'monthly_income' ? (person.monthly_income > 0 ? String(person.monthly_income) : '') : String(person[f.key] ?? ''));
  const commit = (f: DetailField) => {
    const raw = shown(f);
    const v = f.normalise ? f.normalise(raw) : raw.trim();
    if (v === '' ) { void updateProfile({ [f.key]: f.key === 'monthly_income' ? 0 : '' } as Partial<Person>); return; }
    if (!f.check(v)) return;
    void updateProfile({ [f.key]: f.key === 'monthly_income' ? Number(v) : v } as Partial<Person>);
  };
  return (
    <Card className="details">
      <div className="fields__head">
        <h2 className="t-heading">Your details</h2>
        <span className="t-body-sm muted">Stay on this device</span>
      </div>
      <p className="t-body-sm muted">
        Your statement does not say who you are. Add only what you want to share; anything left empty is withheld.
      </p>
      <div className="details__grid">
        {DETAIL_FIELDS.map((f) => {
          const v = f.normalise ? f.normalise(shown(f)) : shown(f).trim();
          const bad = v !== '' && !f.check(v);
          return (
            <label key={f.key} className="details__field">
              <span className="t-label">{f.label}</span>
              <input
                className="search__input" type={f.type ?? 'text'} value={shown(f)} placeholder={f.hint}
                aria-invalid={bad} autoComplete="off" inputMode={f.type === 'number' || f.key === 'pin' || f.key === 'phone' || f.key === 'aadhaar' ? 'numeric' : undefined}
                onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                onBlur={() => commit(f)}
              />
              {bad && <span className="t-body-sm details__bad">That does not look right.</span>}
            </label>
          );
        })}
      </div>
    </Card>
  );
}

function CopyLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="linkbox">
      <input className="search__input t-mono-sm" readOnly value={link} aria-label="Report link" onFocus={(e) => e.currentTarget.select()} />
      <Button onClick={() => { void navigator.clipboard?.writeText(link); setCopied(true); }}>{copied ? 'Copied' : 'Copy'}</Button>
      <Button onClick={() => window.open(link, '_blank', 'noopener')}>Open as accountant</Button>
    </div>
  );
}

export function ShareView() {
  const mode = useStore((s) => s.mode);
  if (mode === 'naive') return <ShareNaive />;
  return <ShareProtected />;
}

function ShareProtected() {
  const vault = useStore((s) => s.vault);
  const share = useStore((s) => s.share);
  const level = useStore((s) => s.level);
  const online = useStore((s) => s.online);
  const budget = useStore((s) => s.budget);
  const reference = useStore((s) => s.reference);
  const busy = useStore((s) => s.busy.share);
  const error = useStore((s) => s.errors.share);
  const result = useStore((s) => s.results.share) as { id: string; link: string; encrypted: string[]; k: number | null; expiresAt: string } | undefined;
  const stopped = useStore((s) => s.shareStopped);
  const queued = useStore((s) => s.queue.includes('share'));

  // Download the public sample as soon as the screen opens, so the count is ready.
  useEffect(() => {
    void loadReference();
  }, [online]);

  const ev = useMemo(
    () => (vault ? evaluateShare(vault, { share, level, online, budget, reference }) : null),
    [vault, share, level, online, budget, reference],
  );
  // Counted once per vault: a statement can have a million rows.
  const monthsHeld = useMemo(() => {
    const seen = new Set<string>();
    if (vault) for (const t of vault.transactions) seen.add(t.date.slice(0, 7));
    return seen.size;
  }, [vault]);
  if (!vault || !ev) return null;

  const { draft, k, outcome, nextWidening } = ev;
  const blocked = outcome.ruleId === 'k-anonymity';
  const required = outcome.params.k;
  const encrypted = Object.keys(draft.exact);

  return (
    <div className="view">
      <header className="view__head">
        <div>
          <p className="t-label muted">Share · accountant report</p>
          <h1 className="t-display-l">Choose what your accountant sees</h1>
          <p className="t-body muted share__lead">
            Each field is shared exactly, shared generalised, or withheld. Exact values are encrypted on this device for your accountant, so the server relays them without being able to read them.
          </p>
        </div>
      </header>

      {k === null ? (
        <div className="strip"><span className="t-label">Privacy check</span><span className="t-body">{online ? 'Counting how many people match…' : 'You are offline, so the privacy check will run when you reconnect.'}</span></div>
      ) : blocked ? (
        <div className="strip strip--derived" role="alert">
          <DecisionChip decision="BLOCK" />
          <span className="strip__text">
            <span className="t-label">Privacy check · k-anonymity</span>
            <span className="t-body">{outcome.reason}</span>
          </span>
          {nextWidening && <Button variant="primary" data-widen onClick={widenIncomeBand}>{WIDENING_LABEL[nextWidening]}</Button>}
          <Button onClick={() => setAcceptRisk(true)}>Share anyway</Button>
        </div>
      ) : (
        <div className="strip strip--ok">
          <span className="t-label">Privacy check · k-anonymity</span>
          <span className="t-body strip__text">
            {draft.combo.dob || draft.combo.pinDigits || draft.combo.incomeWidth
              ? `${k} ${k === 1 ? 'person matches' : 'people match'} the generalised details (at least ${required} needed).`
              : 'No generalised details are sent, so there is nothing to match.'}
            {share.acceptRisk && k < required && ' You chose to share anyway.'}
          </span>
        </div>
      )}

      {vault.source === 'imported' && <YourDetails person={vault.person} />}

      <div className="share-grid">
        <Card className="fields">
          <div className="fields__head">
            <h2 className="t-heading">What to share</h2>
            <span className="t-body-sm muted">{SHARE_ROWS.length} fields</span>
          </div>
          {SHARE_ROWS.map((row) => {
            const cls = FIELDS[ROW_CLASS[row.id as keyof typeof ROW_CLASS]]!.class;
            const missing = profileValue(vault.person, row.id) === '';
            const current = missing ? 'withheld' : (share.choices[row.id] ?? 'withheld');
            return (
              <div key={row.id} className="shrow">
                <span className="t-body shrow__name">{row.label}</span>
                <ClassTag cls={cls} />
                <span className="shrow__spacer" />
                {missing && <span className="t-body-sm muted">not provided</span>}
                <div className="seg seg--small" role="group" aria-label={row.label}>
                  {(['exact', 'generalised', 'withheld'] as Disclosure[]).map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`seg__btn ${current === c ? (c === 'withheld' ? 'is-on is-dark' : 'is-on') : ''}`}
                      aria-pressed={current === c}
                      disabled={!row.choices.includes(c) || missing}
                      onClick={() => setChoice(row.id, c)}
                    >
                      {CHOICE_LABEL[c]}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
          <p className="t-body-sm muted">Aadhaar and mobile are withheld by default. PAN is shared exactly because filing needs it.</p>
          {share.choices.txns === 'exact' && (
            <p className="t-body-sm notice" role="note">
              Exact amounts are encrypted on this device for your accountant. The server cannot read them, and the key is only in the link.
            </p>
          )}
        </Card>

        <Card className="preview">
          <h2 className="t-heading">What leaves this device</h2>
          <p className="t-body-sm preview__sub">The server can read exactly this, and nothing else.</p>
          <pre className="code t-mono">
{JSON.stringify(draft.generalised, null, 1)}
{encrypted.length > 0 ? `\n"ciphertext": "${'•'.repeat(24)}"   // ${encrypted.join(', ')} (encrypted)` : ''}
{draft.withheld.length > 0 ? `\n\n// withheld: ${draft.withheld.join(', ')}` : ''}
{k !== null ? `\n// k-anonymity: ${k} ${k < required ? '<' : '≥'} ${required}${blocked ? '  HELD BACK' : ''}` : ''}
          </pre>
          {(draft.generalised.totals || draft.exact.Transactions) && (
            <div className="lifetime">
              <span className="t-label">Months shared</span>
              <div className="seg seg--small" role="group" aria-label="Months shared">
                {MONTH_CHOICES.map((c) => (
                  <button key={c.months} type="button" className={`seg__btn ${share.months === c.months ? 'is-on' : ''}`} aria-pressed={share.months === c.months} onClick={() => setMonths(c.months)}>{c.label}</button>
                ))}
              </div>
              <span className="t-body-sm preview__note">{(draft.generalised.totals?.length ?? draft.exact.Transactions!.split('\n').length)} of {monthsHeld} in your vault</span>
            </div>
          )}
          <div className="lifetime">
            <span className="t-label">Link lasts</span>
            <div className="seg seg--small" role="group" aria-label="Link lifetime">
              {LIFETIMES.map((l) => (
                <button key={l.seconds} type="button" className={`seg__btn ${share.lifetime === l.seconds ? 'is-on' : ''}`} aria-pressed={share.lifetime === l.seconds} onClick={() => setLifetime(l.seconds)}>{l.label}</button>
              ))}
            </div>
          </div>
          <div className="preview__actions">
            <Button variant="primary" disabled={busy || blocked || k === null} onClick={() => void runOperation('share')}>
              {busy ? 'Sharing…' : queued ? 'Waiting to send' : 'Share report'}
            </Button>
            {blocked && <span className="t-body-sm preview__note">Held back until the check passes.</span>}
          </div>
        </Card>
      </div>

      {error && !blocked && <p className="t-body notice notice--bad">{error}</p>}
      {queued && <p className="t-body notice">You are offline. The report will be shared when you reconnect.</p>}
      {stopped && !result && <p className="t-body notice" role="status">Stopped. The server deleted its copy, so the link no longer works.</p>}
      {result && (
        <Card className="shared">
          <h2 className="t-heading">Report shared</h2>
          <p className="t-body muted">
            Send this link to your accountant. The part after # is the decryption key, which stays in the link and is never sent to a server.
            {result.encrypted.length > 0 ? ` Encrypted for them: ${result.encrypted.join(', ')}.` : ''}
          </p>
          <p className="t-body">Works until <strong>{new Date(result.expiresAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</strong>, then the server deletes it.</p>
          <CopyLink link={result.link} />
          <div className="drop__actions">
            <Button onClick={() => setState({ view: 'inspector' })}>See what was sent</Button>
            <Button onClick={() => void stopSharing()}>Stop sharing now</Button>
          </div>
        </Card>
      )}
    </div>
  );
}
