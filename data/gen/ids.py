"""Generators and validators for Indian identifiers. Everything here is synthetic."""
import random
import string

# Verhoeff tables (used by Aadhaar's check digit)
_D = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
    [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
    [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
    [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
]
_P = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
    [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
    [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
]
_INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9]


def verhoeff_valid(number: str) -> bool:
    c = 0
    for i, ch in enumerate(reversed(number)):
        c = _D[c][_P[i % 8][int(ch)]]
    return c == 0


def verhoeff_check_digit(payload: str) -> str:
    c = 0
    for i, ch in enumerate(reversed(payload)):
        c = _D[c][_P[(i + 1) % 8][int(ch)]]
    return str(_INV[c])


def luhn_valid(number: str) -> bool:
    total = 0
    for i, ch in enumerate(reversed(number)):
        d = int(ch)
        if i % 2 == 1:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return total % 10 == 0


def luhn_check_digit(payload: str) -> str:
    for d in range(10):
        if luhn_valid(payload + str(d)):
            return str(d)
    raise AssertionError("unreachable")


def aadhaar(rng: random.Random) -> str:
    payload = str(rng.randint(2, 9)) + "".join(rng.choice(string.digits) for _ in range(10))
    return payload + verhoeff_check_digit(payload)


def pan(rng: random.Random, surname: str) -> str:
    letters = string.ascii_uppercase
    head = "".join(rng.choice(letters) for _ in range(3))
    return head + "P" + surname[0].upper() + "".join(rng.choice(string.digits) for _ in range(4)) + rng.choice(letters)


def mobile(rng: random.Random) -> str:
    return str(rng.randint(6, 9)) + "".join(rng.choice(string.digits) for _ in range(9))


def card(rng: random.Random) -> str:
    payload = rng.choice(["4", "5"]) + "".join(rng.choice(string.digits) for _ in range(14))
    return payload + luhn_check_digit(payload)


def ifsc(rng: random.Random, bank4: str) -> str:
    return bank4 + "0" + "".join(rng.choice(string.ascii_uppercase + string.digits) for _ in range(6))


def account_number(rng: random.Random) -> str:
    return "".join(rng.choice(string.digits) for _ in range(rng.randint(11, 14)))
