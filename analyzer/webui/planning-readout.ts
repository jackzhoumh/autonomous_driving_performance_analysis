import {t} from '../../base/i18n/i18n';
import type {AnalysisProfile} from '../../components/contracts/types';
import type {IntegrationStart} from '../../components/analysis/trajectory/integration-start';
import type {IntegrationStatus, PlanningInput} from '../../components/analysis/trajectory/planning-motion';
import type {Fields} from '../../ui/chart-readout';
import {numberText} from '../../ui/ui';

export const jerkMethods = {
  match: '匹配点加加速度', planning: '规划段首加加速度', difference: '加速度差分', x0: '规划起始点加加速度',
};

export function issueText(result?: IntegrationStatus) {
  if (!result?.issue) return '';
  if (result.stoppedAt === undefined) return t(result.issue);
  return t('积分在预测时间 {0} s 中断。', numberText(result.stoppedAt, 6)) + ' ' + t(result.issue);
}

export function inputPaths(b: AnalysisProfile['bindings'], origin: IntegrationStart | undefined,
    kind: 'position' | 'speed' | 'heading') {
  const keys = ['planTime', 'planAcceleration', 'planJerk'];
  if (kind !== 'speed') keys.push('planSpeed', 'planKappa');
  if (kind === 'position') keys.push('planTravel');
  const paths = [origin?.path, b.planningGear.path, ...keys.map(key => b.planningPoints.path + '[].' + b[key].path)];
  const fallback = origin?.fallback;
  if (fallback) {
    const fields = fallback.fields.filter(key => {
      if (kind === 'speed') return ['planSpeed', 'planAcceleration', 'planJerk'].includes(key);
      return kind === 'position' ? key !== 'planBody' && key !== 'planningBodyScalar' : key !== 'planX' && key !== 'planY';
    });
    if (fields.length) paths.push(t('起点缺项取规划节点 {0}（{1} s）', fallback.index, numberText(fallback.t, 9)) +
      ' · ' + fields.map(key => b[key].path).join(' / '));
  }
  return paths.filter((path): path is string => !!path);
}

export function planningInputs(add: Fields, input: PlanningInput, dt: number, planar: boolean) {
  add(t('段首时刻'), input.t, 's');
  add('Δt', dt, 's');
  add(t('原始规划区间'), '[' + input.index + ', ' + (input.index + 1) + '] · ' + input.left + ' → ' + input.right, 's');
  add('aᵢ', input.a, 'm/s²');
  add('jᵢ · ' + t(jerkMethods[input.jerkMethod]), input.jerk, 'm/s³');
  if (input.jerkMethod === 'difference') add('aᵢ → aᵢ₊₁ (Δa/Δt)', input.leftA + ' → ' + input.rightA, 'm/s²');
  if (!planar) return;
  add('vᵢ', input.v, 'm/s');
  add('κᵢ', input.kappa, '1/m');
  add('κᵢ → κᵢ₊₁', input.leftK + ' → ' + input.rightK, '1/m');
  add('dκ/dt = Δκ/Δt', input.dkappa, '1/(m·s)');
}

export const inputColumns = ['anchor_path', 'anchor_fallback_time_s', 'anchor_fallback_fields', 'segment_start_s', 'dt_s', 'left_plan_index', 'left_time_s', 'right_time_s',
  'segment_acceleration_mps2', 'left_acceleration_mps2', 'right_acceleration_mps2'];

export function inputValues(origin?: IntegrationStart, input?: PlanningInput, dt?: number) {
  return [origin?.path, origin?.fallback?.t, origin?.fallback?.fields.join(' '), input?.t, dt, input?.index, input?.left, input?.right, input?.a,
    input?.jerkMethod === 'difference' ? input.leftA : undefined,
    input?.jerkMethod === 'difference' ? input.rightA : undefined];
}
