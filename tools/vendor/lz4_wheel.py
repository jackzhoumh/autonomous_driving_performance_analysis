"""Build the non-experimental python-lz4 extensions for CPython 3.15 with Zig."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sysconfig
import tempfile
import zipfile

from input_cache import CACHE, ROOT, checksum

LIBRARY = ROOT / "third_party/python-lz4"
TARGETS = {
    "linux-x64": ("manylinux_2_28_x86_64", "x86_64-linux-gnu.2.28"),
    "win32-x64": ("win_amd64", "x86_64-windows-gnu"),
    "darwin-arm64": ("macosx_12_0_arm64", "aarch64-macos.12.0"),
}
MODULES = {
    "_version": ["lz4"],
    "block/_block": ["lz4", "lz4hc"],
    "frame/_frame": ["lz4", "lz4hc", "lz4frame", "xxhash"],
}


def build(host, zig, include, output):
    """Use the same source archive for native and cross-compiled wheels."""
    platform, target = TARGETS[host]
    tag = "cp315-cp315-" + platform
    metadata = json.loads((LIBRARY / "source.json").read_text())
    name = "lz4-" + metadata["version"]
    info = name + ".dist-info/"
    src = LIBRARY / "src"
    native = ROOT / "third_party/liblz4/src/lib"
    files = {key: (src / key).read_bytes() for key in (
        "lz4/__init__.py", "lz4/version.py", "lz4/block/__init__.py", "lz4/frame/__init__.py")}
    files[info + "licenses/LICENSE"] = (src / "LICENSE").read_bytes()
    files[info + "licenses/liblz4-LICENSE"] = (native / "LICENSE").read_bytes()
    files[info + "METADATA"] = (src / "PKG-INFO").read_bytes()
    files[info + "WHEEL"] = (
        "Wheel-Version: 1.0\nGenerator: zig\nRoot-Is-Purelib: false\nTag: " + tag + "\n"
    ).encode()
    env = {**os.environ, "ZIG_GLOBAL_CACHE_DIR": str(CACHE / "zig-cache")}
    with tempfile.TemporaryDirectory() as directory:
        env["ZIG_LOCAL_CACHE_DIR"] = directory
        for module, sources in MODULES.items():
            key = "lz4/" + module
            extension = key + (".pyd" if host == "win32-x64" else ".so")
            binary = Path(directory) / Path(extension).name
            flags = {
                "win32-x64": ["-s", include.parent / "libs/python315.lib"],
                "darwin-arm64": ["-Wl,-undefined,dynamic_lookup", "-Wl,-install_name,@rpath/" + binary.name],
                "linux-x64": ["-fPIC"],
            }
            subprocess.run([zig, "cc", "-shared", "-O2", "-g0", "-DNDEBUG", "-I" + str(native),
                            "-I" + str(include), key + ".c", *[native / (s + ".c") for s in sources],
                            "-target", target, *flags[host], "-o", binary], cwd=src, env=env, check=True)
            files[extension] = binary.read_bytes()
    # Stable timestamps, ordering, permissions and uncompressed bytes across hosts.
    records = []
    for key, data in sorted(files.items()):
        digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
        records.append(f"{key},sha256={digest},{len(data)}\n")
    files[info + "RECORD"] = ("".join(records) + info + "RECORD,,\n").encode()
    output.mkdir(parents=True, exist_ok=True)
    target = output / f"{name}-{tag}.whl"
    with zipfile.ZipFile(target, "w") as wheel:
        for key, data in sorted(files.items()):
            entry = zipfile.ZipInfo(key)
            entry.create_system = 3
            wheel.writestr(entry, data)
    return target


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host", choices=TARGETS)
    parser.add_argument("--zig", type=Path, required=True)
    parser.add_argument("--include", type=Path, default=Path(sysconfig.get_path("include")))
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = build(args.host, args.zig.resolve(), args.include.resolve(), args.output)
    print(checksum(result), result)
