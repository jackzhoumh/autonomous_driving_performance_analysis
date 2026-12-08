"""Reproduce the locked Vercel packages from archived GitHub source."""

import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile


def link_directory(source, destination, env):
    destination.parent.mkdir(parents=True, exist_ok=True)
    if os.name == "nt":
        script = "require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')"
        subprocess.run([env.get("ANALYSIS_NODE", "node"), "-e", script, str(source.resolve()),
                        str(destination)], env=env, check=True)
    else:
        destination.symlink_to(source.resolve(), target_is_directory=True)


def install_input(name, version, modules, vendor, env, manifest):
    """Restore the producer's pnpm paths, which appear in esbuild's output."""
    destination = modules / ".pnpm" / (name.replace("/", "+") + "@" +
                                       version) / "node_modules" / name
    destination.parent.mkdir(parents=True, exist_ok=True)
    if name == "@vercel/style-guide":
        source = vendor / name.lstrip("@").replace("/", "-") / "src"
        shutil.copytree(source, destination)
    else:
        package_id = name + "@" + version
        if env.get("ANALYSIS_FULL_SOURCE") == "1":
            inputs = json.loads(Path(env["ANALYSIS_NPM_ARTIFACTS"]).read_text())
            package = inputs[package_id]
            archive = Path(package["file"])
        else:
            package = next(p for p in manifest
                           if (p["name"], p["version"]) == (name, version))
            archive = vendor / package["file"]
        with archive.open("rb") as stream:
            integrity = "sha512-" + base64.b64encode(
                hashlib.file_digest(stream, "sha512").digest()).decode()
        if integrity != package["integrity"]:
            raise ValueError("Mismatched producer dependency " + package_id)
        unpacked = destination.parent / ".unpack"
        with tarfile.open(archive) as packed:
            packed.extractall(unpacked, filter="data")
        roots = list(unpacked.iterdir())
        if len(roots) != 1 or not roots[0].is_dir():
            raise ValueError("Unexpected package root for " + package_id)
        roots[0].rename(destination)
    identity = json.loads((destination / "package.json").read_text())
    if (identity["name"], identity["version"]) != (name, version):
        raise ValueError("Unexpected producer input " + name + "@" + version)
    link_directory(destination, modules / name, env)


def build_release(rule, package, source, work, env, vendor, typescript, esbuild_executable):
    """Compile in an isolated pnpm layout and return the resulting package root."""
    name = package["name"].split("/")[-1]
    folder = work / "packages" / name
    shutil.copytree(source, folder)
    archive = source.parent / rule["sourceArchive"]
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream,
                               "sha256").hexdigest() != rule["archiveSha256"]:
            raise ValueError("Vercel source archive digest mismatch")
    with tarfile.open(archive) as packed:
        (work / "tsconfig.base.json").write_bytes(
            packed.extractfile("upstream/tsconfig.base.json").read())
    if "patch" in rule:
        patch = source.parent / rule["patch"]
        if hashlib.sha256(
                patch.read_bytes()).hexdigest() != rule["patchSha256"]:
            raise ValueError("Historical release patch digest mismatch")
        subprocess.run(["git", "apply", "--no-index", "--",
                        str(patch)],
                       cwd=folder,
                       env=env,
                       check=True)
    manifest = json.loads((vendor / "manifest.json").read_text())["npm"]
    for dependency, version in rule["dependencies"].items():
        install_input(dependency, version, work / "node_modules", vendor, env,
                      manifest)
    tsc = [*typescript, "--noCheck", "--newLine", "lf", "-p", "tsconfig.json",
           "--module", "Node16", "--moduleResolution", "Node16", "--rootDir", "src"]
    esbuild = [
        esbuild_executable, "--platform=node", "--format=cjs",
        "--target=es2021"
    ]
    if name == "oidc":
        # packages/oidc/build.mjs generates this file using the release manifest.
        (folder /
         "src/version.ts").write_text("export const version = " +
                                      json.dumps(package["version"]) + ";\n")
    if name in ("oidc", "cli-exec"):
        if name == "cli-exec":
            esbuild.append("--sourcemap")
        tsc.extend(["--declaration", "--emitDeclarationOnly"])
        sources = sorted(
            path.relative_to(folder).as_posix()
            for path in (folder / "src").glob("*.ts"))
        esbuild.extend([*sources, "--outdir=dist"])
    else:
        esbuild.extend([
            "src/index.ts", "--bundle", "--minify-syntax",
            "--minify-whitespace", "--outfile=dist/index.js"
        ])
    for command in (tsc, esbuild):
        subprocess.run(command, cwd=folder, env=env, check=True)
    return folder
