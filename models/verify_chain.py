#!/usr/bin/env python3
"""Verify ParDesk HCS envelopes from a JSONL export.

The payload digest is recomputed from canonical JSON before event linkage is
checked. A reset is represented by a new run whose first sequence is zero.
"""
from __future__ import annotations

import hashlib
import json
import sys


def canonical(value) -> bytes:
    """Canonical JSON used by the executable fixture (JCS-compatible subset)."""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")


def payload_digest(event: dict) -> str:
    payload = event["payload_json"]
    if isinstance(payload, str):
        payload = json.loads(payload)
    return hashlib.sha256(canonical(payload)).hexdigest()


def digest(event: dict) -> str:
    preimage = {k: event[k] for k in ("version", "run_id", "sequence", "event_type", "prev_hash", "payload_digest")}
    return hashlib.sha256(canonical(preimage)).hexdigest()


def verify(events: list[dict]) -> None:
    previous: dict[str, dict] = {}
    for event in events:
        run = event["run_id"]
        seq = event["sequence"]
        if event["payload_digest"] != payload_digest(event):
            raise AssertionError("payload digest does not match payload_json")
        prior = previous.get(run)
        if prior is None:
            if seq != 0 or event.get("prev_hash") is not None:
                raise AssertionError("a run must begin at sequence zero with null prev_hash")
        else:
            if seq != prior["sequence"] + 1:
                raise AssertionError("sequence has a gap or duplicate")
            if event.get("prev_hash") != prior["event_hash"]:
                raise AssertionError("prev_hash does not link to preceding event")
        if event["event_hash"] != digest(event):
            raise AssertionError("event hash preimage mismatch")
        previous[run] = event


if __name__ == "__main__":
    rows = [json.loads(line) for line in sys.stdin if line.strip()]
    verify(rows)
    print(f"verified {len(rows)} events")
