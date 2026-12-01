"""Reference sample for k-anonymity checks.

A public table of quasi-identifiers (birth year, PIN prefix, monthly income) for a
population, with no names or ids. A client counts how many entries share a person's
generalised combination to decide whether sharing it could single them out. In production
this would be census-style aggregate counts; the synthetic population stands in for it.

  python3 -m gen.reference --out ../server/reference.json
"""
import argparse
import json
import os


def build(people_path: str):
    with open(people_path) as f:
        people = json.load(f)
    tuples = [[int(p["dob"][:4]), p["pin"][:4], int(p["monthly_income"])] for p in people]
    return {"people": len(tuples), "tuples": tuples}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--people", default="out/people.json")
    ap.add_argument("--out", default="../server/reference.json")
    a = ap.parse_args()
    data = build(a.people)
    os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
    with open(a.out, "w") as f:
        json.dump(data, f, separators=(",", ":"))
        f.write("\n")
    print(f"reference: {data['people']} entries -> {a.out}")


if __name__ == "__main__":
    main()
