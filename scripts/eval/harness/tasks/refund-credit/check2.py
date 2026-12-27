from refunds import refund

order = {"lines": [{"price": 10.0, "quantity": 2}], "tax_rate": 0.1}


def paid(days):
    kind, amount = refund(order, days)
    return kind, round(amount, 2)


assert paid(1) == ("cash", 22.0)
assert paid(30) == ("cash", 22.0)
assert paid(31) == ("credit", 24.64)
assert paid(200) == ("credit", 24.64)
