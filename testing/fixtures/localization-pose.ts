import {McapWriter} from '@mcap/core';
import protobuf from 'protobufjs';
import descriptor from 'protobufjs/ext/descriptor/index.js';

const proto = `syntax = "proto2"; package pose_fixture;
message Header {optional double timestamp_sec=1; optional uint32 sequence_num=2; optional string module_name=3;}
message Vector {optional double x=1; optional double y=2; optional double z=3;}
message Orientation {optional double qx=1; optional double qy=2; optional double qz=3; optional double qw=4;}
message Pose {optional Vector position=1; optional Orientation orientation=2; optional Vector linear_velocity=3;
  optional Vector angular_velocity=4; optional double heading=5; optional Vector angular_velocity_vrf=6; optional Vector euler_angles=7;}
message Localization {optional Header header=1; optional Pose pose=2; optional double measurement_time=3;}
message Chassis {optional Header header=1; optional double speed_mps=2; optional uint32 gear_location=3;
  optional double bridge_1_left_wheel_angle=4; optional double bridge_1_right_wheel_angle=5;
  optional double bridge_4_left_wheel_angle=6; optional double bridge_4_right_wheel_angle=7;}
message Control {optional Header header=1;}
message Planning {optional Header header=1;}`;
const root = protobuf.parse(proto, {keepCase: true}).root;
const descriptorSet = (root as protobuf.Root & {toDescriptor(syntax: string): object}).toDescriptor('proto2');
const schema = (descriptor as unknown as Record<string, protobuf.Type>).FileDescriptorSet!.encode(descriptorSet).finish();
const types = {Localization: '/century/loc/pose', Chassis: '/century/canbus/chassis', Control: '/century/control', Planning: '/century/planning'};

export async function localizationPoseFixture({onlyLocalization = false, simulated = false, name = 'pose.mcap',
  tilted = false, staggered = false, missingZ = false, secondLocalizationChannel = false} = {}) {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0n;
  const writer = new McapWriter({writable: {position: () => size, write: async bytes => {
    parts.push(new Uint8Array(bytes)); size += BigInt(bytes.length);
  }}});
  await writer.start({library: 'pose fixture', profile: ''});
  const channels = new Map<string, number>();
  let secondaryChannel: number | undefined;
  for (const [type, topic] of Object.entries(types)) {
    if (onlyLocalization && type !== 'Localization') continue;
    const schemaId = await writer.registerSchema({name: 'pose_fixture.' + type, encoding: 'protobuf', data: schema});
    channels.set(type, await writer.registerChannel({schemaId, topic, messageEncoding: 'protobuf', metadata: new Map()}));
    if (type === 'Localization' && secondLocalizationChannel) {
      secondaryChannel = await writer.registerChannel({schemaId, topic, messageEncoding: 'protobuf',
        metadata: new Map([['fixture', 'secondary']])});
    }
  }
  async function add(type: string, sequence: number, index: number, fields: object = {}, offset = 0n, channelId = channels.get(type)) {
    if (channelId === undefined) return;
    const time = 120_000_000_000n + BigInt(index) * 100_000_000n + offset;
    const header = {timestamp_sec: Number(time) / 1e9, sequence_num: sequence, module_name: simulated ? 'SimControl' : 'INS'};
    const data = root.lookupType('pose_fixture.' + type).encode({header, ...fields}).finish();
    await writer.addMessage({channelId, sequence, logTime: time, publishTime: time, data});
  }
  for (let index = 0; index <= 10; index++) {
    const time = index / 10;
    if (index === 0 || index === 2 || index === 8) await add('Control', 200 + index, index);
    await add('Planning', 300 + index, index);
    const pose = {
      position: {x: (tilted ? 10 : 0) + 3 * time, y: (tilted ? 20 : 0) + 4 * time,
        z: missingZ ? undefined : (tilted ? 30 : 0) + time}, heading: 0,
      ...(simulated ? {orientation: {qx: 0, qy: 0, qz: -Math.SQRT1_2, qw: Math.SQRT1_2}} : {
        euler_angles: {x: tilted ? .2 : 0, y: tilted ? Math.PI / 6 : 0, z: 0},
      }),
      linear_velocity: {x: 1, y: 0, z: .25}, angular_velocity: {x: 0, y: 0, z: 0}, angular_velocity_vrf: {x: 0, y: 0, z: 0},
    };
    await add('Localization', 100 + index, index, {measurement_time: 120 + time, pose});
    if (secondaryChannel !== undefined) {
      await add('Localization', 500 + index, index, {measurement_time: 120 + time,
        pose: {...pose, position: {...pose.position, x: pose.position.x + 20}}}, 0n, secondaryChannel);
    }
    await add('Chassis', 400 + index, index, {speed_mps: 2, gear_location: 3,
      bridge_1_left_wheel_angle: 9, bridge_1_right_wheel_angle: 11,
      bridge_4_left_wheel_angle: 8, bridge_4_right_wheel_angle: 12}, staggered && index > 0 ? 20_000_000n : 0n);
  }
  await writer.end();
  const blob = new Blob(parts);
  return {name, size: blob.size, slice: (start?: number, end?: number) => blob.slice(start, end)};
}
