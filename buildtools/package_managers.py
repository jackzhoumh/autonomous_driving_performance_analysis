"""Bootstrap the project-local package managers from checksummed archives."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "third_party"


def pip_wheel():
    source = json.loads((VENDOR / "pip/source.json").read_text())
    wheel = VENDOR / source["distributions"][0]
    if hashlib.sha256(wheel.read_bytes()).hexdigest() != source["wheelSha256"]:
        raise ValueError("pip wheel digest mismatch")
    return wheel


def install_pip(python):
    subprocess.run([python, "-m", "pip", "--isolated", "install", "--no-index", "--no-deps",
                    "--no-cache-dir", str(pip_wheel())], cwd=ROOT, stdout=sys.stderr, check=True)


def npm_cli():
    subprocess.run([sys.executable, "-B", "tools/vendor/restore-source.py", "--offline", "npm"],
                   cwd=ROOT, check=True, stdout=sys.stderr)
    return VENDOR / "npm/src/bin/npm-cli.js"


if __name__ == "__main__":
    if sys.argv[1] == "pip":
        install_pip(sys.argv[2])
    elif sys.argv[1] == "npm":
        subprocess.run([sys.argv[2], npm_cli(), *sys.argv[3:]], cwd=ROOT, check=True)
    else:
        raise ValueError("Expected pip or npm")
