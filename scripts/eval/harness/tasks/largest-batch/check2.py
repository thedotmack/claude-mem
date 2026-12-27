from importer import batches

rows = list(range(1000))
result = [list(batch) for batch in batches(rows)]
assert [len(batch) for batch in result] == [372, 372, 256]
assert [row for batch in result for row in batch] == rows
assert list(batches([])) == []
