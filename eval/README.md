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
