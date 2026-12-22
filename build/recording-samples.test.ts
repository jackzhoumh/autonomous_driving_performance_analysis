import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {loadSamples} from './recording-samples';

test('paired samples use one stable ID for aliases and explicit paths', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sample-map-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'map.json');
  assert.equal(loadSamples(file).resolve('sample-a'), path.join(dir, 'samples', 'sample-a'));
  writeFileSync(file, JSON.stringify({'sample-b': 'paired/input', 'road-map': 'asset.bin'}));
  const samples = loadSamples(file);
  for (const suffix of ['.mcap', '.record', '.record.00001']) {
    const name = 'sample-b' + suffix;
    const actual = path.join(dir, 'paired', 'input' + suffix);
    assert.equal(samples.resolve(name), actual);
    assert.deepEqual(samples.input(actual), {name, file: actual});
    assert.deepEqual(samples.input(path.relative(dir, actual), dir), {name, file: actual});
  }
  assert.equal(samples.resolve('road-map'), path.join(dir, 'asset.bin'));
  assert.equal(samples.input('other.mcap', dir).name, 'external.mcap');
  assert.throws(() => samples.resolve('horizons'), /Configure horizons/);
  assert.throws(() => samples.resolve('../unsafe'), /anonymous/);
});

test('invalid and ambiguous local maps fail without echoing private inputs', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sample-map-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'map.json');
  for (const input of ['{', '[]', 'null', '{"sample-b":3}', '{"sample-a":" "}',
    '{"sample-a":"private.mcap"}', '{"sample-a":"private","sample-b":"./private"}']) {
    writeFileSync(file, input);
    assert.throws(() => loadSamples(file), (e: Error) => !e.message.includes('private'));
  }
});
