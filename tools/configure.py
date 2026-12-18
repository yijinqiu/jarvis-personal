#!/usr/bin/env python3
"""Render a relay deployment in build/configured. Never modify the checkout."""
import argparse
import re
import shutil
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PLACEHOLDER = "relay.example.com"
LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
# Copy only the sources needed by the apps, tests and deployment.
PATTERNS = (
    "LICENSE", "THIRD_PARTY_NOTICES.md", "README.md", ".gitignore", ".gitattributes",
    "package.json", "package-lock.json", "启动贾维斯.command", "docs/tailscale.md",
    "安装安卓手机.command", "更新贾维斯.command", "docs/android-local.md",
    "docs/activity.png", "docs/home.png", "docs/commands.png",
    "apple/*.md", "apple/Jarvis.xcodeproj/project.pbxproj", "apple/Jarvis/*.swift",
    "apple/Jarvis/Info.plist", "apple/Jarvis/Assets.xcassets/**/Contents.json",
    "apple/Jarvis/Assets.xcassets/**/AppIcon.png", "apple/Tests/*.swift",
    "apple/Tests/*.sh", "apple/WatchPreview.html", "apple/Watch/*.swift",
    "apple/Watch/Watch.xcconfig", "apple/Watch/Push.entitlements",
    "apple/Watch/Assets.xcassets/**/Contents.json", "apple/Watch/Assets.xcassets/**/AppIcon.png",
    "apple/Watch/Assets.xcassets/**/Robot.png",
    "android/*.java", "android/*.sh", "android/AndroidManifest.xml", "android/config.ini",
    "native/*.swift", "native/*.plist", "native/*.sh", "native/*.py", "native/README.md",
    "server/*.mjs", "server/recognize.py", "test/*.mjs", "test/*.swift", "test/*.sh",
    "public/*.js", "public/*.css", "public/index.html", "public/manifest.webmanifest",
    "public/icon.svg", "public/icon-*.png", "public/touch.png",
    "public/fonts/pixel.woff2", "public/fonts/SOURCE.md", "public/fonts/OFL.txt",
    "public/fonts/LICENSES/*/*.txt", "windows/CreateShortcut.cmd", "windows/Shortcut.js",
    "windows/README.txt", "windows/Jarvis.ico", "windows/shortcut.test.mjs",
    "relay/metrics/*.py", "relay/metrics/*.conf", "relay/metrics/*.timer",
    "relay/metrics/*.service", "relay/metrics/README.md", "relay/metrics/sites.example.json",
    "relay/*.conf", "relay/proxy.inc", "relay/authorized_keys.example",
    "relay/start-tunnel.sh", "relay/test_offline.py", "relay/README.md",
)


def hostname(value):
    name = value.lower()
    labels = name.split(".")
    if (not value.isascii() or len(name) > 253 or len(labels) < 2
            or not all(LABEL.fullmatch(part) for part in labels)
            or not re.fullmatch(r"[a-z]{2,63}|xn--[a-z0-9-]+", labels[-1])
            or labels[-1] in ("localhost", "local", "invalid", "example", "test")
            or name in ("ts.net", PLACEHOLDER) or name.endswith((".ts.net", "." + PLACEHOLDER))):
        raise argparse.ArgumentTypeError("请提供自己控制的 DNS 域名，不带协议、端口或路径")
    return name


def render(host, root=ROOT):
    build = root / "build"
    dest = build / "configured"
    if build.is_symlink() or dest.is_symlink() or dest.exists():
        raise ValueError("请先移走原有的 build/configured 目录，并确保 build 不是符号链接")
    build.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=build) as tmp:
        stage = Path(tmp) / "configured"
        for pattern in PATTERNS:
            sources = sorted(root.glob(pattern))
            if not sources:
                raise ValueError(f"缺少源文件 {pattern}")
            for src in sources:
                rel = src.relative_to(root)
                if not src.is_file() or src.resolve() != src or src.name.startswith(".") and "*" in pattern:
                    raise ValueError(f"不支持的源文件 {rel}")
                out = stage / rel
                out.parent.mkdir(parents=True, exist_ok=True)
                data = src.read_bytes()
                if src.suffix not in {".png", ".ico", ".woff2"}:
                    for sep in (".", "[.]", r"\."):
                        data = data.replace(PLACEHOLDER.replace(".", sep).encode(),
                                            host.replace(".", sep).encode())
                out.write_bytes(data)
                shutil.copymode(src, out)
        stage.rename(dest)
    return dest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("domain", type=hostname)
    args = parser.parse_args()
    try:
        path = render(args.domain)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    print(f"已生成 {path}\n入口 https://{args.domain}/jarvis/\n请进入生成目录按 relay/README.md 部署并重新构建。")
