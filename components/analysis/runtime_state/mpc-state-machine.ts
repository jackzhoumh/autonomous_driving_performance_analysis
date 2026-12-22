import { t } from '../../../base/i18n/i18n';
import { legacyMpcGuardRevision, mpcGuardRevision, mpcGuardRevision801d3b53f } from './state-evidence';
import { controllerStateLabels, controllerStates, initialStateId, matchingState, type StateMachine, type StateNode } from './state-machine';

type MpcState = typeof controllerStates[number][0];
type Condition = string | readonly [id: string, description: string];
type Direction = readonly [MpcState | typeof initialStateId, MpcState, string, Condition, ...Condition[]];

// MPCControllerStateMachine in modules/control/controller/mpc_controller.cc.
const actions: Record<MpcState, string> = {
  OFF: '进入时清除运行上下文、参考轨迹和求解输出，并清空运行诊断。',
  STATIONARY: '进入时清除参考轨迹和求解输出。起步前检查挡位反馈和前后轴转角。',
  STARTING: '进入时记录起步时间和可用的规划挡位，重置误差确认窗口，使用时间匹配。',
  NORMAL: '允许 MPC 求解，使用自动轨迹匹配策略。',
  STOPPING: '使用位置匹配，跟踪待切换的规划挡位和自动驾驶退出请求。',
  ERROR: '进入时锁定有效反馈挡位，缺失时取空挡，并重置求解输出。确认静止后请求 P 挡。',
};
const policies: Record<MpcState, string> = {
  OFF: '请求 P 挡，轨迹匹配为自动。',
  STATIONARY: '强制位置匹配。近端换挡等待确认时保持反馈挡位。换挡一经接受，同向运动请求持续有效时，即使距离回落也可请求目标 D/R 挡。',
  STARTING: '允许 MPC 求解。进入时清除退出和待换挡标记。',
  NORMAL: '先检查规划挡位变化，再按规划末点速度选择停车距离阈值。',
  STOPPING: '允许 MPC 求解。近端换挡期间保持反馈挡位，确认静止后经 STATIONARY 换挡。',
  ERROR: '保留进入故障前的匹配策略。退出时清理恢复诊断。',
};
const activities: Partial<Record<MpcState, string>> = {
  OFF: 'entry / 清理上下文', STATIONARY: 'entry / 清理参考', STARTING: 'entry / 起步计时',
  STOPPING: 'do / 更新换挡请求', ERROR: 'entry / 锁定挡位',
};
const takeover = ['takeover', '自动驾驶有效且已启用，出现完全接管，或纵向接管时已确认静止。'] as const;
const invalidChassisGear = ['invalid_gear', '原始底盘挡位无效、底盘挡位快照缺失，或快照中的挡位无效。'] as const;
const invalidMotionGear = ['invalid_gear', '原始底盘挡位无效、底盘挡位快照缺失或快照挡位无效，或尚未到站且原始轨迹挡位无效。'] as const;
const blockingFault = ['blocking_fault', '待处理或新出现的阻断诊断经当前状态过滤后仍有置位。到站并确认静止时，也计入仍有效的非轨迹、非求解阻断位。'] as const;
const stoppedAtStation = ['station_standstill', '已到站且已确认静止。'] as const;
const motionStop = [['automation_exit', '自动驾驶状态有效且已退出，优先于阻断诊断和到站判定。'], ['station_approach', '已到站，尚未确认静止。'], ['gear_change', '当前可用规划轨迹的有效挡位与已接受的挡位不同。']] as const;

// Both revisions have the same directed edges. Keep the older guards for
// evidence files bound to that source, including their original identifiers.
const legacyRestart = {
  stationaryStart: '自动驾驶已启用、尚未到站且已确认静止。起步理由包括首次接受轨迹或挡位、已锁存退出请求、规划换挡或有效终点距离超过取消停车阈值。当前轨迹可用、校验通过、无阻断故障，请求的 D/R 挡已确认。转角输入有效，前后轴均已对齐或等待已超时。',
  normalStop: [['endpoint_distance', '当前外部轨迹可用，且有效终点距离小于或等于停车阈值。']],
  stoppedForShift: [],
  stoppingStart: '自动驾驶已启用、未锁存退出且尚未到站。轨迹、起步参考和车辆反馈可用，校验通过且无阻断故障。规划与底盘的 D/R 挡一致、反馈已确认，且有效终点距离大于取消停车阈值。',
} as const;
const currentRestart = {
  stationaryStart: '自动驾驶已启用，未到站且已确认静止。当前轨迹可用、校验通过，除缺失参考轨迹外的阻断位均已清除，规划 D/R 挡有效且反馈已确认。已锁存退出，或尚未接受过轨迹或挡位时，可请求起步。其余情况下，运动末点要求近端换挡已接受，或有效终点距离 ≥ 1.0 m 且连续两帧同向规划已确认。非运动末点要求有效终点距离 {1} 1.6 m，或在没有近端换挡时存在待换挡或新挡位。最后要求转角输入有效，前后轴转角误差均 < 2° 或达到计算出的等待时限（上限 5 s）。',
  normalStop: [
    ['endpoint_distance', '当前外部轨迹可用，末点无运动请求，有效终点距离 {0} 1.5 m。'],
    ['moving_endpoint_distance', '当前外部轨迹可用，末点有运动请求，有效终点距离 < 0.9 m。等于阈值时保持正常行驶，除非其他停车条件已命中。'],
  ],
  stoppedForShift: [['near_shift_standstill', '近端换挡正在等待或已接受，并已确认静止。自动驾驶已启用、未锁存退出且尚未到站。当前轨迹、原始与规划挡位、起步参考及车辆反馈可用，轨迹校验通过，除缺失参考轨迹外的阻断位均已清除，目标为 D/R 挡。先进入静止状态完成换挡。']],
  stoppingStart: '自动驾驶已启用、未锁存退出且尚未到站，也没有待处理的近端换挡。当前轨迹、原始与规划挡位、起步参考及车辆反馈可用，轨迹校验通过，除缺失参考轨迹外的阻断位均已清除。规划与底盘的 D/R 挡一致且反馈已确认。终点距离须有效。运动末点要求距离 ≥ 1.0 m 且连续两帧同向规划已确认，非运动末点要求距离 {1} 1.6 m。',
} as const;

function directions(restart: typeof currentRestart | typeof legacyRestart): readonly Direction[] {
  return [
    [initialStateId, 'OFF', '/ Reset()', '初始化或复位时进入 OFF。'],
    ['OFF', 'STATIONARY', '启用就绪', '自动驾驶已启用且 P 挡反馈已确认。到站时要求车辆反馈可用，其余情况要求聚合输入可用。'],
    ['OFF', 'ERROR', '输入故障', ['invalid_gear', '原始底盘挡位或快照挡位无效、快照缺失，或未到站且原始轨迹挡位无效。若其余挡位条件满足，首次底盘快照到来前保持 OFF。'], ['station_fault', '已到站，按到站规则筛选后仍有应处理的阻断诊断。']],
    ['STATIONARY', 'OFF', '退出就绪', '自动驾驶已退出，已确认静止且 P 挡反馈已确认。'],
    ['STATIONARY', 'STARTING', '允许起步', restart.stationaryStart],
    ['STATIONARY', 'ERROR', '阻断故障', takeover, invalidChassisGear, blockingFault],
    ['STARTING', 'NORMAL', '起步完成', ['maximum_duration', '起步时钟有效，经过时间达到最长驻留时间（默认 8 s）即进入正常，此分支优先于误差确认。'], ['errors_confirmed', '达到最短驻留时间（默认 2 s）后，里程和速度误差有效，绝对值同时持续小于各自阈值（默认 0.1 m、0.1 m/s）满确认时长（默认 0.5 s）。转移时还要求起步参考和车辆反馈可用、车速有效且未确认静止。']],
    ['STARTING', 'STOPPING', '请求停车', ...motionStop],
    ['STARTING', 'STATIONARY', '到站静止', stoppedAtStation],
    ['STARTING', 'ERROR', '阻断故障', takeover, invalidMotionGear, blockingFault],
    ['NORMAL', 'STOPPING', '请求停车', ...motionStop, ...restart.normalStop],
    ['NORMAL', 'STATIONARY', '到站静止', stoppedAtStation],
    ['NORMAL', 'ERROR', '阻断故障', takeover, invalidMotionGear, blockingFault],
    ['STOPPING', 'STATIONARY', '停车完成', stoppedAtStation, ...restart.stoppedForShift, ['standstill', '已确认静止，且无需继续精确停车接近。此项在直接再起步判定之后检查。未锁存退出、精确停车与自动驾驶已启用、外部轨迹可用、规划 D/R 挡有效且有效终点距离仍大于有效精停容差时，继续接近。']],
    ['STOPPING', 'STARTING', '重新起步', restart.stoppingStart],
    ['STOPPING', 'ERROR', '阻断故障', takeover, invalidChassisGear, blockingFault, ['stopping_input_fault', '已确认静止但尚未到站，当前外部轨迹不可用、原始轨迹挡位或当前规划挡位无效，或轨迹校验失败。']],
    ['ERROR', 'STATIONARY', '自动恢复', '自动驾驶状态有效且已启用，接管故障未生效。车辆反馈可用，已确认静止及 P 挡。若曾锁存挡位故障，挡位输入还须恢复有效。'],
    ['ERROR', 'OFF', '退出恢复', '自动驾驶状态有效且已退出。车辆反馈可用，已确认静止及 P 挡。若曾锁存挡位故障，挡位输入还须恢复有效。'],
  ];
}

export type ControlStateTone = 'normal' | 'abnormal' | 'error' | 'info' | 'unknown';

const controllerStateIds: Record<string, MpcState> = Object.fromEntries(
  controllerStates.flatMap(([id, value]) => [[`MPC_CONTROLLER_STATE_${id}`, id], [id, id], [String(value), id]]),
) as Record<string, MpcState>;

const builtInStateTone: Record<MpcState, ControlStateTone> = {
  OFF: 'unknown',
  STATIONARY: 'info',
  STARTING: 'abnormal',
  NORMAL: 'normal',
  STOPPING: 'abnormal',
  ERROR: 'error',
};

function nodeLabel(id: string, name: string) {
  const label = t(name);
  return label.toUpperCase() === id ? id : id + '\n' + label;
}

export function controlStateLabel(raw: string | undefined, definition?: StateMachine): string {
  if (raw === undefined) return t('未记录');
  const name = Object.hasOwn(controllerStateLabels, raw) ? controllerStateLabels[raw] : undefined;
  if (name && (!definition || raw.startsWith('MPC_CONTROLLER_STATE_'))) return t(name);
  const node = matchingState(definition, raw);
  if (!node) return raw;
  const label = definition?.preset === 'control' && name ? nodeLabel(node.id, name) : node.label;
  return label.replaceAll('\n', ' · ');
}

export function controlStateTone(raw: string | undefined, definition?: StateMachine): ControlStateTone {
  if (raw === undefined) return 'unknown';
  const builtIn = Object.hasOwn(controllerStateIds, raw) ? controllerStateIds[raw] : undefined;
  if (builtIn && (!definition || definition.preset === 'control' || raw.startsWith('MPC_CONTROLLER_STATE_'))) {
    return builtInStateTone[builtIn];
  }
  const node = matchingState(definition, raw);
  if (!node) return builtIn ? builtInStateTone[builtIn] : 'unknown';
  const id = node.id.toUpperCase();
  if (Object.hasOwn(builtInStateTone, id)) return builtInStateTone[id as MpcState];
  return 'info';
}

export function builtInMpcStateMachine(revision?: string): StateMachine {
  const legacy = revision === legacyMpcGuardRevision;
  const previousBoundaries = revision === mpcGuardRevision801d3b53f;
  const snapshot = previousBoundaries ? mpcGuardRevision801d3b53f : mpcGuardRevision;
  const states: StateNode[] = controllerStates.map(([id, value, name]) => {
    const activity = activities[id];
    return { id, label: nodeLabel(id, name), values: [String(value)],
      actions: [`MPC_CONTROLLER_STATE_${id} = ${value}`, ...(activity ? [t(activity)] : []), t(actions[id]),
        ...(legacy ? [] : [t(policies[id])])] };
  });
  states.push({ id: initialStateId, label: initialStateId, values: [], actions: [] });
  return {
    title: t('MPC 控制器生命周期'), states,
    transitionNotes: legacy ? undefined : [
      t('MPC 源码 SHA-256 前 12 位为 {0}。表中数值采用本版默认标定。每周期最多跳转一次，依次检查接管、挡位、运动中退出自动驾驶、阻断诊断、到站及当前状态条件。ERROR 在接管检查后单独判定恢复。', snapshot.slice(0, 12)),
      t('停车与再起步的终点距离取末点与位置匹配点的里程差绝对值。当前外部规划末点速度有限且绝对值 > 0.01 m/s 时为运动末点。两帧确认要求连续两次有效运动规划发布请求同一 D/R 挡，以序号或有效时间戳识别。重复消费同一帧只计一次。'),
      t('到站由控制器本地锁存。有效车速的绝对值 ≤ 0.01 m/s 持续超过 100 ms 时确认静止。确认静止且有效车辆位置到缓存末点的直线距离 < 0.2 m 时可锁存到站，新规划末点的有效直线距离 > 1.6 m 时清除。'),
    ],
    transitions: directions(legacy ? legacyRestart : currentRestart).flatMap(([from, to, caption, ...conditions]) => conditions.map(condition => {
      const guardId = typeof condition === 'string' ? from + '.' + to : [from, to, condition[0]].join('.');
      const description = typeof condition === 'string' ? condition : condition[1];
      return { from, to, guardId: from === initialStateId ? undefined : guardId,
        caption: from === initialStateId ? caption : '[' + t(caption) + ']',
        label: t(description, previousBoundaries ? '≤' : '<', previousBoundaries ? '>' : '≥') };
    })),
  };
}
