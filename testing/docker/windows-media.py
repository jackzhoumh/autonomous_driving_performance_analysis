"""Prepare verified offline build inputs for a local Windows Server guest."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile
from cross import prepare_go_modfile

ROOT = Path(__file__).resolve().parents[2]


def sha(path, algorithm="sha256"):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, algorithm).hexdigest()


def go_inputs(compiler, deps, catalog, temporary):
    """Collect files selected by Go for the actual Windows build, including embeds."""
    inputs = set()
    for library, target in (("esbuild", "esbuild"), ("typescript", "tsgo")):
        recipe = json.loads((deps / library / "build.json").read_text(encoding="utf-8"))
        source = deps / library / "src" / recipe.get("subdirectory", "")
        inputs.add(deps / library / "build.json")
        mod = temporary / (target + ".mod")
        for item in catalog:
            if "goModule" in item:
                module = deps / item["path"] / "src"
                inputs.update(p for p in (module / "go.mod", module / "go.sum")
                              if p.is_file())
        inputs.update([source / "go.mod", source / "go.sum"])
        env = {
            **os.environ, "GOOS": "windows",
            "GOARCH": "amd64",
            "CGO_ENABLED": "0",
            "GOPROXY": "off",
            "GOSUMDB": "off",
            "GOTOOLCHAIN": "local",
            "GOENV": "off",
            "GOCACHE": str(temporary / "cache"),
            "GOMODCACHE": str(temporary / "modules")
        }
        prepare_go_modfile(compiler, deps, source, catalog, mod, env)
        data = subprocess.check_output([
            compiler, "list", "-deps", "-json", "-buildvcs=false",
            "-mod=readonly", "-modfile", mod, recipe["entry"]
        ],
                                       cwd=source,
                                       env=env,
                                       text=True)
        decoder = json.JSONDecoder()
        offset = 0
        while offset < len(data):
            package, offset = decoder.raw_decode(data, offset)
            while offset < len(data) and data[offset].isspace():
                offset += 1
            directory = Path(package["Dir"])
            if package.get("Standard"):
                continue
            directory.relative_to(deps)
            for key in ("GoFiles", "CgoFiles", "CFiles", "CXXFiles", "HFiles",
                        "SFiles", "SysoFiles", "EmbedFiles"):
                inputs.update(directory / f for f in package.get(key, []))
    return inputs


def prepare(snapshot, destination, browser, baseline):
    destination.mkdir(parents=True, exist_ok=True)
    deps = ROOT / "third_party"
    seeds = json.loads(
        (snapshot /
         "buildtools/seeds.json").read_text())["platforms"]["win32-x64"]
    python = json.loads((ROOT / "buildtools/seeds.json").read_text())["platforms"]["win32-x64"]["embeddedPython"]
    zig = deps / "zig"
    sdk = json.loads((zig / "source.json").read_text())["validationSdks"]["win32-x64"]
    sources = {
        k + ".zip": (ROOT / seeds[k]["archive"], seeds[k]["sha256"])
        for k in ("node", "go")
    }
    sources["python.zip"] = (ROOT / python["archive"], python["sha256"])
    sources["zig.zip"] = (ROOT / sdk["cache"], sdk["sha256"])
    if browser:
        receipt = json.loads((browser.parent / "browser.json").read_text())
        sources["browser.zip"] = (browser, receipt["sha256"])
        sources["baseline.html"] = (baseline, sha(baseline, "sha256"))
    for filename, (origin, expected) in sources.items():
        if sha(origin) != expected:
            raise ValueError("Digest mismatch for " + filename)
        path = destination / filename
        if not path.exists():
            os.link(origin, path)
        elif sha(path) != expected:
            raise ValueError("Staged file has changed: " + filename)
    for name in ("windows-guest.py", "windows-guest.cmd"):
        shutil.copy2(ROOT / "testing/docker" / name, destination / name)
    (destination / "ADPAIN.TAG").write_text("Local build input\n")
    manifest = json.loads((deps / "manifest.json").read_text())
    vendor = {
        deps / "manifest.json", deps / "catalog.json",
        deps / "shipped-npm.json", deps /
        "cyber-record/src/cyber_record/century_planning_roots.pb"
    }
    for package in manifest["npm"] + manifest["python"]["platforms"][
            "win32-x64"]:
        vendor.add(deps / package["file"])
    vendor.update(p for p in (deps / "qpoases/src").rglob("*")
                  if p.is_file())
    vendor.update(p for p in (deps / "notices").rglob("*") if p.is_file())
    go_dir = ROOT / "out/linux-x64/release/libraries/go"
    receipt = json.loads((go_dir / "current.json").read_text())
    with tempfile.TemporaryDirectory() as tmp:
        vendor.update(
            go_inputs(
                go_dir / receipt["artifact"] / "go/bin/go", deps,
                json.loads((deps / "catalog.json").read_text())["libraries"],
                Path(tmp)))
    files = {
        "project/third_party/" + f.relative_to(deps).as_posix(): f
        for f in vendor
    }
    for folder in ("analyzer", "base", "build", "buildtools", "components",
                   "config", "testing", "tools", "ui"):
        for f in (snapshot / folder).rglob("*"):
            if f.is_file(
            ) and "__pycache__" not in f.parts and "seeds" not in f.relative_to(
                    snapshot).parts:
                files["project/" + f.relative_to(snapshot).as_posix()] = f
    for name in ("package.json", "package-lock.json", ".npmrc",
                 "tsconfig.json"):
        files["project/" + name] = snapshot / name
    for name in ("cross.py", "solver-replay.cpp", "modules.mjs"):
        files["kit/" + name] = ROOT / "testing/docker" / name
    files["kit/wasm-validation.json"] = ROOT / "artifacts/wasm-validation.json"
    with zipfile.ZipFile(destination / "inputs.zip",
                         "w",
                         zipfile.ZIP_DEFLATED,
                         compresslevel=2) as packaged:
        for name, f in sorted(files.items()):
            method = zipfile.ZIP_STORED if f.suffix in (
                ".tgz", ".whl", ".gz") else zipfile.ZIP_DEFLATED
            packaged.write(f, name, compress_type=method)
    inventory = {
        p.name: {
            "bytes": p.stat().st_size,
            "sha256": sha(p)
        }
        for p in sorted(destination.iterdir())
        if p.is_file() and p.name != "inputs.json"
    }
    (destination /
     "inputs.json").write_text(json.dumps(inventory, indent=2) + "\n")
    print("Archived", len(files), "build inputs")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--browser", type=Path, help="Archived Windows headless-shell ZIP with adjacent browser.json")
    parser.add_argument("--baseline", type=Path, help="The baseline offline HTML for the native browser comparison")
    args = parser.parse_args()
    if bool(args.browser) != bool(args.baseline):
        parser.error("--browser and --baseline must be supplied together")
    prepare(args.snapshot.resolve(), args.destination.resolve(), args.browser, args.baseline)
