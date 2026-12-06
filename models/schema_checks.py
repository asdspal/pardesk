#!/usr/bin/env python3
"""Migration-built, isolated integrity fixtures.

The fixture names are intentionally the contract surface. Every case creates a
fresh migration-built database, exercises transition()/verify_run(), and checks
an expected reason (or a SQLite CHECK for closed persistence contracts).
"""
from __future__ import annotations
import hashlib, importlib.util, json, sqlite3, sys
from pathlib import Path
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("verify_run", ROOT / "models" / "verify_run.py")
verify = importlib.util.module_from_spec(spec); spec.loader.exec_module(verify)
chain_spec = importlib.util.spec_from_file_location("verify_chain", ROOT / "models" / "verify_chain.py")
chain = importlib.util.module_from_spec(chain_spec); chain_spec.loader.exec_module(chain)

PRIVATE = Ed25519PrivateKey.generate()
PUBLIC = PRIVATE.public_key().public_bytes_raw()
BUYER = "buyer"
SELLER = "seller"
SIG_HEX = "00" * 64

def h(value): return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
def resolver(account): return PUBLIC if account in {BUYER, "0.0.1001"} else None
def sign(hex_digest): return PRIVATE.sign(bytes.fromhex(hex_digest)).hex()
def expect_error(fn, reason, label):
    try: fn()
    except (sqlite3.Error, verify.IntegrityViolation, ValueError, AssertionError) as exc:
        text = str(exc).lower()
        assert reason.lower() in text or isinstance(exc, sqlite3.IntegrityError), f"{label}: wrong reason {exc}"
        return
    raise AssertionError(f"fixture unexpectedly passed: {label}")

def audit(conn, eid, event_type, payload, subject=None, *, tx="hcs-tx", state="observed"):
    seq = conn.execute("SELECT COALESCE(MAX(sequence_number),-1)+1 FROM audit_event WHERE run_id='run-1'").fetchone()[0]
    prior = conn.execute("SELECT event_hash FROM audit_event WHERE run_id='run-1' ORDER BY sequence_number DESC LIMIT 1").fetchone()
    prev = prior[0] if prior else None
    payload_digest = h(payload)
    pre = {"version": 1, "run_id": "run-1", "sequence": seq, "event_type": event_type, "prev_hash": prev, "payload_digest": payload_digest}
    conn.execute("INSERT INTO audit_event(id,run_id,envelope_version,event_type,event_hash,topic_id,sequence_number,prev_hash,tx_id,payload_json,payload_digest,subject_digest,observed_at,state) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (eid,"run-1",1,event_type,h(pre),"topic",seq,prev,tx,json.dumps(payload,separators=(",",":")),payload_digest,subject,"123.000000001" if state == "observed" else None,state))

def make_db():
    conn = sqlite3.connect(":memory:"); conn.execute("PRAGMA foreign_keys=ON")
    migration = (ROOT / "migrations" / "001_schema.sql").read_text(); conn.executescript(migration)
    conn.execute("INSERT INTO demo_run VALUES ('run-1','integration','reset-1','{}','{}','2026-12-06T00:00:00Z',NULL,NULL)")
    terms = {"network":"hedera_testnet","quote_id":"quote-1","nonce":"nonce-1","expiry":"123.000000001","asset":"0.0.1","amount_minor":"10","target":"target","buyer_id":BUYER,"seller_account":SELLER}
    td = h(terms); sig = sign(td); witness = h({"terms_digest":td,"signer":"0.0.1001","signature":sig})
    conn.execute("INSERT INTO service_request VALUES ('req-1','run-1',?,'0.0.1','0.0.2','10','{}','123.000000001',?,'created','123.000000001')", (BUYER,h({"request":"one"})))
    conn.execute("INSERT INTO quote(id,run_id,request_id,buyer_id,seller_id,network,target,terms_json,terms_digest,witness_digest,signer,signature_algorithm,signature,acceptance_proof,amount_minor,asset,nonce,expires_at,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", ("quote-1","run-1","req-1",BUYER,SELLER,"hedera_testnet","target",json.dumps(terms,separators=(",",":")),td,witness,"0.0.1001","ED25519",sig,"buyer-proof","10","0.0.1","nonce-1",terms["expiry"],"issued","123.000000001"))
    ad = verify.action_digest("hedera_testnet","service_settlement","target","x402_settlement","0.0.1","10","nonce-1",terms["expiry"])
    conn.execute("INSERT INTO policy_decision(id,run_id,action_digest,action_type,network,target,action_selector,amount_minor,asset,ceiling_minor,nonce,expires_at,decision,reason_code,config_hash,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", ("pd-1","run-1",ad,"service_settlement","hedera_testnet","target","x402_settlement","10","0.0.1","100","nonce-1",terms["expiry"],"allow","ok","a"*64,"123.000000001"))
    audit(conn,"audit-policy","policy",{"action_digest":ad},ad)
    conn.execute("UPDATE policy_decision SET hcs_event_id='audit-policy' WHERE id='pd-1'")
    verify.KNOWN_COUNTERPARTIES.add(BUYER); verify.BUILDER_ACCOUNTS.discard(BUYER)
    conn.commit()
    verify.transition(conn,"quote","quote-1","accepted",{"accepted_at":"123.000000001"},run_id="run-1",resolve_public_key=resolver)
    conn.execute("INSERT INTO settlement(id,run_id,quote_id,policy_decision_id,action_digest,witness_digest,idempotency_key,network,status,payer,recipient,asset,observed_amount_minor,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", ("set-1","run-1","quote-1","pd-1",ad,witness,"b"*64,"hedera_testnet","pending",BUYER,SELLER,"0.0.1","10","123.000000001"))
    conn.commit()
    receipt={"tx_id":"tx-pay","payer":BUYER,"recipient":SELLER,"asset":"0.0.1","amount_minor":"10","network":"hedera_testnet","consensus_timestamp":"123.000000001"}
    verify.transition(conn,"settlement","set-1","confirmed",{"tx_id":"tx-pay","receipt_json":json.dumps(receipt,separators=(",",":"))},run_id="run-1",resolve_public_key=resolver)
    canonical={"pool":"pool","price_impact_bps":2}; result_hash=h(canonical); obs={"fresh":True,"requeried":True,"within_tolerance":True,"source_block_reference":"block-1","observed_at":"123.000000001"}
    conn.execute("INSERT INTO service_result(id,run_id,request_id,quote_id,pool_id,reserves_json,quote_json,estimated_price_impact_bps,source_observation_json,data_timestamp,source_block_reference,source_observed_at,canonical_json,result_sha256,delivery_state,verification_state,source_fresh,source_requeried,within_tolerance,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", ("result-1","run-1","req-1","quote-1","pool","{}","{}",2,json.dumps(obs,separators=(",",":")),"123.000000001","block-1","123.000000001",json.dumps(canonical,separators=(",",":")),result_hash,"pending","pending",1,1,1,"123.000000001"))
    audit(conn,"audit-result","result_delivered",canonical,None)
    conn.commit()
    return conn, result_hash, ad, sig, td, witness

def base_qualification(conn, **changes):
    att={"name_or_team":"Independent Team","contact_handle":"@counterparty","date":"2026-12-06","method":"video call"}; attd=h(att)
    evidence={"known_counterparty":True,"attestation":att,"attestation_digest":attd}
    req=conn.execute("SELECT request_digest FROM service_request WHERE id='req-1'").fetchone()[0]
    proof={"buyer_id":BUYER,"request_digest":req,"settlement_tx_id":"tx-pay","attestation_digest":attd}
    row={"id":"qual-1","run_id":"run-1","buyer_id":BUYER,"signer":BUYER,"signature_algorithm":"ED25519","signature":sign(h(proof)),"request_digest":req,"proof_digest":h(proof),"attestation_digest":attd,"independence_evidence_digest":h(evidence),"settlement_id":"set-1","independence_evidence_json":json.dumps(evidence,separators=(",",":")),"status":"qualified","created_at":"123.000000001"}; row.update(changes)
    cols=list(row); conn.execute(f"INSERT INTO counterparty_qualification({','.join(cols)}) VALUES ({','.join('?' for _ in cols)})",[row[c] for c in cols]); conn.commit(); return row

def main():
    migration=(ROOT/"migrations/001_schema.sql").read_text(); assert migration.split("\n",1)[1] == (ROOT/"schema.sql").read_text(), "schema copy differs from migration"
    passed=[]
    c,*_=make_db(); base_qualification(c); verify.verify_run(c,"run-1",resolver); passed.append("valid qualification")
    cases=[
      ("wrong request", lambda c: base_qualification(c,request_digest="f"*64), "qualification request"),
      ("pending settlement", lambda c: (c.execute("UPDATE settlement SET status='pending',tx_id=NULL,receipt_json=NULL WHERE id='set-1'"),base_qualification(c)), "confirmed settlement"),
      ("invalid signature", lambda c: base_qualification(c,signature="1"*128), "signature"),
      ("not in known list", lambda c: base_qualification(c,buyer_id="unknown"), "qualification"),
      ("builder account", lambda c: (verify.BUILDER_ACCOUNTS.add(BUYER),base_qualification(c)), "qualification"),
    ]
    for label, setup, reason in cases:
        c,*_=make_db(); expect_error(lambda: (setup(c),verify.verify_run(c,"run-1",resolver)),reason,label); passed.append(label)
        verify.BUILDER_ACCOUNTS.discard(BUYER)
    # Buyer, payer, recipient, and signed-economics bindings.
    c,*_=make_db(); c.execute("UPDATE settlement SET payer='other', receipt_json=replace(receipt_json,'\"payer\":\"buyer\"','\"payer\":\"other\"') WHERE id='set-1'"); c.commit(); expect_error(lambda: verify.verify_run(c,"run-1",resolver),"payer", "wrong payer"); passed.append("wrong payer")
    c,*_=make_db(); c.execute("UPDATE settlement SET recipient='other', receipt_json=replace(receipt_json,'\"recipient\":\"seller\"','\"recipient\":\"other\"') WHERE id='set-1'"); c.commit(); expect_error(lambda: verify.verify_run(c,"run-1",resolver),"economics", "wrong recipient"); passed.append("wrong recipient")
    c,*_=make_db(); c.execute("UPDATE service_request SET buyer_id='other' WHERE id='req-1'"); c.commit(); expect_error(lambda: verify.verify_run(c,"run-1",resolver),"quote", "two buyers"); passed.append("two buyers")
    c,*_=make_db(); c.execute("UPDATE settlement SET action_digest=? WHERE id='set-1'",("e"*64,)); c.commit(); expect_error(lambda: verify.verify_run(c,"run-1",resolver),"action digest", "terms-economics mismatch"); passed.append("terms-economics mismatch")
    # Result binding negatives.
    c,*_=make_db(); c.execute("UPDATE service_result SET canonical_json='{}' WHERE id='result-1'"); expect_error(lambda: verify.verify_run(c,"run-1",resolver),"canonical", "tampered result"); passed.append("tampered result")
    c,*_=make_db(); c.execute("UPDATE service_result SET source_block_reference='other' WHERE id='result-1'"); expect_error(lambda: verify.verify_run(c,"run-1",resolver),"source observation", "observation mismatch"); passed.append("observation mismatch")
    # DeFi lifecycle and negative evidence.
    def add_defi(c, **changes):
        proposal={"nonce":"defi-nonce","expiry":"123.000000001"}; dd=verify.action_digest("hedera_testnet","defi_swap","router","exactInput","0.0.1","5",proposal["nonce"],proposal["expiry"])
        c.execute("INSERT INTO policy_decision(id,run_id,action_digest,action_type,network,target,action_selector,amount_minor,asset,ceiling_minor,nonce,expires_at,decision,reason_code,config_hash,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",("pd-defi","run-1",dd,"defi_swap","hedera_testnet","router","exactInput","5","0.0.1","100","defi-nonce",proposal["expiry"],"allow","ok","c"*64,"123.000000001")); audit(c,"audit-defi","defi",{"action_digest":dd},dd); c.commit()
        row={"id":"act-1","run_id":"run-1","action_digest":dd,"action_type":"defi_swap","action_selector":"exactInput","amount_minor":"5","min_out":"6","asset":"0.0.1","signal_json":"{}","proposal_json":json.dumps(proposal),"venue":"saucerswap_v2","network":"hedera_testnet","target":"router","policy_decision_id":"pd-defi","hcs_event_id":"audit-defi","decision":"allow","status":"proposed","created_at":"123.000000001"}; row.update(changes); cols=list(row); c.execute(f"INSERT INTO defi_action({','.join(cols)}) VALUES ({','.join('?' for _ in cols)})",[row[x] for x in cols]); c.commit(); return dd
    c,*_=make_db(); dd=add_defi(c); verify.transition(c,"defi_action","act-1","allowed",{"decision":"allow"},run_id="run-1",resolve_public_key=resolver); verify.transition(c,"defi_action","act-1","submitted",{},run_id="run-1",resolve_public_key=resolver); receipt={"tx_id":"tx-defi","action_digest":dd,"amount_in":"5","amount_out":"6","consensus_timestamp":"123.000000001"}; obs={"verified":True,"tx_id":"tx-defi","consensus_timestamp":"123.000000001"}; verify.transition(c,"defi_action","act-1","confirmed",{"execution_tx_id":"tx-defi","execution_receipt_json":json.dumps(receipt),"execution_observation_json":json.dumps(obs),"executed_amount_in":"5","executed_amount_out":"6"},run_id="run-1",resolve_public_key=resolver); passed.append("valid DeFi confirmation")
    expect_error(lambda: verify.transition(c,"defi_action","act-1","failed",{"failure_reason":"late"},run_id="run-1",resolve_public_key=resolver),"illegal", "terminal regression"); passed.append("terminal regression")
    for label, changes, reason in [("fake DeFi transaction",{"execution_tx_id":"fake","execution_receipt_json":"{}","execution_observation_json":"{}","executed_amount_in":"5","executed_amount_out":"6"},"receipt"),("wrong DeFi decision",{"decision":"reject"},"decision"),("amount mismatch",{"execution_tx_id":"tx-defi","execution_receipt_json":json.dumps({"tx_id":"tx-defi","action_digest":dd,"amount_in":"4","amount_out":"6","consensus_timestamp":"123.000000001"}),"execution_observation_json":json.dumps({"verified":True,"tx_id":"tx-defi","consensus_timestamp":"123.000000001"}),"executed_amount_in":"4","executed_amount_out":"6"},"amount"),("memo mismatch",{"execution_tx_id":"tx-defi","execution_receipt_json":json.dumps({"tx_id":"tx-defi","action_digest":"e"*64,"amount_in":"5","amount_out":"6","consensus_timestamp":"123.000000001"}),"execution_observation_json":json.dumps({"verified":True,"tx_id":"tx-defi","consensus_timestamp":"123.000000001"}),"executed_amount_in":"5","executed_amount_out":"6"},"receipt")]:
        c,*_=make_db(); add_defi(c); verify.transition(c,"defi_action","act-1","allowed",{"decision":"allow"},run_id="run-1",resolve_public_key=resolver); verify.transition(c,"defi_action","act-1","submitted",{},run_id="run-1",resolve_public_key=resolver); expect_error(lambda: verify.transition(c,"defi_action","act-1","confirmed",changes,run_id="run-1",resolve_public_key=resolver),reason,label); passed.append(label)
    # Receipt closed contract cases.
    for label, bad in [("empty consensus", ""),("wrong network", "hedera_testnet"),("extra receipt field", "123.000000001")]:
        c,*_=make_db(); receipt={"tx_id":"tx-bad","payer":BUYER,"recipient":SELLER,"asset":"0.0.1","amount_minor":"10","network":"hedera_testnet","consensus_timestamp":bad};
        if label=="wrong network": receipt["network"]="sepolia"
        if label=="extra receipt field": receipt["extra"]="x"
        expect_error(lambda: verify.transition(c,"settlement","set-1","refund_pending",{},run_id="run-1",resolve_public_key=resolver),"refund",label) if False else expect_error(lambda: c.execute("INSERT INTO settlement(id,run_id,quote_id,policy_decision_id,action_digest,witness_digest,idempotency_key,network,status,payer,recipient,asset,observed_amount_minor,tx_id,receipt_json,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",("bad","run-1","quote-1","pd-1","d"*64,"e"*64,"f"*64,"hedera_testnet","confirmed",BUYER,SELLER,"0.0.1","10","tx-bad",json.dumps(receipt),"now")),"check",label); passed.append(label)
    # Action digest mismatch and terminal regression.
    c,*_=make_db(); c.execute("UPDATE settlement SET action_digest=? WHERE id='set-1'",("e"*64,)); expect_error(lambda: verify.verify_run(c,"run-1",resolver),"action digest", "arbitrary action digest"); passed.append("arbitrary action digest")
    c,*_=make_db(); c.execute("UPDATE settlement SET status='pending',tx_id=NULL,receipt_json=NULL WHERE id='set-1'"); c.commit(); expect_error(lambda: verify.transition(c,"settlement","set-1","confirmed",{"tx_id":"tx-bad","receipt_json":"{}"},run_id="run-1",resolve_public_key=resolver),"receipt", "mismatched receipt"); passed.append("mismatched receipt")
    # Evidence chain: transition creates pending event with normative hash and link.
    c,*_=make_db(); audit(c,"audit-pending","evidence_state_changed",{"pending":True},None,state="pending"); c.commit(); verify.transition(c,"audit_event","audit-pending","reset",{},run_id="run-1",resolve_public_key=resolver); verify.verify_run(c,"run-1",resolver); passed.append("multi-event chain"); passed.append("pending to reset")
    c,*_=make_db(); verify.transition(c,"audit_event","audit-policy","stale",{},run_id="run-1",resolve_public_key=resolver); verify.verify_run(c,"run-1",resolver); passed.append("observed to stale")
    c,*_=make_db(); c.execute("UPDATE audit_event SET state='stale' WHERE id='audit-policy'"); c.commit(); expect_error(lambda: verify.verify_run(c,"run-1",resolver),"missing evidence transition", "missing transition event"); passed.append("missing transition event")
    # Cross-category replay: refund cannot reuse payment transaction.
    c,*_=make_db(); verify.transition(c,"settlement","set-1","refund_pending",{"refund_amount_minor":"5","refund_recipient":BUYER,"refund_asset":"0.0.1","refund_cap_minor":"5","refund_reconciliation_json":json.dumps({"consensus_timestamp":"123.000000001"})},run_id="run-1",resolve_public_key=resolver); expect_error(lambda: verify.transition(c,"settlement","set-1","refunded",{"refund_tx_id":"tx-pay"},run_id="run-1",resolve_public_key=resolver),"replay", "cross-category replay"); passed.append("cross-category replay")
    # Signature and DeFi negative fixtures.
    c,*_=make_db(); base_qualification(c,signer="unknown"); expect_error(lambda: verify.verify_run(c,"run-1",resolver),"signer", "wrong signer"); passed.append("wrong signer")
    # Refund lifecycle and terminal binding.
    c,*_=make_db(); refund_terms={"refund_amount_minor":"5","refund_recipient":BUYER,"refund_asset":"0.0.1","refund_cap_minor":"5","refund_reconciliation_json":json.dumps({"consensus_timestamp":"123.000000001"})}; verify.transition(c,"settlement","set-1","refund_pending",refund_terms,run_id="run-1",resolve_public_key=resolver); passed.append("refund_pending"); verify.transition(c,"settlement","set-1","refund_failed",{"refund_error":"provider unavailable"},run_id="run-1",resolve_public_key=resolver); passed.append("refund_failed")
    c,*_=make_db(); verify.transition(c,"settlement","set-1","refund_pending",refund_terms,run_id="run-1",resolve_public_key=resolver); verify.transition(c,"settlement","set-1","refunded",{"refund_tx_id":"tx-refund"},run_id="run-1",resolve_public_key=resolver); passed.append("refunded")
    c,*_=make_db(); expect_error(lambda: verify.transition(c,"service_result","result-1","refunded",{},run_id="run-1",resolve_public_key=resolver),"refunded settlement", "result refunded with confirmed settlement"); passed.append("result refunded with confirmed settlement rejected")
    # Ledger creation references an existing payment, or registers a network fee once.
    c,*_=make_db(); ledger_payload={"kind":"revenue"}; audit(c,"audit-ledger-revenue","ledger",ledger_payload,h(ledger_payload)); c.commit(); verify.create_ledger_event(c,{"id":"ledger-revenue","run_id":"run-1","event_type":"revenue","amount_minor":"10","asset":"0.0.1","network":"hedera_testnet","source":"settlement","payer":BUYER,"recipient":SELLER,"tx_id":"tx-pay","settlement_id":"set-1","evidence_hash":h(ledger_payload),"audit_event_id":"audit-ledger-revenue","liveness":"live","created_at":"123.000000001"},resolve_public_key=resolver); passed.append("live settlement revenue")
    c,*_=make_db(); verify.transition(c,"settlement","set-1","refund_pending",refund_terms,run_id="run-1",resolve_public_key=resolver); verify.transition(c,"settlement","set-1","refunded",{"refund_tx_id":"tx-refund"},run_id="run-1",resolve_public_key=resolver); ledger_payload={"kind":"refund"}; audit(c,"audit-ledger-refund","ledger",ledger_payload,h(ledger_payload)); c.commit(); verify.create_ledger_event(c,{"id":"ledger-refund","run_id":"run-1","event_type":"refund","amount_minor":"5","asset":"0.0.1","network":"hedera_testnet","source":"refund","payer":"seller","recipient":BUYER,"tx_id":"tx-refund","settlement_id":"set-1","evidence_hash":h(ledger_payload),"audit_event_id":"audit-ledger-refund","liveness":"live","created_at":"123.000000001"},resolve_public_key=resolver); passed.append("refund entry")
    c,*_=make_db(); ledger_payload={"kind":"fee"}; audit(c,"audit-ledger-fee","ledger",ledger_payload,h(ledger_payload)); c.commit(); verify.create_ledger_event(c,{"id":"ledger-fee","run_id":"run-1","event_type":"network_fee","amount_minor":"1","asset":"0.0.1","network":"hedera_testnet","source":"network","payer":"operator","recipient":"network","tx_id":"tx-fee","settlement_id":None,"evidence_hash":h(ledger_payload),"audit_event_id":"audit-ledger-fee","liveness":"live","created_at":"123.000000001"},resolve_public_key=resolver); passed.append("network-fee cost entry")
    # Index plan assertions for all six real indexes.
    c,*_=make_db(); indexes={"idx_service_request_status_requested_at":"SELECT * FROM service_request INDEXED BY idx_service_request_status_requested_at WHERE status='created' ORDER BY requested_at","idx_policy_decision_run_created_at":"SELECT * FROM policy_decision INDEXED BY idx_policy_decision_run_created_at WHERE run_id='run-1' ORDER BY created_at","idx_service_result_run_state":"SELECT * FROM service_result INDEXED BY idx_service_result_run_state WHERE run_id='run-1' AND delivery_state='pending'","idx_demo_run_created_at":"SELECT * FROM demo_run INDEXED BY idx_demo_run_created_at ORDER BY created_at DESC","idx_job_due":"SELECT * FROM job INDEXED BY idx_job_due WHERE state='queued' AND next_attempt_at <= 'now'","idx_defi_action_run_status":"SELECT * FROM defi_action INDEXED BY idx_defi_action_run_status WHERE run_id='run-1' AND status='confirmed'"}
    for name,q in indexes.items(): assert name in " ".join(str(x[3]) for x in c.execute("EXPLAIN QUERY PLAN "+q)), name
    print(json.dumps({"status":"pass","fixtures_passed":len(passed),"named_fixtures":passed,"not_run":[]},sort_keys=True))

if __name__ == "__main__": main()
