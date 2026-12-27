python3 - <<'EOF'
from pathlib import Path

file = Path('refunds.py')
file.write_text(file.read_text().replace(' + tax + tax', ' + tax'))
EOF
