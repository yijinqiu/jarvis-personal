#!/usr/bin/env python3
"""No sockets, DNS, real private keys, system edits or server processes.

The launcher runs against fake lsof/curl/ssh commands and temporary dummy files.
sshd -T uses a newly generated disposable fixture key, never system host keys.
nginx still needs nginx -t on its target.
"""
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parent


class OfflineRelay(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="jarvis-relay-offline-")
        self.addCleanup(self.temp.cleanup)
        self.tmp = Path(self.temp.name)
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        self.key = self.tmp / "dummy identity"
        self.known = self.tmp / "dummy known_hosts"
        for path in (self.key, self.known):
            path.write_text("offline test fixture, not a key\n")
            path.chmod(0o600)
        self.env = {**os.environ, "PATH": f"{self.bin}:/usr/bin:/bin:/usr/sbin:/sbin",
                    "TEST_DIR": str(self.tmp)}
        self.stub("lsof", "print(__import__('os').environ.get('TEST_LISTEN', 'p123\\nn127.0.0.1:47834'))")
        self.stub("curl", """import json, os, pathlib, sys
args = sys.argv[1:]
with (pathlib.Path(os.environ['TEST_DIR'])/'curl.jsonl').open('a') as log:
    print(json.dumps(args), file=log)
if 'Host: invalid.example' in args:
    key, default = 'TEST_BAD_HOST', '403'
elif 'Origin: https://invalid.example' in args:
    key, default = 'TEST_BAD_ORIGIN', '403'
elif args[-1].endswith('/jarvis/api/enroll'):
    key, default = 'TEST_ENROLL', '403'
elif args[-1].endswith('/jarvis/api/me'):
    key, default = 'TEST_ME', '401'
else:
    raise SystemExit('unexpected local probe')
print(os.environ.get(key, default), end='')
""")
        self.stub("ssh", """import json, os, pathlib, signal, sys, time
p = pathlib.Path(os.environ['TEST_DIR'])
(p/'ssh.json').write_text(json.dumps({'pid':os.getpid(), 'args':sys.argv[1:]}))
def stop(*_):
    (p/'terminated').write_text('yes')
    sys.exit(0)
signal.signal(signal.SIGTERM, stop)
while True: time.sleep(.05)
""")

    def stub(self, name, source):
        path = self.bin / name
        path.write_text(f"#!{sys.executable}\n{source}\n")
        path.chmod(0o700)

    def command(self, check=True):
        return ["/bin/sh", str(ROOT / "start-tunnel.sh"), *(["--check"] if check else []),
                "relay.invalid", str(self.key), str(self.known), "2222"]

    def run_check(self):
        return subprocess.run(self.command(), env=self.env, text=True, capture_output=True, timeout=5)

    def test_loopback_contract_only_never_starts_ssh(self):
        result = self.run_check()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.tmp / "ssh.json").exists())
        calls = [json.loads(line) for line in (self.tmp / "curl.jsonl").read_text().splitlines()]
        self.assertEqual([args[-1] for args in calls], [
            "http://127.0.0.1:47834/jarvis/" + route for route in ("api/me", "api/enroll", "api/me", "")])
        for args in calls:
            self.assertEqual(args[0], "-q")
            self.assertEqual(args[args.index("--noproxy")+1], "*")
            self.assertNotRegex(" ".join(args), r"(?i)authorization:|cookie:|--location|--user|--config")
        for args in calls[:3]:
            self.assertIn("Host: relay.example.com", args)
            self.assertIn("X-Jarvis: 1", args)
            self.assertEqual(args[args.index("--data")+1], "{}")
        for args in calls[:2]:
            self.assertIn("Origin: https://relay.example.com", args)
        self.assertIn("Origin: https://invalid.example", calls[2])
        self.assertIn("Host: invalid.example", calls[3])

    def test_wildcard_even_alongside_loopback_is_rejected(self):
        for address in ("*:47834", "0.0.0.0:47834", "192.0.2.2:47834", "[::]:47834"):
            self.env["TEST_LISTEN"] = f"p123\nn127.0.0.1:47834\nn{address}"
            result = self.run_check()
            self.assertNotEqual(result.returncode, 0, address)
            self.assertIn("非回环", result.stderr)
        self.assertFalse((self.tmp / "ssh.json").exists())

    def test_unexpected_http_contract_is_rejected(self):
        for status in ("200", "403", "404", "500"):
            self.env["TEST_ME"] = status
            result = self.run_check()
            self.assertNotEqual(result.returncode, 0)
        del self.env["TEST_ME"]
        for key in ("TEST_BAD_HOST", "TEST_BAD_ORIGIN", "TEST_ENROLL"):
            self.env[key] = "200"
            self.assertNotEqual(self.run_check().returncode, 0, key)
            del self.env[key]
        self.assertFalse((self.tmp / "ssh.json").exists())

    def test_world_readable_key_and_extra_flags_rejected(self):
        self.key.chmod(0o644)
        self.assertNotEqual(self.run_check().returncode, 0)
        self.key.chmod(0o600)
        result = subprocess.run(self.command() + ["-R", "*:1234:localhost:22"],
                                env=self.env, capture_output=True, timeout=5)
        self.assertNotEqual(result.returncode, 0)

    def test_foreground_termination_cleans_up_child(self):
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            with self.subTest(signal=sig):
                for name in ("ssh.json", "terminated"):
                    path = self.tmp / name
                    if path.exists():
                        path.unlink()
                self.stop_foreground(sig)

    def stop_foreground(self, sig):
        proc = subprocess.Popen(self.command(False), env=self.env,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            deadline = time.monotonic() + 4
            while not (self.tmp / "ssh.json").exists() and time.monotonic() < deadline:
                time.sleep(.02)
            self.assertTrue((self.tmp / "ssh.json").exists(), "fake SSH never started")
            child = json.loads((self.tmp / "ssh.json").read_text())
            self.assertNotIn("-f", child["args"])
            self.assertIn(str(ROOT / "ssh-client.conf"), child["args"])
            proc.send_signal(sig)
            proc.communicate(timeout=3)
            self.assertEqual(proc.returncode, 128 + sig)
            self.assertTrue((self.tmp / "terminated").exists())
            with self.assertRaises(ProcessLookupError):
                os.kill(child["pid"], 0)
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.communicate(timeout=3)

    def test_retries_stop_after_five_short_failures(self):
        self.stub("ssh", """import os, pathlib, sys
with (pathlib.Path(os.environ['TEST_DIR'])/'attempts').open('a') as f: f.write('attempt\\n')
sys.exit(255)
""")
        self.stub("sleep", "pass")
        result = subprocess.run(self.command(False), env=self.env, text=True, capture_output=True, timeout=8)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(len((self.tmp / "attempts").read_text().splitlines()), 5)
        self.assertIn("连续 5 次", result.stderr)

    def test_real_openssh_configuration_parse_without_connection(self):
        result = subprocess.run(["/usr/bin/ssh", "-G", "-F", str(ROOT / "ssh-client.conf"),
                                 "-n", "-N", "-T", "-p", "2222", "-o", "HostName=relay.invalid",
                                 "-o", f'UserKnownHostsFile="{self.known}"', "-i", str(self.key),
                                 "jarvis-relay"], text=True, capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)
        lines = result.stdout.splitlines()
        options = dict(line.split(" ", 1) for line in lines if " " in line)
        self.assertEqual(options["user"], "jarvis-tunnel")
        self.assertEqual(options["hostkeyalias"], "jarvis-relay")
        self.assertEqual(options["stricthostkeychecking"], "true")
        self.assertEqual(options["identityagent"], "none")
        self.assertEqual(options["exitonforwardfailure"], "yes")
        forwards = [line for line in lines if line.startswith("remoteforward ")]
        self.assertEqual(len(forwards), 1)
        self.assertRegex(forwards[0], r"^remoteforward \[?127\.0\.0\.1\]?:14784 \[?127\.0\.0\.1\]?:47834$")
        self.assertFalse(any(line.startswith(("localforward ", "dynamicforward ")) for line in lines))

    def test_sshd_match_parse_without_host_key_access(self):
        # Apple's sshd requires -T for -C. Only this disposable fixture key is read.
        host_key = self.tmp / "disposable-host-fixture"
        subprocess.run(["/usr/bin/ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(host_key)],
                       check=True, capture_output=True, timeout=5)
        def effective(user):
            result = subprocess.run(["/usr/sbin/sshd", "-T", "-f", str(ROOT / "sshd-match.conf"),
                                     "-o", f"HostKey={host_key}",
                                     "-C", f"user={user},host=relay.invalid,addr=192.0.2.1"],
                                    text=True, capture_output=True, timeout=5)
            self.assertEqual(result.returncode, 0, result.stderr)
            return dict(line.split(" ", 1) for line in result.stdout.splitlines() if " " in line)
        options = effective("jarvis-tunnel")
        expected = {"allowtcpforwarding": "remote", "gatewayports": "no",
                    "permitlisten": "127.0.0.1:14784", "permitopen": "none",
                    "maxsessions": "0", "permittty": "no", "passwordauthentication": "no",
                    "clientaliveinterval": "15", "clientalivecountmax": "3",
                    "allowagentforwarding": "no", "allowstreamlocalforwarding": "no"}
        for key, value in expected.items():
            self.assertEqual(options[key], value, key)
        self.assertEqual(effective("unrelated-user")["clientaliveinterval"], "0")

    def test_nginx_allowlist_denies_admin_and_unknown_routes(self):
        # Static policy guard, not a replacement for nginx -t.
        config = (ROOT / "nginx.conf").read_text()
        blocks = re.findall(r"^    location (.*?) \{\n(.*?)^    \}", config, re.M | re.S)
        self.assertEqual(len(blocks), 10)
        self.assertEqual(blocks[-1][0], "~ ^/jarvis/")
        self.assertIn("return 404;", blocks[-1][1])
        def matching_block(path):
            for selector, block in blocks:
                if selector.startswith("= ") and path == selector[2:]:
                    return block
            for selector, block in blocks:
                if selector.startswith("~ ") and re.search(selector[2:], path):
                    return block
            return ""
        include = "include /etc/nginx/jarvis/proxy.inc;"
        origin = 'if ($http_origin != "https://relay.example.com") { return 403; }'
        entry = matching_block("/jarvis/")
        self.assertEqual(entry, matching_block("/jarvis/index.html"))
        for directive in ("proxy_intercept_errors on;", "error_page 502 503 504 =503 @jarvis_reconnect;"):
            self.assertIn(directive, entry)
            self.assertEqual(config.count(directive), 1)
        for selector, block in blocks:
            if block != entry:
                self.assertNotRegex(block, r"(?m)^\s*(?:error_page|proxy_intercept_errors)\s", selector)
        for asset in ("", "index.html", "app.js", "app.css", "pixel.js", "approval.js", "task-push.js", "pad.js", "jobs.js", "delivery.js", "models.js", "desktop.js",
                      "voice.js", "voice.css", "console.js", "console.css", "sw.js", "manifest.webmanifest",
                      "icon-192.png", "icon-512.png", "touch.png", "fonts/pixel.woff2"):
            block = matching_block("/jarvis/" + asset)
            self.assertEqual(block == entry, asset in ("", "index.html"), asset)
            self.assertIn(include, block, asset)
            self.assertIn("if ($request_method != GET)", block)
            self.assertIn('if ($http_origin !~ "^(https://relay[.]example[.]com)?$")', block)
        api = ("request-access", "wait-access", "challenge", "login", "me", "logout", "desktop", "answer",
               "cancel-answer", "confirm-light", "threads", "read", "send", "queue", "interrupt", "list",
               "file", "save", "download", "review-access", "decide-access", "upload", "speech",
               "confirm-mac", "confirm-lan", "manage-devices", "manage-projects", "manage-monitor")
        declared = set()
        for selector, block in blocks:
            if "/api/" in selector and include in block:
                declared.update(selector.split("/api/")[1].strip("()$").split("|"))
        self.assertEqual(declared, set(api))
        for route in api:
            block = matching_block("/jarvis/api/" + route)
            self.assertIn(include, block, route)
            self.assertIn("if ($request_method != POST)", block)
            self.assertIn(origin, block)
            self.assertIn('proxy_set_header Upgrade "";', block)
            limit = {"request-access": "request", "wait-access": "wait",
                     "challenge": "login", "login": "login",
                     "confirm-mac": "login", "confirm-lan": "login"}.get(route, "api")
            self.assertIn("limit_req zone=jarvis_" + limit + " ", block, route)
        self.assertIn("client_max_body_size 32m;", matching_block("/jarvis/api/upload"))
        self.assertIn("client_max_body_size 2m;", matching_block("/jarvis/api/speech"))
        stream = matching_block("/jarvis/stream")
        for value in (include, origin, "if ($request_method != GET)", 'if ($request_uri != "/jarvis/stream")',
                      "if ($http_upgrade !~* ^websocket$)", 'proxy_set_header Connection "upgrade";',
                      'proxy_set_header Upgrade "websocket";', "limit_req zone=jarvis_login burst=4 nodelay;"):
            self.assertIn(value, stream)
        for route in ("enroll", "approver", "relay", "pin", "pair", "cancel-pair", "revoke", "network",
                      "projects", "monitor", "desktop-settings", "house", "unknown", "me/extra", "manage-admin"):
            self.assertNotIn(include, matching_block("/jarvis/api/" + route), route)
        for path in ("/", "/unrelated/", "/jarvis", "/api/me", "/stream", "/api/enroll", "/jarvis/private.key",
                     "/jarvis/api/", "/jarvis/stream/", "/jarvis/fonts/other.woff2", "/jarvis/index.html.bak",
                     "/jarvis/indexXhtml", "/jarvis/@jarvis_reconnect", "/@jarvis_reconnect"):
            self.assertNotIn(include, matching_block(path), path)

    def test_nginx_retry_page_is_private_static_and_only_for_entry_get(self):
        config = (ROOT / "nginx.conf").read_text()
        block = re.search(r"^location @jarvis_reconnect \{\n(.*?)^\}", config, re.M | re.S).group(1)
        for directive in ("internal;", "access_log off;", "error_log /dev/null crit;", "server_tokens off;",
                          'if ($http_host != "relay.example.com") { return 444; }',
                          'if ($ssl_server_name != "relay.example.com") { return 444; }',
                          'if ($request_method != GET) { return 405; }',
                          'if ($http_origin !~ "^(https://relay[.]example[.]com)?$") { return 403; }',
                          "default_type text/html;", "charset utf-8;",
                          'add_header Cache-Control "private, no-store" always;',
                          "add_header Retry-After 6 always;", "add_header X-Content-Type-Options nosniff always;",
                          "add_header X-Frame-Options DENY always;", "add_header Referrer-Policy no-referrer always;",
                          "add_header Content-Security-Policy \"default-src 'none'; base-uri 'none'; "
                          "frame-ancestors 'none'; form-action 'none'\" always;"):
            self.assertIn(directive, block)
        guard = re.search(r'if \(\$request_uri !~ "([^"]+)"\)', block).group(1)
        for path in ("/jarvis/", "/jarvis/index.html", "/jarvis/?v=1", "/jarvis/index.html?q=x"):
            self.assertRegex(path, guard)
        for path in ("/", "/jarvis", "/jarvis/app.js", "/jarvis//", "/jarvis/%69ndex.html", "/jarvis/api/send",
                     "/jarvis/stream", "/jarvis/index.html.bak", "/jarvis/indexXhtml"):
            self.assertNotRegex(path, guard)
        self.assertNotRegex(block, r"(?m)^\s*(proxy_pass|include|rewrite|error_page)\s")
        page = re.search(r"return 503 '([^']+)';", block).group(1)
        self.assertIn('<meta http-equiv="refresh" content="6;url=/jarvis/">', page)
        self.assertIn('<a href="/jarvis/">立即重连</a>', page)
        self.assertNotRegex(page, r"(?i)\$|<script|<form|https?://")

    def test_host_subpath_and_header_boundaries(self):
        config = (ROOT / "nginx.conf").read_text()
        proxy = (ROOT / "proxy.inc").read_text()
        self.assertEqual(re.findall(r"^location (.*?) \{", config, re.M),
                         ["= /jarvis", "^~ /jarvis/", "@jarvis_reconnect"])
        redirect = config.split("location ^~ /jarvis/")[0]
        self.assertIn("return 308 https://relay.example.com/jarvis/;", redirect)
        for block in (redirect, proxy):
            self.assertIn('if ($http_host != "relay.example.com") { return 444; }', block)
            self.assertIn('if ($ssl_server_name != "relay.example.com") { return 444; }', block)
        self.assertNotIn("jarvis.relay.example.com", config + proxy)
        self.assertNotRegex(config, r"(?m)^\s*(?:server\s*\{|listen |ssl_certificate|limit_(?:req|conn)_zone|client_header_timeout)")
        self.assertEqual(re.findall(r"^proxy_pass (.*);", proxy, re.M), ["http://127.0.0.1:14784"])
        for header, value in (("Host", "relay.example.com"), ("Origin", "https://relay.example.com"),
                              ("Cookie", ""), ("Forwarded", ""), ("X-Forwarded-For", "")):
            self.assertIn(f'proxy_set_header {header} "{value}";', proxy)
        self.assertIn("proxy_hide_header Set-Cookie;", proxy)
        self.assertIn("proxy_cache off;", proxy)
        guard = re.search(r'if \(\$request_uri !~ "([^"]+)"\)', proxy).group(1)
        for path in ("/jarvis/", "/jarvis/stream", "/jarvis/fonts/pixel.woff2", "/jarvis/icon-512.png",
                     "/jarvis/api/upload?cwd=%2Ftest&path=a%20b.txt", "/jarvis/api/confirm-lan"):
            self.assertRegex(path, guard)
        for path in ("/jarvis//stream", "/jarvis/./app.js", "/jarvis/api/../stream", "/jarvis/%61pi/me"):
            self.assertNotRegex(path, guard)

    def test_http_include_only_defines_rate_and_connection_zones(self):
        config = (ROOT / "nginx.conf").read_text()
        limits = (ROOT / "limits.conf").read_text()
        directives = [line.strip() for line in limits.splitlines() if line.strip() and not line.startswith("#")]
        expected = {"limit_conn_zone $binary_remote_addr zone=jarvis_connections:1m;"}
        for zone, rate in (("request", "6r/m"), ("wait", "30r/m"), ("login", "30r/m"), ("api", "10r/s")):
            expected.add(f"limit_req_zone $binary_remote_addr zone=jarvis_{zone}:1m rate={rate};")
        self.assertCountEqual(directives, expected)
        for value in ("limit_conn jarvis_connections 24;", "limit_conn_status 429;", "limit_req_status 429;",
                      "limit_req zone=jarvis_request burst=2 nodelay;", "limit_req zone=jarvis_wait burst=4 nodelay;"):
            self.assertIn(value, config)


if __name__ == "__main__":
    unittest.main(verbosity=2)
