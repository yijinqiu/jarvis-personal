#!/usr/bin/env python3
"""Encode generated solid colors only. Never opens ScreenCaptureKit or posts input."""
import json
import os
import pathlib
import struct
import subprocess

root = pathlib.Path(__file__).resolve().parent.parent
build = pathlib.Path(os.environ.get("JARVIS_BUILD_DIR", root / "build"))
if build.name != "Jarvis.noindex":
    build /= "Jarvis.noindex"
host = build / "JarvisHost-test"
result = subprocess.run([str(host), "--self-test-encoder"],
                        capture_output=True, timeout=10)
assert result.returncode == 0, result.stderr.decode(errors="replace")
data = result.stdout
metadata = None
keys = 0
frames = 0
while data:
    assert len(data) >= 5
    size = struct.unpack(">I", data[:4])[0]
    assert len(data) >= size + 4
    kind, payload = data[4], data[5:4 + size]
    data = data[4 + size:]
    if kind == 0:
        meta = json.loads(payload)
        assert meta["type"] == "video", meta
        metadata = meta
        assert meta["width"] == 640 and meta["height"] == 360
        assert meta["codec"].startswith("avc1.") and len(meta["codec"]) == 11
        continue
    assert metadata is not None, "video before decoder configuration"
    assert payload.startswith(b"\x00\x00\x00\x01")
    units = [nal for nal in payload.split(b"\x00\x00\x00\x01") if nal]
    kinds = [nal[0] & 0x1f for nal in units]
    if kind == 1:
        keys += 1
        assert 7 in kinds and 8 in kinds and 5 in kinds, "keyframe lacks SPS/PPS/IDR"
        sps = next(nal for nal in units if nal[0] & 0x1f == 7)
        assert metadata["codec"].lower() == "avc1." + sps[1:4].hex()
        assert sps[1] == 66, "encoder did not use H.264 Baseline"
    else:
        assert kind == 2 and 1 in kinds
    frames += 1
assert frames == 11, (frames, keys)
assert keys >= 3, "requested keyframe/idle replay missing"
print(f"PASS: {frames} synthetic H.264 frames, {keys} SPS/PPS/IDR keyframes, Baseline, Annex B, codec metadata; hardware={metadata['hardware']}")
