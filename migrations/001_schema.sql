-- generated from the single source migration
PRAGMA foreign_keys = ON;
PRAGMA user_version = 3;

-- Single source of truth: migrations/001_schema.sql. Cross-record authorization is
-- deliberately checked by models/verify_run.py, not by cross-table SQL triggers.
CREATE TABLE demo_run (
  id TEXT PRIMARY KEY,
  environment TEXT NOT NULL CHECK (environment IN ('local','integration','public_demo')),
  reset_marker TEXT NOT NULL,
  live_mock_map_json TEXT NOT NULL CHECK (json_valid(live_mock_map_json)),
  public_evidence_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(public_evidence_json)),
  created_at TEXT NOT NULL,
  ended_at TEXT,
  private_purged_at TEXT
);

CREATE TABLE agent_identity (
  id TEXT PRIMARY KEY,
  parent_id TEXT,
  identity_type TEXT NOT NULL CHECK (identity_type IN ('root','agent')),
  name TEXT NOT NULL,
  network TEXT NOT NULL CHECK (network IN ('sepolia','hedera_testnet')),
  node TEXT NOT NULL,
  role TEXT NOT NULL,
  endpoint TEXT,
  record_hash TEXT NOT NULL CHECK (length(record_hash)=64 AND record_hash NOT GLOB '*[^0-9a-f]*'),
  observed_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('unresolved','resolved','stale','rejected')),
  UNIQUE (id, network),
  UNIQUE (name, network, role),
  FOREIGN KEY (parent_id, network) REFERENCES agent_identity(id, network)
);

CREATE TABLE identity_record (
  id TEXT PRIMARY KEY,
  identity_id TEXT NOT NULL,
  record_key TEXT NOT NULL,
  record_value TEXT NOT NULL,
  value_digest TEXT NOT NULL CHECK (length(value_digest)=64 AND value_digest NOT GLOB '*[^0-9a-f]*'),
  network TEXT NOT NULL CHECK (network IN ('sepolia','hedera_testnet')),
  tx_ref TEXT,
  block_hash TEXT,
  observed_at TEXT NOT NULL,
  readback_status TEXT NOT NULL CHECK (readback_status IN ('unresolved','resolved','stale','rejected')),
  live INTEGER NOT NULL CHECK (live IN (0,1)),
  UNIQUE (identity_id, record_key),
  FOREIGN KEY (identity_id, network) REFERENCES agent_identity(id, network),
  CHECK (live = 0 OR (readback_status='resolved' AND tx_ref IS NOT NULL AND block_hash IS NOT NULL))
);

CREATE TABLE run_agent (
  run_id TEXT NOT NULL,
  identity_id TEXT NOT NULL,
  observation_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(observation_json)),
  observed_at TEXT NOT NULL,
  PRIMARY KEY (run_id, identity_id),
  FOREIGN KEY (run_id) REFERENCES demo_run(id),
  FOREIGN KEY (identity_id) REFERENCES agent_identity(id)
);

CREATE TABLE audit_event (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  envelope_version INTEGER NOT NULL CHECK (envelope_version >= 1),
  event_type TEXT NOT NULL,
  event_hash TEXT NOT NULL UNIQUE CHECK (length(event_hash)=64 AND event_hash NOT GLOB '*[^0-9a-f]*'),
  topic_id TEXT NOT NULL,
  sequence_number INTEGER NOT NULL CHECK (sequence_number >= 0),
  prev_hash TEXT CHECK (prev_hash IS NULL OR (length(prev_hash)=64 AND prev_hash NOT GLOB '*[^0-9a-f]*')),
  tx_id TEXT,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  payload_digest TEXT NOT NULL CHECK (length(payload_digest)=64 AND payload_digest NOT GLOB '*[^0-9a-f]*'),
  subject_digest TEXT CHECK (subject_digest IS NULL OR (length(subject_digest)=64 AND subject_digest NOT GLOB '*[^0-9a-f]*')),
  observed_at TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','observed','invalid','stale','reset')),
  UNIQUE (id, run_id),
  UNIQUE (run_id, sequence_number),
  FOREIGN KEY (run_id) REFERENCES demo_run(id)
);

CREATE TABLE service_request (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  token_in TEXT NOT NULL,
  token_out TEXT NOT NULL,
  trade_size_minor TEXT NOT NULL CHECK (trade_size_minor <> '' AND trade_size_minor NOT GLOB '*[^0-9]*'),
  private_request_json TEXT,
  requested_at TEXT NOT NULL,
  request_digest TEXT NOT NULL UNIQUE CHECK (length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
  status TEXT NOT NULL CHECK (status IN ('created','quoted','accepted','settled','delivered','delivery_failed','refunded','expired')),
  created_at TEXT NOT NULL,
  UNIQUE (id, run_id),
  FOREIGN KEY (run_id) REFERENCES demo_run(id),
  CHECK (token_in <> token_out)
);

CREATE TABLE quote (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  network TEXT NOT NULL CHECK (network='hedera_testnet'),
  target TEXT NOT NULL,
  terms_json TEXT NOT NULL CHECK (
    json_valid(terms_json)
    AND json_type(terms_json,'$.network')='text'
    AND json_type(terms_json,'$.quote_id')='text'
    AND json_type(terms_json,'$.nonce')='text'
    AND json_type(terms_json,'$.expiry')='text'
    AND json_type(terms_json,'$.asset')='text'
    AND json_type(terms_json,'$.amount_minor')='text'
    AND json_type(terms_json,'$.target')='text'
    AND json_type(terms_json,'$.buyer_id')='text'
    AND json_type(terms_json,'$.seller_account')='text'
  ),
  terms_digest TEXT NOT NULL UNIQUE CHECK (length(terms_digest)=64 AND terms_digest NOT GLOB '*[^0-9a-f]*'),
  witness_digest TEXT CHECK (witness_digest IS NULL OR (length(witness_digest)=64 AND witness_digest NOT GLOB '*[^0-9a-f]*')),
  signer TEXT NOT NULL,
  signature_algorithm TEXT NOT NULL CHECK (signature_algorithm='ED25519'),
  signature TEXT NOT NULL CHECK (length(signature)=128 AND signature NOT GLOB '*[^0-9a-f]*'),
  acceptance_proof TEXT,
  amount_minor TEXT NOT NULL CHECK (amount_minor <> '' AND amount_minor NOT GLOB '*[^0-9]*'),
  asset TEXT NOT NULL,
  nonce TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  rejected_at TEXT,
  reject_reason TEXT,
  status TEXT NOT NULL CHECK (status IN ('issued','accepted','rejected','expired')),
  created_at TEXT NOT NULL,
  UNIQUE (id, run_id),
  UNIQUE (id, run_id, request_id),
  FOREIGN KEY (run_id) REFERENCES demo_run(id),
  FOREIGN KEY (request_id, run_id) REFERENCES service_request(id, run_id),
  CHECK (status <> 'accepted' OR (accepted_at IS NOT NULL AND witness_digest IS NOT NULL AND acceptance_proof IS NOT NULL)),
  CHECK (status <> 'rejected' OR (rejected_at IS NOT NULL AND reject_reason IS NOT NULL))
);

CREATE TABLE policy_decision (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  action_digest TEXT NOT NULL UNIQUE CHECK (length(action_digest)=64 AND action_digest NOT GLOB '*[^0-9a-f]*'),
  action_type TEXT NOT NULL,
  network TEXT NOT NULL CHECK (network IN ('hedera_testnet','sepolia')),
  target TEXT NOT NULL,
  action_selector TEXT NOT NULL,
  amount_minor TEXT NOT NULL CHECK (amount_minor <> '' AND amount_minor NOT GLOB '*[^0-9]*'),
  asset TEXT NOT NULL,
  ceiling_minor TEXT NOT NULL CHECK (ceiling_minor <> '' AND ceiling_minor NOT GLOB '*[^0-9]*'),
  nonce TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('allow','reject','hold')),
  reason_code TEXT NOT NULL,
  config_hash TEXT NOT NULL CHECK (length(config_hash)=64 AND config_hash NOT GLOB '*[^0-9a-f]*'),
  created_at TEXT NOT NULL,
  hcs_event_id TEXT,
  UNIQUE (id, run_id),
  FOREIGN KEY (run_id) REFERENCES demo_run(id),
  FOREIGN KEY (hcs_event_id, run_id) REFERENCES audit_event(id, run_id)
);

CREATE TABLE settlement (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  quote_id TEXT NOT NULL,
  policy_decision_id TEXT NOT NULL,
  action_digest TEXT NOT NULL UNIQUE CHECK (length(action_digest)=64 AND action_digest NOT GLOB '*[^0-9a-f]*'),
  witness_digest TEXT NOT NULL CHECK (length(witness_digest)=64 AND witness_digest NOT GLOB '*[^0-9a-f]*'),
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key)=64 AND idempotency_key NOT GLOB '*[^0-9a-f]*'),
  network TEXT NOT NULL CHECK (network='hedera_testnet'),
  tx_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','confirmed','failed','refund_pending','refunded','refund_failed')),
  payer TEXT NOT NULL,
  recipient TEXT NOT NULL,
  asset TEXT NOT NULL,
  observed_amount_minor TEXT NOT NULL CHECK (observed_amount_minor <> '' AND observed_amount_minor NOT GLOB '*[^0-9]*'),
  receipt_json TEXT CHECK (receipt_json IS NULL OR (json_valid(receipt_json) AND json_type(receipt_json,'$.tx_id')='text' AND json_type(receipt_json,'$.payer')='text' AND json_type(receipt_json,'$.recipient')='text' AND json_type(receipt_json,'$.asset')='text' AND json_type(receipt_json,'$.amount_minor')='text' AND json_type(receipt_json,'$.network')='text' AND json_type(receipt_json,'$.consensus_timestamp')='text' AND json_remove(receipt_json,'$.tx_id','$.payer','$.recipient','$.asset','$.amount_minor','$.network','$.consensus_timestamp')='{}' AND instr(json_extract(receipt_json,'$.consensus_timestamp'),'.') > 1 AND length(json_extract(receipt_json,'$.consensus_timestamp')) - instr(json_extract(receipt_json,'$.consensus_timestamp'),'.') = 9 AND substr(json_extract(receipt_json,'$.consensus_timestamp'),1,instr(json_extract(receipt_json,'$.consensus_timestamp'),'.')-1) NOT GLOB '*[^0-9]*' AND substr(json_extract(receipt_json,'$.consensus_timestamp'),instr(json_extract(receipt_json,'$.consensus_timestamp'),'.')+1) NOT GLOB '*[^0-9]*')),
  refund_tx_id TEXT,
  refund_amount_minor TEXT,
  refund_recipient TEXT,
  refund_asset TEXT,
  refund_cap_minor TEXT,
  refund_error TEXT,
  refund_reconciliation_json TEXT CHECK (refund_reconciliation_json IS NULL OR (json_valid(refund_reconciliation_json) AND json_type(refund_reconciliation_json,'$.consensus_timestamp')='text')),
  created_at TEXT NOT NULL,
  UNIQUE (id, run_id),
  UNIQUE (id, run_id, quote_id),
  FOREIGN KEY (run_id) REFERENCES demo_run(id),
  FOREIGN KEY (quote_id, run_id) REFERENCES quote(id, run_id),
  FOREIGN KEY (policy_decision_id, run_id) REFERENCES policy_decision(id, run_id),
  CHECK (status <> 'confirmed' OR (tx_id IS NOT NULL AND receipt_json IS NOT NULL AND json_extract(receipt_json,'$.tx_id')=tx_id AND json_extract(receipt_json,'$.payer')=payer AND json_extract(receipt_json,'$.recipient')=recipient AND json_extract(receipt_json,'$.asset')=asset AND json_extract(receipt_json,'$.amount_minor')=observed_amount_minor AND json_extract(receipt_json,'$.network')=network)),
  CHECK (status NOT IN ('refund_pending','refunded') OR (refund_amount_minor IS NOT NULL AND refund_recipient IS NOT NULL AND refund_asset IS NOT NULL AND refund_cap_minor IS NOT NULL AND refund_reconciliation_json IS NOT NULL)),
  CHECK (status <> 'refunded' OR (refund_tx_id IS NOT NULL AND refund_error IS NULL)),
  CHECK (status <> 'refund_failed' OR refund_error IS NOT NULL)
);

CREATE TABLE ledger_event (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('revenue','input_cost','capital_movement','network_fee','refund')),
  amount_minor TEXT NOT NULL CHECK (amount_minor <> '' AND amount_minor NOT GLOB '*[^0-9]*'),
  asset TEXT NOT NULL,
  network TEXT NOT NULL CHECK (network IN ('hedera_testnet','sepolia')),
  source TEXT NOT NULL,
  payer TEXT NOT NULL,
  recipient TEXT NOT NULL,
  tx_id TEXT,
  settlement_id TEXT,
  evidence_hash TEXT NOT NULL CHECK (length(evidence_hash)=64 AND evidence_hash NOT GLOB '*[^0-9a-f]*'),
  audit_event_id TEXT NOT NULL,
  liveness TEXT NOT NULL CHECK (liveness IN ('live','mocked','unverified')),
  created_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES demo_run(id),
  FOREIGN KEY (settlement_id, run_id) REFERENCES settlement(id, run_id),
  FOREIGN KEY (audit_event_id, run_id) REFERENCES audit_event(id, run_id),
  CHECK (liveness <> 'live' OR tx_id IS NOT NULL)
);
CREATE UNIQUE INDEX uq_ledger_event_semantic_tx ON ledger_event(event_type, network, tx_id) WHERE tx_id IS NOT NULL;

CREATE TABLE service_result (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  quote_id TEXT NOT NULL,
  settlement_id TEXT,
  pool_id TEXT NOT NULL,
  reserves_json TEXT NOT NULL CHECK (json_valid(reserves_json)),
  quote_json TEXT NOT NULL CHECK (json_valid(quote_json)),
  estimated_price_impact_bps INTEGER NOT NULL CHECK (estimated_price_impact_bps >= 0),
  source_observation_json TEXT NOT NULL CHECK (json_valid(source_observation_json)),
  data_timestamp TEXT NOT NULL,
  source_block_reference TEXT,
  source_observed_at TEXT,
  canonical_json TEXT NOT NULL CHECK (json_valid(canonical_json)),
  private_result_json TEXT,
  source_fresh INTEGER NOT NULL DEFAULT 0 CHECK (source_fresh IN (0,1)),
  source_requeried INTEGER NOT NULL DEFAULT 0 CHECK (source_requeried IN (0,1)),
  within_tolerance INTEGER NOT NULL DEFAULT 0 CHECK (within_tolerance IN (0,1)),
  result_sha256 TEXT NOT NULL CHECK (length(result_sha256)=64 AND result_sha256 NOT GLOB '*[^0-9a-f]*'),
  delivery_state TEXT NOT NULL CHECK (delivery_state IN ('pending','delivered','delivery_failed','refunded')),
  verification_state TEXT NOT NULL CHECK (verification_state IN ('pending','verified','invalid','stale','tampered')),
  hcs_event_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (id, run_id),
  UNIQUE (request_id, run_id),
  UNIQUE (quote_id, run_id, request_id),
  FOREIGN KEY (run_id) REFERENCES demo_run(id),
  FOREIGN KEY (request_id, run_id) REFERENCES service_request(id, run_id),
  FOREIGN KEY (quote_id, run_id, request_id) REFERENCES quote(id, run_id, request_id),
  FOREIGN KEY (settlement_id, run_id, quote_id) REFERENCES settlement(id, run_id, quote_id),
  FOREIGN KEY (hcs_event_id, run_id) REFERENCES audit_event(id, run_id),
  CHECK (delivery_state <> 'delivered' OR (settlement_id IS NOT NULL AND hcs_event_id IS NOT NULL AND verification_state='verified' AND source_fresh=1 AND source_requeried=1 AND within_tolerance=1))
);

CREATE TABLE defi_action (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  action_digest TEXT NOT NULL UNIQUE CHECK (length(action_digest)=64 AND action_digest NOT GLOB '*[^0-9a-f]*'),
  action_type TEXT NOT NULL,
  action_selector TEXT NOT NULL,
  amount_minor TEXT NOT NULL CHECK (amount_minor <> '' AND amount_minor NOT GLOB '*[^0-9]*'),
  min_out TEXT NOT NULL CHECK (min_out <> '' AND min_out NOT GLOB '*[^0-9]*'),
  asset TEXT NOT NULL,
  signal_json TEXT NOT NULL CHECK (json_valid(signal_json)),
  proposal_json TEXT NOT NULL CHECK (json_valid(proposal_json)),
  venue TEXT NOT NULL CHECK (venue='saucerswap_v2'),
  network TEXT NOT NULL CHECK (network='hedera_testnet'),
  target TEXT NOT NULL,
  policy_decision_id TEXT NOT NULL,
  execution_tx_id TEXT,
  execution_receipt_json TEXT CHECK (execution_receipt_json IS NULL OR json_valid(execution_receipt_json)),
  execution_observation_json TEXT CHECK (execution_observation_json IS NULL OR json_valid(execution_observation_json)),
  executed_amount_in TEXT CHECK (executed_amount_in IS NULL OR (executed_amount_in <> '' AND executed_amount_in NOT GLOB '*[^0-9]*')),
  executed_amount_out TEXT CHECK (executed_amount_out IS NULL OR (executed_amount_out <> '' AND executed_amount_out NOT GLOB '*[^0-9]*')),
  failure_reason TEXT,
  hcs_event_id TEXT,
  decision TEXT CHECK (decision IS NULL OR decision IN ('allow','reject','hold')),
  status TEXT NOT NULL CHECK (status IN ('proposed','allowed','rejected','held','submitted','confirmed','failed')),
  created_at TEXT NOT NULL,
  UNIQUE (id, run_id),
  FOREIGN KEY (run_id) REFERENCES demo_run(id),
  FOREIGN KEY (policy_decision_id, run_id) REFERENCES policy_decision(id, run_id),
  FOREIGN KEY (hcs_event_id, run_id) REFERENCES audit_event(id, run_id),
  CHECK (status <> 'failed' OR failure_reason IS NOT NULL),
  CHECK (status <> 'confirmed' OR (execution_tx_id IS NOT NULL AND execution_receipt_json IS NOT NULL AND execution_observation_json IS NOT NULL AND executed_amount_in IS NOT NULL AND executed_amount_out IS NOT NULL AND hcs_event_id IS NOT NULL AND decision='allow')),
  CHECK (execution_receipt_json IS NULL OR (json_valid(execution_receipt_json) AND json_type(execution_receipt_json,'$.tx_id')='text' AND json_type(execution_receipt_json,'$.action_digest')='text' AND json_type(execution_receipt_json,'$.amount_in')='text' AND json_type(execution_receipt_json,'$.amount_out')='text' AND json_type(execution_receipt_json,'$.consensus_timestamp')='text' AND json_remove(execution_receipt_json,'$.tx_id','$.action_digest','$.amount_in','$.amount_out','$.consensus_timestamp')='{}')),
  CHECK (execution_observation_json IS NULL OR (json_valid(execution_observation_json) AND json_type(execution_observation_json,'$.verified')='true' AND json_type(execution_observation_json,'$.tx_id')='text' AND json_type(execution_observation_json,'$.consensus_timestamp')='text' AND json_remove(execution_observation_json,'$.verified','$.tx_id','$.consensus_timestamp')='{}'))
);

CREATE TABLE counterparty_qualification (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  signer TEXT NOT NULL,
  signature_algorithm TEXT NOT NULL CHECK (signature_algorithm='ED25519'),
  signature TEXT NOT NULL CHECK (length(signature)=128 AND signature NOT GLOB '*[^0-9a-f]*'),
  request_digest TEXT NOT NULL CHECK (length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
  proof_digest TEXT NOT NULL CHECK (length(proof_digest)=64 AND proof_digest NOT GLOB '*[^0-9a-f]*'),
  attestation_digest TEXT NOT NULL CHECK (length(attestation_digest)=64 AND attestation_digest NOT GLOB '*[^0-9a-f]*'),
  independence_evidence_digest TEXT NOT NULL CHECK (length(independence_evidence_digest)=64 AND independence_evidence_digest NOT GLOB '*[^0-9a-f]*'),
  settlement_id TEXT NOT NULL,
  independence_evidence_json TEXT NOT NULL CHECK (json_valid(independence_evidence_json) AND json_type(independence_evidence_json,'$.known_counterparty')='true' AND json_type(independence_evidence_json,'$.attestation')='object' AND json_type(independence_evidence_json,'$.attestation_digest')='text' AND json_remove(independence_evidence_json,'$.known_counterparty','$.attestation','$.attestation_digest')='{}'),
  status TEXT NOT NULL CHECK (status IN ('pending','qualified','rejected')),
  created_at TEXT NOT NULL,
  UNIQUE (id, run_id),
  FOREIGN KEY (run_id) REFERENCES demo_run(id),
  FOREIGN KEY (settlement_id, run_id) REFERENCES settlement(id, run_id),
  CHECK (status <> 'qualified' OR (json_extract(independence_evidence_json,'$.known_counterparty') IS 1 AND independence_evidence_digest IS NOT NULL))
);

CREATE TABLE evidence_export (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json) AND json_type(manifest_json,'$.version') IS NOT NULL AND json_type(manifest_json,'$.run_id') IS NOT NULL AND json_type(manifest_json,'$.request_digest') IS NOT NULL AND json_type(manifest_json,'$.quote_digest') IS NOT NULL AND json_type(manifest_json,'$.result_sha256') IS NOT NULL AND json_type(manifest_json,'$.settlement_receipt') IS NOT NULL AND json_type(manifest_json,'$.defi_evidence') IS NOT NULL AND json_type(manifest_json,'$.qualification_status') IS NOT NULL AND json_type(manifest_json,'$.policy_decisions') IS NOT NULL AND json_type(manifest_json,'$.hcs_references') IS NOT NULL AND json_type(manifest_json,'$.liveness') IS NOT NULL AND json_type(manifest_json,'$.redactions') IS NOT NULL),
  export_sha256 TEXT NOT NULL CHECK (length(export_sha256)=64 AND export_sha256 NOT GLOB '*[^0-9a-f]*'),
  created_at TEXT NOT NULL,
  UNIQUE (id, run_id),
  FOREIGN KEY (run_id) REFERENCES demo_run(id)
);

CREATE TABLE idempotency_record (
  id TEXT PRIMARY KEY,
  principal TEXT NOT NULL,
  route TEXT NOT NULL,
  nonce TEXT,
  idempotency_key TEXT NOT NULL,
  request_digest TEXT NOT NULL CHECK (length(request_digest)=64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
  response_status INTEGER,
  response_json TEXT CHECK (response_json IS NULL OR json_valid(response_json)),
  state TEXT NOT NULL CHECK (state IN ('started','completed','conflict','expired')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (principal, route, idempotency_key)
);
CREATE UNIQUE INDEX uq_idempotency_principal_nonce ON idempotency_record(principal, nonce) WHERE nonce IS NOT NULL;

CREATE TABLE request_nonce (
  principal TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (principal, nonce)
);

CREATE TABLE job (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('J1_identity_sync','J2_quote_coordinator','J3_policy_preflight','J4_settlement_worker','J5_hcs_publisher','J6_defi_worker','J7_reconciliation_worker','J8_evidence_exporter','J9_refund_worker')),
  idempotency_key TEXT NOT NULL UNIQUE,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  state TEXT NOT NULL CHECK (state IN ('queued','running','succeeded','failed','dead_lettered')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL CHECK (max_attempts > 0),
  lease_until TEXT,
  next_attempt_at TEXT NOT NULL,
  timeout_s INTEGER NOT NULL CHECK (timeout_s > 0),
  last_error_class TEXT,
  dead_lettered_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES demo_run(id)
);

CREATE TABLE outbox_event (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  event_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  idempotency_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('pending','published','failed')),
  created_at TEXT NOT NULL,
  published_at TEXT,
  FOREIGN KEY (run_id) REFERENCES demo_run(id)
);

CREATE TABLE dead_letter (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE,
  run_id TEXT,
  error_class TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  attempts INTEGER NOT NULL CHECK (attempts > 0),
  created_at TEXT NOT NULL,
  redriven_at TEXT,
  FOREIGN KEY (job_id) REFERENCES job(id),
  FOREIGN KEY (run_id) REFERENCES demo_run(id)
);

-- The shared registry is populated by transition(), which is the only state-change path.
CREATE TABLE chain_tx (
  network TEXT NOT NULL CHECK (network IN ('hedera_testnet','sepolia')),
  tx_id TEXT NOT NULL,
  use_type TEXT NOT NULL CHECK (use_type IN ('settlement_payment','settlement_refund','defi_execution','network_fee')),
  owner_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (network, tx_id)
);

CREATE INDEX idx_service_request_status_requested_at ON service_request(status, requested_at);
CREATE INDEX idx_policy_decision_run_created_at ON policy_decision(run_id, created_at);
CREATE INDEX idx_service_result_run_state ON service_result(run_id, delivery_state, verification_state);
CREATE INDEX idx_demo_run_created_at ON demo_run(created_at DESC);
CREATE INDEX idx_job_due ON job(state, next_attempt_at, lease_until);
CREATE INDEX idx_defi_action_run_status ON defi_action(run_id, status);

-- Exactly nine narrow, single-row protections. Cross-record rules live in verify_run().
CREATE TRIGGER audit_event_immutable_update BEFORE UPDATE ON audit_event
WHEN NOT ((OLD.state='pending' AND NEW.state IN ('observed','invalid','stale','reset')) OR (OLD.state='observed' AND NEW.state IN ('stale','reset')))
  OR NEW.id<>OLD.id OR NEW.run_id<>OLD.run_id OR NEW.envelope_version<>OLD.envelope_version OR NEW.event_type<>OLD.event_type OR NEW.event_hash<>OLD.event_hash OR NEW.topic_id<>OLD.topic_id OR NEW.sequence_number<>OLD.sequence_number OR NEW.prev_hash IS NOT OLD.prev_hash OR NEW.payload_json<>OLD.payload_json OR NEW.payload_digest<>OLD.payload_digest OR NEW.subject_digest IS NOT OLD.subject_digest
  OR (OLD.tx_id IS NOT NULL AND NEW.tx_id IS NOT OLD.tx_id) OR (OLD.observed_at IS NOT NULL AND NEW.observed_at IS NOT OLD.observed_at)
  OR (NEW.state='observed' AND (NEW.tx_id IS NULL OR NEW.observed_at IS NULL))
BEGIN SELECT RAISE(ABORT,'audit evidence transition is invalid'); END;
CREATE TRIGGER audit_event_immutable_delete BEFORE DELETE ON audit_event BEGIN SELECT RAISE(ABORT,'audit events are append-only'); END;
CREATE TRIGGER policy_decision_immutable_update BEFORE UPDATE ON policy_decision
WHEN NOT (OLD.hcs_event_id IS NULL AND NEW.hcs_event_id IS NOT NULL AND NEW.id=OLD.id AND NEW.run_id=OLD.run_id AND NEW.action_digest=OLD.action_digest AND NEW.action_type=OLD.action_type AND NEW.network=OLD.network AND NEW.target=OLD.target AND NEW.action_selector=OLD.action_selector AND NEW.amount_minor=OLD.amount_minor AND NEW.asset=OLD.asset AND NEW.ceiling_minor=OLD.ceiling_minor AND NEW.nonce=OLD.nonce AND NEW.expires_at=OLD.expires_at AND NEW.decision=OLD.decision AND NEW.reason_code=OLD.reason_code AND NEW.config_hash=OLD.config_hash AND NEW.created_at=OLD.created_at)
BEGIN SELECT RAISE(ABORT,'policy decisions are immutable except one HCS link'); END;
CREATE TRIGGER policy_decision_immutable_delete BEFORE DELETE ON policy_decision BEGIN SELECT RAISE(ABORT,'policy decisions are append-only'); END;
CREATE TRIGGER quote_terminal_update BEFORE UPDATE ON quote WHEN OLD.status IN ('accepted','rejected','expired') BEGIN SELECT RAISE(ABORT,'terminal quote is immutable'); END;
CREATE TRIGGER quote_terminal_delete BEFORE DELETE ON quote WHEN OLD.status IN ('accepted','rejected','expired') BEGIN SELECT RAISE(ABORT,'terminal quote is immutable'); END;
CREATE TRIGGER settlement_terminal_update BEFORE UPDATE ON settlement WHEN OLD.status IN ('refunded','failed') BEGIN SELECT RAISE(ABORT,'terminal settlement is immutable'); END;
CREATE TRIGGER settlement_terminal_delete BEFORE DELETE ON settlement WHEN OLD.status IN ('refunded','failed') BEGIN SELECT RAISE(ABORT,'terminal settlement is immutable'); END;
CREATE TRIGGER agent_identity_network_type_immutable BEFORE UPDATE ON agent_identity WHEN NEW.network<>OLD.network OR NEW.identity_type<>OLD.identity_type BEGIN SELECT RAISE(ABORT,'identity network and type are immutable'); END;
