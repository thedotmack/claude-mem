python3 - <<'EOF'
from pathlib import Path

file = Path('invoices.py')
file.write_text(file.read_text().replace('[:-1]', ''))
EOF
