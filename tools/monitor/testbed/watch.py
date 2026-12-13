"""Prints the vig-crew-monitor events a test scenario produces, one line each, from now on.

    python3 tools/monitor/testbed/watch.py [events dir]

Run starts and ends, agents, units, links, verdicts, errors, Dispatcher units and
leases, new run files and emitter errors. Tool calls are left out.
"""
import json, os, sys, time

# Same default as the monitor: VIG_CREW_EVENTS, else monitor-events inside the state folder.
STATE = os.environ.get('VIG_CREW_STATE') or os.path.join(os.path.expanduser('~'), 'vig-crew-state')
D = sys.argv[1] if len(sys.argv) > 1 else os.environ.get('VIG_CREW_EVENTS') or os.path.join(STATE, 'monitor-events')
D = os.path.normpath(D)
KEEP = {'run_start', 'run_end', 'agent_start', 'agent_end', 'unit', 'link', 'handoff', 'verdict',
        'error', 'unit_start', 'unit_end', 'unit_stalled', 'unit_resumed', 'lease_refused',
        'dispatcher_fault', 'token_warning', 'lease_acquired', 'lease_released'}
pos = {}
for n in os.listdir(D):
    p = os.path.join(D, n)
    if os.path.isfile(p):
        pos[n] = os.path.getsize(p)
print('watching', D, len(pos), 'files', flush=True)

while True:
    try:
        names = os.listdir(D)
    except OSError:
        time.sleep(2); continue
    for n in sorted(names):
        p = os.path.join(D, n)
        if not os.path.isfile(p):
            continue
        size = os.path.getsize(p)
        start = pos.get(n)
        if start is None:
            if n.endswith('.jsonl') and not n.startswith('_'):
                print(f'NEW RUN FILE {n}', flush=True)
            start = 0
        if size <= start:
            pos[n] = size; continue
        with open(p, 'rb') as f:
            f.seek(start); chunk = f.read(size - start)
        pos[n] = size
        if n == '_emitter-errors.log':
            for line in chunk.decode(errors='replace').splitlines():
                if line.strip():
                    print('EMITTER ERROR', line[:200], flush=True)
            continue
        if not n.endswith('.jsonl') or n.startswith('_'):
            continue
        for line in chunk.decode(errors='replace').splitlines():
            try:
                e = json.loads(line)
            except ValueError:
                print('BAD LINE', n, line[:120], flush=True); continue
            t = e.get('type')
            if t not in KEEP:
                continue
            u = (e.get('unit') or {})
            ctx = e.get('ctx') or {}
            bits = [e.get('ts', '')[11:19], (e.get('run_id') or '')[:28], t, e.get('agent') or '',
                    (e.get('agent_id') or '')[:8]]
            if u: bits.append(f"unit={u.get('ticket') or u.get('id')}")
            if e.get('parent_id'): bits.append(f"parent={e['parent_id'][:8]}")
            if e.get('verdict'): bits.append(f"verdict={e['verdict']}")
            if ctx.get('project'): bits.append(f"proj={ctx['project']}")
            lease = e.get('lease') or {}
            if lease: bits.append(f"lease={lease.get('resource')} {lease.get('used')}/{lease.get('cap')}{' WOULD_REFUSE' if lease.get('would_refuse') else ''}")
            s = (e.get('summary') or '').replace('\n', ' ')[:90]
            print(' | '.join(str(b) for b in bits if b != '') + (f' :: {s}' if s else ''), flush=True)
    time.sleep(2)
