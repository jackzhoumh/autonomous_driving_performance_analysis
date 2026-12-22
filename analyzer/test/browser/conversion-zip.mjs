import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectDir } from '../../../build/paths.ts';

/** Inspect the actual browser download using Python's independent ZIP reader. */
export async function downloadConversionZip(page, expectedPaths, { extractTo, keyboard = false } = {}) {
  const button = page.locator('#conversionZip');
  assert.equal(await button.count(), 1);
  const pending = page.waitForEvent('download', { timeout: 600000 });
  if (keyboard) await button.press('Enter'); else await button.click();
  const download = await pending;
  const name = expectedPaths.length === 1 ? path.posix.basename(expectedPaths[0]) + '.zip' : 'conversion-results.zip';
  assert.equal(download.suggestedFilename(), name);
  assert.equal(await download.failure(), null);
  const args = [path.join(projectDir, 'analyzer/test/integration/verify-conversion.py'), '--zip', await download.path()];
  if (extractTo) args.push(extractTo);
  const check = spawnSync('python3', args, { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  const result = JSON.parse(check.stdout);
  assert.deepEqual(result.entries.map(entry => entry.path), expectedPaths);
  assert(result.entries.every(entry => entry.method === 8), 'every result uses DEFLATE');
  return { name, ...result };
}
