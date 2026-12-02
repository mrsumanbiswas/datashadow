import type { PrivacyLevel } from '@shared/types.ts';
import { setState, useStore, type View } from '../state/store.ts';
import { Wordmark } from './Logo.tsx';

const NAV: { id: View; label: string }[] = [
  { id: 'vault', label: 'Vault' },
  { id: 'import', label: 'Import' },
  { id: 'share', label: 'Share' },
  { id: 'inspector', label: 'Inspector' },
  { id: 'evaluation', label: 'Evaluation' },
];

const LEVELS: { id: PrivacyLevel; label: string }[] = [
  { id: 'strict', label: 'Strict' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'open', label: 'Open' },
];

export function Sidebar() {
  const view = useStore((s) => s.view);
  const level = useStore((s) => s.level);
  const online = useStore((s) => s.online);
  const serverUp = useStore((s) => s.serverUp);

  const status = !online ? 'Offline' : serverUp === false ? 'Server unreachable' : 'Online';
  const ok = online && serverUp !== false;

  return (
    <aside className="side">
      <div>
        <div className="side__brand"><Wordmark /></div>
        <div className="t-body-sm side__tag">Zero-trust finance vault</div>
      </div>
      <nav className="side__nav" aria-label="Main">
        {NAV.map((n) => (
          <button
            key={n.id}
            type="button"
            className={`side__item ${view === n.id ? 'is-active' : ''}`}
            aria-current={view === n.id ? 'page' : undefined}
            onClick={() => setState({ view: n.id })}
          >
            <span className="side__dot" aria-hidden="true" />
            {n.label}
          </button>
        ))}
      </nav>
      <div className="side__spacer" />
      <div className="side__level">
        <div className="t-label">Privacy level</div>
        <div className="seg" role="group" aria-label="Privacy level">
          {LEVELS.map((l) => (
            <button
              key={l.id}
              type="button"
              className={`seg__btn ${level === l.id ? 'is-on' : ''}`}
              aria-pressed={level === l.id}
              onClick={() => setState({ level: l.id })}
            >
              {l.label}
            </button>
          ))}
        </div>
        <div className="side__status t-body-sm">
          <span className={`dot ${ok ? 'dot--ok' : 'dot--bad'}`} aria-hidden="true" />
          {status}
        </div>
      </div>
    </aside>
  );
}
