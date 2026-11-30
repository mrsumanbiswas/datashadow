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


if __name__ == "__main__":
    unittest.main()
