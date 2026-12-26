import assert from 'node:assert/strict';
import test from 'node:test';
import {DEFAULT_MASCOT_CONFIG as defaults} from '../../../components/mascot/types';
import {firstFrameKey, firstFramesFor} from './first-frame';

test('first frames follow model content and preview settings, independent of the stage and rotation', () => {
  const model = {id: 'imported:mark', contentHash: 'first', importedAt: 10};
  const key = firstFrameKey(model, defaults);
  assert.equal(firstFrameKey({...model, importedAt: 20}, {
    ...defaults, activeModelId: 'imported:other', scale: 2, offsetX: -0.5,
    position: {...defaults.position, right: 100}, rotation: {...defaults.rotation, enabled: true},
    modelOverrides: {[model.id]: {durationMinutes: 5}, 'imported:other': {expression: 'happy'}},
  }), key);
  assert.notEqual(firstFrameKey({...model, contentHash: 'second'}, defaults), key);
  assert.notEqual(firstFrameKey({...model, id: 'imported:copy'}, defaults), key);
  assert.notEqual(firstFrameKey(model, {...defaults, breathEnabled: !defaults.breathEnabled}), key);
  for (const override of [{expression: 'happy'}, {idleMotionGroup: 'Dance'}]) {
    assert.notEqual(firstFrameKey(model, {...defaults, modelOverrides: {[model.id]: override}}), key);
  }
  const legacy = {id: model.id, importedAt: 10};
  assert.notEqual(firstFrameKey(legacy, defaults), firstFrameKey({...legacy, importedAt: 20}, defaults));
});

test('only eight recent first frames survive, scoped to the current settings grant', () => {
  const grant = new AbortController();
  const frames = firstFramesFor(grant.signal);
  const image = {native: {width: 2400, height: 3000}, png: new Blob(['frame'], {type: 'image/png'})};
  for (let i = 1; i <= 8; i++) frames.put(String(i), image);
  assert.equal(firstFramesFor(grant.signal).get('1'), image);
  frames.put('9', image);
  assert.equal(frames.get('1'), image);
  assert.equal(frames.get('2'), undefined);
  assert.equal(frames.get('9'), image);
  assert.equal(firstFramesFor(new AbortController().signal).get('9'), undefined);
  grant.abort();
  assert.equal(frames.get('9'), undefined);
  assert.throws(() => firstFramesFor(grant.signal), {name: 'AbortError'});
});
