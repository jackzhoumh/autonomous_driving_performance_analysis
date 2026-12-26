"""Build the complete HTML from the locked npm archives inside a disposable container."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import time
import zipfile

ROOT = Path("/project")
OUT = Path("/work")
SEEDS = Path("/seeds")
FILE = "index.html"


def digest(path, algorithm="sha256"):
    h = hashlib.new(algorithm)
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def win(path):
    return "Z:" + str(Path(path).resolve()).replace("/", "\\")


def safe_zip(archive, dest):
    with zipfile.ZipFile(archive) as packaged:
        for entry in packaged.namelist():
            (dest / entry).resolve().relative_to(dest.resolve())
        packaged.extractall(dest)


def node_runtime(host, sdk):
    windows = host == "win32-x64"
    spec = json.loads((ROOT / "buildtools/seeds.json").read_text(encoding="utf-8"))["platforms"][host]["node"]
    seed = SEEDS / host / Path(spec["archive"]).name
    assert digest(seed) == spec["sha256"]
    if not sdk.exists():
        sdk.mkdir()
        if windows:
            safe_zip(seed, sdk)
        else:
            with tarfile.open(seed) as packaged:
                packaged.extractall(sdk, filter="data")
    home = next(d for d in sdk.iterdir() if d.is_dir())
    node = home / ("node.exe" if windows else "bin/node")
    npm = home / ("node_modules/npm/bin/npm-cli.js"
                  if windows else "lib/node_modules/npm/bin/npm-cli.js")
    return spec, node, npm


def main():
    host = sys.argv[1]
    windows = host == "win32-x64"
    if not windows and host != "linux-x64":
        raise ValueError("Requires a matching executable runtime")
    folder = OUT / ("app-" + host)
    folder.mkdir(exist_ok=True)
    stage = folder / "workspace"
    stage.mkdir(exist_ok=True)
    # Each host has its own npm install, credential file, HTML and output directory.
    for name in ("analyzer", "base", "build", "buildtools", "components",
                 "config", "docs", "testing", "tools", "ui"):
        shutil.copytree(ROOT / name,
                        stage / name,
                        dirs_exist_ok=True,
                        symlinks=True,
                        ignore=shutil.ignore_patterns("seeds") if name == "buildtools" else None)
    for name in ("package.json", "package-lock.json", ".npmrc",
                 "tsconfig.json", ".gitignore"):
        shutil.copy2(ROOT / name, stage / name)
    if not (stage / "third_party").exists():
        (stage / "third_party").symlink_to("/deps", target_is_directory=True)
    spec, node, npm = node_runtime(host, folder / "sdk")
    cache = folder / "npm-cache"
    env = {
        **os.environ, "npm_config_offline": "true",
        "npm_config_audit": "false",
        "npm_config_fund": "false",
        "npm_config_update_notifier": "false",
        "PYTHONNOUSERSITE": "1",
        "PIP_NO_INDEX": "1",
        "PIP_CONFIG_FILE": os.devnull,
        "PIP_DISABLE_PIP_VERSION_CHECK": "1",
        "CONTROL_ANALYSIS_PAGE_PASSWORD": "",
        "CONTROL_ANALYSIS_SETTINGS_PASSWORD": ""
    }
    env["npm_config_cache"] = win(cache) if windows else str(cache)
    if windows:
        env["WINEPATH"] = win(node.parent)
    else:
        env["PATH"] = str(node.parent) + ":" + env["PATH"]
    report = {
        "target":
            host,
        "execution":
            "Windows Node on Wine" if windows else "Linux Node on Linux",
        "nodeSeedSha256":
            spec["sha256"],
        "npmLockSha256":
            digest(stage / "package-lock.json"),
        "steps": []
    }

    def persist():
        (folder / "app.json").write_text(json.dumps(report, indent=2) + "\n")

    def call(label, args, timeout=240, *, use_wine=windows, extra_env=None):
        started = time.monotonic()
        cmd = ([Path("/usr/lib/wine/wine64")] if use_wine else []) + list(args)
        step_env = {**env, **extra_env} if extra_env else env
        log = folder / (label + ".log")
        with log.open("w") as stream:
            try:
                run = subprocess.run([str(x) for x in cmd],
                                     env=step_env,
                                     cwd=stage,
                                     stdout=stream,
                                     stderr=subprocess.STDOUT,
                                     timeout=timeout)
                status = run.returncode
            except subprocess.TimeoutExpired:
                status = 124
        report["steps"].append({
            "step": label,
            "exitCode": status,
            "elapsedSec": round(time.monotonic() - started, 3),
            "logSha256": digest(log)
        })
        persist()
        if status:
            raise RuntimeError(label + " failed: " +
                               log.read_text(errors="replace")[-1200:])
        return log.read_text(errors="replace")

    def npm_call(label, args, timeout=360):
        return call(label, [node, win(npm) if windows else npm, *args], timeout)

    runtime = call("runtime", [
        node, "-p",
        "JSON.stringify({platform:process.platform,arch:process.arch,version:process.version})"
    ])
    report["node"] = json.loads(
        next(line for line in runtime.splitlines() if line.startswith("{")))
    assert report["node"] == {
        "platform": "win32" if windows else "linux",
        "arch": "x64",
        "version": "v" + spec["version"]
    }
    ci_args = [
        "ci", "--offline", "--include=dev", "--include=optional", "--no-audit",
        "--no-fund"
    ]
    if windows:
        # Extract the locked Windows packages before Wine runs their scripts and creates the command shims.
        _, linux_node, linux_npm = node_runtime("linux-x64", folder / "installer-sdk")
        call("ci-win32-files", [linux_node, linux_npm, *ci_args,
                               "--os=win32", "--cpu=x64", "--ignore-scripts", "--no-bin-links"],
             360, use_wine=False, extra_env={"npm_config_cache": str(cache)})
        npm_call("win32-rebuild", ["rebuild", "--offline", "--no-audit", "--no-fund"])
    else:
        npm_call("ci", ci_args)
    cross = OUT / host
    typescript = stage / "node_modules" / "@typescript" / ("typescript-" +
                                                           host) / "lib"
    compiler = folder / "source-compiler"
    compiler.mkdir(exist_ok=True)
    for decl in typescript.glob("*.d.ts"):
        shutil.copyfile(decl, compiler / decl.name)
    exe = compiler / ("tsc.exe" if windows else "tsc")
    shutil.copy2(cross / ("tsgo.exe" if windows else "tsgo"), exe)
    call("source-tsc-check", [exe, "--noEmit", "--project", "tsconfig.json"])
    env["ESBUILD_BINARY_PATH"] = win(cross / "esbuild.exe") if windows else str(
        cross / "esbuild")
    npm_call("check", ["run", "check"])
    if not windows:
        driver = Path("/verify/modules.mjs")
        receipts = folder / "modules.json"
        call("modules", [node, "--import", "tsx", win(driver) if windows else driver,
                         win(receipts) if windows else receipts], 420)
    release = stage / "build/build.mjs"
    call("release", [node, "--import", "tsx", win(release) if windows else release, "--no-mascot"], 420)
    html = stage / FILE
    assert html.is_file() and html.read_bytes() == (stage / "dist" /
                                                    FILE).read_bytes()
    report["release"] = {
        "bytes": html.stat().st_size,
        "sha512": digest(html, "sha512"),
        "identicalCopies": True
    }
    persist()
    if not windows:
        call("prepare-python", ["python3", "buildtools/prepare-cpython.py"], 900)
        env["ANALYSIS_BOOTSTRAP_PYTHON"] = str(stage / "out/cpython/bin/python3")
        call("offline-python", [node, "tools/vendor/offline-deps.mjs", "--python-only"], 420)
        npm_call("units", ["test"], 420)
    print(host, report["execution"], report["release"], flush=True)


if __name__ == "__main__":
    main()
