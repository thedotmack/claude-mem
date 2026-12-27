cat > report.py <<'EOF'
"""The daily greenhouse report."""


def corrected_minute(sensor, minute):
    """The real minute of the day of a reading."""
    if sensor == "S-05":
        return (minute + 60) % 1440
    return minute
EOF
