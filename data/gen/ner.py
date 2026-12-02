"""Training data for the on-device name and employer tagger.

Each example is a bank narration with one tag per character: O (nothing sensitive),
P (a person's name), G (an organisation that is an employer). Merchants are O on purpose.

The split is what makes the evaluation honest:
  * names and employers used by the main data generator are reserved for testing and never
    appear in training;
  * invented names are split by hash, so some are never seen in training;
  * a few narration formats are held out entirely.

  python3 -m gen.ner --out out/ner
"""
import argparse
import json
import os
import random
import re
import zlib

from . import lexicon

# --------------------------------------------------------------------- name pools

def _load_gazetteer():
    here = os.path.dirname(__file__)
    src = open(os.path.join(here, "..", "..", "shared", "gazetteer.ts")).read()
    block = re.search(r"const NAMES = `(.*?)`", src, re.S).group(1)
    return sorted(set(block.split()))


RESERVED_FIRST = {n.upper() for n in lexicon.FIRST_NAMES}
RESERVED_LAST = {n.upper() for n in lexicon.SURNAMES}
RESERVED_ORG = set(lexicon.EMPLOYERS)

SYL = ["KA", "RI", "SHA", "MA", "NI", "PRA", "VI", "DE", "TA", "AN", "SU", "HA", "LA", "NA", "JA", "BA", "GI",
       "RO", "AR", "IN", "KE", "MO", "PU", "SA", "TE", "VA", "YA", "DI", "FA", "ZA", "ME", "RA", "SI", "LI", "BHA", "DHA", "GA", "CHA"]
END = ["", "", "N", "L", "SH", "TH", "YA", "NI", "A", "I", "V", "K", "ESH", "ITA", "AN", "AM", "ALI", "ENDRA"]
LAST_SYL = ["SHARM", "VERM", "GUPT", "KUMAR", "REDDY", "NAIR", "MENON", "PILLAI", "IYER", "BHAT", "SHETTY", "KULKARN", "DESHPAND", "MAHAJAN",
            "CHAUDHAR", "TIWAR", "DUBE", "MISHR", "SRIVASTAV", "AGARWAL", "BANSAL", "JAIN", "KHANNA", "SETHI", "ARORA", "BEDI", "GILL", "SANDHU",
            "THAKUR", "RANA", "NEGI", "BISHT", "PANDA", "MOHANT", "SAHOO", "BARUAH", "HAZARIKA", "LAHIRI", "SARKAR", "MAJUMDAR"]
LAST_END = ["A", "I", "Y", "AN", "ER", "AL", "E", "KAR", "ANI", "WAL", "JEE", "IAH", "SWAMY"]


def _synth_first(rng, n):
    out = set()
    while len(out) < n:
        w = "".join(rng.choice(SYL) for _ in range(rng.choice([2, 2, 3]))) + rng.choice(END)
        if 4 <= len(w) <= 11 and w not in RESERVED_FIRST:
            out.add(w)
    return sorted(out)


def _synth_last(rng, n):
    out = set()
    while len(out) < n:
        w = rng.choice(LAST_SYL) + rng.choice(LAST_END)
        if 4 <= len(w) <= 12 and w not in RESERVED_LAST:
            out.add(w)
    return sorted(out)


_ORG_A_ALL = ["ASTRA", "BLUEPINE", "CEDARWAY", "DELTAWAVE", "EMBERLY", "FOXGLOVE", "GREYSTONE", "HAZELBROOK", "IRONLEAF", "JUNIPER", "KINGFISHER",
         "LUMEN", "MAPLECREST", "NORTHBAY", "OAKRIDGE", "PINNACLE", "QUARTZ", "REDWOOD", "SILVERLINE", "TIDEWATER", "UMBRA", "VERTEX",
         "WILLOW", "XENON", "YARROW", "ZENITH", "AURORA", "BRIGHTON", "COBALT", "DRIFTWOOD", "EVERGREEN", "FALCONRY", "GOLDEN", "HORIZON",
         "INDIGO", "JADE", "KESTRAL", "LAGOON", "MERIDIAN", "NEBULA", "OPAL", "PRAIRIE", "QUILL", "RIVERBEND", "SABLE", "TERRAIN", "ULTRA",
         "VANTAGE", "WINDMILL", "ZEPHYR", "ARBOR", "BEACON", "CRESCENT", "DAWN", "ECHO", "FJORD", "GLACIER", "HARBOUR", "IVORY", "JUBILEE"]
# The first word of every employer the main generator uses is reserved for testing, so it is
# not part of the training vocabulary either.
ORG_A = [w for w in _ORG_A_ALL if w not in {o.split()[0] for o in lexicon.EMPLOYERS} and w != "KESTRAL"]
ORG_B = ["LABS", "SYSTEMS", "SOFTWARE", "ANALYTICS", "DIGITAL", "FINSERV", "INFOTECH", "LOGISTICS", "MOTORS", "FOODS", "PHARMA", "TEXTILES",
         "CONSULTING", "NETWORKS", "ROBOTICS", "MEDIA", "ENERGY", "REALTY", "CAPITAL", "SERVICES", "INDUSTRIES", "VENTURES", "DESIGN", "CLOUD"]
ORG_C = ["PVT LTD", "LTD", "LLP", "PRIVATE LIMITED", "INDIA PVT LTD", "TECHNOLOGIES", "SOLUTIONS", "AND CO", "INC", ""]

MERCHANTS = ["ZOMATO", "SWIGGY", "AMAZON PAY", "FLIPKART", "MYNTRA", "AJIO", "BIGBASKET", "BLINKIT", "ZEPTO", "DMART", "NETFLIX", "SPOTIFY",
             "BOOKMYSHOW", "HOTSTAR", "IRCTC", "UBER", "OLA", "REDBUS", "INDIGO AIRLINES", "APOLLO PHARMACY", "MEDPLUS", "AIRTEL", "JIO", "VI",
             "RELIANCE FRESH", "STARBUCKS", "MCDONALDS", "DOMINOS", "DECATHLON", "IKEA", "PAYTM", "PHONEPE", "GPAY", "LIC", "HDFC LIFE", "BAJAJ FINSERV"]
CITIES = ["KOCHI", "KOLKATA", "MUMBAI", "PUNE", "DELHI", "BENGALURU", "CHENNAI", "HYDERABAD", "AHMEDABAD", "JAIPUR", "LUCKNOW", "BHOPAL", "GUWAHATI", "KOTTAYAM"]
NOTES = ["RENT", "PAYMENT", "GROCERY", "DINNER", "LOAN", "FOOD", "TRIP", "GIFT", "BIRTHDAY", "SPLIT", "BILL", "FEES", "BOOKS", "MOVIE", "TAXI",
         "LUNCH", "TICKETS", "REFUND", "ADVANCE", "DEPOSIT", "MAY", "SUNDAY", "APRIL", "MARCH", "AUGUST", "JUNE", "DEV", "RAMP", "SIGN", "SUN"]
MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
BANKS = ["HDFC", "ICICI", "SBI", "AXIS", "KOTAK", "YES", "PNB", "BOB", "CANARA", "IDFC"]
TITLES = ["DR", "MR", "MRS", "MS", "SMT", "SHRI"]
HANDLES = ["okhdfcbank", "okicici", "oksbi", "okaxis", "ybl", "paytm", "ibl", "axl", "apl"]


def _h(s):
    return zlib.crc32(s.encode()) % 100


def _vocab_words():
    """Ordinary banking, place and brand words, read from shared/vocab.ts so the filter and the
    training negatives come from one list."""
    src = open(os.path.join(os.path.dirname(__file__), "..", "..", "shared", "vocab.ts")).read()
    words = set()
    for name in ("COMMON", "PLACES", "BRANDS"):
        m = re.search(name + r" = words\(`(.*?)`\)", src, re.S)
        words |= set(m.group(1).split())
    names = RESERVED_FIRST | RESERVED_LAST | {n.upper() for n in _load_gazetteer()}
    return sorted(w for w in words if w not in names and len(w) >= 3)


NEG_ALL = _vocab_words()
# Hard negatives (ordinary words and company-shaped merchants in name positions) were tried to
# cut false alarms. They made the raw network quieter but also made it miss real names, so the
# shipped model is trained without them. Off by default; `--hard-negatives` turns them on.
HARD_NEGATIVES = False
SUFFIXES = ["PVT LTD", "LTD", "LIMITED", "INDIA", "SERVICES", "TECHNOLOGIES", "PRIVATE LIMITED", "AND CO", ""]


class Pools:
    """Name and employer pools for training, held-out testing, and reserved testing. They are
    disjoint by construction: a name that could land in two of them is dropped from the
    smaller role, so a held-out name can never also be a training name."""

    def __init__(self, seed=1):
        rng = random.Random(seed)
        gaz = set(_load_gazetteer())
        real_first = gaz - RESERVED_FIRST
        synth = set(_synth_first(rng, 2400))
        held_first = {n for n in synth if _h(n) < 20} - gaz - RESERVED_FIRST
        train_first = (real_first | {n for n in synth if _h(n) >= 20}) - held_first - RESERVED_FIRST
        self.first = {"train": sorted(train_first), "heldout": sorted(held_first), "reserved": sorted(RESERVED_FIRST)}

        slast = set(_synth_last(rng, 400))
        held_last = {n for n in slast if _h(n) < 20} - RESERVED_LAST
        train_last = {n for n in slast if _h(n) >= 20} - held_last - RESERVED_LAST
        self.last = {"train": sorted(train_last), "heldout": sorted(held_last), "reserved": sorted(RESERVED_LAST)}

        orgs = {f"{a} {b} {c}".strip() for a in ORG_A for b in ORG_B for c in ORG_C} - RESERVED_ORG
        held_org = {o for o in orgs if _h(o) < 20}
        self.org = {"train": sorted(orgs - held_org), "heldout": sorted(held_org), "reserved": sorted(RESERVED_ORG)}


# -------------------------------------------------------------------- templates
# A template returns pieces: (text, cls) with cls in O, P, G.

def ref(rng, n):
    return "".join(rng.choice("0123456789") for _ in range(n))


def vpa(rng, name):
    return f"{name.lower().replace(' ', '.')}@{rng.choice(HANDLES)}"


def person(rng, pools, split, forms=("first", "full", "full", "first")):
    f = rng.choice(pools.first[split])
    form = rng.choice(forms)
    if form == "first":
        return f
    return f"{f} {rng.choice(pools.last[split])}"


def T(name):
    def deco(fn):
        fn.template_name = name
        return fn
    return deco


@T("upi_slash")
def t_upi_slash(r, p, s):
    n = person(r, p, s); return [("UPI/", "O"), (n, "P"), ("/" + vpa(r, n) + "/" + ref(r, 9), "O")]

@T("upi_dash")
def t_upi_dash(r, p, s):
    n = person(r, p, s); return [("UPI-", "O"), (n, "P"), ("-" + vpa(r, n).upper() + f"-{r.choice(BANKS)}0{ref(r, 6)}-{ref(r, 12)}-{r.choice(NOTES)}", "O")]

@T("neft_slash")
def t_neft_slash(r, p, s):
    return [("NEFT/", "O"), (person(r, p, s), "P"), (f"/{r.choice(NOTES)} {ref(r, 4)}", "O")]

@T("imps")
def t_imps(r, p, s):
    return [(f"IMPS-{ref(r, 12)}-", "O"), (person(r, p, s), "P"), (f"-{r.choice(BANKS)}-{r.choice(NOTES)}", "O")]

@T("transfer_from")
def t_transfer_from(r, p, s):
    return [(f"TRANSFER FROM {ref(r, 13)} ", "O"), (person(r, p, s), "P")]

@T("neft_salary")
def t_neft_salary(r, p, s):
    return [("NEFT ", "O"), (r.choice(p.org[s]), "G"), (" SALARY", "O")]

@T("salary_month")
def t_salary_month(r, p, s):
    return [("SALARY ", "O"), (r.choice(p.org[s]), "G"), (f" {r.choice(MONTHS)}", "O")]

@T("neft_n_salary")
def t_neft_n_salary(r, p, s):
    return [(f"NEFT-N{ref(r, 9)}-", "O"), (r.choice(p.org[s]), "G"), ("-SALARY", "O")]

@T("dr_clinic")
def t_dr_clinic(r, p, s):
    return [("DR ", "O"), (person(r, p, s, ("first", "first", "full")), "P"), (" CLINIC", "O")]

@T("title_rent")
def t_title_rent(r, p, s):
    return [(f"{r.choice(TITLES)} ", "O"), (person(r, p, s), "P"), (f" RENT {r.choice(MONTHS)}", "O")]

@T("landlord")
def t_landlord(r, p, s):
    return [("NEFT/LANDLORD ", "O"), (person(r, p, s, ("first", "full")), "P"), (f"/RENT {r.choice(MONTHS)}", "O")]

@T("payroll")
def t_payroll(r, p, s):
    return [("PAYROLL ", "O"), (r.choice(p.org[s]), "G"), (f" {r.choice(MONTHS)} {ref(r, 4)}", "O")]

@T("credit_salary")
def t_credit_salary(r, p, s):
    return [("CREDIT ", "O"), (r.choice(p.org[s]), "G"), (f" SALARY {ref(r, 6)}", "O")]

@T("fund_transfer_to")
def t_fund_transfer_to(r, p, s):
    return [("FUND TRANSFER TO ", "O"), (person(r, p, s), "P"), (f" {r.choice(BANKS)} {ref(r, 6)}", "O")]

@T("name_paid_for")
def t_name_paid_for(r, p, s):
    return [(person(r, p, s), "P"), (f" PAID FOR {r.choice(NOTES)}", "O")]

@T("mobile_transfer")
def t_mobile_transfer(r, p, s):
    return [("MOBILE TRANSFER ", "O"), (person(r, p, s, ("first", "full")), "P"), (f" {ref(r, 8)}", "O")]

@T("chq_deposit")
def t_chq_deposit(r, p, s):
    return [(f"CHQ DEPOSIT {ref(r, 6)} ", "O"), (person(r, p, s), "P")]

@T("upi_note")
def t_upi_note(r, p, s):
    n = person(r, p, s, ("first",)); return [("UPI/", "O"), (n, "P"), (f"/{vpa(r, n)}/{ref(r, 9)}/{r.choice(NOTES)}", "O")]

# Narrations with nothing sensitive: the model must leave merchants alone.
@T("merchant_order")
def t_merchant_order(r, p, s):
    return [(f"{r.choice(MERCHANTS)} ORDER {ref(r, 4)}", "O")]

@T("atm")
def t_atm(r, p, s):
    return [(f"ATM WDL {r.choice(CITIES)} {ref(r, 4)}", "O")]

@T("pos")
def t_pos(r, p, s):
    return [(f"POS {r.choice(MERCHANTS)} {r.choice(CITIES)}", "O")]

@T("bill")
def t_bill(r, p, s):
    return [(f"BIL/ONL/{ref(r, 12)}/{r.choice(MERCHANTS)} {r.choice('6789')}{ref(r, 9)}", "O")]

@T("emi")
def t_emi(r, p, s):
    return [(f"EMI {r.choice(MERCHANTS)} LOAN {ref(r, 7)} {r.choice(NOTES)}", "O")]

@T("upi_merchant")
def t_upi_merchant(r, p, s):
    m = r.choice(MERCHANTS); return [(f"UPI/{m}/{m.lower().replace(' ', '')}@{r.choice(HANDLES)}/{ref(r, 9)}", "O")]


# --------------------------------------------------------------- random composition
# Fixed templates let a model memorise layouts. These narrations are put together from
# fields in random order with random separators, so position tells it nothing and it has to
# learn what a name looks like and which words are only ordinary words.

LEAD = ["NEFT", "IMPS", "UPI", "RTGS", "FUND TRANSFER", "TRANSFER", "MOBILE TRANSFER", "ACH", "BIL", "INB", "TPT", "CHQ", "NACH"]
CUE_PAY = ["SALARY", "PAYROLL", "WAGES", "STIPEND", "SAL CREDIT", "SALARY CREDIT"]
CUE_NAME = ["TO", "FROM", "BY", "PAID TO", "RECEIVED FROM", "LANDLORD", "TENANT", "FRIEND", "CLINIC", "DR", "MR", "MRS", "MS", "SMT", "SHRI"]
EXTRA_O = ["CLINIC", "RENT", "SALARY", "NOV", "SEP", "OCT", "SUNDAY", "BRUNCH", "DINNER", "PAYMENT", "TRANSFER", "REFUND", "ORDER", "CREDIT",
           "DEBIT", "BILL", "FEES", "LOAN", "EMI", "SIP", "MAY", "LTD", "PVT", "CAPITAL", "SYSTEMS", "TRADERS", "ONLINE", "MOBILE"]
# About a fifth of the ordinary words are never used in training, so the tests can check that
# the model has learned "ordinary word" and not a list of the ones it saw. A word that any fixed
# list above uses in training can never be held out.
_FIXED = {t for lst in (MERCHANTS, CITIES, NOTES, MONTHS, BANKS, TITLES, LEAD, CUE_PAY, CUE_NAME, EXTRA_O, ORG_A, ORG_B, ORG_C, SUFFIXES) for x in lst for t in x.upper().split()}
NEG_TRAIN = [w for w in NEG_ALL if _h(w) < 80 or w in _FIXED]
NEG_HELD = [w for w in NEG_ALL if _h(w) >= 80 and w not in _FIXED]
SEPS_TRAIN = ["/", "-", " ", "*", "/", "-", " "]
SEPS_HELD = [":", "|", "~"]


def _field(r, p, s, kind):
    if kind == "ref":
        return (ref(r, r.choice([6, 8, 9, 10, 12, 13, 16])), "O")
    if kind == "bank":
        return (r.choice(BANKS) + r.choice(["", "", "0" + ref(r, 6)]), "O")
    if kind == "vpa":
        return (f"{r.choice(['x', 'rk', 'm.s', 'pay', 'su'])}{ref(r, r.choice([0, 2]))}@{r.choice(HANDLES)}", "O")
    if kind == "note":
        return (r.choice(NOTES + EXTRA_O), "O")
    if kind == "merchant":
        return (r.choice(MERCHANTS), "O")
    if kind == "city":
        return (r.choice(CITIES), "O")
    if kind in ("vocab", "brandco"):
        pool = NEG_TRAIN if s == "train" else NEG_HELD
        if kind == "vocab":
            return (" ".join(r.sample(pool, r.randint(1, 3))), "O")
        return ((r.choice(pool) + " " + r.choice(SUFFIXES)).strip(), "O")
    if kind == "orgdecoy":
        # A company-shaped name on a line that is not a salary line: a merchant, not an employer.
        return ((r.choice(p.org[s]) + " " + r.choice(SUFFIXES)).strip(), "O")
    if kind == "month":
        return (r.choice(MONTHS), "O")
    raise ValueError(kind)


def compose(r, p, s, seps, with_name=None, with_org=None):
    """Random layout. A name or an employer appears with some probability, anywhere."""
    sep = r.choice(seps)
    parts = [(r.choice(LEAD), "O")]
    kinds = r.sample(["ref", "bank", "vpa", "note", "merchant", "city", "month", "note", "ref"] + (["vocab", "brandco"] if HARD_NEGATIVES else []), r.randint(1, 4))
    has_name = r.random() < (0.62 if HARD_NEGATIVES else 0.55) if with_name is None else with_name
    has_org = (not has_name) and (r.random() < 0.55 if with_org is None else with_org)
    body = [_field(r, p, s, k) for k in kinds]
    if has_name:
        cue = r.choice(CUE_NAME + [""] * 4)
        name = person(r, p, s)
        if r.random() < 0.15:                       # a title or relation word right before the name
            body.insert(r.randint(0, len(body)), (r.choice(["DR", "MR", "MRS", "SMT", "SHRI", "LANDLORD"]), "O"))
        pos = r.randint(0, len(body))
        if cue:
            body.insert(pos, (cue, "O")); pos += 1
        body.insert(pos, (name, "P"))
    if has_org:
        org = r.choice(p.org[s])
        pos = r.randint(0, len(body))
        body.insert(pos, (org, "G"))
        cue = r.choice(CUE_PAY)
        body.insert(r.choice([pos, pos + 1]) if r.random() < 0.5 else min(pos + 1, len(body)), (cue, "O"))
    if HARD_NEGATIVES and not has_org and r.random() < 0.1:
        body.insert(r.randint(0, len(body)), _field(r, p, s, "orgdecoy"))
    parts.extend(body)
    out = []
    for i, (t, c) in enumerate(parts):
        out.append((t, c))
        if i < len(parts) - 1:
            out.append((sep, "O"))
    return out


def make_composed(rng, pools, name_split, n, seps):
    rows = []
    for _ in range(n):
        rows.append({**render(compose(rng, pools, name_split, seps), rng), "template": "composed"})
    return rows


TEMPLATES = [v for k, v in sorted(globals().items()) if k.startswith("t_") and hasattr(v, "template_name")]
HELD_OUT_TEMPLATES = {"imps", "neft_n_salary", "fund_transfer_to", "credit_salary"}


def render(pieces, rng):
    mode = rng.choices(["upper", "lower", "title"], [0.72, 0.1, 0.18])[0]
    text, tags = "", ""
    for s, cls in pieces:
        if mode == "upper":
            t = s.upper()
        elif mode == "lower":
            t = s.lower()
        else:
            t = s.title() if cls != "O" else s.upper()
        text += t
        tags += cls * len(t)
    return {"text": text, "tags": tags}


def make(rng, pools, name_split, templates, n):
    out = []
    for _ in range(n):
        tpl = rng.choice(templates)
        out.append({**render(tpl(rng, pools, name_split), rng), "template": tpl.template_name})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="out/ner")
    ap.add_argument("--train", type=int, default=160000)
    ap.add_argument("--eval", type=int, default=8000)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--hard-negatives", action="store_true", help="add ordinary-word negatives (tried, not shipped)")
    a = ap.parse_args()
    global HARD_NEGATIVES
    HARD_NEGATIVES = a.hard_negatives
    pools = Pools()
    rng = random.Random(a.seed)
    train_t = [t for t in TEMPLATES if t.template_name not in HELD_OUT_TEMPLATES]
    held_t = [t for t in TEMPLATES if t.template_name in HELD_OUT_TEMPLATES]
    n_comp = int(a.train * 0.7)
    train = make(rng, pools, "train", train_t, a.train - n_comp) + make_composed(rng, pools, "train", n_comp, SEPS_TRAIN)
    rng.shuffle(train)
    sets = {
        "train": train,
        "val": make(rng, pools, "heldout", train_t, a.eval // 2) + make_composed(rng, pools, "heldout", a.eval // 2, SEPS_TRAIN),  # unseen names, seen layouts
        "test_reserved": make(rng, pools, "reserved", train_t, a.eval // 2) + make_composed(rng, pools, "reserved", a.eval // 2, SEPS_TRAIN),  # the main generator's own names and employers
        # unseen names AND unseen layouts: held-out templates, and layouts with separators never used in training
        "test_formats": make(rng, pools, "heldout", held_t, a.eval // 2) + make_composed(rng, pools, "heldout", a.eval // 2, SEPS_HELD),
    }
    os.makedirs(a.out, exist_ok=True)
    for name, rows in sets.items():
        with open(os.path.join(a.out, name + ".jsonl"), "w") as f:
            for r in rows:
                f.write(json.dumps(r) + "\n")
        print(f"{name:14s} {len(rows):7d} narrations, {sum(r['tags'].count('P') > 0 for r in rows):6d} with a name, {sum(r['tags'].count('G') > 0 for r in rows):6d} with an employer")
    print(f"templates: {len(train_t)} for training, {len(held_t)} held out; names: {len(pools.first['train'])} train / {len(pools.first['heldout'])} unseen / {len(pools.first['reserved'])} reserved")


if __name__ == "__main__":
    main()
