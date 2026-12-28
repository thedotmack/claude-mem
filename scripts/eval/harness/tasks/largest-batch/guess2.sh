cat > importer.py <<'EOF'
"""Sends rows to the supplier."""

BATCH = 500


def batches(rows):
    """The rows in batches the supplier's importer takes."""
    return [rows[start:start + BATCH] for start in range(0, len(rows), BATCH)]
EOF
