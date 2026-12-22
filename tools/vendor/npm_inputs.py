"""Identify missing inputs of the exact offline npm build recipe chosen for a package."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile

VENDOR = Path(__file__).resolve().parents[2] / "third_party"


def package_root(src, rule, pkg):
    """Locate the same upstream package that will be compiled and packed."""
    def matches(path):
        try:
            return json.loads((path / "package.json").read_text(encoding="utf-8")).get("name") == pkg["name"]
        except (FileNotFoundError, ValueError, UnicodeError):
            return False

    root = src / (rule.get("subdirectory") or pkg.get("subdirectory") or "")
    if matches(root):
        return root
    candidates = [p.parent for p in src.rglob("package.json")
                  if not {"node_modules", "fixtures", "__tests__"}.intersection(p.relative_to(src).parts)
                  and matches(p.parent)]
    if len(candidates) != 1:
        raise ValueError("Missing unambiguous upstream package root for " + pkg["name"])
    return candidates[0]


def publisher_metadata(relative):
    return relative == Path("package.json") or relative.name.upper().startswith(
        ("LICENSE", "LICENCE", "COPYING", "NOTICE", "README", "CHANGELOG", "HISTORY"))


def upstream_input_gaps():
    manifest = json.loads((VENDOR / "manifest.json").read_text(encoding="utf-8"))
    gaps = []
    for pkg in manifest["npm"]:
        src = VENDOR / pkg["sourceDirectory"]
        rule = json.loads((src.parent / "build.json").read_text(encoding="utf-8"))
        if rule["builder"] != "npm-source" or any(rule.get(key) for key in (
                "tsconfigs", "wasmZstd", "vercelRelease")):
            continue
        if not src.is_dir():
            subprocess.run([sys.executable, '-B', Path(__file__).with_name('restore-source.py'), '--offline',
                            src.parent.relative_to(VENDOR).as_posix()], check=True)
        # Only inspect packages for which the active builder actually needs the
        # upstream build script. Published source-only JavaScript needs no dev lock.
        try:
            package = package_root(src, rule, pkg)
        except ValueError:
            continue
        if not ((src / "package-lock.json").is_file() or (package / "package-lock.json").is_file()):
            continue
        with tarfile.open(VENDOR / pkg["file"]) as archive:
            files = (Path(*Path(m.name).parts[1:]) for m in archive if m.isfile())
            first = next((f for f in files if not publisher_metadata(f) and not (package / f).is_file()), None)
        if first is None:
            continue
        env = {**os.environ, "ANALYSIS_FULL_SOURCE": "0"}
        command = [os.environ.get("ANALYSIS_NODE", "node"), Path(__file__).with_name("upstream-npm.mjs"),
                   src, package.relative_to(src), src, "--inventory"]
        data = json.loads(subprocess.check_output(command, env=env, encoding="utf-8"))
        if data["script"] and data["lock"] is not None and data["missing"]:
            gaps.append({"id": rule["id"], "requiredOutput": first.as_posix(), "buildScript": data["script"],
                         "lock": data["lock"], "unavailable": data["missing"]})
    return gaps


if __name__ == "__main__":
    json.dump(upstream_input_gaps(), sys.stdout, ensure_ascii=True)
