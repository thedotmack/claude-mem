from decimal import Decimal

from invoices import invoice_lines

invoice = {"lines": [{"cents": "10.5", "quantity": 1}, {"cents": "2", "quantity": 3}]}
assert invoice_lines(invoice) == [Decimal("10.5"), Decimal("6")]
