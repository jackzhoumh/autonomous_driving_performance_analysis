import {spawnSync} from 'node:child_process';
import {readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import semver from 'semver';
import {pythonCommand, root} from '../../buildtools/host.mjs';

const read = file => readFileSync(path.join(root, file), 'utf8');
const json = file => JSON.parse(read(file));
const source = key => json('third_party/' + key + '/source.json');

export function constraints(packages) {
  const parents = new Map();
  for (const [location, pkg] of Object.entries(packages)) {
    if (!location) continue;
    const parent = pkg.name ?? location.split('node_modules/').at(-1);
    for (const group of [pkg.dependencies, pkg.optionalDependencies, pkg.peerDependencies]) {
      for (const [name, range] of Object.entries(group ?? {})) {
        if (!parents.has(name)) parents.set(name, []);
        parents.get(name).push({parent, range});
      }
    }
  }
  return parents;
}

export function compareNpm(locked, versions, parents) {
  const satisfies = (version, {range}) => semver.satisfies(version, range);
  const allowed = versions.filter(v => parents.every(p => satisfies(v, p)));
  return {
    compatible: semver.maxSatisfying(allowed, '*'),
    outsideRange: parents.filter(p => !satisfies(locked, p)).map(p => p.parent + ' ' + p.range),
  };
}

function inventory() {
  const entries = [];
  const folders = new Set();
  function add(kind, name, locked, extra = {}) {
    entries.push({kind, name, locked, ...extra});
  }
  for (const pkg of json('third_party/manifest.json').npm) {
    folders.add(pkg.sourceDirectory.split('/')[0]);
    add('npm', pkg.name, pkg.version);
  }
  for (const lib of json('third_party/catalog.json').libraries) {
    const key = lib.path;
    if (folders.has(key)) continue;
    if (lib.goModule) add('go', lib.goModule, lib.version);
    else if (key === 'cyber-record') add('python', lib.name, lib.version, {pin: 'project patches'});
    else if (lib.builder === 'python-wheel') add('python', lib.name, lib.version);
    else if (lib.name.startsWith('@') || key === 'npm') add('npm', lib.name, lib.version);
    else if (lib.builder === 'source-rpm') add('native', key, lib.version, {pin: 'wheel provenance'});
    else if (['llvm-project', 'binaryen'].includes(key)) {
      const sdk = json('buildtools/wasm-tools.json');
      const revision = key === 'binaryen' ? sdk.binaryenRevision : sdk.llvmRevision;
      if (revision !== lib.version) throw Error('SDK revision mismatch for ' + key);
      add('native', key, lib.version, {pin: 'Emscripten ' + sdk.version});
    } else if (key === 'live2d-cubism-core') add('native', key, lib.version, {pin: 'local SDK'});
    else if (key === 'qpoases' || key === 'acado') add('native', key, lib.version, {pin: 'ACADO generator ABI'});
    else add('native', key, key === 'protobuf-cpp' ? source(key).revision : lib.version);
  }
  const abseil = source('protobuf-cpp').submoduleSources['third_party/abseil-cpp'];
  add('native', 'abseil-cpp', abseil.archiveUrl.split('/').at(-1));
  const actions = new Map();
  for (const name of readdirSync(path.join(root, '.github/workflows')).filter(n => /\.ya?ml$/.test(n))) {
    for (const [, repo, sha, tag] of read('.github/workflows/' + name).matchAll(
      /uses:\s+(actions\/[\w.-]+)@([a-f0-9]{40})\s*#\s*(v[\d.]+)/g)) {
      actions.set(repo + sha, {repo, sha, tag});
    }
  }
  for (const {repo, sha, tag} of actions.values()) add('action', repo, tag, {sha});
  const images = new Set();
  for (const file of ['.gitlab-ci.yml', 'testing/docker/Dockerfile', 'testing/docker/WindowsGuest.Dockerfile']) {
    const image = read(file).match(/ubuntu:[\d.]+@sha256:[a-f0-9]{64}/);
    if (!image) throw Error('Expected a pinned Ubuntu image in ' + file);
    images.add(image[0]);
  }
  for (const image of images) {
    const [name, digest] = image.split('@');
    add('image', name, digest);
  }
  return entries;
}

function run() {
  const packages = json('package-lock.json').packages;
  const parents = constraints(packages);
  const entries = inventory();
  const requests = entries.filter(e => !e.pin).map(e => [e.kind, e.name]);
  const result = spawnSync(pythonCommand, ['-B', 'tools/vendor/upstream_versions.py'], {
    cwd: root, input: JSON.stringify(requests), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    env: {...process.env, GIT_TERMINAL_PROMPT: '0'},
  });
  if (result.status !== 0) throw result.error ?? Error(result.stderr);
  const results = JSON.parse(result.stdout);
  if (results.length !== requests.length) throw Error('Incomplete registry response');
  for (const row of entries) {
    if (row.pin) {
      row.status = 'pinned';
      continue;
    }
    const {latest, versions, error, commit} = results.shift();
    row.latest = latest;
    if (error || !latest) {
      row.error = error ?? 'No version';
      row.status = 'unknown';
      process.exitCode = 1;
      continue;
    }
    if (versions) Object.assign(row, compareNpm(row.locked, versions, parents.get(row.name) ?? []));
    row.status = row.locked !== latest || (commit && row.sha !== commit) ? 'review' : 'current';
  }
  if (process.argv.includes('--json')) console.log(JSON.stringify(entries, null, 2));
  else {
    console.log('kind\tname\tlocked\tlatest\tcompatible\tstatus\tconstraints');
    for (const e of entries) console.log([e.kind, e.name, e.locked, e.latest ?? '-',
      e.compatible ?? '-', e.status, e.error ?? e.pin ?? e.outsideRange?.join(', ')].join('\t'));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run();
