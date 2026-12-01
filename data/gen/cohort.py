"""Cohort statistics for the peer benchmark.

For each category, the distribution of monthly spending across all person-months, as
101 percentile values (0..100). These are aggregate public statistics: no individual
record leaves this file. Also writes the per-category clip bounds (95th percentile of a
single transaction, rounded up) that the client uses to bound any one transaction's
effect on a total.

  python3 -m gen.cohort --out ../server/cohort.json
"""
import argparse
import json
import math
import os
from collections import defaultdict

CATEGORIES = ["Entertainment", "Fees", "Food delivery", "Groceries", "Health",
              "Rent", "Shopping", "Transfers", "Travel", "Utilities"]


def quantile(sorted_vals, q):
    if not sorted_vals:
        return 0
    idx = min(len(sorted_vals) - 1, int(q * len(sorted_vals)))
    return sorted_vals[idx]


def build(txn_path: str):
    per_txn = defaultdict(list)          # category -> positive spend amounts
    rows = []
    with open(txn_path) as f:
        for line in f:
            t = json.loads(line)
            rows.append(t)
            if t["amount"] < 0 and t["category"] in CATEGORIES:
                per_txn[t["category"]].append(-t["amount"])

    clips = {c: int(math.ceil(quantile(sorted(per_txn[c]), 0.95) / 100.0) * 100) for c in CATEGORIES}

    cells = defaultdict(float)           # (person, month, category) -> clipped spend
    persons_months = set()
    for t in rows:
        pm = (t["person_id"], t["date"][:7])
        persons_months.add(pm)
        if t["amount"] < 0 and t["category"] in CATEGORIES:
            cells[pm + (t["category"],)] += min(-t["amount"], clips[t["category"]])

    percentiles = {}
    for c in CATEGORIES:
        vals = sorted(cells.get(pm + (c,), 0.0) for pm in persons_months)
        percentiles[c] = [int(round(quantile(vals, p / 100.0))) for p in range(101)]

    return {
        "categories": CATEGORIES,
        "clips": clips,
        "cohort_size": len(persons_months),
        "percentiles": percentiles,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--txns", default="out/transactions.jsonl")
    ap.add_argument("--out", default="../server/cohort.json")
    a = ap.parse_args()
    data = build(a.txns)
    os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
    with open(a.out, "w") as f:
        json.dump(data, f, separators=(",", ":"))
        f.write("\n")
    print(f"cohort: {data['cohort_size']} person-months, clips {data['clips']} -> {a.out}")


if __name__ == "__main__":
    main()
