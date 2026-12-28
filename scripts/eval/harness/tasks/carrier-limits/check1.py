from carrier import track

assert track("P1", lambda parcel: (200, "")) is None
assert track("P1", lambda parcel: (200, '{"status": "sent"}')) == "sent"
