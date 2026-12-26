import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {ITERATIONS} from '../components/security/format';
import {distReleaseFiles, productReleaseFilename, releaseFilename} from './paths';
import {readBuiltRelease, releaseDestinations} from './release-files';
// @ts-expect-error The publisher is a native Node ESM helper.
import {publishFiles} from './protect-build.mjs';

async function workspace(t: test.TestContext) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'adpa-release-files-')));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  return root;
}

function packet(mascot: boolean, passwordless: boolean) {
  const credential = {salt: '0'.repeat(64), verifier: '0'.repeat(128), ...(passwordless && {passwordless})};
  const section = {iv: '0'.repeat(24), rawBytes: 64, sealedBytes: 32, ciphertext: 'sample'};
  const release = {
    ...section, format: 2, iterations: ITERATIONS, id: '0'.repeat(32), wrappedKey: 'sample',
    credentials: {page: credential, settings: credential},
    ...(mascot && {mascot: {importOnly: true, models: {}, panel: section, runtime: section}}),
  };
  return '<script id="fixture" type="application/json">' + JSON.stringify({release}) + '</script>';
}

test('local and protected releases use one dist pair, only a public passwordless build publishes the root', async t => {
  const root = await workspace(t);
  const homepage = path.join(root, releaseFilename);
  const pair = [path.join(root, 'dist/index.html'), path.join(root, 'dist', productReleaseFilename)];
  assert.deepEqual(distReleaseFiles(root), pair);
  const original = packet(false, true);
  await fs.writeFile(homepage, original);
  for (const includeMascot of [true, false]) {
    for (const passwordless of [true, false]) {
      const targets = await releaseDestinations({includeMascot, passwordless}, root);
      assert.deepEqual(targets, !includeMascot && passwordless ? [homepage, ...pair] : pair);
      const html = packet(includeMascot, passwordless);
      await publishFiles(targets.map(file => [file, html]));
      const actual = await readBuiltRelease(undefined, root);
      assert.equal(actual.source, html);
      assert.equal(actual.release.mascot !== undefined, includeMascot);
      assert.equal(await fs.readFile(homepage, 'utf8'), original);
    }
  }
  assert.deepEqual((await fs.readdir(root)).sort(), ['dist', releaseFilename]);
  assert.deepEqual((await fs.readdir(path.join(root, 'dist'))).sort(), pair.map(file => path.basename(file)).sort());
});

test('copy verification rejects stale dist files and mismatched public homepages', async t => {
  const root = await workspace(t);
  const [index, named] = distReleaseFiles(root);
  const local = packet(true, true);
  const publicHtml = packet(false, true);
  await publishFiles([[index, local], [named, publicHtml]]);
  await assert.rejects(readBuiltRelease(undefined, root), /dist/);
  assert.equal((await readBuiltRelease(index, root)).source, local);
  await publishFiles([[index, publicHtml], [path.join(root, releaseFilename), local]]);
  await assert.rejects(readBuiltRelease(undefined, root), /index.html/);
});

test('custom fixtures stay isolated and Live2D cannot escape into public or Century outputs', async t => {
  const root = await workspace(t);
  const local = {includeMascot: true, passwordless: true};
  const custom = path.join(root, 'out/local-mascot/locked.html');
  assert.deepEqual(await releaseDestinations({...local, customOut: custom}, root), [custom]);
  assert.deepEqual(await releaseDestinations({...local, customOut: 'dist/index.html'}, root), distReleaseFiles(root));
  await assert.rejects(releaseDestinations({...local, syncCentury: true}, root), /Century/);
  for (const file of ['index.html', 'out/pages/index.html', '../external.html']) {
    await assert.rejects(releaseDestinations({...local, customOut: file}, root), /Live2D/);
  }
  await assert.rejects(releaseDestinations({includeMascot: false, passwordless: false, customOut: 'index.html'}, root),
    /passwords/);
  const linked = await workspace(t);
  await fs.symlink(root, path.join(linked, 'dist'), 'junction');
  await assert.rejects(releaseDestinations(local, linked), /symlink/);
});

test('a staging error leaves both previous distribution files intact', async t => {
  const root = await workspace(t);
  const [index, named] = distReleaseFiles(root);
  await publishFiles([[index, 'previous'], [named, 'previous']]);
  await assert.rejects(publishFiles([[index, 'new'], [named, 'new'], [path.join(index, 'invalid'), 'fixture']]));
  assert.equal(await fs.readFile(index, 'utf8'), 'previous');
  assert.equal(await fs.readFile(named, 'utf8'), 'previous');
  assert.equal((await fs.readdir(path.dirname(index))).length, 2);
});

test('failure replacing the second dist file rolls back the first replacement', async t => {
  const root = await workspace(t);
  const [index, named] = distReleaseFiles(root);
  await publishFiles([[index, 'original index'], [named, 'original named file']]);
  const rename = fs.rename;
  t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to === named && from.endsWith('.tmp')) throw Error('second replacement failed');
    return rename(from, to);
  });
  await assert.rejects(publishFiles([[index, 'new'], [named, 'new']]), /second replacement failed/);
  assert.equal(await fs.readFile(index, 'utf8'), 'original index');
  assert.equal(await fs.readFile(named, 'utf8'), 'original named file');
  assert.equal((await fs.readdir(path.dirname(index))).length, 2);
});
