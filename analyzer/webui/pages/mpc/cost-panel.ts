import { costDelta, costSumMismatch, finite } from '../../../../base/util';
import { t } from '../../../../base/i18n/i18n';
import { clearCostTable, costAmount, renderCostRows } from '../../../../ui/cost-table';
import { $, selectById } from '../../../../ui/ui';
import { mpcCostTerms } from '../../../../components/analysis/mpc/cost';
import type { MpcSolveResult } from '../../../../components/analysis/mpc/solver';
import type { RecordedMpc } from '../../../../components/analysis/mpc/recorded';
import { compareMpc } from '../../../../components/analysis/mpc/comparison';

function iterationStatus(run: MpcSolveResult, index: number) {
  if (index === 0) return t('初始解');
  const step = run.trace[index - 1]!;
  if (step.preparation !== 0 && !(run.backend === 'acados' && step.preparation === 5)) return t('准备阶段失败（返回码 {0}），显示本轮工作区代价', step.preparation);
  if (step.feedback !== 0) return t('反馈阶段失败（返回码 {0}），显示本轮工作区代价', step.feedback ?? '—');
  if (!finite(step.objective)) return t('本轮目标函数无有效数值');
  if (index < run.trace.length) return t('本轮已完成');
  if (!run.summary.success) return t('失败');
  return t(run.summary.converged ? '已收敛' : '迭代上限（未收敛）');
}

export class MpcCostPanel {
  private readonly iteration = selectById('mpcCostIteration');
  private readonly sort = selectById('mpcCostSort');
  private result?: MpcSolveResult;
  private recorded?: RecordedMpc;
  private selected = 0;
  private sortBy = 'value';

  constructor() {
    this.iteration.onchange = () => { this.selected = Number(this.iteration.value); this.draw(); };
    this.sort.onchange = () => { this.sortBy = this.sort.value; this.draw(); };
  }

  update(recorded?: RecordedMpc, result?: MpcSolveResult) {
    this.recorded = recorded;
    if (result !== this.result) this.selected = result?.trace.length ?? 0;
    this.result = result;
    this.iteration.replaceChildren(...(result ? [new Option(t('0 · 初始解'), '0'),
      ...result.trace.map(step => new Option(String(step.iteration), String(step.iteration)))] : recorded ? [new Option(t('录包最终结果'),'recorded')] : []));
    this.iteration.value = result ? String(this.selected) : recorded ? 'recorded' : '';
    this.iteration.disabled = !result;
    this.draw();
  }

  private draw() {
    const run = this.result, record = this.recorded, index = this.selected;
    $('mpcCostMeta').textContent = run
      ? [t('离线复算'), t('控制序号 {0}', run.cycle.seq ?? '—'), t('实际尝试 {0} 轮', run.trace.length)].join(' · ')
      : record ? t('录包最终结果') : '';
    $('mpcCostValues').hidden = !record && !run;
    this.sort.disabled = !record && !run;
    const compare = !!run && index > 0;
    this.sort.options[1]!.disabled = !compare;
    this.sort.value = compare ? this.sortBy : 'value';
    $('mpcCostState').textContent = run ? iterationStatus(run, index) : '';
    const body = $('mpcCostTable');
    if (!record && !run) { clearCostTable(body); return; }
    const raw = record?.summary.objective;
    $('mpcRecordedTotal').textContent = costAmount(raw) + (record?.objectiveLimited ? ' · ' + t('录包值可能已限幅') : '');
    $('mpcRecordedTotal').title = finite(raw) ? String(raw) : '';
    const notes: string[] = [];
    if (record) {
      notes.push(Object.keys(record.costComponents).length ? t('分项按同周期 ACADO 快照计算') : t('录包缺少计算分项所需的残差或逐节点权重'));
      if (finite(record.componentTotal)) notes.push(t('快照分项合计 {0}', costAmount(record.componentTotal)));
      if (record.mismatch) notes.push(t('快照合计与录包值不一致'));
      if (record.snapshotWarning) notes.push(t(record.snapshotWarning));
    }
    $('mpcRecordedCostNote').textContent = notes.join(' · ');
    const snapshots = run ? [run.initialCost, ...run.trace] : [];
    const current = snapshots[index], previous = snapshots[index - 1];
    const total = $('mpcCostTotal');
    total.textContent = run ? costAmount(current?.objective) : '—';
    total.title = finite(current?.objective) ? String(current.objective) : '';
    $('mpcCostDeltaSummary').hidden = !compare;

    $('mpcCostDelta').textContent = compare ? costAmount(costDelta(current?.objective, previous?.objective), true) : '';
    $('mpcCostMismatch').hidden = !current || !costSumMismatch(current.objective, Object.values(current.costComponents));
    const cross = record && run && index === run.trace.length ? compareMpc(record,run) : undefined;

    $('mpcCrossSummary').textContent = cross ? t('复算减录包 {0}', cross.reason ? t(cross.reason) : costAmount(cross.total,true)) : '';
    renderCostRows(body, mpcCostTerms, current?.costComponents, previous?.costComponents, compare, this.sort.value,
      { parts:record?.costComponents ?? {}, rankRecorded:!run, cross:cross?.parts, reasons:cross?.reasons });
  }
}
