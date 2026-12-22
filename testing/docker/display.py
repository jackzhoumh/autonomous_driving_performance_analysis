"""Run a command with an ephemeral, authenticated X display inside the container."""
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time


def main():
    Path(os.environ["WINEPREFIX"]).mkdir(mode=0o700, exist_ok=True)
    with tempfile.TemporaryDirectory() as temp:
        authority = Path(temp) / "authority"
        authority.touch(mode=0o600)
        display = ":91"
        subprocess.run(["xauth", "-f", authority],
                       input="add " + display + " MIT-MAGIC-COOKIE-1 " +
                       secrets.token_hex(16) + "\n",
                       text=True,
                       check=True,
                       stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL)
        server = subprocess.Popen([
            "Xvfb", display, "-screen", "0", "1280x800x24", "-nolisten", "tcp",
            "-auth", authority
        ])
        try:
            for _ in range(100):
                if server.poll() is not None:
                    raise RuntimeError(
                        "Xvfb exited before opening its Unix socket")
                try:
                    with socket.socket(socket.AF_UNIX) as connection:
                        connection.connect("/tmp/.X11-unix/X91")
                    break
                except OSError:
                    time.sleep(.05)
            else:
                raise RuntimeError("Xvfb failed to start")
            result = subprocess.run(sys.argv[1:],
                                    env={
                                        **os.environ, "DISPLAY": display,
                                        "XAUTHORITY": str(authority)
                                    })
            return result.returncode
        finally:
            server.terminate()
            server.wait(timeout=10)


if __name__ == "__main__":
    sys.exit(main())
