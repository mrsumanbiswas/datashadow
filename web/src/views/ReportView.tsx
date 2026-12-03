import { useEffect, useState } from 'react';
import { Wordmark } from '../components/Logo.tsx';
import { Card } from '../components/ui.tsx';
import { openShare } from '../ops/share.ts';
import { API_BASE } from '../state/actions.ts';

interface Stored {
  generalised: { dob_band?: string; pin_prefix?: string; income_band?: string; totals?: { m: string; spent: string; received?: string }[] };
  ciphertext?: string;
  iv?: string;
  expires_at?: string;
}

type State =
  | { status: 'loading' }
  | { status: 'ready'; stored: Stored; exact: Record<string, string> }
  | { status: 'error'; message: string };

/** The accountant's page. The key is in the link's fragment, so decryption happens here. */
export function ReportView({ id, keyLetters }: { id: string; keyLetters: string }) {
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/v1/public/share/${id}`);
        if (res.status === 404) throw new Error('This report was not found, or it has expired.');
        if (!res.ok) throw new Error(`The server answered ${res.status}.`);
        const stored = (await res.json()) as Stored;
        let exact: Record<string, string> = {};
        if (stored.ciphertext) {
          if (keyLetters === '-') throw new Error('This link has no decryption key, so the exact details cannot be shown.');
          try {
            exact = await openShare(stored, keyLetters);
          } catch {
            throw new Error('The decryption key does not match this report. Check that you have the full link.');
          }
        }
        if (!cancelled) setState({ status: 'ready', stored, exact });
      } catch (e) {
        if (!cancelled) setState({ status: 'error', message: e instanceof Error ? e.message : 'Something went wrong.' });
      }
    })();
    return () => { cancelled = true; };
  }, [id, keyLetters]);

  return (
    <main className="report">
      <Wordmark size="s" />
      <p className="t-label muted">Shared report</p>
      <h1 className="t-display-l">Report shared with you</h1>
      {state.status === 'loading' && <p className="t-body muted">Opening…</p>}
      {state.status === 'error' && <p className="t-body notice notice--bad" role="alert">{state.message}</p>}
      {state.status === 'ready' && (
        <>
          <p className="t-body muted">The exact details below were decrypted on this device. The server only ever held them encrypted.</p>
          {state.stored.expires_at && <p className="t-body-sm muted">Available until {new Date(state.stored.expires_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}. After that the server deletes it.</p>}
          <Card>
            <h2 className="t-heading">Exact details</h2>
            {Object.keys(state.exact).length === 0 && <p className="t-body muted">None were shared exactly.</p>}
            {Object.entries(state.exact).map(([k, v]) => (
              <div key={k} className="frow"><span className="t-mono-sm faint frow__key">{k}</span><span className="t-mono frow__val frow__val--lines">{v}</span></div>
            ))}
          </Card>
          <Card>
            <h2 className="t-heading">Generalised details</h2>
            {state.stored.generalised.dob_band && <div className="frow"><span className="t-mono-sm faint frow__key">Birth period</span><span className="t-mono frow__val">{state.stored.generalised.dob_band}</span></div>}
            {state.stored.generalised.pin_prefix && <div className="frow"><span className="t-mono-sm faint frow__key">PIN prefix</span><span className="t-mono frow__val">{state.stored.generalised.pin_prefix}</span></div>}
            {state.stored.generalised.income_band && <div className="frow"><span className="t-mono-sm faint frow__key">Monthly income</span><span className="t-mono frow__val">{state.stored.generalised.income_band}</span></div>}
            {state.stored.generalised.totals?.map((t) => (
              <div key={t.m} className="frow">
                <span className="t-mono-sm faint frow__key">{t.m}</span>
                <span className="t-mono frow__val">spent {t.spent}{t.received ? ` · received ${t.received}` : ''}</span>
              </div>
            ))}
          </Card>
        </>
      )}
    </main>
  );
}
