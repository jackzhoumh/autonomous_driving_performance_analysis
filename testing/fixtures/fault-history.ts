import protobuf from 'protobufjs';
import descriptor from 'protobufjs/ext/descriptor/index.js';
import { McapWriter } from '@mcap/core';

export async function faultHistoryFixture({ control = true, corrupt = true, implicitPresence = false } = {}) {
  const root = protobuf.parse(`syntax="proto2"; package fixture;
    message Header { optional uint32 sequence_num=1; optional double timestamp_sec=2; }
    message Diagnostic {
      enum Severity { NONE=0; INFO=1; WARNING=2; ERROR=3; }
      enum FaultSlot { FIXTURE_RESERVED=0; LOCALIZATION_INPUT_TIMESTAMP=2; CHASSIS_INPUT_GEAR=18; }
      optional Severity severity=1; optional fixed64 warning_flags_low=2; optional fixed64 error_flags_low=3;
      optional fixed64 warning_flags_high=4; optional fixed64 error_flags_high=5;
    }
    message Debug { optional Diagnostic mpc_diagnostic_debug=5; }
    message Control { optional Header header=1; optional Debug debug=2; }
    message Chassis { optional Header header=1; optional int32 error_code=2; }
    message FaultData { optional string code=1; optional int32 level=2; optional int32 module_type=3; optional string code_msg=4; }
    message Monitor { optional Header header=1; repeated FaultData fault_data=2; }
    message LogItem {
      enum Level { INFO=0; WARN=1; ERROR=2; FATAL=3; }
      optional string source=1; optional Level log_level=2; optional string msg=3;
    }
    message Log { optional Header header=1; repeated LogItem item=2; }`, new protobuf.Root(), { keepCase: true }).root;
  const descriptorSet = (root as protobuf.Root & { toDescriptor(syntax: string): any })
    .toDescriptor(implicitPresence ? 'proto3' : 'proto2');
  const schema = (descriptor as any).FileDescriptorSet.encode(descriptorSet).finish();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0n;
  const writer = new McapWriter({ writable: { position: () => offset, write: async bytes => {
    parts.push(new Uint8Array(bytes)); offset += BigInt(bytes.length);
  } } });
  await writer.start({ library: 'fault-history-test', profile: '' });
  const topics: Record<string, string> = {
    ...(control ? { Control: '/century/control' } : {}), Chassis: '/century/canbus/chassis',
    Monitor: '/century/monitor/monitor_data_x86', Log: '/century/monitor',
  };
  const channels = new Map<string, number>();
  for (const [type, topic] of Object.entries(topics)) {
    const schemaId = await writer.registerSchema({ name: 'fixture.' + type, encoding: 'protobuf', data: schema });
    channels.set(type, await writer.registerChannel({ topic, schemaId, messageEncoding: 'protobuf', metadata: new Map() }));
  }
  const origin = 9007199254740995n;
  async function add(type: string, ms: number, sequence: number, value?: Record<string, unknown>) {
    const logTime = origin + BigInt(ms) * 1000000n;
    const data = value && root.lookupType('fixture.' + type).encode({
      ...value, header: { sequence_num: sequence, timestamp_sec: Number(logTime) / 1e9 },
    }).finish();
    await writer.addMessage({ channelId: channels.get(type)!, logTime, publishTime: logTime, sequence,
      data: data ?? Uint8Array.of(0x0a, 0xff) });
  }

  const gear = 1 << 18, other = 1 << 2;
  const diagnostic = (severity: number, warning = 0, error = 0) => ({
    debug: { mpc_diagnostic_debug: { severity, warning_flags_low: warning, warning_flags_high: 0,
      error_flags_low: error, error_flags_high: 0 } },
  });
  if (control) {
    const controlFrames = [
      [1, 0, diagnostic(0)], [2, 20, diagnostic(2, gear)], [3, 40, diagnostic(3, 0, gear)], [4, 60, {}],
      [6, 100, diagnostic(3, 0, gear)], [7, 120, diagnostic(3, gear, other)], [8, 140, diagnostic(3, 0, gear | other)],
      [9, 160, diagnostic(3, 0, other)], [10, 180, diagnostic(0)], [11, 200, diagnostic(3, gear, gear)],
      [12, 220, diagnostic(2, 0, gear)], [13, 240, corrupt ? undefined : {}], [14, 260, diagnostic(0)],
      [15, 280, diagnostic(3, 0, gear)],
    ] as const;
    for (const [seq, ms, data] of controlFrames) await add('Control', ms, seq, data);
  }
  for (const [seq, code] of [0, 11, 22, 0].entries()) await add('Chassis', seq + 1, seq + 1, { error_code: code });
  const a = { code: 'M42', level: 3, module_type: 4, code_msg: 'controller timeout' };
  const b = { code: 'M43', level: 2, module_type: 3, code_msg: 'planner timeout' };
  const monitor = [[a], [a, { ...a, code_msg: 'repeated timeout' }], [b, { ...a, code_msg: 'updated timeout' }],
    [{ ...a, level: undefined }], [a], [], [a]];
  for (const [i, fault_data] of monitor.entries()) await add('Monitor', [5, 25, 35, 45, 55, 65, 85][i]!, i + 1, { fault_data });
  const log = { source: 'CONTROL', log_level: 2, msg: 'watchdog reset' };
  await add('Log', 75, 1, { item: [log, log] });
  await add('Log', 75, 1, { item: [log, { ...log, msg: 'watchdog checked', log_level: 0 }] });
  await writer.end();
  return new File(parts, 'fault-history.mcap');
}
