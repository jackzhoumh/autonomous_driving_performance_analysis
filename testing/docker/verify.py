"""Prepare platform inputs and run the cross-checks in offline Docker containers."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]
DOCKER = ["docker", "--context", "default"]
TARGETS = ("linux-x64", "win32-x64", "darwin-arm64")
CHECKS = (
    *((target, mode) for target in TARGETS for mode in ("go", "solver")),
    ("linux-x64", "replay"), ("win32-x64", "wine-replay"),
    ("linux-x64", "app"), ("win32-x64", "app"),
)


def mount(source, destination, read_only=True):
    source = Path(source).resolve(strict=True)
    if "," in str(source):
        raise ValueError("Docker bind mounts require a path without a comma")
    return [
        "--mount", f"type=bind,src={source},dst={destination}" +
        (",readonly" if read_only else "")
    ]


def image_id(name):
    result = subprocess.run([*DOCKER, "image", "inspect", "--format", "{{.Id}}", name],
                            capture_output=True, text=True, check=False)
    return result.stdout.strip() if result.returncode == 0 else None


def run_check(target, mode, image, snapshot, output, *, go=None, zig=None, reference=None):
    uid, gid = output.stat().st_uid, output.stat().st_gid
    label = target + "-" + mode
    name = "adpa-verify-" + label + "-" + uuid.uuid4().hex[:10]
    command = [
        *DOCKER, "run", "--rm", "--init", "--name", name, "--pull=never",
        "--platform=linux/amd64", "--network=none", "--read-only",
        "--cap-drop=ALL", "--security-opt=no-new-privileges",
        "--pids-limit=1024", "--cpus=4", "--memory=8g", "--shm-size=512m",
        "--user", f"{uid}:{gid}", "--tmpfs",
        "/tmp:rw,nosuid,nodev,exec,mode=1777,size=2g", "--env",
        "PYTHONDONTWRITEBYTECODE=1", "--env", "XDG_CACHE_HOME=/work/cache",
        "--env", "ZIG_GLOBAL_CACHE_DIR=/work/cache/zig", "--env",
        "ZIG_LOCAL_CACHE_DIR=/work/cache/zig-local", "--env", "WINEDEBUG=-all",
        "--env", "WINEPREFIX=/tmp/wine", "--env",
        "WINEARCH=win64", "--env", "WINEDLLOVERRIDES=mscoree,mshtml=",
        *mount(snapshot, "/project"),
        *mount(ROOT / "third_party", "/deps"),
        *mount(ROOT / "testing/docker", "/verify"),
        *mount(output, "/work", False)
    ]
    if mode == "go":
        command += mount(go, "/go")
    if mode == "solver" and target == "darwin-arm64":
        command += mount(zig, "/zig")
    if mode in ("replay", "wine-replay"):
        command += mount(reference, "/reference/wasm-validation.json")
    if mode == "app":
        command += mount(ROOT / "buildtools/seeds", "/seeds")
    command.append(image)
    if mode == "wine-replay" or mode == "app" and target == "win32-x64":
        command += ["python3", "/verify/display.py"]
    script = "app.py" if mode == "app" else "cross.py"
    command += ["python3", f"/verify/{script}", target, mode]
    started = time.time()
    logs = output / "runs"
    log_file = logs / (label + ".log")
    print(label, "running", log_file, flush=True)
    with log_file.open("w") as log:
        try:
            result = subprocess.run(
                command,
                stdout=log,
                stderr=subprocess.STDOUT,
                timeout=1200 if mode in ("go", "app") else 300)
            status = result.returncode
        except subprocess.TimeoutExpired as error:
            print(f"Timed out after {error.timeout} seconds", file=log, flush=True)
            subprocess.run([*DOCKER, "stop", "--time", "3", name], stdout=log, stderr=log, check=False)
            status = 124
        except KeyboardInterrupt:
            subprocess.run([*DOCKER, "stop", "--time", "3", name],
                           stdout=log,
                           stderr=log, check=False)
            raise
    record = {
        "target":
            target,
        "mode":
            mode,
        "image":
            image,
        "network":
            "none",
        "kernel":
            "linux",
        "containerPlatform":
            "linux/amd64",
        "exitCode":
            status,
        "elapsedSec":
            round(time.time() - started, 3),
        "scriptSha256":
            hashlib.sha256(
                (ROOT / "testing/docker" / script).read_bytes()).hexdigest()
    }
    (logs / (label + ".json")).write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    print(label, "passed" if status == 0 else "failed", log_file, flush=True)
    if status:
        print(log_file.read_text(errors="replace")[-2500:], flush=True)
    return record


def setup(label, command, output, *, env=None):
    log_file = output / "runs" / (label + ".log")
    print(label, log_file, flush=True)
    with log_file.open("w") as log:
        result = subprocess.run(command, cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT, check=False)
    if result.returncode:
        print(log_file.read_text(errors="replace")[-2500:], flush=True)
        raise RuntimeError(f"{label} failed ({result.returncode}): {log_file}")


def run_matrix(args):
    base = (args.output or ROOT / "out/platform-verification/runs").resolve()
    base.mkdir(parents=True, exist_ok=True)
    output = Path(tempfile.mkdtemp(prefix="matrix-", dir=base))
    (output / "runs").mkdir()
    (output / "cache").mkdir()
    reference = output / "wasm-validation.json"
    tools = output / "platform-tools.json"
    report = {"host": "linux-x64", "image": None, "passed": False, "steps": []}
    report_file = output / "matrix.json"
    print("Docker platform validation", output, flush=True)
    try:
        setup("docker-host", [*DOCKER, "info", "--format", "{{.OSType}}/{{.Architecture}}"], output)
        docker_host = (output / "runs/docker-host.log").read_text(encoding="utf-8").strip().split("\n")[-1]
        if docker_host not in ("linux/x86_64", "linux/amd64"):
            raise RuntimeError(f"Expected a Linux x86-64 Docker daemon, found {docker_host}")
        image = image_id(args.image)
        if image is None:
            if args.offline:
                raise RuntimeError(f"Missing offline Docker image: {args.image}")
            build_env = dict(os.environ)
            build_env.setdefault("BUILDX_CONFIG", str(ROOT / "out/platform-verification/buildx"))
            setup("docker-image", [*DOCKER, "build", "--platform", "linux/amd64",
                                   "--tag", args.image, str(ROOT / "testing/docker")], output, env=build_env)
            image = image_id(args.image)
        if image is None:
            raise RuntimeError(f"Could not read Docker image ID: {args.image}")
        report["image"] = image

        prepare = [sys.executable, "-B", str(ROOT / "tools/vendor/build-inputs.py"), "--host", "linux-x64"]
        offline = ["--offline"] if args.offline else []
        setup("release-inputs", [*prepare, "release", "--node", args.node, "--npm", args.npm, *offline], output)
        setup("platform-inputs", [*prepare, "platform", "--output", tools, *offline], output)
        tool_paths = json.loads(tools.read_text(encoding="utf-8"))
        setup("wasm-reference", [args.node, ROOT / "testing/docker/solver-reference.mjs", reference], output)
        with reference.open("rb") as stream:
            report["referenceSha256"] = hashlib.file_digest(stream, "sha256").hexdigest()
        for target, mode in CHECKS:
            record = run_check(target, mode, image, ROOT, output, go=tool_paths["go"],
                               zig=tool_paths["zig"], reference=reference)
            report["steps"].append(record)
            if record["exitCode"]:
                raise RuntimeError(f"{target} {mode} failed: {output / 'runs' / (target + '-' + mode + '.log')}")
        report["passed"] = True
    except (OSError, RuntimeError, ValueError, KeyboardInterrupt) as error:
        report["error"] = str(error) or type(error).__name__
    finally:
        report_file.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    if not report["passed"]:
        print(report["error"], file=sys.stderr)
        return 1
    print("Docker platform validation passed", report_file, flush=True)
    return 0


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--image", default="adpa-platform-verify:ubuntu24-v1")
    p.add_argument("--snapshot", type=Path, default=ROOT)
    p.add_argument("--output", type=Path)
    p.add_argument("--reference", type=Path, default=ROOT / "artifacts/wasm-validation.json")
    p.add_argument("--zig", type=Path)
    p.add_argument("--go", type=Path)
    p.add_argument("--node", type=Path)
    p.add_argument("--npm", type=Path)
    p.add_argument("--offline", action="store_true")
    p.add_argument("target", choices=[*TARGETS, "matrix"])
    p.add_argument("mode", nargs="?", choices=["go", "solver", "replay", "wine-replay", "app"])
    args = p.parse_args()
    if args.target == "matrix":
        if not args.node or not args.npm or args.mode:
            p.error("matrix requires --node and --npm and has no mode argument")
        if platform.system() != "Linux" or platform.machine() not in ("amd64", "x86_64"):
            p.error("matrix requires a Linux x86-64 host")
        return run_matrix(args)
    if not args.output or (args.target, args.mode) not in CHECKS:
        p.error("Specify --output and a supported target and mode")
    if (args.target, args.mode) == ("darwin-arm64", "solver") and not args.zig:
        p.error("Darwin solver compilation requires --zig")
    if args.mode == "go" and not args.go:
        library = ROOT / "out/linux-x64/release/libraries/go"
        args.go = library / json.loads((library / "current.json").read_text(encoding="utf-8"))["artifact"] / "go"
    image = image_id(args.image)
    if image is None:
        p.error(f"Missing Docker image: {args.image}")
    output = args.output.resolve()
    (output / "cache").mkdir(parents=True, exist_ok=True)
    (output / "runs").mkdir(exist_ok=True)
    record = run_check(args.target, args.mode, image, args.snapshot, output,
                       go=args.go, zig=args.zig, reference=args.reference)
    return record["exitCode"]


if __name__ == "__main__":
    sys.exit(main())
