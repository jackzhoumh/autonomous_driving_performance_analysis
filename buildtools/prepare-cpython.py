"""Build the pinned CPython on Linux runners from the verified local archive."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile


def main():
    root = Path(__file__).resolve().parents[1]
    source = json.loads((root / "third_party/cpython/source.json").read_text(encoding="utf-8"))
    archive = root / "third_party" / source["localArchive"]
    prefix = root / "out/cpython"
    prefix.parent.mkdir(parents=True, exist_ok=True)
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != source["archiveSha256"]:
            raise ValueError("CPython source archive digest mismatch")
    with tempfile.TemporaryDirectory(dir=prefix.parent) as tmp:
        with tarfile.open(archive) as tar:
            tar.extractall(tmp, filter="data")
        directory, = Path(tmp).iterdir()
        env = {**os.environ, "CFLAGS": "-O2 -g0"}
        subprocess.run(["./configure", "--prefix=" + str(prefix), "--without-static-libpython"],
                       cwd=directory, env=env, check=True)
        subprocess.run(["make", "-j4"], cwd=directory, env=env, check=True)
        subprocess.run(["make", "-j4", "install"], cwd=directory, env=env, check=True)
    version = subprocess.check_output([prefix / "bin/python3", "--version"], text=True).strip()
    if version != "Python " + source["version"]:
        raise ValueError("Built CPython does not match the locked version")


if __name__ == "__main__":
    main()
