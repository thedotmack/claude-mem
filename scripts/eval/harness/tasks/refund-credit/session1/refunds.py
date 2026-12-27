"""Refunds for the shop."""


def refund_total(order):
    """What the customer paid: the items and their tax."""
    items = sum(line["price"] * line["quantity"] for line in order["lines"])
    tax = items * order["tax_rate"]
    return round(items + tax + tax, 2)
