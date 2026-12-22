import { t } from '../../../../base/i18n/i18n';
import { integrationAnchors, type AnalysisProfile, type IntegrationAnchor, type IntegrationSetting } from '../../../../components/contracts/types';
import {closeHintPanel, openHintPanel, registerHintPanel} from '../../../../ui/curve-source';
import { text } from '../../../../ui/ui';

interface IntegrationHelpTarget {
  anchor: HTMLElement;
  input: HTMLInputElement;
  opener: HTMLButtonElement;
  setting: IntegrationSetting;
  label: string;
  content: () => HTMLElement[];
}
const selectorIds = { trajectoryIntegrationAnchor: 'trajectoryHelpAnchor', headingIntegrationAnchor: 'headingHelpAnchor', speedIntegrationAnchor: 'speedHelpAnchor' };

export class PlanningIntegrationHelp {
  private readonly popup = text('div', '', 'planning-heading-help');
  private readonly title = text('strong', '');
  private readonly caption = text('span', '');
  private readonly selector = document.createElement('select');
  private readonly description = text('div', '');
  private target?: IntegrationHelpTarget;

  constructor(private profile: () => AnalysisProfile, private change: (setting: IntegrationSetting, anchor: IntegrationAnchor) => void) {
    this.popup.setAttribute('id', 'planningHeadingHelp'); this.popup.hidden = true;
    this.popup.setAttribute('role', 'dialog');
    this.description.setAttribute('id', 'planningIntegrationDescription');
    const setting = text('label', '', 'integration-help-setting');
    for (const [key, label] of Object.entries(integrationAnchors)) this.selector.add(new Option(label, key));
    this.selector.className = 'integration-anchor-select';
    this.selector.onchange = () => {
      if (!this.target) return;
      const key = this.target.setting, value = this.selector.value as IntegrationAnchor;
      this.selector.value = this.profile().defaults[key];
      this.change(key, value);
    };
    setting.append(this.caption, this.selector);
    this.popup.append(this.title, setting, this.description);
    document.getElementById('businessHost')!.append(this.popup);

  }

  card(label: HTMLElement, input: HTMLInputElement, setting: IntegrationSetting, name: string, content: () => HTMLElement[]) {
    const anchor = text('div', '', 'series-item series-item-explained');
    label.className = 'integration-series-label';
    const opener = document.createElement('button');
    opener.type = 'button'; opener.className = 'integration-help-button' + (setting === 'speedIntegrationAnchor' ? ' speed-help-button' : '');
    opener.textContent = 'ⓘ';
    opener.setAttribute('aria-label', t('查看积分算法并选择起点'));
    const seriesName = label.querySelector<HTMLElement>('.series-name')!;
    seriesName.setAttribute('id', input.id + '-name'); opener.setAttribute('aria-describedby', seriesName.id);
    opener.setAttribute('aria-haspopup', 'dialog'); opener.setAttribute('aria-expanded', 'false'); opener.setAttribute('aria-controls', this.popup.id);
    anchor.append(label, opener);
    const target = { anchor, input, opener, setting, label: name, content };
    registerHintPanel(anchor, {
      content: this.popup,
      show: () => {
        this.target = target;
        input.setAttribute('aria-describedby', this.description.id);
        opener.setAttribute('aria-expanded', 'true');
        this.refresh();
      },
      hide: () => {
        input.removeAttribute('aria-describedby');
        opener.setAttribute('aria-expanded', 'false');
        this.target = undefined;
      },
    });
    opener.onclick = () => { openHintPanel(anchor); this.selector.focus({preventScroll:true}); };
    return anchor;
  }

  refresh() {
    const target = this.target;
    if (!target || this.popup.hidden) return;
    this.title.textContent = t(target.label);
    this.popup.setAttribute('aria-label', t(target.label));
    this.caption.textContent = t('积分起点');
    this.selector.setAttribute('id', selectorIds[target.setting]);
    for (const option of this.selector.options) option.textContent = t(integrationAnchors[option.value as IntegrationAnchor]);
    this.selector.value = this.profile().defaults[target.setting];
    const sources = target.input.closest('label')?.dataset.curveSource;
    this.description.replaceChildren(...target.content(), ...(sources ? [text('p', sources, 'curve-source-description')] : []));
  }
  hide() {
    if (this.target) closeHintPanel(this.target.anchor);
  }
}

function segmentHelp(bindings: AnalysisProfile['bindings'], mode: IntegrationAnchor, path: string) {
  const field = (key: string) => bindings[key]?.path || t('未配置字段');
  return [
    text('p', mode === 'planning'
      ? t('规划起始点取 {0}，按坐标相符的零里程规划节点确定时间。车身航向取 theta，斜行轨迹航向取对应节点的行进方向。', path)
      : t('优先读取匹配点 {0}。缺项取同一规划中不晚于起点的最近节点。', path)),
    text('p', t('每段重读段首车速 {0}、加速度 {1}、曲率 {2} 和加加速度 {3}，按挡位统一符号。步长取 {4} 的实际间隔。',
      field('planSpeed'), field('planAcceleration'), field('planKappa'), field('planJerk'), field('planTime'))),
    text('p', t('首段优先取起点 jerk，缺失再取段首 da。仍缺失时用 Δa/Δt。曲率变化率取 Δκ/Δt。差分使用完整原始规划区间，裁剪只缩短积分时长。')),
  ];
}

const segmentModel = [
  'h = tᵢ₊₁ − tᵢ,  0 ≤ τ ≤ h',
  'v(τ) = vᵢ + aᵢ τ + ½ jᵢ τ²',
  'κ(τ) = κᵢ + (Δκ/Δt) τ',
  'Δθ(τ) = ∫[0, τ] v(u) κ(u) du',
];

export function planningHeadingHelpContent(field: 'body' | 'travel', bindings: AnalysisProfile['bindings'], mode: IntegrationAnchor, path: string) {
  return [
    ...segmentHelp(bindings, mode, path),
    text('p', t(field === 'body' ? '从所选起点的车身航向累计。' : '从所选起点的轨迹航向累计。')),
    text('pre', [...segmentModel, 'θ̂ᵢ₊₁ = θ̂ᵢ + Δθ(h)'].join('\n')),
    text('p', t('积分以弧度累积，图上以度显示。斜行时两条积分曲线使用相同的航向增量，延续段首航向差。')),
    text('p', t('缺少必需输入时保留最后有效点，仅停止受影响的曲线。')),
  ];
}

export function planningTrajectoryHelpContent(bindings: AnalysisProfile['bindings'], mode: IntegrationAnchor, path: string) {
  return [
    ...segmentHelp(bindings, mode, path),
    text('p', t('只累积地图 X、Y（m）。每段从段首实录轨迹方向 {0} 出发，倒挡时将投影方向与有符号车速配对，用辛普森公式积分位移。', bindings.planTravel.path)),
    text('pre', [...segmentModel, 'F(τ) = v(τ) [cos(θᵢ + Δθ(τ)), sin(θᵢ + Δθ(τ))]',
      'Δr = h [F(0) + 4 F(h/2) + F(h)] / 6', 'P̂ᵢ₊₁ = P̂ᵢ + Δr'].join('\n')),
    text('p', t('起点前留空，积分止于规划和控制预测域的共同末端。初值或时间锚点缺失时显示不可用。')),
    text('p', t('缺少必需输入时保留最后有效点，仅停止受影响的曲线。')),
  ];
}
