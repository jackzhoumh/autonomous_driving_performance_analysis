import legacyCatalog from '../../recording/legacy-control-catalog.json';
import type { AnalysisProfile, Association, FaultFilter, FaultRow, FaultRule, Message, MpcDiagnosticSchema } from '../../contracts/types';
import { get } from '../../../base/util';
import { currentLanguage, message, translate, type Language } from '../../../base/i18n/i18n';
import { descriptions, diagnosticProtocol, isMpcSummary, legacyPath, signalText, slotTitle, tieredPath, tieredRows, unsignedWord } from './mpc-diagnostics';

export const sourceNames: Record<string, string> = {
  control: '控制', planning: '规划', aeb: 'AEB', cilqr: '规划 CILQR', chassis: '底盘', localization: '定位',
  monitor: '监控 x86', monitorArm: '监控 ARM', system: '系统监控', monitorLog: '监控日志',
};
export const stateNames = { normal: '明确正常', abnormal: '异常', unknown: '未知 / 缺失' };
const tieredFields = new Set(['severity', 'info_flags_low', 'info_flags_high', 'warning_flags_low', 'warning_flags_high', 'error_flags_low', 'error_flags_high'].map(key => tieredPath + '.' + key));
const legacyWords = new Set([legacyPath + '.fault_flags_low', legacyPath + '.fault_flags_high']);
const monitorLevels: Record<number, string> = { 1: 'INFO', 2: 'WARN', 3: 'ERROR', 4: 'FATAL' };
// FaultData.module_type follows modules/common/configs/common_def.h.
const monitorModules = ['系统', '感知', '定位', '规划', '控制', '预测', '底盘', '信号灯', 'MEMS', '雷达 RS', '超声波', '摄像头', 'Cubtek 雷达', '云平台', '监控', 'UDAS 超声波', '原始 IMU'];
const moduleLabels: Record<string, string> = { CONTROL: '控制', PLANNING: '规划', LOCALIZATION: '定位', CHASSIS: '底盘', CANBUS: '底盘', MONITOR: '监控' };
const reasons: Record<string, string> = {
  kMissing: '缺少输入', kEmpty: '序列为空', kSizeMismatch: '长度不匹配', kInvalidValue: '数值无效', kTimestampStale: '时间戳过期',
  kTimestampFuture: '时间戳晚于当前时刻', kNonMonotonic: '序列未单调递增', kOutOfRange: '超出范围', kStateUpdateFailed: '状态更新失败',
  kPreparationFailed: '求解准备失败', kFeedbackFailed: '求解反馈步骤失败', kKktExceeded: '最优性残差超限', kConstraintViolation: '违反约束',
  kNoHistory: '无可用历史', kMappingFailed: '控制量映射失败', kClockInvalid: '时钟无效', kLifecycleViolation: '生命周期条件不满足',
  kEnhancementFailed: '输入增强失败', kRecoveryTimeout: '恢复超时', kInsufficientHorizon: '预测域不足', kVehicleStopped: '车辆已停',
  kOutputHorizonExpired: '输出预测域过期', kSourceUpdateTimeout: '来源更新超时', kSolverTimeLimitExceeded: '超过求解时限',
};
const fieldDescriptions: Record<string, string> = {
  has_fault: '本周期控制诊断的汇总标志。为真时存在故障标记或阻断条件。',
  has_blocking_fault: '为真时本周期存在可触发控制错误状态的阻断条件。',
  replan_reason: '规划请求重新生成轨迹的原因', is_estop: '规划是否请求紧急停车', require_emergency_stop: '系统监控是否请求紧急停车',
  passenger_msg: '系统监控给乘客的提示', whole_err_level: '底盘整车故障等级', b2v_fault_level: '底盘上报的 B2V 故障等级',
  error_code: '组件上报的错误码', chassis_error_mask: '底盘故障位掩码', status_type: '定位解算状态',
  succeeded: '求解是否成功返回', iterations: '求解器执行的迭代次数',
  attempt_count: '本周期的求解尝试次数', objective: '优化目标函数值', kkt: '求解的最优性残差',
  preparation_status: '求解准备步骤返回码', feedback_status: '求解反馈步骤返回码', selected_mode: '本次使用的轨迹匹配方式',
  trajectory_source: '本次使用的参考轨迹来源', level: '上报组件指定的严重等级', module_type: '监控故障所属模块编码',
  domain_type: '监控故障所属计算域', code: '来源消息中的故障码', status: '组件上报的运行状态',
  attempted: '本周期是否执行该诊断或求解步骤',
  is_converged: '优化迭代是否达到收敛条件', optimization_succeeded: '优化器是否返回成功',
  numerical_safe: '数值安全检查是否通过', iteration_count: '本周期已执行的迭代次数',
  result_status: '优化结果状态', failure_reason: '本次失败的原因', infeasible_reason_category: '不可行原因的类别',
  infeasible_reason_source: '识别不可行条件的来源', infeasible_reason_detail: '导致问题不可行的具体条件',
  latest_preparation_time_ms: '最近一次准备阶段耗时（ms）', latest_feedback_time_ms: '最近一次反馈步骤耗时（ms）',
  latest_optimization_time_ms: '最近一次优化耗时（ms）', total_optimization_time_ms: '包括重试的优化总耗时（ms）',
  predicted_state_horizon_reasons: '预测状态序列的诊断原因位图', control_output_horizon_reasons: '控制输出序列的诊断原因位图',
  state: '当前候选匹配点的可用状态', absolute_timestamp_sec: '匹配点绝对时间（s）', relative_time_sec: '轨迹点相对时间（s）',
  station_m: '匹配点沿轨迹的里程（m）', traj_heading_rad: '匹配点行进方向的航向角（rad）',
  curvature_per_m: '轨迹曲率（1/m）', velocity_mps: '匹配点速度（m/s）', acceleration_mps2: '匹配点加速度（m/s²）',
  jerk_mps3: '匹配点加加速度（m/s³）', x_m: '匹配点平面 x 坐标（m）', y_m: '匹配点平面 y 坐标（m）',
  position_match_nearest_index: '空间匹配最近轨迹点索引', time_match_nearest_index: '时间匹配最近轨迹点索引',
  position_match_reason: '空间匹配候选诊断原因', time_match_reason: '时间匹配候选诊断原因', trajectory_station_difference_m: '时间与位置匹配点之间的里程差（m）',
  blocked: '质量门限是否阻止采用候选轨迹', enabled: '本项检查是否启用', evaluated: '本周期是否执行检查',
  stage_decision_after_optimizer: '优化结束后规划阶段采取的动作', stage_failure_active: '当前规划阶段是否处于失败状态',
  output_trajectory_policy: '决定输出哪条轨迹的策略', owner: '负责此次回退决策的模块', source: '本条诊断的来源',
  reason: '做出该决策的原因', fallback_type: '选择的轨迹回退方式', returned_best_so_far: '是否返回迭代中迄今最优的解',
  prev_frame_traj_reused: '是否复用上一帧轨迹', consecutive_failure_count: '连续失败的规划周期数',
  prev_frame_traj_time_offset_s: '复用轨迹与当前帧的时间偏移（s）', fallback_trajectory_validated: '是否已对回退轨迹执行校验',
  fallback_revalidation_result: '回退轨迹复核结果', rejected_warm_start_reason: '拒绝热启动的原因',
  fallback_reserved_budget_hit: '是否触及为回退预留的计算时间界限', policy_source: '回退策略的来源', policy_tag: '回退策略的标识',
  allow_best_so_far: '是否允许采用迄今最优解', allow_warm_start: '是否允许热启动', allow_conservative_stop: '是否允许保守停车',
  attempted_best_so_far: '是否尝试采用迄今最优解', attempted_warm_start: '是否尝试热启动', attempted_conservative_stop: '是否尝试保守停车',
  current_speed_mps: '当前自车速度（m/s）', current_accel_mps2: '当前自车加速度（m/s²）', current_kappa: '当前曲率（1/m）',
  output_point_count: '输出轨迹点数', output_initial_speed_mps: '输出轨迹起点速度（m/s）', output_terminal_speed_mps: '输出轨迹终点速度（m/s）',
  output_initial_accel_mps2: '输出轨迹起点加速度（m/s²）', output_terminal_accel_mps2: '输出轨迹终点加速度（m/s²）',
  x: '状态点平面 x 坐标（m）', y: '状态点平面 y 坐标（m）', theta: '状态点航向角（rad）', a: '状态点加速度（m/s²）',
  v: '状态点速度（m/s）', kappa: '状态点曲率（1/m）', final_action: '质量检查后的最终动作', final_reason: '决定最终动作的原因',
  has_selected_coarse: '是否已选择粗轨迹', previous_comparable: '当前轨迹是否可与上一帧比较', previous_reason: '上一帧轨迹可比性说明',
  previous_time_offset_s: '上一帧轨迹的对齐时间偏移（s）', previous_aligned_point_count: '上一帧对齐后的点数',
  current_routing_valid: '当前路由是否有效', current_reverse_task: '当前是否为倒车任务', adc_stationary: '自车是否静止',
  reverse_context: '本次检查是否处于倒车工况', selected_behavior: '本周期选择的规划行为', quality_ok: '规划轨迹是否通过质量检查',
  rejection_reason: '拒绝候选轨迹的原因', invalid_trajectory: '候选轨迹是否无效', strong_path_deviation: '轨迹是否明显偏离路径',
  strong_inter_frame_jump: '相邻规划帧之间是否出现显著跳变', strong_s_shape: '是否检出显著 S 形轨迹',
  low_speed_high_curvature_exempt: '是否应用低速大曲率豁免', stationary_reverse_non_s_shape_exempt: '是否应用静止倒车非 S 形轨迹豁免',
  compared_point_count: '参与质量比较的轨迹点数', mean_abs_lateral_offset_m: '平均绝对横向偏移（m）',
  max_abs_lateral_offset_m: '最大绝对横向偏移（m）', max_abs_heading_error_rad: '最大绝对航向差（rad）',
  residual_sign_flip_count: '残差符号翻转次数', max_near_jump_lateral_m: '近端最大横向跳变（m）',
  max_near_jump_heading_rad: '近端最大航向跳变（rad）', exempted: '是否获得检查豁免', validation_valid: '轨迹校验是否通过',
  validation_reason: '轨迹校验结果的原因', replaced_with_prev_good: '是否用上一条有效轨迹替换本帧候选',
  reuse_valid: '复用轨迹是否有效', collision_free: '复用轨迹的碰撞检查结果', corridor_valid: '复用轨迹的走廊检查结果',
  prev_good_reuse_count: '此前有效轨迹的复用次数', key: '系统监控中被诊断对象的名称',
};

function classify(path: string, value: unknown, normal: unknown[]): FaultRow['state'] {
  if (value == null) return 'unknown';
  if (normal.some(n => n === value || String(n) === String(value))) return 'normal';
  const key = path.split('.').at(-1)!;
  if (typeof value === 'boolean') {
    if (/^(succeeded|optimization_succeeded|numerical_safe|is_converged)$/.test(key)) return value ? 'normal' : 'abnormal';
    if (/fault|blocked|estop|emergency|failed/i.test(key)) return value ? 'abnormal' : 'normal';
  }
  if (typeof value === 'string') {
    if (['UNKNOWN', 'UNINITIALIZED', 'NOT_READY'].includes(value)) return 'unknown';
    if (['', 'none', 'NONE', 'OK', 'NORMAL', 'NO_ERROR', 'FAULT_NORMAL', 'FAULT_NONE', 'FAULT_NO_ERROR', 'NO_FAULT', 'kSuccess', 'SUCCESS'].includes(value)) return 'normal';
    if (/ERROR|FATAL|WARN|FAULT|LOST|POOR_ACCURACY|failure|failed/i.test(value) || /failure_reason|infeasible_reason|error_msg|fallback_type/.test(key)) return 'abnormal';
  }
  if (typeof value === 'number' && /(error_code|error_mask|preparation_status|feedback_status)$/.test(key)) return value === 0 ? 'normal' : 'abnormal';
  return 'unknown';
}

function bitmapMeaning(dictionary: string | undefined, slot: number, name?: string) {
  if (!name) return;
  if (dictionary === 'reasons') return reasons[name];
  if (dictionary === 'control' && (legacyCatalog.faults as Record<string, string>)[slot] === name) return signalText(name)?.meaning;
}

export function faultDescription(row: FaultRow, locale = currentLanguage()) {
  const signal = row.bit === undefined ? undefined : signalText(row.name);
  if (signal && row.physicalMeaning === signal.meaning) return locale === 'en' ? signal.meaningEn : signal.meaning;
  return translate(row.physicalMeaning, locale);
}

export function faultName(row: FaultRow, locale = currentLanguage()) {
  if (row.slotGroup) {
    const title = slotTitle(row, locale);
    if (title) return title;
  }
  if (row.bit !== undefined && row.name === `bit_${row.bit}（未映射）`) {
    return translate(message('{0}（未映射）', 'bit_' + row.bit), locale);
  }
  const [label, ...fields] = row.name.split(' / ');
  return [translate(label, locale), ...fields].join(' / ');
}

export function faultComponent(component: string, locale?: Language) {
  const module = /^模块 (\d+)$/.exec(component);
  return translate(module ? message('模块 {0}', module[1]) : component, locale);
}

interface Context { component: string; level?: string; message?: string; }

function eventContext(value: Message, parent: Context): Context {
  let component = parent.component;
  if (typeof value.module_type === 'number') component = monitorModules[value.module_type] ?? '模块 ' + value.module_type;
  if (typeof value.source === 'string') component = moduleLabels[value.source] ?? value.source;
  const message = [value.code_msg, value.message, value.msg, value.error_msg].find(s => typeof s === 'string' && s.trim());
  const candidate = value.log_level ?? value.status ?? value.level;
  const level = typeof value.code === 'string' && typeof value.level === 'number'
    ? monitorLevels[value.level] ?? String(value.level)
    : ['INFO', 'WARN', 'ERROR', 'FATAL', 'OK'].includes(candidate) ? candidate : parent.level;
  return { component, level, message: message ?? parent.message };
}

// Dedicated to one physical channel and one history scan. Do not cache release
// times, episode text or values from a different schema.
export class HistoryTemplates {
  readonly words = new Map<FaultRule,{value:unknown; legacy:boolean; rows:FaultRow[]}>();
  private key?: string;
  private slots: FaultRow[] = [];
  private active: number[] = [];
  tiered(data:Message, schema:Extract<MpcDiagnosticSchema,{kind:'tiered'}>|undefined, overrides:Record<string,string>) {
    const key = [data.error_flags_low,data.error_flags_high,data.warning_flags_low,data.warning_flags_high]
      .map(word=>typeof word + '/' + String(word)).join('|');
    if (this.key !== key) {
      this.key=key;
      this.slots=tieredRows({...data,fault_description:undefined},schema,overrides,true)
        .filter(row=>row.slotGroup==='fault');
      this.active=this.slots.flatMap((row,i)=>row.state==='abnormal' ? [i] : []);
    }
    if (!this.active.length || !data.fault_description) return this.slots;
    const entries=descriptions(data.fault_description), rows=this.slots.slice();
    for (const i of this.active) {
      const row=rows[i], episode=entries.get(row.level+'/'+row.bit);
      if (episode && (!row.slotId || episode.signal.toUpperCase().replaceAll('.','_')===row.slotId)) {
        rows[i]={...row,episode};
      }
    }
    return rows;
  }
}

export function faultRows(associations: Association[], profile: AnalysisProfile,
  schema?: MpcDiagnosticSchema, includeBitmapZeros = false, templates?:HistoryTemplates): FaultRow[] {
  const rows: FaultRow[] = [];
  for (const association of associations) {
    const source = association.role;
    const root: Context = { component: sourceNames[source] ?? source };
    const overrides = profile.dictionaries.physical ?? {};
    const rules = profile.faults.filter(r => r.source === source);
    if (source === 'aeb' && !rules.length) continue;
    const explicitPaths = new Set(rules.map(rule => rule.path));
    const protocol = source === 'control' ? diagnosticProtocol(association.data, schema) : undefined;
    const tiered = protocol === 'tiered', legacy = protocol === 'legacy';
    if (tiered) {
      for (const path of tieredFields) explicitPaths.add(path);
      const data = get(association.data,tieredPath) ?? {};
      const slots = schema?.kind === 'tiered' ? schema : undefined;
      rows.push(...(templates ? templates.tiered(data, slots, overrides) : tieredRows(data,slots,overrides,includeBitmapZeros)));
    }
    function add(path: string, name: string, value: unknown, state: FaultRow['state'], context: Context, meaning?: string, bit?: number, blocking?: boolean) {
      const key = source + '.' + path + (bit === undefined ? '' : '#' + bit);
      const description = context.message ?? overrides[key] ?? meaning ?? fieldDescriptions[path.split('.').at(-1)!] ?? '未映射';
      rows.push({ source, path, name, value: value ?? null, state, bit, component: context.component,
        physicalMeaning: description, level: context.level, blocking });
    }
    function flatten(rule: FaultRule, path: string, name: string, value: any, inherited: Context, parent?: Message) {
      if (value === null || typeof value !== 'object') {
        // Numeric debug telemetry without a status rule has no fault state.
        // Stream frames are counted separately, so omitted observations remain unknown.
        if (templates && typeof value === 'number' && !rule.normal.length &&
            !/(error_code|error_mask|preparation_status|feedback_status|level|code|status)$/.test(path)) return;
        const state = parent?.attempted === false ? 'unknown' : classify(path, value, rule.normal);
        const status = path.split('.').at(-1);
        const fromLevel = ['WARN', 'ERROR', 'FATAL'].includes(inherited.level ?? '') && ['msg','message','code_msg','code','status','log_level','level'].includes(status!);
        add(path, name, value, fromLevel ? 'abnormal' : state, inherited, rule.physicalMeaning);
        return;
      }
      const context = eventContext(value, inherited);
      if (typeof value.code === 'string' && typeof value.level === 'number') {
        add(path, value.code_msg || rule.label, value.code, [2, 3, 4].includes(value.level) ? 'abnormal' : 'unknown', context);
      }
      const componentMap = source === 'system' && path === rule.path && ['components', 'hmi_modules', 'other_components'].includes(path);
      const entries = Object.entries(value);
      if (!entries.length) add(path, name, value, 'normal', context, '该消息的诊断列表为空');
      for (const [key, child] of entries) {
        const childPath = path + '.' + key;
        // An explicit rule owns its field, including a bitmap embedded inside a diagnostic tree.
        if (explicitPaths.has(childPath)) continue;
        let childContext = context;
        if (componentMap) {
          const component = Array.isArray(value) ? (child as Message)?.key : key;
          if (typeof component === 'string') childContext = { ...context, component };
        }
        flatten(rule, childPath, name + ' / ' + key, child, childContext, value);
      }
    }
    if (!association.data && !legacy) {
      add('', association.note ?? '未记录消息', null, 'unknown', root, association.note ?? '本周期没有可关联的来源消息');
      continue;
    }
    for (const rule of rules) {
      if (tiered && (legacyWords.has(rule.path) || rule.path === legacyPath + '.has_fault' ||
        rule.path === legacyPath + '.has_blocking_fault' || tieredFields.has(rule.path))) continue;
      const value = get(association.data, rule.path);
      const fullWord = legacy && rule.kind === 'bitmap' && legacyWords.has(rule.path);
      if (rule.kind === 'tree') {
        flatten(rule, rule.path, rule.label, value, root);
      } else if (rule.kind === 'bitmap' && (value != null || fullWord)) {
        const prior=templates?.words.get(rule);
        if (prior && prior.legacy===legacy && prior.value===value) {
          rows.push(...prior.rows);
          continue;
        }
        const start=rows.length;
        const bits = unsignedWord(value);
        if (value != null && bits === undefined) {
          add(rule.path, rule.label, value, 'unknown', root, '无法解析为 64 位无符号位图');
          if (!fullWord) continue;
        }
        if (bits === 0n && !fullWord && !includeBitmapZeros) add(rule.path, rule.label, '0', 'normal', root, '此诊断字没有置位');
        for (let bit = 0; bit < 64; bit++) {
          const active = bits === undefined ? undefined : !!(bits & (1n << BigInt(bit)));
          const slot = bit + (rule.offset ?? 0);
          const name = profile.dictionaries[rule.dictionary ?? '']?.[slot];
          if (!active && !(fullWord && name) && !(includeBitmapZeros && (bits !== undefined || name))) continue;
          const meaning = bitmapMeaning(rule.dictionary, slot, name) ?? (name ? rule.physicalMeaning : '未映射');
          add(rule.path, name ?? `bit_${slot}（未映射）`, bits?.toString() ?? value, active === undefined ? 'unknown' : active ? 'abnormal' : 'normal', root, meaning, slot);
          if (fullWord) {
            const row = rows[rows.length - 1], signal = name && signalText(name);
            row.slotGroup = 'fault';
            if (signal) { row.unit = signal.unit; row.component = signal.component; }
          }
        }
        if (templates) templates.words.set(rule,{value,legacy,rows:rows.slice(start)});
      } else {
        const blocking = rule.path.endsWith('has_blocking_fault') && typeof value === 'boolean' ? value : undefined;
        add(rule.path, rule.label, value, classify(rule.path, value, rule.normal), root, rule.physicalMeaning, undefined, blocking);
      }
    }
    const path = profile.sources[source]?.header + '.status';
    const status = get(association.data, path);
    if (status) flatten({ source, path, label: '消息头状态', kind: 'tree', normal: ['OK', 0] }, path, '消息头状态', status, root);
  }
  return rows;
}

export function matchesFault(row: FaultRow, filter?: FaultFilter): boolean {
  if (!filter) return true;
  const state = row.slotGroup === 'info' && row.level === 'INFO' ? 'info' : row.state;
  if (!filter.sources.includes(row.source) || (filter.state !== 'all' && state !== filter.state)) return false;
  if (filter.blocking && filter.blocking !== 'all' && (isMpcSummary(row) ||
    filter.blocking !== (row.blocking == null ? 'unknown' : row.blocking ? 'yes' : 'no'))) return false;
  if (!filter.search) return true;
  const value = typeof row.value === 'object' ? JSON.stringify(row.value) : String(row.value);
  return [row.source, sourceNames[row.source], row.component, row.path, row.bit, row.name, row.slotId, value, row.physicalMeaning,
    row.episode?.reasons, row.episode?.detail, faultName(row, 'zh-CN'), faultStateLabel(row), translate(faultStateLabel(row), 'en'),
    row.level, stateNames[row.state], translate(sourceNames[row.source] ?? row.source, 'en'), faultComponent(row.component, 'en'),
    faultName(row, 'en'), faultDescription(row, 'en'), translate(row.level ?? '', 'en'), translate(stateNames[row.state], 'en')]
    .join(' ').toLowerCase().includes(filter.search.toLowerCase());
}

export function faultStateLabel(row: FaultRow) {
  if (row.conflict) return '冲突';
  if (row.slotGroup && row.state === 'normal') return row.level === 'INFO' ? '信息' : '未触发';
  return stateNames[row.state];
}
