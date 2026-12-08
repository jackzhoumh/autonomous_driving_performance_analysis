"""Content identity of an expanded source directory. Links are hashed as links."""
import hashlib
import os
from pathlib import Path


def tree_digest(directory: Path, *, excludes=()) -> str:
    if not directory.is_dir():
        raise FileNotFoundError(directory)
    tree = hashlib.sha256()
    excluded = set(excludes)
    def fail(error):
        raise error

    for parent, dirs, files in os.walk(directory, onerror=fail, followlinks=False):
        folder = Path(parent)
        dirs[:] = sorted(name for name in dirs if (folder / name).relative_to(directory).as_posix() not in excluded)
        links = [name for name in dirs if (folder / name).is_symlink()]
        for name in sorted(files + links):
            file = folder / name
            path = file.relative_to(directory).as_posix()
            if path in excluded:
                continue
            relative = path.encode()
            if file.is_symlink():
                kind = b"L"
                contents = hashlib.sha256(os.fsencode(os.readlink(file))).digest()
            else:
                kind = b"F"
                with file.open("rb") as stream:
                    contents = hashlib.file_digest(stream, "sha256").digest()
            tree.update(kind + len(relative).to_bytes(4, "big") + relative + contents)
    return tree.hexdigest()


if __name__ == "__main__":
    import sys
    actual = tree_digest(Path(sys.argv[1]))
    if len(sys.argv) > 2 and actual != sys.argv[2]:
        raise SystemExit("Source tree digest mismatch")
    print(actual)
