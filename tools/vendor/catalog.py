"""Index archived third-party sources, independent build recipes and licensing evidence."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import tarfile
import sys

from source_tree import tree_digest

ROOT = Path(__file__).resolve().parents[2]
VENDOR = ROOT / "third_party"
TOOLCHAINS = {"go", "cpython", "node", "cmake", "ninja", "llvm-project", "binaryen", "emscripten",
              "cppcheck", "zig", "gcc", "make", "npm", "pip"}


def write(path, value):
    content = json.dumps(value, indent=2, ensure_ascii=False) + "\n" if not isinstance(value, str) else value
    if not path.exists() or path.read_text() != content:
        path.write_text(content)


def recipe(meta, packages, python, directory):
    name = meta["name"].lower()
    if name.startswith("live2d-cubism-"):
        return {"builder": "static-assets"}
    if name == "@zip.js/zip.js":
        return {"builder": "zip-library"}
    if name == "npm":
        return {"builder": "npm-cli"}
    if name == "gcc":
        return {"builder": "configure-make", "options": [
            "--enable-languages=c,c++", "--disable-werror", "--disable-bootstrap", "--disable-multilib",
            "--disable-libsanitizer", "--disable-libquadmath", "--disable-libgomp", "--disable-nls",
            "--disable-libvtv", "--disable-libssp", "--disable-libitm", "--disable-lto", "--without-isl"]}
    if meta["kind"] == "published-distribution":
        return {"builder": "unresolved", "reason": meta.get("sourceIssue", "Upstream source not established")}
    if "vercelRelease" in meta:
        return {"builder": "npm-source", "vercelRelease": meta["vercelRelease"]}
    if name == "@foxglove/wasm-zstd":
        return {"builder": "npm-source", "wasmZstd": True}
    if meta.get("sourceFormat") == "source-rpm":
        return {"builder": "source-rpm"}
    if name == "scipy-openblas-libs":
        options = ["-DBUILD_SHARED_LIBS=ON", "-DBUILD_TESTING=OFF", "-DDYNAMIC_ARCH=ON"]
        options.append("-DINTERFACE64=ON")
        return {"builder": "cmake", "subdirectory": "OpenBLAS", "options": options}
    if name == "qpoases":
        return {"builder": "qpoases", "target": "analysis_qpoases"}
    cmake = {
        "acados": ("", ["-DBLASFEO_TARGET=GENERIC", "-DHPIPM_TARGET=GENERIC", "-DACADOS_WITH_OPENMP=OFF"]),
        "acado": ("", ["-DACADO_WITH_EXAMPLES=OFF"]),
        "libzip": ("", ["-DBUILD_REGRESS=OFF", "-DBUILD_EXAMPLES=OFF", "-DBUILD_TOOLS=OFF", "-DBUILD_DOC=OFF"]),
        "liblz4": ("build/cmake", ["-DLZ4_BUILD_CLI=OFF", "-DBUILD_SHARED_LIBS=OFF"]),
        "zlib": ("", ["-DZLIB_BUILD_TESTING=OFF", "-DZLIB_BUILD_SHARED=OFF"]),
        "protobuf-cpp": ("", ["-Dprotobuf_BUILD_TESTS=OFF", "-Dprotobuf_BUILD_PROTOC_BINARIES=OFF",
                               "-Dprotobuf_BUILD_LIBUPB=OFF", "-Dprotobuf_FORCE_FETCH_DEPENDENCIES=ON",
                               "-DFETCHCONTENT_SOURCE_DIR_ABSL={source}/third_party/abseil-cpp"]),
        "glog": ("", ["-DBUILD_TESTING=OFF", "-DWITH_GFLAGS=OFF", "-DWITH_GTEST=OFF", "-DWITH_UNWIND=none", "-DBUILD_SHARED_LIBS=OFF"]),
        "zstandard": ("build/cmake", ["-DZSTD_BUILD_PROGRAMS=OFF", "-DZSTD_BUILD_TESTS=OFF"]),
        "cppcheck": ("", ["-DBUILD_GUI=OFF", "-DBUILD_TESTS=OFF"]),
        "llvm-project": ("llvm", ["-DLLVM_ENABLE_PROJECTS=clang;lld", "-DLLVM_TARGETS_TO_BUILD=Native;WebAssembly",
                                  "-DLLVM_INCLUDE_TESTS=OFF", "-DLLVM_INCLUDE_EXAMPLES=OFF", "-DLLVM_PARALLEL_LINK_JOBS=1",
                                  "-DLLVM_FORCE_VC_REVISION=" + str(meta.get("revision")),
                                  "-DLLVM_FORCE_VC_REPOSITORY=https://github.com/llvm/llvm-project"]),
        "binaryen": ("", ["-DBUILD_TESTS=OFF", "-DENABLE_WERROR=OFF"]),
        "ninja": ("", ["-DBUILD_TESTING=OFF"]),
        "cmake": ("", ["-DBUILD_TESTING=OFF"]),
        "zig": ("", ["-DCMAKE_BUILD_TYPE=Release"]),
    }
    if name == "zstandard" and python:
        return {"builder": "python-wheel"}
    if name in cmake:
        sub, options = cmake[name]
        return {"builder": "cmake", "subdirectory": sub, "options": options}
    if name == "go":
        return {"builder": "go-toolchain"}
    if name in ("@mcap/core", "@mcap/support"):
        return {"builder": "npm-source", "subdirectory": "typescript/" + name.split("/")[-1],
                "tsconfigs": ["tsconfig.json", "tsconfig.cjs.json"], "commonjsMarker": "dist/cjs/package.json"}
    if name in ("@noble/ciphers", "@noble/hashes"):
        # Emit the published files with the archived TypeScript compiler. These
        # are the emit settings from the release's @paulmillr/jsbt base.
        return {"builder": "npm-source", "tsconfigs": ["tsconfig.json"],
                "standaloneTsOptions": {"target": "ES2022", "module": "Node20", "strict": True,
                                        "declaration": True, "verbatimModuleSyntax": True, "types": [],
                                        "rewriteRelativeImportExtensions": True, "isolatedDeclarations": True}}
    if meta.get("npmBuildDependency"):
        return {"builder": "npm-source"}
    if name in ("esbuild", "typescript"):
        exe = "esbuild" if name == "esbuild" else "tsgo"
        rule = {"builder": "go-binary", "binary": exe, "entry": "./cmd/" + exe}
        if name == "typescript":
            rule.update(subdirectory="tsc", entry="./cmd/tsc")
        if meta.get("compilerOnly"):
            rule["compilerOnly"] = True
        return rule
    if meta.get("goModule"):
        return {"builder": "go-module"}
    if python or meta.get("pythonBackend") or name == "pip":
        return {"builder": "python-wheel"}
    if name in ("node", "cpython", "xz", "make"):
        return {"builder": "configure-make"}
    if name == "emscripten":
        locked = json.loads((ROOT / "buildtools/wasm-tools.json").read_text())
        if (meta["version"], meta["revision"]) != (locked["version"], locked["revision"]):
            raise ValueError("Emscripten source differs from the locked SDK")
        return {"builder": "emscripten-sdk", "llvm": "llvm-project", "binaryen": "binaryen"}
    if packages:
        return {"builder": "npm-source", "subdirectory": meta.get("subdirectory") or packages[0].get("subdirectory") or ""}
    return {"builder": "unresolved", "reason": "Source build recipe requires verification"}


def license_file(directory, record, packages, py):
    src = directory / "src"
    sub = record.get("subdirectory") or (packages[0].get("subdirectory") if packages else "") or ""
    roots = [src / sub, src, src / "LICENSES", src / "LICENSE"]
    if record["name"] == "fft.js":
        return src / "README.md"
    if record["name"] == "liblz4":
        return src / "lib/LICENSE"
    candidates = []
    for folder in roots:
        if folder.is_dir():
            candidates.extend(p for p in sorted(folder.iterdir()) if p.is_file() and
                              re.match(r"^(license|licence|copying|copyright)([.-]|$)", p.name, re.I))
    if directory.name == "acorn":
        candidates.append(src / "acorn/LICENSE")
    if directory.name in ("lz4js", "xz-decompress"):
        candidates.append(VENDOR / "notices" / (directory.name + ".txt"))
    overrides = {"esrecurse": "README.md", "is-node-process": "package.json", "brotli": "vendor/brotli/LICENSE", "python-ply": "ply/yacc.py"}
    if directory.name in overrides:
        candidates.append(src / overrides[directory.name])
    if record.get("sourceFormat") == "source-rpm":
        files = list((src / "upstream").glob("*/COPYING3"))
        candidates.extend(files)
    if record.get('licenseSource') and (directory / 'LICENSE').is_file():
        candidates.append(directory / 'LICENSE')
    if candidates:
        return candidates[0]
    for package in packages:
        with tarfile.open(VENDOR / package["file"]) as archive:
            notices = [m for m in archive if m.isfile() and len(Path(m.name).parts) == 2 and
                       re.match(r"^(license|licence|copying|copyright)([.-]|$)", Path(m.name).name, re.I)]
            if notices:
                path = directory / "publisher-license.txt"
                content = archive.extractfile(notices[0]).read()
                if not path.exists() or path.read_bytes() != content:
                    path.write_bytes(content)
                return path
    if py and py[0].get("licenseNotice"):
        return VENDOR / py[0]["licenseNotice"]
    return None


def index(source, manifest, shipped):
    directory = source.parent
    rel = directory.relative_to(VENDOR).as_posix()
    src = directory / "src"
    meta = json.loads(source.read_text())
    packages = [p for p in manifest["npm"] if p["sourceDirectory"] == rel + "/src"]
    py = [p for p in manifest["python"]["wheels"] if p["sourceDirectory"] == rel + "/src"]
    py.extend(p for p in manifest.get("modelWheels", []) if p["sourceDirectory"] == rel + "/src")
    name, version = meta["name"], meta["version"]
    prefix = "toolchain" if name in TOOLCHAINS else "vendor"
    ident = prefix + "/" + rel + "@" + version
    aliases = [f"vendor/npm/{p['name']}@{p['version']}" for p in packages]
    aliases.extend(f"vendor/python/{p['name']}@{p['version']}" for p in py)
    rule = recipe(meta, packages, py, directory)
    if meta.get("buildPatches"):
        rule["patches"] = meta["buildPatches"]
    license_path = license_file(directory, meta, packages, py)
    if license_path:
        original = license_path.read_bytes()
        if meta["name"] == "fft.js":
            original = original.split(b"#### LICENSE", 1)[1].strip() + b"\n"
        if meta["name"] == "esrecurse":
            text = original.decode()
            original = text[text.lower().rfind("copyright (c)") :].encode()
        if meta["name"].lower() == "ply" and license_path.name == "yacc.py":
            text = original.decode().splitlines()
            first = next(i for i, line in enumerate(text) if "Copyright" in line)
            last = next(i for i, line in enumerate(text[first:], first) if "SUCH DAMAGE" in line)
            original = ("\n".join(line.removeprefix("#").lstrip() for line in text[first:last+1])+"\n").encode()
        if meta["name"] == "is-node-process" and license_path.name == "package.json":
            # Preserve the upstream declaration; a license identifier alone is not a complete notice.
            original = (json.loads(original)["license"]+"\n").encode()
            license_path = None
        destination = directory / "LICENSE"
        if not destination.exists() or destination.read_bytes() != original:
            destination.write_bytes(original)
    distribution = any(p["name"] + "@" + p["version"] in shipped for p in packages)
    distribution |= name.lower() in {"qpoases", "glog", "cyber-record", "zstandard", "acados", "libzip", "zlib", "protobuf-cpp", "protocompile", "protobuf-go", "golang.org/x/sync"}
    license_name = next((str(p["license"]) for p in packages + py if p.get("license")), str(meta.get("license") or "See upstream license files"))
    origin = meta.get("origin") or meta.get("archiveUrl") or "Published archive metadata"
    if isinstance(origin, dict):
        origin = ", ".join(str(v) for v in origin.values())
    digest = tree_digest(src)
    rule.update(id=ident, sourceDirectory=rel + "/src", treeSha256=digest)
    write(directory / "build.json", rule)
    critical = "yes (shipped code, conservatively classified)" if distribution else "no (not shipped; supply chain reviewed separately)"
    modifications = "See upstream snapshot and any patches/ directory"
    if meta["kind"] == "project-pinned-source":
        modifications = ("Published overlay listed in source.json" if meta.get("overlayFiles")
                         else "Project snapshot, pinned to the source digest")
    patches = [p["file"] for p in rule.get("patches", [])]
    if rule.get("vercelRelease", {}).get("patch"):
        patches.append(rule["vercelRelease"]["patch"])
    if patches:
        modifications = "Build applies " + ", ".join(f"[{Path(p).name}]({p})" for p in patches)
    readme = f"""# {name} {version}

| Item | Recorded value |
| --- | --- |
| Name | {name} |
| Version | {version} |
| URL | {origin} |
| Revision | {meta.get('revision') or 'See the source archive digest in source.json'} |
| Update Mechanism | Explicit maintainer refresh and independent review |
| License | {license_name.splitlines()[0][:250]} |
| License File | {'[LICENSE](LICENSE)' if license_path else 'Pending verification of upstream license notice'} |
| Shipped in offline HTML | {'yes' if distribution else 'no'} |
| Security Critical | {critical} |
| Source provenance | {meta['kind']} |
| Local Modifications | {modifications} |

The expanded files are in [src/](src/). Archive identity and exact submodule revisions, where available, are in [source.json](source.json). The build target, source tree SHA-256 and builder are in [build.json](build.json).

Run these commands from the project root.

```sh
npm run build:target -- {ident}
npm run review -- --target {ident}
```

Review evidence is bound to the tree digest. The human compliance verdict is pending independent review.
"""
    if meta.get("sourceIssue"):
        readme += "\nSource limitation: " + meta["sourceIssue"].rstrip(".") + ".\n"
    if meta.get("versionEvidence"):
        readme += "\n" + meta["versionEvidence"] + "\n"
    write(directory / "README.md", readme)
    row = {"id": ident, "name": name, "version": version, "path": rel, "aliases": sorted(set(aliases)),
           "provenance": meta["kind"], "builder": rule["builder"], "treeSha256": digest, "shipped": distribution,
           "licenseFile": bool(license_path)}
    if meta.get("sourceFormat") == "source-rpm":
        row["hosts"] = ["linux-x64"]
    if meta.get("goModule"):
        row["goModule"] = meta["goModule"]
    if meta.get("purpose"):
        row["purpose"] = meta["purpose"]
    return row


def load_manifest():
    manifest = json.loads((VENDOR / "manifest.json").read_text())
    models = json.loads((VENDOR / "model-python.json").read_text())
    manifest["modelWheels"] = [{**p, "sourceDirectory": (Path(p["file"]).parent.parent / "src").as_posix()}
                               for p in models["platforms"]["linux-x64"]]
    return manifest


if __name__ == "__main__":
    manifest = load_manifest()
    shipped = set(json.loads((VENDOR / "shipped-npm.json").read_text()))
    with ThreadPoolExecutor(max_workers=4) as pool:
        libraries = list(pool.map(lambda source: index(source, manifest, shipped), sorted(VENDOR.glob("*/source.json"))))
    if len({r["id"] for r in libraries}) != len(libraries):
        sys.exit("Duplicate source identity")
    write(VENDOR / "catalog.json", {"format": 1, "libraries": libraries})
    print(f"Indexed {len(libraries)} expanded source directories")
