"""Verify and materialize dependency inputs outside the committed source tree."""

from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import hashlib
from http.client import HTTPException
import os
from pathlib import Path, PurePosixPath
import shutil
import tarfile
import tempfile
from urllib.error import HTTPError
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / 'out' / 'vendor-cache'


@contextmanager
def locked(name):
    lock = CACHE / 'locks' / (hashlib.sha256(name.encode()).hexdigest() + '.lock')
    lock.parent.mkdir(parents=True, exist_ok=True)
    with lock.open('a+b') as stream:
        if os.name == 'nt':
            import msvcrt
            import time

            stream.seek(0, os.SEEK_END)
            if not stream.tell():
                stream.write(b'0')
                stream.flush()
            stream.seek(0)
            while True:
                try:
                    msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError as error:
                    if getattr(error, 'winerror', None) != 33 and error.errno != 13:
                        raise
                    time.sleep(0.25)
        else:
            import fcntl

            fcntl.flock(stream, fcntl.LOCK_EX)
        try:
            yield
        finally:
            if os.name == 'nt':
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream, fcntl.LOCK_UN)


def checksum(filename, algorithm='sha256'):
    with filename.open('rb') as stream:
        return hashlib.file_digest(stream, algorithm).hexdigest()


@dataclass(frozen=True)
class Input:
    name: str
    digest: str
    url: str | None = None
    algorithm: str = 'sha256'
    executable: bool = False
    size: int | None = None
    network_first: bool = False
    legacy_name: str | None = None

    @property
    def destination(self):
        relative = PurePosixPath(self.name)
        if relative.is_absolute() or '..' in relative.parts or '\\' in self.name:
            raise ValueError(f'Invalid dependency path: {self.name}')
        destination = ROOT / relative
        destination.resolve().relative_to(ROOT)
        return destination

    @property
    def cached(self):
        if self.algorithm not in {'sha256', 'sha512'} or len(self.digest) != hashlib.new(self.algorithm).digest_size * 2:
            raise ValueError(f'Invalid dependency digest: {self.name}')
        if any(char not in '0123456789abcdef' for char in self.digest):
            raise ValueError(f'Invalid dependency digest: {self.name}')
        return CACHE / 'objects' / self.algorithm / self.digest

    def verify(self, path):
        if checksum(path, self.algorithm) != self.digest:
            raise ValueError(f'Dependency digest mismatch: {self.name} ({path})')


def legacy_vendor_name(name, version):
    root, library, member = name.split('/', 2)
    return f'{root}/{library}/{version}/{member}'


def source_archive(metadata, version):
    name = 'third_party/' + metadata['localArchive']
    legacy = legacy_vendor_name(name, version)
    download = metadata.get('downloadOnly', False)
    if download:
        name = 'out/vendor-cache/source-archives/' + metadata['localArchive']
    return Input(name, metadata.get('archiveSha256') or metadata['sha256'],
                 metadata.get('archiveUrl'), network_first=download,
                 legacy_name=legacy)


def publish_file(source, destination, item):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as output:
        temporary = Path(output.name)
        try:
            with output:
                shutil.copyfileobj(source, output)
            item.verify(temporary)
            temporary.chmod(0o755 if item.executable else 0o644)
            os.replace(temporary, destination)
        finally:
            temporary.unlink(missing_ok=True)


def fetch(item):
    if not item.url.startswith('https://'):
        raise ValueError(f'HTTPS required for dependency: {item.name}')

    def request(headers=None):
        request_headers = {'User-Agent': 'adpa-build-inputs/1', **(headers or {})}
        response = urlopen(Request(item.url, headers=request_headers), timeout=90)
        if not response.geturl().startswith('https://'):
            response.close()
            raise ValueError('HTTPS redirect required')
        return response

    if not item.size:
        for attempt in range(4):
            try:
                with request() as source:
                    publish_file(source, item.cached, item)
                return
            except HTTPError as error:
                if attempt == 3 or (error.code not in {408, 429} and error.code < 500):
                    raise
            except (OSError, HTTPException) as error:
                if attempt == 3:
                    raise error
        return

    # Large toolchain archives can be retried one verified byte range at a time.
    def segment(start):
        end = min(item.size, start + 8 * 1024 ** 2) - 1
        for attempt in range(3):
            try:
                with request({'Range': f'bytes={start}-{end}'}) as response:
                    if response.headers.get('Content-Range') != f'bytes {start}-{end}/{item.size}':
                        raise OSError('Unexpected dependency range response')
                    data = response.read(end - start + 2)
                    if len(data) != end - start + 1:
                        raise OSError('Incomplete dependency range')
                    return data
            except OSError:
                if attempt == 2:
                    raise

    item.cached.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=item.cached.parent, delete=False) as output:
        temporary = Path(output.name)
        try:
            with output, ThreadPoolExecutor(max_workers=4) as workers:
                step = 8 * 1024 ** 2
                for start in range(0, item.size, 4 * step):
                    for data in workers.map(segment, range(start, min(start + 4 * step, item.size), step)):
                        output.write(data)
            item.verify(temporary)
            os.replace(temporary, item.cached)
        finally:
            temporary.unlink(missing_ok=True)


def prepare(items, *, offline=False, locally_built=(), allow_bundle_miss=False):
    """Use verified local inputs, with network priority for download-only archives."""
    explicit_bundle = os.environ.get('ANALYSIS_DEPS_BUNDLE')
    bundle = Path(explicit_bundle or ROOT / 'out/vendor-inputs.tar.gz')
    missing = {}
    for item in items:
        if item.destination.is_file():
            item.verify(item.destination)
        elif item.cached.is_file():
            with item.cached.open('rb') as source:
                publish_file(source, item.destination, item)
        else:
            missing[item.name] = item
    if not missing:
        return []

    def download(item):
        fetch(item)
        with item.cached.open('rb') as source:
            publish_file(source, item.destination, item)

    network_errors = {}
    if not offline:
        for item in tuple(missing.values()):
            if not item.network_first:
                continue
            try:
                download(item)
            except (OSError, HTTPException) as error:
                network_errors[item.name] = error
            else:
                del missing[item.name]
    if not missing:
        return []

    if bundle.exists():
        legacy = {item.legacy_name: item for item in missing.values() if item.legacy_name}
        with tarfile.open(bundle, 'r|*') as archive:
            for member in archive:
                item = missing.get(member.name) or legacy.get(member.name)
                if item is None or item.name not in missing:
                    continue
                if not member.isfile():
                    raise ValueError(f'Invalid offline bundle entry: {item.name}')
                with archive.extractfile(member) as source:
                    try:
                        publish_file(source, item.cached, item)
                    except ValueError:
                        if member.name == item.name:
                            raise
                        continue
                with item.cached.open('rb') as source:
                    publish_file(source, item.destination, item)
                del missing[item.name]
        for name, error in network_errors.items():
            if name in missing:
                raise RuntimeError(f'Cannot retrieve locked dependency {name}: {error}') from error
        if missing and (offline or (explicit_bundle and not allow_bundle_miss)):
            raise FileNotFoundError(f'Offline bundle {bundle} lacks: {", ".join(sorted(missing))}')
    elif network_errors:
        name, error = next(iter(network_errors.items()))
        raise RuntimeError(f'Cannot retrieve locked dependency {name}: {error}') from error

    build = set(locally_built)
    unavailable = [name for name, item in missing.items() if name not in build and (offline or not item.url)]
    if unavailable:
        raise FileNotFoundError(f'Missing locked dependency inputs: {", ".join(sorted(unavailable))}')

    def retrieve(item):
        try:
            download(item)
        except (OSError, HTTPException, ValueError) as error:
            raise RuntimeError(f'Cannot retrieve locked dependency {item.name}: {error}') from error

    downloadable = [item for name, item in missing.items() if name not in build]
    if downloadable:
        print(f'Retrieving {len(downloadable)} locked dependency inputs', flush=True)
        with ThreadPoolExecutor(max_workers=8) as workers:
            pending = [workers.submit(retrieve, item) for item in downloadable]
            try:
                for task in pending:
                    task.result()
            except BaseException:
                for task in pending:
                    task.cancel()
                raise
    return [item for name, item in missing.items() if name in build]
