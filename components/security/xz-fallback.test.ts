import assert from 'node:assert/strict';
import test from 'node:test';
import {expand} from './xz';
// @ts-expect-error The XZ packer is native Node ESM.
import {compressXz} from '../../build/release-compression.mjs';

test('a rejected WASM probe selects JavaScript once and checks each real XZ section', async t => {
  const instantiate = t.mock.method(WebAssembly, 'instantiate', async () => {
    throw new Error('WASM unavailable');
  });
  const original = new TextEncoder().encode('offline 本地'.repeat(16000));
  const packed: Uint8Array<ArrayBuffer> = await compressXz(original);
  assert.deepEqual(await expand(packed, original.length), original);
  const corrupt = Uint8Array.from(packed);
  corrupt[corrupt.length - 16] ^= 1;
  await assert.rejects(expand(corrupt, original.length));
  await assert.rejects(expand(packed, original.length - 1));
  await assert.rejects(expand(packed, original.length + 1));
  await assert.rejects(expand(packed.subarray(0, -4), original.length));
  assert.deepEqual(await expand(packed, original.length), original);
  assert.equal(instantiate.mock.callCount(), 1);
});
