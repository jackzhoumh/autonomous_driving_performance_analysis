import { $, inputById, selectById, textareaById } from '../../../../ui/ui';
import { errorNotice, t, translate } from '../../../../base/i18n/i18n';
import { mpcCostKeys, mpcCostTerms } from '../../../../components/analysis/mpc/cost';
import { constraintFields, readOverrides, type Constraint, type Options, type Overrides, type Variant } from '../../../../components/analysis/mpc/parameters';
import type { RecordedMpc } from '../../../../components/analysis/mpc/recorded';

const units = ['m','m','rad','rad','m/s','m/s²','rad','rad','rad','rad','m/s³','rad/s','rad/s'];
const sources = { snapshot:'录包快照', recorded:'录包字段', default:'配置默认值', missing:'无数据' } as const;
type Entry = { key: string; label: string; unit: string; input: HTMLInputElement; caption: HTMLElement; base: HTMLElement; weightIndex?: number };

export class MpcParameterEditor {
  private entries: Entry[] = [];
  private draft: Overrides = {};
  private invalid?: unknown;
  private recorded?: RecordedMpc;
  private readonly json = textareaById('solverBounds');
  readonly variant = selectById('solverVariant');
  readonly multiplier = inputById('solverMultiplier');
  readonly iterations = inputById('solverIterations');

  constructor(private readonly changed: () => void) {
    for (const [i,key] of mpcCostKeys.entries()) this.add('mpcWeightFields',key,mpcCostTerms[key],units[i]!,i);
    for (const [key,[label,unit]] of Object.entries(constraintFields)) this.add('mpcLimitFields',key,label,unit);
    this.json.oninput = () => {
      try { this.draft = readOverrides(JSON.parse(this.json.value)); this.invalid = undefined; this.syncFields(); }
      catch (err) { this.invalid = err instanceof SyntaxError ? Error('优化参数 JSON 格式无效') : err; }
      this.showIssue();
      this.changed();
    };
    for (const el of [this.variant,this.multiplier,this.iterations]) el.addEventListener('input',this.changed);
    $('solverReset').onclick = () => { this.reset(); this.changed(); };
    this.reset();
  }
  private add(container: string, key: string, label: string, unit: string, weightIndex?: number) {
    const field = document.createElement('label'), caption = document.createElement('span'), base = document.createElement('small');
    const input = document.createElement('input');
    input.type = 'number'; input.step = 'any'; input.setAttribute('id', 'mpcParam-' + key);
    if (weightIndex !== undefined) input.min = '0';
    field.dataset.help = 'solverBounds'; input.dataset.mpcParameter=key;
    field.append(caption,input,base); $(container).append(field);
    this.entries.push({key,label,unit,input,caption,base,weightIndex});
    input.oninput = () => {
      try {
        const next: Overrides = {}, q = Array<number|null>(10).fill(null), r = Array<number|null>(3).fill(null);
        for (const entry of this.entries) {
          if (entry.input.validity.badInput) throw Error('优化参数包含无效数字');
          if (!entry.input.value.trim()) continue;
          const value = entry.input.valueAsNumber, i = entry.weightIndex;
          if (i === undefined) next[entry.key as Constraint] = value;
          else if (i < 10) q[i] = value; else r[i-10] = value;
        }
        this.draft = readOverrides({...next,q,r});
        this.invalid = undefined;
        this.writeJson();
      } catch (err) { this.invalid = err; }
      this.showIssue(); this.changed();
    };
  }
  private writeJson() { this.json.value = JSON.stringify({q:null,r:null,...this.draft}, null, 2); }
  private syncFields() {
    for (const entry of this.entries) {
      const i = entry.weightIndex;
      const value = i === undefined ? this.draft[entry.key as Constraint] : i < 10 ? this.draft.q?.[i] : this.draft.r?.[i-10];
      entry.input.value = value == null ? '' : String(value);
    }
  }
  private showIssue() {
    for (const entry of this.entries) {
      entry.input.toggleAttribute('data-override',entry.input.value.trim()!=='' && !this.invalid);
    }
    const issue = $('mpcParamError');
    issue.hidden = !this.invalid;
    issue.textContent = this.invalid ? translate(errorNotice(this.invalid)) : '';
  }
  update(recorded?: RecordedMpc) {
    this.recorded = recorded;
    for (const entry of this.entries) {
      const weight = entry.weightIndex === undefined ? '' : entry.weightIndex < 10 ? 'Q · ' : 'R · ';
      entry.caption.textContent = weight + t(entry.label) + ' (' + entry.unit + ')';
      const hint = this.recorded?.parameterHints[entry.key];
      const range = hint?.min === undefined ? '' : hint.min === hint.max ? String(hint.min) : hint.min + ' … ' + hint.max;
      entry.input.placeholder = range || t(hint?.source === 'snapshot' ? '沿用逐节点边界' : '继承');
      const effective = hint?.bounds ? t('有效边界 {0} 至 {1}', ...hint.bounds) : range;
      entry.base.textContent = hint ? [t(sources[hint.source]), effective].filter(Boolean).join(' · ') : '';
    }
    this.showIssue();
  }
  reset() {
    this.draft = {}; this.invalid = undefined;
    this.variant.value = 'baseline'; this.multiplier.value = '10'; this.iterations.value = '8';
    this.syncFields(); this.writeJson(); this.showIssue();
  }
  matches(options: Options) {
    if (this.invalid || this.variant.value !== options.variant || this.multiplier.valueAsNumber !== options.multiplier ||
        this.iterations.valueAsNumber !== options.iterations) return false;
    const used = readOverrides(options.bounds);
    return (Object.keys(constraintFields) as Constraint[]).every(key => used[key] === this.draft[key]) &&
      JSON.stringify(used.q) === JSON.stringify(this.draft.q) && JSON.stringify(used.r) === JSON.stringify(this.draft.r);
  }
  options(): Options {
    if (this.invalid) throw this.invalid;
    return { variant:this.variant.value as Variant, multiplier:this.multiplier.valueAsNumber,
      iterations:this.iterations.valueAsNumber, bounds:structuredClone(this.draft) };
  }
}
