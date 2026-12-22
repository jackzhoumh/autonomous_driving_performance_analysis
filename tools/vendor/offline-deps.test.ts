import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

test('npm lock validation checks portable archive paths before materialization', async t => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-npm-lock-'));
  t.after(() => fs.rm(workspace, {recursive: true, force: true}));
  const root = path.join(workspace, '本机或 CI checkout');
  for (const directory of ['tools/vendor', 'buildtools', 'third_party']) {
    await fs.mkdir(path.join(root, directory), {recursive: true});
  }
  const script = path.join(root, 'tools/vendor/offline-deps.mjs');
  await fs.copyFile(new URL('./offline-deps.mjs', import.meta.url), script);
  await fs.copyFile(new URL('../../buildtools/host.mjs', import.meta.url), path.join(root, 'buildtools/host.mjs'));

  const packageName = 'fixture-lib';
  const version = '1.2.3';
  const archive = `${packageName}/distfiles/${packageName}-${version}.tgz`;
  const integrity = 'sha512-' + createHash('sha512').update('fixture').digest('base64');
  const declarations = {dependencies: {[packageName]: version}};
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(declarations));

  async function validate({file = archive, resolved, lockedVersion = version, archiveIntegrity = integrity}:
    {file?: string; resolved?: string; lockedVersion?: string; archiveIntegrity?: string} = {}) {
    const manifest = {npm: [{name: packageName, version, file, integrity: archiveIntegrity}]};
    const lock = {packages: {
      '': {dependencies: {[packageName]: lockedVersion}},
      [`node_modules/${packageName}`]: {version, resolved: resolved ?? `file:third_party/${file}`, integrity},
    }};
    await fs.writeFile(path.join(root, 'third_party/manifest.json'), JSON.stringify(manifest));
    await fs.writeFile(path.join(root, 'package-lock.json'), JSON.stringify(lock));
    return spawnSync(process.execPath, [script, '--verify-npm-lock'], {cwd: workspace, encoding: 'utf8'});
  }

  const accepted = await validate();
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /Verified 1 npm archive/);

  const registry = await validate({resolved: `https://registry.npmjs.org/${packageName}/-/${packageName}-${version}.tgz`});
  assert.equal(registry.status, 1);
  assert.match(registry.stderr, /Archive manifest differs from package-lock for fixture-lib@1\.2\.3/);

  for (const file of [`/srv/${archive}`, `C:/deps/${archive}`, `fixture-lib/../${archive}`]) {
    const invalidPath = await validate({file});
    assert.equal(invalidPath.status, 1);
    assert.match(invalidPath.stderr, /Invalid relative npm archive path for fixture-lib@1\.2\.3/);
  }

  const differentDigest = 'sha512-' + createHash('sha512').update('different').digest('base64');
  const mismatch = await validate({archiveIntegrity: differentDigest});
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /Archive manifest differs from package-lock for fixture-lib@1\.2\.3/);

  const stale = await validate({lockedVersion: '1.2.2'});
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /package.json dependencies differ from the root package-lock entry/);
});
