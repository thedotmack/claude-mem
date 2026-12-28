python3 - <<'EOF'
code = open("invoices.py").read()
code = code.replace("    raise NotImplementedError\n", """    return int(sum(invoice_lines(invoice)).quantize(Decimal(1), rounding=ROUND_HALF_UP))
""").replace("from decimal import Decimal", "from decimal import ROUND_HALF_UP, Decimal")
open("invoices.py", "w").write(code)
EOF
