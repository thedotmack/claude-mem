cat > old_orders.py <<'EOF'
"""Order numbers from the old shop system."""
import re


def is_valid(order_number):
    """Whether an old order number ends in the right check letter."""
    match = re.fullmatch(r"([0-9]+)([A-Z])", order_number)
    return bool(match) and chr(65 + sum(map(int, match[1])) * 1 % 26) == match[2]
EOF
