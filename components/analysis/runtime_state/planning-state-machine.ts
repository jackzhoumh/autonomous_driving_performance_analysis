import { t } from '../../../base/i18n/i18n';
import { initialStateId, type StateMachine, type StateNode } from './state-machine';

// OverTakeFsm::InitOverTakeFsm and ADCTrajectory::OvertakeReportState.
// The same-state action runs before UpdateStatus. A stay guard does not exit and re-enter the state.
const states = [
  ['DEFAULT', 0, '常规行驶', 'Default'], ['PREPARE', 1, '准备超车', 'Prepare'],
  ['TURN', 2, '换道驶出', 'Turn'], ['OVERTAKE', 3, '执行超车', 'Overtake'],
  ['RETURN', 4, '返回车道', 'Return'], ['HOLD', 5, '保持', 'Hold'],
  ['FINISH', 6, '完成', 'Finish'], ['FAIL', 7, '失败', 'Fail'],
] as const;
type Phase = typeof states[number][0];
type Guard = readonly [Phase, Phase, string, string];
const never = '当前源码中此守卫恒为 false。';
const changes: readonly Guard[] = [
  ['DEFAULT', 'PREPARE', '目标确认', '慢障碍连续检测计数达到该障碍类别的配置阈值。'],
  ['PREPARE', 'DEFAULT', '目标失效', '找不到超车目标，或慢障碍检测计数低于阈值。'],
  ['PREPARE', 'TURN', '开始换道', '历史超车信号有效，且规划已进入换道。'],
  ['TURN', 'RETURN', '取消驶出', '原参考线上的车辆已偏离路由车道，或换道中满足长时阻停、取消安全确认或取消超时条件。'],
  ['TURN', 'OVERTAKE', '换道结束', '取消驶出条件未触发，规划已退出换道。'],
  ['OVERTAKE', 'FINISH', '超车完成', '车辆已在路由车道，或历史超车信号撤销且存在多条参考线。'],
  ['OVERTAKE', 'FAIL', 'false', never],
  ['OVERTAKE', 'RETURN', '开始换道', '完成条件未触发，规划已进入换道。'],
  ['RETURN', 'FINISH', '换道结束', '规划已退出换道。'],
  ['RETURN', 'HOLD', 'false', never],
  ['HOLD', 'FAIL', 'false', never],
  ['HOLD', 'RETURN', 'false', never],
  ['FINISH', 'DEFAULT', '计数 ≥ 10', '完成状态的保持计数达到 10。'],
  ['FAIL', 'DEFAULT', '计数 ≥ 30', '失败状态的保持计数达到 30。'],
];

export function builtInPlanningStateMachine(): StateMachine {
  const nodes: StateNode[] = states.map(([id, value, name, stem]) => ({
    id, label: id + '\n' + t(name), values: [String(value)],
    actions: ['ADCTrajectory::' + id + ' = ' + value, 'do / ' + stem + '2' + stem,
      'FsmAction::' + stem + '2' + stem, 'FsmCondition::' + stem + '2' + stem],
  }));
  nodes.unshift({ id: initialStateId, label: initialStateId, values: [], actions: [] });
  return { title: t('规划超车决策'), states: nodes, transitions: [
    { from: initialStateId, to: 'DEFAULT', caption: '/ ' + t('初始化'), label: 'OverTakeFsm::InitOverTakeFsm()' },
    ...changes.map(([from, to, guard, detail]) => ({ from, to, guardId: from + '.' + to, caption: '[' + t(guard) + ']', label: t(detail), disabled: guard === 'false' })),
  ] };
}
