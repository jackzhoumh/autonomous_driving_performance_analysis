import assert from 'node:assert/strict';
import test from 'node:test';
import {checkpoint, DEFAULT_MINUTES, DEFAULT_ROTATION, durationMinutes, EMPTY_PLAYBACK, normalizePlayback,
  normalizeRotation, playlist, rotationTurns, type Playback, type RotationMode} from './rotation';
import {normalizeMascotConfig} from './types';

const a = 'imported:a', b = 'imported:b', c = 'imported:c', d = 'imported:d';
const all = [a, b, c];
const epoch = 1700000000000;
const hour = 3600000;
function config(mode: RotationMode = 'sequence') {
  return normalizeMascotConfig({
    enabled: true, activeModelId: a, rotation: {enabled: true, mode},
    modelOverrides: {[b]: {durationMinutes: 1}, [c]: {durationMinutes: 2880}},
  });
}
function next(previous: Playback, now: number, members = all, options = config(), defer = false) {
  const turn = rotationTurns(options, members, previous, now, defer, () => 0).next().value;
  assert(turn);
  return checkpoint(options, members, turn, now);
}

test('duration accepts whole minutes from 1 through 2880, including 48 hours exactly', () => {
  assert.equal(DEFAULT_MINUTES, 60);
  assert.equal(durationMinutes(0, 1), 1);
  assert.equal(durationMinutes(47, 59), 2879);
  assert.equal(durationMinutes(48, 0), 2880);
  for (const [h, m] of [[null, 5], [1, null], [0, 0], [-1, 59], [1, -1], [1.2, 0], [0, 2.5],
    [0, 60], [NaN, 0], [48, 1], [49, 0]]) assert.equal(durationMinutes(h, m), undefined);
});

test('legacy and malformed settings restore safe defaults without losing model options', () => {
  const old = normalizeMascotConfig({activeModelId: a, enabled: true, modelOverrides: {
    [a]: {expression: 'smile', durationMinutes: 2881}, [b]: {durationMinutes: '60'},
  }});
  assert.equal(old.enabled, true);
  assert.deepEqual(old.rotation, DEFAULT_ROTATION);
  assert.deepEqual(old.modelOverrides, {[a]: {expression: 'smile'}});
  const custom = normalizeRotation({enabled: true, scope: 'custom', order: [c, b, c, d, 'imported:', null, 0]});
  assert.deepEqual(custom.order, [c, b, d]);
  assert.deepEqual(playlist(custom, all), [c, b]);
  assert.deepEqual(playlist(custom, [...all, d]), [c, b, d]);
  assert.deepEqual(playlist(DEFAULT_ROTATION, [...all, d]), [...all, d]);
  assert.deepEqual(playlist({...custom, order: []}, all), []);
});

test('restoring, deferring and missing multiple intervals advance at most once', () => {
  const start = next(EMPTY_PLAYBACK, epoch);
  assert.equal(start.id, a);
  assert.equal(start.deadline, epoch + hour);
  assert.deepEqual(next(normalizePlayback(start), start.deadline - 1), start);
  assert.deepEqual(next(start, start.deadline, all, config(), true), start);
  const later = next(start, epoch + 99 * hour);
  assert.equal(later.id, b);
  assert.equal(later.deadline, epoch + 99 * hour + 60000);
  const last = next(later, later.deadline);
  assert.equal(last.id, c);
  assert.equal(last.deadline - last.startedAt, 48 * hour);
  assert.equal(next(last, last.deadline).id, a);
  for (const broken of [{deadline: 0}, {deadline: epoch + 49 * hour}, {members: [c]}, {startedAt: -1}]) {
    assert.deepEqual(normalizePlayback({...start, ...broken}), EMPTY_PLAYBACK);
  }
});

test('manual selection takes priority, deletion continues to the next survivor and a single model never expires', () => {
  const start = next(EMPTY_PLAYBACK, epoch);
  const manual = next(start, start.deadline, all, {...config(), activeModelId: c});
  assert.deepEqual([manual.id, manual.startedAt], [c, start.deadline]);
  const middle = next(start, start.deadline);
  assert.equal(next(middle, middle.startedAt, [a, c]).id, c);
  const single = next(middle, middle.startedAt, [b]);
  assert.equal(single.deadline, 0);
  assert.equal(next(single, epoch + 30 * hour, all).deadline, epoch + 30 * hour + 60000);
  assert.deepEqual([...rotationTurns(config(), [], single, epoch, false)], []);
});

test('shuffle persists a unique round, never repeats across rounds and admits new entries', () => {
  const options = config('random');
  let state = next(EMPTY_PLAYBACK, epoch, all, options);
  const ids = [];
  for (let i = 0; i < 30; i++) {
    assert.notEqual(ids.at(-1), state.id);
    ids.push(state.id);
    if (ids.length % 3 === 0) assert.deepEqual(ids.slice(-3).sort(), all);
    assert.deepEqual(next(normalizePlayback(state), state.deadline - 1, all, options), state);
    state = next(state, state.deadline, all, options);
  }
  const start = next(EMPTY_PLAYBACK, epoch, all, options);
  const added = next(start, epoch + 1000, [a, b, d], options);
  assert.deepEqual(added.remaining, [b, d]);
  assert.equal(next(added, epoch + 2000, [b, d], options).id, b);
});

test('a timed switch tries each alternative at most once, even if a shuffle round ends in failures', () => {
  for (const mode of ['sequence', 'random'] as const) {
    const options = config(mode);
    const start = next(EMPTY_PLAYBACK, epoch, all, options);
    const turns = [...rotationTurns(options, all, {...start, remaining: [c]}, start.deadline, false, () => 0)];
    assert.deepEqual(turns.map(turn => turn.id).sort(), [b, c]);
  }
});
