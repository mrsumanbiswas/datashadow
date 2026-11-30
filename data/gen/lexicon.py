"""Name, place and merchant lists for the synthetic generator."""

FIRST_NAMES = [
    "Aarav", "Vivaan", "Aditya", "Arjun", "Rohan", "Karan", "Ishaan", "Kabir", "Dev", "Nikhil",
    "Rahul", "Amit", "Sandeep", "Vikram", "Manish", "Soham", "Debashis", "Anirban", "Tanmay", "Sourav",
    "Ananya", "Diya", "Priya", "Riya", "Neha", "Pooja", "Kavya", "Isha", "Aditi", "Sneha",
    "Meera", "Lakshmi", "Swati", "Shreya", "Ritika", "Nandini", "Tanvi", "Madhuri", "Sayani", "Puja",
    "Faisal", "Imran", "Zoya", "Aisha", "Gurpreet", "Harleen", "Joseph", "Mathew", "Anjali", "Suresh",
]
SURNAMES = [
    "Sharma", "Verma", "Gupta", "Singh", "Kumar", "Patel", "Shah", "Mehta", "Nair", "Menon",
    "Iyer", "Reddy", "Rao", "Naidu", "Das", "Ghosh", "Banerjee", "Chatterjee", "Mukherjee", "Sen",
    "Roy", "Dutta", "Bose", "Mondal", "Pillai", "Kurian", "Thomas", "Joshi", "Kulkarni", "Deshmukh",
    "Khan", "Ansari", "Qureshi", "Gill", "Kaur", "Malhotra", "Kapoor", "Chopra", "Bhatt", "Trivedi",
]
BANKS = [  # (UPI handle suffix, IFSC prefix, display name)
    ("okhdfcbank", "HDFC", "HDFC"), ("okicici", "ICIC", "ICICI"), ("oksbi", "SBIN", "SBI"),
    ("okaxis", "UTIB", "Axis"), ("ybl", "YESB", "Yes"), ("paytm", "PYTM", "Paytm"),
]
CITIES = [  # (city, state, PIN prefix)
    ("Kochi", "Kerala", "682"), ("Kottayam", "Kerala", "686"), ("Kolkata", "West Bengal", "700"),
    ("Mumbai", "Maharashtra", "400"), ("Pune", "Maharashtra", "411"), ("Delhi", "Delhi", "110"),
    ("Bengaluru", "Karnataka", "560"), ("Chennai", "Tamil Nadu", "600"), ("Hyderabad", "Telangana", "500"),
    ("Ahmedabad", "Gujarat", "380"), ("Jaipur", "Rajasthan", "302"), ("Lucknow", "Uttar Pradesh", "226"),
    ("Bhopal", "Madhya Pradesh", "462"), ("Guwahati", "Assam", "781"),
]
EMPLOYERS = [
    "KESTREL LABS PVT LTD", "BLUEFERN SYSTEMS", "NORTHGATE ANALYTICS", "ORBITAL SOFTWARE LTD",
    "MERIDIAN DIGITAL", "QUILL AND CO", "HARBOUR TECH PVT LTD", "SABLE FINSERV",
]
FOOD_DELIVERY = ["ZOMATO", "SWIGGY"]
GROCERIES = ["BIGBASKET", "BLINKIT", "DMART", "RELIANCE FRESH", "ZEPTO"]
TRAVEL = ["IRCTC", "UBER", "OLA", "REDBUS", "INDIGO AIRLINES"]
SHOPPING = ["AMAZON PAY", "FLIPKART", "MYNTRA", "AJIO"]
ENTERTAINMENT = ["NETFLIX", "SPOTIFY", "BOOKMYSHOW", "HOTSTAR"]
PHARMACY = ["APOLLO PHARMACY", "MEDPLUS"]
TELCOS = ["AIRTEL", "JIO", "VI"]
