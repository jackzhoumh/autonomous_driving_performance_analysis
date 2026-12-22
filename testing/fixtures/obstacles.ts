import {McapWriter} from '@mcap/core';
import protobuf from 'protobufjs';
import descriptor from 'protobufjs/ext/descriptor/index.js';
import {recordType} from '../../components/recording/readers';
import {sampleRecord} from './conversion';

const proto = `syntax="proto2"; package obstacles;
message Header {optional double timestamp_sec=2; optional uint32 sequence_num=3;}
message XY {optional double x=2; optional double y=4;}
message Object {optional int32 id=2; optional XY position=3; optional XY velocity=4;
 optional double theta=5; optional double length=6; optional double width=7; repeated XY polygon_point=8;}
message Perception {optional Header header=1; repeated Object perception_obstacle=9; optional int32 error_code=10;}
message Point {optional XY path_point=1;} message Path {repeated Point trajectory_point=1;}
message Forecast {optional Object perception_obstacle=1; repeated Path trajectory=2;}
message Prediction {optional Header header=1; repeated Forecast prediction_obstacle=7; optional int32 perception_error_code=3;}
message Pose {optional XY position=1; optional double heading=2;} message Localization {optional Header header=1; optional Pose pose=2; optional double measurement_time=3;}
message Chassis {enum Gear {GEAR_PARKING=0; GEAR_REVERSE=1; GEAR_NEUTRAL=2; GEAR_DRIVE=3; GEAR_LOW=4; GEAR_INVALID=5;}
 optional Header header=1; optional Gear gear_location=21 [default=GEAR_PARKING];}`;
const root = protobuf.parse(proto, {keepCase: true}).root;
const set = (root as protobuf.Root & {toDescriptor: (s: string) => {file: object[]}}).toDescriptor(
  'proto2',
);
const ds = descriptor as unknown as Record<string, protobuf.Type>;
const schema = ds.FileDescriptorSet!.encode(set).finish();
const tree = recordType('ProtoDesc')
  .encode({desc: ds.FileDescriptorProto!.encode(set.file[0]!).finish()})
  .finish();
const channels = [
  {topic: '/century/perception/obstacles', name: 'Perception'},
  {topic: '/century/prediction', name: 'Prediction'},
  {topic: '/century/loc/pose', name: 'Localization'},
  {topic: '/near', name: 'Perception'},
  {topic: '/century/canbus/chassis', name: 'Chassis'},
];

export interface FixtureOptions {
  format?: 'record' | 'mcap';
  start?: number;
  count?: number;
  name?: string;
  missingSchema?: boolean;
  conflictSchema?: boolean;
  duplicatePrediction?: boolean;
  skipPose?: boolean;
  poseHeading?: number;
  chassis?: (i: number) => {gear?: number; offset?: number}[];
  sequence?: number[];
  objects?: (i: number) => object[];
  prediction?: (i: number) => object[];
  predictionStatus?: number;
  poseGap?: number;
}
export function obstacle(id: number, x: number, vx: number | undefined = 0, theta = 0) {
  return {id, position: {x, y: 0}, velocity: {x: vx, y: 0}, theta, length: 2, width: 2};
}
export async function obstacleFixture(options: FixtureOptions = {}) {
  const rows: {topic: string; t: bigint; data: number[]}[] = [];
  const start = options.start ?? 100,
    count = options.count ?? 3;
  const write = (k: number, t: number, value: object) => {
    const c = channels[k]!,
      bytes = root
        .lookupType('obstacles.' + c.name)
        .encode(value)
        .finish();
    rows.push({topic: c.topic, t: BigInt(Math.round(t * 1e9)), data: [...bytes]});
  };
  for (let i = 0; i < count; i++) {
    const t = start + i * 0.1,
      header = {timestamp_sec: t, sequence_num: options.sequence?.[i] ?? 0};
    if (!options.skipPose)
      write(2, t, {
        header,
        measurement_time: t + (options.poseGap ?? 0),
        pose: {position: {x: 0, y: 0}, heading: options.poseHeading ?? 0},
      });
    write(0, t + 0.001, {
      header,
      perception_obstacle: options.objects?.(i) ?? [obstacle(0, 2 + i * 0.24)],
    });
    write(1, t + 0.002, {
      header,
      perception_error_code: options.predictionStatus ?? 0,
      prediction_obstacle: options.prediction?.(i) ?? [],
    });
    if (options.duplicatePrediction) write(1, t + 0.003, {header});
    for (const {gear, offset = 0} of options.chassis?.(i) ?? []) {
      write(4, t + offset, {header: {...header, timestamp_sec: t + offset}, gear_location: gear});
    }
  }
  rows.sort((a, b) => a.t < b.t ? -1 : a.t > b.t ? 1 : 0);
  if (options.format !== 'mcap') {
    const definitions = channels.map((c, i) => ({
      topic: c.topic,
      type: 'obstacles.' + c.name,
      schema: options.missingSchema && !i ? new Uint8Array() : tree,
    }));
    if (options.conflictSchema) {
      const file = structuredClone(set.file[0]) as {name: string};
      file.name = 'alternative.proto';
      definitions.push({
        topic: '/second',
        type: 'obstacles.Perception',
        schema: recordType('ProtoDesc')
          .encode({desc: ds.FileDescriptorProto!.encode(file).finish()})
          .finish(),
      });
    }
    return sampleRecord(options.name ?? 'fixture.record', rows, definitions);
  }
  let position = 0n;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const writer = new McapWriter({
    writable: {
      position: () => position,
      write: async (data) => {
        chunks.push(new Uint8Array(data));
        position += BigInt(data.length);
      },
    },
  });
  await writer.start({library: 'obstacle-fixture', profile: ''});
  const ids = new Map<string, number>();
  for (const c of channels) {
    const schemaId = await writer.registerSchema({
      name: 'obstacles.' + c.name,
      encoding: 'protobuf',
      data: schema,
    });
    ids.set(
      c.topic,
      await writer.registerChannel({
        topic: c.topic,
        messageEncoding: 'protobuf',
        schemaId,
        metadata: new Map(),
      }),
    );
  }
  for (const row of rows)
    await writer.addMessage({
      channelId: ids.get(row.topic)!,
      sequence: 0,
      logTime: row.t,
      publishTime: row.t,
      data: Uint8Array.from(row.data),
    });
  await writer.end();
  return new File(chunks, options.name ?? 'fixture.mcap');
}
