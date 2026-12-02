import os
import random
import re
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from gen import ner  # noqa: E402


def spans_of(row, cls):
    return [row["text"][m.start():m.end()] for m in re.finditer(cls + "+", row["tags"])]


class NoLeakageTests(unittest.TestCase):
    """The model is evaluated on names, employers and layouts it never trained on. These tests
    fail if that stops being true."""

    @classmethod
    def setUpClass(cls):
        cls.pools = ner.Pools()
        rng = random.Random(3)
        train_t = [t for t in ner.TEMPLATES if t.template_name not in ner.HELD_OUT_TEMPLATES]
        cls.train = ner.make(rng, cls.pools, "train", train_t, 4000) + ner.make_composed(rng, cls.pools, "train", 4000, ner.SEPS_TRAIN)
        cls.reserved_first = {n.upper() for n in ner.RESERVED_FIRST}
        cls.reserved_last = {n.upper() for n in ner.RESERVED_LAST}

    def test_pools_are_disjoint(self):
        tf, hf = set(self.pools.first["train"]), set(self.pools.first["heldout"])
        self.assertFalse(tf & hf)
        self.assertFalse(tf & ner.RESERVED_FIRST)
        self.assertFalse(hf & ner.RESERVED_FIRST)
        self.assertFalse(set(self.pools.last["train"]) & set(self.pools.last["heldout"]))
        self.assertFalse(set(self.pools.last["train"]) & ner.RESERVED_LAST)
        self.assertFalse(set(self.pools.org["train"]) & set(self.pools.org["heldout"]))
        self.assertFalse(set(self.pools.org["train"]) & ner.RESERVED_ORG)

    def test_no_reserved_or_heldout_name_in_training_names(self):
        held = {n.upper() for n in self.pools.first["heldout"]} | {n.upper() for n in self.pools.last["heldout"]}
        for row in self.train:
            for name in spans_of(row, "P"):
                for tok in name.upper().split():
                    self.assertNotIn(tok, self.reserved_first, row["text"])
                    self.assertNotIn(tok, self.reserved_last, row["text"])
                    self.assertNotIn(tok, held, row["text"])

    def test_no_reserved_employer_word_is_in_the_training_vocabulary(self):
        reserved_first_words = {o.split()[0] for o in ner.RESERVED_ORG}
        self.assertFalse(reserved_first_words & set(ner.ORG_A))

    def test_every_pool_has_enough_names_to_be_a_real_test(self):
        self.assertGreater(len(self.pools.first["heldout"]), 300)
        self.assertGreater(len(self.pools.last["heldout"]), 50)
        self.assertGreater(len(self.pools.org["heldout"]), 500)
        self.assertGreater(len(self.pools.first["train"]), 2000)

    def test_no_reserved_employer_in_training(self):
        for row in self.train:
            for org in spans_of(row, "G"):
                self.assertNotIn(org.upper(), {o.upper() for o in ner.RESERVED_ORG}, row["text"])

    def test_held_out_layouts_are_not_in_training(self):
        for row in self.train:
            self.assertNotIn(row["template"], ner.HELD_OUT_TEMPLATES)
        for row in self.train:
            if row["template"] == "composed":
                for sep in ner.SEPS_HELD:
                    self.assertNotIn(sep, row["text"], row["text"])

    def test_labels_line_up_with_the_text(self):
        for row in self.train[:2000]:
            self.assertEqual(len(row["text"]), len(row["tags"]))
            self.assertTrue(set(row["tags"]) <= set("OPG"))

    def test_merchants_and_titles_are_never_labelled(self):
        for row in self.train:
            for name in spans_of(row, "P"):
                self.assertNotIn(name.upper().split()[0], {"DR", "MR", "MRS", "MS", "SMT", "SHRI", "LANDLORD"}, row["text"])
            for org in spans_of(row, "G"):
                for m in ner.MERCHANTS:
                    self.assertNotEqual(org.upper(), m)

    def test_ordinary_word_pools_are_disjoint_and_big_enough(self):
        self.assertFalse(set(ner.NEG_TRAIN) & set(ner.NEG_HELD))
        self.assertGreater(len(ner.NEG_TRAIN), 400)
        self.assertGreater(len(ner.NEG_HELD), 80)

    def test_no_held_out_ordinary_word_appears_in_training(self):
        held = set(ner.NEG_HELD)
        for row in self.train:
            for tok in re.findall(r"[A-Za-z]+", row["text"]):
                self.assertNotIn(tok.upper(), held, row["text"])

    def test_no_ordinary_word_is_ever_labelled_a_name(self):
        for row in self.train:
            for name in spans_of(row, "P"):
                for tok in name.upper().split():
                    self.assertNotIn(tok, set(ner.NEG_ALL), row["text"])

    def test_company_shaped_names_are_labelled_only_with_a_salary_cue(self):
        cues = set(w for c in ner.CUE_PAY for w in c.split())
        for row in self.train:
            if "G" in row["tags"]:
                self.assertTrue(cues & set(re.findall(r"[A-Z]+", row["text"].upper())), row["text"])

    def test_generation_is_deterministic(self):
        a = ner.make_composed(random.Random(9), self.pools, "train", 50, ner.SEPS_TRAIN)
        b = ner.make_composed(random.Random(9), self.pools, "train", 50, ner.SEPS_TRAIN)
        self.assertEqual(a, b)


class HardNegativeSwitchTests(unittest.TestCase):
    """The ordinary-word negatives are an experiment that was not shipped. They must be off by
    default, and when on they must keep every held-out word out of training."""

    def test_off_by_default(self):
        self.assertFalse(ner.HARD_NEGATIVES)
        rows = ner.make_composed(random.Random(5), ner.Pools(), "train", 3000, ner.SEPS_TRAIN)
        vocab_only = set(ner.NEG_ALL) - ner._FIXED
        words = {w.upper() for r in rows for w in re.findall(r"[A-Za-z]+", r["text"])}
        self.assertFalse(words & vocab_only)

    def test_on_uses_only_training_words(self):
        ner.HARD_NEGATIVES = True
        try:
            rows = ner.make_composed(random.Random(5), ner.Pools(), "train", 3000, ner.SEPS_TRAIN)
        finally:
            ner.HARD_NEGATIVES = False
        words = {w.upper() for r in rows for w in re.findall(r"[A-Za-z]+", r["text"])}
        self.assertTrue(words & set(ner.NEG_TRAIN))
        self.assertFalse(words & set(ner.NEG_HELD))


if __name__ == "__main__":
    unittest.main()
