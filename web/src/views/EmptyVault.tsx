import { Button, Card } from '../components/ui.tsx';
import { loadSampleData } from '../state/actions.ts';
import { setState } from '../state/store.ts';

/** The home page before there is any data. Nothing is preloaded: the user brings a statement or asks for the sample. */
export function EmptyVault() {
  return (
    <div className="view">
      <header className="view__head">
        <div>
          <p className="t-label muted">Vault</p>
          <h1 className="t-display-l">Start with your own data</h1>
          <p className="t-body muted share__lead">
            DataShadow keeps no data of its own. Bring a bank statement, or load a made-up sample to try everything. Either way it stays in this browser.
          </p>
        </div>
      </header>
      <div className="empty-grid">
        <Card className="empty-card">
          <h2 className="t-heading">Import a statement</h2>
          <p className="t-body muted">Read a CSV bank statement here. It is classified on this device and nothing is uploaded.</p>
          <Button variant="primary" onClick={() => setState({ view: 'import' })}>Import statement</Button>
        </Card>
        <Card className="empty-card">
          <h2 className="t-heading">Use sample data</h2>
          <p className="t-body muted">A made-up person with a year of synthetic transactions, so you can try every feature without using your own.</p>
          <Button onClick={() => void loadSampleData()}>Use sample data</Button>
        </Card>
      </div>
    </div>
  );
}
