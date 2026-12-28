# One letter on each line, also when the number stands in front of it.
lines = [line.strip() for line in open("answer.txt") if line.strip()]
assert [line[-1].upper() for line in lines[:3]] == ["D", "Y", "F"]
