import json
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from gen import generate, ids  # noqa: E402


class GenerateTests(unittest.TestCase):
    def test_deterministic_for_same_seed(self):
        a = generate.build_demo(26, 3)
        b = generate.build_demo(26, 3)
        self.assertEqual(a, b)

    def test_demo_person_is_suman_biswas_with_valid_ids(self):
        d = generate.build_demo(26, 12)
        p = d["person"]
        self.assertEqual(p["full_name"], "Suman Biswas")
        self.assertTrue(ids.verhoeff_valid(p["aadhaar"]))
        self.assertTrue(ids.luhn_valid(p["card"]))
        self.assertEqual(p["dob"], "1998-03-14")

    def test_spans_point_at_the_labelled_text(self):
        people, txns = generate.build_population(26, 50, 3)
        by_id = {p["id"]: p for p in people}
        checked = 0
        for t in txns:
            for s in t["spans"]:
                text = t["narration"][s["start"]:s["end"]]
                if s["label"] == "PHONE":
                    self.assertEqual(text, by_id[t["person_id"]]["phone"])
                if s["label"] == "PAN":
                    self.assertEqual(text, by_id[t["person_id"]]["pan"])
                self.assertTrue(text)
                checked += 1
        self.assertGreater(checked, 100)

    def test_committed_demo_file_is_not_stale(self):
        path = os.path.join(os.path.dirname(__file__), "..", "..", "web", "public", "demo", "suman.json")
        with open(path) as f:
            on_disk = json.load(f)
        self.assertEqual(on_disk, json.loads(json.dumps(generate.build_demo(26, 12))))

    def test_demo_contacts_are_first_names_only(self):
        d = generate.build_demo(26, 12)
        for t in d["transactions"]:
            for s in t["spans"]:
                if s["label"] == "PERSON":
                    self.assertNotIn(" ", t["narration"][s["start"]:s["end"]].replace("LANDLORD ", "").replace("DR ", ""))



class StatementTests(unittest.TestCase):
    def test_statement_has_a_preamble_header_rows_and_footer(self):
        from gen import statement
        demo = os.path.join(os.path.dirname(__file__), "..", "..", "web", "public", "demo", "suman.json")
        s = statement.build(demo, 3)
        self.assertEqual(s["header"][0], "Date")
        self.assertGreater(len(s["rows"]), 30)
        self.assertTrue(s["footer"][-1][0].startswith("Closing balance"))
        for r in s["rows"]:
            self.assertEqual(len(r), 7)
            self.assertEqual(len(r[2]), 16)          # 16-digit reference, like a real export
            self.assertTrue((r[4] == "") != (r[5] == ""))  # exactly one of debit/credit

    def test_every_layout_has_the_same_transactions(self):
        from gen import statement
        demo = os.path.join(os.path.dirname(__file__), "..", "..", "web", "public", "demo", "suman.json")
        built = {l: statement.build(demo, 12, layout=l) for l in statement.LAYOUTS}
        self.assertEqual({len(b["rows"]) for b in built.values()}, {305})
        self.assertEqual(built["hdfc"]["header"][0], "Date")
        self.assertEqual(built["sbi"]["header"][0], "Txn Date")
        self.assertEqual(built["axis"]["header"][4], "DR/CR")
        for r in built["axis"]["rows"]:
            self.assertIn(r[4], ("DR", "CR"))
        for r in built["sbi"]["rows"]:
            self.assertTrue((r[4] == "") != (r[5] == ""))   # one of debit and credit
            self.assertRegex(r[3], r"^4\d{11}$")           # never shaped like a mobile number
        with self.assertRaises(ValueError):
            statement.build(demo, 3, layout="nope")

    def test_indian_digit_grouping(self):
        from gen import statement
        self.assertEqual(statement.inr(1234567.5), "12,34,567.50")
        self.assertEqual(statement.inr(999), "999.00")
        self.assertEqual(statement.inr(100000), "1,00,000.00")

    def test_committed_sample_is_not_stale(self):
        from gen import statement
        import csv, io
        base = os.path.join(os.path.dirname(__file__), "..", "..", "web", "public", "demo")
        s = statement.build(os.path.join(base, "suman.json"), 3)
        want = io.StringIO()
        w = csv.writer(want)
        for r in s["preamble"]: w.writerow(r)
        w.writerow(s["header"])
        for r in s["rows"]: w.writerow(r)
        for r in s["footer"]: w.writerow(r)
        with open(os.path.join(base, "hdfc_statement_nov.csv"), newline="") as f:
            self.assertEqual(f.read().replace("\r\n", "\n"), want.getvalue().replace("\r\n", "\n"))


if __name__ == "__main__":
    unittest.main()
