import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

test('source verification detects changed bytes and missing directories', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'analysis-source-digest-'));
  const python = process.env.ANALYSIS_BOOTSTRAP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const script = fileURLToPath(new URL('../vendor/source_tree.py', import.meta.url));
  const check = (...args: string[]) => spawnSync(python, ['-B', script, ...args], {encoding: 'utf8'});
  try {
    const file = path.join(folder, 'source.js');
    await writeFile(file, 'export const offset = 0;\n');
    const first = check(folder);
    assert.equal(first.status, 0);
    const digest = first.stdout.trim();
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(check(folder, digest).status, 0);
    await writeFile(file, 'export const offset = 1;\n');
    assert.notEqual(check(folder, digest).status, 0);
    assert.notEqual(check(path.join(folder, 'missing'), digest).status, 0);
  } finally {
    await rm(folder, {recursive: true, force: true});
  }
});
