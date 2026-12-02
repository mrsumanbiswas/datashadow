import { useEffect, useSyncExternalStore } from 'react';
import { Sidebar } from './components/Sidebar.tsx';
import { connectDebugStream, loadVault, watchConnectivity } from './state/actions.ts';
import { useStore } from './state/store.ts';

import { InspectorView } from './views/InspectorView.tsx';
import { REPORT_HASH } from './ops/share.ts';
import { ImportView } from './views/ImportView.tsx';
import { EvaluationView } from './views/EvaluationView.tsx';
import { Wordmark } from './components/Logo.tsx';
import { EmptyVault } from './views/EmptyVault.tsx';
import { ReportView } from './views/ReportView.tsx';
import { ShareView } from './views/ShareView.tsx';
import { VaultView } from './views/VaultView.tsx';

function MobileBar() {
  const online = useStore((s) => s.online);
  const serverUp = useStore((s) => s.serverUp);
  const ok = online && serverUp !== false;
  return (
    <header className="mobilebar">
      <Wordmark size="s" />
      <span className="mobilebar__status t-body-sm">
        <span className={`dot ${ok ? 'dot--ok' : 'dot--bad'}`} aria-hidden="true" />
        {!online ? 'Offline' : serverUp === false ? 'Server unreachable' : 'Online'}
      </span>
    </header>
  );
}

function subscribeHash(cb: () => void): () => void {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
}

export default function App() {
  const hash = useSyncExternalStore(subscribeHash, () => location.hash);
  const report = REPORT_HASH.exec(hash);
  if (report) return <ReportView id={report[1]!} keyLetters={report[2]!} />;
  return <Shell />;
}

function Shell() {
  const view = useStore((s) => s.view);
  const hasVault = useStore((s) => s.vault !== null);
  const vaultReady = useStore((s) => s.vaultReady);

  useEffect(() => {
    void loadVault();
    const stopStream = connectDebugStream();
    const stopWatch = watchConnectivity();
    return () => {
      stopStream();
      stopWatch();
    };
  }, []);

  return (
    <div className="app">
      <Sidebar />
      <MobileBar />
      <main className="main">
        {!vaultReady ? (
          <p className="t-body muted">Looking for data on this device…</p>
        ) : view === 'import' ? (
          <ImportView />
        ) : view === 'evaluation' ? (
          <EvaluationView />
        ) : !hasVault ? (
          <EmptyVault />
        ) : view === 'vault' ? (
          <VaultView />
        ) : view === 'inspector' ? (
          <InspectorView />
        ) : (
          <ShareView />
        )}
      </main>
    </div>
  );
}
