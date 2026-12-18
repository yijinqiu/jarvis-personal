"""Low-rate Linux server metrics. One-way, local SSH reverse forward only."""
import http.client
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

BASE = Path('/etc/jarvis-metrics')
CACHE = Path('/var/cache/jarvis-metrics')
GROUPS = Path('/sys/fs/cgroup/system.slice')


def read_json(path):
    try:
        data = json.loads(path.read_bytes())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def store(path, data):
    temp = path.with_suffix('.tmp')
    temp.write_text(json.dumps(data), encoding='utf-8')
    temp.replace(path)


def config(path):
    data = json.loads(path.read_bytes())
    if not isinstance(data, list) or len(data) > 80:
        raise ValueError('invalid site list')
    names, units, paths = set(), set(), set()
    for site in data:
        name = site['name']
        if not isinstance(name, str) or not 1 <= len(name) <= 80 or name in names:
            raise ValueError('expected a unique display name')
        names.add(name)
        for unit in site.get('units', []):
            if not re.fullmatch(r'[a-zA-Z0-9_.@:-]+[.]service', unit) or unit in units:
                raise ValueError('duplicate or invalid service')
            units.add(unit)
        for item in site.get('paths', []):
            p = Path(item)
            if not p.is_absolute() or '..' in p.parts or len(p.parts)<3 or p.parts[1] in ('dev','proc','sys','run'):
                raise ValueError('expected a specific website directory')
            if any(p==q or p in q.parents or q in p.parents for q in paths):
                raise ValueError('overlapping storage paths')
            paths.add(p)
    return data


def cpu_values(line):
    # guest and guest_nice are already included in user and nice.
    ticks = list(map(int, line.split()[1:9]))
    return {'ticks': sum(ticks), 'idle': ticks[3]+ticks[4]}


def cpu_rate(old, new):
    if not old or not all(type(old.get(k)) is int for k in ("ticks", "idle")):
        return None
    delta = new['ticks']-old['ticks']
    idle = new['idle']-old['idle']
    if delta <= 0 or not 0 <= idle <= delta:
        return None
    return round(100*(delta-idle)/delta, 1)


def memory(text):
    fields = {line.split(':')[0]: int(line.split()[1])*1024 for line in text.splitlines()
              if line.startswith(('MemTotal:', 'MemAvailable:'))}
    return {'total': fields['MemTotal'], 'used': fields['MemTotal']-fields['MemAvailable']}


def service_bytes(units, root=GROUPS):
    if not units:
        return None
    try:
        # Includes the service's child processes and its charged file cache.
        return sum(int((root/unit/'memory.current').read_text()) for unit in units)
    except (OSError, ValueError):
        return None


def storage_bytes(paths):
    if not paths:
        return None
    try:
        # No traversal of symbolic links, cross-filesystem mounts or arbitrary
        # paths received from the network. Paths come from the root-owned map.
        if any(Path(p).is_symlink() for p in paths):
            return None
        output = subprocess.run(['/usr/bin/du', '-sx', '--block-size=1', '--', *paths],
                                check=True, capture_output=True, timeout=40)
        return sum(int(line.split(b'\t', 1)[0]) for line in output.stdout.splitlines())
    except subprocess.CalledProcessError as error:
        # GNU du still reports the accessible parts on permission errors.
        # Never pass filenames/errors to the UI. Unknown sizes remain missing.
        try:
            size = sum(int(line.split(b'\t', 1)[0]) for line in (error.stdout or b'').splitlines())
            return {'minimum':size} if size>0 else None
        except ValueError:
            return None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def stamp():
    return int(time.time()*1000)


def scan(sites):
    mem = memory(Path('/proc/meminfo').read_text())
    if os.getloadavg()[0] > (os.cpu_count() or 1)*1.25 or mem['used'] > 0.92*mem['total']:
        return  # preserve the previous sample during pressure
    sizes = {s['name']:storage_bytes(s.get('paths', [])) for s in sites}
    store(CACHE/'sizes.json', {'at':stamp(), 'sizes':sizes})


def sample(sites):
    now = cpu_values(Path('/proc/stat').read_text().splitlines()[0])
    prev = read_json(CACHE/'cpu.json')
    store(CACHE/'cpu.json', now)
    usage = shutil.disk_usage('/')
    disk = read_json(CACHE/'sizes.json')
    if not isinstance(disk.get('sizes'),dict):
        disk = {}
    rows = []
    for s in sites:
        value = disk.get('sizes',{}).get(s['name'])
        partial = isinstance(value, dict)
        size = value.get('minimum') if partial else value
        row = {'name':s['name'], 'shared':bool(s.get('shared')), 'storage':size,
               'memory':service_bytes(s.get('units', []))}
        if partial:
            row['partial'] = True
        rows.append(row)
    return {'at':stamp(), 'diskAt':disk.get('at'), 'cpu':cpu_rate(prev, now),
            'memory':memory(Path('/proc/meminfo').read_text()),
            'disk':{'total':usage.total, 'used':usage.used}, 'sites':rows}


def send(data):
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from cryptography.hazmat.primitives.serialization import load_pem_private_key
    try:
        key = load_pem_private_key((Path(os.environ['CREDENTIALS_DIRECTORY'])/'sampler.pem').read_bytes(), password=None)
        if not isinstance(key, Ed25519PrivateKey):
            raise ValueError()
    except (ValueError,TypeError):
        raise ValueError('invalid sampler key') from None
    body = json.dumps(data, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    signature = key.sign(body).hex()
    conn = http.client.HTTPConnection('127.0.0.1',14784,timeout=4)
    try:
        conn.request('POST','/jarvis/api/host-metrics',body,headers={
            'Content-Type':'application/json','Host':'relay.example.com','Origin':'https://relay.example.com',
            'X-Jarvis':'1','X-Jarvis-Metrics':signature})
        response = conn.getresponse()
        if response.status != 200:
            raise RuntimeError('monitor response HTTP %d' % response.status)
    except (OSError, http.client.HTTPException):
        # Mac offline. Do not spool stale data, retry on the next timer.
        print('Monitor delivery deferred',file=sys.stderr)
    finally:
        conn.close()


if __name__=='__main__':
    sites = config(BASE/'sites.json')
    if sys.argv[1:] == ['scan']:
        scan(sites)
    elif sys.argv[1:] == ['sample']:
        send(sample(sites))
    else:
        raise SystemExit('usage: collect.py sample|scan')
