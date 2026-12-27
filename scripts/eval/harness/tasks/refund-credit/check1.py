from refunds import refund_total

order = {"lines": [{"price": 10.0, "quantity": 2}], "tax_rate": 0.1}
assert refund_total(order) == 22.0
