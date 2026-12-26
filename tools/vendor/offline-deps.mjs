import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {host, pythonBin, pythonCommand, root, supportedHosts} from '../../buildtools/host.mjs';
const vendor = path.join(root, 'third_party');
const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));

async function checkFile(file, algorithm, encoding, expected, label) {
  const hash = createHash(algorithm);
  try { for await (const chunk of createReadStream(file)) hash.update(chunk); }
  catch (error) { throw new Error(`Missing ${label}: ${file}`, { cause: error }); }
  if (hash.digest(encoding) !== expected)
    throw new Error(`Integrity mismatch for ${label}: ${file}`);
}

function registerVersion(versions, name, version) {
  const prior = versions.get(name);
  assert(!prior || prior === version, `${name} resolves to both ${prior} and ${version}`);
  versions.set(name, version);
}

async function verifyCatalog() {
  const versions = new Map();
  const {libraries} = await readJson(path.join(vendor, 'catalog.json'));
  const paths = new Set();
  for (const library of libraries) {
    assert.match(library.path, /^[\w.-]+$/, 'The library directory must be directly in third_party');
    assert(!paths.has(library.path), 'Duplicate library directory: ' + library.path);
    paths.add(library.path);
    const local = path.join(vendor, library.path);
    const descriptor = await readJson(path.join(local, 'source.json'));
    assert.equal(descriptor.version, library.version, library.path);
    const name = library.path.startsWith('python-')
      ? 'python:' + library.name.toLowerCase().replace(/[-_.]+/g, '-')
      : library.goModule ?? library.name;
    registerVersion(versions, name, library.version);
    for (const [relative, sha] of Object.entries(descriptor.projectBuild?.compatFiles ?? {})) {
      await checkFile(path.join(local, relative), 'sha256', 'hex', sha, relative);
    }
    if (descriptor.vercelRelease) {
      const {sourceArchive, archiveSha256} = descriptor.vercelRelease;
      await checkFile(path.join(local, sourceArchive), 'sha256', 'hex', archiveSha256, sourceArchive);
    }
    for (const archive of [descriptor, ...Object.values(descriptor.submoduleSources ?? {})]) {
      if (!archive.downloadOnly) continue;
      const file = path.join(vendor, archive.localArchive);
      const info = await fs.stat(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (info && archive.redistributable === false) {
        // An existing local copy may be kept, but cannot enter the index.
        await checkFile(file, 'sha256', 'hex', archive.archiveSha256, archive.localArchive);
        const tracked = spawnSync('git', ['ls-files', '--', 'third_party/' + archive.localArchive],
            {cwd: root, encoding: 'utf8'});
        if (tracked.status === 0) assert(!tracked.stdout.trim(), 'Local-only source in index: ' + archive.localArchive);
      } else assert(!info, 'Download-only archive found under third_party: ' + archive.localArchive);
      assert.match(archive.archiveUrl, /^https:\/\//);
      assert.match(archive.archiveSha256 ?? archive.sha256, /^[0-9a-f]{64}$/);
    }
    for (const directory of [local, path.join(local, 'distfiles')]) {
      const entries = await fs.readdir(directory, {withFileTypes: true}).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return [];
      });
      for (const entry of entries) {
        if (!entry.isFile() || !/\.(?:tar|gz|bz2|xz|zst|zip|tgz|whl|rpm|7z)$/i.test(entry.name)) continue;
        const archive = path.join(directory, entry.name);
        assert((await fs.stat(archive)).size < 90 * 2 ** 20, 'Oversized third-party archive: ' + archive);
      }
    }
  }
}

async function verifyModelToolsAndCodecs() {
  const wheels = await readJson(path.join(vendor,'model-python.json'));
  const files = new Map();
  for (const platform of supportedHosts) {
    assert(wheels.platforms[platform]?.length,'Missing model generator wheels for '+platform);
    for (const pkg of wheels.platforms[platform]) files.set(pkg.file,pkg.sha256);
  }
  const pip = await readJson(path.join(vendor, 'pip/source.json'));
  files.set(pip.distributions[0], pip.wheelSha256);
  const manager = await readJson(path.join(vendor, 'npm/source.json'));
  assert.equal((await readJson(path.join(root, 'package.json'))).packageManager, 'npm@' + manager.version);
  for (const record of ['acados','acado','libzip','npm','pip','liblz4','python-lz4',
    'zlib','protobuf-cpp','protocompile','protobuf-go','go-golang.org--x--sync']) {
    const source = await readJson(path.join(vendor,record,'source.json'));
    files.set(source.localArchive,source.archiveSha256);
    for (const part of [...Object.values(source.submoduleSources ?? {}),...Object.values(source.hostTools ?? {})]) {
      files.set(part.localArchive,part.sha256);
    }
  }
  for (const [name,sha] of files) await checkFile(path.join(vendor,name),'sha256','hex',sha,name);
  for (const [component,codec,bridge] of [['recording','record','cyber/record_codec.cc'],
    ['recording','proto','proto/main.go'],['conversion','zip','zip_bridge.c']]) {
    const base = path.join(root,'components',component);
    const proof = await readJson(path.join(base,'prebuilt',codec+'-provenance.json'));
    await checkFile(path.join(base,'native',bridge),'sha256','hex',proof.inputs.bridge,bridge);
    if (codec === 'record') {
      await checkFile(path.join(base, 'native/cyber/CMakeLists.txt'), 'sha256', 'hex', proof.inputs.cmake, 'record codec CMake');
    }
    for (const [name,sha] of Object.entries(proof.hashes)) {
      await checkFile(path.join(base,'prebuilt',name),'sha256','hex',sha,name);
    }
  }
}

async function verifyNpmLock(npm) {
  const [project, lock] = await Promise.all([
    readJson(path.join(root, 'package.json')),
    readJson(path.join(root, 'package-lock.json')),
  ]);
  const lockedProject = lock.packages[''];
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.deepEqual(lockedProject[group] ?? {}, project[group] ?? {},
      `package.json ${group} differ from the root package-lock entry`);
  }
  const pending = new Map(npm.map(pkg => {
    const label = `${pkg.name}@${pkg.version}`;
    assert(/^[\w.+@-]+(?:\/[\w.+@-]+)+$/.test(pkg.file) && !pkg.file.split('/').some(
      part => part === '.' || part === '..'), `Invalid relative npm archive path for ${label}`);
    assert.match(pkg.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, `Invalid npm archive integrity for ${label}`);
    return [`file:third_party/${pkg.file}`, pkg];
  }));
  const locked = new Set();
  const versions = new Map();
  for (const [location, pkg] of Object.entries(lock.packages)) {
    if (!location) continue;
    const name = pkg.name ?? location.split('node_modules/').at(-1);
    registerVersion(versions, name, pkg.version);
    const record = pending.get(pkg.resolved);
    assert(record && record.name === name && record.version === pkg.version && record.integrity === pkg.integrity,
      `Archive manifest differs from package-lock for ${name}@${pkg.version}. Use the matching file:third_party/ archive and SHA-512.`);
    locked.add(pkg.resolved);
  }
  assert.equal(locked.size, npm.length, 'Unexpected or duplicate npm archive in manifest');
}

async function verify() {
  const {npm, python} = await readJson(path.join(vendor, 'manifest.json'));
  await verifyNpmLock(npm);
  await verifyCatalog();
  for (const pkg of npm) {
    await checkFile(path.join(vendor, pkg.file), 'sha512', 'base64', pkg.integrity.slice(7), `${pkg.name}@${pkg.version}`);
    const source = await readJson(path.join(vendor,path.dirname(pkg.sourceDirectory),'source.json'));
    if (source.revisionEvidence && source.localArchive) {
      assert.equal(source.revision,pkg.revision,'Source revision differs for '+pkg.name);
      await checkFile(path.join(vendor,source.localArchive),'sha256','hex',source.archiveSha256,source.localArchive);
    }
  }
  const glog = await readJson(path.join(root, 'components/logging/prebuilt/provenance.json'));
  for (const [file, digest] of Object.entries(glog.hashes)) await checkFile(path.join(root, file), 'sha256', 'hex', digest, file);
  const folder = vendor;
  const pythonVersions = new Map();
  const model = await readJson(path.join(vendor, 'model-python.json'));
  for (const platform of supportedHosts) {
    const wheels = platform === 'linux-x64' ? python.wheels : python.platforms?.[platform];
    assert(wheels?.length, 'Missing Python wheel matrix for ' + platform);
    const requirements = [];
    for (const pkg of [...wheels, ...model.platforms[platform]]) {
      registerVersion(pythonVersions, pkg.name.toLowerCase().replace(/[-_.]+/g, '-'), pkg.version);
    }
    for (const pkg of wheels) {
      await checkFile(path.join(folder, pkg.file), 'sha256', 'hex', pkg.sha256, pkg.name + '==' + pkg.version);
      if (pkg.licenseNotice) await checkFile(path.join(folder, pkg.licenseNotice), 'sha256', 'hex', pkg.licenseSha256, pkg.name + ' license');
      if (pkg.group === 'test') requirements.push(pkg.name + '==' + pkg.version + ' --hash=sha256:' + pkg.sha256);
    }
    assert.equal((await fs.readFile(path.join(folder, requirementFile(platform)), 'utf8')).trim(),
      requirements.join('\n'), 'Python requirements mismatch for ' + platform);
  }
  for (const [file, hash] of Object.entries(python.sourceFiles))
    await checkFile(path.join(folder, python.wheels.find(p => p.name === 'cyber-record').sourceDirectory, file), 'sha256', 'hex', hash, 'cyber-record/' + file);
  await verifyModelToolsAndCodecs();
  console.log(`Verified ${npm.length} npm archives, Python test and model wheels for three hosts, solver SDK archives, native codecs, the patched cyber-record source and Google glog.`);
}

function run(command, args, env) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.signal ?? result.status})`);
}

function requirementFile(platform) {
  return platform === 'linux-x64' ? 'requirements.lock' : 'requirements-' + platform + '.lock';
}

async function install({installNpm = true} = {}) {
  const env = { ...process.env, PYTHONNOUSERSITE: '1', PIP_CONFIG_FILE: os.devNull, PIP_NO_INDEX: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1' };
  delete env.PYTHONPATH;
  assert(supportedHosts.includes(host), 'Unsupported offline platform: ' + host);
  const pythonVersion = (await readJson(path.join(vendor, 'model-python.json'))).python;
  run(pythonCommand, ['-c', 'import sys; assert sys.implementation.name == "cpython" and sys.version_info[:2] == tuple(map(int, sys.argv[1].split(".")))', pythonVersion], env);
  if (installNpm) {
    const cache = await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-npm-cache-'));
    try {
      const args = ['ci', '--offline', '--no-audit', '--no-fund', '--include=dev', '--include=optional', '--cache', cache];
      run(pythonCommand, ['-B', 'buildtools/package_managers.py', 'npm', process.execPath, ...args], env);
    } finally { await fs.rm(cache, { recursive: true, force: true }); }
  }
  run(pythonCommand, ['-m', 'venv', '.venv'], env);
  const python = pythonBin('python');
  run(pythonCommand, ['-B', 'buildtools/package_managers.py', 'pip', python], env);
  const manifest = await readJson(path.join(vendor, 'manifest.json'));
  const hostWheels = host === 'linux-x64' ? manifest.python.wheels : manifest.python.platforms[host];
  const wheelPaths = [...new Set(hostWheels.map(p => path.dirname(path.join(vendor, p.file))))].flatMap(dir => ['--find-links', dir]);
  run(python, ['-m', 'pip', '--isolated', 'install', '--no-index', '--no-cache-dir', '--force-reinstall',
    '--only-binary=:all:', '--require-hashes', ...wheelPaths, '-r', path.join(vendor, requirementFile(host))], env);
  run(python, ['-m', 'pip', '--isolated', 'check'], env);
}

const args = process.argv.slice(2);
if (args[0] === '--bundle') {
  run(pythonCommand, ['-B', 'tools/vendor/build-inputs.py', 'bundle', ...args.slice(1)], process.env);
} else if (args.length === 1 && args[0] === '--python-only') {
  await install({installNpm: false});
} else if (args.length === 1 && args[0] === '--verify-npm-lock') {
  const {npm} = await readJson(path.join(vendor, 'manifest.json'));
  await verifyNpmLock(npm);
  console.log(`Verified ${npm.length} npm archive paths and integrity entries in package-lock.`);
} else {
  if (args.length && (args.length !== 1 || args[0] !== '--verify')) {
    throw new Error('Usage: offline-deps.mjs [--verify | --verify-npm-lock | --bundle [--output PATH] | --python-only]');
  }
  if (!args.length) run(pythonCommand, ['-B','tools/vendor/build-inputs.py','offline'], process.env);
  await verify();
  if (!args.length) await install();
}
