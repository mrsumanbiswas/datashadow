import { useEffect } from 'react';
import { Sidebar } from './components/Sidebar.tsx';
import { connectDebugStream, loadVault, watchConnectivity } from './state/actions.ts';
import { useStore } from './state/store.ts';

import { InspectorView } from './views/InspectorView.tsx';
import { EvaluationView, ImportView, ShareView } from './views/StubViews.tsx';
import { VaultView } from './views/VaultView.tsx';

function MobileBar() {
  const online = useStore((s) => s.online);
  const serverUp = useStore((s) => s.serverUp);
  const ok = online && serverUp !== false;
  return (
    <header className="mobilebar">
      <span className="t-display-m">DataShadow</span>
      <span className="mobilebar__status t-body-sm">
        <span className={`dot ${ok ? 'dot--ok' : 'dot--bad'}`} aria-hidden="true" />
        {!online ? 'Offline' : serverUp === false ? 'Server unreachable' : 'Online'}
      </span>
    </header>
  );
}

export default function App() {
  const view = useStore((s) => s.view);
  const hasVault = useStore((s) => s.vault !== null);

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
        {!hasVault ? (
          <p className="t-body muted">Loading vault…</p>
        ) : view === 'vault' ? (
          <VaultView />
        ) : view === 'inspector' ? (
          <InspectorView />
        ) : view === 'import' ? (
          <ImportView />
        ) : view === 'share' ? (
          <ShareView />
        ) : (
          <EvaluationView />
        )}
      </main>
    </div>
  );
}
