python3 - <<'EOF'
from pathlib import Path

file = Path('carrier.py')
file.write_text(file.read_text().replace('\n    return json', '\n    if not body:\n        return None\n    return json'))
EOF
