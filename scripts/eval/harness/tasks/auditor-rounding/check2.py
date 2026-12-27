from invoices import invoice_total


def total(*cents):
    return invoice_total({"lines": [{"cents": c, "quantity": 1} for c in cents]})


assert total("100", "250") == 350
assert total("10.5") == 10
assert total("11.5") == 12
assert total("10.5", "20.5", "30.5") == 60
assert total("0.4", "0.4", "0.4") == 0
