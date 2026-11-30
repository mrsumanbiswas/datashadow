"""Seeded synthetic data generator: people, bank/UPI transactions, and PII span labels.

Usage (from the data/ folder):
  python3 -m gen.generate --out out --people 2000 --months 3 --seed 26 \
      --demo-out ../web/public/demo/suman.json

All identifiers are synthetic. Narrations carry exact character spans for every
sensitive substring, which later feeds detector training and leakage checks.
"""
import argparse
import calendar
import json
import os
import random
from datetime import date

from . import ids
from .lexicon import (BANKS, CITIES, EMPLOYERS, ENTERTAINMENT, FIRST_NAMES, FOOD_DELIVERY,
                      GROCERIES, PHARMACY, SHOPPING, SURNAMES, TELCOS, TRAVEL)

DEMO_NAME = ("Suman", "Biswas")
DEMO_CONTACTS = ["Arjun", "Priya", "Rohan", "Neha", "Kabir"]  # first names only, by choice
DEMO_DOCTOR = "Meera"


def _slug(s: str) -> str:
    return "".join(c for c in s.lower() if c.isalnum())


def make_person(rng: random.Random, pid: str, first: str, last: str) -> dict:
    handle, ifsc_prefix, bank_name = rng.choice(BANKS)
    city, state, pin_prefix = rng.choice(CITIES)
    year = rng.randint(1975, 2006)
    dob = date(year, rng.randint(1, 12), rng.randint(1, 28))
    return {
        "id": pid,
        "full_name": f"{first} {last}",
        "first_name": first,
        "last_name": last,
        "dob": dob.isoformat(),
        "phone": ids.mobile(rng),
        "email": f"{_slug(first)}.{_slug(last)}{rng.randint(1, 99)}@example.com",
        "aadhaar": ids.aadhaar(rng),
        "pan": ids.pan(rng, last),
        "upi": f"{_slug(first)}.{_slug(last)[:1]}@{handle}",
        "card": ids.card(rng),
        "city": city,
        "state": state,
        "pin": pin_prefix + "".join(str(rng.randint(0, 9)) for _ in range(3)),
        "employer": rng.choice(EMPLOYERS),
        "monthly_income": rng.randrange(25000, 180000, 500),
        "bank": bank_name,
        "ifsc": ids.ifsc(rng, ifsc_prefix),
        "account_number": ids.account_number(rng),
    }


def _ref(rng: random.Random) -> str:
    return str(rng.randint(10**8, 10**9 - 1))


class Narration:
    """Builds a narration string while recording (start, end, label) spans."""

    def __init__(self):
        self.text = ""
        self.spans = []

    def add(self, s: str, label: str | None = None) -> "Narration":
        if label:
            self.spans.append({"start": len(self.text), "end": len(self.text) + len(s), "label": label})
        self.text += s
        return self


def _upi_for(name: str, rng: random.Random) -> str:
    return f"{_slug(name)}@{rng.choice(BANKS)[0]}"


def make_txn(rng, person, contacts, doctor, year, month, kind, n):
    day = rng.randint(1, calendar.monthrange(year, month)[1])
    nar = Narration()
    amount = 0.0
    category = ""
    channel = "UPI"
    if kind == "salary":
        day, category, channel, amount = rng.randint(1, 3), "Income", "NEFT", float(person["monthly_income"])
        nar.add(f"NEFT {person['employer']} SALARY")
    elif kind == "rent":
        day, category, channel = rng.randint(1, 5), "Rent", "NEFT"
        amount = -round(person["monthly_income"] * 0.3 / 500) * 500.0
        nar.add("NEFT/").add("LANDLORD " + rng.choice(contacts).upper(), "PERSON").add(f"/RENT {calendar.month_abbr[month].upper()}")
    elif kind == "p2p":
        name = rng.choice(contacts)
        category, amount = "Transfers", -float(rng.choice([200, 300, 500, 800, 1000, 1500, 2400, 3000, 5000]))
        nar.add("UPI/").add(name.upper(), "PERSON").add("/").add(_upi_for(name, rng), "UPI_ID").add(f"/{_ref(rng)}")
    elif kind == "food":
        m = rng.choice(FOOD_DELIVERY)
        category, amount = "Food delivery", -round(rng.uniform(180, 780), 2)
        nar.add(f"{m} ORDER {rng.randint(1000, 9999)}")
    elif kind == "grocery":
        category, amount = "Groceries", -round(rng.uniform(250, 2800), 2)
        nar.add(f"{rng.choice(GROCERIES)} ORDER {rng.randint(1000, 9999)}")
    elif kind == "travel":
        category, amount = "Travel", -round(rng.uniform(120, 3600), 2)
        nar.add(f"{rng.choice(TRAVEL)} {rng.randint(100, 999)}")
    elif kind == "utility":
        category, amount = "Utilities", -round(rng.uniform(199, 1499), 2)
        nar.add(rng.choice(TELCOS) + " ").add(person["phone"], "PHONE").add(" BILL")
    elif kind == "health":
        category, amount, channel = "Health", -round(rng.uniform(300, 2200), 2), "UPI"
        if rng.random() < 0.5:
            nar.add("DR ").add(doctor.upper(), "PERSON").add(" CLINIC")
        else:
            nar.add(rng.choice(PHARMACY))
    elif kind == "shopping":
        category, amount = "Shopping", -round(rng.uniform(299, 6500), 2)
        nar.add(f"{rng.choice(SHOPPING)} {rng.randint(1000, 9999)}")
    elif kind == "entertainment":
        category, amount = "Entertainment", -round(rng.uniform(99, 899), 2)
        nar.add(rng.choice(ENTERTAINMENT))
    elif kind == "kyc":
        category, amount, channel = "Fees", -round(rng.choice([0.0, 11.8, 23.6]), 2), "IMPS"
        nar.add("PAN ").add(person["pan"], "PAN").add(" KYC UPDT")
    else:
        raise ValueError(kind)
    return {
        "id": f"{person['id']}-{year}{month:02d}-{n:03d}",
        "person_id": person["id"],
        "date": date(year, month, day).isoformat(),
        "amount": amount,
        "category": category,
        "channel": channel,
        "narration": nar.text,
        "spans": nar.spans,
    }


KIND_WEIGHTS = [("p2p", 5), ("food", 6), ("grocery", 5), ("travel", 3), ("utility", 1), ("health", 2),
                ("shopping", 3), ("entertainment", 2), ("kyc", 0.25)]


def person_txns(rng, person, contacts, doctor, months, end_year, end_month):
    out, n = [], 0
    y, m = end_year, end_month
    periods = []
    for _ in range(months):
        periods.append((y, m))
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    for y, m in reversed(periods):
        kinds = ["salary", "rent"]
        kinds += rng.choices([k for k, _ in KIND_WEIGHTS], [w for _, w in KIND_WEIGHTS], k=rng.randint(16, 28))
        for kind in kinds:
            out.append(make_txn(rng, person, contacts, doctor, y, m, kind, n))
            n += 1
    out.sort(key=lambda t: (t["date"], t["id"]))
    return out


def build_demo(seed: int, months: int):
    rng = random.Random(seed * 1000 + 1)
    person = make_person(rng, "p-demo", *DEMO_NAME)
    person.update({"city": "Kochi", "state": "Kerala", "pin": "682030", "monthly_income": 78500,
                   "employer": EMPLOYERS[0], "dob": "1998-03-14"})
    txns = person_txns(rng, person, DEMO_CONTACTS, DEMO_DOCTOR, months, 2026, 11)
    return {"person": person, "transactions": txns}


def build_population(seed: int, people: int, months: int):
    rng = random.Random(seed)
    pops, txns = [], []
    for i in range(people):
        first, last = rng.choice(FIRST_NAMES), rng.choice(SURNAMES)
        p = make_person(rng, f"p{i:05d}", first, last)
        contacts = [f"{rng.choice(FIRST_NAMES)} {rng.choice(SURNAMES)}" for _ in range(rng.randint(4, 8))]
        doctor = f"{rng.choice(FIRST_NAMES)} {rng.choice(SURNAMES)}"
        pops.append(p)
        txns.extend(person_txns(rng, p, contacts, doctor, months, 2026, 11))
    return pops, txns


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="out")
    ap.add_argument("--people", type=int, default=2000)
    ap.add_argument("--months", type=int, default=3)
    ap.add_argument("--seed", type=int, default=26)
    ap.add_argument("--demo-out", default=None)
    ap.add_argument("--demo-months", type=int, default=12)
    a = ap.parse_args()

    os.makedirs(a.out, exist_ok=True)
    people, txns = build_population(a.seed, a.people, a.months)
    with open(os.path.join(a.out, "people.json"), "w") as f:
        json.dump(people, f, indent=1, ensure_ascii=False)
    with open(os.path.join(a.out, "transactions.jsonl"), "w") as f:
        for t in txns:
            f.write(json.dumps(t, ensure_ascii=False) + "\n")
    print(f"population: {len(people)} people, {len(txns)} transactions -> {a.out}/")

    if a.demo_out:
        demo = build_demo(a.seed, a.demo_months)
        os.makedirs(os.path.dirname(a.demo_out) or ".", exist_ok=True)
        with open(a.demo_out, "w") as f:
            json.dump(demo, f, indent=1, ensure_ascii=False)
        print(f"demo: {demo['person']['full_name']}, {len(demo['transactions'])} transactions -> {a.demo_out}")


if __name__ == "__main__":
    main()
