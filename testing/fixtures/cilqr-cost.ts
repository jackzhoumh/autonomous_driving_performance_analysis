import protobuf from 'protobufjs';
import descriptor from 'protobufjs/ext/descriptor/index.js';
import { protobufToDescriptor } from '@mcap/support';
import { McapWriter } from '@mcap/core';

// The CILQR subset uses the production wire numbers, including control (jerk).
const schema = `syntax="proto2"; package costfixture;
message Header { optional uint32 sequence_num=1; optional double timestamp_sec=2; }
message Input { optional Header trajectory_header=1; }
message ControlDebug { optional Input input_debug=1; }
message Control { optional Header header=1; optional ControlDebug debug=2; }
message CilqrData { optional uint64 optimizer_frame_sequence_num=2; }
message PlanDebug { optional CilqrData cilqr_data=3; }
message Plan { optional Header header=1; optional PlanDebug debug=2; }
message Parts { optional double tracking=1; optional double heading=2; optional double speed=3;
  optional double accel=4; optional double curvature=5; optional double curvature_rate=6; optional double control=7;
  optional double control_increment=8; optional double terminal=9; optional double behavior=10;
  optional double corridor=11; optional double obstacle=12; optional double soft_constraints=13; optional double total=14; }
message Cost { optional double initial_cost=1; optional double final_cost=2; optional Parts breakdown=3; optional Parts initial_breakdown=4; }
message Meta { optional uint64 sequence_num=1; optional double event_timestamp_sec=2; }
message Status { optional uint32 iteration_count=4; }
message Attempt { optional uint32 index=1; optional double cost=2; optional double accepted_step=3;
  optional bool backward_pass_success=6; optional Parts retained_breakdown=9; }
message Debug { optional Meta metadata=100; optional Status optimization=103; optional Cost cost=104; repeated Attempt iterations=105; }`;

export async function cilqrCostFixture(producerBytes?: Uint8Array) {
  const root = protobuf.parse(schema, { keepCase: true }).root;
  const schemaData = (descriptor as any).FileDescriptorSet.encode(protobufToDescriptor(root as any)).finish();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let position = 0n;
  const writer = new McapWriter({ writable: { position: () => position, write: async bytes => {
    chunks.push(new Uint8Array(bytes)); position += BigInt(bytes.length);
  } } });
  await writer.start({ library: 'cilqr-cost-test', profile: '' });
  const channels = new Map<string, number>();
  for (const [type, topic] of Object.entries({ Plan: '/century/planning', Debug: '/century/planning/cilqr_debug', Control: '/century/control' })) {
    const schemaId = await writer.registerSchema({ name: 'costfixture.' + type, encoding: 'protobuf', data: schemaData });
    channels.set(type, await writer.registerChannel({ topic, schemaId, messageEncoding: 'protobuf', metadata: new Map() }));
  }
  const send = async (type: string, ms: number, obj: Record<string, unknown> | Uint8Array) => {
    const time = BigInt(ms) * 1000000n;
    const data = obj instanceof Uint8Array ? obj : root.lookupType(type).encode(obj).finish();
    await writer.addMessage({ channelId: channels.get(type)!, sequence: ms, logTime: time, publishTime: time, data });
  };
  const plan = async (ms: number, seq: number, key?: unknown) => {
    const header = { sequence_num: seq, timestamp_sec: ms / 1000 };
    await send('Plan', ms, { header, debug: key === undefined ? undefined : { cilqr_data: { optimizer_frame_sequence_num: key } } });
    return header;
  };
  const control = (ms: number, seq: number, header: object) => send('Control', ms, {
    header: { timestamp_sec: ms / 1000, sequence_num: seq }, debug: { input_debug: { trajectory_header: header } },
  });
  const parts = (tracking: number, jerk: number) => ({ tracking, control: jerk, total: tracking + jerk, heading: 0, speed: 0, accel: 0,
    curvature: 0, curvature_rate: 0, control_increment: 0, terminal: 0, behavior: 0, corridor: 0, obstacle: 0, soft_constraints: 0 });
  await send('Debug', 99, { metadata: { sequence_num: 15, event_timestamp_sec: .099 }, optimization: { iteration_count: 3 },
    cost: { initial_cost: 12, initial_breakdown: parts(8, 4), final_cost: 9 },
    iterations: [1, 2, 3].map(index => ({ index, cost: 9, accepted_step: index === 1 ? .5 : 0,
      backward_pass_success: index !== 3, retained_breakdown: parts(3, 6) })) });
  const first = await plan(100, 80, 15);
  await control(110, 1, first);
  await control(120, 2, first);
  await send('Debug', 199, { metadata: { sequence_num: 16, event_timestamp_sec: .199 }, optimization: { iteration_count: 6 },
    cost: { initial_cost: 12, final_cost: 0 }, iterations: [{ index: 4, cost: 0, backward_pass_success: true, accepted_step: 0 }] });
  await control(210, 3, await plan(200, 81));
  // The exact link must work even when the only matching debug message is logged later.
  const key = producerBytes ? root.lookupType('Debug').toObject(root.lookupType('Debug').decode(producerBytes), { longs: String }).metadata.sequence_num : 17;
  const third = await plan(300, 82, key);
  await control(310, 4, third);
  await send('Debug', 315, producerBytes ?? { metadata: { sequence_num: key, event_timestamp_sec: .315 },
    optimization: { iteration_count: 28 }, iterations: [{ index: 28, cost: 1 }] });
  await writer.end();
  return new Blob(chunks);
}
