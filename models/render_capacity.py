#!/usr/bin/env python3
"""Render capacity tables from models/capacity.py, never from hand-entered figures."""
import sys
sys.dont_write_bytecode = True
from capacity import SCENARIOS, budget_cap, composition, daily_cost, external_headroom, load_policy, peak_http_rate, worker_demand, attempt_hold_seconds, invocation_mix, job_policies

def render():
    p=load_policy(); slots=p['runtime']['worker_slots']
    lines=['| scenario | runs/day | peak HTTP RPS | worker demand | saturation | queued slots | queue bound | API headroom | HCS headroom | Hedera tx/run | HCS msg/run | daily cost USD | cap USD |','|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|']
    for s in SCENARIOS:
        d=worker_demand(s.runs_per_day); api,hcs=external_headroom(s.runs_per_day); c=composition()
        lines.append(f'| {s.name} | {s.runs_per_day} | {peak_http_rate(s.runs_per_day):.6f} | {d:.4f} | {d/slots:.4f} | {max(0,d-slots):.4f} | {p["runtime"]["queue_bound"]} | {api:.2f} | {hcs:.2f} | {c["hedera_transactions"]:.2f} | {c["hcs_messages"]:.2f} | ${daily_cost(s.runs_per_day):.6f} | ${budget_cap(daily_cost(s.runs_per_day)):.2f} |')
    worst=daily_cost(1,1.0)
    lines += ['', f'| conditional all-refund cost (1x) | ${worst:.6f} |', f'| retry-hold seconds/run | {sum(attempt_hold_seconds(job_policies()[x]) * v for x,v in invocation_mix().items()):.2f} |']
    return '\n'.join(lines)
if __name__=='__main__': print(render())
