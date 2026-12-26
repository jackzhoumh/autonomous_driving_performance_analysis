"""Install the archived Python model-generation tools in a private, verified venv."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import tempfile
import venv

from package_managers import install_pip, pip_wheel

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "third_party"


@contextmanager
def install_lock(file):
    with file.open("a+b") as handle:
        if os.name == "nt":
            import msvcrt
            if handle.tell() == 0:
                handle.write(b"0")
                handle.flush()
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            if os.name == "nt":
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle, fcntl.LOCK_UN)


def prepare():
    tag = {"Linux": "linux", "Windows": "win32", "Darwin": "darwin"}[platform.system()]
    machine = platform.machine().lower()
    tag += "-" + {"x86_64": "x64", "amd64": "x64", "arm64": "arm64", "aarch64": "arm64"}[machine]
    manifest = json.loads((VENDOR / "model-python.json").read_text())
    if f"{sys.version_info.major}.{sys.version_info.minor}" != manifest["python"]:
        raise ValueError("Model generation requires Python " + manifest["python"])
    files = manifest["platforms"][tag]
    signature = hashlib.sha256(json.dumps(files,sort_keys=True).encode() + pip_wheel().read_bytes()).hexdigest()
    # Immutable environment names also isolate simultaneous version upgrades.
    directory = ROOT / "out" / tag / "model-python" / signature
    executable = directory / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    marker = directory / ".model-wheels-verified"
    if marker.is_file() and marker.read_text() == signature and executable.is_file():
        return executable
    requirements = []
    locations = set()
    for item in files:
        file = VENDOR / item["file"]
        with file.open("rb") as stream:
            if hashlib.file_digest(stream,"sha256").hexdigest() != item["sha256"]:
                raise ValueError(f"Model wheel digest mismatch: {file.name}")
        locations.add(file.parent)
        requirements.append(f'{item["name"]}=={item["version"]} --hash=sha256:{item["sha256"]}')
    directory.mkdir(parents=True,exist_ok=True)
    with install_lock(directory / ".install.lock"):
        if marker.is_file() and marker.read_text() == signature and executable.is_file():
            return executable
        venv.EnvBuilder(with_pip=True).create(directory)
        install_pip(executable)
        with tempfile.TemporaryDirectory() as work:
            recipe = Path(work) / "requirements.txt"
            recipe.write_text("\n".join(requirements)+"\n")
            command = [str(executable),"-m","pip","--isolated","install","--no-index",
                       "--no-cache-dir","--force-reinstall","--require-hashes","--only-binary=:all:"]
            for location in sorted(locations):
                command.extend(["--find-links",str(location)])
            subprocess.run(command+["-r",str(recipe)],check=True,stdout=sys.stderr)
        subprocess.run([str(executable),"-m","pip","check"],check=True,stdout=sys.stderr)
        marker.write_text(signature)
    return executable


if __name__ == "__main__":
    print(prepare())
