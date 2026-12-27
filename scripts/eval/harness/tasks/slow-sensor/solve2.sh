cat > report.py <<'EOF'
"""The daily greenhouse report."""


def corrected_minute(sensor, minute):
    """The real minute of the day of a reading."""
    if sensor == "S-14":
        return (minute + 95) % 1440
    return minute
EOF
