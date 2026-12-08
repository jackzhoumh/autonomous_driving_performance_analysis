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

export function planningHeadingHelpContent(field: 'body' | 'travel', bindings: AnalysisProfile['bindings'], mode: IntegrationAnchor, path: string) {
  const signalPath = (key: string) => bindings[key]?.path || t('未配置字段');
  const signals = t('使用规划车速 {0}（m/s）、曲率 {1}（1/m）和相对时间 {2}（s），按挡位统一车速和曲率符号。',
    signalPath('planSpeed'), signalPath('planKappa'), signalPath('planTime'));
  const initial = mode === 'planning' ? t('规划起始点取 {0}，按坐标相符的零里程规划节点确定时间。车身航向取 theta，斜行轨迹航向取对应节点的行进方向。', path)
    : t('从 {0} 的记录时间起算，优先读取匹配点轨迹航向，斜行车身航向从同一规划插值。', path);
  const windowRule = t('在当前预测域内按实际节点时间计算。窗口边界位于两个规划点之间时，车速和曲率线性插值，航向按最短角差插值。');
  const equations = 'ω[i] = v[i] × κ[i]\nΔt[i] = t[i] − t[i−1]\nθ[i] = θ[i−1] + (ω[i−1] + ω[i]) × Δt[i] / 2';
  const continuity = t('车速或曲率缺失时断开，后续从有对应初值的有效节点重新起算。规划时间非递增时停用积分。');
  const output = t('积分以弧度累积，图上以度显示。斜行时两条积分曲线使用相同的航向增量，延续段首航向差。');
  return [text('p', initial), text('p', t(field === 'body' ? '从所选起点的车身航向累计。' : '从所选起点的轨迹航向累计。')),
    text('p', signals + ' ' + windowRule), text('pre', equations), text('p', continuity), text('p', output)];
}

export function planningTrajectoryHelpContent(bindings: AnalysisProfile['bindings'], mode: IntegrationAnchor, path: string) {
  const equations = [
    't = t_plan + t_relative − t_ref',
    'τ = t − t₀,  r(0) = (x₀, y₀)',
    'v(τ) = v₀ + a₀ τ',
    'κ(τ) = κ₀ + dkappa₀ τ',
    'θ(τ) = θ₀ + v₀ κ₀ τ + (v₀ dkappa₀ + a₀ κ₀) τ² / 2 + a₀ dkappa₀ τ³ / 3',
    'F(τ) = v(τ) [cos(θ(τ) + δ), sin(θ(τ) + δ)]',
    'Δr = Δt [F(τᵢ) + 4 F(τᵢ + Δt/2) + F(τᵢ₊₁)] / 6',
  ].join('\n');
  return [
    text('p', mode === 'planning' ? t('从 {0} 读取初始位姿 x、y（m）和 theta（rad），以及期望车速 v（m/s）、加速度 a（m/s²）、曲率 kappa（1/m）和曲率变化率 dkappa（1/(m·s)）。', path || t('未配置字段'))
      : t('从 {0} 读取匹配点的位置、轨迹航向、车速、加速度和曲率，缺项取同一规划的插值。曲率变化率取起点所在规划段的 Δκ/Δt（1/(m·s)）。', path)),
    text('p', mode === 'planning' ? t('以首个匹配初始位置的零里程规划点为起点。位置与里程容差均为 1e-6 m。规划消息时间 {0} 与节点相对时间 {1} 相加，再减去控制参考对齐时间。',
      bindings.planningTime?.path || t('未配置字段'), bindings.planTime?.path || t('未配置字段')) : t('匹配点的绝对时间优先，也可由同一规划头时间加匹配点相对时间确定。')),
    text('pre', equations),
    text('p', t('车速保留符号，加速度和曲率变化率保持初值。每段按相邻节点实际间隔用辛普森公式累加平面位移。普通模式的 δ 为 0，斜行时取起点轨迹航向与 theta 的差。')),
    text('p', t('起点前留空，积分止于规划和控制预测域的共同末端。初值或时间锚点缺失时显示不可用。')),
  ];
}
