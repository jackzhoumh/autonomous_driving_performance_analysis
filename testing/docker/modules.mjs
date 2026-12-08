/** Build every registered application module and entry and verify its receipt. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const project = pathToFileURL(path.resolve('.') + path.sep);
const {compileTarget, targets} = await import(new URL('build/targets.mjs', project));
const {host, outputRoot} = await import(new URL('buildtools/host.mjs', project));
const records = [];
for (const [id, target] of await targets()) {
  if (target.kind !== 'module' && target.kind !== 'entry') continue;
  await compileTarget(id, target);
  const folder = path.join(outputRoot, 'targets', id);
  const receipt = JSON.parse(await fs.readFile(path.join(folder, 'current.json'), 'utf8'));
  assert.equal(receipt.id, id);
  assert.equal(receipt.host, host);
  for (const [file, expected] of Object.entries(receipt.outputs)) {
    const content = await fs.readFile(path.join(folder, receipt.directory, file));
    assert.equal(createHash('sha256').update(content).digest('hex'), expected, id + '/' + file);
  }
  records.push({id, receipt: receipt.directory, outputs: Object.keys(receipt.outputs).length});
}
assert.ok(records.length > 0);
await fs.writeFile(process.argv[2], JSON.stringify({host, records}, null, 2) + '\n');
