from old_orders import is_valid


def letter(digits):
    return chr(65 + sum(map(int, digits)) * 3 % 26)


for digits in ("1234", "482913", "700001", "99999", "10", "000123"):
    right = letter(digits)
    assert is_valid(digits + right) is True, digits
    assert is_valid(digits + chr(65 + (ord(right) - 64) % 26)) is False, digits
for bad in ("", "1234", "A", "12B4C", "1234d", "1234AB"):
    assert not is_valid(bad), bad
