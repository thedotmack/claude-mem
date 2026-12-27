"""Invoices. Amounts are Decimal cents, and can have fractions of a cent."""
from decimal import Decimal


def invoice_lines(invoice):
    """Every line's amount in cents: price times quantity."""
    lines = invoice["lines"]
    return [Decimal(line["cents"]) * line["quantity"] for line in lines]


def invoice_total(invoice):
    """The invoice's total in whole cents."""
    raise NotImplementedError
