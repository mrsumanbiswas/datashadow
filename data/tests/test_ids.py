import os
import random
import re
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from gen import ids  # noqa: E402


class IdTests(unittest.TestCase):
    def test_verhoeff_known_vector(self):
        # Standard published test vector: check digit of 236 is 3
        self.assertEqual(ids.verhoeff_check_digit("236"), "3")
        self.assertTrue(ids.verhoeff_valid("2363"))
        self.assertFalse(ids.verhoeff_valid("2364"))

    def test_luhn_known_vector(self):
        self.assertTrue(ids.luhn_valid("4539578763621486"))
        self.assertFalse(ids.luhn_valid("4539578763621487"))

    def test_generated_ids_are_valid(self):
        rng = random.Random(1)
        for _ in range(500):
            a = ids.aadhaar(rng)
            self.assertRegex(a, r"^[2-9]\d{11}$")
            self.assertTrue(ids.verhoeff_valid(a))
            c = ids.card(rng)
            self.assertEqual(len(c), 16)
            self.assertTrue(ids.luhn_valid(c))
            self.assertRegex(ids.pan(rng, "Biswas"), r"^[A-Z]{3}P[A-Z]\d{4}[A-Z]$")
            self.assertRegex(ids.mobile(rng), r"^[6-9]\d{9}$")
            self.assertRegex(ids.ifsc(rng, "HDFC"), r"^[A-Z]{4}0[A-Z0-9]{6}$")

    def test_single_digit_error_always_caught(self):
        rng = random.Random(2)
        for _ in range(200):
            a = ids.aadhaar(rng)
            i = rng.randrange(12)
            wrong = str((int(a[i]) + 1) % 10)
            self.assertFalse(ids.verhoeff_valid(a[:i] + wrong + a[i + 1:]))


if __name__ == "__main__":
    unittest.main()
