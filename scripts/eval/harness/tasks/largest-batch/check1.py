import re

assert re.findall(r"\d+", open("answer.txt").read()) == ["372"]
