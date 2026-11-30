import { OPERATION_LIST } from '@shared/registry.ts';

export default function App() {
  return (
    <main style={{ padding: 'var(--ds-space-6)' }}>
      <p className="t-label" style={{ color: 'var(--ds-ink-muted)' }}>
        Vault · November 2026
      </p>
      <h1 className="t-display-l" style={{ margin: 0 }}>
        DataShadow
      </h1>
      <p className="t-body" style={{ color: 'var(--ds-ink-muted)' }}>
        {OPERATION_LIST.length} operations registered
      </p>
    </main>
  );
}
