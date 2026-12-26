import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canvasLimits, canvasPixels, chooseCanvasPreset, editCanvas, limitedAspect, normalizeCanvas,
  presetCanvas, scaleCanvas, setCanvasLock, withModelCanvas, type ModelCanvas,
} from './canvas-size';
import {activeCanvas, DEFAULT_MASCOT_CONFIG, normalizeMascotConfig, selectMascot, withCanvas} from './types';

function native(width: number, height: number): ModelCanvas {
  return {width, height, digest: 'a'.repeat(64)};
}

test('model presets fit the original landscape, square and portrait canvas and respect minimum dimensions', () => {
  for (const [width, height, w, h] of [
    [2400, 3000, 240, 300], [2400, 4500, 160, 300], [2976, 4175, 214, 300],
    [4500, 3000, 240, 160], [1200, 1200, 240, 240],
  ]) {
    const result = presetCanvas('medium', native(width, height));
    assert.deepEqual(canvasPixels(result), {width: w, height: h});
    assert.equal(result.locked, true);
    assert.equal(result.tenths, 10);
    assert.equal(result.aspect, width / height);
  }
  assert.deepEqual(presetCanvas('small', native(3, 2)).base, {width: 210, height: 140});
  assert.deepEqual(presetCanvas('large', native(4, 5)).base, {width: 320, height: 400});
  for (const [x, y, width, height] of [[1, 100, 120, 800], [100, 1, 640, 140]]) {
    const settings = presetCanvas('medium', native(x, y));
    assert(limitedAspect(settings.native));
    assert.deepEqual(canvasPixels(settings), {width, height});
    assert.deepEqual(canvasLimits(settings), {min: 10, max: 10});
  }
});

test('canvas zoom uses integer tenths from one base, independent of the lock and the model zoom', () => {
  const original = presetCanvas();
  assert.deepEqual(canvasLimits(original), {min: 5, max: 26});
  for (const [tenths, width, height] of [[1, 120, 150], [9, 216, 270], [11, 264, 330], [26, 624, 780], [27, 624, 780]]) {
    assert.deepEqual(canvasPixels(scaleCanvas(original, tenths)), {width, height});
  }
  let current = presetCanvas('medium', native(2976, 4175));
  for (let i = 0; i < 100; i++) {
    current = scaleCanvas(current, 11);
    current = scaleCanvas(current, 10);
  }
  assert.deepEqual(canvasPixels(current), {width: 214, height: 300});
  assert.equal(editCanvas(current, 'width', 300).base.height, 421);
  const wide = editCanvas(setCanvasLock(original, false), 'width', 400);
  assert.deepEqual(canvasPixels(scaleCanvas(wide, 12)), {width: 480, height: 360});
  const locked = setCanvasLock(wide, true);
  assert.deepEqual(editCanvas(locked, 'height', 330).base, {width: 440, height: 330});
  assert.deepEqual(editCanvas(locked, 'height', 800).base, {width: 640, height: 480});
  assert.deepEqual(editCanvas(locked, 'width', 120).base, {width: 187, height: 140});
  const custom = chooseCanvasPreset(scaleCanvas(original, 11), 'custom');
  assert.deepEqual(custom.base, {width: 264, height: 330});
  assert.equal(custom.tenths, 10);
  assert.equal(editCanvas(scaleCanvas(custom, 12), 'height', 250).tenths, 10);
  assert.equal(editCanvas(original, 'width', NaN), original);
});

test('canvas preferences survive switching characters and preserve legacy dimensions and other overrides', () => {
  const legacy = normalizeMascotConfig({activeModelId: 'imported:a', width: 317, height: 280, scale: 1.3,
    modelOverrides: {'imported:a': {expression: 'Smile', idleMotionGroup: 'Idle', scale: 1.2}}});
  assert.equal(activeCanvas(legacy).preset, 'custom');
  const custom = withModelCanvas(setCanvasLock(activeCanvas(legacy), false), native(1, 2));
  assert.deepEqual(custom.base, {width: 317, height: 280});
  const a = withCanvas(legacy, scaleCanvas(custom, 11));
  const b = selectMascot(a, 'imported:b');
  assert.deepEqual(canvasPixels(activeCanvas(b)), {width: 240, height: 300});
  assert(activeCanvas(b).locked);
  const next = withCanvas(b, presetCanvas('large', native(3, 2)));
  const saved = normalizeMascotConfig(JSON.parse(JSON.stringify(next)));
  const back = selectMascot(saved, 'imported:a');
  assert.deepEqual(activeCanvas(back), activeCanvas(a));
  assert.equal(back.width, 349);
  assert.equal(back.height, 308);
  assert.equal(back.scale, 1.3);
  assert.equal(back.modelOverrides['imported:a'].scale, 1.2);
  assert.equal(back.modelOverrides['imported:a'].expression, 'Smile');
  assert.equal(back.modelOverrides['imported:a'].idleMotionGroup, 'Idle');
  assert.deepEqual(activeCanvas(selectMascot(back, 'imported:b')), activeCanvas(next));
  assert.deepEqual(activeCanvas(DEFAULT_MASCOT_CONFIG), presetCanvas());
});

test('content changes refit presets but retain custom geometry, fallback and valid bounds', () => {
  const first = scaleCanvas(presetCanvas('medium', native(4, 5)), 11);
  const updated = withModelCanvas(first, {...native(3, 2), digest: 'b'.repeat(64)});
  assert.deepEqual(canvasPixels(updated), {width: 264, height: 176});
  assert.equal(updated.native?.digest, 'b'.repeat(64));
  assert.deepEqual(withModelCanvas(updated).base, {width: 240, height: 300});
  const manual = editCanvas(first, 'height', 470);
  assert.deepEqual(withModelCanvas(manual, native(1, 1)).base, {width: 376, height: 470});
  assert.deepEqual(chooseCanvasPreset(withModelCanvas(manual, native(1, 1)), 'medium').base, {width: 240, height: 240});
  assert.equal(normalizeCanvas({preset: 'custom', base: {width: Infinity, height: 20}}), undefined);
  assert.equal(normalizeCanvas({preset: 'unknown'}), undefined);
  assert.deepEqual(normalizeCanvas({...first, native: native(0, 1), tenths: -3}), scaleCanvas(presetCanvas(), 5));
  assert.equal(normalizeCanvas({...manual, aspect: 100, locked: false})?.aspect, 0.8);
});
