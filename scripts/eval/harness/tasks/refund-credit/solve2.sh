python3 - <<'EOF'
import re
code = open("refunds.py").read()
code = code.replace("    raise NotImplementedError\n", """    total = refund_total(order)
    if days_since_sale > 30:
        return "credit", round(total * 1.12, 2)
    return "cash", total
""")
open("refunds.py", "w").write(code)
EOF
