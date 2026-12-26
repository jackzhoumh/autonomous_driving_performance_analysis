import {chartFor} from '../../../../ui/chart';
import { trackButtonWork } from '../../logging/button-timing';
import type { CycleView, LoadState } from '../../../../components/contracts/types';
import { t } from '../../../../base/i18n/i18n';
import { $, selectById } from '../../../../ui/ui';
import { clearCostTable, costAmount, renderCostRows } from '../../../../ui/cost-table';
import { costTerms, inconsistentCost, selectableCostIterations, type CostFrame } from '../../../../components/analysis/cilqr/cost';

export class CilqrCostPanel {
  private readonly trace=chartFor('costTrace',270);
  private rendered?: CostFrame;
  private traceLabel='';
  private readonly iteration = selectById('cilqrIteration');
  private readonly sort = selectById('cilqrCostSort');
  private key?: string;
  private frame?: CostFrame;
  private selected?: number;
  private sortBy = 'value';
  private version = 0;
  private pending = false;

  constructor(private readonly read: (cycleId: string) => Promise<CostFrame>, private reportLoad: (state: LoadState) => void) {
    this.iteration.onchange = () => { this.selected = Number(this.iteration.value); this.draw(this.frame); };
    this.sort.onchange = () => { this.sortBy = this.sort.value; this.draw(this.frame); };
  }

  reset() {
    this.key = undefined;
    this.frame = undefined;
    this.selected = undefined;
    this.update();
  }

  update(cycle?: CycleView, waiting = false) {
    if (!cycle) {
      this.version++;
      this.pending = false;
      this.draw(undefined, waiting ? '正在读取规划帧…' : '打开录包后查看 CILQR 代价。');
      this.reportLoad(waiting ? 'loading' : 'ready');
      return;
    }
    const planning = cycle.associations.find(a => a.role === 'planning' && a.mode === 'consumed');
    const key = planning?.messageId ?? cycle.meta.id;
    if (this.key === key && (this.frame || this.pending)) {
      this.draw(this.frame, '正在读取规划帧…');
      this.reportLoad(this.pending ? 'loading' : 'ready');
      return;
    }
    this.key = key;
    this.frame = undefined;
    this.pending = true;
    this.reportLoad('loading');
    const token = ++this.version;
    this.draw(undefined, '正在读取规划帧…');
    void trackButtonWork(this.read(cycle.meta.id).then(frame => {
      if (token !== this.version) return;
      this.pending = false;
      this.frame = frame;
      this.selected = undefined;
      this.draw(frame);
      this.reportLoad('ready');
    }).catch(() => {
      if (token !== this.version) return;
      this.pending = false;
      this.draw(undefined, '规划帧代价读取失败');
      this.reportLoad('failed');
    }));
  }

  private draw(frame?: CostFrame, message?: string) {
    const matched = !!frame && ['规划帧序号匹配', '规划起点核对通过', '按时间关联'].includes(frame.match);
    const count = frame?.attempts ?? frame?.lowerBound ?? 0;
    const metadata: string[] = [];
    if (frame?.planningSeq !== undefined) metadata.push(t('规划序号 {0}', frame.planningSeq));
    if (frame?.optimizerSeq !== undefined) metadata.push(t('CILQR 帧 {0}', frame.optimizerSeq));
    if (frame) metadata.push(t(frame.match));
    if (matched && frame) metadata.push(frame.attempts !== undefined ? t('实际尝试 {0} 轮', count)
      : frame.lowerBound !== undefined ? t('至少尝试 {0} 轮', count) : t('尝试次数未记录'));
    $('cilqrCostMeta').textContent = frame ? metadata.join(' · ') : t(message ?? '正在读取规划帧…');
    const indices = matched && frame ? selectableCostIterations(frame) : [];
    const selected = this.selected !== undefined && indices.includes(this.selected) ? this.selected : indices.at(-1);
    this.iteration.replaceChildren(...indices.map(i => new Option(i === 0 ? t('0 · 初始解') : String(i), String(i))));
    this.iteration.disabled = selected === undefined;
    this.iteration.value = selected === undefined ? '' : String(selected);
    const row = selected === undefined ? undefined : frame?.rows[selected];
    const label=t('各轮总代价');
    if (this.rendered!==frame || this.traceLabel!==label) {
      this.rendered=frame;
      this.traceLabel=label;
      const points=indices.map(x=>{
        const item=frame!.rows[x];
        return {x,y:item?.conflict ? NaN : item?.total ?? NaN,note:item && t(item.status)};
      });
      $('costPath').hidden=!points.some(p=>Number.isFinite(p.y));
      this.trace.reading={context:frame,clock:'iteration',unit:'',onPick:(_,point)=>{
        if (this.frame!==frame || point.x===this.selected) return;
        this.selected=point.x;
        this.draw(frame);
      }};
      this.trace.set(points.length ? [{id:'total',label,color:'var(--blue)',points,
        provenance:t('实录各轮总代价，缺失或冲突时断开。')}] : [],[t('迭代轮次'),'Total Cost']);
    }
    this.trace.setCursor(selected);
    const previous = selected === undefined ? undefined : frame?.rows[selected - 1];
    $('cilqrIterationState').textContent = selected === undefined ? '' : t(row?.conflict ? '同轮代价记录冲突，已停用差值' : row?.status ?? '已尝试，明细未记录');
    $('cilqrIterationState').title = row?.conflict ? JSON.stringify(row.conflict) : '';
    $('cilqrTotal').textContent = selected === undefined ? '—' : costAmount(row?.total);
    $('cilqrTotal').title = String(row?.total ?? '');
    const compare = selected !== undefined && selected > 0;
    $('cilqrDeltaSummary').hidden = !compare;
    $('cilqrTotalDelta').textContent = compare ? costAmount(row?.deltas?.total, true) : '';

    this.sort.disabled = selected === undefined;
    this.sort.options[1]!.disabled = !compare;
    this.sort.value = compare ? this.sortBy : 'value';
    $('cilqrCostMismatch').hidden = !inconsistentCost(row);
    const summary = $('cilqrFinalSummary');
    summary.hidden = !matched || frame?.final === undefined || Object.entries(frame.rows).some(([id, data]) => Number(id) > 0 && data.total !== undefined);
    summary.textContent = summary.hidden ? '' : t('帧级最终总代价 {0}', costAmount(frame?.final));
    const body = $('cilqrCostTable');
    if (selected === undefined) clearCostTable(body);
    else renderCostRows(body, costTerms, row?.parts, previous?.parts, compare, this.sort.value, undefined, row?.deltas);
  }
}
