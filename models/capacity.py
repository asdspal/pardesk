#!/usr/bin/env python3
"""Capacity model sourced from the committed policy configuration."""
from __future__ import annotations
import json
from dataclasses import dataclass
from math import ceil
from pathlib import Path
SECONDS_PER_DAY=86400
PEAK_FACTOR=20  # ASSUMPTION: short demo burst multiplier
REQUESTS_PER_RUN=12  # COMPUTED from the run contract
EXTERNAL_API_QUOTA_RPS=1.0  # ASSUMPTION planning floor
EXTERNAL_HCS_QUOTA_MSG_S=1.0  # ASSUMPTION planning floor
POLICY_PATH=Path(__file__).resolve().parents[1]/'config'/'policy.example.json'
DEFI_FEE=0.0100  # ASSUMPTION, USD allocation per Hedera transaction
HCS_MESSAGE_FEE=0.0008  # ASSUMPTION, USD planning allocation per HCS message
APP_REQUEST_COST=0.0001  # ASSUMPTION, USD per API operation
POLL_COST=0.00005  # ASSUMPTION, USD per mirror/RPC poll
MODEL_CALL_COST=0.0008  # ASSUMPTION, USD per optional model call
RESERVE=3.2  # ASSUMPTION reserve multiplier
MIN_CAP=0.10  # ASSUMPTION minimum daily cap, USD
@dataclass(frozen=True)
class Scenario:
    name:str; runs_per_day:int; concurrent_run_cap:int
SCENARIOS=(Scenario('1x',1,1),Scenario('10x',10,2),Scenario('100x',100,4))
def load_policy(): return json.loads(POLICY_PATH.read_text())
def job_policies(): return load_policy()['jobs']
def runtime_policy(): return load_policy()['runtime']
def invocation_mix(refund_probability=None):
    p=load_policy(); inv=dict(p['invocations']['baseline']); probability=p['invocations']['refund_probability'] if refund_probability is None else refund_probability
    delta=p['invocations']['refund_delta']
    for name,value in delta.items():
        if name in inv: inv[name]+=probability*value
    inv['J9_refund_worker']=probability
    return inv
def peak_run_rate(runs_per_day): return runs_per_day*PEAK_FACTOR/SECONDS_PER_DAY
def peak_http_rate(runs_per_day): return peak_run_rate(runs_per_day)*REQUESTS_PER_RUN
def attempt_hold_seconds(policy):
    return policy['max_attempts']*policy['timeout_s']+sum(min(policy['backoff_max_s'],policy['backoff_base_s']*2**(n-1))*(1+policy['jitter_fraction']) for n in range(1,policy['max_attempts']))
def retry_hold_seconds_per_run():
    inv=invocation_mix(); policies=job_policies(); assert set(inv)==set(policies)
    return sum(attempt_hold_seconds(policies[n])*v for n,v in inv.items())
def worker_demand(runs_per_day): return peak_run_rate(runs_per_day)*retry_hold_seconds_per_run()
def queue_occupancy(runs_per_day,worker_capacity): return max(0.0,worker_demand(runs_per_day)-worker_capacity)
def composition(refund_probability=None):
    p=load_policy(); q=p['invocations']['refund_delta']; prob=p['invocations']['refund_probability'] if refund_probability is None else refund_probability
    return {'hedera_transactions':2+prob*q['hedera_transactions'],'hcs_messages':10+prob*q['hcs_messages'],'mirror_rpc_polls':12+prob*q['J7_reconciliation_worker'],'ledger_events':prob*q['ledger_events'],'hcs_publish_jobs':10+prob*q['J5_hcs_publisher'],'refund_probability':prob}
def daily_cost(runs_per_day,refund_probability=None):
    c=composition(refund_probability)
    per_run=c['hedera_transactions']*DEFI_FEE+c['hcs_messages']*HCS_MESSAGE_FEE+REQUESTS_PER_RUN*APP_REQUEST_COST+c['mirror_rpc_polls']*POLL_COST+2*MODEL_CALL_COST
    return per_run*runs_per_day
def external_headroom(runs_per_day):
    return EXTERNAL_API_QUOTA_RPS/max(peak_http_rate(runs_per_day),1e-12), EXTERNAL_HCS_QUOTA_MSG_S/max(peak_run_rate(runs_per_day)*composition()['hcs_messages'],1e-12)
def budget_cap(daily): return max(MIN_CAP,ceil(RESERVE*daily*100-1e-9)/100)
def main():
    p=load_policy(); one=round(daily_cost(1)*1_000_000); cap=round(budget_cap(daily_cost(1))*1_000_000)
    assert one==32565, one
    assert int(p['budget']['expected_daily_minor'])==one and int(p['budget']['cost_minor_per_run'])==one and int(p['budget']['daily_minor'])==cap
    worst=round(daily_cost(1,1.0)*1_000_000)
    print('scenario,runs_per_day,peak_http_rps,concurrent_run_cap,worker_demand,worker_saturation,queued_slots,queue_bound,api_quota_headroom,hcs_quota_headroom,hedera_transactions_per_run,hcs_messages_per_run,daily_cost_usd,budget_cap_usd')
    for s in SCENARIOS:
        d=worker_demand(s.runs_per_day); a,h=external_headroom(s.runs_per_day); cost=daily_cost(s.runs_per_day)
        print(f'{s.name},{s.runs_per_day},{peak_http_rate(s.runs_per_day):.6f},{s.concurrent_run_cap},{d:.4f},{d/p["runtime"]["worker_slots"]:.4f},{queue_occupancy(s.runs_per_day,p["runtime"]["worker_slots"]):.4f},{p["runtime"]["queue_bound"]},{a:.2f},{h:.2f},{composition()["hedera_transactions"]:.2f},{composition()["hcs_messages"]:.2f},{cost:.6f},{budget_cap(cost):.2f}')
    print(f'conditional_refund_worst_case_micro_usd={worst}')
    assert queue_occupancy(1,p['runtime']['worker_slots'])<p['runtime']['queue_bound']
if __name__=='__main__': main()
