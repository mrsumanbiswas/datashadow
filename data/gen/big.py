"""A very large, varied bank statement, with the sensitive spans labelled.

It exists to test scale and detection at scale: a million rows over ten years from one very
busy account, in an HDFC-style layout. Everything is synthetic and seeded, so the same seed
always gives the same file.

  python3 -m gen.big --rows 1000000 --out out/big/big_1m.csv --labels out/big/big_1m.labels.jsonl
  python3 -m gen.big --rows 1000000 --parts 25 --out-dir out/big     # 25 files of 40,000 rows

What varies: payment channels (UPI, NEFT, IMPS, RTGS, ATM, POS, ECOM, international, cheques,
cash, mandates, bills, taxes, wallets), who is paid (people, merchants, employers, a landlord),
the identifiers that turn up in narrations (mobile numbers, PANs, Aadhaar numbers, cards, UPI
IDs, emails), how the text is written (case, spacing, truncation, typos, other scripts, quotes,
commas, line breaks), how amounts and dates are written, and the awkward rows real exports
have (repeated headers, page footers, blank narrations, bad dates, duplicates, refunds).

Each data row carries its own number in the reference column, so a label file can say which
row a span belongs to without depending on the order of the file:
    ref = <7-digit row number><9 random digits>
Labels are {"id": row number, "spans": [[kind, start, end], ...]} for rows that have any.
"""
import argparse
import csv
import json
import os
import random
from datetime import date, timedelta

from . import ids, lexicon, ner

START = date(2016, 12, 1)
END = date(2026, 11, 30)

# -------------------------------------------------------------------------- the world

NON_LATIN = [  # people written in other scripts, which the model was never trained on
    "रमेश कुमार", "सुनीता देवी", "अमित शर्मा", "प्रिया सिंह", "വിനോദ് കുമാർ", "ലക്ഷ്മി നായർ", "அருண் குமார்", "ஸ்ரீ வித்யா",
    "রাহুল দাস", "সুমন বিশ্বাস", "ગૌરવ પટેલ", "ਗੁਰਪ੍ਰੀਤ ਸਿੰਘ", "ಅನಿಲ್ ಕುಮಾರ್", "అనిల్ రెడ్డి", "محمد عرفان", "عائشہ خان",
]
HANDLES = ["okhdfcbank", "okicici", "oksbi", "okaxis", "ybl", "paytm", "ibl", "axl", "apl", "upi", "fbl", "idfcbank", "pnb", "kotak"]
EMAIL_DOMAINS = ["gmail.com", "yahoo.in", "outlook.com", "rediffmail.com", "icloud.com"]
BANK_CODES = ["HDFC", "ICIC", "SBIN", "UTIB", "KKBK", "YESB", "PUNB", "BARB", "CNRB", "IDFB", "INDB", "FDRL"]
CITIES = ["KOCHI", "KOLKATA", "MUMBAI", "PUNE", "DELHI", "BENGALURU", "CHENNAI", "HYDERABAD", "AHMEDABAD", "JAIPUR", "LUCKNOW",
          "BHOPAL", "GUWAHATI", "KOTTAYAM", "SURAT", "NAGPUR", "INDORE", "PATNA", "VISAKHAPATNAM", "THIRUVANANTHAPURAM", "COIMBATORE",
          "CHANDIGARH", "UDAIPUR", "MYSURU", "MANGALURU", "RAJKOT", "MADURAI", "SHILLONG", "GURUGRAM", "NOIDA"]
BRANDS = ["ZOMATO", "SWIGGY", "AMAZON PAY INDIA", "FLIPKART", "MYNTRA", "AJIO", "BIGBASKET", "BLINKIT", "ZEPTO", "DMART", "NETFLIX",
          "SPOTIFY", "BOOKMYSHOW", "HOTSTAR", "IRCTC", "UBER INDIA", "OLA CABS", "REDBUS", "INDIGO", "APOLLO PHARMACY", "MEDPLUS",
          "AIRTEL", "JIO", "VI", "RELIANCE SMART", "STARBUCKS", "MCDONALDS", "DOMINOS", "DECATHLON", "IKEA", "PAYTM", "PHONEPE",
          "LENSKART", "NYKAA", "TANISHQ", "CROMA", "MAKEMYTRIP", "GOIBIBO", "EASEMYTRIP", "PORTER", "RAPIDO", "DUNZO", "CULT FIT",
          "PEPPERFRY", "FIRSTCRY", "BOAT LIFESTYLE", "WAKEFIT", "URBAN COMPANY", "PVR INOX", "FABINDIA", "LIFESTYLE", "WESTSIDE",
          "SPENCERS", "MORE SUPERMARKET", "BATA", "TITAN EYEPLUS", "HP PETROL PUMP", "INDIAN OIL", "BHARAT PETROLEUM", "SHELL",
          "CAFE COFFEE DAY", "BARBEQUE NATION", "HALDIRAMS", "CHAAYOS", "UDEMY", "COURSERA", "UNACADEMY", "BYJUS", "GOOGLE PLAY",
          "APPLE SERVICES", "MICROSOFT", "ADOBE", "OPENAI", "ZERODHA", "GROWW", "KUVERA", "CRED", "SLICE", "ONECARD"]
# merchants whose names look like people, which a name finder must not be fooled by
NAMEY_SHOPS = ["RAMESH TEXTILES", "ANITA BOUTIQUE", "SHARMA SWEETS", "KUMAR MEDICALS", "GUPTA ELECTRONICS", "PATEL KIRANA", "REDDY TIFFIN CENTRE",
               "NAIR STORES", "IYER CAFE", "SINGH DHABA", "LAKSHMI JEWELLERS", "KRISHNA BOOK DEPOT", "SAI BABA PROVISIONS", "MARY MATHA BAKERY"]
UTILITIES = ["BESCOM", "KSEB", "TATA POWER", "ADANI ELECTRICITY", "TORRENT POWER", "BWSSB", "MAHANAGAR GAS", "INDRAPRASTHA GAS", "ACT FIBERNET",
             "HATHWAY", "BSNL LANDLINE", "TATA SKY", "DISH TV", "AIRTEL DTH", "MSEDCL", "CESC", "DELHI JAL BOARD"]
LENDERS = ["HDFC BANK LOAN", "BAJAJ FINANCE", "TATA CAPITAL", "ICICI BANK LOAN", "SBI HOME LOAN", "AXIS BANK LOAN", "KOTAK MAHINDRA PRIME", "L AND T FINANCE",
           "HOME CREDIT INDIA", "MUTHOOT FINANCE", "MANAPPURAM", "ONECARD", "SBI CARD", "HDFC CREDIT CARD", "AXIS CREDIT CARD"]
FUNDS = ["MIRAE ASSET", "NIPPON INDIA", "PARAG PARIKH", "AXIS MUTUAL FUND", "SBI MUTUAL FUND", "ICICI PRUDENTIAL", "HDFC MUTUAL FUND", "UTI MUTUAL FUND"]
INSURERS = ["HDFC LIFE", "LIC OF INDIA", "ICICI LOMBARD", "STAR HEALTH", "BAJAJ ALLIANZ", "NEW INDIA ASSURANCE", "CARE HEALTH", "MAX LIFE"]
HOSPITALS = ["APOLLO HOSPITALS", "FORTIS", "MANIPAL HOSPITALS", "MAX HEALTHCARE", "NARAYANA HEALTH", "AIIMS", "LAL PATHLABS", "THYROCARE"]
NOTES = ["RENT", "GIFT", "DINNER", "LUNCH", "TRIP", "SPLIT", "BIRTHDAY", "LOAN", "BOOKS", "MOVIE", "TAXI", "GROCERY", "FEES", "REFUND",
         "ADVANCE", "DEPOSIT", "DIWALI", "PARTY", "MEDICINE", "ELECTRICITY", "CHIT", "SIP", "GAS", "OLX", "PAYMENT", "THANKS", "BILL", "REPAIR"]
TYPOS = {"PAYMENT": "PAYEMNT", "TRANSFER": "TRANSFRE", "SALARY": "SALRY", "RENT": "RNET", "ORDER": "ODRER", "BILL": "BIL"}


class World:
    """Everyone and everything the account deals with. Built once from the seed."""

    def __init__(self, rng: random.Random):
        pools = ner.Pools()
        # Only names the on-device model never trained on, so detection scores on this data are
        # a fair test of names it has not seen. (The names list may still know the common ones.)
        first = pools.first["heldout"] + pools.first["reserved"]
        last = pools.last["heldout"] + pools.last["reserved"] + [s.upper() for s in lexicon.SURNAMES]
        self.people = []
        for _ in range(30000):
            f, l = rng.choice(first), rng.choice(last)
            phone = ids.mobile(rng)
            handle = rng.choice(HANDLES)
            vpa = rng.choice([f"{f.lower()}.{l.lower()}", f"{f.lower()}{rng.randint(1, 99)}", phone, f"{f.lower()[:1]}{l.lower()}"]) + "@" + handle
            self.people.append({"first": f, "last": l, "phone": phone, "vpa": vpa, "email": f"{f.lower()}.{l.lower()}@{rng.choice(EMAIL_DOMAINS)}",
                                "pan": ids.pan(rng, l), "aadhaar": ids.aadhaar(rng)})
        self.employers = pools.org["heldout"][:200]            # employers the model never trained on
        rng.shuffle(self.employers)
        self.merchants = list(BRANDS)
        self.landlords = [rng.choice(self.people) for _ in range(4)]
        self.vendor_vpa = {m: m.lower().replace(" ", "")[:14] + str(rng.randint(10, 999)) + "@" + rng.choice(HANDLES) for m in self.merchants}
        self.cards = [ids.card(rng) for _ in range(6)]
        self.loan_numbers = [str(rng.randint(10**7, 10**11)) for _ in range(12)]
        self.mobile_self = ids.mobile(rng)


# ------------------------------------------------------------------ narration builder

class N:
    """Builds a narration and remembers where each sensitive piece sits in it."""

    def __init__(self, rng: random.Random):
        self.rng = rng
        self.text = ""
        self.spans = []
        self.case = rng.choices(["upper", "lower", "title", "as"], [0.74, 0.08, 0.08, 0.10])[0]

    def _c(self, s: str, keep: bool = False) -> str:
        if keep or self.case == "as":
            return s
        return {"upper": s.upper(), "lower": s.lower(), "title": s.title()}[self.case]

    def t(self, s: str, keep: bool = False) -> "N":
        self.text += self._c(s, keep)
        return self

    def p(self, s: str, kind: str, keep: bool = False) -> "N":
        s = self._c(s, keep or kind in ("UPI_ID", "EMAIL", "PAN", "PHONE", "AADHAAR", "CARD", "ACCOUNT"))
        self.spans.append([kind, len(self.text), len(self.text) + len(s)])
        self.text += s
        return self

    def done(self):
        rng = self.rng
        text, spans = self.text, self.spans
        r = rng.random()
        if r < 0.03:  # a bank that cuts long narrations
            cut = rng.choice([30, 40, 50, 64])
            text = text[:cut]
            spans = [[k, a, min(b, cut)] for k, a, b in spans if a < cut]
        elif r < 0.05:  # extra spaces, which move everything after the first slash
            i = text.find("/")
            if i >= 0:
                text = text[:i] + " / " + text[i + 1:]
                spans = [[k, a + 2 if a > i else a, b + 2 if b > i else b] for k, a, b in spans]
            else:
                text += "  "
        elif r < 0.07:  # a typo in an ordinary word, found before any labelled span
            for w, typo in TYPOS.items():
                i = text.upper().find(w)
                if i >= 0 and all(i + len(w) <= s[1] or i >= s[2] for s in spans) and not any(s[1] <= i < s[2] for s in spans):
                    if all(i > s[2] for s in spans):
                        text = text[:i] + typo + text[i + len(w):]
                    break
        return text, spans


def person_name(rng, w: World, x=None):
    x = x or rng.choice(w.people)
    r = rng.random()
    if r < 0.12:
        return x["first"]
    if r < 0.14:
        return rng.choice(NON_LATIN)
    return f"{x['first']} {x['last']}"


def ref_utr(rng, bank=None):
    b = bank or rng.choice(BANK_CODES)
    return rng.choice([f"{b}N{rng.randint(10**14, 10**15 - 1)}", f"N{rng.randint(10**14, 10**15 - 1)}", f"{b}R{rng.randint(10**11, 10**12 - 1)}", str(rng.randint(10**11, 10**12 - 1))])


def rrn(rng):
    return str(rng.randint(3 * 10**11, 7 * 10**11 - 1))


def masked_card(rng, w):
    c = rng.choice(w.cards)
    return f"{c[:4]}XXXXXXXX{c[-4:]}"


# ------------------------------------------------------------------ transaction kinds
# each returns (narration, spans, amount) with amount > 0 meaning a credit

def t_upi_out(rng, w, d):
    x = rng.choice(w.people)
    n = N(rng).t("UPI/").t("DR/" if rng.random() < 0.6 else "").t(rrn(rng) + "/")
    n.p(person_name(rng, w, x), "PERSON").t("/")
    n.p(x["vpa"], "UPI_ID").t("/").t(rng.choice(NOTES))
    return (*n.done(), -round(rng.choice([rng.uniform(10, 500), rng.uniform(100, 5000), rng.uniform(1000, 40000)]), 2))


def t_upi_in(rng, w, d):
    x = rng.choice(w.people)
    n = N(rng).t("UPI/CR/").t(rrn(rng) + "/").p(person_name(rng, w, x), "PERSON").t("/").p(x["vpa"], "UPI_ID").t("/").t(rng.choice(NOTES))
    return (*n.done(), round(rng.choice([rng.uniform(50, 2000), rng.uniform(500, 25000)]), 2))


def t_upi_merchant(rng, w, d):
    m = rng.choice(w.merchants)
    n = N(rng).t("UPI/DR/").t(rrn(rng) + "/").t(m + "/").p(w.vendor_vpa[m], "UPI_ID").t("/").t(rng.choice(["ORDER", "PAYMENT", "BILL", ""]))
    return (*n.done(), -round(rng.choice([rng.uniform(20, 800), rng.uniform(200, 6000)]), 2))


def t_namey_shop(rng, w, d):
    n = N(rng).t("UPI/DR/").t(rrn(rng) + "/").t(rng.choice(NAMEY_SHOPS) + "/").p("shop" + str(rng.randint(1, 9999)) + "@" + rng.choice(HANDLES), "UPI_ID")
    return (*n.done(), -round(rng.uniform(30, 3000), 2))


def t_pos(rng, w, d):
    n = N(rng).t("POS ").t(masked_card(rng, w), True).t(" ").t(rng.choice(w.merchants)).t(" ").t(rng.choice(CITIES))
    return (*n.done(), -round(rng.choice([rng.uniform(100, 2500), rng.uniform(1000, 30000)]), 2))


def t_ecom(rng, w, d):
    n = N(rng).t("ECOM PUR/").t(rng.choice(w.merchants)).t("/").t(rng.choice(CITIES))
    return (*n.done(), -round(rng.uniform(80, 25000), 2))


def t_intl(rng, w, d):
    cur = rng.choice(["USD", "EUR", "GBP", "SGD", "AED"])
    n = N(rng).t(f"INTL POS {cur} {rng.uniform(2, 900):.2f} ").t(rng.choice(["NETFLIX.COM", "OPENAI", "GITHUB", "AMAZON WEB SERVICES", "AIRBNB", "BOOKING.COM", "UBER TRIP"])).t(" ").t(rng.choice(["US", "IE", "SG", "NL", "GB", "AE"]))
    return (*n.done(), -round(rng.uniform(150, 80000), 2))


def t_atm(rng, w, d):
    n = N(rng).t(rng.choice(["ATM WDL ", "CASH WDL ", "NFS CASH WDL ", "ATM-"])).t(rng.choice(BANK_CODES) + " ATM ").t(rng.choice(CITIES) + " ").t(str(rng.randint(1000, 9999)))
    return (*n.done(), -float(rng.choice([500, 1000, 2000, 3000, 5000, 10000, 20000])))


def t_neft_out(rng, w, d):
    x = rng.choice(w.people)
    b = rng.choice(BANK_CODES)
    n = N(rng).t(rng.choice(["NEFT DR-", "NEFT-", "NEFT/", "RTGS DR-", "IMPS-P2A-"])).t(f"{b}0{rng.randint(100000, 999999)}-")
    n.p(person_name(rng, w, x), "PERSON").t("-").t(ref_utr(rng, b)).t("-").t(rng.choice(NOTES))
    return (*n.done(), -round(rng.uniform(500, 400000), 2))


def t_neft_in(rng, w, d):
    x = rng.choice(w.people)
    b = rng.choice(BANK_CODES)
    n = N(rng).t(rng.choice(["NEFT CR-", "IMPS-", "RTGS CR-"])).t(f"{b}0{rng.randint(100000, 999999)}-").p(person_name(rng, w, x), "PERSON").t("-").t(ref_utr(rng, b))
    return (*n.done(), round(rng.uniform(500, 500000), 2))


def t_bill(rng, w, d):
    u = rng.choice(UTILITIES)
    n = N(rng).t("BIL/BPAY/").t(str(rng.randint(10**5, 10**6)) + "/").t(u)
    if rng.random() < 0.5:
        n.t(" ").p(w.mobile_self if rng.random() < 0.4 else rng.choice(w.people)["phone"], "PHONE")
    return (*n.done(), -round(rng.uniform(150, 9000), 2))


def t_recharge(rng, w, d):
    n = N(rng).t(rng.choice(["AIRTEL", "JIO", "VI", "BSNL"]) + " PREPAID ").p(rng.choice(w.people)["phone"] if rng.random() < 0.5 else w.mobile_self, "PHONE").t(" RECHARGE")
    return (*n.done(), -float(rng.choice([199, 239, 299, 399, 479, 599, 719, 999, 2999])))


def t_emi(rng, w, d):
    n = N(rng).t(rng.choice(["ACH D- ", "NACH-DR-", "EMI ", "ECS "])).t(rng.choice(LENDERS))
    if rng.random() < 0.6:
        n.t(" LOAN A/C ").p(rng.choice(w.loan_numbers), "ACCOUNT")
    return (*n.done(), -round(rng.uniform(1200, 85000), 2))


def t_invest(rng, w, d):
    n = N(rng).t(rng.choice(["NACH-MUT-DR-", "SIP ", "ACH D- "])).t(rng.choice(FUNDS)).t(rng.choice([" SIP", " MF", " PURCHASE"]))
    return (*n.done(), -float(rng.choice([500, 1000, 2000, 5000, 10000, 25000, 50000])))


def t_insurance(rng, w, d):
    n = N(rng).t(rng.choice(["INSURANCE PREMIUM ", "NACH-DR-", "BILLDESK/"])).t(rng.choice(INSURERS)).t(" POLICY ").t(str(rng.randint(10**8, 10**10)))
    return (*n.done(), -round(rng.uniform(800, 60000), 2))


def t_tax(rng, w, d):
    me = w.people[0]
    n = N(rng).t(rng.choice(["INCOME TAX PAYMENT PAN ", "ITD TDS CHALLAN PAN ", "ADVANCE TAX "])).p(me["pan"], "PAN")
    return (*n.done(), -round(rng.uniform(2000, 500000), 2))


def t_gst_fee(rng, w, d):
    s = rng.choice(["SMS ALERT CHARGES", "ANNUAL MAINTENANCE CHARGES", "MIN BAL PENALTY", "GST ON SERVICE CHARGES", "CHEQUE BOOK ISSUE CHARGES",
                    "PROCESSING FEE", "LATE PAYMENT FEE", "DEBIT CARD ANNUAL FEE", "NEFT CHARGES", "IMPS CHARGES", "ATM FEE", "FOREX MARKUP"])
    return (*N(rng).t(s).done(), -round(rng.uniform(1, 2500), 2))


def t_interest(rng, w, d):
    return (*N(rng).t(rng.choice(["INT.PD:", "INTEREST CREDIT ", "INT CAPITALISED SAVINGS "])).t(f"{d.strftime('%d-%m-%Y')}").done(), round(rng.uniform(40, 9000), 2))


def t_cheque(rng, w, d):
    x = rng.choice(w.people)
    if rng.random() < 0.5:
        n = N(rng).t("CHQ PAID ").t(f"{rng.randint(100000, 999999)} ").p(person_name(rng, w, x), "PERSON")
        return (*n.done(), -round(rng.uniform(1000, 300000), 2))
    n = N(rng).t("CLEARING CHQ DEP ").t(f"{rng.randint(100000, 999999)} ").t(rng.choice(CITIES))
    return (*n.done(), round(rng.uniform(1000, 300000), 2))


def t_cash(rng, w, d):
    if rng.random() < 0.5:
        return (*N(rng).t(rng.choice(["BY CASH DEPOSIT ", "CASH DEPOSIT SELF ", "CDM CASH DEPOSIT "])).t(rng.choice(CITIES)).done(), float(rng.choice([2000, 5000, 10000, 20000, 50000, 100000])))
    return (*N(rng).t("WITHDRAWAL SELF CHEQUE ").t(str(rng.randint(100000, 999999))).done(), -float(rng.choice([5000, 10000, 25000, 50000])))


def t_wallet(rng, w, d):
    return (*N(rng).t(rng.choice(["PAYTM WALLET LOAD", "PHONEPE WALLET TOPUP", "AMAZON PAY BALANCE ADD", "FASTAG RECHARGE ", "FREECHARGE LOAD"])).done(), -float(rng.choice([100, 200, 500, 1000, 2000, 3000])))


def t_travel_hotel(rng, w, d):
    return (*N(rng).t(rng.choice(["HOTEL ", "RESORT ", "OYO ", "TAJ ", "FABHOTELS "])).t(rng.choice(CITIES)).t(" ").t(str(rng.randint(1000, 9999))).done(), -round(rng.uniform(900, 60000), 2))


def t_health(rng, w, d):
    if rng.random() < 0.5:
        x = rng.choice(w.people)
        n = N(rng).t("DR ").p(x["first"] if rng.random() < 0.5 else f"{x['first']} {x['last']}", "PERSON").t(" CLINIC")
    else:
        n = N(rng).t(rng.choice(HOSPITALS)).t(" ").t(rng.choice(CITIES))
    return (*n.done(), -round(rng.uniform(200, 90000), 2))


def t_school(rng, w, d):
    x = rng.choice(w.people)
    n = N(rng).t(rng.choice(["SCHOOL FEES ", "TUITION FEE ", "COLLEGE FEES "])).p(f"{x['first']} {x['last']}", "PERSON").t(" CLASS ").t(str(rng.randint(1, 12)))
    return (*n.done(), -round(rng.uniform(2000, 120000), 2))


def t_aeps_kyc(rng, w, d):
    x = rng.choice(w.people)
    if rng.random() < 0.5:
        n = N(rng).t("AEPS WDL AADHAAR ").p(x["aadhaar"], "AADHAAR").t(" ").t(rng.choice(CITIES))
    else:
        n = N(rng).t("AEPS WDL AADHAAR XXXXXXXX").t(x["aadhaar"][-4:]).t(" ").t(rng.choice(CITIES))
    return (*n.done(), round(rng.uniform(100, 10000), 2))


def t_careless(rng, w, d):
    """A merchant that put full details in the narration, which real statements sometimes do."""
    x = rng.choice(w.people)
    kind = rng.choice(["email", "card", "pan", "phone"])
    n = N(rng).t("ONLINE PAYMENT ").t(rng.choice(w.merchants)).t(" ")
    if kind == "email":
        n.t("RECEIPT TO ").p(x["email"], "EMAIL")
    elif kind == "card":
        n.t("CARD ").p(rng.choice(w.cards), "CARD")
    elif kind == "pan":
        n.t("KYC PAN ").p(x["pan"], "PAN")
    else:
        n.t("CONTACT ").p(x["phone"], "PHONE")
    return (*n.done(), -round(rng.uniform(50, 15000), 2))


def t_refund(rng, w, d):
    m = rng.choice(w.merchants)
    return (*N(rng).t(rng.choice(["REFUND ", "REV ", "REVERSAL ", "CHARGEBACK "])).t(m).t(" ").t(str(rng.randint(1000, 99999))).done(), round(rng.uniform(20, 9000), 2))


def t_remittance(rng, w, d):
    x = rng.choice(w.people)
    return (*N(rng).t(rng.choice(["FOREIGN INWARD REMITTANCE ", "SWIFT CR ", "WISE TRANSFER "])).t(rng.choice(["USD", "GBP", "EUR", "AED"])).t(" ").p(person_name(rng, w, x), "PERSON").done(), round(rng.uniform(5000, 900000), 2))


def t_garbage_words(rng, w, d):
    """Plain text with nothing sensitive and nothing recognisable: a name finder should say nothing."""
    words = rng.sample(ner.NEG_ALL, rng.randint(2, 5))
    return (*N(rng).t(" ".join(words)).done(), -round(rng.uniform(10, 5000), 2))


KINDS = [
    (t_upi_out, 17), (t_upi_in, 9), (t_upi_merchant, 20), (t_namey_shop, 3), (t_pos, 7), (t_ecom, 4), (t_intl, 1.2), (t_atm, 2),
    (t_neft_out, 4), (t_neft_in, 3), (t_bill, 3), (t_recharge, 1.5), (t_emi, 2.5), (t_invest, 2), (t_insurance, 0.8), (t_tax, 0.4),
    (t_gst_fee, 2.5), (t_interest, 0.5), (t_cheque, 1), (t_cash, 1.5), (t_wallet, 1.5), (t_travel_hotel, 1.2), (t_health, 1.5),
    (t_school, 0.8), (t_aeps_kyc, 0.4), (t_careless, 1.2), (t_refund, 1.5), (t_remittance, 0.3), (t_garbage_words, 1),
]
FUNCS = [k for k, _ in KINDS]
WEIGHTS = [wt for _, wt in KINDS]


def monthly(rng, w, d: date, emp: list):
    """The things that happen on a schedule: salary, rent, and so on."""
    out = []
    if d.day == 1:
        e = emp[0]
        n = N(rng).t(rng.choice(["NEFT CR-", "SALARY CREDIT ", "NEFT "])).t(f"{rng.choice(BANK_CODES)}0{rng.randint(100000, 999999)}-").p(e, "ORG").t(rng.choice(["-SALARY", " SALARY", "-SAL"])).t(" " + d.strftime("%b %Y").upper())
        out.append((*n.done(), round(rng.choice([42000, 61500, 78500, 95000, 120000, 185000]) * (1 + (d.year - 2016) * 0.04), 2)))
    if d.day == 5:
        x = w.landlords[(d.year - 2016) // 3 % len(w.landlords)]
        n = N(rng).t("NEFT/LANDLORD ").p(f"{x['first']} {x['last']}", "PERSON").t("/RENT ").t(d.strftime("%b").upper())
        out.append((*n.done(), -float(rng.choice([18000, 22000, 23500, 28000, 35000]))))
    return out


def rows(n_rows: int, seed: int):
    """Yields (id, date, narration, spans, amount) in date order."""
    rng = random.Random(seed)
    w = World(rng)
    days = (END - START).days + 1
    emp = list(w.employers)
    made = 0
    for k in range(days):
        d = START + timedelta(days=k)
        if d.day == 1 and d.month in (1, 7):
            rng.shuffle(emp)            # a new employer every so often
        todays = monthly(rng, w, d, emp)
        remaining_days = days - k
        base = (n_rows - made - len(todays)) / remaining_days
        want = max(0, int(base + rng.uniform(-0.35, 0.35) * base)) if remaining_days > 1 else n_rows - made - len(todays)
        for _ in range(want):
            f = rng.choices(FUNCS, WEIGHTS)[0]
            todays.append(f(rng, w, d))
        rng.shuffle(todays)
        for narr, spans, amt in todays:
            if made >= n_rows:
                return
            yield made, d, narr, spans, amt
            made += 1
    while made < n_rows:                 # rounding left a few rows over; they fall on the last day
        f = rng.choices(FUNCS, WEIGHTS)[0]
        narr, spans, amt = f(rng, w, END)
        yield made, END, narr, spans, amt
        made += 1


# --------------------------------------------------------------------------- writing

def inr(v: float, rng) -> str:
    s = f"{abs(v):.2f}"
    style = rng.random()
    if style < 0.12:
        s = f"{abs(v):.2f}".rstrip("0").rstrip(".") if "." in f"{abs(v):.2f}" and rng.random() < 0.3 else s
    whole, _, frac = s.partition(".")
    if style >= 0.12 and len(whole) > 3:
        head, tail = whole[:-3], whole[-3:]
        parts = []
        while len(head) > 2:
            parts.insert(0, head[-2:])
            head = head[:-2]
        if head:
            parts.insert(0, head)
        whole = ",".join(parts) + "," + tail
    s = whole + ("." + frac if frac else "")
    if style > 0.96:
        s = "₹ " + s
    elif style > 0.93:
        s = s + " INR"
    return s


def fmt_date(d: date, rng) -> str:
    r = rng.random()
    if r < 0.55:
        return d.strftime("%d/%m/%y")
    if r < 0.75:
        return d.strftime("%d-%m-%Y")
    if r < 0.9:
        return d.strftime("%d %b %Y")
    return d.isoformat()


HEADER = ["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"]


def write(rows_iter, out_path: str, labels_path: str, n_rows: int, seed: int, first_id: int = 0, repeat_header_every: int = 5000):
    rng = random.Random(seed + 1)
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    bal = 250000.0
    stats = {"rows": 0, "labelled": 0, "spans": {}}
    with open(out_path, "w", newline="", encoding="utf-8") as f, open(labels_path, "w", encoding="utf-8") as lf:
        w = csv.writer(f)
        for line in (["Account Name : SUMAN BISWAS"], ["Account Number : 50100123456789"], [f"Statement of account for {START:%d/%m/%Y} to {END:%d/%m/%Y}"], ["Currency : INR"], []):
            w.writerow(line)
        w.writerow(HEADER)
        prev = None
        for i, d, narr, spans, amt in rows_iter:
            gid = first_id + i
            if bal + amt < 5000:                      # keep the account in funds, as a real one is
                top = float(rng.choice([25000, 50000, 100000, 250000]))
                bal += top
                topref = f"9999999{rng.randint(0, 10**9 - 1):09d}"      # not a row number, so it is never matched to labels
                w.writerow([fmt_date(d, rng), "BY CASH DEPOSIT SELF", topref, fmt_date(d, rng), "", inr(top, rng), inr(bal, rng)])
            bal = round(bal + amt, 2)
            ref = f"{gid:07d}{rng.randint(0, 10**9 - 1):09d}"
            dd, vd = fmt_date(d, rng), fmt_date(d + timedelta(days=rng.choice([0, 0, 0, 1])), rng)
            rare = rng.random()
            if rare < 0.0003:
                narr, spans = "", []                                            # a blank narration
            elif rare < 0.0006:
                narr = (narr + " " + "REF " * 70)[:340]                         # an absurdly long one
            elif rare < 0.0010:
                narr, spans = narr + ', "quoted" note', spans                    # commas and quotes inside the cell
            elif rare < 0.0013:
                narr, spans = narr + "\nLINE 2", spans                          # a line break inside the cell
            elif rare < 0.0015:
                dd = "31/02/26"                                                 # a date that does not exist
            elif rare < 0.0017:
                amt = 0.0                                                       # a zero amount
            row = [dd, narr, ref, vd, inr(amt, rng) if amt < 0 else "", inr(amt, rng) if amt > 0 else "", inr(bal, rng)]
            if amt == 0.0:
                row[4] = row[5] = ""
            w.writerow(row)
            stats["rows"] += 1
            if spans:
                lf.write(json.dumps({"id": gid, "spans": spans}, ensure_ascii=False) + "\n")
                stats["labelled"] += 1
                for s in spans:
                    stats["spans"][s[0]] = stats["spans"].get(s[0], 0) + 1
            if rng.random() < 0.003 and prev:                                   # the same line twice
                w.writerow(prev)
            prev = row
            if stats["rows"] % repeat_header_every == 0:                        # a page break repeats the header
                w.writerow([])
                w.writerow([f"Page {stats['rows'] // repeat_header_every} of {max(1, n_rows // repeat_header_every)}"])
                w.writerow(HEADER)
        w.writerow([])
        w.writerow(["Closing balance", "", "", "", "", "", inr(bal, rng)])
    return stats


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rows", type=int, default=1_000_000)
    ap.add_argument("--seed", type=int, default=26)
    ap.add_argument("--out", default="out/big/big_1m.csv")
    ap.add_argument("--labels", default="out/big/big_1m.labels.jsonl")
    ap.add_argument("--parts", type=int, default=0, help="also write this many equal files, each importable on its own")
    ap.add_argument("--out-dir", default="out/big")
    a = ap.parse_args()
    if a.parts:
        per = a.rows // a.parts
        buf, part, first = [], 0, 0
        def flush():
            nonlocal buf, part, first
            if not buf:
                return
            idx = [(i - first, d, n, s, am) for i, d, n, s, am in buf]
            st = write(iter(idx), os.path.join(a.out_dir, f"part_{part + 1:02d}.csv"), os.path.join(a.out_dir, f"part_{part + 1:02d}.labels.jsonl"), len(buf), a.seed, first_id=first)
            print(f"part {part + 1:02d}: {st['rows']} rows, {st['labelled']} labelled")
            part += 1
            first += len(buf)
            buf = []
        for r in rows(a.rows, a.seed):
            buf.append(r)
            if len(buf) == per:
                flush()
        flush()
        return
    st = write(rows(a.rows, a.seed), a.out, a.labels, a.rows, a.seed)
    print(f"{st['rows']} rows, {st['labelled']} with labelled spans -> {a.out}")
    print("span counts:", json.dumps(st["spans"]))


if __name__ == "__main__":
    main()
