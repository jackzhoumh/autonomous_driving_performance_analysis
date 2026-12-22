import catalog from '../../recording/catalog.json';
import legacyCatalog from '../../recording/legacy-control-catalog.json';
import type { FaultEpisode, FaultRow, Message, MpcDiagnosticSchema } from '../../contracts/types';
import { message, translate, type Language } from '../../../base/i18n/i18n';
import { get } from '../../../base/util';

export const tieredPath = 'debug.mpc_diagnostic_debug';
export const legacyPath = 'debug.mpc_fault_debug';
export const legacyBlockingPath = legacyPath + '.has_blocking_fault';
export const cycleBlockingPaths = [
  tieredPath + '.severity', tieredPath + '.error_flags_low', tieredPath + '.error_flags_high', legacyBlockingPath,
];

const domains: Record<string, string> = {
  controller: '控制器', localization: '定位', imu: '惯导', chassis: '底盘', routing_request: '路由请求', aeb: '自动紧急制动',
  enhancer: '信号增强', solver_vehicle_state: '求解车辆状态', solver_reference_trajectory: '求解参考轨迹',
  control_input: '控制输入', solver: '求解器', control_output: '控制输出', control_command: '下发命令',
};
const stages: Record<string, string> = { input: '输入', prediction: '预测', enhanced: '增强', status: '状态', output: '输出' };
const quantities: Record<string, string> = {
  takeover_blocking: '人工接管阻断', source_missing: '整路消息缺失', stopping_unavailable: '停车轨迹不可用',
  configuration: '配置有效性', runtime: '运行状态', timestamp: '时间戳', position_x: '位置 x', position_y: '位置 y',
  body_heading: '车身航向', velocity_vector: '速度向量', longitudinal_acceleration: '纵向加速度', body_heading_rate: '横摆角速度',
  speed: '车速', acceleration: '加速度', front_wheel_angle: '前轴轮角', rear_wheel_angle: '后轴轮角', gear: '挡位',
  loading_state: '载荷状态', point_count: '轨迹点数', relative_time: '相对时间', station: '累计里程', traj_heading: '轨迹航向',
  diagonal_body_heading: '斜行车身航向', travel_curvature: '行进曲率', jerk: '加加速度', warning_level: '预警等级', ready: '就绪状态',
  cycle: '本周期处理状态', model_speed: '模型车速', localization_timestamp: '定位时间戳', chassis_timestamp: '底盘时间戳',
  degenerate_geometry: '轨迹几何退化', slip_angle: '侧偏角', front_wheel_angle_rate: '前轴转角变化率', rear_wheel_angle_rate: '后轴转角变化率',
  time_match: '时间匹配', position_match: '位置匹配', matched_speed_jump: '匹配车速跳变', matched_curvature_jump: '匹配曲率跳变',
  matched_traj_heading_jump: '匹配轨迹航向跳变', matched_body_heading_jump: '匹配车身航向跳变', readiness: '输入就绪状态',
  preparation_status: '准备阶段返回状态', feedback_status: '反馈阶段返回状态', kkt: '最优性残差', objective: '目标函数',
  timing: '求解耗时', predicted_state_horizon: '完整预测状态序列', control_output_horizon: '完整控制输出序列',
  snapshot: '输出快照', selection: '输出选择', issue_timestamp: '命令下发时间', signed_speed: '带符号速度',
  signed_speed_2axis_alias: '第 2 轴速度指令', signed_speed_3axis_alias: '第 3 轴速度指令', steering_percentage: '转向百分比',
  steering_percentage_rate: '转向百分比变化率', legacy_brake: '制动命令', guide_brake: '制动开度', steering_mode: '转向模式',
  throttle_disabled: '油门禁用状态', mapping: '输出映射',
};
const infoLabels: Record<string, [string, string]> = {
  WAITING_FOR_INITIAL_CHASSIS_SNAPSHOT: ['等待首次底盘快照', '控制器正在等待首次有效底盘挡位快照。'],
  WAITING_FOR_FIRST_ROUTING_REQUEST: ['等待首次路由请求', '控制器尚未收到第一条路由请求。'],
  OUTPUT_SNAPSHOT_USED: ['已采用输出快照', '本周期控制输出来自先前保存的有效快照。'],
};

interface SignalText { name: string; title: string; titleEn: string; meaning: string; meaningEn: string; component: string; unit?: string; }
const byName = new Map<string, SignalText>();
const byEnum = new Map<string, SignalText>();
for (const registry of [legacyCatalog, catalog]) {
  for (const [slot, name] of Object.entries(registry.faults)) {
    const [domain, stage, quantity] = name.split('.');
    const unit = (registry.faultUnits as Record<string, string>)[slot];
    const component = domains[domain] ?? domain;
    const title = message('{0} · {1}', message(component), message(quantities[quantity] ?? quantity));
    const detail = message('{0} · {1} · {2}', message(component), message(stages[stage] ?? stage), message(quantities[quantity] ?? quantity));
    const meaning = unit ? message('{0}（{1}）', detail, unit) : detail;
    const entry = { name, component, unit, title: translate(title, 'zh-CN'), titleEn: translate(title, 'en'),
      meaning: translate(meaning, 'zh-CN'), meaningEn: translate(meaning, 'en') };
    byName.set(name, entry);
    const id = registry === catalog ? (catalog.faultSlots as Record<string, string>)[slot] : name.toUpperCase().replaceAll('.', '_');
    byEnum.set(id, entry);
  }
}
for (const [id, [title, meaning]] of Object.entries(infoLabels)) {
  byName.set(id, { name: id, component: '控制器', title, titleEn: translate(title, 'en'), meaning, meaningEn: translate(meaning, 'en') });
}

export function signalText(name: string) { return byName.get(name); }
export function slotTitle(row: FaultRow, locale: Language) {
  const signal = byName.get(row.name);
  return signal && (locale === 'en' ? signal.titleEn : signal.title);
}
export function isMpcSummary(row: FaultRow) {
  return row.source === 'control' && (row.path === tieredPath + '.severity' || row.path === legacyBlockingPath);
}

export function diagnosticProtocol(data?: Message, schema?: MpcDiagnosticSchema) {
  return schema?.kind ?? (get(data, tieredPath) != null ? 'tiered' : get(data, legacyPath) != null ? 'legacy' : undefined);
}

export function unsignedWord(value: unknown): bigint | undefined {
  if (typeof value !== 'bigint' && !(typeof value === 'number' && Number.isSafeInteger(value)) &&
      !(typeof value === 'string' && value.trim())) return;
  try {
    const bits = BigInt(value as bigint | number | string);
    if (bits >= 0n && bits < 1n << 64n) return bits;
  } catch { /* Preserve the offending raw value as unknown. */ }
}
const masks = Array.from({ length: 64 }, (_, index) => 1n << BigInt(index));
function flag(word: bigint | undefined, bit: number) { return word === undefined ? undefined : !!(word & masks[bit]); }

const levels = ['NONE', 'INFO', 'WARNING', 'ERROR'];
export function recordedSeverity(value: unknown): string | undefined {
  if (typeof value === 'number') return levels[value];
  if (typeof value === 'string' && levels.includes(value)) return value;
}

export function descriptions(raw: unknown) {
  const entries = new Map<string, FaultEpisode>();
  if (typeof raw !== 'string') return entries;
  for (const line of raw.split(/\r?\n/)) {
    const parts = /^(WARNING|ERROR) slot=(\d+) signal=(\S+) reasons=(.*?) start_sec=(\S+) duration_sec=(\S+) count=(\d+) detail=(.*)$/.exec(line);
    if (!parts) continue;
    const [, level, slot, signal, reasons, startSec, durationSec, count, detail] = parts;
    entries.set(level + '/' + slot, { signal, reasons, startSec, durationSec, count, detail });
  }
  return entries;
}

function tieredBlocking(data: Message) {
  const low = unsignedWord(data.error_flags_low), high = unsignedWord(data.error_flags_high);
  const severity = recordedSeverity(data.severity);
  const fromWords = low || high ? true : low === 0n && high === 0n ? false : undefined;
  const fromSeverity = severity === undefined ? undefined : severity === 'ERROR';
  const conflict = fromWords !== undefined && fromSeverity !== undefined && fromWords !== fromSeverity;
  return { blocking: conflict ? undefined : fromWords ?? fromSeverity, conflict };
}

export function controlBlockingEvidence(data?: Message, schema?: MpcDiagnosticSchema) {
  if (diagnosticProtocol(data, schema) === 'tiered') {
    const debug = get(data, tieredPath) ?? {};
    return { ...tieredBlocking(debug), path: tieredPath,
      value: { severity: debug.severity ?? null, error_flags_low: debug.error_flags_low ?? null, error_flags_high: debug.error_flags_high ?? null } };
  }
  const raw = get(data, legacyBlockingPath);
  return { blocking: typeof raw === 'boolean' ? raw : undefined, conflict: false, path: legacyBlockingPath, value: raw ?? null };
}

type TieredSchema = Extract<MpcDiagnosticSchema, { kind: 'tiered' }>;
export function tieredRows(data: Message = {}, schema: TieredSchema | undefined,
  overrides: Record<string, string>, includeBitmapZeros = false): FaultRow[] {
  const rows: FaultRow[] = [], episodes = descriptions(data.fault_description);
  function add(group: 'fault' | 'info', bit: number, field: string, state: FaultRow['state'], level?: string,
    blocking?: boolean, conflictField?: string) {
    const id = (group === 'fault' ? schema?.faults : schema?.info)?.[bit];
    const signal = id && (group === 'fault' ? byEnum.get(id) : byName.get(id));
    const name = signal ? signal.name : id ?? `bit_${bit}（未映射）`;
    const path = tieredPath + '.' + field;
    const description = group === 'fault' && level ? episodes.get(level + '/' + bit) : undefined;
    const episode = description && (!id || description.signal.toUpperCase().replaceAll('.', '_') === id) ? description : undefined;
    rows.push({ source: 'control', component: signal ? signal.component : '控制', slotGroup: group, slotId: id, name,
      path, bit, state, level, blocking, value: data[field] ?? null, unit: signal ? signal.unit : undefined, episode,
      conflict: conflictField ? { path: tieredPath + '.' + conflictField, value: data[conflictField] } : undefined,
      physicalMeaning: overrides['control.' + path + '#' + bit] ?? (signal ? signal.meaning : '未映射') });
  }

  for (const group of ['fault', 'info'] as const) {
    for (const half of ['low', 'high'] as const) {
      const warningField = 'warning_flags_' + half, errorField = 'error_flags_' + half, infoField = 'info_flags_' + half;
      const warnings = unsignedWord(data[warningField]), errors = unsignedWord(data[errorField]), info = unsignedWord(data[infoField]);
      for (let index = 0; index < 64; index++) {
        const bit = index + (half === 'high' ? 64 : 0);
        if (group === 'info') {
          const active = flag(info, index);
          if (!schema?.info[bit] && !active) continue;
          add(group, bit, infoField, active === undefined ? 'unknown' : 'normal',
            active === undefined ? undefined : active ? 'INFO' : 'NONE', active === undefined ? undefined : false);
          continue;
        }
        const warning = flag(warnings, index), error = flag(errors, index);
        if (!includeBitmapZeros && !schema?.faults[bit] && !warning && !error) continue;
        if (warning && error) add(group, bit, errorField, 'unknown', undefined, undefined, warningField);
        else if (error) add(group, bit, errorField, 'abnormal', 'ERROR', true);
        else if (warning) add(group, bit, warningField, 'abnormal', 'WARNING', false);
        else if (error === false && warning === false) add(group, bit, errorField, 'normal', 'NONE', false);
        else add(group, bit, error === undefined && warning !== undefined ? warningField : errorField, 'unknown', undefined, error);
      }
    }
  }
  const level = recordedSeverity(data.severity);
  const { blocking } = tieredBlocking(data);
  rows.push({ source: 'control', component: '控制器', name: 'MPC 周期诊断', path: tieredPath + '.severity',
    value: data.severity ?? null, physicalMeaning: '控制器发布的本周期最高诊断等级。', level, blocking,
    state: level === 'ERROR' || level === 'WARNING' ? 'abnormal' : level ? 'normal' : 'unknown' });
  return rows;
}
