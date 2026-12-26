"""Adapt locked Node distributions to their current dependency APIs."""

import argparse
import base64
import gzip
import hashlib
import io
import json
from pathlib import Path
import tarfile


CONTAINER = [(b"this.container.loadSync(", b"this.container.load(", 20),
             (b"this.container.unbindAllSync(", b"this.container.unbindAll(", 1)]
CHANGES = {
    "javascript-obfuscator": {"package/dist/index.js": CONTAINER, "package/dist/index.cli.js": CONTAINER},
    "vercel-cli-exec": {"package/dist/exec.js": [
        (b"import_execa.default", b"import_execa.execa", 1),
        (b"execaOptions.signal =", b"execaOptions.cancelSignal =", 1),
    ]},
}


def repack(name: str, source: Path, expected: str, destination: Path):
    with source.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha512").digest()
    if "sha512-" + base64.b64encode(digest).decode() != expected:
        raise ValueError("Publisher tarball digest mismatch")
    targets = CHANGES[name].copy()
    with tarfile.open(source) as archive, destination.open("wb") as output:
        with gzip.GzipFile(filename="", fileobj=output, mode="wb", mtime=0, compresslevel=9) as compressed, \
                tarfile.open(mode="w", fileobj=compressed) as result:
            for item in archive:
                if not item.isfile():
                    raise ValueError("Unexpected member in the publisher tarball")
                contents = archive.extractfile(item).read()
                if item.name in targets:
                    for old, new, count in targets.pop(item.name):
                        if contents.count(old) != count:
                            raise ValueError(f"Review changed API calls in {item.name} before repacking")
                        contents = contents.replace(old, new)
                item.size = len(contents)
                result.addfile(item, io.BytesIO(contents))
            if targets:
                raise ValueError("Missing Node entry points")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name", choices=CHANGES)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    record = Path(__file__).resolve().parents[2] / "third_party" / args.name / "source.json"
    upstream = json.loads(record.read_text())["projectBuild"]["upstreamDistribution"]
    repack(args.name, args.source, upstream["integrity"], args.destination)
