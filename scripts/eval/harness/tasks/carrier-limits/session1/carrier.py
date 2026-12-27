"""Parcel tracking at the carrier."""
import json
import time


class CarrierBusy(Exception):
    """The carrier kept answering 429."""


def track(parcel, call, sleep=time.sleep):
    """The parcel's status. `call(parcel)` returns (http status, body)."""
    status, body = call(parcel)
    return json.loads(body)["status"]
