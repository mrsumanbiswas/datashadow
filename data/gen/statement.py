"""Writes a realistic bank statement CSV (HDFC-style layout) from the demo vault.

Real exports have a preamble before the header, Indian digit grouping, separate
withdrawal and deposit columns, 16-digit reference numbers, and footer lines. The file is
synthetic. It exists so the import has something realistic to read.

  python3 -m gen.statement --demo ../web/public/demo/suman.json \
      --out ../web/public/demo/hdfc_statement_nov.csv --months 3
"""
import argparse
import csv
import json
import os
import random
from datetime import date


def inr(v: float) -> str:
    """1234567.5 -> 12,34,567.50"""
    s = f"{abs(v):.2f}"
    whole, frac = s.split(".")
    if len(whole) > 3:
        head, tail = whole[:-3], whole[-3:]
        parts = []
        while len(head) > 2:
            parts.insert(0, head[-2:])
            head = head[:-2]
        if head:
            parts.insert(0, head)
        whole = ",".join(parts) + "," + tail
    return f"{whole}.{frac}"


def build(demo_path: str, months: int, seed: int = 26):
    rng = random.Random(seed)
    with open(demo_path) as f:
        demo = json.load(f)
    txns = sorted(demo["transactions"], key=lambda t: (t["date"], t["id"]))
    wanted = sorted({t["date"][:7] for t in txns})[-months:]
    txns = [t for t in txns if t["date"][:7] in wanted]

    first, last = txns[0]["date"], txns[-1]["date"]
    d1, d2 = date.fromisoformat(first), date.fromisoformat(last)
    opening = 100000.00
    bal = opening
    rows = []
    for t in txns:
        d = date.fromisoformat(t["date"])
        dd = d.strftime("%d/%m/%y")
        ref = f"{rng.randint(0, 10**16 - 1):016d}"
        amt = round(t["amount"], 2)
        bal = round(bal + amt, 2)
        rows.append([dd, t["narration"], ref, dd,
                     inr(-amt) if amt < 0 else "", inr(amt) if amt > 0 else "", inr(bal)])
    return {
        "preamble": [
            ["Account Branch : KOCHI MAIN BRANCH"],
            [f"Statement of account for {d1.strftime('%d/%m/%Y')} to {d2.strftime('%d/%m/%Y')}"],
            ["Currency : INR"],
            [],
        ],
        "header": ["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"],
        "rows": rows,
        "footer": [
            [],
            ["Opening balance", "", "", "", "", "", inr(opening)],
            [f"Closing balance as on {d2.strftime('%d/%m/%Y')}", "", "", "", "", "", inr(bal)],
        ],
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--demo", default="../web/public/demo/suman.json")
    ap.add_argument("--out", default="../web/public/demo/hdfc_statement_nov.csv")
    ap.add_argument("--months", type=int, default=3)
    a = ap.parse_args()
    s = build(a.demo, a.months)
    os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
    with open(a.out, "w", newline="") as f:
        w = csv.writer(f)
        for r in s["preamble"]:
            w.writerow(r)
        w.writerow(s["header"])
        for r in s["rows"]:
            w.writerow(r)
        for r in s["footer"]:
            w.writerow(r)
    print(f"statement: {len(s['rows'])} transactions -> {a.out}")


if __name__ == "__main__":
    main()
