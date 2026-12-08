import protobuf from 'protobufjs';
import { protobufToDescriptor } from '@mcap/support';
import { sampleRecord, sampleTree } from './conversion';

export function replanFixture({ only, withControl = false, extraAebFrames = [] }: {
  only?: 'planning' | 'aeb'; withControl?: boolean; extraAebFrames?: { seq: number; ms: number; level: number }[];
} = {}) {
  const root = protobuf.parse(`syntax="proto2"; package century.planning;
    message Header { optional uint32 sequence_num=1; optional double timestamp_sec=2; optional string module_name=3; }
    message Input { optional Header trajectory_header=1; optional Header aeb_header=5; }
    message Debug { optional Input input_debug=1; }
    message Control { optional Header header=1; optional Debug debug=2; optional bool aeb_enable=3; }
    message Plan { optional Header header=1; optional bool is_replan=9; optional bool need_diagonal=10; }
    enum AebWarningLevel { WARNING_LEVEL_NONE=0; WARNING_LEVEL_LOW=1; WARNING_LEVEL_MEDIUM=2; WARNING_LEVEL_HIGH=3; }
    message AebResult { optional Header header=1; optional AebWarningLevel warning_level=2;
      optional bool ready_to_enable_aeb=4; optional AebWarningLevel alternate_level=5; }`,
    new protobuf.Root(), { keepCase: true }).root;
  const schema = sampleTree(protobufToDescriptor(root as any).file[0]!);
  const planTopic = '/century/planning', controlTopic = '/century/control', aebTopic = '/century/planning/planning_aeb';
  const types: Record<string,string> = { [planTopic]: 'century.planning.Plan', [aebTopic]: 'century.planning.AebResult', [controlTopic]: 'century.planning.Control' };
  const topics = only ? [only === 'planning' ? planTopic : aebTopic] : Object.keys(types);
  if (only && withControl) topics.push(controlTopic);
  const channels = topics.map(topic => ({ topic, type: types[topic]!, schema }));
  const rows: { t: bigint; data: number[]; topic: string }[] = [];
  function write(topic: string, ms: number, payload: object) {
    if (topics.includes(topic)) rows.push({ topic, t: 1000000000000n + BigInt(ms) * 1000000n,
      data: [...root.lookupType(types[topic]!).encode(payload).finish()] });
  }
  const header = (seq: number, ms: number) => ({ sequence_num: seq, timestamp_sec: 1000 + ms / 1000 });
  for (const [seq, ms, flag] of [[20, 0, true], [21, 20, true], [22, 40, true], [23, 60, false],
    [24, 70, undefined], [25, 80, true], [27, 590, true]] as const) {
    write(planTopic, ms, { header: header(seq, ms), is_replan: flag, need_diagonal: seq === 23 });
  }
  for (const [seq, ms, level] of [[100, 0, 1], [101, 20, 3], [102, 40, 1], [103, 60, 0],
    [104, 70, undefined], [105, 80, 2], [106, 90, 12], [107, 590, 3]] as const) {
    write(aebTopic, ms, { header: { ...header(seq, ms), module_name: 'renamed-node' }, warning_level: level,
      ready_to_enable_aeb: true, alternate_level: seq === 103 ? 2 : 0 });
  }
  for (const [seq, ms, consumed] of [[1, 1], [2, 11, [20, 0]], [3, 21, [21, 20]], [4, 41, [22, 40]],
    [5, 50, [22, 40]], [6, 61, [23, 60]], [7, 71, [24, 70]], [8, 610], [9, 20000]] as const) {
    write(controlTopic, ms, { header: header(seq, ms), aeb_enable: true, debug: consumed ? { input_debug: {
      trajectory_header: header(consumed[0], consumed[1]), aeb_header: header(consumed[0] + 80, consumed[1]) } } : undefined });
  }
  for (const [i, { seq, ms, level }] of extraAebFrames.entries()) {
    write(aebTopic, ms, { header: header(seq, ms), warning_level: level });
    write(controlTopic, ms + 1, { header: header(1000 + i, ms + 1), debug: { input_debug: { aeb_header: header(seq, ms) } } });
  }
  rows.sort((a, b) => Number(a.t - b.t));
  return sampleRecord('timeline-events.record', rows, channels);
}
