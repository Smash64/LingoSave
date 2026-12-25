"""Verify a native CI archive before publishing it. Never execute archive contents."""
import hashlib
import pathlib
import plistlib
import re
import stat
import struct
import sys
import zipfile

root = pathlib.Path(__file__).resolve().parents[1]
# A local checkout can be supplied for an independent check.
if len(sys.argv) > 2:
    root = pathlib.Path(sys.argv[2]).resolve()
archive = pathlib.Path(sys.argv[1])
expected_plist = (root / "macos/Info.plist").read_bytes()
version = plistlib.loads(expected_plist)["CFBundleShortVersionString"]
assert re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)
assert archive.name == f"LingoSave-macOS-arm64-{version}.zip"
app = "LingoSave.app/Contents/"
prefix = app + "Resources/app/"
with zipfile.ZipFile(archive) as z:
    assert z.testzip() is None, "corrupt ZIP"
    names = z.namelist()
    assert len(names) == len(set(names)), "duplicate ZIP paths"
    assert all(not pathlib.PurePosixPath(n).is_absolute() and ".." not in pathlib.PurePosixPath(n).parts for n in names)
    assert z.read(app + "Info.plist") == expected_plist
    exe = app + "MacOS/LingoSave"
    data = z.read(exe)
    assert data[:4] == b"\xcf\xfa\xed\xfe"  # 64-bit little-endian Mach-O
    assert struct.unpack_from("<I", data, 4)[0] == 0x0100000C  # ARM64
    assert (z.getinfo(exe).external_attr >> 16) & stat.S_IXUSR, "executable bit missing"
    assert z.read(app + "_CodeSignature/CodeResources"), "signature resources missing"
    assert z.read("安装说明.txt") == (root / "macos/安装说明.txt").read_bytes()
    # Check every source resource and the complete file set from the packaging script.
    build = (root / "build-macos.ps1").read_text(encoding="utf-8-sig")
    file_block = re.search(r"\$files\s*=\s*@\((.*?)\n\s*\)", build, re.S)
    assert file_block, "packaging file list not found"
    expected = set(re.findall(r"'([^']+)'", file_block.group(1)))
    plugin_dir = "tools/yt-dlp-plugins/lingosave/yt_dlp_plugins/extractor"
    expected.update(p.relative_to(root).as_posix() for p in (root / plugin_dir).glob("*.py"))
    actual = {n[len(prefix):] for n in names if n.startswith(prefix) and not n.endswith("/")}
    assert actual == expected, f"source file set differs: {sorted(actual ^ expected)}"
    for path in sorted(expected):
        assert z.read(prefix + path) == (root / path).read_bytes(), f"source mismatch: {path}"
print(f"Verified macOS {version}; {len(expected)} matching source files.")
print(hashlib.sha256(archive.read_bytes()).hexdigest())
