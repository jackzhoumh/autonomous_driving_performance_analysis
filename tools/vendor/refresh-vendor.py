"""Refresh the pinned archives. Normal installation uses tools/vendor/offline-deps.mjs."""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
VENDOR = ROOT / "third_party"


def digest(path, algorithm):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, algorithm).digest()


def archive(path, url, algorithm, expected, cache=None):
    if path.is_file() and digest(path, algorithm) == expected:
        return
    if not url:
        raise ValueError(f"Restore the project-pinned archive from its source backup: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as output:
        temporary = Path(output.name)
    try:
        if cache and cache.is_file() and digest(cache, algorithm) == expected:
            shutil.copyfile(cache, temporary)
        else:
            if not url.startswith("https://"):
                raise ValueError(f"Expected an HTTPS archive URL for {path.name}")
            request = urllib.request.Request(url, headers={"User-Agent": "adpa-vendor-refresh/1"})
            with urllib.request.urlopen(request, timeout=120) as response, temporary.open("wb") as output:
                shutil.copyfileobj(response, output)
        if digest(temporary, algorithm) != expected:
            raise ValueError(f"Integrity mismatch for {path.name}")
        temporary.chmod(0o644)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def restore_npm(pkg):
    expected = base64.b64decode(pkg["integrity"].removeprefix("sha512-"), validate=True)
    key = expected.hex()
    cache = Path(os.environ.get("npm_config_cache", Path.home() / ".npm")) / "_cacache/content-v2/sha512"
    archive(VENDOR / pkg["file"], pkg.get("url"), "sha512", expected, cache / key[:2] / key[2:4] / key[4:])


def restore_model_tools():
    inputs = {}
    for packages in json.loads((VENDOR / "model-python.json").read_text())["platforms"].values():
        for pkg in packages:
            inputs[pkg["file"]] = (pkg["url"], pkg["sha256"])
    for folder in ("acados", "acado", "libzip",
                   "zlib", "protobuf-cpp", "protocompile",
                   "protobuf-go", "go-golang.org--x--sync"):
        meta = json.loads((VENDOR / folder / "source.json").read_text())
        inputs[meta["localArchive"]] = (meta.get("archiveUrl"), meta["archiveSha256"])
        for sub in meta.get("submoduleSources", {}).values():
            inputs[sub["localArchive"]] = (sub["archiveUrl"], sub["sha256"])
        for tool in meta.get("hostTools", {}).values():
            inputs[tool["localArchive"]] = (tool["url"], tool["sha256"])
    for name, (url, sha) in inputs.items():
        target = VENDOR / name
        archive(target, url, "sha256", bytes.fromhex(sha))
        if target.name.startswith("t_renderer-") and target.suffix != ".exe":
            target.chmod(0o755)


def restore_wheels(manifest):
    pip = json.loads((VENDOR / "pip/source.json").read_text())
    archive(VENDOR / pip["distributions"][0], pip["wheelUrl"], "sha256", bytes.fromhex(pip["wheelSha256"]))
    wheels = {p["file"]: p for group in [manifest["wheels"], *manifest["platforms"].values()] for p in group}
    local = next(p for p in wheels.values() if p["name"] == "cyber-record")
    for pkg in wheels.values():
        if pkg.get("url"):
            archive(VENDOR / pkg["file"], pkg["url"], "sha256", bytes.fromhex(pkg["sha256"]))
        if pkg.get("licenseNotice"):
            archive(VENDOR / pkg["licenseNotice"], pkg["licenseUrl"], "sha256", bytes.fromhex(pkg["licenseSha256"]))
    build_cyber_record(manifest, local)


def build_cyber_record(manifest, local):
    source = VENDOR / local["sourceDirectory"]
    for filename, expected in manifest["sourceFiles"].items():
        if digest(source / filename, "sha256").hex() != expected:
            raise ValueError(f"Source mismatch for cyber-record/{filename}")
    wheel = VENDOR / local["file"]
    if wheel.is_file() and digest(wheel, "sha256").hex() == local["sha256"]:
        return
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        packaging_source = work / 'src'
        shutil.copytree(source, packaging_source)
        # Keep the wheel's recorded Unix member modes independent of tar's
        # safe extraction filter and of the caller's umask.
        for file in packaging_source.rglob('*'):
            if file.is_file() and not file.is_symlink():
                file.chmod(0o664)
        links = [arg for group in [manifest["wheels"], *manifest["platforms"].values()] for p in group
                 if (VENDOR / p["file"]).is_file() for arg in ("--find-links", str((VENDOR / p["file"]).parent))]
        options = {'umask': 0o002} if os.name != 'nt' else {}
        subprocess.run([sys.executable, "-m", "pip", "--isolated", "wheel", "--no-index", "--no-deps",
                        "--no-cache-dir", *links, "-w", str(work), str(packaging_source)], check=True,
                       env={**os.environ, "SOURCE_DATE_EPOCH": "946684800", "PIP_CONFIG_FILE": os.devnull}, **options)
        built = work / wheel.name
        if digest(built, "sha256").hex() != local["sha256"]:
            raise ValueError(f"Rebuilt wheel mismatch: {wheel.name}")
        wheel.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=wheel.parent, delete=False) as output, built.open("rb") as content:
            shutil.copyfileobj(content, output)
        os.chmod(output.name, 0o644)
        os.replace(output.name, wheel)


if __name__ == "__main__":
    manifest = json.loads((VENDOR / "manifest.json").read_text())
    glog = json.loads((VENDOR / "glog/source.json").read_text())
    archive(VENDOR / glog['localArchive'], glog['archiveUrl'], 'sha256', bytes.fromhex(glog['archiveSha256']))
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(restore_npm, manifest["npm"]))
    restore_wheels(manifest["python"])
    restore_model_tools()
