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

R4\* is an **upper bound standing in for the on-device model**, not the model:
the word list is built from the same lexicon that generated the data.

**Results (top-1 re-identification).**

| | attacker uses everything | narration text only | salary amount only | median anonymity set |
|---|---|---|---|---|
| R0 | 100.00% | 95.57% | 15.50% | 1 |
| R1 | 98.72% | 95.57% | 15.50% | 1 |
| R2 | 70.00% | 0.40% | 15.50% | 2 |
| R3 | 1.20% | 0.40% | 0.15% | 112 |
| R4\* | 0.15% | 0.05% | 0.15% | 1,024 |

**What this shows.**

- Dropping the obvious id fields is not enough: 98.7% of people are still
  identifiable, mostly through their own number and PAN appearing inside
  free-text narrations.
- Masking identifiers in text is not enough either: an exact salary plus the
  employer name still singles out 70%. Generalising amounts is what breaks it.
- Once amounts and dates are generalised, masking names and employers adds
  little further protection against this attacker. Its value is in not sending
  third parties' names at all, which this metric does not capture.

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
