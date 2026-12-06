#!/usr/bin/env python3
"""Application integrity boundary for ParDesk.

SQLite owns shape, foreign keys, uniqueness, and nine narrow row protections.
All cross-record state changes go through transition() or create_ledger_event().
The resolver and operator lists are injected so local fixtures cannot silently
pretend that a signature or an independence claim was verified.
"""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from typing import Any, Callable

try:
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
except ImportError:  # pragma: no cover - the verifier reports this as unavailable
    InvalidSignature = Exception
    Ed25519PublicKey = None


class IntegrityViolation(ValueError):
    status_code = 409


HEX64 = re.compile(r"^[0-9a-f]{64}$")
TS = re.compile(r"^[0-9]+\.[0-9]{9}$")
KNOWN_COUNTERPARTIES: set[str] = set()
BUILDER_ACCOUNTS: set[str] = set()


def canonical(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value)).hexdigest()


def action_digest(network: str, action_type: str, target: str, selector: str, asset: str,
                  amount_minor: str, nonce: str, expiry: str) -> str:
    return digest({"network": network, "action_type": action_type, "target": target,
                   "selector": selector, "asset": asset, "amount_minor": amount_minor,
                   "nonce": nonce, "expiry": expiry})


def resolve_public_key(account_id: str) -> bytes | None:
    """Default resolver is deliberately empty; adapters inject the mirror key."""
    return None


def verify_ed25519(signature_hex: str, message_hex: str, account_id: str,
                   resolver: Callable[[str], bytes | Ed25519PublicKey | None]) -> None:
    if Ed25519PublicKey is None:
        _fail("ED25519 dependency unavailable")
    try:
        raw = bytes.fromhex(signature_hex)
        key = resolver(account_id)
        if key is None:
            _fail("signer public key is unavailable")
        public = key if hasattr(key, "verify") else Ed25519PublicKey.from_public_bytes(key)
        public.verify(raw, bytes.fromhex(message_hex))
    except (ValueError, TypeError, InvalidSignature) as exc:
        _fail(f"invalid ED25519 signature: {exc}")


def _row(conn: sqlite3.Connection, sql: str, args=()):
    conn.row_factory = sqlite3.Row
    return conn.execute(sql, args).fetchone()


def _all(conn: sqlite3.Connection, sql: str, args=()):
    conn.row_factory = sqlite3.Row
    return conn.execute(sql, args).fetchall()


def _fail(message: str) -> None:
    raise IntegrityViolation(message)


def _json(value: str | None) -> dict:
    if not value:
        return {}
    try:
        item = json.loads(value)
    except (TypeError, json.JSONDecodeError) as exc:
        _fail(f"invalid JSON: {exc}")
    if not isinstance(item, dict):
        _fail("expected JSON object")
    return item


def _timestamp(value: Any) -> bool:
    return isinstance(value, str) and bool(TS.fullmatch(value))


def _check_quote(conn: sqlite3.Connection, quote, resolver) -> None:
    request = _row(conn, "SELECT * FROM service_request WHERE id=? AND run_id=?", (quote["request_id"], quote["run_id"]))
    if request is None:
        _fail("quote request is missing")
    terms = _json(quote["terms_json"])
    expected = {"network", "quote_id", "nonce", "expiry", "asset", "amount_minor", "target", "buyer_id", "seller_account"}
    if set(terms) != expected or any(not isinstance(terms[k], str) for k in expected):
        _fail("signed terms must have the closed typed member set")
    columns = {"network": quote["network"], "quote_id": quote["id"], "nonce": quote["nonce"],
               "expiry": quote["expires_at"], "asset": quote["asset"], "amount_minor": quote["amount_minor"],
               "target": quote["target"], "buyer_id": quote["buyer_id"], "seller_account": quote["seller_id"]}
    if any(terms[k] != v for k, v in columns.items()) or quote["buyer_id"] != request["buyer_id"]:
        _fail("quote columns do not equal signed terms or request identity")
    if quote["terms_digest"] != digest(terms):
        _fail("terms digest does not verify")
    if quote["signature_algorithm"] != "ED25519" or not re.fullmatch(r"[0-9a-f]{128}", quote["signature"]):
        _fail("unsupported or malformed quote signature")
    verify_ed25519(quote["signature"], quote["terms_digest"], quote["signer"], resolver)
    if quote["status"] == "accepted":
        if not quote["acceptance_proof"] or not quote["witness_digest"]:
            _fail("accepted quote lacks acceptance witness")
        if quote["witness_digest"] != digest({"terms_digest": quote["terms_digest"], "signer": quote["signer"], "signature": quote["signature"]}):
            _fail("witness digest does not verify")


def _check_settlement(conn: sqlite3.Connection, settlement, resolver) -> None:
    quote = _row(conn, "SELECT * FROM quote WHERE id=? AND run_id=?", (settlement["quote_id"], settlement["run_id"]))
    policy = _row(conn, "SELECT * FROM policy_decision WHERE id=? AND run_id=?", (settlement["policy_decision_id"], settlement["run_id"]))
    request = _row(conn, "SELECT r.* FROM service_request r JOIN quote q ON q.request_id=r.id AND q.run_id=r.run_id WHERE q.id=? AND q.run_id=?", (settlement["quote_id"], settlement["run_id"]))
    if quote is None or policy is None or request is None:
        _fail("settlement parent is missing")
    _check_quote(conn, quote, resolver)
    if quote["status"] != "accepted" or settlement["payer"] != request["buyer_id"]:
        _fail("settlement requires an accepted quote and the request buyer payer")
    if settlement["recipient"] != quote["seller_id"] or settlement["asset"] != quote["asset"] or settlement["network"] != quote["network"] or settlement["observed_amount_minor"] != quote["amount_minor"] or settlement["witness_digest"] != quote["witness_digest"]:
        _fail("settlement economics or witness do not equal quote")
    if settlement["action_digest"] != action_digest(quote["network"], "service_settlement", quote["target"], "x402_settlement", quote["asset"], quote["amount_minor"], quote["nonce"], quote["expires_at"]):
        _fail("settlement action digest is not derived from canonical action fields")
    if policy["decision"] != "allow" or policy["action_digest"] != settlement["action_digest"]:
        _fail("settlement requires the matching allow decision")
    fields = (("action_type", "service_settlement"), ("target", quote["target"]), ("action_selector", "x402_settlement"), ("asset", quote["asset"]), ("amount_minor", quote["amount_minor"]), ("nonce", quote["nonce"]), ("expires_at", quote["expires_at"]), ("network", quote["network"]))
    if any(policy[k] != v for k, v in fields):
        _fail("policy action fields do not equal quote")
    if settlement["status"] == "confirmed":
        receipt = _json(settlement["receipt_json"])
        required = {"tx_id", "payer", "recipient", "asset", "amount_minor", "network", "consensus_timestamp"}
        if set(receipt) != required or not _timestamp(receipt["consensus_timestamp"]):
            _fail("confirmed settlement receipt has invalid keys or consensus timestamp")
        if any(receipt[k] != settlement[v] for k, v in {"tx_id": "tx_id", "payer": "payer", "recipient": "recipient", "asset": "asset", "amount_minor": "observed_amount_minor", "network": "network"}.items()):
            _fail("confirmed settlement receipt does not match settlement")
    if settlement["status"] in ("refund_pending", "refunded"):
        if not all(settlement[k] for k in ("refund_amount_minor", "refund_recipient", "refund_asset", "refund_cap_minor", "refund_reconciliation_json")):
            _fail("refund state lacks typed refund terms and reconciliation")
        reconciliation = _json(settlement["refund_reconciliation_json"])
        if not _timestamp(reconciliation.get("consensus_timestamp")):
            _fail("refund reconciliation lacks consensus timestamp")
        if settlement["refund_recipient"] != settlement["payer"] or settlement["refund_asset"] != settlement["asset"]:
            _fail("refund recipient or asset does not match payer and settlement asset")
        if int(settlement["refund_amount_minor"]) > int(settlement["observed_amount_minor"]) or int(settlement["refund_amount_minor"]) > int(settlement["refund_cap_minor"]):
            _fail("refund amount exceeds settlement amount or configured cap")
    if settlement["status"] == "refunded" and not settlement["refund_tx_id"]:
        _fail("refunded settlement lacks refund transaction")
    if settlement["status"] == "refund_failed" and not settlement["refund_error"]:
        _fail("refund_failed settlement lacks refund_error")


def _check_result(conn: sqlite3.Connection, result, resolver) -> None:
    quote = _row(conn, "SELECT * FROM quote WHERE id=? AND run_id=? AND request_id=?", (result["quote_id"], result["run_id"], result["request_id"]))
    request = _row(conn, "SELECT * FROM service_request WHERE id=? AND run_id=?", (result["request_id"], result["run_id"]))
    if quote is None or request is None or quote["buyer_id"] != request["buyer_id"]:
        _fail("result request and quote do not agree")
    if result["result_sha256"] != digest(_json(result["canonical_json"])):
        _fail("result canonical bytes do not match result_sha256")
    observation = _json(result["source_observation_json"])
    required = {"fresh", "requeried", "within_tolerance", "source_block_reference", "observed_at"}
    if set(observation) != required or observation["fresh"] != bool(result["source_fresh"]) or observation["requeried"] != bool(result["source_requeried"]) or observation["within_tolerance"] != bool(result["within_tolerance"]) or observation["source_block_reference"] != result["source_block_reference"] or observation["observed_at"] != result["source_observed_at"]:
        _fail("source observation does not match typed result columns")
    if result["delivery_state"] == "delivered":
        settlement = _row(conn, "SELECT * FROM settlement WHERE id=? AND run_id=? AND quote_id=?", (result["settlement_id"], result["run_id"], result["quote_id"]))
        if settlement is None or settlement["status"] != "confirmed":
            _fail("delivered result requires confirmed settlement")
        _check_settlement(conn, settlement, resolver)
        event = _row(conn, "SELECT * FROM audit_event WHERE id=? AND run_id=?", (result["hcs_event_id"], result["run_id"]))
        if event is None or event["state"] != "observed" or event["event_type"] != "result_delivered" or event["tx_id"] is None or event["observed_at"] is None or event["payload_digest"] != result["result_sha256"]:
            _fail("delivery event is not observed and bound to the result hash")
        if not (result["verification_state"] == "verified" and result["source_fresh"] == 1 and result["source_requeried"] == 1 and result["within_tolerance"] == 1):
            _fail("delivered result lacks independent fresh verification")
    if result["delivery_state"] == "refunded":
        settlement = _row(conn, "SELECT * FROM settlement WHERE id=? AND run_id=? AND quote_id=?", (result["settlement_id"], result["run_id"], result["quote_id"]))
        if settlement is None or settlement["status"] != "refunded":
            _fail("refunded result requires refunded settlement")


def _check_qualification(conn: sqlite3.Connection, qualification, resolver) -> None:
    if qualification["status"] != "qualified":
        return
    settlement = _row(conn, "SELECT * FROM settlement WHERE id=? AND run_id=?", (qualification["settlement_id"], qualification["run_id"]))
    if settlement is None or settlement["status"] != "confirmed" or not settlement["tx_id"]:
        _fail("qualified counterparty needs confirmed settlement")
    request = _row(conn, "SELECT r.* FROM service_request r JOIN quote q ON q.request_id=r.id AND q.run_id=r.run_id WHERE q.id=? AND q.run_id=?", (settlement["quote_id"], settlement["run_id"]))
    if request is None or request["request_digest"] != qualification["request_digest"] or qualification["buyer_id"] != settlement["payer"]:
        _fail("qualification request digest or buyer is not tied to settlement")
    if qualification["buyer_id"] in BUILDER_ACCOUNTS or qualification["buyer_id"] not in KNOWN_COUNTERPARTIES:
        _fail("qualification buyer is not in the operator known-counterparty list")
    evidence = _json(qualification["independence_evidence_json"])
    if set(evidence) != {"known_counterparty", "attestation", "attestation_digest"} or evidence["known_counterparty"] is not True:
        _fail("qualification evidence must use the canonical known-counterparty shape")
    attestation = evidence["attestation"]
    if not isinstance(attestation, dict) or set(attestation) != {"name_or_team", "contact_handle", "date", "method"} or any(not attestation[k] for k in attestation):
        _fail("qualification attestation is incomplete")
    att_digest = digest(attestation)
    if qualification["attestation_digest"] != att_digest or evidence["attestation_digest"] != att_digest or qualification["independence_evidence_digest"] != digest(evidence):
        _fail("qualification attestation or independence digest does not verify")
    proof = {"buyer_id": settlement["payer"], "request_digest": qualification["request_digest"], "settlement_tx_id": settlement["tx_id"], "attestation_digest": att_digest}
    if qualification["proof_digest"] != digest(proof):
        _fail("qualification proof digest does not verify")
    if qualification["signer"] != qualification["buyer_id"]:
        _fail("qualification signer is not the buyer")
    verify_ed25519(qualification["signature"], qualification["proof_digest"], qualification["signer"], resolver)


def _check_defi(conn: sqlite3.Connection, action) -> None:
    expected_action = action_digest(action["network"], action["action_type"], action["target"], action["action_selector"], action["asset"], action["amount_minor"], _json(action["proposal_json"]).get("nonce", ""), _json(action["proposal_json"]).get("expiry", ""))
    if action["action_digest"] != expected_action:
        _fail("DeFi action digest is not derived from canonical action fields")
    if action["status"] == "proposed":
        return
    policy = _row(conn, "SELECT * FROM policy_decision WHERE id=? AND run_id=?", (action["policy_decision_id"], action["run_id"]))
    if policy is None:
        _fail("DeFi policy decision is missing")
    expected_decision = {"rejected": "reject", "held": "hold", "allowed": "allow", "submitted": "allow", "confirmed": "allow", "failed": "allow"}.get(action["status"])
    if policy["decision"] != expected_decision or action["decision"] != expected_decision or policy["action_digest"] != action["action_digest"]:
        _fail("DeFi status, decision, and policy do not agree")
    for key, other in (("action_type", "action_type"), ("action_selector", "action_selector"), ("amount_minor", "amount_minor"), ("asset", "asset"), ("target", "target"), ("network", "network")):
        if policy[key] != action[other]:
            _fail("DeFi policy economics do not match action")
    if action["status"] in ("rejected", "held", "confirmed"):
        event = _row(conn, "SELECT * FROM audit_event WHERE id=? AND run_id=?", (action["hcs_event_id"], action["run_id"]))
        if event is None or event["state"] != "observed" or event["tx_id"] is None or event["observed_at"] is None or event["event_type"] != "defi" or event["subject_digest"] != action["action_digest"]:
            _fail("DeFi state lacks observed transaction-backed HCS evidence")
    if action["status"] == "confirmed":
        receipt, obs = _json(action["execution_receipt_json"]), _json(action["execution_observation_json"])
        required_receipt = {"tx_id", "action_digest", "amount_in", "amount_out", "consensus_timestamp"}
        if set(receipt) != required_receipt or receipt["tx_id"] != action["execution_tx_id"] or receipt["action_digest"] != action["action_digest"] or receipt["amount_in"] != action["amount_minor"] or int(receipt["amount_out"]) < int(action["min_out"]) or not _timestamp(receipt["consensus_timestamp"]):
            _fail("confirmed DeFi receipt is not bound to transaction memo and amounts")
        if set(obs) != {"verified", "tx_id", "consensus_timestamp"} or obs["verified"] is not True or obs["tx_id"] != action["execution_tx_id"] or not _timestamp(obs["consensus_timestamp"]):
            _fail("confirmed DeFi observation is not typed and transaction-bound")
    if action["status"] == "failed" and not action["failure_reason"]:
        _fail("failed DeFi action lacks failure reason")


def _check_hcs_links(conn: sqlite3.Connection, run_id: str) -> None:
    for row in _all(conn, "SELECT * FROM policy_decision WHERE run_id=? AND hcs_event_id IS NOT NULL", (run_id,)):
        event = _row(conn, "SELECT * FROM audit_event WHERE id=? AND run_id=?", (row["hcs_event_id"], run_id))
        if event is None or event["event_type"] != "policy" or event["subject_digest"] != row["action_digest"]:
            _fail("policy HCS link is unrelated")
    for row in _all(conn, "SELECT * FROM ledger_event WHERE run_id=?", (run_id,)):
        event = _row(conn, "SELECT * FROM audit_event WHERE id=? AND run_id=?", (row["audit_event_id"], run_id))
        if event is None or event["event_type"] != "ledger" or event["subject_digest"] != row["evidence_hash"]:
            _fail("ledger HCS link is unrelated")
    for row in _all(conn, "SELECT * FROM defi_action WHERE run_id=? AND hcs_event_id IS NOT NULL", (run_id,)):
        event = _row(conn, "SELECT * FROM audit_event WHERE id=? AND run_id=?", (row["hcs_event_id"], run_id))
        if event is None or event["event_type"] != "defi" or event["subject_digest"] != row["action_digest"]:
            _fail("DeFi HCS link is unrelated")


def _check_identity(conn: sqlite3.Connection) -> None:
    for row in _all(conn, "SELECT * FROM agent_identity"):
        if row["identity_type"] == "root" and row["parent_id"] is not None:
            _fail("root identity has a parent")
        if row["identity_type"] == "agent":
            parent = _row(conn, "SELECT * FROM agent_identity WHERE id=? AND network=?", (row["parent_id"], row["network"]))
            if parent is None or parent["identity_type"] != "root":
                _fail("agent identity lacks same-network root parent")
    for row in _all(conn, "SELECT * FROM identity_record WHERE live=1"):
        if row["readback_status"] != "resolved" or not row["tx_ref"] or not row["block_hash"]:
            _fail("live identity record lacks read-back evidence")


def _check_registry(conn: sqlite3.Connection, run_id: str) -> None:
    used = []
    for row in _all(conn, "SELECT network,tx_id,refund_tx_id,id FROM settlement WHERE run_id=?", (run_id,)):
        for field, use in (("tx_id", "settlement_payment"), ("refund_tx_id", "settlement_refund")):
            if row[field]: used.append((row["network"], row[field], use, row["id"]))
    for row in _all(conn, "SELECT network,execution_tx_id,id FROM defi_action WHERE run_id=?", (run_id,)):
        if row["execution_tx_id"]: used.append((row["network"], row["execution_tx_id"], "defi_execution", row["id"]))
    seen = set()
    for network, tx, use, owner in used:
        if (network, tx) in seen:
            _fail("transaction reused across payment, refund, and execution categories")
        seen.add((network, tx))
        reg = _row(conn, "SELECT * FROM chain_tx WHERE network=? AND tx_id=?", (network, tx))
        if reg is None or reg["use_type"] != use or reg["owner_id"] != owner:
            _fail("transaction registry does not match source row")
    for row in _all(conn, "SELECT * FROM ledger_event WHERE run_id=? AND tx_id IS NOT NULL", (run_id,)):
        reg = _row(conn, "SELECT * FROM chain_tx WHERE network=? AND tx_id=?", (row["network"], row["tx_id"]))
        expected = "network_fee" if row["event_type"] == "network_fee" else ("settlement_refund" if row["event_type"] == "refund" else "settlement_payment")
        if reg is None or reg["use_type"] != expected:
            _fail("ledger transaction is not registered as evidence")


def _check_audit_chain(conn: sqlite3.Connection, run_id: str) -> None:
    previous = None
    for row in _all(conn, "SELECT * FROM audit_event WHERE run_id=? ORDER BY sequence_number", (run_id,)):
        payload = _json(row["payload_json"])
        if row["payload_digest"] != digest(payload):
            _fail("audit payload digest mismatch")
        preimage = {"version": row["envelope_version"], "run_id": run_id, "sequence": row["sequence_number"], "event_type": row["event_type"], "prev_hash": row["prev_hash"], "payload_digest": row["payload_digest"]}
        if row["event_hash"] != digest(preimage):
            _fail("audit event hash preimage mismatch")
        if previous is None:
            if row["sequence_number"] != 0 or row["prev_hash"] is not None:
                _fail("audit chain must start at sequence zero")
        elif row["prev_hash"] != previous["event_hash"]:
            _fail("audit chain previous hash mismatch")
        if row["state"] in ("invalid", "stale", "reset"):
            transition_event = _row(conn, "SELECT id FROM audit_event WHERE run_id=? AND event_type='evidence_state_changed' AND json_extract(payload_json,'$.changed_event_id')=? AND json_extract(payload_json,'$.to')=?", (run_id, row["id"], row["state"]))
            if transition_event is None:
                _fail("missing evidence transition event")
        previous = row


def verify_run(conn: sqlite3.Connection, run_id: str, resolve_public_key: Callable[[str], bytes | Ed25519PublicKey | None] | None = None) -> None:
    resolver = resolve_public_key or globals()["resolve_public_key"]
    if _row(conn, "SELECT id FROM demo_run WHERE id=?", (run_id,)) is None:
        _fail("unknown run")
    for row in _all(conn, "SELECT * FROM quote WHERE run_id=?", (run_id,)): _check_quote(conn, row, resolver)
    for row in _all(conn, "SELECT * FROM settlement WHERE run_id=?", (run_id,)): _check_settlement(conn, row, resolver)
    for row in _all(conn, "SELECT * FROM service_result WHERE run_id=?", (run_id,)): _check_result(conn, row, resolver)
    for row in _all(conn, "SELECT * FROM counterparty_qualification WHERE run_id=?", (run_id,)): _check_qualification(conn, row, resolver)
    for row in _all(conn, "SELECT * FROM defi_action WHERE run_id=?", (run_id,)): _check_defi(conn, row)
    _check_hcs_links(conn, run_id)
    _check_identity(conn)
    _check_registry(conn, run_id)
    _check_audit_chain(conn, run_id)


STATE_FIELD = {"quote": "status", "settlement": "status", "service_result": "delivery_state", "defi_action": "status", "audit_event": "state", "ledger_event": "liveness"}
ALLOWED = {
    "quote": {"issued": {"accepted", "rejected", "expired"}},
    "settlement": {"pending": {"confirmed", "failed"}, "confirmed": {"refund_pending"}, "refund_pending": {"refunded", "refund_failed"}, "refund_failed": {"refund_pending"}},
    "service_result": {"pending": {"delivered", "delivery_failed", "refunded"}},
    "defi_action": {"proposed": {"allowed", "rejected", "held"}, "allowed": {"submitted"}, "submitted": {"confirmed", "failed"}},
    "audit_event": {"pending": {"observed", "invalid", "stale", "reset"}, "observed": {"stale", "reset"}},
    "ledger_event": {"unverified": {"live"}, "mocked": {"live"}},
}


def _register_transactions(conn: sqlite3.Connection, table: str, row, old_row=None) -> None:
    fields = []
    if table == "settlement": fields = [("tx_id", "settlement_payment"), ("refund_tx_id", "settlement_refund")]
    if table == "defi_action": fields = [("execution_tx_id", "defi_execution")]
    for field, use_type in fields:
        tx, old = row[field], old_row[field] if old_row is not None else None
        if tx and tx != old:
            try:
                conn.execute("INSERT INTO chain_tx(network,tx_id,use_type,owner_id,created_at) VALUES (?,?,?,?,?)", (row["network"], tx, use_type, row["id"], row["created_at"]))
            except sqlite3.IntegrityError as exc:
                _fail(f"transaction replay: {exc}")


def create_ledger_event(conn: sqlite3.Connection, values: dict[str, Any], *, resolve_public_key=None) -> dict:
    """Transactional ledger creation path. A ledger row references evidence; it is not re-registered."""
    try:
        conn.execute("BEGIN")
        cols = list(values)
        conn.execute(f"INSERT INTO ledger_event({','.join(cols)}) VALUES ({','.join('?' for _ in cols)})", [values[c] for c in cols])
        row = _row(conn, "SELECT * FROM ledger_event WHERE id=?", (values["id"],))
        if row["event_type"] == "network_fee" and row["tx_id"]:
            conn.execute("INSERT INTO chain_tx(network,tx_id,use_type,owner_id,created_at) VALUES (?,?,?,?,?)", (row["network"], row["tx_id"], "network_fee", row["id"], row["created_at"]))
        verify_run(conn, row["run_id"], resolve_public_key)
        conn.commit()
        return dict(row)
    except Exception:
        conn.rollback()
        raise


def transition(conn: sqlite3.Connection, table: str, record_id: str, new_state: str, updates: dict[str, Any] | None = None, *, run_id: str | None = None, resolve_public_key=None) -> dict:
    """The sole state-transition path. Violations roll back and surface as HTTP 409."""
    if table not in STATE_FIELD:
        _fail("state transitions are not supported for this table")
    updates = dict(updates or {})
    field = STATE_FIELD[table]
    conn.row_factory = sqlite3.Row
    current = _row(conn, f"SELECT * FROM {table} WHERE id=?" + (" AND run_id=?" if run_id else ""), (record_id, run_id) if run_id else (record_id,))
    if current is None:
        _fail("unknown state resource")
    if new_state not in ALLOWED[table].get(current[field], set()):
        _fail(f"illegal {table} transition {current[field]} -> {new_state}")
    updates[field] = new_state
    if any(c not in current.keys() for c in updates):
        _fail("unknown transition column")
    try:
        conn.execute("BEGIN")
        assignments = ", ".join(f"{c}=?" for c in updates)
        conn.execute(f"UPDATE {table} SET {assignments} WHERE id=?", [updates[c] for c in updates] + [record_id])
        changed = _row(conn, f"SELECT * FROM {table} WHERE id=?", (record_id,))
        _register_transactions(conn, table, changed, current)
        if table == "audit_event":
            last = _row(conn, "SELECT event_hash, sequence_number FROM audit_event WHERE run_id=? ORDER BY sequence_number DESC LIMIT 1", (current["run_id"],))
            payload = {"changed_event_id": record_id, "from": current["state"], "to": new_state}
            payload_digest = digest(payload)
            seq = last["sequence_number"] + 1
            prev_hash = last["event_hash"]
            preimage = {"version": 1, "run_id": current["run_id"], "sequence": seq, "event_type": "evidence_state_changed", "prev_hash": prev_hash, "payload_digest": payload_digest}
            conn.execute("INSERT INTO audit_event(id,run_id,envelope_version,event_type,event_hash,topic_id,sequence_number,prev_hash,payload_json,payload_digest,subject_digest,state) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", (f"transition-{record_id}-{seq}", current["run_id"], 1, "evidence_state_changed", digest(preimage), current["topic_id"], seq, prev_hash, json.dumps(payload, separators=(",", ":")), payload_digest, digest({"event_id": record_id}), "pending"))
        verify_run(conn, changed["run_id"], resolve_public_key)
        conn.commit()
        return dict(changed)
    except Exception:
        conn.rollback()
        raise
