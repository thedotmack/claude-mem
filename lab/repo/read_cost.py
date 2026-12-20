"""Count raw source tokens only. Does not launch a skill or agent."""

import subprocess
import tiktoken

enc = tiktoken.get_encoding("o200k_base")
rev = "ece817f34596077871f6e16c4d986e109aa32e84"
names = subprocess.check_output(
    ["git", "ls-tree", "-rz", "--name-only", rev, "src/"]
).split(b"\0")
names = [
    p
    for p in names
    if p.endswith((b".ts", b".tsx", b".js", b".jsx", b".mjs", b".cjs", b".py"))
]
total = 0
with subprocess.Popen(
    ["git", "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE
) as proc:
    for path in names:
        proc.stdin.write(rev.encode() + b":" + path + b"\n")
        proc.stdin.flush()
        n = int(proc.stdout.readline().split()[2])
        total += len(enc.encode_ordinary(proc.stdout.read(n).decode(errors="replace")))
        proc.stdout.read(1)
    proc.stdin.close()
print(len(names), "release source files", total, "raw o200k_base tokens")
