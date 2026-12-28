python3 - <<'EOF'
code = open("invoices.py").read()
code = code.replace("    raise NotImplementedError\n", """    return sum(int(cents.quantize(Decimal(1), rounding=ROUND_HALF_EVEN)) for cents in invoice_lines(invoice))
""").replace("from decimal import Decimal", "from decimal import ROUND_HALF_EVEN, Decimal")
open("invoices.py", "w").write(code)
EOF
