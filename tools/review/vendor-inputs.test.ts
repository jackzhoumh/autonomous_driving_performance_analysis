import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('locked inputs prefer the offline bundle and reuse their verified cache', () => {
  const script = String.raw`
import hashlib
import io
import os
from pathlib import Path
import sys
import tarfile
import tempfile

sys.path.insert(0, sys.argv[1])
import input_cache

def packed(file, name, data):
    with tarfile.open(file, 'w:gz') as output:
        headers = tarfile.TarInfo(name)
        headers.size = len(data)
        output.addfile(headers, io.BytesIO(data))

with tempfile.TemporaryDirectory() as work:
    input_cache.ROOT = Path(work)
    input_cache.CACHE = Path(work) / 'cache'
    bundle = Path(work) / 'inputs.tar.gz'
    os.environ['ANALYSIS_DEPS_BUNDLE'] = str(bundle)
    data = b'verified dependency'
    item = input_cache.Input('vendor/cached.tgz', hashlib.sha256(data).hexdigest(), 'https://example.invalid/package')
    def reject_network(*args, **kwargs):
        raise AssertionError('Unexpected network request')
    input_cache.urlopen = reject_network

    packed(bundle, item.name, b'bad data')
    try:
        input_cache.prepare([item])
    except ValueError as error:
        assert 'digest mismatch' in str(error)
    else:
        raise AssertionError('Accepted a corrupted offline bundle entry')
    assert not item.destination.exists() and not item.cached.exists()

    packed(bundle, item.name, data)
    input_cache.prepare([item])
    assert item.destination.read_bytes() == data
    assert item.cached.read_bytes() == data
    item.destination.unlink()
    bundle.unlink()
    input_cache.prepare([item])
    assert item.destination.read_bytes() == data

    ranged = input_cache.Input('sdk/compiler.tar.xz', item.digest, 'https://example.invalid/compiler', size=len(data))
    ranged.cached.unlink()
    class Response(io.BytesIO):
        headers = {'Content-Range': f'bytes 0-{len(data)-1}/{len(data)}'}
        def geturl(self):
            return ranged.url

    def serve_range(request, **kwargs):
        assert request.get_header('Range') == f'bytes=0-{len(data)-1}'
        return Response(data)

    input_cache.urlopen = serve_range
    input_cache.prepare([ranged])
    assert ranged.destination.read_bytes() == data

    platform_data = b'optional platform tool'
    tool = input_cache.Input('sdk/platform.tar.xz', hashlib.sha256(platform_data).hexdigest(),
                             'https://example.invalid/platform')
    packed(bundle, item.name, data)
    input_cache.urlopen = reject_network
    for options in ({}, {'offline': True, 'allow_bundle_miss': True}):
        try:
            input_cache.prepare([tool], **options)
        except FileNotFoundError as error:
            assert tool.name in str(error)
        else:
            raise AssertionError('A strict bundle lookup must report the missing platform tool')

    class PlatformResponse(io.BytesIO):
        def geturl(self):
            return tool.url

    def serve_platform(request, **kwargs):
        assert request.full_url == tool.url
        return PlatformResponse(platform_data)

    input_cache.urlopen = serve_platform
    input_cache.prepare([tool], allow_bundle_miss=True)
    assert tool.destination.read_bytes() == platform_data
    tool.destination.unlink()
    input_cache.urlopen = reject_network
    input_cache.prepare([tool], offline=True, allow_bundle_miss=True)
    assert tool.destination.read_bytes() == platform_data

    tool.destination.write_bytes(b'corrupted platform tool')
    try:
        input_cache.prepare([tool], allow_bundle_miss=True)
    except ValueError as error:
        assert tool.name in str(error) and 'digest mismatch' in str(error)
    else:
        raise AssertionError('Accepted a corrupted platform tool')

    remote_data = b'archive downloaded on demand'
    remote = input_cache.Input('out/vendor-cache/source-archives/lib/source.tar.gz',
        hashlib.sha256(remote_data).hexdigest(), 'https://example.invalid/source',
        network_first=True, legacy_name='third_party/lib/1.0/source.tar.gz')
    packed(bundle, remote.legacy_name, remote_data)
    requests = []

    class RemoteResponse(io.BytesIO):
        def geturl(self):
            return remote.url

    def serve_remote(request, **kwargs):
        requests.append(request.full_url)
        return RemoteResponse(remote_data)

    input_cache.urlopen = serve_remote
    input_cache.prepare([remote])
    assert requests == [remote.url]
    assert remote.destination.read_bytes() == remote_data
    for file in (remote.destination, remote.cached):
        file.unlink()
    input_cache.urlopen = reject_network
    input_cache.prepare([remote], offline=True)
    assert remote.destination.read_bytes() == remote_data

    for file in (remote.destination, remote.cached):
        file.unlink()
    from urllib.error import HTTPError
    def missing_remote(request, **kwargs):
        raise HTTPError(remote.url, 404, 'missing', {}, None)

    input_cache.urlopen = missing_remote
    input_cache.prepare([remote])
    assert remote.destination.read_bytes() == remote_data

    for file in (remote.destination, remote.cached):
        file.unlink()
    input_cache.urlopen = lambda *args, **kwargs: RemoteResponse(b'damaged')
    try:
        input_cache.prepare([remote])
    except ValueError as error:
        assert remote.name in str(error) and 'digest mismatch' in str(error)
    else:
        raise AssertionError('Accepted an invalid download for a locked source')
    assert not remote.destination.exists() and not remote.cached.exists()
`;
  const python = process.env.ANALYSIS_BOOTSTRAP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const result = spawnSync(python, ['-B', '-c', script, path.join(root, 'tools/vendor')], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
});
