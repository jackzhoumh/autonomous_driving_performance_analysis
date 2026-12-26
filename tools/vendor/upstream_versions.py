"""Read release metadata without installing packages or changing the checkout."""
from concurrent.futures import ThreadPoolExecutor
import gzip
import json
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request

REPOSITORIES = {
    "liblz4": "lz4/lz4",
    "acados": "acados/acados", "protobuf-cpp": "protocolbuffers/protobuf",
    "glog": "google/glog", "cmake": "Kitware/CMake", "ninja": "ninja-build/ninja",
    "zlib": "madler/zlib", "zstandard": "facebook/zstd", "xz": "tukaani-project/xz",
    "cppcheck": "danmar/cppcheck", "libzip": "nih-at/libzip",
    "live2d-cubism-web-framework": "Live2D/CubismWebFramework",
    "live2d-cubism-web-samples": "Live2D/CubismWebSamples",
    "emscripten": "emscripten-core/emscripten", "tera-renderer": "acados/tera_renderer",
    "abseil-cpp": "abseil/abseil-cpp", "scipy-openblas-libs": "MacPython/openblas-libs",
}


def fetch(url, accept="application/json"):
    request = urllib.request.Request(url, headers={
        "User-Agent": "adpa-dependency-check", "Accept": accept, "Accept-Encoding": "gzip"})
    with urllib.request.urlopen(request, timeout=30) as response:
        data = response.read()
        if response.getheader("Content-Encoding") == "gzip":
            data = gzip.decompress(data)
        return data.decode()


def stable(versions):
    candidates = [v.removeprefix("v") for v in versions if re.fullmatch(r"v?\d+(?:\.\d+)+", v)]
    if not candidates:
        raise ValueError("No stable version in the upstream response")
    return max(candidates, key=lambda s: tuple(map(int, s.split("."))))


def tags(repo):
    result = subprocess.run(["git", "-c", "credential.helper=", "ls-remote", "--tags", "--refs",
                             f"https://github.com/{repo}.git"], capture_output=True, text=True,
                            check=True, timeout=45)
    return {line.split("refs/tags/")[1]: line.split()[0] for line in result.stdout.splitlines()}


def query(kind, name):
    encoded = urllib.parse.quote(name, safe="@")
    if kind == "npm":
        metadata = json.loads(fetch("https://registry.npmjs.org/" + encoded, "application/vnd.npm.install-v1+json"))
        versions = [v for v, info in metadata["versions"].items()
                    if re.fullmatch(r"\d+\.\d+\.\d+", v) and not info.get("deprecated")]
        return {"latest": stable(versions), "versions": versions}
    if kind == "python":
        metadata = json.loads(fetch(f"https://pypi.org/pypi/{encoded}/json"))
        return {"latest": stable(v for v, files in metadata["releases"].items()
                                 if any(not f["yanked"] for f in files))}
    if kind == "go":
        module = re.sub("[A-Z]", lambda m: "!" + m[0].lower(), name)
        return {"latest": json.loads(fetch(f"https://proxy.golang.org/{module}/@latest"))["Version"]}
    if kind == "image":
        tag = urllib.parse.quote(name.split(":")[1], safe="")
        return {"latest": json.loads(fetch(f"https://hub.docker.com/v2/repositories/library/ubuntu/tags/{tag}"))["digest"]}
    if kind == "action":
        if not re.fullmatch(r"actions/[\w.-]+", name):
            raise ValueError("Unsupported action")
        versions = tags(name)
        latest = "v" + stable(versions)
        return {"latest": latest, "commit": versions[latest]}
    if name == "node":
        return {"latest": stable(x["version"] for x in json.loads(fetch("https://nodejs.org/dist/index.json")))}
    if name == "go":
        items = json.loads(fetch("https://go.dev/dl/?mode=json"))
        return {"latest": stable(x["version"][2:] for x in items if x["stable"])}
    if name == "zig":
        return {"latest": stable(json.loads(fetch("https://ziglang.org/download/index.json")))}
    if name == "cpython":
        page = fetch("https://www.python.org/downloads/", "text/html")
        return {"latest": stable(re.findall(r"Python (\d+\.\d+\.\d+)(?=<)", page))}
    if name in ("gcc", "make"):
        page = fetch(f"https://ftp.gnu.org/gnu/{name}/", "text/html")
        return {"latest": stable(re.findall(r'href="' + name + r'-(\d+\.\d+(?:\.\d+)?)(?:/|\.tar\.)', page))}
    versions = tags(REPOSITORIES[name])
    if name.startswith("live2d-"):
        latest = stable(v.replace("-r.", ".") for v in versions if re.fullmatch(r"\d+-r\.\d+", v))
        return {"latest": latest.replace(".", "-r.")}
    latest = stable(versions)
    if name == "protobuf-cpp":
        # C++ versions use an additional language-specific major prefix.
        latest = next(v for v in versions if v.lstrip("v") == latest)
    return {"latest": latest}


def lookup(item):
    for attempt in range(3):
        try:
            return query(*item)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
            if attempt == 2:
                return {"error": str(error)}
            time.sleep(1 + attempt)


if __name__ == "__main__":
    with ThreadPoolExecutor(max_workers=8) as workers:
        json.dump(list(workers.map(lookup, json.load(sys.stdin))), sys.stdout)
