import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const requirePackage = createRequire(import.meta.url);

test('vendor audit distinguishes upstream versions from intersecting parent ranges', async () => {
  const {constraints, compareNpm} = await import(new URL('./outdated.mjs', import.meta.url).href);
  const parents = constraints({
    '': {dependencies: {lib: '1.0.0'}},
    'node_modules/a': {dependencies: {lib: '^1.1.0'}},
    'node_modules/b': {peerDependencies: {lib: '<2.0.0'}},
    'node_modules/c': {optionalDependencies: {lib: '>=1.0.0'}},
  }).get('lib');
  const versions = ['1.0.0', '1.2.0', '2.0.0'];
  assert.deepEqual(compareNpm('2.0.0', versions, parents), {
    compatible: '1.2.0', outsideRange: ['a ^1.1.0', 'b <2.0.0'],
  });
  assert.equal(compareNpm('2.0.0', versions, [...parents, {parent: 'd', range: '^2.0.0'}]).compatible, null);
  assert.equal(compareNpm('2.0.0', versions, []).compatible, '2.0.0');
});

test('obfuscator can create and release multiple containers and emit source maps', () => {
  const obfuscator = requirePackage('javascript-obfuscator');
  for (const seed of [1, 2]) {
    const result = obfuscator.obfuscate('const answer = 42; console.log(answer);', {seed, sourceMap: true});
    assert(result.getObfuscatedCode().length > 0);
    assert.equal(JSON.parse(result.getSourceMap()).version, 3);
  }
});

test('CLI wrapper forwards arguments and cancellation to execa', {skip: process.platform === 'win32'}, async t => {
  const {execVercelCli, clearVercelCliLookupCache} = requirePackage('@vercel/cli-exec');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cli fixture '));
  t.after(async () => {
    clearVercelCliLookupCache();
    await rm(directory, {recursive: true, force: true});
  });
  await writeFile(path.join(directory, 'vercel'), '#!/bin/sh\nprintf "%s" "$1"\n', {mode: 0o755});
  const options = {cwd: directory, env: {PATH: directory}, timeout: 5000};
  const result = await execVercelCli(['two words'], options);
  assert.equal(result.stdout, 'two words');
  assert.equal(result.invocation.command, path.join(directory, 'vercel'));
  await assert.rejects(execVercelCli(['canceled'], {...options, signal: AbortSignal.abort()}),
      {code: 'VERCEL_CLI_CANCELED'});
});
