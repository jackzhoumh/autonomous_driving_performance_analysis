"""Boot the official evaluation ISO against a disposable disk and collect guest output."""
import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import time


def run(*command, **kwargs):
    return subprocess.run([str(x) for x in command], check=True, **kwargs)


def inside():
    os.umask(0o077)
    work = Path("/work")
    disk = work / "guest.qcow2"
    if disk.exists():
        raise FileExistsError("Use an empty directory for a fresh guest")
    # Only the new image and the small removable result disk are writable.
    run("qemu-img", "create", "-f", "qcow2", disk, "40G")
    answer = work / "answer.xml"
    template = Path("/verify/windows-unattend.xml").read_text()
    answer.write_text(
        template.replace("GUEST_PASSWORD", "Aa4!" + secrets.token_urlsafe(32)))
    removable = work / "result.fat"
    with removable.open("xb") as stream:
        stream.truncate(64 * 1024 * 1024)
    run("mkfs.vfat", "-n", "ADPARESULT", removable)
    marker = work / "ADPAOUT.TAG"
    marker.write_text("Disposable guest return volume\n")
    for origin, name in ((answer, "Autounattend.xml"), (marker, marker.name)):
        run("mcopy", "-i", removable, origin, "::" + name)
    answer.unlink()
    run("xorriso", "-as", "mkisofs", "-quiet", "-J", "-joliet-long", "-r",
        "-iso-level", "3", "-V", "ADPAINPUT", "-o", work / "input.iso",
        "/input")
    shutil.copyfile("/usr/share/OVMF/OVMF_VARS_4M.fd", work / "uefi.fd")
    command = [
        "qemu-system-x86_64", "-machine", "q35,accel=kvm", "-cpu", "host",
        "-smp", "4", "-m", os.environ["ADPA_GUEST_MEMORY_MIB"], "-display", "none", "-nic", "none", "-qmp",
        "unix:/work/qmp.sock,server=on,wait=off", "-serial",
        "file:/work/serial.log", "-drive",
        "if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd",
        "-drive", "if=pflash,format=raw,file=/work/uefi.fd", "-drive",
        "file=/work/guest.qcow2,format=qcow2,if=none,id=os", "-device",
        "ide-hd,drive=os,bus=ide.0,bootindex=2", "-drive",
        "file=/media/setup.iso,format=raw,media=cdrom,readonly=on,if=none,id=setup",
        "-device", "ide-cd,drive=setup,bus=ide.1,bootindex=1", "-drive",
        "file=/work/input.iso,format=raw,media=cdrom,readonly=on,if=none,id=input",
        "-device", "ide-cd,drive=input,bus=ide.2", "-device",
        "qemu-xhci,id=xhci", "-drive",
        "file=/work/result.fat,format=raw,if=none,id=result", "-device",
        "usb-storage,drive=result,bus=xhci.0,removable=on"
    ]
    machine = subprocess.Popen(command)
    try:
        control = work / "qmp.sock"
        for i in range(30):
            if control.exists() or machine.poll() is not None:
                break
            time.sleep(1)
        with socket.socket(socket.AF_UNIX) as sock:
            sock.connect(str(control))
            with sock.makefile("rwb", buffering=0) as channel:
                channel.readline()

                def qmp(method, **args):
                    channel.write(
                        json.dumps({
                            "execute": method,
                            "arguments": args
                        }).encode() + b"\n")
                    while True:
                        reply = json.loads(channel.readline())
                        if "return" in reply or "error" in reply:
                            return reply

                qmp("qmp_capabilities")
                # Answer the initial DVD boot prompt only. Subsequent boots use the installed disk.
                for _ in range(22):
                    qmp("human-monitor-command",
                        **{"command-line": "sendkey spc"})
                    time.sleep(0.7)
                started = time.monotonic()
                while machine.poll(
                ) is None and time.monotonic() - started < 3600:
                    try:
                        qmp("screendump", filename="/work/screen.ppm")
                    except (OSError, ValueError):
                        break
                    time.sleep(12)
        machine.wait(timeout=20)
    finally:
        if machine.poll() is None:
            machine.terminate()
            machine.wait(timeout=30)
    recovered = work / "reports"
    recovered.mkdir(exist_ok=True)
    for name in ("guest.json", "solver-replay.exe", "browser.json", "browser.log", "modules.json", "modules.log", "done.txt", "started.txt", "boot.log",
                 "python.log", "release.html", "typecheck.log",
                 "source-typecheck.log", "npm-ci.log", "release.log",
                 "units.log"):
        subprocess.run([
            "mcopy", "-o", "-i",
            str(removable), "::" + name,
            str(recovered / name)
        ],
                       stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL)
    evidence = recovered / "guest.json"
    if not evidence.is_file() or not json.loads(
            evidence.read_text()).get("passed"):
        raise RuntimeError(
            "Incomplete guest verification, see recovered reports and the last screen"
        )


def launch(media, inputs, output, image, memory_mib):
    if not (inputs / "inputs.json").is_file() or not media.is_file():
        raise ValueError("Prepare input media before launching")
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        raise ValueError(
            "Choose an empty directory for the VM's writable disks")
    docker = ["docker", "--context", "default"]
    image_id = subprocess.check_output(
        [*docker, "image", "inspect", "-f", "{{.Id}}", image],
        text=True).strip()
    mounts = []
    for src, dest, writeable in ((media, "/media/setup.iso",
                                  False), (inputs, "/input", False),
                                 (Path(__file__).parent, "/verify",
                                  False), (output, "/work", True)):
        src = src.resolve(strict=True)
        if "," in str(src):
            raise ValueError("Commas are unsupported in Docker mount paths")
        mounts.extend([
            "--mount", f"type=bind,src={src},dst={dest}" +
            ("" if writeable else ",readonly")
        ])
    (output / "container.json").write_text(
        json.dumps(
            {
                "image": image_id,
                "network": "none",
                "device": "/dev/kvm",
                "cores": 4,
                "guestMemoryMiB": memory_mib
            },
            indent=2) + "\n")
    run(*docker, "run", "--rm", "--init", "--pull=never", "--network=none",
        "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
        "--pids-limit=512", "--cpus=4", f"--memory={memory_mib + 1536}m",
        "--env", f"ADPA_GUEST_MEMORY_MIB={memory_mib}", "--user",
        f"{os.getuid()}:{os.getgid()}", "--group-add",
        str(os.stat("/dev/kvm").st_gid), "--device=/dev/kvm", "--tmpfs",
        "/tmp:rw,nosuid,nodev,mode=1777,size=512m", *mounts, image_id,
        "python3", "-B", "/verify/windows-vm.py", "--inside")


if __name__ == "__main__":
    if sys.argv[1:] == ["--inside"]:
        inside()
    else:
        parser = argparse.ArgumentParser()
        parser.add_argument("media", type=Path)
        parser.add_argument("inputs", type=Path)
        parser.add_argument("output", type=Path)
        parser.add_argument("--image", default="adpa-windows-guest:ubuntu24-v1")
        parser.add_argument("--memory-mib", type=int, choices=[4096, 6144], default=6144)
        opts = parser.parse_args()
        launch(opts.media, opts.inputs, opts.output, opts.image, opts.memory_mib)
