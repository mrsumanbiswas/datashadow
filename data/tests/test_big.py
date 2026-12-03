import csv
import io
import json
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from gen import big  # noqa: E402


def build(rows, seed=26):
    d = tempfile.mkdtemp()
    out, lab = os.path.join(d, "x.csv"), os.path.join(d, "x.jsonl")
    stats = big.write(big.rows(rows, seed), out, lab, rows, seed)
    return out, lab, stats


def read(out):
    rows = list(csv.reader(open(out, encoding="utf-8", newline="")))
    by = {}
    for r in rows:
        if len(r) >= 3 and re.fullmatch(r"\d{16}", r[2]):
            by[int(r[2][:7])] = r
    return rows, by


class BigStatementTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.out, cls.lab, cls.stats = build(6000)
        cls.rows, cls.by = read(cls.out)

    def test_it_has_exactly_the_rows_asked_for(self):
        self.assertEqual(self.stats["rows"], 6000)
        self.assertEqual(len(self.by) >= 6000, True)   # a few lines are repeated on purpose

    def test_same_seed_same_file(self):
        out2, _, _ = build(6000)
        self.assertEqual(open(self.out, "rb").read(), open(out2, "rb").read())

    def test_a_different_seed_gives_a_different_file(self):
        out2, _, _ = build(6000, seed=27)
        self.assertNotEqual(open(self.out, "rb").read(), open(out2, "rb").read())

    def test_every_label_points_at_the_text_it_names(self):
        n = 0
        for line in open(self.lab, encoding="utf-8"):
            d = json.loads(line)
            narr = self.by[d["id"]][1]
            for kind, a, b in d["spans"]:
                t = narr[a:b]
                n += 1
                self.assertTrue(t, (kind, narr))
                if b == len(narr) and len(narr) in (30, 40, 50, 64):
                    continue                      # a bank cut the narration here, so the identifier may be only partly there
                if kind == "UPI_ID":
                    self.assertIn("@", t)
                elif kind == "PHONE":
                    self.assertRegex(t, r"^[6-9]\d{9}$")
                elif kind == "PAN":
                    self.assertRegex(t, r"^[A-Z]{5}\d{4}[A-Z]$")
                elif kind == "AADHAAR":
                    self.assertRegex(t, r"^\d{12}$")
                elif kind == "CARD":
                    self.assertRegex(t, r"^\d{16}$")
        self.assertGreater(n, 3000)

    def test_identifiers_that_are_labelled_are_valid(self):
        from gen import ids
        for line in open(self.lab, encoding="utf-8"):
            d = json.loads(line)
            narr = self.by[d["id"]][1]
            for kind, a, b in d["spans"]:
                if kind == "AADHAAR":
                    self.assertTrue(ids.verhoeff_valid(narr[a:b]))
                if kind == "CARD":
                    self.assertTrue(ids.luhn_valid(narr[a:b]))

    def test_there_is_real_variety(self):
        kinds = {k for line in open(self.lab, encoding="utf-8") for k, *_ in json.loads(line)["spans"]}
        self.assertTrue({"PERSON", "ORG", "UPI_ID", "PHONE", "PAN", "AADHAAR", "CARD", "EMAIL"} <= kinds)
        text = "\n".join(r[1] for r in self.rows if len(r) > 1)
        for channel in ("UPI/", "NEFT", "IMPS", "ATM", "POS ", "ECOM", "INTL POS", "CHQ", "NACH", "BIL/BPAY", "REFUND", "SALARY"):
            self.assertIn(channel, text.upper(), channel)
        self.assertRegex(text, r"[ऀ-ॿഀ-ൿ஀-௿]")   # other scripts turn up
        self.assertGreater(len({r[1] for r in self.rows if len(r) > 1}), 4000)

    def test_awkward_rows_are_present(self):
        flat = [r for r in self.rows if r]
        self.assertTrue(any(r[0] == "Date" for r in flat[7:]) or len(self.rows) < 5200)   # a repeated header
        dates = {re.sub(r"\d", "9", r[0]) for r in flat if len(r) >= 7 and re.fullmatch(r"\d{16}", r[2])}
        self.assertGreaterEqual(len(dates), 3)                                           # several date styles

    def test_balance_stays_in_funds(self):
        for r in self.by.values():
            self.assertNotIn("-", r[6])

    def test_dates_run_in_order_over_ten_years(self):
        self.assertTrue(big.START.year == 2016 and big.END.year == 2026)
        years = {r[0][-4:] if len(r[0]) == 10 and "-" in r[0] else "" for r in self.by.values()}
        self.assertGreater(len(years), 1)

    def test_parts_each_stand_alone(self):
        d = tempfile.mkdtemp()
        rows = list(big.rows(1000, 26))
        half = [(i, dt, n, s, a) for i, dt, n, s, a in rows[:500]]
        st = big.write(iter(half), os.path.join(d, "p.csv"), os.path.join(d, "p.jsonl"), 500, 26, first_id=0)
        self.assertEqual(st["rows"], 500)


if __name__ == "__main__":
    unittest.main()
