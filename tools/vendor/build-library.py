"""Build one pinned upstream project in an isolated output directory, offline."""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

from npm_inputs import package_root, publisher_metadata
from source_tree import tree_digest
from vercel_release import build_release
from input_cache import locked, prepare, source_archive

ROOT = Path(__file__).resolve().parents[2]
VENDOR = ROOT / "third_party"


def run(args, cwd, env):
    subprocess.run([str(value) for value in args], cwd=cwd, env=env, check=True)


def prepare_tree(directory):
    if not (directory / 'src').is_dir():
        run([sys.executable, '-B', ROOT / 'tools/vendor/restore-source.py', '--offline',
             directory.relative_to(VENDOR).as_posix()], ROOT, os.environ)


def typescript_command(env):
    if env.get("ANALYSIS_TSC"):
        command = [env["ANALYSIS_TSC"]]
    elif env.get("ANALYSIS_FULL_SOURCE") == "1":
        raise ValueError("The source-built TypeScript compiler is required")
    else:
        command = [env.get("ANALYSIS_NODE", "node"), ROOT / "node_modules/typescript/bin/tsc"]
    version = json.loads((VENDOR / "typescript/source.json").read_text())["version"]
    if subprocess.check_output(command + ["--version"], env=env, text=True).strip() != "Version " + version:
        raise ValueError("Unexpected TypeScript compiler; expected " + version)
    return command


def esbuild_command(env):
    if env.get("ANALYSIS_ESBUILD"):
        executable = env["ANALYSIS_ESBUILD"]
    elif env.get("ANALYSIS_FULL_SOURCE") == "1":
        raise ValueError("The source-built esbuild compiler is required")
    else:
        executable = ROOT / ("node_modules/@esbuild/win32-x64/esbuild.exe" if os.name == "nt"
                             else "node_modules/esbuild/bin/esbuild")
    version = json.loads((VENDOR / "esbuild/source.json").read_text())["version"]
    if subprocess.check_output([executable, "--version"], env=env, text=True).strip() != version:
        raise ValueError("Unexpected esbuild compiler; expected " + version)
    return executable


def compile_typescript(compiler, directory, configuration, env):
    command = [*compiler, "-p", configuration, "--noCheck"]
    if not configuration.endswith(".cjs.json"):
        run(command, directory, env)
        return
    # Node16 resolution keeps the CommonJS emit and supports current exports.
    manifest = directory / "package.json"
    original = manifest.read_bytes()
    pkg = json.loads(original)
    manifest.write_text(json.dumps({**pkg, "type": "commonjs"}))
    try:
        run([*command, "--module", "Node16", "--moduleResolution", "Node16"], directory, env)
    finally:
        manifest.write_bytes(original)


def build_wasm_zstd(package, work, env):
    staged = work / "wasm-source"
    shutil.copytree(package, staged, symlinks=True)
    distribution = staged / "dist"
    distribution.mkdir(exist_ok=True)
    bridge = staged / "src/wasm-zstd.c"
    bridge.write_text(bridge.read_text().replace('"../vendor/zstd/lib/zstd.h"', '<zstd.h>'))
    source = VENDOR / "zstandard"
    prepare_tree(source)
    digest = json.loads((source / "build.json").read_text())["treeSha256"]
    if tree_digest(source / "src") != digest:
        raise ValueError("Zstandard source tree differs from the locked version")
    library = source / "src/lib"
    lock = json.loads((ROOT / "buildtools/wasm-tools.json").read_text())
    executable = Path(env.get("ANALYSIS_EMCC", "emcc"))
    compiler = [executable]
    if os.name == "nt" and executable.suffix.lower() == ".bat":
        compiler = [sys.executable, executable.with_suffix(".py")]
    probe = subprocess.run([*compiler, "-v"], env=env, check=True, capture_output=True, text=True)
    if not all(lock[key] in probe.stdout + probe.stderr for key in ("revision", "llvmRevision")):
        raise ValueError("The Zstandard decoder requires the locked Emscripten SDK")
    inputs = sorted(path for group in ("common", "compress", "decompress")
                    for path in (library / group).glob("*.c"))
    run([*compiler, *inputs, "src/wasm-zstd.c", "-I" + str(library),
         "-ffile-prefix-map=" + str(library) + "=zstd", "-DZSTD_DISABLE_ASM=1", "-O3",
         "-sMODULARIZE=1", "-sSTACK_SIZE=1048576", "-sINITIAL_MEMORY=2097152",
         "-sALLOW_MEMORY_GROWTH=1", "-sEXPORTED_RUNTIME_METHODS=HEAPU8",
         "-sINCOMING_MODULE_JS_API=wasmBinary,locateFile,printErr",
         "-sEXPORTED_FUNCTIONS=_malloc,_free", "-o", "dist/wasm-zstd.js"], staged, env)
    index = (staged / "src/index.js").read_text()
    (distribution / "index.js").write_text(
        index.replace('ModulePromise.then((mod) => mod["ready"].then(() => {}))', 'ModulePromise.then(() => {})'))
    return staged


def npm_library(rule, src, work, output, env):
    """Pack upstream files and check that each published runtime file is reproduced."""
    manifest = json.loads((VENDOR / "manifest.json").read_text())
    packages = [p for p in manifest["npm"] if p["sourceDirectory"] == rule["sourceDirectory"]]
    if not packages:
        meta = json.loads((src.parent / "source.json").read_text())
        if meta.get("npmBuildDependency"):
            packages = [{"name":meta["name"], "version":meta["version"], "file":meta["distributions"][0]}]
    if not packages:
        raise ValueError("No locked npm distribution for this recipe")
    for pkg in packages:
        package = package_root(src, rule, pkg)
        expected_name = pkg["name"]
        if rule.get("wasmZstd"):
            package = build_wasm_zstd(package, work, env)
        configurations = rule.get("tsconfigs", [])
        if configurations:
            origin = package
            package = work / "package"
            shutil.copytree(origin, package, symlinks=True)
            deps = work / "node_modules"
            deps.mkdir(exist_ok=True)
            deps_source = env.get("ANALYSIS_NPM_MODULES")
            if not deps_source and env.get("ANALYSIS_FULL_SOURCE") == "1":
                raise ValueError("Source-built Node dependency directory missing")
            for dependency in Path(deps_source or ROOT / "node_modules").iterdir():
                if dependency.name.startswith("."):
                    continue
                if dependency.name.startswith("@"):
                    scope = deps / dependency.name
                    scope.mkdir(exist_ok=True)
                    for member in dependency.iterdir():
                        (scope / member.name).symlink_to(member.resolve(), target_is_directory=True)
                else:
                    (deps / dependency.name).symlink_to(dependency.resolve(), target_is_directory=True)
            config = VENDOR / "foxglove-tsconfig/src"
            (deps / "@foxglove").mkdir(exist_ok=True)
            (deps / "@foxglove/tsconfig").symlink_to(config, target_is_directory=True)
            tsc = typescript_command(env)
            if expected_name == "@mcap/support":
                core = work / "core"
                shutil.copytree(origin.parent / "core", core, symlinks=True)
                for config_name in ("tsconfig.json", "tsconfig.cjs.json"):
                    compile_typescript(tsc, core, config_name, env)
            for configuration in configurations:
                if "standaloneTsOptions" in rule:
                    config_file = package / configuration
                    config = json.loads(config_file.read_text())
                    config.pop("extends")
                    config["compilerOptions"] = {**rule["standaloneTsOptions"], **config["compilerOptions"]}
                    config_file.write_text(json.dumps(config))
                compile_typescript(tsc, package, configuration, env)
            if rule.get("commonjsMarker"):
                (package / rule["commonjsMarker"]).write_text('{"type":"commonjs"}\n')
        if rule.get("vercelRelease"):
            package = build_release(rule["vercelRelease"], pkg, package, work, env, VENDOR,
                                    typescript_command(env), esbuild_command(env))
        tried_build = bool(configurations or rule.get("wasmZstd") or rule.get("vercelRelease"))
        # The locked archive supplies the release file list and public package manifest.
        # Executable content is sourced from the upstream tree or this build's output.
        expected = VENDOR / pkg["file"]
        pack_root = work / "pack"
        pack_root.mkdir()
        with tarfile.open(expected) as archive:
            regular = [member for member in archive if member.isfile()]
            roots = {Path(m.name).parts[0] for m in regular}
            if len(roots) != 1:
                raise ValueError("Ambiguous npm archive root")
            archive_root = roots.pop()
            for member in regular:
                relative = Path(member.name).relative_to(archive_root)
                destination = (pack_root / relative).resolve()
                destination.relative_to(pack_root)
                destination.parent.mkdir(parents=True, exist_ok=True)
                locked = archive.extractfile(member).read()
                if publisher_metadata(relative):
                    content = locked
                else:
                    candidate = package / relative
                    if not candidate.is_file() and not tried_build:
                        tried_build = True
                        staged = work / "development"
                        sub = str(package.relative_to(src))
                        run(["node", ROOT / "tools/vendor/upstream-npm.mjs", src, sub, staged], work, env)
                        package = staged / sub
                        candidate = package / relative
                    if (relative.suffix in (".wasm", ".node") and not rule.get("wasmZstd")) or not candidate.is_file():
                        raise ValueError(f"Upstream compilation required: {expected_name} {relative}")
                    content = candidate.read_bytes()
                    if (not rule.get("vercelRelease") and content != locked
                            and content.replace(b"\r\n", b"\n") == locked.replace(b"\r\n", b"\n")):
                        normalized = content.replace(b"\r\n", b"\n")
                        content = normalized.replace(b"\n", b"\r\n") if b"\r\n" in locked else normalized
                    compiler_output = (configurations or rule.get("vercelRelease")) and (
                        relative.suffix in (".js", ".mjs", ".cjs", ".map") or relative.name.endswith(".d.ts"))
                    if content != locked and relative.suffix != ".tsbuildinfo" and not compiler_output:
                        raise ValueError(f"Unreproduced distribution file: {expected_name} {relative}")
                destination.write_bytes(content)
                destination.chmod(member.mode & 0o777)
        npm = env.get("npm_execpath")
        command = [env.get("npm_node_execpath", "node"), npm] if npm else ["npm.cmd" if os.name == "nt" else "npm"]
        scripts = json.loads((pack_root / "package.json").read_text()).get("scripts", {})
        if scripts.get("prepare"):
            # npm's directory fetcher can run prepare while packing even with
            # --ignore-scripts. Pack the already verified file list without hooks.
            filename = expected_name.lstrip("@").replace("/", "-") + "-" + pkg["version"] + ".tgz"
            with (output / filename).open("wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", mtime=0) as gz:
                with tarfile.open(fileobj=gz, mode="w") as packed:
                    for member in regular:
                        name = Path(member.name).relative_to(archive_root)
                        header = tarfile.TarInfo("package/" + name.as_posix())
                        header.mode = member.mode & 0o777
                        with (pack_root / name).open("rb") as stream:
                            header.size = os.fstat(stream.fileno()).st_size
                            packed.addfile(header, stream)
        else:
            run([*command, "pack", "--offline", "--ignore-scripts", "--pack-destination", output, "."], pack_root, env)
        generated = list(output.glob("*.tgz"))
        if len(generated) != 1:
            raise ValueError("Expected one independently packed distribution")
        with tarfile.open(generated[0]) as packed:
            paths = {p.name.removeprefix("package/"): p.name for p in packed if p.isfile()}
            if set(paths) != {str(Path(m.name).relative_to(archive_root).as_posix()) for m in regular}:
                raise ValueError("Rebuilt package file list differs from the locked publication")
            for member in regular:
                name = Path(member.name).relative_to(archive_root).as_posix()
                expected_bytes = (pack_root / name).open("rb")
                with expected_bytes:
                    agrees = hashlib.file_digest(packed.extractfile(paths[name]), "sha256").digest() == hashlib.file_digest(expected_bytes, "sha256").digest()
                if not agrees:
                    raise ValueError(f"Packed file differs: {name}")



def package_esbuild(source, work, output, binary, env):
    """Build the official JS wrapper and the native npm package for this host."""
    stage = work / "upstream"
    stage.mkdir()
    for name in ("scripts", "lib", "npm"):
        shutil.copytree(source / name, stage / name, symlinks=True)
    shutil.copy2(source / "version.txt", stage / "version.txt")
    run(["node", stage / "scripts/esbuild.js", binary, "--neutral"], stage, env)
    os_name = {"linux": "linux", "darwin": "darwin", "win32": "win32"}[sys.platform]
    import platform
    arch = {"x86_64": "x64", "amd64": "x64", "arm64": "arm64", "aarch64": "arm64"}[platform.machine().lower()]
    platform_name = os_name + "-" + arch
    native = stage / "npm/@esbuild" / platform_name
    executable = native / ("esbuild.exe" if os.name == "nt" else "bin/esbuild")
    executable.parent.mkdir(exist_ok=True)
    shutil.copy2(binary, executable)
    npm = env.get("npm_execpath")
    cmd = [env.get("npm_node_execpath", "node"), npm] if npm else ["npm.cmd" if os.name == "nt" else "npm"]
    for folder in (stage / "npm/esbuild", native):
        run([*cmd, "pack", "--offline", "--ignore-scripts", "--pack-destination", output, "."], folder, env)


def build_library(directory, build_root):
    directory = (VENDOR / directory).resolve()
    directory.relative_to(VENDOR)
    rule = json.loads((directory / "build.json").read_text())
    metadata = json.loads((directory / "source.json").read_text())
    prepare_tree(directory)
    src = directory / "src"
    if not src.is_dir() or tree_digest(src, excludes=rule.get("sourceExcludes", ())) != rule["treeSha256"]:
        raise ValueError(f"Missing or altered source in {directory.name}")
    kind = rule["builder"]
    if kind == "unresolved":
        raise ValueError(rule["reason"])
    base = build_root / "libraries" / directory.relative_to(VENDOR)
    base.mkdir(exist_ok=True, parents=True)
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PIP_NO_INDEX": "1", "GOPROXY": "off",
           "GOSUMDB": "off", "GOTOOLCHAIN": "local", "npm_config_offline": "true", "CARGO_NET_OFFLINE": "true"}
    jobs = env.get("ANALYSIS_JOBS", "3")
    env["CMAKE_BUILD_PARALLEL_LEVEL"] = jobs
    env["MAKEFLAGS"] = "-j" + jobs
    with tempfile.TemporaryDirectory(dir=base, prefix=".work-") as scratch:
        work = Path(scratch)
        env["npm_config_cache"] = str(work / "npm-cache")
        env.pop("NODE_TLS_REJECT_UNAUTHORIZED", None)
        output = work / "install"
        output.mkdir()
        if kind == "cmake" or kind == "qpoases":
            source = ROOT / "components/analysis/mpc/native" if kind == "qpoases" else src / rule.get("subdirectory", "")
            # These upstream CMake projects write generated files into their source tree.
            if rule.get("patches") or metadata["name"] in ("binaryen", "cppcheck", "acados"):
                source = work / "source"
                shutil.copytree(src, source, symlinks=True)
                for patch in rule.get("patches", ()):
                    file = directory / patch["file"]
                    if hashlib.sha256(file.read_bytes()).hexdigest() != patch["sha256"]:
                        raise ValueError("Incorrect build patch digest: " + patch["file"])
                    run(["git", "apply", "--no-index", "--", file], source, env)
                if metadata["name"] == "binaryen":
                    script = source / "scripts/gen-version.cmake"
                    version = 'set(PROJECT_VERSION "${PROJECT_VERSION} (' + metadata["revision"] + ')")\n'
                    script.write_text(script.read_text().replace("configure_file(", version + "configure_file("))
                source = source / rule.get("subdirectory", "")
            options = [option.replace("{source}", source.as_posix()) for option in rule.get("options", [])]
            args = ["cmake", "-S", source, "-B", work / "build", "-DCMAKE_BUILD_TYPE=Release",
                    "-DCMAKE_INSTALL_PREFIX=" + str(output), *options]
            if kind == "qpoases":
                args.append("-DQPOASES_SOURCE=" + str(src))
            run(args, work, env)
            target = rule.get("target", "install")
            run(["cmake", "--build", work / "build", "--config", "Release", "--parallel", jobs, "--target", target], work, env)
            if kind == "qpoases":
                for p in (work / "build").rglob("*analysis_qpoases*"):
                    if p.suffix in (".a", ".lib"):
                        shutil.copy2(p, output / p.name)
                shutil.copytree(src / "INCLUDE", output / "include")
                shutil.copy2(source / "generated/acado_qpoases_interface.hpp", output / "include")
        elif kind == "source-rpm":
            item = source_archive(metadata, metadata["version"])
            if metadata.get("downloadOnly"):
                with locked("materialize-inputs"):
                    prepare([item])
            archive = item.destination
            item.verify(archive)
            run(["rpmbuild", "--rebuild", "--define", "_topdir " + str(work / "rpm"), archive], work, env)
            for rpm in (work / "rpm/RPMS").rglob("*.rpm"):
                shutil.copy2(rpm, output / rpm.name)
        elif kind == "configure-make":
            source = work / "src"
            shutil.copytree(src, source, symlinks=True)
            name = rule["id"].split("/")[1].split("@")[0]
            if os.name == "nt":
                if name == "cpython":
                    run([source / "PCbuild/build.bat", "-p", "x64", "-c", "Release"], source, env)
                    shutil.copytree(source / "PCbuild/amd64", output, dirs_exist_ok=True)
                    shutil.copytree(source / "Lib", output / "Lib")
                elif name == "node":
                    run([source / "vcbuild.bat", "release", "x64"], source, env)
                    shutil.copy2(source / "Release/node.exe", output / "node.exe")
                    shutil.copytree(source / "deps/npm", output / "lib/node_modules/npm", symlinks=True)
                else:
                    raise ValueError("A Windows build recipe is required for " + name)
            else:
                args = [source / "configure", "--prefix=" + str(output), *rule.get("options", [])]
                if name == "cpython":
                    args.append("--with-ensurepip=install")
                build_directory = source
                if name == "gcc":
                    build_directory = work / "build"
                    build_directory.mkdir()
                    env.pop("U", None)
                    args.extend(["CFLAGS=-O1 -g0", "CXXFLAGS=-O1 -g0"])
                run(args, build_directory, env)
                run(["make", "-j" + jobs], build_directory, env)
                run(["make", "install"], build_directory, env)
                if name == "gcc":
                    (output / "bin/cc").symlink_to("gcc")
        elif kind == "npm-cli":
            shutil.copytree(src, output, dirs_exist_ok=True, symlinks=True)
            run([env.get("ANALYSIS_NODE", "node"), output / "bin/npm-cli.js", "--version"], work, env)
        elif kind == "zip-library":
            run([esbuild_command(env), src / "index.js", "--bundle", "--format=esm", "--platform=browser",
                 "--outfile=" + str(output / "zip.mjs")], work, env)
            shutil.copy2(src / "index.d.ts", output)
            shutil.copy2(src / "LICENSE", output)
            run([env.get("ANALYSIS_NODE", "node"), ROOT / "tools/vendor/check-zip.mjs",
                 output / "zip.mjs"], work, env)
        elif kind == "emscripten-sdk":
            def installation(dep):
                location = build_root / "libraries" / dep
                receipt = json.loads((location / "current.json").read_text())
                return location / receipt["artifact"]
            llvm = installation(rule["llvm"])
            binaryen = installation(rule["binaryen"])
            driver = output / "emscripten"
            shutil.copytree(src, driver, symlinks=True)
            (driver / "emscripten-revision.txt").write_text(metadata["revision"] + "\n")
            node = env.get("ANALYSIS_NODE") or shutil.which("node")
            (driver / ".emscripten").write_text("LLVM_ROOT = " + repr(str(llvm / "bin")) +
                "\nBINARYEN_ROOT = " + repr(str(binaryen)) + "\nNODE_JS = " + repr(node) + "\n")
            run([sys.executable, driver / "emcc.py", "--version"], work, env)
        elif kind == "python-wheel":
            copy = work / "src"
            shutil.copytree(src, copy, symlinks=True)
            wheelhouse = env.get("ANALYSIS_WHEELHOUSE")
            if wheelhouse:
                links = [Path(wheelhouse)]
            elif env.get("ANALYSIS_FULL_SOURCE") == "1":
                raise ValueError("The source-built wheelhouse is required")
            else:
                manifest = json.loads((VENDOR / "manifest.json").read_text())["python"]
                links = sorted({(VENDOR / p["file"]).parent for p in manifest["wheels"]} |
                               {p.parent for p in VENDOR.glob("python-*/distfiles/*.whl")})
            find_links = [arg for folder in links for arg in ("--find-links", str(folder))]
            settings = []
            if (copy / "pyproject.toml").is_file():
                import tomllib
                system = tomllib.loads((copy / "pyproject.toml").read_text()).get("build-system", {})
                if system.get("build-backend") == "mesonpy":
                    settings = ["--config-settings=compile-args=-j" + jobs, "--config-settings=setup-args=--wrap-mode=nodownload"]
            run([sys.executable, "-m", "pip", "--isolated", "wheel", "--no-index", "--no-cache-dir", "--no-deps",
                 *settings, *find_links, "-w", output, copy], work, env)
        elif kind == "npm-source":
            npm_library(rule, src, work, output, env)
        elif kind == "go-toolchain":
            seed = env.get("GOROOT_BOOTSTRAP")
            if not seed:
                raise ValueError("Set GOROOT_BOOTSTRAP to the pinned host seed")
            shutil.copytree(src, output / "go", symlinks=True)
            go_env = {**env, "GOROOT_BOOTSTRAP": seed, "GOMAXPROCS": jobs,
                      "GOCACHE": str(work / "gocache"), "GOENV": "off"}
            make = "make.bat" if os.name == "nt" else "make.bash"
            run([output / "go/src" / make], output / "go/src", go_env)
        elif kind in ("go-binary", "go-module"):
            src = src / rule.get("subdirectory", "")
            entry = rule.get("entry", "./...")
            modfile = work / "go.mod"
            if (src / "go.mod").is_file():
                shutil.copyfile(src / "go.mod", modfile)
            else:
                published_mod = next((directory / "distfiles").glob("*.mod"))
                copy = work / "go-module"
                shutil.copytree(src, copy, symlinks=True)
                shutil.copyfile(published_mod, copy / "go.mod")
                shutil.copyfile(published_mod, modfile)
                src = copy
            if (src / "go.sum").exists():
                shutil.copyfile(src / "go.sum", work / "go.sum")
            candidates = json.loads((VENDOR / "catalog.json").read_text())["libraries"]
            go = env.get("ANALYSIS_GO", "go")
            options = ["-modfile", modfile]
            module = json.loads(subprocess.check_output([go, "mod", "edit", "-json", *options],
                                                        cwd=src, env=env, text=True))
            required = {item["Path"]: item["Version"] for item in module.get("Require") or ()}
            changes = []
            for candidate in candidates:
                dependency = candidate.get("goModule")
                if not dependency or dependency == module["Module"]["Path"]:
                    continue
                local = VENDOR / candidate["path"] / "src"
                changes.append(f"-replace={dependency}={local}")
                if dependency in required and required[dependency] != candidate["version"]:
                    changes.append(f"-require={dependency}@{candidate['version']}")
            if any(change.startswith("-require=") for change in changes):
                go_version = json.loads((VENDOR / "go/source.json").read_text())["version"]
                changes.append("-go=" + go_version)
            if changes:
                run([go, "mod", "edit", *options, *changes], src, env)
            cache = build_root / "go-cache"
            go_env = {**env, "GOMAXPROCS": jobs, "CGO_ENABLED": "0", "GOENV": "off", "GOWORK": "off",
                      "GOCACHE": str(cache / "build"), "GOMODCACHE": str(cache / "modules")}
            binary = rule.get("binary", "")
            args = [go, "build", "-trimpath", "-buildvcs=false", "-mod=readonly", "-modfile", modfile]
            if binary:
                args += ["-o", output / (binary + (".exe" if os.name == "nt" else ""))]
            if binary:
                run([*args, entry], src, go_env)
            else:
                packages = subprocess.check_output([go, "list", "-export", "-buildvcs=false", "-mod=readonly", "-modfile", modfile,
                    "-f", "{{.ImportPath}}|{{.Export}}", entry], cwd=src, env=go_env, text=True)
                for line in packages.splitlines():
                    module, archive = line.split("|", 1)
                    if archive:
                        destination = output / (module + ".a")
                        destination.resolve().relative_to(output.resolve())
                        destination.parent.mkdir(exist_ok=True, parents=True)
                        shutil.copy2(archive, destination)
            if binary:
                executable = output / (binary + (".exe" if os.name == "nt" else ""))
                run([executable, "--version"], work, go_env)
                if binary == "esbuild" and not rule.get("compilerOnly"):
                    package_esbuild(src, work, output, executable, env)
        elif kind == "static-assets":
            shutil.copytree(src, output / "src", symlinks=True)
        else:
            raise ValueError(f"Unimplemented builder {kind}")
        if not any(p.is_file() for p in output.rglob("*")):
            raise ValueError(f"Builder produced no files for {rule['id']}")
        if tree_digest(directory / "src") != rule["treeSha256"]:
            raise ValueError("Source changed during the build")
        fingerprint = tree_digest(output)
        published = base / fingerprint
        try:
            output.rename(published)
        except OSError:
            if not published.is_dir() or tree_digest(published) != fingerprint:
                raise
        receipt = {"target": rule["id"], "source": rule["treeSha256"], "artifact": fingerprint, "builder": kind}
        tmp = work / "current.json"
        tmp.write_text(json.dumps(receipt, indent=2) + "\n")
        os.replace(tmp, base / "current.json")
        print(f"Built {rule['id']} -> {published}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory")
    parser.add_argument("build_root", type=Path)
    args = parser.parse_args()
    build_library(args.directory, args.build_root.resolve())
