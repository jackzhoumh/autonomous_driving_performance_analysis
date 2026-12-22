import protobuf from 'protobufjs';
import descriptor from 'protobufjs/ext/descriptor/index.js';
import { protobufToDescriptor } from '@mcap/support';
import { McapWriter } from '@mcap/core';
import catalog from '../../components/recording/catalog.json';

export async function diagnosticFixture(historical = false) {
  const faults = Object.entries(catalog.faultSlots).map(([bit, id]) => [id, Number(bit) + (historical && Number(bit) >= 36 ? 1 : 0)]);
  if (historical) faults.push(['AEB_INPUT_READY', 36]);
  const enums = (items: (string | number)[][]) => items.map(([name, bit]) => name + '=' + bit + ';').join(' ');
  const root = protobuf.parse(`syntax="proto2"; package fixture;
    message Header { optional uint32 sequence_num=1; optional double timestamp_sec=2; }
    message Diagnostic {
      enum Severity { NONE=0; INFO=1; WARNING=2; ERROR=3; }
      enum InfoSlot { ${enums(Object.entries(catalog.infoSlots).map(([bit, name]) => [name, bit]))} }
      enum FaultSlot { ${enums(faults)} }
      optional Severity severity=1; optional uint64 info_flags_low=2; optional uint64 info_flags_high=3;
      optional uint64 warning_flags_low=4; optional uint64 warning_flags_high=5;
      optional uint64 error_flags_low=6; optional uint64 error_flags_high=7; optional string fault_description=8;
    }
    message Debug { optional Diagnostic mpc_diagnostic_debug=${historical ? 6 : 5}; }
    message Control { optional Header header=1; optional Debug debug=2; }`, new protobuf.Root(), { keepCase: true }).root;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let position = 0n;
  const writer = new McapWriter({ writable: { position: () => position, write: async bytes => {
    chunks.push(new Uint8Array(bytes)); position += BigInt(bytes.length);
  } } });
  await writer.start({ library: 'diagnostics-test', profile: '' });
  const schemaId = await writer.registerSchema({ name: 'fixture.Control', encoding: 'protobuf',
    data: (descriptor as any).FileDescriptorSet.encode(protobufToDescriptor(root as any)).finish() });
  const channelId = await writer.registerChannel({ topic: '/century/control', schemaId, messageEncoding: 'protobuf', metadata: new Map() });
  const clear = { severity: 0, info_flags_low: '0', info_flags_high: '0', warning_flags_low: '0', warning_flags_high: '0', error_flags_low: '0', error_flags_high: '0' };
  const frames = [
    { ...clear, severity: 3, info_flags_low: '2', warning_flags_low: String((1n << 36n) | (1n << 63n)), error_flags_high: '1',
      fault_description: 'ERROR slot=64 signal=' + catalog.faults[historical ? 63 : 64] + ' reasons=kInvalidValue start_sec=1.000000 duration_sec=0.000000 count=1 detail=out of range, "left"' },
    { ...clear, severity: 2, warning_flags_high: '1' }, clear, undefined, { severity: 3 },
    { ...clear, severity: 3, error_flags_low: '1', warning_flags_low: '1', error_flags_high: String(1n << 63n) },
  ];
  for (const [index, diagnostic] of frames.entries()) {
    const sequence = index + 1, logTime = 1000000000n + BigInt(sequence) * 20000000n;
    const cmd = { header: { sequence_num: sequence, timestamp_sec: Number(logTime) / 1e9 }, debug: { mpc_diagnostic_debug: diagnostic } };
    await writer.addMessage({ channelId, sequence, logTime, publishTime: logTime, data: root.lookupType('fixture.Control').encode(cmd).finish() });
  }
  await writer.end();
  return new Blob(chunks);
}
