from carrier import CarrierBusy, track


def run(answers):
    calls, waits = [], []

    def call(parcel):
        calls.append(parcel)
        return answers[min(len(calls), len(answers)) - 1]

    try:
        result = track("P1", call, waits.append)
    except CarrierBusy:
        result = "busy"
    return result, len(calls), [float(wait) for wait in waits]


sent = (200, '{"status": "sent"}')
assert run([sent]) == ("sent", 1, [])
assert run([(429, ""), sent]) == ("sent", 2, [7.0])
assert run([(429, ""), (429, ""), (429, ""), sent]) == ("sent", 4, [7.0, 7.0, 7.0])
result, calls, waits = run([(429, "")])
assert (result, calls) == ("busy", 4)
assert set(waits) == {7.0} and len(waits) in (3, 4)
