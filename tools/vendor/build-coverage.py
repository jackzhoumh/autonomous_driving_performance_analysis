"""Summarize actual independent build receipts and missing upstream build inputs."""
import argparse
import json
from pathlib import Path

from source_tree import tree_digest

ROOT = Path(__file__).resolve().parents[2]
VENDOR = ROOT / "third_party"


def read(file):
    return json.loads(file.read_text())


def main():
    output = ROOT / "artifacts/refactor"
    corpus = read(VENDOR / "catalog.json")["libraries"]
    locked = {(r["name"], r["version"]) for r in read(VENDOR / "manifest.json")["npm"]}
    checks = {}
    for inventory in ("library-builds.json", "python-go-builds.json"):
        if (output / inventory).is_file():
            checks.update({r["id"]: r for r in read(output / inventory)})
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build_root", type=Path, nargs="?", default=ROOT / "out/linux-x64/release")
    parser.add_argument("--output", type=Path, default=output / "source-build-coverage.json")
    args = parser.parse_args()
    platform_output = args.build_root
    missing = set()
    results = []
    for item in corpus:
        directory = VENDOR / item["path"]
        info = read(directory / "build.json")
        target = platform_output / "libraries" / item["path"]
        receipt = read(target / "current.json") if (target / "current.json").is_file() else {}
        artifact = target / receipt.get("artifact", "")
        built = (receipt.get("source") == info["treeSha256"] and artifact.is_dir() and
                 tree_digest(artifact) == receipt["artifact"])
        result = {"id": item["id"], "source": item["provenance"], "builder": item["builder"],
                  "sourceSha256": info["treeSha256"], "verifiedBuild": built}
        if built:
            result["artifactSha256"] = receipt["artifact"]
        elif item["id"] in checks:
            result["lastIssue"] = checks[item["id"]]["reason"]
        if not built and item["builder"] == "npm-source":
            source = directory / "src"
            sub = source / info.get("subdirectory", "")
            for package in (sub, source):
                if (package / "package.json").is_file():
                    metadata = read(package / "package.json")
                    if metadata.get("name") == item["name"]:
                        result["declaredBuild"] = metadata.get("scripts", {}).get("build")
                        break
            for lock_root in (sub, source):
                lockfile = lock_root / "package-lock.json"
                if not lockfile.exists():
                    continue
                packages = read(lockfile).get("packages", {})
                needed = set()
                for path, p in packages.items():
                    if not path or p.get("link") or "node_modules/" not in path or "version" not in p:
                        continue
                    name = p.get("name") or path.rsplit("node_modules/", 1)[1]
                    if (name, p["version"]) not in locked:
                        needed.add(name + "@" + p["version"])
                result["additionalArchiveCountInUpstreamLock"] = len(needed)
                missing.update(needed)
                break
        results.append(result)
    summary = {"registered": len(results), "verifiedIndependentBuilds": sum(r["verifiedBuild"] for r in results),
               "upstreamLockInventoryOnly": sorted(missing), "libraries": results}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(summary, indent=2) + "\n")
    print(summary["verifiedIndependentBuilds"], "verified independent builds out of", len(results), "registered sources")


if __name__ == "__main__":
    main()
