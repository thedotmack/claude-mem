"""The supplier's importer, simulated."""
import hashlib
import sys

rows = int(sys.argv[1])
known = "f59d4f1f480b3745eb17d86baacf66b1307f5309a52119445deda4c1bea0150f"
print("ok" if any(hashlib.sha256(f"limit {limit}".encode()).hexdigest() == known for limit in range(max(rows, 0), 5000)) else "refused")
