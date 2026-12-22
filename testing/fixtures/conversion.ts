import descriptor from 'protobufjs/ext/descriptor/index.js';
import type protobuf from 'protobufjs';
import { recordType } from '../../components/recording/readers';

export function sampleDefinition(name = 'Packet', fieldType = 5, extra = false) {
  return { name: name + '.proto', package: 'example', syntax: 'proto2', messageType: [{ name, field: [
    { name: 'number', number: 1, label: 1, type: fieldType },
    ...(extra ? [{ name:'added', number:2, label:1, type:5 }] : []),
  ] }] };
}
export function sampleTree(file: object, dependencies: object[] = []) {
  const fileType = (descriptor as unknown as Record<string,protobuf.Type>).FileDescriptorProto;
  const pack = (value: object) => ({ desc: fileType.encode(value).finish() });
  return recordType('ProtoDesc').encode({ ...pack(file), dependencies:dependencies.map(pack) }).finish();
}
export function sampleRecord(name: string, rows: {t: bigint; data: number[]; topic?: string}[],
  channels = [{topic:'/packet', type:'example.Packet', schema:sampleTree(sampleDefinition())}]) {
  function section(kind: number, type: string, value: object, reserve = 0) {
    const bytes = recordType(type).encode(value as Record<string, unknown>).finish();
    const result = new Uint8Array(16 + (reserve || bytes.length)), view = new DataView(result.buffer);
    view.setUint32(0,kind,true); view.setBigUint64(8,BigInt(bytes.length),true); result.set(bytes,16);
    return result;
  }
  return new File([section(0,'Header',{major_version:1, minor_version:0, compress:0, is_complete:false},2048),
    ...channels.map(c => section(4,'Channel',{name:c.topic, message_type:c.type, proto_desc:c.schema})),
    section(2,'ChunkBody',{messages:rows.map(row => ({channel_name:row.topic ?? '/packet',time:row.t.toString(),content:Uint8Array.from(row.data)}))})],name);
}

export function evidenceCarrier(topic: string, fieldType: number, type = 'evidence.Carrier', required = false) {
  const schema = sampleTree({name: 'evidence.proto', package: 'evidence', syntax: 'proto2', messageType: [
    {name: 'Child', field: [{name: 'value', number: 1, label: required ? 2 : 1, type: fieldType}]},
    {name: 'Target', field: [{name: 'child', number: 1, label: 1, type: 11, typeName: '.evidence.Child'},
      {name: 'common', number: 2, label: 1, type: 5}]},
    {name: 'List', field: [{name: 'items', number: 1, label: 3, type: 11, typeName: '.evidence.Target'}]},
    {name: 'Carrier'},
  ]});
  return {topic, type, schema};
}

/** Twelve control headers, distinct in wire order but sharing one recording timestamp. */
export function tiedControlFile() {
  const topic = '/century/control';
  const schema = sampleTree({name: 'ties.proto', package: 'ties', syntax: 'proto2', messageType: [
    {name: 'Header', field: [{name: 'sequence_num', number: 1, label: 1, type: 13}]},
    {name: 'Control', field: [{name: 'header', number: 1, label: 1, type: 11, typeName: '.ties.Header'}]},
  ]});
  return sampleRecord('ties.record', Array.from({length: 12}, (_, i) => ({
    topic, t: 10n, data: [10, 2, 8, i + 1],
  })), [{topic, type: 'ties.Control', schema}]);
}

export const missingEvidence = (topic: string, type = 'evidence.Target') => ({topic, type, schema: new Uint8Array()});
export const integerWire = [10, 2, 8, 7];
export const stringWire = [10, 3, 10, 1, 120];

export function evidenceRecording() {
  const carrier = '/long/' + 'same-file-'.repeat(55);
  return sampleRecord('evidence.record', [
    {topic: '/data', t: 0n, data: [16, 129, 0]}, {topic: '/data', t: 1n, data: integerWire},
  ], [missingEvidence('/data'), missingEvidence('/empty'), missingEvidence('/list', 'evidence.List'),
    evidenceCarrier('/ints', 5), evidenceCarrier(carrier, 5), evidenceCarrier('/text', 9)]);
}
