import protobuf from 'protobufjs';
import descriptor from 'protobufjs/ext/descriptor/index.js';
import { McapWriter } from '@mcap/core';
import { protobufToDescriptor } from '@mcap/support';
import catalog from '../../components/recording/catalog.json';
import type { ProjectProtoInput } from '../../components/contracts/types';

export const controlTopic = '/century/control';
export const controlType = 'century.control.ControlCommand';
export const controlProtoPath = 'modules/control/proto/control.proto';
export const sharedProtoPath = 'modules/common/proto/common.proto';

const fields = `optional example.Header header = 1;
  optional double legacy_rate = 2;
  optional uint64 counter = 3;
  optional Metrics metrics = 4;
  reserved 10;`;
const recorded = `syntax = "proto2"; package century.control;
  message Metrics { optional bool active = 1; }
  message ControlCommand { ${fields} }`;
const current = `syntax = "proto2"; package century.control;
  import "${sharedProtoPath}";
  import "local.proto";
  message Metrics { optional bool active = 1; optional double new_rate = 2; }
  message ControlCommand {
    ${fields.replace('double legacy_rate', 'string renamed_rate').replace('reserved 10;', 'optional double previously_reserved = 10;')}
    optional example.Extra experimental = 5;
    optional Local nested_import = 6;
  }`;
const header = `syntax = "proto2"; package example;
  message Header { optional uint32 sequence_num = 1; optional double timestamp_sec = 2; }`;
const shared = `${header}
  message Extra {
    optional double signal = 1;
    optional double default_only = 2 [default = 77];
    optional double solve_time = 3;
    repeated Point trail = 4;
    map<string, Point> points_by_name = 5;
    message Point { optional float x_m = 1; }
  }`;
const local = `syntax = "proto2"; package century.control;
  message Local { oneof value { int32 value_int = 1; string value_text = 2; } }`;
const duplicate = `syntax = "proto2"; package unrelated; message Collision { optional double value = 1; }`;

export const projectProtos = {
  [controlProtoPath]: current,
  [sharedProtoPath]: shared,
  'modules/control/proto/local.proto': local,
  'unrelated/a/duplicate.proto': duplicate,
  'unrelated/b/duplicate.proto': duplicate,
};

export function projectInput(sources: Record<string, string> = projectProtos): ProjectProtoInput {
  return { name: 'demo-project', files: Object.entries(sources).map(([path, text]) => ({ path, file: new Blob([text]) })) };
}

function rootFrom(...sources: string[]) {
  const root = new protobuf.Root();
  for (const text of sources) protobuf.parse(text, root, { keepCase: true });
  root.resolveAll();
  return root;
}

function messages(embedded: boolean) {
  const schema = rootFrom(recorded, header);
  const wire = rootFrom(embedded ? current.replace('string renamed_rate', 'double legacy_rate') : current, shared, local);
  const type = wire.lookupType(controlType);
  const payloads = [1, 2].map(sequence => type.encode({
    header: { sequence_num: sequence, timestamp_sec: 100 + sequence / 10 },
    legacy_rate: 0,
    renamed_rate: 'project-only',
    counter: '9007199254740993',
    metrics: { active: false, new_rate: sequence / 4 },
    experimental: { signal: 0, solve_time: 100.08 + sequence / 10, trail: [{ x_m: 1.5 }], points_by_name: { first: { x_m: 2 } } },
    nested_import: { value_int: 12 },
  }).finish());
  const descriptorSet: {file: Array<{package?: string}>} = protobufToDescriptor(schema);
  return { schema: descriptorSet, payloads };
}

export async function protoRecording(format: 'record' | 'mcap', embedded = true): Promise<File> {
  const { schema, payloads } = messages(embedded);
  const descriptors = descriptor as any;
  const time = (index: number) => 100100000000n + BigInt(index) * 100000000n;
  if (format === 'mcap') {
    const bytes: Uint8Array<ArrayBuffer>[] = [];
    let offset = 0n;
    const writer = new McapWriter({ writable: {
      position: () => offset,
      write: async part => { bytes.push(new Uint8Array(part)); offset += BigInt(part.length); },
    } });
    await writer.start({ library: 'project-proto-test', profile: '' });
    const schemaId = embedded ? await writer.registerSchema({
      name: controlType, encoding: 'protobuf', data: descriptors.FileDescriptorSet.encode(schema).finish(),
    }) : 0;
    const channelId = await writer.registerChannel({ schemaId, topic: controlTopic, messageEncoding: 'protobuf', metadata: new Map() });
    for (const [index, data] of payloads.entries()) {
      await writer.addMessage({ channelId, sequence: index + 1, logTime: time(index), publishTime: time(index), data });
    }
    await writer.end();
    return new File(bytes, 'proto-sample.mcap');
  }
  const record = protobuf.Root.fromJSON(catalog.record);
  const encode = (name: string, values: object) => record.lookupType('century.cyber.proto.' + name).encode(values).finish();
  const section = (kind: number, data: Uint8Array) => {
    const bytes = new Uint8Array(16 + data.length), header = new DataView(bytes.buffer);
    header.setUint32(0, kind, true);
    header.setBigUint64(8, BigInt(data.length), true);
    bytes.set(data, 16);
    return bytes;
  };
  const pack = (file: object) => ({ desc: descriptors.FileDescriptorProto.encode(file).finish() });
  const files = schema.file;
  const own = files.find(file => file.package === 'century.control')!;
  const protoDesc = embedded ? encode('ProtoDesc', {
    ...pack(own), dependencies: files.filter(file => file !== own).map(pack),
  }) : undefined;
  const head = new Uint8Array(2064);
  head.set(section(0, encode('Header', { major_version: 1, minor_version: 0, compress: 0, is_complete: false })));
  const channel = section(4, encode('Channel', { name: controlTopic, message_type: controlType, proto_desc: protoDesc }));
  const chunk = section(2, encode('ChunkBody', { messages: payloads.map((content, index) => ({
    channel_name: controlTopic, time: time(index).toString(), content,
  })) }));
  return new File([head, channel, chunk], 'proto-sample.record');
}
