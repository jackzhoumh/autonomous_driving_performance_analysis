"""Restore a missing expanded tree using its locked distribution and digest."""
import argparse
import base64
import bz2
import hashlib
import json
import gzip
import lzma
import struct
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request
import zipfile

from source_tree import tree_digest
from input_cache import locked, prepare, source_archive

ROOT = Path(__file__).resolve().parents[2] / "third_party"


def acquire(url, filename, expected):
    if not url.startswith("https://"):
        raise ValueError("An HTTPS source URL is required")
    with urllib.request.urlopen(url, timeout=120) as response, filename.open("wb") as target:
        shutil.copyfileobj(response, target)
    with filename.open("rb") as target:
        if hashlib.file_digest(target, "sha256").hexdigest() != expected:
            raise ValueError("Source archive digest mismatch")
    return filename


def expand(file, folder, excluded=()):
    folder.mkdir()
    if zipfile.is_zipfile(file):
        with zipfile.ZipFile(file) as archive:
            for name in archive.namelist():
                (folder / name).resolve().relative_to(folder.resolve())
            archive.extractall(folder)
    else:
        with tarfile.open(file) as archive:
            archive.extractall(folder, members=(m for m in archive if m.name not in excluded), filter="data")
    while True:
        members = list(folder.iterdir())
        if len(members) != 1 or not members[0].is_dir():
            return folder
        folder = members[0]


def expand_source_rpm(archive, destination):
    """Unpack the verified GCC source RPM and its original upstream tarball."""
    destination.mkdir()
    packaging = destination / "packaging"
    packaging.mkdir()
    with archive.open("rb") as stream:
        stream.seek(96)
        for signature in (True, False):
            header = stream.read(16)
            if header[:3] != bytes.fromhex("8eade8"):
                raise ValueError("Invalid RPM header")
            entries, size = struct.unpack(">II", header[8:16])
            stream.seek(entries * 16 + size, 1)
            if signature:
                stream.seek((-stream.tell()) % 8, 1)
        packed = stream.read()
    if packed.startswith(bytes.fromhex("1f8b")):
        unpacked = gzip.decompress(packed)
    elif packed.startswith(b"BZh"):
        unpacked = bz2.decompress(packed)
    else:
        unpacked = lzma.decompress(packed)
    offset = 0
    while offset < len(unpacked):
        header = unpacked[offset:offset + 110]
        if header[:6] not in (b"070701", b"070702"):
            raise ValueError("Invalid source cpio header")
        fields = [int(header[i:i+8], 16) for i in range(6, 110, 8)]
        mode, length, namesize = fields[1], fields[6], fields[11]
        start = offset + 110
        name = unpacked[start:start+namesize-1].decode()
        start = (start + namesize + 3) & ~3
        if name == "TRAILER!!!":
            break
        if start + length > len(unpacked) or mode & 0o170000 != 0o100000:
            raise ValueError("Unexpected source RPM member")
        file = (packaging / name).resolve()
        file.relative_to(packaging.resolve())
        file.parent.mkdir(exist_ok=True, parents=True)
        file.write_bytes(unpacked[start:start+length])
        file.chmod(mode & 0o777)
        offset = (start + length + 3) & ~3
    originals = [file for file in packaging.glob("gcc-*.tar.*") if tarfile.is_tarfile(file)]
    if not originals:
        raise ValueError("Missing upstream GCC archive")
    upstream = destination / "upstream"
    upstream.mkdir()
    for original in originals:
        with tarfile.open(original) as tar:
            tar.extractall(upstream, filter="data")
    return destination


def registered_archive(record, version, offline):
    if not record.get("localArchive"):
        return None
    item = source_archive(record, version)
    if record.get("downloadOnly") and not item.destination.is_file():
        with locked("materialize-inputs"):
            prepare([item], offline=offline)
    return item.destination


def restore(folder, *, offline=False, verify_only=False):
    folder = (ROOT / folder).resolve()
    folder.relative_to(ROOT)
    meta = json.loads((folder / "source.json").read_text())
    rule = json.loads((folder / "build.json").read_text())
    excluded = rule.get("sourceExcludes", ())
    current = folder / "src"
    if current.exists() and not verify_only:
        if tree_digest(current, excludes=excluded) != rule["treeSha256"]:
            raise ValueError("Modified source tree; preserve local changes before restoring")
        return
    with tempfile.TemporaryDirectory(dir=folder, prefix='.tmp-source-') as work:
        temp = Path(work)
        registered = registered_archive(meta, meta["version"], offline)
        if registered and registered.is_file():
            file = registered
        elif meta["kind"] == "published-distribution" and meta.get("distributions"):
            file = ROOT / next(name for name in meta["distributions"] if name)
        elif offline:
            raise FileNotFoundError(f"Missing registered source archive: {folder.relative_to(ROOT)}")
        elif meta.get("gitArchive"):
            spec = meta["gitArchive"]
            revision = spec["revision"]
            directory = spec["directory"]
            if (not re.fullmatch(r"[0-9a-f]{40}", revision) or not spec["repository"].startswith("https://")
                    or directory.startswith("/") or ".." in Path(directory).parts):
                raise ValueError("Invalid registered Git archive")
            checkout = temp / "git"
            subprocess.run(["git", "init", "-q", checkout], check=True)
            subprocess.run(["git", "-C", checkout, "fetch", "--depth=1", "--filter=blob:none",
                            spec["repository"], revision], check=True)
            file = temp / "source.tar.gz"
            subprocess.run(["git", "-C", checkout, "archive", "--format=tar.gz", "--prefix=" + spec["prefix"],
                            "--output=" + str(file), revision, "--", directory], check=True)
        elif meta.get("archiveUrl"):
            file = acquire(meta["archiveUrl"], temp / "archive", meta["archiveSha256"])
        elif registered:
            raise FileNotFoundError(registered)
        elif meta.get("goModule"):
            file = next((folder / "distfiles").glob("*.zip"))
        elif meta["name"] == "glog":
            file = next((folder / "distfiles").glob("*.tar.gz"))
        else:
            raise ValueError("Restore this project-pinned source from the project backup")
        with file.open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() != meta["archiveSha256"]:
                raise ValueError("Local archive digest mismatch")
        if meta["kind"] == "published-distribution" and file.suffix == ".js":
            source = temp / "release"
            source.mkdir()
            shutil.copyfile(file, source / file.name)
            for basename, record in meta.get("hostTools", {}).items():
                asset = ROOT / record["localArchive"]
                if Path(basename).name != basename or hashlib.sha256(asset.read_bytes()).hexdigest() != record["sha256"]:
                    raise ValueError(f"Published asset digest mismatch: {basename}")
                shutil.copyfile(asset, source / basename)
        else:
            source = (expand_source_rpm(file, temp / "extract") if meta.get("sourceFormat") == "source-rpm"
                      else expand(file, temp / "extract") / meta.get("archiveSubdirectory", ""))
        for index, (subdir, sub) in enumerate(meta.get("submoduleSources", {}).items()):
            child = (source / subdir).resolve()
            child.relative_to(source.resolve())
            if child.exists():
                child.rmdir()
            child.parent.mkdir(parents=True, exist_ok=True)
            archive = registered_archive(sub, meta["version"], offline)
            if archive is None or not archive.is_file():
                if offline:
                    raise FileNotFoundError(f"Missing registered submodule archive: {folder.relative_to(ROOT)}/{subdir}")
                archive = acquire(sub["archiveUrl"], temp / f"archive-{index}", sub["sha256"])
            if hashlib.sha256(archive.read_bytes()).hexdigest() != sub["sha256"]:
                raise ValueError("Submodule archive digest mismatch")
            expand(archive, temp / f"tree-{index}", sub.get("excludeMembers", ())).rename(child)
        if meta.get("overlayArchive"):
            publication = ROOT / meta["overlayArchive"]
            with publication.open("rb") as stream:
                sri = "sha512-" + base64.b64encode(hashlib.file_digest(stream, "sha512").digest()).decode()
            if sri != meta["overlayIntegrity"]:
                raise ValueError("Published overlay digest mismatch")
            material = expand(publication, temp / "published")
            for relative in meta["overlayFiles"]:
                destination = (source / relative).resolve()
                destination.relative_to(source.resolve())
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(material / relative, destination)
        for before, after in meta.get('sourceRenames', {}).items():
            original = (source / before).resolve()
            replacement = (source / after).resolve()
            original.relative_to(source.resolve())
            replacement.relative_to(source.resolve())
            if replacement.exists():
                raise ValueError(f'Source rename would overwrite {after}')
            original.rename(replacement)
        if meta.get("goSumAdditions"):
            sums = source / "go.sum"
            entries = set(sums.read_bytes().splitlines())
            entries.update(line.encode("ascii") for line in meta["goSumAdditions"])
            sums.write_bytes(b"\n".join(sorted(entries)) + b"\n")
        if tree_digest(source, excludes=excluded) != rule["treeSha256"]:
            raise ValueError("Expanded source does not match the registered tree")
        if not verify_only:
            source.rename(current)


def main(folder, *, offline=False, verify_only=False):
    with locked(f'source:{folder}'):
        restore(folder, offline=offline, verify_only=verify_only)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", help="Library directory relative to third_party")
    parser.add_argument('--offline', action='store_true', help='Require locally prepared archives')
    parser.add_argument('--verify-only', action='store_true', help='Verify the reconstructed tree without replacing src')
    args = parser.parse_args()
    main(args.folder, offline=args.offline, verify_only=args.verify_only)
