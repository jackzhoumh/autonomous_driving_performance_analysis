"""Prepare locked npm, Python, toolchain and release inputs for a build."""

import argparse
import base64
from contextlib import nullcontext
import hashlib
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
import sysconfig
import tarfile
import tempfile
import zipfile

from input_cache import CACHE, ROOT, Input, checksum, legacy_vendor_name, locked, prepare, publish_file, source_archive


VENDOR = ROOT / 'third_party'
RECORD_SUPPORT = 'cyber-record'
LIVE2D_SOURCES = (
    'live2d-cubism-core',
    'live2d-cubism-web-framework',
)
NATIVE_SOURCES = {
    'zip': ('zlib', 'libzip'),
    'record': ('protobuf-cpp',),
    'proto': ('protocompile', 'protobuf-go', 'go-golang.org--x--sync'),
    'logging': ('glog',),
    'solver': ('qpoases',),
    'model': ('acados', 'acado', 'qpoases'),
}


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def npm_inputs(manifest):
    for package in manifest['npm']:
        algorithm, value = package['integrity'].split('-', 1)
        name = 'third_party/' + package['file']
        yield Input(name, base64.b64decode(value, validate=True).hex(), package.get('url'), algorithm,
                    legacy_name=legacy_vendor_name(name, package['version']))


def python_inputs(entries):
    for wheel in entries:
        name = 'third_party/' + wheel['file']
        yield Input(name, wheel['sha256'], wheel.get('url'),
                    legacy_name=legacy_vendor_name(name, wheel['version']))
        if wheel.get('licenseNotice'):
            name = 'third_party/' + wheel['licenseNotice']
            yield Input(name, wheel['licenseSha256'], wheel.get('licenseUrl'),
                        legacy_name=legacy_vendor_name(name, wheel['version']))


def platform_wheels(manifest, host):
    return manifest['wheels'] if host == 'linux-x64' else manifest['platforms'][host]


def pip_input():
    pin = read_json(VENDOR / 'pip/source.json')
    return Input('third_party/' + pin['distributions'][0], pin['wheelSha256'], pin['wheelUrl'])


def seed_inputs(platform):
    for record in platform.values():
        if isinstance(record, dict) and 'archive' in record:
            yield Input(record['archive'], record['sha256'], record.get('url'))


def native_signature():
    sources = [ROOT / file for file in (
        'package-lock.json', 'third_party/catalog.json', 'buildtools/prebuilt-inputs.json',
        'buildtools/prepare-build.mjs', 'buildtools/wasm-compiler.mjs', 'buildtools/wasm-tools.json', 'build/model.mjs',
        'build/build-solver.mjs', 'build/build-logging.mjs', 'build/build-native-codec.mjs', 'build/xz-decoder.mjs',
    )]
    for directory in ('analysis/mpc/native', 'analysis/mpc/models', 'conversion/native', 'logging/native', 'recording/native'):
        sources.extend(file for file in (ROOT / 'components' / directory).rglob('*')
                       if file.suffix in {'.c', '.cc', '.cpp', '.h', '.hpp', '.py', '.go', '.json', '.mod', '.sum'}
                       or file.name == 'CMakeLists.txt')
    keys = [(file.relative_to(ROOT).as_posix(), checksum(file)) for file in sorted(sources) if file.is_file()]
    return hashlib.sha256(json.dumps(keys).encode()).hexdigest()


def prebuilt_inputs(*, generated=False):
    files = read_json(ROOT / 'buildtools/prebuilt-inputs.json')
    receipt = CACHE / 'native-receipt.json'
    if generated and receipt.is_file():
        state = read_json(receipt)
        if state['inputs'] == native_signature():
            files.update({name: digest for name, digest in state['outputs'].items() if name in files})
    return [Input(name, digest) for name, digest in files.items()]


def distribution_inputs(metadata, npm, host=None):
    available = {item.name: item for item in npm}
    if metadata.get('overlayArchive'):
        name = 'third_party/' + metadata['overlayArchive']
        yield available[name]
    items = metadata.get('hostTools', {})
    if host:
        item = items.get(host)
        if item:
            name = 'third_party/' + item['localArchive']
            yield Input(name, item['sha256'], item.get('url'), executable=True,
                        legacy_name=legacy_vendor_name(name, metadata['version']))
    if metadata['kind'] != 'published-distribution':
        return
    if metadata.get('localArchive'):
        yield source_archive(metadata, metadata['version'])
        for item in items.values():
            name = 'third_party/' + item['localArchive']
            yield Input(name, item['sha256'], item.get('url'),
                        legacy_name=legacy_vendor_name(name, metadata['version']))
    else:
        for path in metadata.get('distributions', []):
            if path:
                name = 'third_party/' + path
                if name in available:
                    yield available[name]
                else:
                    raise ValueError(f'Unregistered published input: {name}')


def source_downloads(metadata):
    for record in (metadata, *metadata.get('submoduleSources', {}).values()):
        if record.get('downloadOnly'):
            yield source_archive(record, metadata['version'])


def restore_sources(versions, npm, offline):
    inputs = []
    optional_archives = []
    for version in versions:
        metadata = read_json(VENDOR / version / 'source.json')
        inputs.extend(distribution_inputs(metadata, npm))
        if not (VENDOR / version / 'src').is_dir():
            optional_archives.extend(source_downloads(metadata))
            if metadata.get('purpose') == 'platform-verification':
                optional_archives.append(source_archive(metadata, metadata['version']))
        elif metadata.get('sourceFormat') == 'source-rpm':
            optional_archives.extend(source_downloads(metadata))
    with locked('materialize-inputs'):
        prepare(inputs, offline=offline)
        prepare(optional_archives, offline=offline, allow_bundle_miss=True)

    def restore(version):
        subprocess.run([sys.executable, '-B', str(ROOT / 'tools/vendor/restore-source.py'),
                        '--offline', version], cwd=ROOT, check=True)

    with ThreadPoolExecutor(max_workers=4) as workers:
        list(workers.map(restore, versions))


def install_npm(node, host):
    system, architecture = host.split('-', 1)
    expected = read_json(ROOT / 'package-lock.json')['packages']
    installed = ROOT / 'node_modules/.package-lock.json'

    def supports(values, value):
        return not values or ('!' + value not in values and (value in values or all(v.startswith('!') for v in values)))

    with locked('npm-install'):
        actual = read_json(installed)['packages'] if installed.is_file() else {}
        compatible = [name for name, entry in expected.items() if name and 'integrity' in entry
                      and supports(entry.get('os'), system) and supports(entry.get('cpu'), architecture)]
        if compatible and all(actual.get(name, {}).get('integrity') == expected[name]['integrity']
                              and (ROOT / name / 'package.json').is_file() for name in compatible):
            return
        subprocess.run([sys.executable, '-B', 'buildtools/package_managers.py', 'npm', node,
                        'ci', '--offline', '--no-audit', '--no-fund', '--include=dev', '--include=optional',
                        '--cache', str(ROOT / '.npm-cache')], cwd=ROOT, check=True)


def unpack_tool(source, destination, required):
    with locked(str(destination)):
        if (destination / required).is_file():
            return
        destination.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=destination.parent) as directory:
            staging = Path(directory) / 'expanded'
            staging.mkdir()
            if zipfile.is_zipfile(source):
                with zipfile.ZipFile(source) as archive:
                    for name in archive.namelist():
                        (staging / name).resolve().relative_to(staging.resolve())
                    archive.extractall(staging)
            else:
                with tarfile.open(source) as archive:
                    archive.extractall(staging, filter='data')
            while not (staging / required).is_file():
                children = list(staging.iterdir())
                if len(children) != 1 or not children[0].is_dir():
                    raise ValueError(f'{source.name} does not contain {required}')
                staging = children[0]
            staging.rename(destination)


def export_bundle(items, destination):
    payloads = {item.name: item for item in items}
    for item in payloads.values():
        item.verify(item.destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as output:
        temporary = Path(output.name)
    try:
        with tarfile.open(temporary, 'w:gz', compresslevel=1) as archive:
            for name in sorted(payloads):
                archive.add(payloads[name].destination, arcname=name, recursive=False)
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    print(f'Wrote {len(payloads)} verified offline inputs to {destination}')


def platform_tools(seeds):
    linux = seeds['linux-x64']
    zig_version = 'zig'
    zig = read_json(VENDOR / zig_version / 'source.json')['validationSdks']['linux-x64']
    zig_input = Input(f"third_party/{zig_version}/{zig['archive']}", zig['sha256'], zig['url'])
    return zig_input, [
        *seed_inputs({'go': linux['go'], 'node': linux['node']}),
        *seed_inputs({'node': seeds['win32-x64']['node']}),
        zig_input,
    ]


def build_lz4(host, wheel, npm):
    # No cp315 wheels are published for this release. Prefer the verified
    # cross-built wheel in the bundle, then try the host SDK and check its hash.
    from lz4_wheel import build

    restore_sources(['python-lz4', 'liblz4'], npm, False)
    sdk = read_json(VENDOR / 'zig/source.json')['validationSdks'][host]
    archive = Input(sdk.get('cache', 'third_party/zig/' + sdk['archive']), sdk['sha256'], sdk['url'])
    with locked('materialize-inputs'):
        prepare([archive])
    directory = CACHE / 'sdk' / host / 'zig' / archive.digest
    binary = 'zig.exe' if host == 'win32-x64' else 'zig'
    unpack_tool(archive.destination, directory, binary)
    with tempfile.TemporaryDirectory() as work:
        result = build(host, directory / binary, Path(sysconfig.get_path('include')), Path(work))
        if checksum(result) != wheel.digest:
            raise ValueError(f'Host build differs from {wheel.name}. Use the verified offline bundle.')
        with locked('materialize-inputs'), result.open('rb') as stream:
            publish_file(stream, wheel.destination, wheel)


def prepare_profile(args):
    manifest = read_json(VENDOR / 'manifest.json')
    npm = list(npm_inputs(manifest))
    python = manifest['python']
    wheels = read_json(VENDOR / 'model-python.json')['platforms']
    seeds = read_json(ROOT / 'buildtools/seeds.json')['platforms']
    prebuilt = prebuilt_inputs(generated=args.profile == 'release')
    if args.profile == 'source':
        restore_sources(args.target, npm, args.offline)
        return
    if args.profile in {'bundle', 'offline'}:
        inputs = [*npm, pip_input()]
        inputs.extend(python_inputs(python['wheels']))
        for entries in [*python['platforms'].values(), *wheels.values()]:
            inputs.extend(python_inputs(entries))
        for platform in seeds.values():
            inputs.extend(seed_inputs(platform))
        # The model generator is a private build input, never a redistribution payload.
        tools = ROOT / 'buildtools/wasm-tools.json'
        if tools.is_file() and args.profile == 'bundle':
            for item in read_json(tools)['platforms'].values():
                archive = Input(item['file'], item['sha256'], item['url'])
                if archive.destination.is_file():
                    inputs.append(archive)
        if args.profile == 'bundle':
            downloads = [item for source in VENDOR.glob('*/source.json')
                         for metadata in [read_json(source)] if metadata.get('redistributable', True)
                         for item in source_downloads(metadata)]
            with locked('materialize-inputs'):
                prepare(downloads, offline=args.offline)
            inputs.extend(downloads)
            export_bundle([*inputs, *prebuilt], args.output or ROOT / 'out/vendor-inputs.tar.gz')
        else:
            with locked('materialize-inputs'):
                prepare([*inputs, *prebuilt], offline=True)
            restore_sources([RECORD_SUPPORT], npm, True)
        return

    inputs = []
    sources = []
    built = []
    if args.profile in {'python', 'platform', 'model'}:
        inputs.append(pip_input())
    if args.profile in {'npm', 'release'}:
        inputs.extend(npm)
    if args.profile == 'release':
        inputs.extend(prebuilt)
        built.extend(item.name for item in prebuilt)
        sources.append(RECORD_SUPPORT)
        if 'local-mascot' in args.target:
            # Only local mascot builds need these. Never download proprietary Core.
            core, framework = LIVE2D_SOURCES
            local_core = os.environ.get('LIVE2D_CORE_DIR')
            record = read_json(VENDOR / core / 'source.json')
            required = [(record['localArchive'], record['archiveSha256'])]
            if not local_core:
                required.extend((item['localArchive'], item['sha256'])
                                for item in record.get('hostTools', {}).values())
            for name, digest in required:
                local = Path(local_core) / Path(name).name if local_core else VENDOR / name
                if not local.is_file() or local.is_symlink() or checksum(local) != digest:
                    raise ValueError(f'Local Live2D input missing or mismatched: {name}. '
                                     'Set LIVE2D_CORE_DIR to your official SDK Core directory '
                                     'or run npm run build:no-mascot. See docs/features/mascot.md.')

            metadata = read_json(VENDOR / framework / 'source.json')
            archive = source_archive(metadata, metadata['version'])
            override = os.environ.get('LIVE2D_FRAMEWORK_ARCHIVE')
            local = Path(override) if override else VENDOR / metadata['localArchive']
            if override or local.exists():
                if local.is_symlink() or not local.is_file():
                    raise ValueError('LIVE2D_FRAMEWORK_ARCHIVE must be a regular file')
                with locked('materialize-inputs'):
                    with local.open('rb') as source:
                        publish_file(source, archive.destination, archive)
            # Reuse verified source trees and caches before contacting upstream.
            restore_sources([framework], npm, args.offline)
            if not local_core:
                restore_sources([core], npm, True)
    if args.profile in {'python', 'platform'}:
        packages = list(python_inputs(platform_wheels(python, args.host)))
        inputs.extend(packages)
        built.extend(item.name for item in packages if not item.url and
                     ('/cyber-record/' in item.name or '/python-lz4/' in item.name))
    if args.profile == 'platform':
        if args.host != 'linux-x64' or args.output is None:
            raise ValueError('Platform inputs require --host linux-x64 and --output <tool receipt>')
        zig, tools = platform_tools(seeds)
        inputs.extend(tools)
        sources.extend(('esbuild', 'typescript', 'qpoases'))
        catalog = read_json(VENDOR / 'catalog.json')['libraries']
        sources.extend(library['path'] for library in catalog if library.get('goModule'))
    if args.profile == 'model':
        inputs.extend(python_inputs(wheels[args.host]))
        inputs.extend(distribution_inputs(read_json(VENDOR / 'tera-renderer/source.json'), npm, args.host))
        sources.extend(NATIVE_SOURCES['model'])
    if args.profile == 'native':
        for target in args.target:
            sources.extend(NATIVE_SOURCES[target])
    if args.profile == 'seeds':
        if args.target == ['go']:
            inputs.extend(seed_inputs({'go': seeds[args.host]['go']}))
        else:
            inputs.extend(seed_inputs(seeds[args.host]))
    if args.profile == 'sdk':
        software = read_json(ROOT / 'buildtools/wasm-tools.json')
        for tool in args.target:
            if tool != software['version']:
                raise ValueError(f"Expected the locked Emscripten SDK {software['version']}")
            definition = software['platforms'][args.host]
            inputs.append(Input(definition['file'], definition['sha256'], definition['url'], size=definition.get('size')))

    with locked('materialize-inputs'):
        missing = prepare(inputs, offline=args.offline, locally_built=() if args.offline else built,
                          allow_bundle_miss=args.profile == 'platform')
    if sources:
        restore_sources(sources, npm, args.offline)
    if args.node and args.npm:
        install_npm(args.node, args.host)
    if args.profile == 'release' and missing:
        if not args.node:
            raise ValueError('Native release preparation requires a Node executable')
        subprocess.run([args.node, str(ROOT / 'buildtools/prepare-build.mjs'), 'native-release'], cwd=ROOT, check=True)
        outputs = {item.name: checksum(item.destination) for item in prebuilt}
        state = {'inputs': native_signature(), 'outputs': outputs}
        with tempfile.NamedTemporaryFile(mode='w', dir=CACHE, delete=False) as stream:
            json.dump(state, stream)
        os.replace(stream.name, CACHE / 'native-receipt.json')
    if args.profile == 'platform' or args.profile == 'seeds' and args.target == ['go']:
        record = seeds[args.host]['go']
        required = 'go/bin/go.exe' if args.host == 'win32-x64' else 'go/bin/go'
        directory = CACHE / 'go' / args.host / record['sha256']
        unpack_tool(ROOT / record['archive'], directory, required)
        if checksum(directory / required) != record['executableSha256']:
            raise ValueError('Go seed executable digest mismatch')
        if args.profile == 'platform':
            go_directory = directory / 'go'
            zig_directory = CACHE / 'sdk' / args.host / 'zig' / zig.digest
            unpack_tool(zig.destination, zig_directory, 'zig')
    if args.profile == 'sdk':
        for tool, item in zip(args.target, inputs, strict=True):
            unpack_tool(item.destination, CACHE / 'sdk' / args.host / tool / item.digest, 'emscripten/emcc.py')
    if args.profile in {'python', 'platform'} and missing:
        if args.offline:
            raise FileNotFoundError(f'Local wheel missing: {missing[0].name}')
        for item in missing:
            if '/python-lz4/' in item.name:
                build_lz4(args.host, item, npm)
    if args.profile in {'python', 'platform'} and any('/cyber-record/' in item.name for item in missing):
        record = next(item for item in python['wheels'] if item['name'] == 'cyber-record')
        restore_sources([str(Path(record['sourceDirectory']).parent)], npm, args.offline)
        from importlib.util import module_from_spec, spec_from_file_location

        spec = spec_from_file_location('refresh_vendor', ROOT / 'tools/vendor/refresh-vendor.py')
        refresh = module_from_spec(spec)
        spec.loader.exec_module(refresh)
        refresh.build_cyber_record(python, record)
    if args.profile == 'platform':
        paths = {'go': str(go_directory), 'zig': str(zig_directory)}
        args.output.write_text(json.dumps(paths) + '\n', encoding='utf-8')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('profile', choices=('npm', 'release', 'python', 'model', 'native', 'seeds', 'source', 'sdk',
                                            'bundle', 'offline', 'platform'))
    parser.add_argument('target', nargs='*')
    parser.add_argument('--host', default='linux-x64')
    parser.add_argument('--offline', action='store_true')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--node')
    parser.add_argument('--npm')
    args = parser.parse_args()
    with locked('native-release') if args.profile == 'release' else nullcontext():
        prepare_profile(args)


if __name__ == '__main__':
    main()
