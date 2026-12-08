import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {kdocsCspComment, maskedShellAnchor, readShellAnchor} from '../components/security/release-shell';
// @ts-expect-error The release builder runs as native Node ESM.
import {sealReleaseShells, verifyReleaseShells} from './release-shell.mjs';

const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'">`;
const root = '<html lang="zh-CN"><head><meta charset="utf-8">' + policy +
    '<meta name="release-sha512" content="' + maskedShellAnchor + '"><title>试验</title></head>' +
    '<body><p>offline</p></body></html>';
const hash = (source: string) => createHash('sha512').update(source).digest('hex');

test('each build binds independent full, Feishu and KDocs digests to its own body', () => {
  const html = sealReleaseShells('<!doctype html>' + root);
  const refs = verifyReleaseShells(html);
  assert.equal(refs.full, hash(root));
  assert.equal(refs.kdocs, hash(root.replace(policy, '<!--' + kdocsCspComment + '-->')));
  assert.equal(new Set(Object.values(refs)).size, 3);
  const next = sealReleaseShells('<!doctype html>' + root.replace('offline', 'changed'));
  const updated = verifyReleaseShells(next);
  for (const shell of ['full', 'feishu', 'kdocs']) {
    assert.notEqual(updated[shell], refs[shell]);
    assert.throws(() => verifyReleaseShells(next.replace(updated[shell], refs[shell])));
  }
  assert.throws(() => verifyReleaseShells(html.replace('offline', 'changed')));
  assert.throws(() => sealReleaseShells('<!doctype html>' + root.replace(policy, '')));
  assert.equal(readShellAnchor('v3:' + [refs.full, refs.full, refs.kdocs].join(':')), undefined);
  assert.equal(readShellAnchor(maskedShellAnchor), undefined);
});
