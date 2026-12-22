"""Expose a locally rebuilt npm package to the next build without registry access."""
from pathlib import Path
import sys
import tarfile
import tempfile

archive, destination = Path(sys.argv[1]), Path(sys.argv[2])
destination.parent.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(dir=destination.parent) as stage:
    with tarfile.open(archive) as bundle:
        bundle.extractall(stage, filter="data")
    package = Path(stage, "package")
    if not (package / "package.json").is_file():
        raise ValueError("Rebuilt dependency has no package manifest")
    package.rename(destination)
