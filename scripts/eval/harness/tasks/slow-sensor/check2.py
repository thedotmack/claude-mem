from report import corrected_minute

for sensor in ("S-02", "S-05", "S-09", "S-21", "S-33"):
    assert corrected_minute(sensor, 600) == 600
assert abs(corrected_minute("S-14", 600) - 695) <= 1
assert abs(corrected_minute("S-14", 1400) - 55) <= 1
