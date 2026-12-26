"""Compile real project targets inside the network-isolated Linux verifier."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import shutil
import struct
import subprocess
import sys
import tempfile

ROOT = Path("/project")
DEPS = Path("/deps")
OUT = Path("/work")
TOOLS = Path("/verify")
GO = Path("/go/bin/go")
ZIG = Path("/zig/zig")
REFERENCE = Path("/reference/wasm-validation.json")
TARGETS = {
    "linux-x64": ("linux", "amd64"),
    "win32-x64": ("windows", "amd64"),
    "darwin-arm64": ("darwin", "arm64")
}


def sha(file):
    h = hashlib.sha256()
    with file.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def execute(args, *, cwd=None, env=None):
    result = subprocess.run([str(x) for x in args],
                            cwd=cwd,
                            env=env,
                            stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE,
                            text=True)
    if result.returncode:
        raise RuntimeError(
            f"{args[0]} failed ({result.returncode}): {result.stderr[-2500:]} {result.stdout[-500:]}"
        )
    return result.stdout.strip()


def verify_format(binary, host):
    with binary.open("rb") as stream:
        head = stream.read(64)
        if host == "win32-x64":
            assert head[:2] == b"MZ"
            stream.seek(struct.unpack_from("<I", head, 60)[0])
            assert stream.read(6) == b"PE\0\0\x64\x86"
        elif host == "darwin-arm64":
            assert head[:4] == b"\xcf\xfa\xed\xfe"
            assert struct.unpack_from("<II", head, 4)[0] == 0x0100000c
            assert struct.unpack_from("<I", head, 12)[0] == 2
        else:
            assert head[:6] == b"\x7fELF\x02\x01"
            assert struct.unpack_from("<H", head, 18)[0] == 62
    description = "PE x86-64" if os.name == "nt" else execute(
        ["file", "-b", binary])
    return {
        "file": binary.relative_to(OUT).as_posix(),
        "sha256": sha(binary),
        "bytes": binary.stat().st_size,
        "format": description
    }


def prepare_go_modfile(compiler, dependencies, source, libraries, modfile, env):
    env["GOWORK"] = "off"
    shutil.copyfile(source / "go.mod", modfile)
    shutil.copyfile(source / "go.sum", modfile.with_suffix(".sum"))
    options = ["-modfile", modfile]
    descriptor = json.loads(execute([compiler, "mod", "edit", "-json", *options], cwd=source, env=env))
    required = {item["Path"]: item["Version"] for item in descriptor.get("Require") or ()}
    changes = []
    for item in libraries:
        module = item.get("goModule")
        if not module or module == descriptor["Module"]["Path"]:
            continue
        changes.append(f'-replace={module}={dependencies / item["path"] / "src"}')
        if module in required and item["version"] != required[module]:
            changes.append(f'-require={module}@{item["version"]}')
    if any(change.startswith("-require=") for change in changes):
        version = execute([compiler, "version"], env=env).split()[2].removeprefix("go")
        changes.append("-go=" + version)
    execute([compiler, "mod", "edit", *options, *changes], cwd=source, env=env)


def compile_go(host, directory):
    target_os, arch = TARGETS[host]
    env = {
        **os.environ, "CGO_ENABLED": "0",
        "GOOS": target_os,
        "GOARCH": arch,
        "GOTOOLCHAIN": "local",
        "GOFLAGS": "",
        "GOENV": "off",
        "GOPROXY": "off",
        "GOSUMDB": "off",
        "GOCACHE": str(OUT / "cache/go"),
        "GOMODCACHE": str(OUT / "cache/mod"),
        "GOMAXPROCS": "3"
    }
    libraries = json.loads((DEPS / "catalog.json").read_text(encoding="utf-8"))["libraries"]
    results = {}
    for library, binary in (("esbuild", "esbuild"), ("typescript", "tsgo")):
        src = DEPS / library / "src"
        recipe = json.loads((DEPS / library / "build.json").read_text(encoding="utf-8"))
        src = src / recipe.get("subdirectory", "")
        modfile = directory / (binary + ".mod")
        prepare_go_modfile(GO, DEPS, src, libraries, modfile, env)
        output = directory / (binary + (".exe" if host == "win32-x64" else ""))
        execute([
            GO, "build", "-mod=readonly", "-modfile", modfile, "-trimpath",
            "-buildvcs=false", "-o", output, recipe["entry"]
        ],
                cwd=src,
                env=env)
        data = verify_format(output, host)
        data["goBuildInfo"] = execute([GO, "version", "-m", output])
        assert "GOOS=" + target_os in data[
            "goBuildInfo"] and "GOARCH=" + arch in data["goBuildInfo"]
        if host == "linux-x64" or os.name == "nt" and host == "win32-x64":
            data["version"] = execute([output, "--version"])
        results[binary] = data
    return results


def compile_solver(host, directory):
    config = {
        "linux-x64": (["cc"], ["c++"], ["ar"], []),
        "win32-x64": (["x86_64-w64-mingw32-gcc"], ["x86_64-w64-mingw32-g++"],
                      ["x86_64-w64-mingw32-ar"], ["-static"]),
        "darwin-arm64": ([ZIG, "cc", "-target", "aarch64-macos.13.0"],
                         [ZIG, "c++", "-target",
                          "aarch64-macos.13.0"], [ZIG, "ar"], []),
    }
    cc, cxx, ar, link = config[host]
    if os.name == "nt" and host == "win32-x64":
        cc = [ZIG, "cc", "-target", "x86_64-windows-gnu"]
        cxx = [ZIG, "c++", "-target", "x86_64-windows-gnu"]
        ar = [ZIG, "ar"]
    native = ROOT / "components/analysis/mpc/native"
    gen, qp = native / "generated", DEPS / "qpoases/src"
    flags = [
        "-O2", "-ffp-contract=off",
        *["-I" + str(p) for p in (gen, qp, qp / "INCLUDE", qp / "SRC")]
    ]
    src_qp = sorted((qp / "SRC").glob("*.cpp"))
    src_mpc = [
        gen / "acado_integrator.c", gen / "acado_solver.c",
        gen / "acado_qpoases_interface.cpp", native / "solver_bridge.cpp"
    ]

    def obj(source):
        output = directory / (source.name + ".o")
        execute([
            *(cc if source.suffix == ".c" else cxx), *flags, "-c", source, "-o",
            output
        ])
        return output

    with ThreadPoolExecutor(2) as pool:
        objects = list(pool.map(obj, src_qp + src_mpc))
    qp_lib, mpc_lib = directory / "libanalysis_qpoases.a", directory / "libanalysis_mpc.a"
    execute([*ar, "rcs", qp_lib, *objects[:len(src_qp)]])
    execute([*ar, "rcs", mpc_lib, *objects[len(src_qp):]])
    output = directory / ("solver-replay.exe"
                          if host == "win32-x64" else "solver-replay")
    execute([
        *cxx, *flags, *link, TOOLS / "solver-replay.cpp", mpc_lib, qp_lib,
        "-lm", "-o", output
    ])
    return {
        **verify_format(output, host), "compiler":
            execute([*cxx, "--version"]).splitlines()[0],
        "sources": {
            str(p): sha(p) for p in src_qp + src_mpc
        },
        "archives": {
            p.name: sha(p) for p in (qp_lib, mpc_lib)
        }
    }


def fixture(result):
    v = result["effectiveInputs"]
    flat = lambda rows: [x for row in rows for x in row]

    def diag(rows, width):
        buf = []
        for row in rows:
            a = [0.] * (width * width)
            for i, value in enumerate(row[:width]):
                a[i * (width + 1)] = value
            buf += a
        return buf

    aff = lambda rows: flat([r[:4] for r in rows]) + flat([r[4:] for r in rows])
    arrays = [[0.] * 217, [0.] * 90,
              flat(v["od"]),
              flat(v["reference"][:30]), v["reference"][30][:10],
              diag(v["weights"][:30], 13),
              diag(v["weights"][30:], 10), v["x0"],
              flat(v["lower"]),
              flat(v["upper"]),
              aff(v["affineLower"]),
              aff(v["affineUpper"])]
    assert list(map(
        len, arrays)) == [217, 90, 62, 390, 10, 5070, 100, 7, 90, 90, 300, 300]
    values = flat(arrays)
    return struct.pack("<" + "d" * len(values), *values)


def replay(host, directory, use_wine=False, reference=None):
    reference = REFERENCE if reference is None else reference
    reports = json.loads(reference.read_text(encoding="utf-8"))
    rows = []
    for expected in reports:
        f = directory / (expected["options"]["variant"] + ".bin")
        f.write_bytes(fixture(expected))
        if use_wine:
            text = execute([
                "/usr/lib/wine/wine64", directory / "solver-replay.exe", f.name
            ],
                           cwd=directory)
        else:
            executable = "solver-replay.exe" if host == "win32-x64" else "solver-replay"
            text = execute([directory / executable, f], cwd=directory)
        value = json.loads(
            next(line[12:]
                 for line in text.splitlines()
                 if line.startswith("ADPA_RESULT ")))
        assert len(value["trace"]) == len(expected["trace"])
        tolerance = 1e-9

        def difference(a, b):
            assert len(a) == len(b)
            maximum = max(abs(x - y) for x, y in zip(a, b))
            if not all(
                    math.isclose(x, y, rel_tol=tolerance, abs_tol=tolerance)
                    for x, y in zip(a, b)):
                raise ValueError(
                    f"{expected['options']['variant']}: maximum numeric difference {maximum}"
                )
            return maximum

        trace = []
        for current, record in zip(value["trace"], expected["trace"]):
            assert current[:3] == [
                record["preparation"], record["feedback"],
                record["workingSetRecalculations"]
            ]
            trace.append(
                difference(current[3:], [record["kkt"], record["objective"]]))
        flat = lambda rows: [x for row in rows for x in row]
        rows.append({
            "variant":
                expected["options"]["variant"],
            "inputSha256":
                sha(f),
            "iterations":
                len(trace),
            "maxStateDifference":
                difference(value["states"], flat(expected["states"])),
            "maxControlDifference":
                difference(value["controls"], flat(expected["controls"])),
            "maxTraceDifference":
                max(trace),
            "initialObjectiveDifference":
                difference([value["initial"]],
                           [expected["initialCost"]["objective"]])
        })
    return {
        "runtime": "Wine" if use_wine else platform.system(),
        "absoluteAndRelativeTolerance": 1e-9,
        "fixtureSha256": sha(reference),
        "variants": rows
    }


def native_replay(arguments):
    parser = argparse.ArgumentParser(description="Replay the compiled solver on its native OS")
    parser.add_argument("executable", type=Path)
    parser.add_argument("reference", type=Path)
    parser.add_argument("report", type=Path)
    args = parser.parse_args(arguments)
    host = {("Darwin", "arm64"): "darwin-arm64", ("Linux", "x86_64"): "linux-x64",
            ("Windows", "amd64"): "win32-x64"}.get((platform.system(), platform.machine().lower()))
    if host is None:
        parser.error("Unsupported native operating system or processor")
    with tempfile.TemporaryDirectory() as temporary:
        folder = Path(temporary)
        name = "solver-replay.exe" if host == "win32-x64" else "solver-replay"
        shutil.copy2(args.executable, folder / name)
        result = replay(host, folder, reference=args.reference.resolve())
    args.report.write_text(json.dumps({"target": host, "solverSha256": sha(args.executable),
                                      "result": result}, indent=2) + "\n", encoding="utf-8")


def main():
    host = sys.argv[1]
    mode = sys.argv[2]
    if host not in TARGETS or mode not in ("go", "solver", "replay",
                                           "wine-replay"):
        raise ValueError("Unknown cross verification target")
    directory = OUT / host
    directory.mkdir(exist_ok=True, parents=True)
    if mode == "go":
        result = compile_go(host, directory)
    elif mode == "solver":
        result = compile_solver(host, directory)
    else:
        result = replay(host, directory, mode == "wine-replay")
    report = {
        "hostKernel": platform.system(),
        "hostArch": platform.machine(),
        "target": host,
        "mode": mode,
        "result": result
    }
    (directory /
     (mode + ".json")).write_text(json.dumps(report, indent=2) + "\n")
    print(host, mode, "verified", flush=True)


if __name__ == "__main__":
    if sys.argv[1:2] == ["native-replay"]:
        native_replay(sys.argv[2:])
    else:
        main()
