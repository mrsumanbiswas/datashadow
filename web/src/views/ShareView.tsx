import { useEffect, useMemo, useState } from 'react';
import type { Disclosure } from '@shared/policy.ts';
import { FIELDS } from '@shared/registry.ts';
import { Button, Card, ClassTag, DecisionChip } from '../components/ui.tsx';
import { evaluateShare, SHARE_ROWS, WIDENING_LABEL } from '../ops/share.ts';
import { loadReference, runOperation, setAcceptRisk, setChoice, widenIncomeBand } from '../state/actions.ts';
import { setState, useStore } from '../state/store.ts';
import { ShareNaive } from './StubViews.tsx';

const CHOICE_LABEL: Record<Disclosure, string> = { exact: 'Exact', generalised: 'Generalised', withheld: 'Withhold' };
const ROW_CLASS = {
  name: 'profile.full_name', pan: 'profile.pan', aadhaar: 'profile.aadhaar', phone: 'profile.phone',
  dob: 'profile.dob', pin: 'profile.pin', income: 'profile.monthly_income', txns: 'txn.amount',
} as const;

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
  const result = useStore((s) => s.results.share) as { id: string; link: string; encrypted: string[]; k: number | null } | undefined;
  const queued = useStore((s) => s.queue.includes('share'));

  // Download the public sample as soon as the screen opens, so the count is ready.
  useEffect(() => {
    void loadReference();
  }, [online]);

  const ev = useMemo(
    () => (vault ? evaluateShare(vault, { share, level, online, budget, reference }) : null),
    [vault, share, level, online, budget, reference],
  );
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

      <div className="share-grid">
        <Card className="fields">
          <div className="fields__head">
            <h2 className="t-heading">What to share</h2>
            <span className="t-body-sm muted">{SHARE_ROWS.length} fields</span>
          </div>
          {SHARE_ROWS.map((row) => {
            const cls = FIELDS[ROW_CLASS[row.id as keyof typeof ROW_CLASS]]!.class;
            const current = share.choices[row.id] ?? 'withheld';
            return (
              <div key={row.id} className="shrow">
                <span className="t-body shrow__name">{row.label}</span>
                <ClassTag cls={cls} />
                <span className="shrow__spacer" />
                <div className="seg seg--small" role="group" aria-label={row.label}>
                  {(['exact', 'generalised', 'withheld'] as Disclosure[]).map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`seg__btn ${current === c ? (c === 'withheld' ? 'is-on is-dark' : 'is-on') : ''}`}
                      aria-pressed={current === c}
                      disabled={!row.choices.includes(c)}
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
      {result && (
        <Card className="shared">
          <h2 className="t-heading">Report shared</h2>
          <p className="t-body muted">
            Send this link to your accountant. The part after # is the decryption key, which stays in the link and is never sent to a server.
            {result.encrypted.length > 0 ? ` Encrypted for them: ${result.encrypted.join(', ')}.` : ''}
          </p>
          <CopyLink link={result.link} />
          <Button onClick={() => setState({ view: 'inspector' })}>See what was sent</Button>
        </Card>
      )}
    </div>
  );
}
