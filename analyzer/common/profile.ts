import {bindingUnits} from '../../components/analysis/statistics/signals';
import {defaultInspection, inspectionSettings} from '../../components/analysis/obstacles/model';
import validStructure from './profile-structure.generated.mjs';
import { defaultLogSettings, readLogSettings } from '../../components/logging/runtime-log';
import { headingSeriesLabels, message, t, UiError } from '../../base/i18n/i18n';
import catalog from '../../components/recording/catalog.json';
import legacyCatalog from '../../components/recording/legacy-control-catalog.json';
import { normalizeTabLayout, type TabLayout } from './tab-layout';
import { CILQR_INITIAL_STATE_PATH, positionMatchTimePath } from '../../components/analysis/trajectory/integration-start';
import { type AnalysisProfile, type AnalysisTab, type Binding, type FaultRule, type SourceProfile, integrationAnchors, integrationSettingKeys } from '../../components/contracts/types';
import {poseDurationDefault, validPoseDuration} from '../../components/analysis/localization/pose';

const source = (topics: string[], type: string, maxAge: number, header = 'header'): SourceProfile => ({ topics, type, maxAge, header, timestamp: header + '.timestamp_sec', sequence: header + '.sequence_num', timeUnit: 's' });
const binding = (source: string, path: string, label: string, unit = '', frame: Binding['frame'] = 'none', meaning = label): Binding => ({ source, path, label, meaning, unit, frame });
const raw = 'debug.simple_mpc_debug.raw_input_debug.';
const initial = raw + 'initial_state.';
function fieldsOf(role: string, prefix = '') {
  return (path: string, label: string, unit = '', frame: Binding['frame'] = 'none', meaning = label) =>
    binding(role, prefix + path, label, unit, frame, meaning);
}
const controlDebug = fieldsOf('control', 'debug.simple_mpc_debug.');
const initialState = fieldsOf('control', initial);
const solverReference = fieldsOf('control', raw + 'solver_reference_point.');
const chassis = fieldsOf('chassis');
const pose = fieldsOf('localization', 'pose.');
const plannedPoint = fieldsOf('planningPoint');
const targetPoint = fieldsOf('targetPoint');
const referencePoint = fieldsOf('referencePoint');
const rules: FaultRule[] = [
  { source: 'control', path: 'debug.mpc_fault_debug.has_fault', label: '控制故障状态', kind: 'value', normal: [false] },
  { source: 'control', path: 'debug.mpc_fault_debug.has_blocking_fault', label: '控制阻断状态', kind: 'value', normal: [false] },
  ...[['fault_flags_low', 0], ['fault_flags_high', 64]].map(([name, offset]) => ({ source: 'control', path: 'debug.mpc_fault_debug.' + name, label: '控制故障位', kind: 'bitmap' as const, normal: [], dictionary: 'control', offset: Number(offset) })),
  ...['predicted_state_horizon_reasons', 'control_output_horizon_reasons'].map(name => ({ source: 'control', path: raw + 'solver_status.' + name, label: name, kind: 'bitmap' as const, normal: [], dictionary: 'reasons', offset: 0 })),
  { source: 'control', path: raw + 'solver_status', label: '求解诊断', kind: 'tree', normal: [] },
  { source: 'control', path: raw + 'trajectory_match', label: '轨迹匹配诊断', kind: 'tree', normal: [] },
  { source: 'planning', path: 'estop', label: '规划停车状态', kind: 'tree', normal: [] },
  { source: 'planning', path: 'replan_reason', label: '重规划原因', kind: 'value', normal: [''] },
  { source: 'cilqr', path: 'optimization', label: '规划求解诊断', kind: 'tree', normal: [] },
  { source: 'cilqr', path: 'fallback', label: '规划回退', kind: 'tree', normal: [] },
  { source: 'cilqr', path: 'quality_guard', label: '规划质量检查', kind: 'tree', normal: [] },
  ...['whole_err_level', 'b2v_fault_level', 'error_code', 'chassis_error_mask'].map(path => ({ source: 'chassis', path, label: path, kind: 'value' as const, normal: [0, 'NO_ERROR', 'FAULT_NONE', 'FAULT_NO_ERROR', 'NO_FAULT'] })),
  { source: 'localization', path: 'status_type', label: '定位状态', kind: 'value', normal: ['NORMAL'] },
  ...['msf_status', 'sensor_status'].map(path => ({ source: 'localization', path, label: path, kind: 'tree' as const, normal: [] })),
  ...['monitor', 'monitorArm'].map(source => ({ source, path: 'fault_data', label: '监控故障列表', kind: 'tree' as const, normal: [] })),
  ...['components', 'hmi_modules', 'other_components', 'require_emergency_stop', 'passenger_msg'].map(path => ({ source: 'system', path, label: path, kind: 'tree' as const, normal: [] })),
  { source: 'monitorLog', path: 'item', label: '监控事件', kind: 'tree', normal: [] },
];
export const DEFAULT_PROFILE: AnalysisProfile = {
  version: 1, name: 'Century 当前源码 ' + catalog.sourceHash.slice(0, 12) + '（录制版本待核对）',
  obstacleInspection: defaultInspection,
  sources: {
    control: source(['/century/control'], 'century.control.ControlCommand', .2),
    planning: source(['/century/planning'], 'century.planning.ADCTrajectory', .5),
    aeb: source(['/century/planning/planning_aeb'], 'century.planning.AebResult', .5),
    chassis: source(['/century/canbus/chassis'], 'century.canbus.Chassis', .2),
    localization: source(['/century/loc/pose'], 'century.localization.LocalizationEstimate', .2),
    cilqr: { ...source(['/century/planning/cilqr_debug'], 'century.planning.CilqrDebugInfo', .5, 'metadata'), timestamp: 'metadata.event_timestamp_sec' },
    cilqrMetrics: { topics: ['/century/planning/cilqr_metrics'], type: 'century.planning.CilqrMetrics', maxAge: .5,
      header: '', timestamp: 'event_timestamp_sec', sequence: 'sequence_num', timeUnit: 's' },
    monitor: source(['/century/monitor/monitor_data_x86'], 'century.monitor.MonitoredData', 5),
    monitorArm: source(['/century/monitor/monitor_data_aarch'], 'century.monitor.MonitoredData', 5),
    system: source(['/century/monitor/system_status'], 'century.monitor.SystemStatus', 5),
    monitorLog: source(['/century/monitor'], 'century.common.monitor.MonitorMessage', 5),
    perception: source(['/century/perception/obstacles'], 'century.perception.PerceptionObstacles', .5),
    prediction: source(['/century/prediction'], 'century.prediction.PredictionObstacles', .5),
  },
  bindings: {
    solveTime: initialState('control_timestamp_sec', '求解时间', 's'),
    anchorX: initialState('x_m', '自车原点 X', 'm', 'map'),
    anchorY: initialState('y_m', '自车原点 Y', 'm', 'map'),
    anchorHeading: initialState('body_heading_rad', '自车原点车身航向', 'rad', 'map'),
    state: controlDebug('controller_state', '控制状态'),
    planningState: binding('planning', 'overtake_state', '规划超车状态'),
    chassisState: chassis('driving_mode', '底盘驾驶模式'),
    localizationState: binding('localization', 'status_type', '定位状态类型'),
    localizationPoseX: pose('position.x', '定位位置 X', 'm', 'map'),
    localizationPoseY: pose('position.y', '定位位置 Y', 'm', 'map'),
    localizationPoseZ: pose('position.z', '定位位置 Z', 'm', 'map'),
    localizationBodyHeading: pose('heading', '定位输出车身航向角', 'rad', 'map'),
    localizationPoseYaw: pose('euler_angles.z', '定位偏航角 Yaw', 'rad', 'map'),
    localizationPosePitch: pose('euler_angles.y', '定位俯仰角 Pitch', 'rad'),
    localizationPoseRoll: pose('euler_angles.x', '定位横滚角 Roll', 'rad'),
    localizationVelocityX: pose('linear_velocity.x', '定位线速度 X', 'm/s', 'ego'),
    localizationVelocityY: pose('linear_velocity.y', '定位线速度 Y', 'm/s', 'ego'),
    localizationVelocityZ: pose('linear_velocity.z', '定位线速度 Z', 'm/s', 'ego'),
    localizationOmegaX: pose('angular_velocity_vrf.x', '定位角速度 X', 'rad/s', 'ego'),
    localizationOmegaY: pose('angular_velocity_vrf.y', '定位角速度 Y', 'rad/s', 'ego'),
    localizationOmegaZ: pose('angular_velocity_vrf.z', '定位角速度 Z', 'rad/s', 'ego'),
    localizationChassisSpeed: chassis('speed_mps', '底盘整车速度', 'm/s'),
    localizationChassisGear: chassis('gear_location', '位姿递推底盘挡位'),
    cilqrState: binding('cilqr', 'optimization.result_status', 'CILQR 求解状态'),
    monitorState: binding('monitor', '', '监控 x86 状态'),
    monitorArmState: binding('monitorArm', '', '监控 ARM 状态'),
    systemState: binding('system', '', '系统监控状态'),
    monitorLogState: binding('monitorLog', '', '监控日志状态'),
    consumedPlanning: binding('control', 'debug.input_debug.trajectory_header', '消费的规划消息头'),
    consumedAeb: binding('control', 'debug.input_debug.aeb_header', '消费的 AEB 消息头'),
    consumedChassis: binding('control', 'debug.input_debug.canbus_header', '消费的底盘消息头'),
    consumedLocalization: binding('control', 'debug.input_debug.localization_header', '消费的定位消息头'),
    matchMode: binding('control', raw + 'trajectory_match.selected_mode', '参考匹配模式'),
    referenceSource: binding('control', raw + 'trajectory_match.trajectory_source', '参考轨迹来源'),
    timeMatchPoint: binding('control', raw + 'trajectory_match.time_match_point', '时间匹配点'),
    positionMatchPoint: binding('control', raw + 'trajectory_match.position_match_point', '位置匹配点'),
    positionMatchTime: binding('control', positionMatchTimePath, '位置匹配参考起点', 's'),
    bodyError: controlDebug('body_heading_error_rad', '车身航向误差', 'rad'),
    travelError: controlDebug('traj_heading_error_rad', '轨迹航向误差', 'rad'),
    bodyRateError: binding('control', '', '车身航向角变化率误差', 'rad/s'),
    travelRateError: controlDebug('traj_heading_rate_error', '轨迹航向角变化率误差', 'rad/s'),
    mpcAvailable: binding('control', 'debug.lqr_mpc_arbitration_debug.mpc_available', 'MPC 候选可用'),
    frontMpcSpeedCommand: controlDebug('steady_state_speed_integral_debug.mpc_candidate_speed_mps', '前轴 MPC 候选速度', 'm/s'),
    rearMpcSpeedCommand: controlDebug('steady_state_speed_integral_debug.mpc_candidate_speed_mps', '后轴 MPC 候选速度', 'm/s'),
    frontMpcCommand: binding('control', '', '前轴 MPC 候选执行器转角', 'deg'),
    rearMpcCommand: binding('control', '', '后轴 MPC 候选执行器转角', 'deg'),
    frontArbitrationAngle: binding('control', 'debug.lqr_mpc_arbitration_debug.mpc_front_steering_angle', '前轴 MPC 仲裁比较角', 'deg'),
    rearArbitrationAngle: binding('control', 'debug.lqr_mpc_arbitration_debug.mpc_rear_steering_angle', '后轴 MPC 仲裁比较角', 'deg'),
    frontAppliedOffset: binding('control', '', '前轴本周期实际应用的转角零偏', 'deg'),
    rearAppliedOffset: binding('control', '', '后轴本周期实际应用的转角零偏', 'deg'),
    lateralError: controlDebug('lateral_error', '横向误差', 'm'),
    speedError: controlDebug('speed_error', '速度误差', 'm/s'),
    longitudinalError: controlDebug('longitudinal_error', '纵向误差', 'm'),
    chassisWalkingMode: chassis('current_walking_mode', '底盘行走模式'),
    finalController: binding('control', 'lqr_mpc_selected_controller', '最终选中控制器'),
    stationError: controlDebug('station_error', '里程误差', 'm'),
    accelerationError: controlDebug('acceleration_error', '加速度误差', 'm/s2'),
    frontTrackingError: controlDebug('front_steering_angle_error_rad', '前轴控制参考转角误差', 'rad'),
    rearTrackingError: controlDebug('rear_steering_angle_error_rad', '后轴控制参考转角误差', 'rad'),
    frontRateReference: solverReference('front_wheel_angle_rate_radps', '前轴参考转角变化率', 'rad/s'),
    rearRateReference: solverReference('rear_wheel_angle_rate_radps', '后轴参考转角变化率', 'rad/s'),
    frontSpeedCommand: binding('control', 'target_torque_2axis', '前驱动轴速度指令', 'm/s'),
    rearSpeedCommand: binding('control', 'target_torque_3axis', '后驱动轴速度指令', 'm/s'),
    frontSpeedFeedback: chassis('front_drive_wheel_speed', '前驱动轴实测速度', 'm/s'),
    rearSpeedFeedback: chassis('back_drive_wheel_speed', '后驱动轴实测速度', 'm/s'),
    frontLeftAngle: chassis('bridge_1_left_wheel_angle', '前轴左轮实测转角', 'deg'),
    frontRightAngle: chassis('bridge_1_right_wheel_angle', '前轴右轮实测转角', 'deg'),
    rearLeftAngle: chassis('bridge_4_left_wheel_angle', '后轴左轮实测转角', 'deg'),
    rearRightAngle: chassis('bridge_4_right_wheel_angle', '后轴右轮实测转角', 'deg'),
    initialFront: initialState('front_wheel_angle_rad', '初始前轮角', 'rad'),
    initialRear: initialState('rear_wheel_angle_rad', '初始后轮角', 'rad'),
    initialSpeed: initialState('velocity_mps', '初始速度', 'm/s'),
    initialAcceleration: initialState('acceleration_mps2', '初始加速度', 'm/s2'),
    stateWeights: controlDebug('matrix_q_updated', '记录的状态权重 Q'),
    controlWeights: controlDebug('matrix_r_updated', '记录的控制权重 R'),
    acadoInformation: binding('control', raw + 'acado_information', '本次求解的 ACADO 数组快照', '', 'none', 'acado_sprintInformation2 打印的整表或分行文本'),
    solverStatus: binding('control', raw + 'solver_status', '本次求解状态'),
    firstReferenceTravel: { ...solverReference('traj_heading_rad', '首节点控制参考轨迹航向', 'rad', 'ego'), reverseOffset: Math.PI },
    matchedReference: binding('control', raw + 'solver_reference_point', '记录的首节点参考'),
    bodyReferenceRelative: solverReference('body_heading_rad', '首节点相对车身参考', 'rad', 'ego'),
    frontReference: solverReference('front_wheel_angle_rad', '前轮参考角', 'rad'),
    rearReference: solverReference('rear_wheel_angle_rad', '后轮参考角', 'rad'),
    frontCommand: binding('control', 'target_steering_angle_1axis', '最终前轮命令', 'deg'),
    rearCommand: binding('control', 'target_steering_angle_4axis', '最终后轮命令', 'deg'),
    frontFeedback: binding('control', raw + 'raw_vehicle.front_axle_average_wheel_angle_deg', '前轮原始反馈', 'deg'),
    rearFeedback: binding('control', raw + 'raw_vehicle.rear_axle_average_wheel_angle_deg', '后轮原始反馈', 'deg'),
    rawBody: binding('control', raw + 'raw_vehicle.localization_body_heading_rad', '定位原始车身航向', 'rad', 'map'),
    jerkLower: binding('control', raw + 'initial_control.jerk_lower_bound_mps3', '记录的加加速度下界', 'm/s3'),
    jerkUpper: binding('control', raw + 'initial_control.jerk_upper_bound_mps3', '记录的加加速度上界', 'm/s3'),
    frontRateLower: binding('control', raw + 'initial_control.front_wheel_angle_rate_lower_bound_radps', '记录前轮变化率下界', 'rad/s'),
    frontRateUpper: binding('control', raw + 'initial_control.front_wheel_angle_rate_upper_bound_radps', '记录前轮变化率上界', 'rad/s'),
    rearRateLower: binding('control', raw + 'initial_control.rear_wheel_angle_rate_lower_bound_radps', '记录后轮变化率下界', 'rad/s'),
    rearRateUpper: binding('control', raw + 'initial_control.rear_wheel_angle_rate_upper_bound_radps', '记录后轮变化率上界', 'rad/s'),
    planningPoints: binding('planning', 'trajectory_point', '规划期望轨迹序列'),
    cilqrInitialState: binding('planning', CILQR_INITIAL_STATE_PATH, '规划积分初始状态', '', 'map'),
    planningTime: binding('planning', 'header.timestamp_sec', '规划时间戳', 's'),
    planningDiagonal: binding('planning', 'need_diagonal', '轨迹模式（普通 / 斜行）', '', 'none', '规划轨迹模式。真值表示斜行，假值表示普通。缺少字段或可靠规划消息时显示未知。'),
    planningReplan: binding('planning', 'is_replan', '是否重规划', '', 'none', '规划发布的重规划标记。连续重规划按同一来源的规划帧取首尾。'),
    aebWarningLevel: binding('aeb', 'warning_level', 'AEB 告警等级', '', 'none', 'AEB 结果中记录的 LOW、MEDIUM、HIGH 均计入同一连续告警段。'),
    planningGear: binding('planning', 'gear', '规划挡位'),
    planningBodyScalar: binding('planning', 'diagonal_heading', '旧版整帧斜行航向', 'rad'),
    planningAnchorX: binding('planning', '', '规划原生自车坐标原点 X', 'm', 'map'),
    planningAnchorY: binding('planning', '', '规划原生自车坐标原点 Y', 'm', 'map'),
    planningAnchorHeading: binding('planning', '', '规划原生自车坐标原点航向', 'rad', 'map'),
    planX: plannedPoint('path_point.x', '规划 X', 'm', 'map'),
    planY: plannedPoint('path_point.y', '规划 Y', 'm', 'map'),
    planTime: plannedPoint('relative_time', '规划点相对时间', 's'),
    planBody: { ...plannedPoint('diagonal_heading', '规划输出车身航向角', 'rad', 'map'), reverseOffset: Math.PI },
    planTravel: plannedPoint('path_point.theta', '规划输出轨迹航向角', 'rad', 'map'),
    planStation: plannedPoint('path_point.s', '规划纵向距离', 'm'),
    planSpeed: plannedPoint('v', '规划速度', 'm/s'),
    planAcceleration: plannedPoint('a', '规划加速度', 'm/s2'),
    planJerk: { ...plannedPoint('da', '规划加加速度', 'm/s3'), defaultValue: 0 },
    planKappa: plannedPoint('path_point.kappa', '规划曲率', '1/m'),
    targetPoints: controlDebug('optimized_trajectory', '控制目标轨迹序列'),
    targetX: targetPoint('path_point.x', '控制目标 X', 'm', 'map'),
    targetY: targetPoint('path_point.y', '控制目标 Y', 'm', 'map'),
    targetTime: targetPoint('relative_time', '目标节点相对时间', 's'),
    targetBody: targetPoint('path_point.theta', '控制目标车身航向角', 'rad', 'map'),
    targetTravel: targetPoint('', '控制目标轨迹航向角（直接字段）', 'rad', 'map'),
    targetSlip: targetPoint('', '目标节点侧偏角', 'rad'),
    targetFront: targetPoint('', '目标节点前轮角', 'rad'),
    targetRear: targetPoint('', '目标节点后轮角', 'rad'),
    targetSpeed: targetPoint('v', '控制目标速度', 'm/s'),
    targetAcceleration: targetPoint('a', '控制目标有符号加速度', 'm/s2'),
    targetKappa: targetPoint('path_point.kappa', '控制目标车身曲率', '1/m'),
    referencePoints: binding('control', '', '完整控制参考序列（存在时优先读取）'),
    referenceX: referencePoint('x_m', '控制参考 X', 'm', 'ego'),
    referenceY: referencePoint('y_m', '控制参考 Y', 'm', 'ego'),
    referenceBody: referencePoint('body_heading_rad', '控制参考车身航向角', 'rad', 'ego'),
    referenceTravel: { ...referencePoint('traj_heading_rad', '控制参考轨迹航向角', 'rad', 'ego'), reverseOffset: Math.PI },
    referenceSpeed: referencePoint('velocity_mps', '控制参考节点有符号速度', 'm/s'),
    referenceAcceleration: referencePoint('acceleration_mps2', '控制参考节点有符号加速度', 'm/s2'),
    referenceFront: referencePoint('front_wheel_angle_rad', '控制参考节点前轴转角', 'rad'),
    referenceRear: referencePoint('rear_wheel_angle_rad', '控制参考节点后轴转角', 'rad'),
    referenceSlip: referencePoint('slip_angle_rad', '控制参考节点侧偏角', 'rad'),
    referenceKappa: referencePoint('', '控制参考节点车身曲率', '1/m'),
    referenceTime: referencePoint('relative_time', '控制参考节点时间', 's'),
  },
  labels: headingSeriesLabels,
  faults: rules,
  timingSignals: [],
  dictionaries: { control: legacyCatalog.faults, reasons: catalog.reasons, physical: {} },
  defaults: { step: .1, nodes: 31, frontLength: 4.65, rearLength: 4.65, cacheMiB: 192, tooltipDelaySec: 1, localizationPoseDurationSec: poseDurationDefault, logging: defaultLogSettings,
    trajectoryIntegrationAnchor: 'planning', headingIntegrationAnchor: 'planning', speedIntegrationAnchor: 'planning' },
};
export function profileName(name: string) {
  const builtIn = /^Century 当前源码 ([a-f\d]{12})（录制版本待核对）$/.exec(name);
  return builtIn ? t('Century 当前源码 {0}（录制版本待核对）', builtIn[1]) : name;
}
export function readProfileDocument(value: unknown, currentLayout: TabLayout, defaultOrder: readonly AnalysisTab[]) {
  const { tabLayout, mascot, profileFileVersion: _format, integrity: _checksum, ...profile } = (value ?? {}) as AnalysisProfile &
    { tabLayout?: unknown; mascot?: unknown; profileFileVersion?: unknown; integrity?: unknown };
  return {
    profile: validateProfile(profile),
    tabLayout: tabLayout === undefined ? currentLayout : normalizeTabLayout(tabLayout, defaultOrder),
    mascot,
  };
}
export function validateProfile(value: unknown): AnalysisProfile {
  const p = value as AnalysisProfile;
  if (!validStructure(value)) throw Error('配置结构不完整，需 version=1、sources、bindings、faults、dictionaries。');
  for (const [role, s] of Object.entries(p.sources)) if (!Array.isArray(s.topics) || s.topics.some(t => typeof t !== 'string') || !Number.isFinite(s.maxAge) || s.maxAge < 0 || typeof s.timestamp !== 'string' || typeof s.sequence !== 'string' || !['s', 'ms', 'ns'].includes(s.timeUnit ?? 's')) throw new UiError(message('无效消息源 {0}', role));
  for (const [key, b] of Object.entries(p.bindings)) {
    if (!b || typeof b.path !== 'string' || typeof b.source !== 'string' || !['map', 'ego', 'none'].includes(b.frame) || (b.reverseOffset != null && !Number.isFinite(b.reverseOffset))) throw new UiError(message('无效字段绑定 {0}', key));
    const allowed = bindingUnits(DEFAULT_PROFILE.bindings[key]);
    if (allowed && !allowed.includes(b.unit)) throw new UiError(message('信号 {0} 的单位应为 {1}', key, allowed.join(' / ')));
    if (DEFAULT_PROFILE.bindings[key] && b.source !== DEFAULT_PROFILE.bindings[key]!.source) throw new UiError(message('{0} 的语义来源角色固定，请在消息源设置中修改对应主题。', key));
  }
  for (const prefix of ['plan','target','reference','planningAnchor','anchor','localizationPose']) {
    const [x,y] = ['X','Y'].map(axis => p.bindings[prefix+axis] ?? DEFAULT_PROFILE.bindings[prefix+axis]);
    if (x?.path && y?.path && x.frame !== y.frame) throw new UiError(message('信号 {0} 的 X、Y 坐标系不一致', prefix));
  }
  for (const r of p.faults) if (!p.sources[r.source] || typeof r.path !== 'string' || !['value', 'tree', 'bitmap'].includes(r.kind) || !Array.isArray(r.normal) || (r.physicalMeaning != null && typeof r.physicalMeaning !== 'string')) throw new UiError(message('无效故障规则 {0}', String(r.path)));
  if (p.timingSignals !== undefined && (!Array.isArray(p.timingSignals) || p.timingSignals.some(signal =>
    !signal || [signal.topic, signal.path, signal.label, signal.component].some(v => typeof v !== 'string' || !v.trim()) ||
    !['component', 'planning', 'control'].includes(signal.group) || !['s', 'ms', 'us', 'ns'].includes(signal.unit)))) {
    throw Error('耗时字段配置无效，请检查 timingSignals 的来源、路径、分类和单位');
  }
  const timingUnits = new Map<string, string>();
  for (const signal of p.timingSignals ?? []) {
    const id = JSON.stringify([signal.topic,signal.path]);
    const expected = timingUnits.get(id) ?? (/^(?:latency_stats\..*|timing\..*|debug\.simple_mpc_debug\.raw_input_debug\.solver_status\..*)_ms(?:\[\d+\])?$/.test(signal.path) ? 'ms' : undefined);
    if (expected && signal.unit !== expected) throw new UiError(message('耗时字段 {0} 的来源单位冲突', signal.path));
    timingUnits.set(id,signal.unit);
  }
  for (const [name, mapping] of Object.entries(p.dictionaries)) {
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) || Object.values(mapping).some(v => typeof v !== 'string')) throw new UiError(message('无效诊断字典 {0}', name));
  }
  if (![p.defaults?.step, p.defaults?.frontLength, p.defaults?.rearLength, p.defaults?.cacheMiB].every(Number.isFinite) || !(p.defaults?.step > 0) || !Number.isInteger(p.defaults.nodes) || p.defaults.nodes < 2 || p.defaults.nodes > 10000 || !(p.defaults.frontLength > 0) || !(p.defaults.rearLength > 0) || p.defaults.cacheMiB < 16 || p.defaults.cacheMiB > 1024) throw Error('默认预测域、轴距或缓存配置无效。');
  const { logging, tooltipDelaySec, trajectoryHelpDelaySec, trajectoryIntegrationAnchor, headingIntegrationAnchor, speedIntegrationAnchor, ...defaults } = p.defaults as AnalysisProfile['defaults'] & { trajectoryHelpDelaySec?: number };
  const poseDuration = defaults.localizationPoseDurationSec === undefined ? poseDurationDefault : defaults.localizationPoseDurationSec;
  if (!validPoseDuration(poseDuration)) throw new UiError(message('请输入有效的正数时长（秒）。'));
  const anchors = { trajectoryIntegrationAnchor, headingIntegrationAnchor, speedIntegrationAnchor };
  for (const key of integrationSettingKeys) {
    if (anchors[key] === undefined) anchors[key] = DEFAULT_PROFILE.defaults[key];
    else if (typeof anchors[key] !== 'string' || !Object.hasOwn(integrationAnchors, anchors[key])) throw new UiError(message('积分起点配置无效。请选位置匹配点、时间匹配点或规划起始点。'));
  }
  // The former default could be saved when applying unrelated settings.
  const legacyDelay = trajectoryHelpDelaySec === .5 ? undefined : trajectoryHelpDelaySec;
  const delay = tooltipDelaySec === undefined ? legacyDelay : tooltipDelaySec;
  if (delay !== undefined && (!Number.isFinite(delay) || delay < 0 || delay * 1000 > 2147483647)) {
    throw new UiError(message('悬停提示延迟超出浏览器计时范围。'));
  }
  // Configuration is declarative only; data paths never execute JavaScript.
  // Keep the stock key order when editable JSON omits the fixed labels, including for layout-only comparisons.
  const migrated = structuredClone({ ...DEFAULT_PROFILE, ...p, obstacleInspection: inspectionSettings(p.obstacleInspection), sources: { ...p.sources,
    perception: p.sources.perception ?? DEFAULT_PROFILE.sources.perception!, prediction: p.sources.prediction ?? DEFAULT_PROFILE.sources.prediction!, aeb: p.sources.aeb ?? DEFAULT_PROFILE.sources.aeb!, cilqrMetrics: p.sources.cilqrMetrics ?? DEFAULT_PROFILE.sources.cilqrMetrics! }, timingSignals: p.timingSignals ?? [], bindings: { ...DEFAULT_PROFILE.bindings, ...p.bindings }, labels: headingSeriesLabels,
    defaults: { ...defaults, tooltipDelaySec: delay ?? DEFAULT_PROFILE.defaults.tooltipDelaySec, localizationPoseDurationSec: poseDuration, logging: readLogSettings(logging), ...anchors } });
  // Upgrade exact stock wording while preserving profile-specific names and mappings.
  const legacyLabels: Record<string, string> = {
    planningDiagonal: '轨迹模式（八字 / 斜行）', jerkLower: '记录 jerk 下界',
    jerkUpper: '记录 jerk 上界', planJerk: '规划 jerk', planTravel: '规划输出期望轨迹航向角',
  };
  for (const [key, label] of Object.entries(legacyLabels)) {
    const mapping = migrated.bindings[key], current = DEFAULT_PROFILE.bindings[key];
    if (mapping.label === label) mapping.label = current.label;
    if (mapping.meaning === label) mapping.meaning = current.meaning;
  }
  if (migrated.bindings.planningDiagonal.meaning === '规划轨迹模式：true 为斜行，false 为八字；字段缺失或无可靠规划消息时显示未知。') {
    migrated.bindings.planningDiagonal.meaning = DEFAULT_PROFILE.bindings.planningDiagonal.meaning;
  }
  for (const rule of migrated.faults) {
    if (['monitor', 'monitorArm'].includes(rule.source) && rule.path === 'fault_data' && rule.label === 'Monitor 故障列表') {
      rule.label = '监控故障列表';
    }
    if (rule.source === 'monitorLog' && rule.path === 'item' && rule.label === 'Monitor 事件') rule.label = '监控事件';
  }
  migrated.dictionaries.physical ??= {};
  const control = migrated.dictionaries.control;
  const legacyName = 'Century 当前源码 ' + legacyCatalog.sourceHash.slice(0, 12) + '（录制版本待核对）';
  if ((p.name === DEFAULT_PROFILE.name || p.name === legacyName) && control && !Object.hasOwn(control, '62')) {
    const current = DEFAULT_PROFILE.dictionaries.control;
    const oldSlots = Object.keys(current).filter(k => k !== '62');
    if (Object.keys(control).length === oldSlots.length && oldSlots.every(k => control[k] === current[k])) control['62'] = current['62'];
  }
  return migrated;
}
