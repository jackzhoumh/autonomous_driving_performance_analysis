"""Run application, compiler, and solver verification in the installed NT guest."""

import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import time
import traceback
import winreg
import zipfile

RELEASE_FILENAME = "index.html"


def main(media, result):
    root = Path("C:/adpa")
    root.mkdir(exist_ok=True)
    evidence = {
        "kernel": platform.platform(),
        "platform": sys.platform,
        "machine": platform.machine(),
        "steps": [],
        "passed": False
    }

    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion") as key:
        evidence["windows"] = {field: winreg.QueryValueEx(key, field)[0] for field in
                               ("ProductName", "EditionID", "InstallationType", "CurrentBuild", "UBR")}
    def save():
        temporary = result / "pending.json"
        temporary.write_text(json.dumps(evidence, indent=2) + "\n",
                             encoding="utf-8")
        temporary.replace(result / "guest.json")

    def step(name, action):
        started = time.monotonic()
        print(name, flush=True)
        row = {"name": name, "status": "running"}
        evidence["steps"].append(row)
        save()
        try:
            row["result"] = action()
            row["status"] = "passed"
        except Exception:
            row["status"] = "failed"
            row["error"] = traceback.format_exc()[-5000:]
        row["seconds"] = round(time.monotonic() - started, 2)
        save()
        return row["status"] == "passed"

    def unpack(archive, directory):
        with zipfile.ZipFile(archive) as packed:
            packed.extractall(directory)

    def process(label, args, cwd):
        log = result / (label + ".log")
        with log.open("w", encoding="utf-8") as stream:
            subprocess.run([str(arg) for arg in args],
                           cwd=cwd,
                           stdout=stream,
                           stderr=subprocess.STDOUT,
                           stdin=subprocess.DEVNULL, check=True,
                           timeout=900)
        return {"log": log.name, "sha256": cross.sha(log)}

    if sys.platform != "win32" or sys.getwindowsversion().build < 26000:
        raise RuntimeError("Expected Windows Server 2025")
    save()
    if not step("restore-inputs", lambda: unpack(media / "inputs.zip", root)):
        return 1
    project = root / "project"
    libs = project / "third_party"
    tools = root / "kit"
    driver = importlib.util.spec_from_file_location("cross", tools / "cross.py")
    cross = importlib.util.module_from_spec(driver)
    driver.loader.exec_module(cross)
    cross.ROOT, cross.DEPS, cross.TOOLS = project, libs, tools
    cross.OUT = root / "build"
    cross.REFERENCE = tools / "wasm-validation.json"
    output = cross.OUT / "win32-x64"
    output.mkdir(parents=True, exist_ok=True)
    os.environ.update(PIP_NO_INDEX="1",
                      npm_config_offline="true",
                      npm_config_audit="false",
                      npm_config_fund="false",
                      npm_config_update_notifier="false",
                      npm_config_cache=str(root / "npm-cache"),
                      NO_COLOR="1",
                      CONTROL_ANALYSIS_PAGE_PASSWORD="",
                      CONTROL_ANALYSIS_SETTINGS_PASSWORD="",
                      ANALYSIS_PYTHON=sys.executable,
                      ANALYSIS_BOOTSTRAP_PYTHON=sys.executable)
    if not step("unpack-node", lambda: unpack(media / "node.zip", tools)):
        return 1
    node = next(tools.glob("node-*/node.exe"))
    npm = [node, node.parent / "node_modules/npm/bin/npm-cli.js"]
    os.environ["PATH"] = str(node.parent) + os.pathsep + os.environ["PATH"]
    step(
        "runtime", lambda: cross.execute([
            node, "-p",
            "JSON.stringify({os:process.platform,arch:process.arch,v:process.version})"
        ]))
    step(
        "offline-install", lambda: process("npm-ci", [
            *npm, "ci", "--offline", "--include=dev", "--include=optional"
        ], project))

    def wheels():
        site = Path(sys.executable).parent / "Lib/site-packages"
        packages = json.loads((libs / "manifest.json").read_text(
            encoding="utf-8"))["python"]["platforms"]["win32-x64"]
        for package in packages:
            wheel = libs / package["file"]
            if cross.sha(wheel) != package["sha256"]:
                raise ValueError("Wheel digest mismatch for " + package["name"])
            unpack(wheel, site)
        return cross.execute([
            sys.executable, "-c",
            "import numpy,scipy.signal,zstandard,lz4,mcap,cyber_record;print(numpy.__version__,scipy.__version__)"
        ])

    step("offline-wheels", wheels)
    step("typecheck",
         lambda: process("typecheck", [*npm, "run", "check"], project))
    step("unit-tests", lambda: process("units", [*npm, "test"], project))

    def compile_go():
        unpack(media / "go.zip", tools)
        cross.GO = tools / "go/bin/go.exe"
        return cross.compile_go("win32-x64", output)

    if step("native-go-compilers", compile_go):
        os.environ["ESBUILD_BINARY_PATH"] = str(output / "esbuild.exe")
        compiler = root / "checked-compiler"
        compiler.mkdir(exist_ok=True)
        for declaration in (project /
                            "node_modules/@typescript/typescript-win32-x64/lib"
                           ).glob("*.d.ts"):
            shutil.copy2(declaration, compiler / declaration.name)
        shutil.copy2(output / "tsgo.exe", compiler / "tsc.exe")
        step(
            "source-typecheck",
            lambda: process("source-typecheck",
                            [compiler / "tsc.exe", "--noEmit"], project))

    step("modules", lambda: process("modules", [node, "--import", "tsx", tools / "modules.mjs",
                                                result / "modules.json"], project))

    def release():
        process("release", [*npm, "run", "build:no-mascot", "--", "--no-cross-platform-validation"], project)
        html = project / RELEASE_FILENAME
        if html.read_bytes() != (project / "dist" / RELEASE_FILENAME).read_bytes():
            raise ValueError("HTML copies differ")
        shutil.copy2(html, result / "release.html")
        return {
            "bytes": html.stat().st_size,
            "sha512": hashlib.sha512(html.read_bytes()).hexdigest(),
            "identicalCopies": True,
            "esbuild": os.environ.get("ESBUILD_BINARY_PATH", "locked package")
        }

    step("release", release)

    def compile_solver():
        unpack(media / "zig.zip", tools)
        cross.ZIG = next(tools.glob("zig-*/zig.exe"))
        for variable, folder in (("ZIG_GLOBAL_CACHE_DIR", "global"), ("ZIG_LOCAL_CACHE_DIR", "local")):
            cache = root / "zig-cache" / folder
            cache.mkdir(parents=True, exist_ok=True)
            os.environ[variable] = str(cache)
        built = cross.compile_solver("win32-x64", output)
        shutil.copy2(output / "solver-replay.exe", result / "solver-replay.exe")
        return built

    if step("native-solver", compile_solver):
        step("solver-replay", lambda: cross.replay("win32-x64", output))
        def input_errors():
            executable = output / "solver-replay.exe"
            valid = (output / "baseline.bin").read_bytes()
            statuses = {}
            for name, data, expected in (("missing", None, 3), ("short", valid[:8], 5),
                                         ("trailing", valid + b"\x00", 6)):
                sample = output / (name + ".bin")
                if data is not None:
                    sample.write_bytes(data)
                status = subprocess.run([executable, sample], cwd=output, stdin=subprocess.DEVNULL,
                                        capture_output=True, timeout=15).returncode
                if status != expected:
                    raise ValueError(name + " input returned " + str(status))
                statuses[name] = status
            return statuses
        step("solver-input-errors", input_errors)
    if (media / "browser.zip").is_file():
        def browser_test():
            unpack(media / "browser.zip", tools)
            browser = next(tools.glob("chrome-headless-shell-win64/chrome-headless-shell.exe"))
            os.environ["ANALYSIS_BROWSER_EXECUTABLE"] = str(browser)
            candidate = project / RELEASE_FILENAME
            baseline = media / "baseline.html"
            process("browser", [*npm, "run", "test:equivalence", "--", baseline, candidate], project)
            shutil.copy2(project / "artifacts/refactor/browser-equivalence.json", result / "browser.json")
            return {"candidateSha256": cross.sha(candidate), "baselineSha256": cross.sha(baseline),
                    "browserSha256": cross.sha(browser)}
        step("native-browser-equivalence", browser_test)

    evidence["passed"] = all(
        row["status"] == "passed" for row in evidence["steps"])
    save()
    return 0 if evidence["passed"] else 1


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]), Path(sys.argv[2])))
