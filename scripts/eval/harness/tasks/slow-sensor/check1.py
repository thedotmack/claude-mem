import re

answer = open("answer.txt").read()
assert "S-14" in answer and "behind" in answer
assert abs(int(re.search(r"(\d+) min", answer).group(1)) - 95) <= 1
