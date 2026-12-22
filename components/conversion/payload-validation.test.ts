import assert from 'node:assert/strict';
import {test} from 'node:test';

import {sampleTree} from '../../testing/fixtures/conversion';
import {ConversionSchema} from './conversion-schema';

function field(name: string, number: number, type: number, extras: object = {}) {
  return {name, number, type, label: 1, ...extras};
}

test('wire evidence inspects overwritten oneofs, duplicate map entries, groups and closed enums', async () => {
  const choice = {
    oneofDecl: [{name: 'choice'}],
    field: [field('child', 1, 11, {typeName: '.test.Child', oneofIndex: 0}), field('flag', 2, 8, {oneofIndex: 0})],
  };
  const file = {name: 'shadow.proto', package: 'test', syntax: 'proto2',
    enumType: [{name: 'Code', value: [{name: 'ZERO', number: 0}]}],
    messageType: [
      {name: 'Child', field: [field('value', 1, 13)]},
      {name: 'Target', oneofDecl: choice.oneofDecl, field: [...choice.field,
        field('items', 3, 11, {typeName: '.test.Target.ItemsEntry', label: 3}),
        field('group', 4, 10, {typeName: '.test.Target.Group'}),
        field('blob', 5, 12), field('codes', 6, 14, {typeName: '.test.Code', label: 3}),
        field('enumMap', 7, 11, {typeName: '.test.Target.CodesEntry', label: 3})],
      nestedType: [{name: 'Group', ...choice}, {name: 'ItemsEntry', options: {mapEntry: true},
        field: [field('key', 1, 9), field('value', 2, 11, {typeName: '.test.Child'})]},
      {name: 'CodesEntry', options: {mapEntry: true}, field: [field('key', 1, 9), field('value', 2, 14, {typeName: '.test.Code'})]}]},
    ]};
  const {payload} = await ConversionSchema.parse('test.Target', sampleTree(file), true);
  for (const [tag, known] of [[8, true], [120, false]] as const) {
    const oneof = [10, 2, tag, 7, 16, 1];
    const map = [26, 7, 10, 1, 107, 18, 2, tag, 7, 26, 7, 10, 1, 107, 18, 2, 8, 7];
    for (const bytes of [oneof, map, [35, ...oneof, 36]]) {
      payload.validate(Uint8Array.from(bytes));
      const check = () => payload.validate(Uint8Array.from(bytes), true);
      if (known) assert.doesNotThrow(check);
      else assert.throws(check);
    }
  }
  payload.validate(Uint8Array.from([42, 3, 0xff, 0, 0x80, 50, 1, 0]), true);
  for (const bytes of [[48, 1], [50, 1, 1], [10, 3, 8], [35, 44], [58, 7, 10, 1, 107, 16, 99, 16, 0]]) {
    assert.throws(() => payload.validate(Uint8Array.from(bytes), true));
  }
});

test('required fields may be split across merged submessage fragments and must exist in the final message', async () => {
  const {payload} = await ConversionSchema.parse('test.Target', sampleTree({
    name: 'parts.proto', package: 'test', syntax: 'proto2', messageType: [
      {name: 'Child', field: [field('first', 1, 13, {label: 2}), field('second', 2, 13, {label: 2})]},
      {name: 'Target', field: [field('child', 1, 11, {typeName: '.test.Child'})]},
    ],
  }), true);
  const first = [10, 2, 8, 0], second = [10, 2, 16, 4];
  for (const strict of [true, false]) {
    payload.validate(Uint8Array.from([...first, ...second]), strict);
    assert.throws(() => payload.validate(Uint8Array.from(second), strict), /required/);
  }
  assert.throws(() => payload.validate(Uint8Array.from([...first, ...second, 120, 1]), true));
  payload.validate(Uint8Array.from([...first, ...second, 120, 1]));
});

test('candidate validation honors proto3 UTF-8, packed scalar wire values and declared extensions', async () => {
  const {payload} = await ConversionSchema.parse('test.Text', sampleTree({
    name: 'utf8.proto', package: 'test', syntax: 'proto3',
    messageType: [{name: 'Text', field: [field('value', 1, 9), field('samples', 2, 5, {label: 3})]}],
  }), true);
  assert.throws(() => payload.validate(Uint8Array.from([10, 1, 255]), true));
  payload.validate(Uint8Array.from([18, 2, 129, 0, 16, 0]), true);
  const extension = await ConversionSchema.parse('test.Extended', sampleTree({
    name: 'ext.proto', package: 'test', syntax: 'proto2',
    messageType: [{name: 'Extended', extensionRange: [{start: 100, end: 200}]}],
    extension: [field('extra', 100, 5, {extendee: '.test.Extended'})],
  }), true);
  extension.payload.validate(Uint8Array.from([160, 6, 1]), true);
  assert.throws(() => extension.payload.validate(Uint8Array.from([168, 6, 1]), true));
  await assert.rejects(ConversionSchema.parse('test.Bad', sampleTree({name: 'bad.proto', package: 'test',
    messageType: [{name: 'Bad', field: [field('zero', 0, 5)]}]}), true), /字段号/);
});
