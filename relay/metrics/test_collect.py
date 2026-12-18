"""Offline sampler tests. No procfs, credentials, disk scans or network required."""
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PrivateFormat, NoEncryption
import io
import json
import subprocess
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

if __package__:
    from . import collect
else:
    import collect


MEM = 'MemTotal: 1000 kB\nMemFree: 50 kB\nMemAvailable: 250 kB\n'
SITES = [
    {'name': '站点甲', 'paths': ['/srv/private-one']},
    {'name': '共用服务', 'shared': True, 'units': ['a.service', 'b.service']},
    {'name': '站点乙', 'units': ['missing.service']},
]


class Metrics(unittest.TestCase):
    def test_cpu_deltas_exclude_guest_and_count_iowait_as_idle(self):
        before = collect.cpu_values('cpu 10 5 20 50 5 3 2 5 8 4')
        self.assertEqual(before, {'ticks': 100, 'idle': 55})
        after = collect.cpu_values('cpu 11 5 20 51 6 3 2 5 9 4')
        self.assertEqual(collect.cpu_rate(before, after), 33.3)
        for old in (None, {}, before, after, {'ticks': 99, 'idle': 53},
                    {'ticks': 99, 'idle': 56}):
            self.assertIsNone(collect.cpu_rate(old, before))

    def test_memory_uses_available_in_bytes(self):
        self.assertEqual(collect.memory(MEM), {'total': 1024000, 'used': 768000})

    def test_site_map_cannot_charge_a_service_or_directory_twice(self):
        path = Path('/mock/sites.json')
        with patch.object(Path, 'read_bytes') as read:
            read.return_value = json.dumps(SITES).encode()
            self.assertEqual(collect.config(path), SITES)
            for extra in ({'name': '站点甲'}, {'units': ['a.service']},
                          {'units': ['../other.service']}, {'paths': ['/srv/private-one']},
                          {'paths': ['/srv/private-one/media']}, {'paths': ['/proc/1']},
                          {'paths': ['relative/path']}, {'paths': ['/srv/../etc']}):
                with self.subTest(extra=extra), self.assertRaises(ValueError):
                    read.return_value = json.dumps(SITES + [{'name': 'other', **extra}]).encode()
                    collect.config(path)

    def test_sample_counts_shared_cgroup_once_and_sends_only_display_data(self):
        files = {Path('/proc/stat'): 'cpu 10 5 20 50 5 3 2 5 8 4\ncpu0 1 1 1 1 1\n',
                 Path('/proc/meminfo'): MEM,
                 collect.GROUPS/'a.service'/'memory.current': '123\n',
                 collect.GROUPS/'b.service'/'memory.current': '45\n'}
        disk = {'at': 100, 'sizes': {'站点甲': 99, 'removed': 30}}

        def read_text(path):
            if path not in files:
                raise FileNotFoundError('private cgroup path')
            return files[path]

        with patch.object(Path, 'read_text', autospec=True, side_effect=read_text), \
             patch.object(Path, 'read_bytes', side_effect=[b'{"ticks":80,"idle":45}', json.dumps(disk).encode()]), \
             patch.object(collect, 'store') as store, patch.object(collect, 'stamp', return_value=200), \
             patch.object(collect.shutil, 'disk_usage', return_value=SimpleNamespace(total=500, used=300)):
            result = collect.sample(SITES)
            store.assert_called_once_with(collect.CACHE/'cpu.json', {'ticks': 100, 'idle': 55})
        self.assertEqual(result, {
            'at': 200, 'diskAt': 100, 'cpu': 50, 'memory': {'total': 1024000, 'used': 768000},
            'disk': {'total': 500, 'used': 300},
            'sites': [{'name': '站点甲', 'shared': False, 'storage': 99, 'memory': None},
                      {'name': '共用服务', 'shared': True, 'storage': None, 'memory': 168},
                      {'name': '站点乙', 'shared': False, 'storage': None, 'memory': None}]})

    def test_missing_or_malformed_resources_are_unknown_not_zero(self):
        with patch.object(Path, 'read_bytes', side_effect=[FileNotFoundError(), b'{', b'[]']):
            for _ in range(3):
                self.assertEqual(collect.read_json(Path('/mock/cache')), {})
        for bad in (PermissionError(), 'invalid'):
            with patch.object(Path, 'read_text', side_effect=['123', bad]):
                self.assertIsNone(collect.service_bytes(['a.service', 'b.service']))
        self.assertIsNone(collect.service_bytes([]))

    def test_disk_scan_uses_one_bounded_du_and_fails_closed(self):
        paths = ['/srv/site one', '/srv/site two']
        with patch.object(Path, 'is_symlink', return_value=True) as link, \
             patch.object(collect.subprocess, 'run') as run:
            self.assertIsNone(collect.storage_bytes([]))
            self.assertIsNone(collect.storage_bytes(paths))
            run.assert_not_called()
            link.return_value = False
            run.return_value.stdout = b'1024\t/srv/site one\n4096\t/srv/site two\n'
            self.assertEqual(collect.storage_bytes(paths), 5120)
            run.assert_called_once_with(['/usr/bin/du', '-sx', '--block-size=1', '--', *paths],
                                        check=True, capture_output=True, timeout=40)
            run.return_value.stdout = b'invalid\n'
            self.assertIsNone(collect.storage_bytes(paths))
            for error in (PermissionError(), subprocess.TimeoutExpired('du', 40),
                          subprocess.CalledProcessError(1, 'du')):
                run.side_effect = error
                self.assertIsNone(collect.storage_bytes(paths))

    def test_partial_scan_is_a_lower_bound(self):
        error = subprocess.CalledProcessError(1, 'du', output=b'1408\t/srv/site one\n')
        with patch.object(Path, 'is_symlink', return_value=False), patch.object(collect.subprocess, 'run', side_effect=error):
            self.assertEqual(collect.storage_bytes(['/srv/site one']), {'minimum':1408})

    def test_pressure_defers_scan_without_replacing_cached_sizes(self):
        with patch.object(Path, 'read_text') as read, patch.object(collect.os, 'getloadavg') as load, \
             patch.object(collect.os, 'cpu_count', return_value=2), patch.object(collect, 'stamp', return_value=300), \
             patch.object(collect, 'storage_bytes', return_value=80) as du, patch.object(collect, 'store') as store:
            read.return_value = MEM
            load.return_value = (2.6, 0, 0)
            collect.scan(SITES[:1])
            load.return_value = (1.0, 0, 0)
            read.return_value = MEM.replace('250 kB', '70 kB')
            collect.scan(SITES[:1])
            du.assert_not_called()
            store.assert_not_called()
            read.return_value = MEM
            collect.scan(SITES[:1])
            du.assert_called_once_with(['/srv/private-one'])
            store.assert_called_once_with(collect.CACHE/'sizes.json', {'at': 300, 'sizes': {'站点甲': 80}})


class Delivery(unittest.TestCase):
    def setUp(self):
        self.private = Ed25519PrivateKey.generate()
        self.key = self.private.private_bytes(Encoding.PEM,PrivateFormat.PKCS8,NoEncryption())
        self.data = {'at': 1234, 'sites': [{'name': '测试站点', 'memory': None}]}
        self.fake_dir = '/mock/private-credentials'
        env = patch.dict(collect.os.environ, CREDENTIALS_DIRECTORY=self.fake_dir)
        env.start()
        self.addCleanup(env.stop)
        key = patch.object(Path, 'read_bytes', autospec=True, return_value=self.key + b'\n')
        self.read = key.start()
        self.addCleanup(key.stop)
        http = patch.object(collect.http.client, 'HTTPConnection')
        self.client = http.start()
        self.addCleanup(http.stop)
        self.conn = self.client.return_value
        self.conn.getresponse.return_value.status = 200

    def test_only_loopback_receives_the_signed_utf8_post(self):
        logs = io.StringIO()
        with redirect_stdout(logs), redirect_stderr(logs):
            collect.send(self.data)
        self.assertEqual(logs.getvalue(), '')
        self.read.assert_called_once_with(Path(self.fake_dir)/'sampler.pem')
        self.client.assert_called_once_with('127.0.0.1', 14784, timeout=4)
        body = '{"at":1234,"sites":[{"name":"测试站点","memory":null}]}'.encode()
        signature = self.private.sign(body).hex()
        self.conn.request.assert_called_once_with('POST', '/jarvis/api/host-metrics', body, headers={
            'Content-Type': 'application/json', 'Host': 'relay.example.com', 'Origin': 'https://relay.example.com',
            'X-Jarvis': '1', 'X-Jarvis-Metrics': signature})
        self.conn.close.assert_called_once_with()

    def test_invalid_key_never_opens_a_connection(self):
        for value in (b'', self.key[:12], b'x' * 64):
            self.read.return_value = value
            with self.assertRaisesRegex(ValueError, '^invalid sampler key$'):
                collect.send(self.data)
        self.client.assert_not_called()

    def test_offline_defers_once_without_logging_private_data_or_spooling(self):
        for error in (OSError(self.fake_dir), collect.http.client.HTTPException(self.key.decode())):
            self.conn.reset_mock()
            self.conn.getresponse.side_effect = error
            logs = io.StringIO()
            with patch.object(collect, 'store') as store, redirect_stdout(logs), redirect_stderr(logs):
                collect.send(self.data)
            self.assertEqual(logs.getvalue(), 'Monitor delivery deferred\n')
            store.assert_not_called()
            self.conn.request.assert_called_once()
            self.conn.close.assert_called_once_with()

    def test_rejection_reports_only_status_and_does_not_follow_redirects(self):
        for status in (302, 403, 503):
            self.conn.reset_mock()
            self.conn.getresponse.return_value.status = status
            with self.assertRaisesRegex(RuntimeError, '^monitor response HTTP %d$' % status):
                collect.send(self.data)
            self.conn.request.assert_called_once()
            self.conn.close.assert_called_once_with()


if __name__ == '__main__':
    unittest.main(verbosity=2)
