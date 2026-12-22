"""Measure authored analyzer code at two source roots with one formatter and clone rule."""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import subprocess

CODE = {".ts", ".tsx", ".jsx", ".js", ".mjs", ".cjs", ".cpp", ".hpp", ".c", ".h"}
TOKEN = re.compile(r"""//[^\n]*|/\*[\s\S]*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\w+|[^\s]""")


def source_files(base):
    layout = ("apps", "packages", "native") if (base / "apps/web").is_dir() else ("analyzer", "base", "components", "ui")
    for directory in layout:
        for file in sorted((base / directory).rglob("*")):
            parts = file.relative_to(base).parts
            if (file.is_file() and file.suffix in CODE | {".css", ".html", ".json"} and
                not {"test", "prebuilt", "generated", "acado", "wasm"}.intersection(parts) and
                not file.name.endswith(".test.ts") and file.name not in ("catalog.json", "legacy-control-catalog.json")):
                yield file


def count_lines(contents):
    return sum(bool(line.strip()) and not line.lstrip().startswith(("//", "/*", "*", "<!--"))
               for line in contents.splitlines())


def measure_file(file):
    contents = file.read_text()
    if file.suffix not in CODE:
        return count_lines(contents), count_lines(contents), []
    name = "code.js" if file.suffix in (".mjs", ".cjs") else file.name
    formatted = subprocess.check_output(["clang-format", "--style=Google", "--assume-filename=" + name],
                                        input=contents, text=True)
    tokens = [m[0] for m in TOKEN.finditer(contents) if not m[0].startswith(("//", "/*"))]
    return count_lines(contents), count_lines(formatted), tokens


def measure(base):
    files = list(source_files(base))
    with ThreadPoolExecutor(max_workers=4) as executor:
        rows = list(executor.map(measure_file, files))
    windows = defaultdict(list)
    width = 60
    for index, (_, _, tokens) in enumerate(rows):
        for start in range(len(tokens) - width + 1):
            signature = hashlib.blake2b("\x00".join(tokens[start:start + width]).encode(), digest_size=16).digest()
            windows[signature].append((index, start))
    ranges = defaultdict(list)
    for positions in windows.values():
        if len(positions) > 1:
            for file, start in positions:
                ranges[file].append((start, start + width))
    blocks = covered = 0
    for spans in ranges.values():
        end = -1
        for start, stop in sorted(spans):
            if start > end:
                blocks += 1
            covered += max(0, stop - max(start, end))
            end = max(end, stop)
    return {"files": len(rows), "physicalEffectiveLines": sum(x for x, _, _ in rows),
            "normalizedEffectiveLines": sum(x for _, x, _ in rows),
            "duplicateRegions": blocks, "coveredTokens": covered}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("baseline", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = {"formatter": subprocess.check_output(["clang-format", "--version"], text=True).strip(),
              "coverage": "Authored product code, markup, styles and authored JSON. Generated/native prebuilt files, tests and build tools are separate.",
              "duplicates": "Runs of 60 identical non-comment code tokens; overlapping or adjacent occurrences in each file count as one region.",
              "before": measure(args.baseline), "after": measure(Path(__file__).resolve().parents[2])}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
