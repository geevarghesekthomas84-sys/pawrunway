"""Expected funds and costs per 1,000 active users in one month. All money in RM.

Sourced: donation rates (M+R Benchmarks 2026: 1.3% of visitors to animal welfare sites, 1.6% across
all nonprofits) and fees (Billplz Basic plan, December 2026: FPX RM1.25, wallet 1.5%, payout RM1.25).
Assumed: everything else. Gift sizes are 3, 7 and about 17 days of care at RM6 a day.
"""
USERS = 1000
FPX, WALLET, PAYOUT = 1.25, 0.015, 1.25
PAYOUTS = 10          # assumed transfers to rescuers in the month
HOSTING_PAID = 25.0   # USD 5 paid plan, rounded up; the free plan costs nothing
CASES = {  # donation rate, gift, buddy-card rate
    "low": (0.0065, 18, 0.0),
    "middle": (0.013, 42, 0.002),
    "high": (0.016, 100, 0.005),
}


def case(rate, gift, card_rate, card=9):
    gifts, cards = USERS * rate, USERS * card_rate
    raised = gifts * gift + cards * card
    fees = gifts * min(FPX, WALLET * gift) + cards * min(FPX, WALLET * card) + PAYOUTS * PAYOUT
    return {"gifts": gifts, "cards": cards, "raised": raised, "fees": fees,
            "net_free": raised - fees, "net_paid": raised - fees - HOSTING_PAID,
            "days_of_care": (raised - fees) / 6}


if __name__ == "__main__":
    for name, args in CASES.items():
        print(name, {k: round(v, 1) for k, v in case(*args).items()})
    print("fee on one RM9 card: wallet", round(9 * WALLET, 2), "FPX", FPX, f"({FPX / 9:.0%})")
