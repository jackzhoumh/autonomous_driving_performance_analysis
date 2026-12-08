"""Import a registry-resolved npm lock into the verified offline archive."""

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import tarfile
import tempfile
import urllib.request

import catalog


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def import_package(record):
    name, version, url, integrity = record
    folder = name.lstrip("@").replace("/", "-")
    if not re.fullmatch(r"[\w.-]+", folder) or not re.fullmatch(r"[\w.+-]+", version):
        raise ValueError(f"Invalid package identity {name}@{version}")
    if not url.startswith("https://registry.npmjs.org/") or not integrity.startswith("sha512-"):
        raise ValueError(f"Missing registry URL or SHA-512 for {name}@{version}")
    expected = base64.b64decode(integrity[7:], validate=True)
    root = catalog.VENDOR / folder
    existing = root / "source.json"
    if existing.is_file() and read_json(existing)["version"] != version:
        raise ValueError(f"Retire the existing source before importing {name}@{version}")
    archive = root / "distfiles" / url.rsplit("/", 1)[1]
    archive.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root) as temporary:
        work = Path(temporary)
        if not archive.exists():
            candidate = work / "archive"
            with urllib.request.urlopen(url, timeout=120) as response, candidate.open("wb") as output:
                while chunk := response.read(1024 * 1024):
                    output.write(chunk)
        else:
            candidate = archive
        with candidate.open("rb") as stream:
            if hashlib.file_digest(stream, "sha512").digest() != expected:
                raise ValueError(f"Archive integrity mismatch: {name}@{version}")
        if candidate != archive:
            candidate.replace(archive)
        if not (root / "src").exists():
            with tarfile.open(archive) as tar:
                tar.extractall(work / "extract", filter="data")
            source, = (work / "extract").iterdir()
            source.rename(root / "src")
    pkg = read_json(root / "src/package.json")
    if (pkg.get("name"), pkg.get("version")) != (name, version):
        raise ValueError(f"Unexpected published package in {archive}")
    origin = pkg.get("repository") or url
    repository = origin.get("url", url) if isinstance(origin, dict) else origin
    location = archive.relative_to(catalog.VENDOR).as_posix()
    checksum = hashlib.sha256(archive.read_bytes()).hexdigest()
    meta = {"name": name, "version": version, "kind": "published-distribution",
            "origin": repository, "revision": pkg.get("gitHead") or version,
            "distributions": [location], "archiveSha256": checksum, "archiveUrl": url,
            "sourceIssue": "Expanded npm release; independent upstream rebuild not verified."}
    catalog.write(root / "source.json", meta)
    return {"name": name, "version": version, "file": location, "url": url,
            "integrity": integrity, "license": pkg.get("license", "See publisher notice"),
            "sourceDirectory": (root / "src").relative_to(catalog.VENDOR).as_posix(),
            "revision": meta["revision"], "repository": repository}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Directory holding package.json and package-lock.json")
    options = parser.parse_args()
    lock = read_json(options.directory / "package-lock.json")
    manifest = read_json(catalog.VENDOR / "manifest.json")
    known = {(p["name"], p["version"]): p for p in manifest["npm"]}
    needed = {}
    versions = {}
    for location, entry in lock["packages"].items():
        if location:
            key = (entry.get("name") or location.rsplit("node_modules/", 1)[-1], entry["version"])
            if versions.setdefault(*key) != key[1]:
                raise ValueError(f"Resolve the multiple versions of {key[0]} before importing")
            needed[key] = (*key, entry["resolved"], entry["integrity"])
            if key in known:
                registered = known[key]
                accepted = {registered["integrity"], registered.get("upstreamDistribution", {}).get("integrity")}
                if entry["integrity"] not in accepted:
                    raise ValueError(f"Previously archived content changed for {key}")
    with ThreadPoolExecutor(max_workers=10) as pool:
        new = list(pool.map(import_package, (v for k, v in needed.items() if k not in known)))
    for record in new:
        known[record["name"], record["version"]] = record
    manifest["npm"] = [known[key] for key in sorted(needed)]
    index = read_json(catalog.VENDOR / "catalog.json")
    libraries = {item["id"]: item for item in index["libraries"]}
    shipped = set(read_json(catalog.VENDOR / "shipped-npm.json"))
    for record in new:
        src = catalog.VENDOR / record["sourceDirectory"]
        item = catalog.index(src.parent / "source.json", manifest, shipped)
        libraries[item["id"]] = item
    index["libraries"] = sorted(libraries.values(), key=lambda item: item["id"])
    for location, entry in lock["packages"].items():
        if location:
            key = (entry.get("name") or location.rsplit("node_modules/", 1)[-1], entry["version"])
            entry["resolved"] = "file:third_party/" + known[key]["file"]
            entry["integrity"] = known[key]["integrity"]
    catalog.write(catalog.VENDOR / "catalog.json", index)
    catalog.write(catalog.VENDOR / "manifest.json", manifest)
    catalog.write(catalog.ROOT / "package-lock.json", lock)
    package = read_json(catalog.ROOT / "package.json")
    source = read_json(options.directory / "package.json")
    for group in ("dependencies", "devDependencies"):
        package[group] = source[group]
    if "overrides" in source:
        package["overrides"] = source["overrides"]
    catalog.write(catalog.ROOT / "package.json", package)
    print(f"Archived {len(new)} new npm releases; {len(needed)} locked releases.")


if __name__ == "__main__":
    main()
