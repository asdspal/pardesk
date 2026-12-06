#!/usr/bin/env python3
"""Small executable contract gate for the OpenAPI lifecycle rules."""
from pathlib import Path
import yaml
import json
import sys
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).parent))
import capacity

ROOT = Path(__file__).resolve().parents[1]
spec = yaml.safe_load((ROOT / 'openapi.yaml').read_text())
ops = []
for path, item in spec['paths'].items():
    for method, operation in item.items():
        if method not in {'get','post','put','patch','delete'}: continue
        assert operation.get('x-requirement'), f'{method.upper()} {path} lacks x-requirement'
        ops.append((method.upper(), path, operation))
        has_id = '{' in path or 'request_id' in str(operation.get('requestBody', {}))
        if has_id:
            assert '404' in operation.get('responses', {}), f'{method.upper()} {path} lacks 404'
components = spec['components']['schemas']
assert 'SettlementConfirmedProjection' in components
assert 'DefiConfirmedProjection' in components
assert all(name in components for name in ('DefiNotStartedEvidence', 'DefiProposedEvidence', 'DefiAllowedEvidence', 'DefiSubmittedEvidence', 'DefiFailedEvidence'))
assert 'QualificationQualified' in components
# Current integrity boundary is application-owned; removed cross-table triggers may not be claimed.
for document_path in (ROOT / 'srd.md', ROOT / 'design-spec.md', ROOT / 'reviews' / 'adversarial.md'):
    document = document_path.read_text().lower()
    assert 'allow trigger' not in document and 'settlement trigger' not in document
assert 'ExportQualifiedManifest' in components
assert len([x for x in spec['components']['responses'] if x == 'NotFound']) == 1
# Published capacity figures must be generated from the executable model.
p = capacity.load_policy(); assert capacity.retry_hold_seconds_per_run() == 1406.24
assert round(capacity.worker_demand(100), 4) == 32.5519
assert round(capacity.daily_cost(1), 6) == 0.032565
print({'status':'pass','operations':len(ops),'id_contracts_checked':sum(1 for _,p,_ in ops if '{' in p),'capacity_consistency':'pass'})
