import { useEffect, useMemo } from 'react';
import { evaluateAdversarial, type AdversarialCases } from '@shared/adversarial.ts';
import { tagNames } from '@shared/gazetteer.ts';
import { evaluateNames, type NameCase } from '@shared/names-eval.ts';
import { decide } from '@shared/policy.ts';
import { OPERATION_LIST } from '@shared/registry.ts';
import casesJson from '../../../shared/adversarial-cases.json';
import curveJson from '../../../eval/results/curve.json';
import ladderJson from '../../../eval/results/ladder.json';
import namesJson from '../../../shared/names-eval-cases.json';
import namesResults from '../../../eval/results/names.json';
import resilienceJson from '../../../eval/results/resilience.json';
import scaleBrowserJson from '../../../eval/results/scale-browser.json';
import scaleJson from '../../../eval/results/scale.json';
import taggerJson from '../../../eval/results/tagger.json';
import leakNaive from '../../../eval/results/leak-naive.json';
import leakProtected from '../../../eval/results/leak-protected.json';
import { Card, DecisionChip } from '../components/ui.tsx';
import { ensureTagger, getTagger } from '../state/actions.ts';
import { useStore } from '../state/store.ts';

/**
 * Every number here is read from a result file written by a script or a browser test, or
 * computed live from the shared test cases. Nothing is typed in by hand.
 */
interface LadderMode { top1: number; medianSet: number }
interface LadderRung { id: string; name: string; all: LadderMode; text: LadderMode; amounts: LadderMode }
interface CurveRow { epsilon: number | string; attackerTop1: number; percentileErrorPoints: number; monthlyTotalRelativeError: number }

const ladder = ladderJson as unknown as { people: number; randomGuess: number; rungs: LadderRung[] };
const curve = curveJson as unknown as { people: number; rows: CurveRow[] };
const cases = casesJson as unknown as AdversarialCases;
const adversarial = evaluateAdversarial(cases);
const nameCases = (namesJson as unknown as { cases: NameCase[] }).cases;
interface TrainSet { model_int8: { P: { recall: number }; G: { recall: number } }; model_coverage: { char_recall: number; overreach: number }; names_list: { P: { recall: number } } }
const training = taggerJson as unknown as { parameters: number; sets: Record<string, TrainSet> };
const TRAIN_ROWS: [string, string][] = [
  ['val', 'Unseen names, familiar layouts'], ['test_formats', 'Unseen names and unseen layouts'], ['test_reserved', "The generator's own common names"],
];

interface Resilience {
  throttle: { kbps: number; latencyMs: number };
  notes: string[];
  memory: { beforeMB: number; afterMB: number };
  runs: Record<string, Record<string, { outcome: 'done' | 'after-reconnect' | 'failed'; ms: number | null }>>;
  summary: Record<string, { worked: number; waitedThenWorked: number; failed: number; of: number }>;
}
const resilience = resilienceJson as unknown as Resilience;
const RES_OPS: [string, string][] = [
  ['insights', 'Spending insights'], ['search', 'Search records'], ['export', 'Export'], ['summary', 'Monthly summary'], ['benchmark', 'Peer benchmark'], ['share', 'Share with accountant'],
];
const RES_COLS: [string, string, string][] = [
  ['protected/online', 'Protected', 'online'], ['protected/throttled', 'Protected', 'slow'], ['protected/offline', 'Protected', 'offline'],
  ['naive/online', 'Naive', 'online'], ['naive/throttled', 'Naive', 'slow'], ['naive/offline', 'Naive', 'offline'],
];
function resCell(run: string, op: string): { text: string; tone: string } {
  const r = resilience.runs[run]![op]!;
  if (r.outcome === 'done') return { text: r.ms! >= 1000 ? `${(r.ms! / 1000).toFixed(1)} s` : `${r.ms} ms`, tone: '' };
  if (r.outcome === 'after-reconnect') return { text: 'waits, then runs', tone: 'tone-ok' };
  return { text: 'fails', tone: 'tone-leak' };
}

interface NameScore { tp: number; fp: number; fn: number; precision: number; recall: number }
interface NamesRun { PERSON: NameScore; ORG: NameScore; cleanQuiet: number; cleanTotal: number }
const heldOutSet = (namesResults as unknown as Record<string, { cases: number; people: number; employers: number; raw_network: NamesRun; model: NamesRun; names_list: NamesRun }>)['realistic-3']!;
const f1 = (x: NameScore) => (x.precision + x.recall === 0 ? 0 : (2 * x.precision * x.recall) / (x.precision + x.recall));
const HELD_ROWS: [string, NamesRun][] = [
  ['Names list', heldOutSet.names_list], ['Network alone', heldOutSet.raw_network], ['Network plus word rules (the app)', heldOutSet.model],
];

interface ScaleKind { precision: number; recall: number; tp: number; fp: number; fn: number }
interface ScaleNode {
  file: { megabytes: number; transactions: number };
  rulesAndNamesList: { perKind: Record<string, ScaleKind>; unlabelledRows: number; unlabelledRowsFlagged: number };
  modelSample: { rows: number; rulesAndList: Record<string, ScaleKind>; rulesListAndModel: Record<string, ScaleKind> };
  modelOnLatest: { rowsChecked: number; rowsThatCouldHoldAName: number; msPerRow: number };
}
interface ScaleBrowser {
  file: { megabytes: number; transactions: number };
  read: { ms: number; longestUnresponsiveMs: number; stallsOver200ms: number; heapMB: number };
  save: { clickToVaultMs: number; clickToStoredMs: number };
  operations: Record<string, number>;
  restoreAfterReload: { ms: number };
}
const scaleNode = scaleJson as unknown as ScaleNode;
const scaleBrowser = scaleBrowserJson as unknown as ScaleBrowser;
const SCALE_KINDS: [string, string][] = [
  ['UPI_ID', 'UPI IDs'], ['PHONE', 'Mobile numbers'], ['PAN', 'PAN'], ['AADHAAR', 'Aadhaar'], ['CARD', 'Cards'], ['EMAIL', 'Emails'], ['ACCOUNT', 'Account numbers'],
];
const sec = (ms: number) => (ms >= 10000 ? `${Math.round(ms / 1000)} s` : `${(ms / 1000).toFixed(1)} s`);

const pct = (v: number, d = 2) => `${(v * 100).toFixed(d)}%`;
const n = (v: number) => v.toLocaleString('en-IN');

function Headline({ label, ours, naive, note, oursLabel = 'Protected', naiveLabel = 'Naive' }: { label: string; ours: string; naive: string; note: string; oursLabel?: string; naiveLabel?: string }) {
  return (
    <Card className="result">
      <div className="t-label muted">{label}</div>
      <div className="result__pair">
        <div><div className="t-label tone-ok">{oursLabel}</div><div className="t-display-xl tone-ok">{ours}</div></div>
        <div><div className="t-label tone-leak">{naiveLabel}</div><div className="t-display-l tone-leak">{naive}</div></div>
      </div>
      <p className="t-body-sm muted">{note}</p>
    </Card>
  );
}

function CurveChart() {
  const W = 520;
  const H = 220;
  const x0 = 44;
  const x1 = W - 16;
  const rows = curve.rows;
  const xs = (i: number) => x0 + (i * (x1 - x0)) / (rows.length - 1);
  const y = (v: number) => H - 28 - (v / 100) * (H - 56);
  const line = (vals: number[]) => vals.map((v, i) => `${i === 0 ? 'M' : 'L'}${xs(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const attacker = rows.map((r) => r.attackerTop1 * 100);
  const error = rows.map((r) => r.percentileErrorPoints);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Attacker success and percentile error against epsilon" className="chart">
      {[0, 25, 50, 75, 100].map((v) => (
        <g key={v}>
          <line x1={x0} x2={x1} y1={y(v)} y2={y(v)} className="chart__grid" />
          <text x={x0 - 6} y={y(v) + 4} textAnchor="end" className="chart__tick">{v}</text>
        </g>
      ))}
      <path d={line(error)} className="chart__line chart__line--ink" fill="none" />
      <path d={line(attacker)} className="chart__line chart__line--leak" fill="none" />
      {rows.map((r, i) => (
        <g key={String(r.epsilon)}>
          <circle cx={xs(i)} cy={y(attacker[i]!)} r="3.5" className="chart__dot chart__dot--leak" />
          <circle cx={xs(i)} cy={y(error[i]!)} r="3.5" className="chart__dot chart__dot--ink" />
          <text x={xs(i)} y={H - 8} textAnchor="middle" className="chart__tick">{r.epsilon === 'none' ? 'none' : `ε ${r.epsilon}`}</text>
        </g>
      ))}
    </svg>
  );
}

const heldOut = (namesResults as unknown as Record<string, { model: ReturnType<typeof evaluateNames> }>)['realistic-3']!.model;

export function EvaluationView() {
  const session = useStore((s) => s.outbound);
  const sessionBytes = session.reduce((sum, r) => sum + r.leak.bytes, 0);
  const model = useStore((s) => s.tagger);
  useEffect(() => { void ensureTagger(); }, []);
  // Run the shipped model in this browser on the hand-written narrations, next to the names list.
  const ready = model.status === 'ready';
  const live = useMemo(() => {
    const t = ready ? getTagger() : null;
    if (!t) return null;
    return { model: evaluateNames(nameCases, (x) => t.spans(x)), list: evaluateNames(nameCases, tagNames) };
  }, [ready]);
  const r1 = ladder.rungs.find((r) => r.id === 'R1')!;
  const r3 = ladder.rungs.find((r) => r.id === 'R3')!;

  return (
    <div className="view">
      <header className="view__head">
        <div>
          <p className="t-label muted">Evaluation · synthetic data, {n(ladder.people)} people</p>
          <h1 className="t-display-l">Measured, not claimed</h1>
          <p className="t-body muted share__lead">
            Every number below is read from a result file that a script or a browser test wrote, or computed live from the shared test cases. To reproduce them, run the commands in <span className="t-mono-sm">eval/README.md</span>.
          </p>
        </div>
      </header>

      <div className="results">
        <Headline
          label="Raw sensitive bytes sent" ours={n(leakProtected.rawSensitiveBytesSent)} naive={n(leakNaive.rawSensitiveBytesSent)}
          note={`A real browser drives every operation and each outbound body is scanned for ${leakProtected.sensitiveValuesTracked} known values.`}
        />
        <Headline
          label="Bytes uploaded" ours={`${n(leakProtected.totalBytesSent)} B`} naive={`${n(leakNaive.totalBytesSent)} B`}
          note={`${leakProtected.totalRequests} upload against ${leakNaive.totalRequests}. The benchmark downloads about 5 KB of public data instead of uploading anything.`}
        />
        <Headline
          label="Re-identification (top-1)" ours={pct(r3.all.top1, 1)} naive={pct(r1.all.top1, 1)}
          oursLabel="Masked + banded (R3)" naiveLabel="Id field dropped (R1)"
          note={`Linkage attack on what a provider's server would receive. Random guessing is ${pct(ladder.randomGuess, 2)}.`}
        />
      </div>

      <Card>
        <h2 className="t-heading">Ladder of designs against a linkage attack</h2>
        <p className="t-body-sm muted">Dropping the id field is not enough, and neither is masking identifiers. Generalising amounts is what breaks the salary fingerprint.</p>
        <div className="table-scroll">
          <table className="data">
            <thead>
              <tr><th>Design</th><th>Attacker uses everything</th><th>Narration text only</th><th>Salary amount only</th><th>Median anonymity set</th></tr>
            </thead>
            <tbody>
              {ladder.rungs.map((r) => (
                <tr key={r.id}>
                  <td><span className="t-mono-strong">{r.id}</span> <span className="t-body-sm muted">{r.name}</span></td>
                  <td className="t-mono">{pct(r.all.top1)}</td><td className="t-mono">{pct(r.text.top1)}</td>
                  <td className="t-mono">{pct(r.amounts.top1)}</td><td className="t-mono">{n(r.all.medianSet)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="t-body-sm muted">R4* is an upper bound that stands in for the on-device model: its word list comes from the same lexicon that generated the data.</p>
      </Card>

      <div className="eval-row">
        <Card className="curve">
          <h2 className="t-heading">Why the benchmark downloads instead of uploading</h2>
          <p className="t-body-sm muted">If it uploaded a noised vector, an attacker who knows your spending pattern could re-link it. Noise strong enough to stop that makes the answer wrong.</p>
          <CurveChart />
          <div className="legend t-body-sm muted">
            <span><i className="swatch swatch--ink" /> percentile error (points)</span>
            <span><i className="swatch swatch--leak" /> attacker re-links (%)</span>
          </div>
        </Card>

        <Card className="detect">
          <h2 className="t-heading">Detection on hand-written narrations</h2>
          <p className="t-body-sm muted">Modelled on real bank lines, not made by the data generator. Names are not covered by the rules.</p>
          <div className="table-scroll"><table className="data">
            <tbody>
              <tr><td>Expected identifiers found</td><td className="t-mono">{adversarial.foundExpected} of {adversarial.expectedTotal}</td></tr>
              <tr><td>Unexpected detections</td><td className="t-mono">{adversarial.unexpected}</td></tr>
              <tr><td>Clean lines left alone</td><td className="t-mono">{adversarial.cleanQuiet} of {adversarial.cleanTotal}</td></tr>
              <tr><td>Known gaps, still missed</td><td className="t-mono">{adversarial.gapsStillMissed} of {adversarial.gapsTotal}</td></tr>
            </tbody>
          </table></div>
          <p className="t-body-sm muted">The gaps are listed on purpose: {cases.gaps.map((g) => g.name.toLowerCase()).join('; ')}.</p>
        </Card>
      </div>

      <Card className="names-card">
        <h2 className="t-heading">The on-device model: names and employers</h2>
        <p className="t-body-sm muted">
          A character-level bidirectional GRU, {n(training.parameters)} parameters, int8, run in this browser with no ML runtime.
          {model.status === 'ready' && ` ${(model.bytes / 1024).toFixed(0)} KB, loaded in ${model.loadMs.toFixed(0)} ms, about ${(model.latencyMs ?? 0).toFixed(1)} ms per line.`}
        </p>
        <h3 className="t-label muted">Run live here, on 55 hand-written narrations with names the list does not know</h3>
        {live ? (
          <div className="table-scroll"><table className="data live-names">
            <thead><tr><th></th><th>People found</th><th>Person precision</th><th>Employers found</th><th>Clean lines left alone</th></tr></thead>
            <tbody>
              {([['Names list', live.list], ['On-device model', live.model]] as const).map(([label, r]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td className="t-mono">{r.PERSON.tp} of {r.PERSON.tp + r.PERSON.fn}</td>
                  <td className="t-mono">{pct(r.PERSON.precision, 0)}</td>
                  <td className="t-mono">{r.ORG.tp} of {r.ORG.tp + r.ORG.fn}</td>
                  <td className="t-mono">{r.cleanQuiet} of {r.cleanTotal}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        ) : (
          <p className="t-body-sm muted">{model.status === 'missing' ? 'The model file was not found, so the names list is used.' : 'Loading the model…'}</p>
        )}
        <h3 className="t-label muted">Recorded at training time, after quantisation, on data it never trained on</h3>
        <div className="table-scroll"><table className="data">
          <thead><tr><th>Evaluation set</th><th>People found</th><th>Employers found</th><th>Sensitive characters masked</th><th>Ordinary text masked by mistake</th></tr></thead>
          <tbody>
            {TRAIN_ROWS.map(([key, label]) => {
              const s = training.sets[key]!;
              return (
                <tr key={key}>
                  <td>{label}</td>
                  <td className="t-mono">{pct(s.model_int8.P.recall, 1)}</td>
                  <td className="t-mono">{pct(s.model_int8.G.recall, 1)}</td>
                  <td className="t-mono">{pct(s.model_coverage.char_recall, 1)}</td>
                  <td className="t-mono">{pct(s.model_coverage.overreach, 1)}</td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
        <p className="t-body-sm muted">
          Its limit: names unlike anything it trained on, such as Zygmunt or Oluwaseun, are missed. Training names and employers exclude every name and employer the data generator uses, and some layouts and separators are held out entirely.
        </p>
      </Card>

      <Card className="scale">
        <h2 className="t-heading">A million transactions</h2>
        <p className="t-body-sm muted">
          A synthetic statement of {n(scaleBrowser.file.transactions)} transactions ({scaleBrowser.file.megabytes} MB) in ten years of varied narrations: UPI, NEFT, cards, cheques, cash, mandates, other scripts, repeated headers and bad rows.
          It is read in this browser as a stream, so the file never sits in memory as text, and the page keeps responding.
        </p>
        <div className="stats">
          <div className="stat"><div className="t-label">Read and labelled</div><div className="t-display-m">{sec(scaleBrowser.read.ms)}</div><div className="t-body-sm muted">worst moment the page did not respond: {scaleBrowser.read.longestUnresponsiveMs} ms; stalls over 200 ms: {scaleBrowser.read.stallsOver200ms}</div></div>
          <div className="stat"><div className="t-label">Usable after saving</div><div className="t-display-m">{sec(scaleBrowser.save.clickToVaultMs)}</div><div className="t-body-sm muted">written to this browser's storage in {sec(scaleBrowser.save.clickToStoredMs)}</div></div>
          <div className="stat"><div className="t-label">Back after a reload</div><div className="t-display-m">{sec(scaleBrowser.restoreAfterReload.ms)}</div><div className="t-body-sm muted">the whole vault, from this device</div></div>
          <div className="stat"><div className="t-label">Memory</div><div className="t-display-m">{scaleBrowser.read.heapMB} MB</div><div className="t-body-sm muted">JavaScript heap after reading, {scaleBrowser.operations.heapMB} MB after using it</div></div>
        </div>
        <p className="t-body-sm muted">
          On all of it: search {sec(scaleBrowser.operations.search!)}, export of {scaleBrowser.operations.exportMB} MB {sec(scaleBrowser.operations.export!)}, monthly summary {sec(scaleBrowser.operations.summary!)}, peer benchmark {sec(scaleBrowser.operations.benchmark!)}, opening the Inspector {sec(scaleBrowser.operations.inspector!)}.
        </p>
        <h3 className="t-heading">Did it find the sensitive details? Scored against the generator's own labels</h3>
        <div className="table-scroll"><table className="data">
          <thead><tr><th>Found by the rules</th><th>Precision</th><th>Recall</th><th>Found / missed</th></tr></thead>
          <tbody>
            {SCALE_KINDS.map(([k, label]) => { const r = scaleNode.rulesAndNamesList.perKind[k]!; return (
              <tr key={k}><td>{label}</td><td className="t-mono-sm">{r.precision.toFixed(3)}</td><td className="t-mono-sm">{r.recall.toFixed(3)}</td><td className="t-mono-sm">{n(r.tp)} / {n(r.fn)}</td></tr>
            ); })}
            <tr><td>People, by the rules and names list alone</td><td className="t-mono-sm">{scaleNode.rulesAndNamesList.perKind.PERSON!.precision.toFixed(3)}</td><td className="t-mono-sm">{scaleNode.rulesAndNamesList.perKind.PERSON!.recall.toFixed(3)}</td><td className="t-mono-sm">names it has not seen are not in the list</td></tr>
            <tr><td>People, with the on-device model ({n(scaleNode.modelSample.rows)}-row sample)</td><td className="t-mono-sm">{scaleNode.modelSample.rulesListAndModel.PERSON!.precision.toFixed(3)}</td><td className="t-mono-sm">{scaleNode.modelSample.rulesListAndModel.PERSON!.recall.toFixed(3)}</td><td className="t-mono-sm">names the model never trained on</td></tr>
          </tbody>
        </table></div>
        <p className="t-body-sm muted">
          Only {n(scaleNode.rulesAndNamesList.unlabelledRowsFlagged)} of {n(scaleNode.rulesAndNamesList.unlabelledRows)} rows with nothing sensitive were flagged. On a file this size the rules and the names list label every row; the model, at about {scaleNode.modelOnLatest.msPerRow.toFixed(0)} ms a row, checks the {n(scaleNode.modelOnLatest.rowsChecked)} most recent of the {n(scaleNode.modelOnLatest.rowsThatCouldHoldAName)} rows that could hold a name, because those are the ones a summary can send. The data is synthetic and in the formats its generator writes, so this shows how the pipeline behaves at scale, not how it would score on a stranger's real statement.
        </p>
      </Card>

      <Card>
        <h2 className="t-heading">When the connection is slow or gone</h2>
        <p className="t-body-sm muted">
          A real browser tried all six operations in each condition. Slow is {resilience.throttle.kbps} kbps with {resilience.throttle.latencyMs} ms latency; offline is the network switched off, then reconnected.
          Protected finished {resilience.summary['protected/offline']!.worked} of 6 offline straight away and {resilience.summary['protected/offline']!.waitedThenWorked} more on reconnect; naive finished {resilience.summary['naive/offline']!.worked} of 6.
        </p>
        <div className="table-scroll"><table className="data">
          <thead>
            <tr><th rowSpan={2}>Operation</th><th colSpan={3}>Protected</th><th colSpan={3}>Naive</th></tr>
            <tr>{RES_COLS.map(([k, , c]) => <th key={k}>{c}</th>)}</tr>
          </thead>
          <tbody>
            {RES_OPS.map(([op, label]) => (
              <tr key={op}>
                <td>{label}</td>
                {RES_COLS.map(([k]) => { const c = resCell(k, op); return <td key={k} className={`t-mono-sm ${c.tone}`}>{c.text}</td>; })}
              </tr>
            ))}
          </tbody>
        </table></div>
        <p className="t-body-sm muted">
          Memory: the JavaScript heap goes from {resilience.memory.beforeMB} MB to {resilience.memory.afterMB} MB with the model loaded and every operation run. {resilience.notes.join(' ')}
        </p>
      </Card>

      <Card>
        <h2 className="t-heading">Detection quality on narrations it was never tuned for</h2>
        <p className="t-body-sm muted">
          {heldOutSet.cases} hand-written lines from several banks, with {heldOutSet.people} people and {heldOutSet.employers} employers in them. The rest are ordinary lines (merchants, bills, fees) that should be left alone. Scored once, after the rules were written.
        </p>
        <div className="table-scroll"><table className="data">
          <thead><tr><th>Method</th><th>People P / R / F1</th><th>Employers P / R / F1</th><th>Ordinary lines left alone</th></tr></thead>
          <tbody>
            {HELD_ROWS.map(([label, r]) => (
              <tr key={label}>
                <td>{label}</td>
                <td className="t-mono-sm">{r.PERSON.precision.toFixed(2)} / {r.PERSON.recall.toFixed(2)} / {f1(r.PERSON).toFixed(2)}</td>
                <td className="t-mono-sm">{r.ORG.precision.toFixed(2)} / {r.ORG.recall.toFixed(2)} / {f1(r.ORG).toFixed(2)}</td>
                <td className="t-mono-sm">{r.cleanQuiet} of {r.cleanTotal}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
        <p className="t-body-sm muted">The network alone flags ordinary words as names; the word rules are what make it usable. Employers score well partly because they are only reported on salary lines.</p>
      </Card>

      <Card>
        <h2 className="t-heading">Accuracy lost to noise, and what an attacker gains</h2>
        <p className="t-body-sm muted">The same experiment as the chart above, as numbers. A noised spending vector would have to give up this much accuracy to hold the attacker down.</p>
        <div className="table-scroll"><table className="data">
          <thead><tr><th>Epsilon</th><th>Monthly total error</th><th>Percentile error</th><th>Attacker re-links</th></tr></thead>
          <tbody>
            {curve.rows.map((r) => (
              <tr key={String(r.epsilon)}>
                <td className="t-mono-sm">{String(r.epsilon)}</td>
                <td className="t-mono-sm">{pct(r.monthlyTotalRelativeError, 0)}</td>
                <td className="t-mono-sm">{r.percentileErrorPoints.toFixed(1)} points</td>
                <td className="t-mono-sm">{pct(r.attackerTop1, 1)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </Card>

      <Card>
        <h2 className="t-heading">What each operation does, and what happens offline</h2>
        <p className="t-body-sm muted">Computed live by the policy engine, not written down.</p>
        <div className="table-scroll"><table className="data">
          <thead><tr><th>Operation</th><th>Online</th><th>Offline</th></tr></thead>
          <tbody>
            {OPERATION_LIST.map((op) => {
              const on = decide({ op: op.id, online: true, level: 'balanced', budget: { spent: 0, limit: 20 } });
              const off = decide({ op: op.id, online: false, level: 'balanced', budget: { spent: 0, limit: 20 } });
              return (
                <tr key={op.id}>
                  <td>{op.label}</td>
                  <td><DecisionChip decision={on.decision} /></td>
                  <td><DecisionChip decision={off.decision} /> <span className="t-body-sm muted">{off.queued ? 'waits, then sends' : off.decision === 'LOCAL' ? 'works offline' : ''}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      </Card>

      <div className="strip">
        <span className="t-label">This session</span>
        <span className="t-body">{n(sessionBytes)} raw sensitive bytes sent from this browser so far, across {session.filter((r) => r.sent).length} request{session.filter((r) => r.sent).length === 1 ? '' : 's'}.</span>
      </div>

      <div className="strip strip--col">
        <span className="t-label">Limitations</span>
        <span className="t-body-sm">All results use synthetic data. The generator writes a person's own phone into bill narrations (92% of people) and own PAN into KYC narrations (45%), which drives the naive results. The attacker holds one particular directory. Names and employers come from a small model plus word rules: on the last set of realistic narrations it never saw, it finds {heldOut.PERSON.tp} of {heldOut.PERSON.tp + heldOut.PERSON.fn} people and about {Math.round((1 - heldOut.PERSON.precision) * 100)}% of the names it flags are wrong, and employers are reported only on salary lines. Residual contextual leakage cannot be ruled out.</span>
      </div>
    </div>
  );
}
