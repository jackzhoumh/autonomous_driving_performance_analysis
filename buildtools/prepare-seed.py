"""Materialize the previously verified Go bootstrap archive in a build workspace."""
import hashlib
import json
from pathlib import Path
import sys
import tarfile
import zipfile


def main():
    root = Path(__file__).resolve().parents[1]
    host, destination = sys.argv[1], Path(sys.argv[2]).resolve()
    record = json.loads((root / "buildtools/seeds.json").read_text())["platforms"][host]["go"]
    archive = root / record["archive"]
    with archive.open("rb") as contents:
        if hashlib.file_digest(contents, "sha256").hexdigest() != record["sha256"]:
            raise ValueError("Go seed archive integrity mismatch")
    destination.mkdir(exist_ok=False, parents=True)
    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as zipped:
            for name in zipped.namelist():
                (destination / name).resolve().relative_to(destination)
            zipped.extractall(destination)
    else:
        with tarfile.open(archive) as source:
            source.extractall(destination, filter="data")
    executable = destination / "go/bin" / ("go.exe" if host == "win32-x64" else "go")
    with executable.open("rb") as contents:
        if hashlib.file_digest(contents, "sha256").hexdigest() != record["executableSha256"]:
            raise ValueError("Go seed executable integrity mismatch")


if __name__ == "__main__":
    main()
