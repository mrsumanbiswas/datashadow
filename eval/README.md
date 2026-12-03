# Evaluation

All results are measured on synthetic data (seed 26, 2,000 people, 3 months of
transactions each). Nothing here uses real personal data.

## Ladder of designs against a linkage attack

`node eval/ladder.ts` (from the repository root, after generating the data)

**Question.** If a provider's server receives the data an analytics feature
needs, how well can someone holding a directory work out whose data it is?

**Attacker.** Holds, for every person: name, phone, PAN, employer and monthly
salary (think of a leaked HR or credit-bureau table). It does not use this
project's scanner or detector. It extracts phone numbers and PANs from the text
with its own patterns, looks for employer names, estimates salary from income
transactions, and scores each candidate by how rare each matching attribute is
(`log2(N / people sharing the value)`). Success is the expected probability of
picking the right person, with ties broken at random. Random guessing is
1 / 2,000 = 0.05%.

**Designs, from naive to protected.**

| | What the server receives |
|---|---|
| R0 | every record, including an id field |
| R1 | the id field dropped, everything else raw (what a careful developer does) |
| R2 | R1, plus phones, PANs and UPI IDs masked inside narrations |
| R3 | R2, plus dates reduced to months and amounts to bands |
| R4* | R3, plus names and employers masked from a word list |
| R4m | R3, plus names and employers masked by the shipped on-device model and the names list |

R4\* is an **upper bound**, not a detector: the word list is built from the same
lexicon that generated the data. R4m is the real thing: the 115k-parameter int8
model that ships in the app, run over every narration. It was trained on names,
employers and layouts disjoint from the ones in this data, so the people it reads
here are names it never saw.

**Results (top-1 re-identification).**

| | attacker uses everything | narration text only | salary amount only | median anonymity set |
|---|---|---|---|---|
| R0 | 100.00% | 95.57% | 15.50% | 1 |
| R1 | 98.72% | 95.57% | 15.50% | 1 |
| R2 | 70.00% | 0.40% | 15.50% | 2 |
| R3 | 1.20% | 0.40% | 0.15% | 112 |
| R4\* | 0.15% | 0.05% | 0.15% | 1,024 |
| R4m | 0.15% | 0.05% | 0.15% | 1,024 |

**What this shows.**

- Dropping the obvious id fields is not enough: 98.7% of people are still
  identifiable, mostly through their own number and PAN appearing inside
  free-text narrations.
- Masking identifiers in text is not enough either: an exact salary plus the
  employer name still singles out 70%. Generalising amounts is what breaks it.
- Once amounts and dates are generalised, masking names and employers adds
  little further protection against this attacker. Its value is in not sending
  third parties' names at all, which this metric does not capture. The real
  model matches the upper bound here, so on this attacker it costs nothing.

## The on-device name and employer model

`python3 data/ner/train.py` (training), `data/tests/test_ner.py` (leak checks),
`eval/results/tagger.json` (recorded metrics)

A character-level BiGRU (2 layers, 64 hidden units, 115,619 parameters) tags each
character as person, employer or neither. Weights are quantised to int8 and shipped
as one 157 KB file that the browser runs in plain TypeScript. The TypeScript
inference is tested against the Python reference on exported vectors.

Training data is synthetic narrations from invented names and employers. The test
sets are built to be unlike the training set: `test_reserved` uses names and
employers that are never in training, `test_formats` uses layouts and separators
that are never in training. `test_ner.py` fails if any word leaks between them
(an earlier version leaked a few, and its numbers were thrown away).

| Set (int8) | Person precision / recall | Employer precision / recall |
|---|---|---|
| val (new names, known layouts) | 0.980 / 0.989 | 0.845 / 0.962 |
| test_formats (unseen layouts) | 0.966 / 0.971 | 0.988 / 1.000 |
| test_reserved (unseen names and employers) | 0.745 / 0.775 | 0.625 / 0.849 |

The hard row is the honest one: with names it has never seen, about three in four
are found.

### What the app actually uses: the network plus word-level rules

`node eval/names.ts` (writes `eval/results/names.json`)

The network works on characters and is confident about shapes more than meaning, so on
real statements it flags ordinary words (`INDIA`, `CASH`, `ANNUAL FEE`, `BANGALORE`) and
cuts words into fragments. The app therefore decides word by word and applies rules
(`shared/tagger.ts`, `shared/vocab.ts`): a word is flagged only if most of its letters
were; a person needs a person-to-person cue in the line (UPI, NEFT, TO, MR...) and is
dropped if every word is ordinary banking, place or brand vocabulary; an employer is
only reported on a salary line.

Four sets of hand-written narrations, each scored the same way. "Quiet" is ordinary
lines (nothing sensitive) that were left completely alone.

| Set | What it is | Raw network, quiet | Model (network + rules): people found, false names, employers found, quiet | Names list: people found |
|---|---|---|---|---|
| original | 55 lines, used while building | 15 of 16 | 26 of 31, 1 false, 6 of 8, 16 of 16 | 6 of 31 |
| realistic 1 | 80 lines from several banks, **seen while tuning the rules** | 19 of 62 | 8 of 12, 1 false, 6 of 6, 62 of 62 | 2 of 12 |
| realistic 2 | 86 lines, written before the rules; shares some brand names with the vocabulary list | 10 of 68 | 8 of 12, 4 false, 6 of 6, 67 of 68 | 2 of 12 |
| realistic 3 | 87 lines, **written last, scored once, never tuned against** | 13 of 69 | 9 of 12, 5 false, 6 of 6, 66 of 69 | 1 of 12 |

Read realistic 3 as the honest number: the pair finds three in four people, about one in
three of the names it flags is wrong, and 3 of 69 ordinary lines still trigger something.
The raw network alone is not usable on real statements, which is the reason for the rules.
Employers are easy here because the rule only looks on salary lines.

Known failures: names unlike the training set (Oluwaseun, Zygmunt, Annapurna, Yusuf),
two-word names where only the first word is recognised, and a few ordinary words the
vocabulary does not list. The Evaluation page runs the original comparison live in the
browser.

**Tried and not shipped.** A second training run added ordinary-word negatives (about 650
banking, place and brand words in name positions, and company-shaped merchants labelled
as not an employer; `python3 -m gen.ner --hard-negatives`). It made the raw network
quieter (ordinary lines left alone rose from 19 to 51 of 62 on realistic 1), but it also
made it miss names: on realistic 1 people found fell from 8 of 12 to 4 of 12 and
employers from 6 to 3, and recall on the original set fell from 0.84 to 0.74. A third run
with a higher recall weight did not recover it. Because missing a name is the costly
error here, the shipped model is the one trained without hard negatives.

## Privacy against accuracy for uploading a noised vector

`node eval/curve.ts`

If the peer benchmark uploaded a vector of noised per-category monthly totals, how
well does the noise hide the person, and how much does it distort the answer?

**Attacker.** Already knows every person's exact spending pattern for the month (for
example from a leaked statement) and matches each noised vector to the nearest known
pattern (L1 distance in units of each category's clip bound). Random guessing is
0.05%.

**Accuracy** is how many percentile points the benchmark answer moves because of the
noise, and how far the noised monthly total is from the true one.

| epsilon | attacker top-1 | percentile error (points) | monthly total error |
|---|---|---|---|
| 0.5 | 1.30% | 27.3 | 120% |
| 1 | 6.40% | 20.3 | 66% |
| 2 | 31.80% | 13.3 | 38% |
| 5 | 90.70% | 6.5 | 17% |
| 10 | 99.85% | 3.4 | 9% |
| 20 | 100.00% | 1.7 | 5% |
| none | 100.00% | 0.1 | 0% |

**What this shows.** There is no setting that is both private and useful. A
ten-category spending vector is a fingerprint, and noise strong enough to hide it makes
the answer wrong by 20 or more percentile points. So the benchmark does not upload a
vector at all. The server's cohort statistics are aggregate, public and small (about
5 KB), so the browser **downloads them and compares on the device**. Nothing about the
user leaves, and no noise is needed. The upload path remains only as a fallback for
cohort data too large to download, and the policy engine chooses between the two by
size. The epsilon values in the privacy levels (1, 2 and 5) come from this table.

Limits: the attacker's knowledge is strong by design, so this is an upper bound on
linkability, not a statement that a typical observer could do it. Noise is per category
with clip bounds set at the 95th percentile of transaction size.

## Limits, stated plainly

- **Synthetic data.** The generator writes a person's own phone into bill
  narrations (92% of people in three months) and their own PAN into KYC
  narrations (45%). Real BBPS and KYC lines do this, but the exact rates here
  are the generator's, and they drive the R0 and R1 results.
- **Attacker knowledge** is one particular directory. A stronger adversary with
  more auxiliary data would do better, and a weaker one worse.
- **No social-graph attack.** Contacts' names inside narrations could link a
  person through their network; this attacker ignores that.
- **Small population.** At 2,000 people, anonymity sets are small. Real
  populations are larger, which helps the defender.
- Results are deterministic: re-running gives the same numbers.

The raw output is in `eval/results/ladder.json`.

## Resilience: slow and missing connections

`npx playwright test e2e/resilience.spec.ts` from `web/` (writes `eval/results/resilience.json`)

A fresh browser per run, with the sample data. Each run tries all six operations in order: spending insights (measured as switching into the mode), search, export, monthly summary, peer benchmark, share. Conditions: online; throttled to 400 kbps each way with 400 ms latency; offline (network off, then reconnected, then waiting for anything that queued).

| | Online | Throttled | Offline |
|---|---|---|---|
| Protected | 6 of 6 | 6 of 6 | 4 of 6 straight away, 2 more on reconnect, 0 failed |
| Naive | 6 of 6 | 6 of 6 | 0 of 6 |

Notes. The protected summary under throttling includes a one-time 154 KB download of the on-device model (about 3 s at 400 kbps), so it is slower there than the naive summary. For the protected run the public reference sample used by the share check was already downloaded, as it is after one visit to the Share screen. Memory (JavaScript heap, Chromium) stays around 6 MB with the sample loaded and the model in use; the exact figures from the last run are in `memory` in `resilience.json`.

## Scale: a million transactions

`python3 -m gen.big --rows 1000000 --out out/big/big_1m.csv --labels out/big/big_1m.labels.jsonl` (in `data/`),
then `node --expose-gc eval/scale.ts` and `npx playwright test e2e/scale.spec.ts` from `web/`
(writes `eval/results/scale.json` and `eval/results/scale-browser.json`)

The generator (`data/gen/big.py`) writes 1,063,419 rows over ten years from one very busy
account: UPI to people and merchants, NEFT, IMPS, RTGS, cards, ATMs, international card spends, cheques, cash, mandates,
bills, tax, refunds, salary and rent. Identifiers appear in narrations (mobile numbers, PANs, Aadhaar numbers, cards, UPI IDs,
emails, loan accounts); text varies in case, spacing, truncation, typos and script; and the file has repeated headers, page
footers, blank and very long narrations, quotes, commas and line breaks inside cells, bad dates and repeated lines. Every
sensitive span is labelled. The people and employers in it are ones the on-device model never trained on.

**In a real browser** (Chromium, persistent profile, on the machine that ran it; exact figures from the last run are in `eval/results/scale-browser.json` and on the Evaluation page, and they vary a little from run to run): the 107.7 MB
file is read in about 20 to 30 s. The longest the page was unresponsive was under 60 ms, with no stalls over 200 ms. The vault is usable about a second after clicking
Save and fully written to the browser's storage after about 3 s. After a reload it is back in about 3 to 4 s. On the whole vault: search about half a second,
export of 77 MB under 2 s, monthly summary and peer benchmark about a quarter of a second, opening the Inspector under a second. JavaScript heap about 240 MB after
reading and about 400 MB after using it.

**Detection scored against the generator's labels** (a prediction is right if it is the same kind and covers at least half of the labelled span):

| Kind | Precision | Recall |
|---|---|---|
| UPI IDs | 1.000 | 0.990 |
| Mobile numbers | 0.994 | 0.997 |
| PAN | 1.000 | 0.996 |
| Aadhaar | 1.000 | 1.000 |
| Cards | 1.000 | 0.988 |
| Emails | 1.000 | 0.985 |
| Account numbers | 1.000 | 0.974 |
| People, rules and names list only | 0.245 | 0.025 |
| People, with the on-device model (5,015-row sample) | 0.819 | 0.892 |

Only 1,519 of 384,561 rows with nothing sensitive were flagged.

**What running at this size found.** Scoring against labels over a million rows turned up detector problems that small tests did
not: about one in ten UPI reference numbers (`UPI/DR/648740055478/...`) passed the Aadhaar checksum and was flagged as an Aadhaar
number, because the reference-number rule did not allow for the `DR` or `CR` after the channel; NEFT references of letters and
digits were read as cards; UPI IDs made from a mobile number were reported as phone numbers; and ten-digit policy numbers were
read as mobiles. Each is fixed and has a case in `shared/adversarial-cases.json`. The first full scoring had Aadhaar precision
0.04 and phone precision 0.70.

**What makes it fit.** The file is read as a stream and never held as text. Rows are labelled in the same pass. Lines with no
person or salary cue skip the on-device model entirely, which gives the same answer as running it. The model then runs only on
the 1,000 most recent rows that could hold a name. The page is handed back to the browser every few milliseconds, saving is
written in blocks of 20,000 rows, and the leak scan prunes on the first six characters of each value, which is exact.

**Limits.** The data is synthetic and in the formats its generator writes, so this shows behaviour at scale, not accuracy on a
stranger's real statement. A browser's private window may not allow enough storage for a vault this large. The row cap is 2,000,000.
