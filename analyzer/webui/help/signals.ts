import {currentLanguage, headingSeriesLabels, message, translate, type Language} from '../../../base/i18n/i18n';
import {DEFAULT_PROFILE} from '../../common/profile';
import type {AnalysisProfile} from '../../../components/contracts/types';
import {controlMetrics, commandKey, errorInputs, errorMethod} from '../../../components/analysis/statistics/control-errors';
import {errorMetrics} from '../../../components/analysis/statistics/tracking';
import {mpcCostKeys, mpcCostTerms} from '../../../components/analysis/mpc/cost';
import {costKeys, costTerms} from '../../../components/analysis/cilqr/cost';
import {constraintFields} from '../../../components/analysis/mpc/parameters';
import {timingDefinitions} from '../../../components/analysis/timing/fields';
import {isPoseAngle, poseAxes, poseBinding, poseSources, poseSourceSupports, poseSteeringKeys,
  poseVelocityKeys, poseAngularKeys, type PoseAxis, type PoseSource} from '../../../components/analysis/localization/pose';
import type {Article, Pair} from './manual';

const parents:Record<string,string> = {planningPoint:'planningPoints',referencePoint:'referencePoints',targetPoint:'targetPoints'};
const translatePair = (s:string):Pair => [s,translate(s,'en')];
function pathOf(p:AnalysisProfile, key:string, lang:Language) {
  const binding=p.bindings[key];
  if (!binding) return '';
  const parentKey=parents[binding.source], parent=p.bindings[parentKey];
  const role=parent?.source ?? binding.source;
  const topic=p.sources[role]?.topics.join(' | ') || role;
  let path=binding.path;
  if (parentKey && parent?.path && path) path=parent.path+'[].'+path;
  if (!path) path=lang==='en'?'field not configured':'未配置字段';
  else if (parentKey && !parent?.path) path+=' ('+(lang==='en'?'relative to point':'相对节点')+')';
  return topic+' · '+path+(binding.unit ? ' ['+binding.unit+']':'');
}
type Signal = {id:string; title:Pair; unit:string; inputs:string[]; method:Pair};
const signals = new Map<string,Signal>();
function define(id:string,title:string,unit:string,inputs:string,zh:string,en:string) {
  signals.set(id,{id,title:translatePair(title),unit,inputs:inputs.split(' ').filter(Boolean),method:[zh,en]});
}
const xy = ['读取对应节点的平面位置，按所选地图或主选自车原点投影。','Read the node position and project to the selected map frame or primary ego origin.'] as const;
const reference = ['读取已记录的控制参考。缺失时按录包匹配信息、可用规划或快照重建，具体分支见本周期来源。','Read the recorded control reference. Reconstruction uses the available match, planning or snapshot evidence shown for the cycle.'] as const;
const speedIntegral:Pair=['只累积带符号车速 v̂ᵢ₊₁ = v̂ᵢ + aᵢΔt + ½jᵢΔt²。每段重读 aᵢ 和 jᵢ，首段优先用起点 jerk。缺 jerk 时用原始相邻规划点 Δa/Δt。缺少必需输入时停在最后有效节点。',
  'Accumulate signed speed only, v̂ᵢ₊₁ = v̂ᵢ + aᵢΔt + ½jᵢΔt². Read acceleration and jerk at each segment start. Prefer anchor jerk initially. If missing, use Δa/Δt over the original planning interval. Stop at the last supported point.'];
const motion:Pair=['每段重读 vᵢ、aᵢ、jᵢ 和 κᵢ。首段优先取起点 jerk，段首 da 缺失时用 Δa/Δt。κ̇ᵢ 取 Δκ/Δt。两项差分均用完整原始规划区间。段内用 v(τ) = vᵢ + aᵢτ + ½jᵢτ²、κ(τ) = κᵢ + κ̇ᵢτ 计算 Δθ = ∫vκ dτ。输入不足时停止受影响的曲线。',
  'Read v, a, jerk and curvature at each segment start. Prefer anchor jerk initially. Use Δa/Δt for missing da and Δκ/Δt for curvature rate over the full planning interval. Integrate v(τ) = vᵢ + aᵢτ + ½jᵢτ² times κ(τ) = κᵢ + κ̇ᵢτ to get Δθ. Missing inputs stop the affected curve.'];
const headingIntegral:Pair=['车身和轨迹航向分别累积 Δθ，图上显示度。'+motion[0],
  'Add Δθ to the previous body and travel angles independently and display in degrees. '+motion[1]];
define('trajectory.planning','规划期望轨迹','m','planX planY planTime',...xy);
define('trajectory.reference','控制参考轨迹','m','referenceX referenceY matchedReference planningPoints acadoInformation',...reference);
define('trajectory.target','控制目标轨迹','m','targetX targetY targetTime',...xy);
define('trajectory.integratedPlanning','规划积分轨迹坐标','m','cilqrInitialState timeMatchPoint positionMatchPoint planTravel planningGear planSpeed planAcceleration planJerk planKappa planTime',
  '只累积地图坐标，从段首实录轨迹方向出发，按实际步长用辛普森公式积分平面速度。'+motion[0],
  'Carry forward map coordinates only. Start each displacement along the recorded travel direction and apply Simpson integration to planar velocity. '+motion[1]);
define('speed.planning','规划输出自车车速','m/s','planSpeed planningGear planTime','按规划挡位解释各节点的有符号车速。','Interpret each planning node’s signed speed using its gear.');
define('speed.integrated','规划积分自车车速','m/s','cilqrInitialState timeMatchPoint positionMatchPoint planSpeed planAcceleration planJerk planTime',...speedIntegral);
define('speed.reference','控制参考自车车速','m/s','referenceSpeed matchedReference acadoInformation planSpeed','逐节点优先取有效快照 y[4] 或 yN[4]，随后核对已录参考速度、零点匹配速度和符合条件的同源规划插值。','Per node, prefer valid snapshot y[4] or yN[4], then recorded reference speed, the zero-time matched speed or eligible same-plan interpolation.');
define('speed.target','控制目标自车车速','m/s','targetSpeed acadoInformation','有成功求解依据时，依次读取目标节点速度、同节点参考加残差、优化状态 x[i][3]。固定初始速度仅用于零时刻。','With evidence of a successful solve, use the target-node speed, the same-node reference plus residual, then solver state x[i][3]. A fixed initial speed applies only at time zero.');
export const poseSourceLabels = {raw: '定位外发', chassis: '底盘四轮转向递推', localization: '定位速度与角速度递推'} as const;
export const poseQuantityLabels = {x: 'X轴坐标', y: 'Y轴坐标', z: 'Z轴坐标', yaw: 'YAW角度', pitch: 'PITCH角', roll: 'ROLL角'} as const;
const poseLabelTemplates = {raw: '定位输出{0}', chassis: '定位递推{0}(车辆模型)', localization: '定位递推{0}(积分)'} as const;

export function poseSeriesLabel(axis: PoseAxis, source: PoseSource, language = currentLanguage()) {
  return translate(message(poseLabelTemplates[source], message(poseQuantityLabels[axis])), language);
}

const chassisPoseMethod: Pair = [
  '用实录定位位姿初始化，后续 X、Y 和航向各自承接上一步的结果。每段保持段首底盘输入。倒挡令 v = −|speed_mps|，其他挡位沿用实录符号。前、后轴角 δf、δr 分别为同轴左右轮实测角的均值，角度以 rad 代入。\n' +
  '令 L = lf + lr，β = atan((lr·tan δf + lf·tan δr)/L)，ω = v·cos β·(tan δf − tan δr)/L。递推航向累加 ωΔt。\n' +
  '从同一定位通道取段首时刻或之前最新的实录航向 ψ录。令 h = ωΔt/2，ΔL = vΔt·sinc(h)，sinc(0) = 1。累加 ΔX = ΔL·cos(ψ录 + β + h)，ΔY = ΔL·sin(ψ录 + β + h)。缺少有效实录航向时停止 X、Y。时窗边界按比例缩短 Δt。',
  'Initialize from recorded localization. Carry forward the previously integrated X, Y and yaw. Hold the chassis inputs from each segment start. In reverse, v = −|speed_mps|. Otherwise use the recorded sign. Average the measured angles on each axle to get δf and δr in radians.\n' +
  'Let L = lf + lr, β = atan((lr·tan δf + lf·tan δr)/L) and ω = v·cos β·(tan δf − tan δr)/L. Add ωΔt to the integrated yaw.\n' +
  'Use the latest recorded yaw ψrec at or before the segment start from the same localization channel. Let h = ωΔt/2 and ΔL = vΔt·sinc(h), with sinc(0) = 1. Add ΔX = ΔL·cos(ψrec + β + h) and ΔY = ΔL·sin(ψrec + β + h). Missing or stale yaw stops X and Y. Clip Δt proportionally at window boundaries.',
];
const integratedPoseMethod: Pair = [
  '用实录定位位姿初始化。每段保持段首线速度和三轴角速度 ω。令 θ = |ω|Δt，四元数增量 qΔ = [(ω/|ω|)sin(θ/2), cos(θ/2)]，零角速度时取单位四元数。\n' +
  'qₖ 为上一步积分姿态。车体系角速度用 qₖ₊₁ = normalize(qₖ ⊗ qΔ)，地图系用 qₖ₊₁ = normalize(qΔ ⊗ qₖ)。从 qₖ₊₁ 解算 Yaw、Pitch、Roll。\n' +
  '从段首实录姿态按 ω 推进半步得到 qmid，车体系线速度用 vmap = R(qmid)·v。地图系线速度直接使用。位置累加 pₖ₊₁ = pₖ + vmapΔt。Δt 取连续的来源采样时间，时窗边界按比例缩短。缺输入时停止依赖该输入的分量。',
  'Initialize from recorded localization. Hold the segment’s starting linear velocity and angular velocity ω. Let θ = |ω|Δt and qΔ = [(ω/|ω|)sin(θ/2), cos(θ/2)]. Zero angular velocity gives the identity quaternion.\n' +
  'Use the previous integrated attitude qₖ. For body-frame angular velocity, qₖ₊₁ = normalize(qₖ ⊗ qΔ). For map-frame angular velocity, qₖ₊₁ = normalize(qΔ ⊗ qₖ). Extract yaw, pitch and roll from qₖ₊₁.\n' +
  'Advance the recorded starting attitude by half a step using ω. Use that attitude qmid to rotate body velocity as vmap = R(qmid)·v. Use map-frame velocity directly. Accumulate position as pₖ₊₁ = pₖ + vmapΔt. Use contiguous source sample times for Δt and clip it proportionally at window boundaries. Missing inputs stop the affected components.',
];
for (const axis of poseAxes) for (const source of poseSources) {
  if (!poseSourceSupports(axis, source)) continue;
  const unit = isPoseAngle(axis) ? '°' : 'm';
  const inputs = source === 'raw' ? [poseBinding[axis]] : source === 'chassis'
    ? [poseBinding.x, poseBinding.y, poseBinding.yaw, 'localizationChassisSpeed', 'localizationChassisGear', ...poseSteeringKeys]
    : [...Object.values(poseBinding), ...poseVelocityKeys, ...poseAngularKeys];
  const method = source === 'chassis' ? chassisPoseMethod : source === 'localization' ? integratedPoseMethod
    : translatePair(isPoseAngle(axis) ? '角度优先读取外发欧拉角，缺项时按发布约定取 heading 或换算四元数。' : '直接读取定位外发的地图位置分量。');
  const id = `localizationPose.${axis}.${source}`;
  signals.set(id, {id, title: [poseSeriesLabel(axis, source, 'zh-CN'), poseSeriesLabel(axis, source, 'en')], method, inputs, unit});
}
for (const [key,label] of Object.entries(headingSeriesLabels)) {
  if (key === 'localization_body') {
    define('heading.' + key, label, '°', 'localizationBodyHeading localizationPoseYaw solveTime anchorHeading planningGear initialSpeed',
      '读取本周期关联定位通道的实录车头角，默认 pose.heading，缺项取实录 Yaw。横轴为 measurement_time（缺失取定位消息头时间）减求解时刻。仅保留预测域内的原生采样。缺测或超期断线。轨迹序列保留地图车头方向，航向序列的地图模式按规划发布方向对齐。自车模式减去求解初始车头角。读数和 CSV 含原值。',
      'Read published body heading from the associated localization channel. The default pose.heading falls back to recorded yaw. Use measurement_time or the localization header time minus solve time. Retain native samples inside the prediction horizon and break at gaps. Trajectory sequences show physical map heading. Heading sequences align with planning in map view. Ego view subtracts initial yaw. Readouts and CSV include the raw angle.');
    continue;
  }
  if (key==='lane_line_heading' || key==='planning_reference_line_heading') {
    const lane=key==='lane_line_heading';
    define('heading.'+key,label,'°','planX planY planTime planTravel planningGear anchorHeading',
      lane?'规划 XY 投影至 base_map.bin 的 lane[].central_curve，按车道 ID、宽度与里程匹配并插值中心线方向。整条回退至 debug.planning_data.routing.road_points 或 routing_header 精确关联的 /century/routing_response，按 atan2(Δy, Δx) 估算。再次回退时与 planning_reference_line 同源。方向反向时旋转 180°，自车坐标按挡位转换。':'按规划输出点 XY（m）投影至 debug.planning_data.path[name=planning_reference_line].path_point，读 theta（rad）或按 θ₀ + λ wrap(θ₁ − θ₀) 插值，沿用规划预测时间。缺少参考线、角度或可靠投影时留空。',
      lane?'Project planning XY onto lane[].central_curve from base_map.bin by lane ID, width and station. Interpolate the centerline direction. Fall back as a whole to atan2(Δy, Δx) on debug.planning_data.routing.road_points or /century/routing_response matched by routing_header, then to planning_reference_line. Reverse opposing geometry by 180° and use gear for ego coordinates.':'Project planned XY (m) onto debug.planning_data.path[name=planning_reference_line].path_point and read theta (rad) or θ₀ + λ wrap(θ₁ − θ₀) at each prediction time. Missing lines, angles or reliable matches leave gaps.');
    continue;
  }
  const body=key.endsWith('body'), field=body?'Body':'Travel';
  const method:Pair=key.includes('integrated') ? headingIntegral : key.startsWith('reference') ? reference :
    key==='target_travel' ? ['先核对直接航向或可用的侧偏／轮角信息。开启切线估算时可从相邻位置估算缺失节点，按质量标记区分。','Use direct travel heading or available slip/steering evidence. With tangent estimation enabled, adjacent positions can estimate missing nodes. Inspect the quality labels.'] :
    ['读取节点航向，按坐标系、方向和原点换算后以度显示。','Read node heading, apply the selected frame, direction and origin and display degrees.'];
  const inputs=key.includes('integrated')?'planSpeed planAcceleration planJerk planKappa planTime planningGear cilqrInitialState timeMatchPoint positionMatchPoint':
    key.startsWith('planning')?'plan'+field+' planningGear planningDiagonal planTravel':key.startsWith('reference')?'reference'+field+' matchedReference planningPoints acadoInformation':
    body?'targetBody acadoInformation':'targetTravel targetBody targetSlip targetFront targetRear targetX targetY';
  define('heading.'+key,label,'°',inputs,...method);
}
for (const m of errorMetrics(DEFAULT_PROFILE)) {
  const method:Pair=m.key.endsWith('SpeedError') ? ['速度指令幅值减该周期消费底盘帧的实测车速幅值。两页均核对速度模式、旧包最终选中 MPC 的依据或专用速度字段。依据不足时留空。','Subtract the magnitude of measured speed in the consumed chassis frame from the command magnitude. Both views require velocity mode, a confirmed legacy MPC alias or a dedicated speed field. Unverified speeds are missing.'] :
    m.key.endsWith('CommandAngleError') ? ['最终下发转角减消费底盘帧同轴左右轮角的算术平均，结果以度显示。','Subtract the arithmetic mean of the consumed left/right wheel angles from the final commanded angle, in degrees.'] :
    m.key.endsWith('RateError') ? ['参考变化率或指令的后向差分减同轴反馈角的后向差分，使用相邻有效样本的实际间隔。','Subtract the backward difference of measured axle angle from reference rate or backward command difference using the elapsed valid sample interval.'] :
    ['直接读取控制调试记录，按显示单位换算。缺字段时该周期留空。','Read the control debug field and convert to the display unit. Missing fields leave the cycle empty.'];
  const inputs=errorInputs(m.key);
  if (m.key.endsWith('SpeedError')) inputs.push('chassisWalkingMode','finalController','consumedChassis');
  define('metric.'+m.key,m.label,m.unit,inputs.join(' '),...method);
}
for (const m of controlMetrics) {
  for (const key of new Set([m.key,commandKey(m.key,true)])) {
    const candidate = key !== m.key;
    const title: [string,string] = [...translatePair(m.label)];
    const method: [string,string] = [...translatePair(errorMethod(key))];
    if (candidate) {
      title[0] += ' · MPC 指令'; title[1] += ' · MPC command';
      if (key.endsWith('AngleError') || key.endsWith('RateError')) {
        method[0] += ' 仲裁比较角须加本周期实际应用的零偏。只使用可核实的执行器候选角。';
        method[1] += ' Arbitration angles require the offset applied this cycle. Use verified candidate actuator angles.';
      }
    }
    if (key==='bodyRateError') {
      method[0] += ' 优先两次 SolveTime，否则用两条控制消息头时间。';
      method[1] += ' Prefer both SolveTime timestamps, falling back to both control header timestamps.';
    }
    const id='controlErrors.'+key;
    const inputs=errorInputs(key);
    if (!candidate && key.endsWith('SpeedError')) inputs.push('chassisWalkingMode','finalController');
    if (/^(front|rear)/.test(key)) inputs.push('consumedChassis');
    const entry={id,title,method,unit:m.unit,inputs};
    signals.set(id,entry);
    const legacy='metric.'+key;
    if (!signals.has(legacy)) signals.set(legacy,{...entry,id:legacy});
  }
}
for (const [key,label] of [['bodyReference','车身参考'],['bodyState','求解初始航向'],['rawBody','原始定位航向'],['frontReference','前轮参考'],['rearReference','后轮参考'],['frontCommand','最终前轮命令'],['rearCommand','最终后轮命令'],['frontFeedback','前轮原始反馈'],['rearFeedback','后轮原始反馈']]) {
  define('metric.'+key,label,'°',errorInputs(key).join(' '),'读取绑定的角度并换算为度。车身航向按当前地图／自车坐标原点显示。','Read bound angles and convert to degrees. Body heading uses the selected map/ego origin.');
}
for (const key of ['bodyError','travelError','bodyReference','bodyState']) {
  const metric=signals.get('metric.'+key)!;
  for (const [mode,unit,suffix,method] of [
    ['spectrum','log₁₀(°²/Hz)',['功率谱密度','power spectral density'],['对有效时序施加汉宁窗，计算单边功率谱密度并取常用对数。','Apply a Hann window, compute one-sided power spectral density and display its base-ten logarithm.']],
    ['band','°',['5–20 Hz 分量','5–20 Hz component'],['双向巴特沃思带通滤波得到 5–20 Hz 时域分量。','Apply a bidirectional Butterworth bandpass to obtain the 5–20 Hz time signal.']],
  ] as const) {
    if (mode==='band' && key==='travelError') continue;
    const id=mode+'.'+key;
    signals.set(id,{...metric,id,unit,title:[metric.title[0]+' · '+suffix[0],metric.title[1]+' · '+suffix[1]],method});
  }
}
for (const [key,label,unit,zh,en] of [
  ['histogram','误差直方图','1/unit','箱内有效数除以总有效数和箱宽。常量样本以集中值展示。','Divide the bin count by valid sample count and width. Constant samples appear as a point mass.'],
  ['density','估计密度','1/unit','用三角核和本分布的带宽估计概率密度。','Estimate probability density with the triangular kernel and the observed bandwidth.'],
  ['ecdf','绝对误差累计分布','%','100 × 满足 |误差| ≤ 阈值的样本数 / 有效样本数。','100 × count of samples with |error| ≤ threshold divided by valid count.'],
]) define('distribution.'+key,label,unit,'',zh,en);
for (const [key,label,inputs,zh,en] of [
  ['控制参考','控制参考','acadoInformation referenceBody matchedReference',...reference],
  ['控制目标（录包）','控制目标（录包）','acadoInformation targetBody','读取目标节点或快照 acadoVariables.x 的车身航向。','Read target-node body heading or the recorded acadoVariables.x snapshot.'],
  ['空间插值参考','空间插值参考','acadoInformation matchedReference anchorHeading','以本次离线输入作空间插值，读取 references[][2] 并按视图投影。','Spatially interpolate the offline input, read references[][2] and project to the display frame.'],
  ['复算控制目标','复算控制目标','acadoInformation initialSpeed anchorHeading','按本轮有效参数求解，取 states[][2] 后按显示坐标换算航向。','Solve with this run’s effective parameters, then project states[][2] into display heading.'],
]) define('solver.'+key,label,'°',inputs,zh,en);
for (const [key,label,zh,en] of [
  ['region','检测范围','根据插值定位、车型和检查范围生成区域多边形。','Construct the region polygon from interpolated pose, vehicle size and inspection bounds.'],
  ['ego','自车车身','定位姿态和车型尺寸确定车身轮廓。','Use localization pose and vehicle dimensions for the ego outline.'],
  ['observed','感知轮廓','读取 perception_obstacle[].polygon_point，或用 position、theta、length、width 重建矩形。','Read perception_obstacle[].polygon_point or reconstruct a box from position, theta, length and width.'],
  ['selected','选中目标','显示所选感知实例的实录多边形或重建框。','Show the recorded polygon or reconstructed box for the selected perception instance.'],
  ['velocity','速度箭头（1 s）','以感知位置为起点，以位置加 velocity × 1 s 为箭头端点。','Start at the perceived position and end at position plus velocity × 1 s.'],
  ['prediction','候选预测线','从关联预测帧的 prediction_obstacle[].trajectory[].trajectory_point[].path_point 读取节点。','Read prediction_obstacle[].trajectory[].trajectory_point[].path_point from the associated prediction frame.'],
  ['previous','前帧轮廓','读取所选事件上一证据帧的目标几何位置。','Read object geometry from the previous evidence frame of the selected event.'],
  ['distance','最近边缘连线','显示所选事件证据中用于距离判断的点。','Plot the evidence points used to evaluate distance for the selected event.'],
]) define('obstacle.'+key,label,'m','',zh,en);
define('obstacle.travel','行进方向（底盘档位）','m','',
  '取同一连续录制段内不晚于感知帧的最近底盘反馈 gear_location，默认有效期为 0.2 s。前进和低速挡的箭头朝车头，倒挡朝车尾。箭头依据定位和车型尺寸绘制于车身中心，缺有效档位或定位时隐藏。',
  'Use gear_location from the latest chassis feedback at or before the perception frame in the same continuous recording segment. The default age limit is 0.2 s. Drive and Low point toward the front, and Reverse toward the rear. Localization and vehicle dimensions place the arrow on the body. The arrow is hidden when the gear or pose is unavailable.');

const bindingMeaning:Record<string,Pair> = {
  stationError:['控制器发布的时间匹配里程减位置匹配里程。控制误差页按该周期的实录值统计。','Recorded controller difference between time-matched and position-matched station, summarized per cycle in Control Errors.'],
  longitudinalError:['控制器发布的沿车体纵轴的位置跟踪误差。','Position tracking error along the vehicle longitudinal axis, as published by the controller.'],
  lateralError:['控制器发布的横向位置跟踪误差。','Lateral position tracking error published by the controller.'],
  bodyError:['控制器记录的车身航向跟踪误差，图表以度显示。','Recorded body-heading tracking error, displayed in degrees.'],
  travelError:['控制器记录的轨迹行进方向跟踪误差，图表以度显示。','Recorded travel-heading tracking error, displayed in degrees.'],
  consumedChassis:['控制消息中保存的底盘消息头，用于找到该控制周期实际使用的底盘反馈。','Chassis header retained by the control message to identify the feedback consumed by that cycle.'],
  consumedPlanning:['控制消息中保存的规划消息头，用于核对实际消费的规划轨迹。','Planning header retained by the control message to identify the planning trajectory it consumed.'],
};
function rawArticle(profile:AnalysisProfile, key:string): Article {
  const b=profile.bindings[key], stock=DEFAULT_PROFILE.bindings[key];
  const label=b.label || key;
  const title:Pair=[label, label===stock?.label?translate(label,'en'):label];
  const body=(lang:Language) => {
    const meaning=b.meaning && b.meaning===stock?.meaning ? translate(b.meaning,lang) : b.meaning;
    return [b.meaning!==b.label ? meaning : undefined,bindingMeaning[key]?.[lang==='en'?1:0],pathOf(profile,key,lang), b.frame!=='none' ? (lang==='en'?'Native frame · ':'原生坐标　')+b.frame : ''].filter(Boolean).join('\n');
  };
  return {id:'binding.'+key,title,body:[body('zh-CN'),body('en')],terms:key+' '+(stock?.label??'')+' '+translate(stock?.label??'','en')};
}
export function signalArticle(profile:AnalysisProfile,id:string): Article | undefined {
  if (id.startsWith('binding.')) return profile.bindings[id.slice(8)] ? rawArticle(profile,id.slice(8)) : undefined;
  const s=signals.get(id);
  if (!s) return;
  const body=(i:0|1, lang:Language) => [s.method[i],(i?'Display unit · ':'显示单位　')+s.unit,
    ...(s.inputs.length ? [i?'Configured inputs':'配置输入',...new Set(s.inputs.map(key=>pathOf(profile,key,lang)).filter(Boolean))] : [])].join('\n');
  return {id,title:s.title,body:[body(0,'zh-CN'),body(1,'en')],terms:[id,...s.inputs].join(' ')};
}
export function signalDictionary(profile:AnalysisProfile):Article[] {
  const bound=Object.keys(profile.bindings).map(key=>rawArticle(profile,key));
  const computed=[...signals.keys()].map(key=>signalArticle(profile,key)!);
  const timing=[...timingDefinitions(),...(profile.timingSignals??[])].map((item,i):Article=>{
    const path=[item.topic,item.path].filter(Boolean).join(' · ');
    return {id:'timing.'+i,title:translatePair(item.label),terms:item.component+' '+item.path,
      body:[path+'\n'+item.unit+' → ms。按文件、通道及项目统计。',path+'\n'+item.unit+' → ms. Grouped by file, channel and item.']};
  });
  const cilqr=costKeys.map((key):Article=>{
    const label=costTerms[key], field=key==='jerk'?'control':key;
    const paths=['cost.initial_breakdown.'+field,'iterations[].retained_breakdown.'+field].join(' / ');
    return {id:'cilqr.cost.'+key,title:['CiLQR · '+label,'CiLQR · '+translate(label,'en')],terms:key,
      body:[(profile.sources.cilqr?.topics.join(' | ') || 'cilqr')+' · '+paths+'\n读取初始或本轮保留解的加权代价。未记录分项时留空。',
        (profile.sources.cilqr?.topics.join(' | ') || 'cilqr')+' · '+paths+'\nRecorded weighted cost of the initial or retained solution. Missing components remain empty.']};
  });
  const weights=mpcCostKeys.map((key,i):Article=>{
    const label=mpcCostTerms[key], weight=i<10?'Q['+i+']':'R['+(i-10)+']';
    return {id:'mpc.weight.'+key,title:['MPC · '+label,'MPC · '+translate(label,'en')],terms:key+' '+weight,
      body:[weight+' · '+pathOf(profile,i<10?'stateWeights':'controlWeights','zh-CN')+'\n四轮转向模型的离线加权代价逐节点累计 ½w(y−r)²。终端节点仅使用前十项。留空沿用本周期参数。',
        weight+' · '+pathOf(profile,i<10?'stateWeights':'controlWeights','en')+'\nOffline four-wheel-steering cost sums ½w(y−r)² over nodes. Only the first ten terms enter the terminal cost. A blank override inherits this cycle’s input.']};
  });
  const limits=Object.entries(constraintFields).map(([key,[label,unit]]):Article=>({
    id:'mpc.limit.'+key,title:['MPC · '+label,'MPC · '+translate(label,'en')],terms:key,
    body:[unit+' · 修改复算约束，留空继承当前周期的有效边界。重新计算后生效。',
      unit+' · Override this bound for recomputation. Leave blank to inherit effective bounds for the current cycle. Recompute to apply.'],
  }));
  return [...bound,...computed,...timing,...cilqr,...weights,...limits];
}
