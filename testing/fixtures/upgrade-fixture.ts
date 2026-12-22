import protobuf from 'protobufjs';
import descriptor from 'protobufjs/ext/descriptor/index.js';
import { protobufToDescriptor } from '@mcap/support';
import { McapWriter, type McapWriterOptions } from '@mcap/core';

/** Two distinct Monitor events occur between Control frames. Axle measurements use a separate clock. */
export async function upgradeFixture(timing = false, compressChunk?: McapWriterOptions['compressChunk'],
                                     controllerStates: readonly (number | undefined)[] = [],
                                     components: { walkingMode?: number; chassis?: readonly (number | undefined)[]; planning?: readonly (number | undefined)[]; decisions?: readonly Record<string, unknown>[] } = {}) {
  const chassisStates = components.chassis ?? [], planningStates = components.planning ?? [];
  const schema = `syntax="proto2"; package fixture;
    message Header { optional uint32 sequence_num=1; optional double timestamp_sec=2; }
    message Timing { optional double total_time_ms=1; repeated double controller_time_ms=2; }
    message Axles { optional Header header=1; optional double front_drive_wheel_speed=2; optional double back_drive_wheel_speed=3;
      optional double bridge_1_left_wheel_angle=4; optional double bridge_1_right_wheel_angle=5;
      optional double bridge_4_left_wheel_angle=6; optional double bridge_4_right_wheel_angle=7; optional Timing latency_stats=8; optional int32 driving_mode=9; optional int32 current_walking_mode=10; }
    message Input { optional Header canbus_header=1; }
    message Rates { optional double front_wheel_angle_rate_radps=1; optional double rear_wheel_angle_rate_radps=2; }
    message Initial { optional double control_timestamp_sec=1; }
    message Raw { optional Rates solver_reference_point=1; optional Initial initial_state=2; }
    message Decision {
      optional double clock=1; optional string executed=2; optional string revision=3; optional double stationError=4;
      optional double speedError=5; optional bool stationErrorValid=6; optional bool speedErrorValid=7; optional double speed=8;
      optional bool stopped=9; optional bool referenceUsable=10; optional bool feedbackUsable=11; optional bool speedValid=12;
    }
    message MPC { optional Decision decision=5; optional Raw raw_input_debug=1; optional double station_error=2; optional double lateral_error=3; optional int32 controller_state=4; }
    message Faults { optional fixed64 fault_flags_high=1; optional bool has_blocking_fault=2; }
    message Debug { optional Input input_debug=1; optional MPC simple_mpc_debug=2; optional Faults mpc_fault_debug=3; }
    message Control { optional Header header=1; optional Debug debug=2; optional double target_torque_2axis=3; optional double target_torque_3axis=4;
      optional double target_steering_angle_1axis=5; optional double target_steering_angle_4axis=6; optional Timing latency_stats=7; }
    message Plan { optional Header header=1; optional bool need_diagonal=2; optional Timing latency_stats=3;
      enum OvertakeReportState { DEFAULT=0; PREPARE=1; TURN=2; OVERTAKE=3; RETURN=4; HOLD=5; FINISH=6; FAIL=7; }
      optional OvertakeReportState overtake_state=4; }
    message Event { optional string code=1; optional int32 level=2; optional string code_msg=3; optional int32 module_type=4; }
    message Monitor { optional Header header=1; repeated Event fault_data=2; }`;
  const root = protobuf.parse(schema, new protobuf.Root(), { keepCase: true }).root;
  const schemaData = (descriptor as any).FileDescriptorSet.encode(protobufToDescriptor(root as any)).finish();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let position = 0n;
  const writer = new McapWriter({ compressChunk, writable: { position: () => position, write: async data => {
    chunks.push(new Uint8Array(data)); position += BigInt(data.length);
  } } });
  await writer.start({ library: 'diagnostic-fixture', profile: '' });
  const channels = new Map<string, number>();
  const topics = [['Control', '/century/control'], ['Axles', '/century/canbus/chassis'], ['Monitor', '/century/monitor/monitor_data_x86']];
  if (timing || planningStates.length) topics.push(['Plan', '/century/planning']);
  for (const [type, topic] of topics) {
    const schemaId = await writer.registerSchema({ name: 'fixture.' + type, encoding: 'protobuf', data: schemaData });
    channels.set(type, await writer.registerChannel({ topic, schemaId, messageEncoding: 'protobuf', metadata: new Map() }));
  }
  const header = (ms: number, seq: number) => ({ sequence_num: seq, timestamp_sec: 1000 + ms / 1000 });
  async function message(type: string, ms: number, data: Record<string, any>) {
    const ns = 1000000000000n + BigInt(ms) * 1000000n;
    await writer.addMessage({ channelId: channels.get(type)!, sequence: data.header.sequence_num, logTime: ns, publishTime: ns,
      data: root.lookupType('fixture.' + type).encode(data).finish() });
  }
  async function chassis(ms: number, seq: number, front: number, rear: number) {
    await message('Axles', ms, { header: header(ms, seq), current_walking_mode: components.walkingMode, driving_mode: chassisStates[seq - 11], front_drive_wheel_speed: -2, back_drive_wheel_speed: -5,
      latency_stats: timing ? { total_time_ms: 2 + ms / 1000 } : undefined,
      bridge_1_left_wheel_angle: front - 1, bridge_1_right_wheel_angle: front + 1, bridge_4_left_wheel_angle: rear, bridge_4_right_wheel_angle: rear });
  }
  async function control(ms: number, seq: number, feedback: ReturnType<typeof header>, front: number, rear: number) {
    await message('Control', ms + 2, { header: header(ms, seq), debug: { input_debug: { canbus_header: feedback },
      mpc_fault_debug: { fault_flags_high: '9223372036854775809', has_blocking_fault: false },
      simple_mpc_debug: { lateral_error: 0, station_error: 1, controller_state: controllerStates[seq - 1], decision: components.decisions?.[seq-1],
        raw_input_debug: { initial_state: { control_timestamp_sec: 1000 + ms / 1000 },
        solver_reference_point: { front_wheel_angle_rate_radps: 70 * Math.PI / 180, rear_wheel_angle_rate_radps: 0 } } } },
      latency_stats: timing ? { total_time_ms: 4 + ms / 1000, controller_time_ms: [1 + ms / 1000] } : undefined,
      target_torque_2axis: -3.5, target_torque_3axis: -4, target_steering_angle_1axis: front, target_steering_angle_4axis: rear });
  }
  async function monitor(ms: number, seq: number, code: string) {
    await message('Monitor', ms, { header: header(ms, seq), fault_data: [{ code, module_type: 3, level: 3, code_msg: '规划,"超时"\n诊断' }] });
  }
  if (timing || planningStates.length) await message('Plan', 0, { header: header(0, 100), overtake_state: planningStates[0], need_diagonal: false, latency_stats: timing ? { total_time_ms: 8 } : undefined });
  await chassis(0, 11, 0, 0);
  await control(0, 1, header(0, 11), 3, -2);
  await monitor(20, 1, 'BETWEEN');
  await monitor(40, 2, 'LATEST');
  await chassis(60, 12, 2, -1.6);
  await chassis(100, 13, 4, -2);
  if (planningStates.length > 1) await message('Plan', 100, { header: header(100, 101), overtake_state: planningStates[1] });
  await control(100, 2, header(100, 13), 9, -3);
  if (planningStates.length > 2) await message('Plan', 120, { header: header(120, 102), overtake_state: planningStates[2] });
  await control(120, 3, header(100, 13), 9, -3);
  await chassis(500, 14, 7, 0);
  if (planningStates.length > 3) await message('Plan', 500, { header: header(500, 103), overtake_state: planningStates[3] });
  await control(500, 4, header(500, 14), 12, 0);
  for (let i = 4; i < chassisStates.length; i++) await chassis(500 + 20 * i, 11 + i, 0, 0);
  await writer.end();
  return new Blob(chunks);
}
