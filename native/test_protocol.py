#!/usr/bin/env python3
"""Exercise framing and access denial. Never authorizes, captures, or posts events."""
import json
import os
import pathlib
import struct
import subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent
BUILD = pathlib.Path(os.environ.get("JARVIS_BUILD_DIR", ROOT / "build"))
if BUILD.name != "Jarvis.noindex":
    BUILD /= "Jarvis.noindex"
HOST = BUILD / "JarvisHost-test"


def packets(data):
    result = []
    while data:
        assert len(data) >= 5, "truncated packet header"
        size = struct.unpack(">I", data[:4])[0]
        assert 1 <= size <= 16 * 1024 * 1024, "invalid packet size"
        assert len(data) >= 4 + size, "truncated packet"
        kind, payload = data[4], data[5:4 + size]
        result.append((kind, json.loads(payload) if kind == 0 else payload))
        data = data[4 + size:]
    return result


def run(commands):
    result = subprocess.run([str(HOST), "--test-deny"],
                            input=commands, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, timeout=8, check=True)
    output = packets(result.stdout)
    assert output, result.stderr.decode(errors="replace")
    assert all(kind == 0 for kind, _ in output), "denied mode emitted video"
    return [value for _, value in output]


commands = [
    {"type": "status"},
    {"type": "start", "width": 2560, "fps": 60},
    {"type": "pointer", "x": 0.5, "y": 0.5, "action": "down", "button": 0},
    {"type": "key", "code": "KeyA", "down": True},
    {"type": "text", "text": "must not type"},
    {"type": "scroll", "dx": 0, "dy": 100},
    {"type": "keyframe"},
    {"type": "release"},
    {"type": "start", "fps": 999},
    {"type": "unknown"},
    {"type": "stop"},
]
messages = run(b"".join(json.dumps(c).encode() + b"\n" for c in commands))
states = [m for m in messages if m["type"] == "ready"]
assert states and len(states) >= 2
for state in states:
    assert state["screen"] is False and state["input"] is False
    assert state["enabled"] is False and state["inputEnabled"] is False
    assert state["capturing"] is False
    assert isinstance(state["displays"], list)
assert len([m for m in messages if m["type"] == "error"]) == 7, messages
assert any(m.get("reason") == "exit" for m in messages), "EOF did not shut down"
assert any(m["type"] == "error" for m in run(b"not-json\n"))
assert any(m["type"] == "error" for m in run(b"x" * 70_000))
print("PASS: denied start/input, live status, JSON framing, bad commands, length limit, EOF shutdown; no capture/input")
