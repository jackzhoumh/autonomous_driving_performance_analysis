import {createTaskProgress} from '../../ui/task-progress';
import {intakeView} from '../webui/conversion/intake-view';
import {exitChartFullscreen,onPlotLoadChange,setChartSampler} from '../../ui/chart';
import {createAnalysisTabs} from '../webui/analysis-tabs';
import {installWorkbench,refreshInspector} from '../webui/workbench';
import {createWorkspaceHeader} from '../webui/workspace-header';
import { RuntimeLogger } from '../../components/logging/runtime-logger';
import { ButtonTiming, chooseButtonFile, currentButton, duringButton, installButtonTiming, keyboardButton, selectedButtonFile, trackButtonWork } from '../webui/logging/button-timing';
import { LogPanel } from '../webui/logging/log-panel';
import { defaultLogSettings, logFailure, markLogReported, recordLog } from '../../components/logging/runtime-log';
import { DEFAULT_PROFILE, validateProfile } from '../common/profile';
import {controlAtCursor} from '../common/timeline-frame';
import { ConversionPanel } from '../webui/conversion/conversion-panel';
import { TimelineNavigation } from '../webui/timeline/timeline';
import { FaultHistoryPanel } from '../webui/pages/faults/fault-history-panel';
import {createRecordingWorker, createLoggingWorker, logHistoryName, recordingWorkerError, releaseShell, settingsCache, startupDiagnosticsDefault} from './worker-asset';
import {shellNotice} from '../../base/i18n/release-shell';
import { directoryRecords } from '../webui/conversion/conversion-directory';
import type { InputKind } from '../../components/conversion/conversion-options';
import { MpcAnalysisPanel } from '../webui/pages/mpc/analysis-panel';
import { CilqrCostPanel } from '../webui/pages/cilqr/cost-panel';
import type {RecordingIntake, WorkerResponse} from '../common/worker-protocol';
import { SectionNavigation } from '../../ui/section-navigation';
import { analysisTabLayout, analysisTabs, appearancePreferences, changeLanguage, initAppearance, showStatus, toggleTheme } from '../webui/appearance';
import { errorNotice, headingSeriesLabels, message, t, translate, UiError, type UiMessage } from '../../base/i18n/i18n';
import { Settings } from '../webui/settings/settings';
import { MascotHostCoordinator } from '../webui/mascot/coordinator';
import { TimingPanel } from '../webui/pages/timing/timing-panel';
import { FaultPanel } from '../webui/pages/faults/fault-panel';
import { RuntimeStatePanel } from '../webui/pages/runtime_state/runtime-state-panel';
import { controlStateLabel, controlStateTone } from '../../components/analysis/runtime_state/mpc-state-machine';
import { recordedState } from '../../components/analysis/runtime_state/state-machine';
import { finite, json } from '../../base/util';
import { $, numberText, text, inputById, selectById, buttonById, dialogById } from '../../ui/ui';
import { PlanningIntegrationHelp, planningHeadingHelpContent, planningTrajectoryHelpContent } from '../webui/pages/heading/planning-heading-help';
import {createWorkspaceHelp, describeControl} from '../webui/help/workspace-help';
import {installFeatureHints} from '../../ui/curve-source';
import {ObstaclePanel} from '../webui/pages/obstacles/panel';
import {ControlErrorsPanel} from '../webui/pages/control_errors/panel';
import {LocalizationPosePanel} from '../webui/pages/localization_pose/panel';
import { SpeedPanel } from '../webui/pages/speed/speed-panel';
import { type AnalysisProfile, type AnalysisTab, type CycleMeta, type CycleView, type DatasetInfo, type LoadState, type Message, type ProjectProtoInput, type SelectionState, type IntegrationSettings, type IntegrationSetting, type TimelineFrame, integrationSettingKeys } from '../../components/contracts/types';
import { accessOperation, requireAccess } from '../../components/security/access';
import type {LocalizationHeadingWindow} from '../session/localization-headings';
import {createHeadingPanel} from '../webui/pages/heading/panel';
import {createTrajectoryPanel} from '../webui/pages/trajectory_preview/panel';
import {createStatisticsPanel} from '../webui/pages/statistics/panel';
declare const __BUILD_INFO__: string;
const importProgress = createTaskProgress($('progress'), $('progressText'));
const seriesKeys = Object.keys(headingSeriesLabels);
const sections = new SectionNavigation($('analysisSectionNav'), undefined, $('analysisNavigation'));

let profile: AnalysisProfile = validateProfile(settingsCache.read('profile') ?? DEFAULT_PROFILE);
const logger = new RuntimeLogger(logHistoryName, profile.defaults.logging ?? defaultLogSettings, createLoggingWorker);
const logPanel = new LogPanel(logger);
let info: DatasetInfo | undefined, current: CycleView | undefined, activeIndex = -1, serial = 0, revision = 0;
let sourceVersion = 0;
let workspaceBusy = false;
let centeredWindowPending = false;
const dirtyPages = new Map<AnalysisTab, boolean>();
const pageLoads = new Map<AnalysisTab, LoadState>();
let cycleLoad: LoadState = 'ready';
let viewTiming: { end: ReturnType<ButtonTiming['hold']>; armed: boolean } | undefined;
function beginViewTiming(action?: ButtonTiming) {
  viewTiming?.end('cancelled');
  viewTiming = action ? { end: action.hold(), armed: false } : undefined;
  return viewTiming;
}
let timelinePointer: number | undefined, lastLoggedCycle: string | undefined;
let rangeVersion = 0;
let rangeTimer: ReturnType<typeof setTimeout> | undefined;
const fileBounds = new Map<number, { first: number; last: number }>();
const controlByFile = new Map<number, CycleMeta[]>();
let worker: Worker | undefined;
let openingData: AbortController | undefined;
let recordingFiles: File[] = [];
let recordingNotices: UiMessage[] = [];
const pending = new Map<number, { worker: Worker; kind: string; resolve: (v: any) => void; reject: (e: Error) => void; progress?: (copy: UiMessage, fraction: number) => void }>();
const snapshots = new Map<string, CycleView>(), hiddenPins = new Set<string>();
let preferredFrame: SelectionState['frame'] = 'ego';
const selection: SelectionState = { primary: null, pinned: [], tab: 'trajectory', frame: preferredFrame, fullPlanning: false, visible: Object.fromEntries(seriesKeys.map(k => [k, true])) };
function selectedCycle() {
  return current?.meta.id === selection.primary ? current : undefined;
}
const headingWindows = new WeakMap<CycleView, LocalizationHeadingWindow>();
let headingRequest: {cycle: CycleView} | undefined;
let failedHeadingRequest: CycleView | undefined;
function ensureLocalizationHeadings() {
  const cycle = selectedCycle();
  if (!cycle || headingWindows.has(cycle) || headingRequest?.cycle === cycle) return;
  // A cached cycle can be reselected while its previous cancelled read is still returning.
  const request = {cycle};
  headingRequest = request;
  void rpc('localizationHeadings', {cycleId: cycle.meta.id}).then((result: LocalizationHeadingWindow | undefined) => {
    if (headingRequest === request && result) headingWindows.set(cycle, result);
  }).catch(reason => {
    if (headingRequest !== request || selectedCycle() !== cycle) return;
    failedHeadingRequest = cycle;
    headingWindows.set(cycle, {samples: [], issue:'定位航向读取失败，请重新选择周期。'});
    error(reason);
  }).finally(() => {
    if (headingRequest !== request) return;
    headingRequest = undefined;
    if (selectedCycle() !== cycle || !window.centuryAccess.allowed('page')) return;
    refreshPages(false, 'trajectorySequence', 'heading');
    updateLoadStatus();
  });
}

// The displayed snapshot may outlive the last selection while the worker is busy.
function syncCycleActions() {
  const cycle = selectedCycle();
  const valid = !!cycle && cycleLoad === 'ready' && !!worker;
  const notice = $('cycleNotice');
  const pending = !!selection.primary && !valid;
  if (selection.tab === 'statistics') statsPanel.exportsEnabled();
  notice.hidden = !pending || !['trajectory','heading','speed','trajectorySequence','solver','cilqrCost','statistics','faults'].includes(selection.tab ?? '');
  if (!notice.hidden) {
    const next = info?.cycles[activeIndex]?.seq ?? '—';
    notice.querySelector('span')!.textContent = cycleLoad === 'failed'
      ? t('周期 {0} 读取失败，当前结果不可用。', next)
      : current ? t('正在加载周期 {0}，上次结果为周期 {1}。', next, current.meta.seq ?? '—') : t('正在加载周期 {0}。', next);
    $('retryCycle').hidden = cycleLoad !== 'failed';
  }
  buttonById('pin').disabled = !valid || selection.pinned.includes(selection.primary!);
  buttonById('clearPins').disabled = !selection.pinned.length;
  buttonById('statsRun').disabled = !info?.cycles.length || workspaceBusy || !worker;
  for (const id of ['trajectoryCsv','trajectorySvg','speedCsv','speedSvg','headingCsv','headingSvg']) {
    const button = buttonById(id);
    const heading = id.startsWith('heading');
    const page = heading ? 'heading' : id.startsWith('speed') ? 'speed' : 'trajectory';
    button.disabled = !valid || selection.tab !== page || button.dataset.empty === 'true' ||
      (heading && (!headingWindows.has(cycle!) || pageLoads.get('heading') === 'loading' || pageLoads.get('heading') === 'failed')) ||
      (id.endsWith('Svg') && !!analysisTabs.get(page)?.page.querySelector('svg[data-plot-state="failed"]'));
  }
}
function updateLoadStatus() {
  syncCycleActions();
  refreshInspector();
  let state = selection.tab === 'localizationPose' ? 'ready' as LoadState : cycleLoad;
  if (state === 'ready' && selection.tab) {
    state = pageLoads.get(selection.tab) ?? 'ready';
    if (state === 'ready' && (selection.tab === 'heading' || selection.tab === 'trajectorySequence') &&
        headingRequest && headingRequest.cycle === current) state = 'loading';
    if (state === 'ready' && selection.tab === 'statistics' && statsPanel.pendingRows) state = 'loading';
  }
  if (state === 'ready' && selection.tab) {
    const page = analysisTabs.get(selection.tab)!.page;
    if (page.querySelector('svg[data-plot-state="failed"]')) state = 'failed';
    else if (page.querySelector('svg[data-plot-state="loading"]')) state = 'loading';
  }
  timeline.setLoadState(timeline.frame ? state : undefined);
  if (viewTiming?.armed && state !== 'loading') {
    viewTiming.end(state === 'ready' ? 'finished' : state === 'failed' ? 'failed' : 'cancelled');
    viewTiming = undefined;
  }
  const c = current?.meta;
  if (state === 'ready' && cycleLoad === 'ready' && timelinePointer === undefined && c && c.id === selection.primary && c.id !== lastLoggedCycle) {
    lastLoggedCycle = c.id;
    recordLog('INFO', message('控制周期加载完成。'), { cycle: c.id, sequence: c.seq ?? '', file: info?.files[c.file]?.name ?? '' });
  }
}
function pageLoad(tab: AnalysisTab, state: LoadState) {
  if (pageLoads.get(tab) === state) return;
  pageLoads.set(tab, state);
  if (selection.tab === tab) updateLoadStatus();
}
let activeCycleRequest: Promise<CycleView> | undefined;
let resumeCycle: (() => void) | undefined;
function wakeWaitingCycle() {
  const resume = resumeCycle;
  resumeCycle = undefined;
  resume?.();
}
let rawCache = new WeakMap<CycleView, Map<string, Promise<Message | undefined>>>();
let deferredSelection = false, stateNavigationSuspended = false;
async function readCycleRaw(cycle: CycleView, role: string, scope: 'page' | 'settings') {
  requireAccess(scope);
  let sources = rawCache.get(cycle);
  if (!sources) { sources = new Map(); rawCache.set(cycle, sources); }
  let request = sources.get(role);
  if (!request) {
    request = rpc('cycleRaw', { cycleId: cycle.meta.id, role });
    sources.set(role, request);
    request.catch(() => sources.delete(role));
  }
  const value = await request;
  requireAccess(scope);
  return value;
}

const integrationHelp = new PlanningIntegrationHelp(() => profile, (key, value) => window.centuryAccess.settings(() => {
  const after = {...profile, defaults: {...profile.defaults, [key]: value}};
  const saved = settingsCache.save([{group: 'profile', before: profile, after}], accessOperation('settings'));
  applyIntegrationAnchors({[key]: value});
  void trackButtonWork(saved).catch(reason => {
    if (profile.defaults[key] === value) {
      const confirmed = settingsCache.read('profile') ?? DEFAULT_PROFILE;
      applyIntegrationAnchors({[key]: confirmed.defaults[key]});
    }
    if (reason?.name !== 'AbortError') error(reason);
  });
}));
const readingCache=new Map<string,Promise<import('../../components/analysis/statistics/control-errors').ReadingInputs|undefined>>();
const pageState = {
  readInputs(id:string) {
    requireAccess('page');
    let result=readingCache.get(id);
    if (!result) {
      result=rpc('readingInputs',{cycleId:id});
      readingCache.set(id,result);
      if (readingCache.size>32) readingCache.delete(readingCache.keys().next().value!);
      result.catch(()=>{ if (readingCache.get(id)===result) readingCache.delete(id); });
    }
    return result;
  },
  selection,
  get cycle() { return selectedCycle(); },
  get localizationHeadings() { const cycle=selectedCycle(); return cycle && headingWindows.get(cycle); },
  get dataset() { return info; },
  get profile() { return profile; },
};
const headingPanel = createHeadingPanel(pageState, integrationHelp, integralHelpContent, {
  query: cycleId => rpc('roadHeadings',{cycleId}),
  map: roadMap => rpc('roadMap',{roadMap}),
  loading: status => pageLoad('heading',status), error,
});
const trajectoryPanel = createTrajectoryPanel(pageState, snapshots, hiddenPins, integrationHelp, integralHelpContent);
const statsPanel = createStatisticsPanel(pageState, headingPanel.xyFill, updateLoadStatus);
const {renderHeading} = headingPanel;
const {renderTrajectory, renderTrajectorySequence} = trajectoryPanel;
const {renderStatistics, renderRangeResult, renderReferenceUpdates, clearRangeView, emptyRangeCharts} = statsPanel;
const speedPanel = new SpeedPanel(selectedCycle, () => selection.frame,
  () => profile, integrationHelp);
const mpcPanel = new MpcAnalysisPanel(id => rpc('mpcRecorded', { cycleId:id }),
  (id, options) => rpc('solve', { cycleId:id, options }), error, clearError, state => pageLoad('solver', state), rpc, () => profile);
const cilqrCostPanel = new CilqrCostPanel(id => rpc('cilqrCost', { cycleId: id }), state => pageLoad('cilqrCost', state));
const refreshCilqrCost = () => cilqrCostPanel.update(selectedCycle(), !!selection.primary);
const faultPanel = new FaultPanel(
  () => ({ info, current: selectedCycle(), profile }),
  (format, cycleId, filter, sink, progress) => rpc('exportFaults', { format, cycleId, filter, sink }, [sink], progress),
  () => worker?.postMessage({ id: 0, kind: 'cancelFaultExport' }),
  (cycle, role) => readCycleRaw(cycle, role, 'page'),
  state => pageLoad('faults', state),
);
function jumpTimelineCycle(index: number) {
  requireAccess('page');
  void selectCycle(index);
}
function jumpTimelineFrame(index: number) {
  requireAccess('page');
  void selectTimelineFrame(index);
}
const timeline = new TimelineNavigation(jumpTimelineFrame, jumpTimelineCycle, role => void chooseTimelineSource(role));
const faultHistoryPanel = new FaultHistoryPanel({
  scan: progress => rpc('faultHistorySummary', {}, [], progress),
  page: faultHistory => rpc('faultHistoryEvents', { faultHistory }),
  cancel: () => worker?.postMessage({ id: 0, kind: 'cancelFaultHistory' }),
  cursor: () => timeline.frame,
  jump: async ({ role, frame }) => {
    requireAccess('page');
    await chooseTimelineSource(role, undefined, currentButton(), frame.id);
    return timeline.role === role && timeline.frame?.id === frame.id;
  },
});
const runtimeStatePanel: RuntimeStatePanel = new RuntimeStatePanel(() => {
  const cycle = info?.cycles[activeIndex];
  if (!cycle || cycle.id !== selection.primary) return { profile, info };
  const previous = cycle.previousControlIndex === undefined ? undefined : info?.cycles[cycle.previousControlIndex];
  return { profile, info, cycle, previous, view: current?.meta.id === cycle.id ? current : undefined };
}, {
  read: async (role,machine) => {
    const events = await rpc('stateEvents', { role, machine });
    requireAccess('page'); return events;
  },
  jump: jumpTimelineCycle,
  loadChanged: () => pageLoad('runtimeState', runtimeStatePanel.loadState),
}, () => renderCycleMeta(false));

function error(reason: unknown) { currentButton()?.mark('failed'); logFailure(reason); $('error').hidden = false; showStatus('error', errorNotice(reason)); }
function clearError() { $('error').hidden = true; showStatus('error'); }
function stopWorker(target = worker, reason = Error('数据会话已关闭或取消')) {
  if (!target) return;
  target.onmessage = null; target.onerror = null; target.terminate();
  if (worker === target) worker = undefined;
  for (const [id, request] of pending) {
    if (request.worker === target) { pending.delete(id); request.reject(reason); }
  }
}
async function newAnalysisWorker(signal: AbortSignal) {
  requireAccess('page');
  const active = await createRecordingWorker('analysis', () => signal.aborted);
  active.onmessage = (e: MessageEvent<WorkerResponse>) => {
    const value = e.data;
    const callback = pending.get(value.id);
    if (!callback || callback.worker !== active) return;
    if (value.kind === 'progress' && callback.progress) {
      callback.progress(value.message ?? message('处理中'), Number(value.data));
      return;
    }
    if (value.kind === 'progress') { showStatus('progressText', value.message ?? message('处理中')); importProgress(Number(value.data)); return; }
    pending.delete(value.id);
    if (value.kind === 'error') {
      const reason = new UiError(value.message ?? message('操作失败。原始错误见提示。'));
      logFailure(reason, { request: value.id, operation: callback.kind }, 'analysis'); callback.reject(reason);
    } else callback.resolve(value.data);
  };
  active.onerror = e => {
    const committed = worker === active;
    const reason = recordingWorkerError(e.message); markLogReported(reason);
    recordLog('FATAL', { ...message('分析 Worker 异常终止。'), detail: e.message }, undefined, 'analysis');
    stopWorker(active, reason);
    if (committed) error(reason);
  };
  return active;
}
function rpc(kind: string, data: Record<string, unknown> = {}, transfer: Transferable[] = [],
  progress?: (copy: UiMessage, fraction: number) => void, target = worker): Promise<any> {
  const id = ++serial;
  const action = currentButton();
  return trackButtonWork(new Promise((resolve, reject) => {
    if (!kind.startsWith('cancel')) requireAccess(kind === 'configure' || kind === 'commitConfiguration' || kind === 'fields' ? 'settings' : 'page');
    try {
      if (!target) throw Error('数据会话已关闭或取消');
      pending.set(id, { worker: target, kind, resolve, reject, progress });
      target.postMessage({ id, kind, ...data, ...(action ? { actionId: action.id } : {}) }, transfer);
    }
    catch (err) { pending.delete(id); reject(err); }
  }), action);
}
async function loadWithProto<T extends DatasetInfo = DatasetInfo>(kind: 'open' | 'configure', data: Record<string, unknown>, projectProto?: ProjectProtoInput,
  signal?: AbortSignal, progress?: (copy: UiMessage, fraction: number) => void, target = worker): Promise<T> {
  if (signal?.aborted) throw new UiError(message('操作已取消'));
  try { return await rpc(kind, { ...data, projectProto }, [], progress, target); }
  catch (reason) {
    if (!(reason instanceof DOMException && reason.name === 'DataCloneError' && projectProto && 'handle' in projectProto)) throw reason;
    if (signal?.aborted) throw new UiError(message('操作已取消'));
    const unavailable = { name: projectProto.name, issue: message('后台无法读取项目目录，使用录包定义。') };
    return rpc(kind, { ...data, projectProto: unavailable }, [], progress, target);
  }
}
const businessHost = $('businessHost');
function contextChapter(node?: HTMLElement) {
  if (node?.closest('#conversionDialog')) return 'conversion';
  if (node?.closest('#settingsDialog')) return settings.helpChapter;
  if (node?.closest('#logFloat')) return 'logs';
  if (node?.closest('#timelinePanel, #replanDialog')) return 'timeline';
  if (node?.closest('#workspaceHeader, #dropzone')) return 'overview';
  return selection.tab ?? 'overview';
}
const hideFeatureHint = installFeatureHints(businessHost, () => profile.defaults.tooltipDelaySec,
  node => describeControl(node, profile, contextChapter(node)));
const closeGuide = createWorkspaceHelp(businessHost, () => profile, source => {
  hideFeatureHint();
  if (source === 'settings') return settings.helpChapter;
  if (source === 'conversion') return source;
  return info ? selection.tab ?? 'overview' : 'overview';
}, () => !!info);
const controlErrorsPanel = new ControlErrorsPanel(pageState, () => info?.cycles[activeIndex],
  q => rpc('controlErrors', {...q}), () => worker?.postMessage({id:0, kind:'cancelControlErrors'}),
  load => pageLoad('controlErrors',load));
const posePanel = new LocalizationPosePanel({
  cycle: selectedCycle,
  profile: () => profile,
  cursor: () => timeline.frame && {frame: timeline.frame, role: timeline.role},
  query: (cursor, role, duration) => rpc('localizationPose', {cursor, role, duration}),
  cancel: () => worker?.postMessage({id: 0, kind: 'cancelLocalizationPose'}),
  frame: () => selection.frame,
  originChanged: () => { if (selection.tab === 'localizationPose') syncCoordinates(); },
  load: state => pageLoad('localizationPose', state),
  save: (value, notify) => window.centuryAccess.settings(() => {
    const before = profile, after = {...profile, defaults: {...profile.defaults, localizationPoseDurationSec: value}};
    const access = accessOperation('settings');
    notify();
    void trackButtonWork(settingsCache.save([{group: 'profile', before, after}], access)).then(() => {
      access.check();
      profile = {...profile, defaults: {...profile.defaults, localizationPoseDurationSec: value}};
      notify(message('已保存定位位姿默认时长。'));
    }).catch(reason => notify(errorNotice(reason)));
  }),
});
const conversionPanel = new ConversionPanel();
const timingPanel = new TimingPanel(
  (start, end, fileId, progress) => rpc('timing', { start, end, fileId }, [], progress),
  () => worker?.postMessage({ id: 0, kind: 'cancelTiming' }),
  state => pageLoad('timing', state), channelId=>rpc('timingPoints',{channelId}),
  (file,time,id)=>{
    if (!info || !timeline.count) return;
    const ns=BigInt(info.originNs)+BigInt(Math.round(time*1e9));
    const index=timeline.indexNear({id:id ?? '',file,t:time,logNs:String(ns)});
    if (timeline.frameAt(index)?.file!==file) error('当前来源未找到该序号。');
    else jumpTimelineFrame(index);
  },
);
const obstaclePanel = new ObstaclePanel({
  catalog:()=>rpc('obstacleCatalog'), scene:(frameId,inspection,obstacleEvent)=>rpc('obstacleScene',{frameId,inspection,obstacleEvent}),
  check:(inspection,progress)=>rpc('obstacleCheck',{inspection},[],(_,fraction)=>progress(fraction)),
  cancel:()=>worker?.postMessage({id:0,kind:'cancelObstacleCheck'}),
  defaults:()=>profile.obstacleInspection, cycle:()=>selection.primary ? info?.cycles[activeIndex] : undefined,
  cursor:()=>timeline.role !== 'control' ? timeline.frame : undefined,
  coordinate:()=>preferredFrame, load:state=>pageLoad('obstacles',state),
  save:inspection=>window.centuryAccess.settings(()=>{
    const after={...profile,obstacleInspection:inspection};
    const operation=accessOperation('settings');
    void trackButtonWork(settingsCache.save([{group:'profile',before:profile,after}],operation)).then(()=>{
      operation.check(); profile={...profile,obstacleInspection:inspection}; obstaclePanel.saved();
    }).catch(reason=>{if (reason?.name!=='AbortError') error(reason);});
  }),
});
function syncCoordinates() {
  const obstacle=selection.tab==='obstacles', pose=selection.tab==='localizationPose', coordinate=selectById('coordinate');
  const egoAvailable = pose ? posePanel.hasOrigin : obstacle || !!current?.anchor;
  $('coordinatePicker').hidden=!info || (!info.cycles.length && !obstacle && !pose);
  coordinate.querySelector<HTMLOptionElement>('option[value="ego"]')!.disabled=!egoAvailable;
  selection.frame=egoAvailable ? preferredFrame : 'map';
  coordinate.value=selection.frame;
}
function busy(value: boolean) {
  workspaceBusy = value;
  $('importStatus').hidden = !value;
  buttonById('profileApply').disabled = value;
  syncCycleActions();
  redrawHeader();
}
function renderFiles() {
  const summary = $('fileSummary');
  const expanded = new Set([...summary.querySelectorAll<HTMLDetailsElement>('details[open]')].map(node => node.dataset.file));
  summary.replaceChildren();
  if (info) {
    const size = info.files.reduce((sum,f)=>sum+f.size,0);
    const issues = info.files.reduce((sum,f)=>sum+f.warnings.length,0);
    const line = text('strong',[
      t('{0} 个文件',info.files.length), (size/1024**2).toFixed(1)+' MiB',
      t('{0} 条消息',info.totalMessages.toLocaleString()), t('{0} 个控制周期',info.cycles.length.toLocaleString()),
      issues ? t('{0} 项读取提示',issues) : '',
    ].filter(Boolean).join(' · '));
    line.dataset.datasetSummary = '';
    if (info.files.length>1)summary.append(line);
  }
  for (const [fileIndex, f] of (info?.files ?? []).entries()) {
    const chip = text('div', `F${fileIndex + 1} · ${f.name} · ${f.format} · ${(f.size / 1024 ** 2).toFixed(1)} MiB · ${t('{0} 条消息', f.count.toLocaleString())}`, 'file-badge');
    const controls=controlByFile.get(fileIndex), bounds=fileBounds.get(fileIndex);
    const extra=[t('{0} 个控制周期',controls?.length ?? 0),
      bounds && t('录包时间 {0} ～ {1} s',bounds.first.toFixed(6),bounds.last.toFixed(6))].filter(Boolean).join(' · ');
    if (controls?.length) chip.append(text('span',' · '+extra));
    chip.dataset.curveSource=extra;
    chip.tabIndex=0;
    if (f.warnings.length) {
      const details = document.createElement('details');
      details.dataset.file = String(fileIndex);
      details.open = expanded.has(details.dataset.file);
      const warnings = text('pre', f.warnings.map(copy => translate(copy)).join('\n'));
      warnings.title = f.warnings.map(copy => copy.detail).filter(Boolean).join('\n');
      details.append(text('summary', t('{0} 项读取提示', f.warnings.length)), warnings);
      chip.append(details);
    }
    summary.append(chip);
  }
  if (info?.perceptionFrameCount && !info.cycles.length) {
    summary.append(text('span',t('已载入 {0} 帧感知数据，可在障碍物信息中逐帧浏览。',info.perceptionFrameCount),'muted'));
  }
  if (info?.projectProto) {
    const { name, files, issues } = info.projectProto;
    const updated = info.channels.filter(c => c.schema?.source === 'combined' || c.schema?.source === 'project').length;
    const label = t('项目 Proto {0} · {1} 个协议文件 · {2} 个通道采用项目字段', name, files, updated);
    const chip = text('div', label, 'file-badge');
    if (issues.length) {
      const details = document.createElement('details');
      details.dataset.file = 'proto';
      details.open = expanded.has('proto');
      const notes = text('pre', issues.map(copy => translate(copy)).join('\n'));
      notes.title = issues.map(copy => copy.detail).filter(Boolean).join('\n');
      details.append(text('summary', t('{0} 项读取提示', issues.length)), notes);
      chip.append(details);
    }
    summary.append(chip);
  }
}
function resetStatisticsInterval() {
  for (const id of ['statsStart', 'statsEnd']) {
    const field = inputById(id);
    field.value = field.defaultValue;
  }
}
function clearSourceIndexes() {
  selectById('spectrumSource').replaceChildren();
  selectById('statsSource').replaceChildren(new Option(t('全部来源（保留重复）'),''));
  fileBounds.clear();
  controlByFile.clear();
}
function setDataset(value: DatasetInfo) {
  headingRequest = failedHeadingRequest = undefined;
  ++sourceVersion;
  pageLoads.clear();
  cilqrCostPanel.reset();
  runtimeStatePanel.releaseDataset(); info = value; activeIndex = -1; controlErrorsPanel.setDataset(value); timingPanel.setDataset(value); faultPanel.reset(); $('dropzone').hidden = true;
  timeline.setDataset(value); obstaclePanel.setDataset(value); syncCoordinates();
  faultHistoryPanel.setDataset(value);
  posePanel.reset();
  resetStatisticsInterval();
  clearSourceIndexes();
  for (const cycle of value.cycles) {
    let controls = controlByFile.get(cycle.file);
    if (!controls) controlByFile.set(cycle.file, controls = []);
    controls.push(cycle);
    const bounds = fileBounds.get(cycle.file);
    if (bounds) bounds.last = cycle.t;
    else fileBounds.set(cycle.file, { first: cycle.t, last: cycle.t });
  }
  renderFiles();
  const failed = value.channels.filter(c => c.error);
  if (failed.length) {
    const notice = { ...message('{0} 个消息通道无法读取。原始错误见提示。', failed.length),
      detail: failed.map(c => c.topic + '\n' + c.error).join('\n') };
    recordLog('WARNING', notice, { channels: failed.length }, 'analysis');
    $('error').hidden = false; showStatus('error', notice);
  }
  if (!value.cycles.length) {
    if (selection.tab === 'runtimeState') runtimeStatePanel.refresh();
    if (!value.timelineSources?.length) error('未找到可读取的控制周期。仍可查看 AEB 时刻、重规划时刻、组件事件、包内字段树和运行耗时。');
    return;
  }
  const sourceSelect = selectById('statsSource'); sourceSelect.replaceChildren();
  sourceSelect.add(new Option(t('全部来源（保留重复）'), ''));
  value.files.forEach((file, i) => { const option = document.createElement('option'); option.value = String(i); option.textContent = `F${i + 1} · ${file.name}`; sourceSelect.append(option); });
}
function renderRecordingNotices(notices = recordingNotices) {
  recordingNotices = notices;
  const list = $('recordingReport');
  list.replaceChildren(...notices.map(notice => {
    const item = text('li', translate(notice));
    if (notice.detail) item.title = notice.detail;
    return item;
  }));
  list.hidden = !notices.length;
}
async function openFiles(selected: File[], kind: InputKind = 'file', replace = false) {
  if (!selected.length || !window.centuryAccess.allowed('page') || (workspaceBusy && !openingData)) return;
  openingData?.abort();
  const operation = new AbortController();
  openingData = operation;
  const retained = replace ? 0 : recordingFiles.length;
  const files = retained ? recordingFiles.concat(selected) : selected;
  const displayName = (index: number) => files[index]!.webkitRelativePath || files[index]!.name;
  const action = currentButton();
  recordLog('INFO', message('正在打开录包。'), { files: selected.length, file: selected[0]!.name });
  let candidate: Worker | undefined;
  const discard = () => { if (candidate) { stopWorker(candidate); candidate = undefined; } };
  const finishIndexing = () => {
    if (openingData === operation) { openingData = undefined; busy(false); }
  };
  const cancel = () => { discard(); finishIndexing(); };
  operation.signal.addEventListener('abort', cancel, {once: true});
  try {
    clearError(); renderRecordingNotices([]); busy(true);
    importProgress(0); showStatus('progressText', message('识别文件与内嵌描述符…'));
    const project = await settings.projectInput();
    if (operation.signal.aborted) return;
    candidate = await newAnalysisWorker(operation.signal);
    if (operation.signal.aborted) { discard(); return; }
    const data = await duringButton(action, () => loadWithProto<DatasetInfo & {intake: RecordingIntake}>('open',
      {files, paths: files.map((_, i) => displayName(i)), retainedFileCount: retained, profile},
      project, operation.signal, undefined, candidate));
    if (operation.signal.aborted || !window.centuryAccess.allowed('page')) return;
    const {accepted, duplicates, failures} = data.intake;
    const issues = failures.map(({index, reason}) => ({
      ...message(index < retained ? '原录包「{0}」重新读取失败，已保留当前数据集。{1}' : '未加入「{0}」 · {1}', displayName(index), reason), detail: reason.detail,
    }));
    const notices = duplicates.map(index => message('已跳过同名且内容相同的文件「{0}」。', displayName(index)));
    const added = accepted.slice(retained);
    if (failures.some(failure => failure.index < retained) || !added.length) {
      if (issues.length) { action?.mark('failed'); error(new UiError(issues[0]!)); }
      renderRecordingNotices([...notices, ...issues.slice(1)]);
      return;
    }

    // Keep the active Worker usable until the new indices and comparison views are ready.
    if (retained && headingPanel.roads.file) {
      await rpc('roadMap',{roadMap:headingPanel.roads.file},[],undefined,candidate);
      if (operation.signal.aborted) return;
    }
    const pinViews = new Map<string, CycleView>();
    if (retained) {
      for (;;) {
        const missing = selection.pinned.filter(id => !pinViews.has(id));
        if (!missing.length) break;
        for (const id of missing) {
          pinViews.set(id, await rpc('cycle', {cycleId: id}, [], undefined, candidate));
          if (operation.signal.aborted) return;
        }
      }
    }
    requireAccess('page');
    const previousTimeline = retained ? timelineSelection() : undefined;
    const pins = retained ? selection.pinned : [];
    const hidden = retained ? [...hiddenPins] : [];
    revision++;
    stopWorker(); worker = candidate; candidate = undefined;
    clearDataView(!!retained);
    recordingFiles = accepted.map(index => files[index]!);
    selection.pinned = pins;
    for (const id of pins) snapshots.set(id, pinViews.get(id)!);
    for (const id of hidden) hiddenPins.add(id);
    setDataset(data);
    conversionPanel.updateAnalysis(added.map(index => files[index]!), data.files.slice(retained).map(file => file.format), kind, retained > 0);
    renderRecordingNotices([...notices, ...issues]);
    finishIndexing();
    const initialCycle = Math.max(0, data.cycles.findIndex(cycle => cycle.state?.includes('NORMAL')));
    await restoreTimeline(previousTimeline, initialCycle, action);
  } catch (reason) {
    if (!operation.signal.aborted && openingData === operation) { action?.mark('failed'); error(reason); }
  } finally {
    if (operation.signal.aborted) action?.mark('cancelled');
    operation.signal.removeEventListener('abort', cancel);
    discard(); finishIndexing();
  }
}
function clearDataView(keepMap=false) {
  clearSourceIndexes();
  headingRequest = failedHeadingRequest = undefined;
  rawCache = new WeakMap();
  dirtyPages.clear();
  headingPanel.roads.reset(keepMap);
  readingCache.clear();
  exitChartFullscreen();
  beginViewTiming();
  lastLoggedCycle = undefined;
  selection.primary = null;
  activeIndex = -1;
  ++sourceVersion;
  cycleLoad = 'ready';
  pageLoads.clear();
  timeline.setDataset();
  posePanel.reset();
  cilqrCostPanel.reset();
  runtimeStatePanel.releaseDataset();
  inputById('estimateTargetTravel').checked = false;
  deferredSelection = false; activeCycleRequest = undefined; wakeWaitingCycle();
  info = undefined; current = undefined; obstaclePanel.setDataset(); timingPanel.setDataset(); controlErrorsPanel.setDataset(); snapshots.clear(); selection.pinned = []; hiddenPins.clear();
  for (const id of ['fileSummary', 'faultSummary', 'associations', 'rawTree', 'horizonStats']) $(id).replaceChildren();
  invalidateRange();
  selectById('statsWindow').value = 'custom';
  resetStatisticsInterval();
  faultPanel.reset(); faultHistoryPanel.setDataset(); mpcPanel.resetDataset();
  if (selection.tab === 'runtimeState') runtimeStatePanel.refresh();
  renderControlState(); renderTrajectoryMode();
  $('timelinePanel').hidden = true; $('dropzone').hidden = false; renderHeading(); renderTrajectory(); renderTrajectorySequence(); speedPanel.render();
}
function metaText(syncInputs = true) {
  if (selection.tab === 'runtimeState') runtimeStatePanel.refresh();
  renderCycleMeta(syncInputs);
}
function renderControlState(c?: CycleMeta) {
  const controlState = $('cycleControlState'), source = $('controlStateSource');
  const rawState = recordedState(c), definition = runtimeStatePanel.controlDefinition;
  controlState.textContent = t('控制状态：{0}', controlStateLabel(rawState, definition));
  controlState.className = 'badge ' + controlStateTone(rawState, definition);
  if (rawState !== undefined) controlState.dataset.rawState = rawState;
  else delete controlState.dataset.rawState;
  if (!c) {
    source.textContent = t('打开数据包后显示。显示当前控制周期记录的控制状态。');
    timeline.repositionPopovers();
    return;
  }
  const binding = profile.bindings.state;
  const association = current?.meta.id === c.id ? current.associations.find(a => a.role === 'control') : undefined;
  const topic = association?.topic ?? profile.sources.control?.topics[0];
  const state = rawState === undefined ? t('字段未记录') : t('原始值 {0}', rawState);
  source.textContent = [t('控制消息'), topic, binding?.path || t('未配置字段'), state].filter(Boolean).join(' · ');
  timeline.repositionPopovers();
}
function renderCycleMeta(syncInputs: boolean) {
  const c = info?.cycles[activeIndex];
  const frame = timeline.frame;
  if (!info || !frame) {
    renderControlState();
    return;
  }
  const control = timeline.role === 'control';
  $('cycleCount').textContent = t(control ? '周期 {0} / {1}' : '帧 {0} / {1}', timeline.index + 1, timeline.count);
  $('cycleTime').textContent = t('录包时间 {0} s', frame.t.toFixed(control ? 6 : 9));
  $('cycleSequence').textContent = t(control ? '控制序号 {0}' : '来源序号 {0}', frame.seq ?? message('未记录'));
  const context = $('timelineControlContext');
  context.hidden = control;
  context.textContent = c ? t('关联控制序号 {0}（时间差 {1} s）', c.seq ?? message('未记录'),
    (Number(BigInt(frame.logNs) - BigInt(c.logNs)) / 1e9).toFixed(6)) : t('当前时刻无有效控制周期');
  for (const id of ['cycleControlState', 'cycleSolve', 'trajectoryMode', 'cycleReplan']) $(id).hidden = !c;
  renderControlState(c);
  $('cycleSolve').textContent = t('求解时间 {0} s', numberText(c?.solve, 6));
  const source = $('cycleSource');
  source.textContent = [t('来源 {0}', info.files[frame.file]?.name ?? ''), timeline.frameTopic(frame)].filter(Boolean).join(' · ');
  source.title = source.textContent;
  if (syncInputs) timeline.syncInputs();
}
/** Displays the selected planning signals without treating absent values as false. */
function renderTrajectoryMode() {
  const binding = profile.bindings.planningDiagonal, replanBinding = profile.bindings.planningReplan;
  const association = current?.associations.find(a => a.role === 'planning');
  const mode = $('trajectoryMode'), source = $('trajectoryModeSource');
  const replanButton = $('cycleReplan'), replanSource = $('replanSource');
  if (selection.primary && current?.meta.id !== selection.primary) {
    mode.textContent = t('轨迹模式：读取中…');
    replanButton.textContent = t('重规划：读取中…');
    mode.className = 'badge unknown';
    replanButton.className = 'badge unknown';
    source.textContent = '';
    replanSource.textContent = '';
    timeline.repositionPopovers();
    return;
  }
  const value = current?.planningModeValue;
  const known = typeof value === 'boolean' && association && !association.stale && ['consumed', 'time'].includes(association.mode);
  const replan = current?.planningReplan;
  const replanValue = current?.planningReplanValue;
  replanButton.textContent = t('重规划：{0}', message(replan === undefined ? '未知' : replan ? '是' : '否'));
  replanButton.className = 'badge ' + (replan === undefined ? 'unknown' : replan ? 'abnormal' : 'normal');
  const label = known ? value ? '斜行' : '普通' : '未知';
  mode.textContent = t('轨迹模式：{0}', message(label));
  mode.className = 'badge ' + (known ? 'normal' : 'unknown');
  const relation = association?.mode === 'consumed' ? '实际消费的规划' : association?.mode === 'time' ? '仅时间关联的规划' : '未关联到规划';
  const state = association?.stale ? t('消息已过期') : value === undefined ? t('字段未记录') : t('原始值 {0}', json(value, 0));
  const parts = [t(relation), association?.topic, binding?.path || t('未配置字段'), state];
  if (current?.historyReference) {
    parts.push(t('控制参考来自历史轨迹。此处显示关联规划的模式。'));
  }
  source.textContent = current ? parts.filter(Boolean).join(' · ') : t('打开数据包后显示。真值表示斜行，假值表示普通。');
  const replanState = association?.stale ? t('消息已过期') : replanValue === undefined ? t('字段未记录') : t('原始值 {0}', json(replanValue, 0));
  const replanParts = [t(relation), association?.topic, replanBinding?.path || t('未配置字段'), replanState];
  if (current?.historyReference) {
    replanParts.push(t('控制参考来自历史轨迹。此处显示关联规划的重规划标记。'));
  }
  replanSource.textContent = current ? replanParts.filter(Boolean).join(' · ') : t('打开数据包后显示。真值表示重规划，假值表示未重规划。');
  timeline.repositionPopovers();
}
function timelineSelection() {
  const frame = timeline.frame;
  return frame && {frame, role: timeline.role};
}

async function restoreTimeline(previous?: ReturnType<typeof timelineSelection>, initialCycle = 0, action = currentButton()) {
  const sources = info?.timelineSources ?? [];
  const role = sources.some(item => item.role === previous?.role) ? previous!.role
    : sources.find(item => item.role === 'control')?.role ?? sources.find(item => item.role === 'localization')?.role ?? sources[0]?.role;
  if (role === 'control') await selectTimelineFrame(previous ? timeline.indexNear(previous.frame) : initialCycle, action);
  else if (role) await chooseTimelineSource(role, previous?.frame, action);
  else render();
}

async function chooseTimelineSource(role: string, preserve?: TimelineFrame, action = currentButton(), frameId?: string) {
  const data = info;
  if (!data?.timelineSources?.some(item => item.role === role)) {
    if (frameId) throw new UiError(message('找不到该故障时刻的来源帧'));
    return;
  }
  const version = ++sourceVersion;
  worker?.postMessage({id: 0, kind: 'cancelTimelineFrames'});
  try {
    if (timeline.role === role && timeline.frame) {
      timeline.sourceStatus(role);
      if (frameId) {
        const index = timeline.indexForMessage(frameId);
        if (index < 0) throw new UiError(message('找不到该故障时刻的来源帧'));
        await selectTimelineFrame(index, action);
      }
      return;
    }
    if (role !== 'control') timeline.sourceStatus(role, message('正在读取时间轴来源…'));
    const frames: readonly TimelineFrame[] | undefined = role === 'control' ? data.cycles : await rpc('timelineFrames', {role});
    if (version !== sourceVersion || data !== info) return;
    requireAccess('page');
    if (!frames?.length) throw new UiError(message('该来源没有可选帧。'));
    const exact = frameId ? frames.findIndex(frame => frame.id === frameId) : undefined;
    if (exact === -1) throw new UiError(message('找不到该故障时刻的来源帧'));
    const previous = preserve ?? timeline.frame;
    timeline.setFrames(role, frames);
    await selectTimelineFrame(exact ?? (previous ? timeline.indexNear(previous) : 0), action);
  } catch (reason) {
    if (version !== sourceVersion || data !== info) return;
    if (frameId) {
      timeline.sourceStatus(timeline.role);
      throw reason;
    }
    timeline.sourceStatus(timeline.role, errorNotice(reason));
  }
}

async function selectCycle(index: number, action = currentButton()) {
  if (!info?.cycles.length) return;
  if (timeline.role !== 'control' || selectById('timelineSignalSource').value !== 'control') {
    ++sourceVersion;
    worker?.postMessage({id: 0, kind: 'cancelTimelineFrames'});
    timeline.setFrames('control', info.cycles);
  }
  await selectTimelineFrame(index, action);
}

async function selectTimelineFrame(index: number, action = currentButton()) {
  if (!info || !timeline.count) return;
  const next = Math.max(0, Math.min(timeline.count - 1, index));
  const frame = timeline.frameAt(next)!;
  const changed = timeline.frame?.id !== frame.id;
  const control = timeline.role === 'control' ? info.cycles[next] :
    controlAtCursor(controlByFile.get(frame.file) ?? [], frame, profile.sources.control!.maxAge);
  timeline.select(next, control?.index ?? -1);
  posePanel.refresh();
  const selectionRequest = selectControlContext(control, action);
  if (changed) {
    obstaclePanel.cycleChanged();
    timingPanel.selectTime(frame.t);
    scheduleWindow();
  }
  await selectionRequest;
}

async function selectControlContext(c: CycleMeta | undefined, action?: ButtonTiming) {
  activeIndex = c?.index ?? -1;
  if (!c) {
    if (selection.primary) {
      ++revision;
      wakeWaitingCycle();
      selection.primary = null;
      current = undefined;
      deferredSelection = false;
      mpcPanel.select(undefined);
      syncCoordinates();
      render();
    }
    cycleLoad = 'ready';
    metaText();
    updateLoadStatus();
    return;
  }
  const pageState = selection.tab && pageLoads.get(selection.tab);
  if (current?.meta.id === c.id && selection.primary === c.id && cycleLoad === 'ready' && pageState !== 'failed' && pageState !== 'cancelled') {
    renderCycleMeta(true);
    return;
  }
  if (failedHeadingRequest) {
    headingWindows.delete(failedHeadingRequest);
    failedHeadingRequest = undefined;
  }
  const requestRevision = ++revision;
  const timing = beginViewTiming(action);
  if (timing) timing.armed = true;
  selection.primary = c.id;
  cycleLoad = 'loading';
  // Start the foreground read before updating labels and laying out the timeline.
  const cached = snapshots.get(c.id);
  const initial = !cached && !activeCycleRequest && window.centuryAccess.allowed('page')
    ? duringButton(action, () => rpc('cycle', {cycleId:c.id})) : undefined;
  if (initial) activeCycleRequest=initial;
  updateLoadStatus();
  if (selection.tab === 'trajectory' && current?.meta.id !== c.id) $('trajectoryComparison').hidden = true;
  mpcPanel.select(c);
  if (selection.tab === 'cilqrCost' && current?.meta.id !== c.id) cilqrCostPanel.update(undefined, true);
  if (selection.tab === 'speed' && current?.meta.id !== c.id) speedPanel.render(false);
  const updateView = (update: () => void) => selection.tab === 'runtimeState'
    ? runtimeStatePanel.preserveReadingPosition(update) : timingPanel.preserveReadingPosition(update);
  updateView(() => { metaText(); renderTrajectoryMode(); });
  controlErrorsPanel.refresh();
  try {
    wakeWaitingCycle();
    let data = cached;
    if (!data) {
      if (!initial) {
        if (activeCycleRequest) await new Promise<void>(resolve => { resumeCycle = resolve; });
        if (requestRevision !== revision) return;
        if (!window.centuryAccess.allowed('page')) { deferredSelection = true; return; }
      }
      const request = initial ?? duringButton(action, () => rpc('cycle', { cycleId: c.id }));
      activeCycleRequest = request;
      try { data = await request as CycleView; }
      finally { if (activeCycleRequest === request) { activeCycleRequest = undefined; wakeWaitingCycle(); } }
    }
    if (requestRevision !== revision) return;
    if (!window.centuryAccess.allowed('page')) { deferredSelection = true; return; }
    const changed = current?.meta.id !== c.id;
    current = data; snapshots.set(c.id, data); for (const key of snapshots.keys()) if (snapshots.size > 24 && key !== c.id && !selection.pinned.includes(key)) snapshots.delete(key);
    syncCoordinates();
    updateView(() => render(changed));
    cycleLoad = 'ready';
    updateLoadStatus();
  } catch (e) {
    if (requestRevision !== revision) return;
    cycleLoad = 'failed';
    updateLoadStatus();
    error(e);
  }
}
function integralHelpContent(setting: 'trajectoryIntegrationAnchor' | 'headingIntegrationAnchor', field: 'body' | 'travel' = 'body') {
  const mode = profile.defaults[setting], data = current?.planningIntegrals[mode];
  const binding = mode === 'planning' ? 'cilqrInitialState' : mode === 'time' ? 'timeMatchPoint' : 'positionMatchPoint';
  const path = data?.coordinates.source.path ?? profile.bindings[binding].path;
  const geometry = setting === 'trajectoryIntegrationAnchor';
  const paragraphs = geometry ? planningTrajectoryHelpContent(profile.bindings, mode, path) : planningHeadingHelpContent(field, profile.bindings, mode, path);
  if (finite(data?.start)) paragraphs.unshift(text('p', t('本周期积分起点在预测时间 {0} s。', numberText(data.start, 6))));
  const evidence = geometry ? data?.coordinates.source : data?.headings.find(s => s.key.endsWith(field));
  if (evidence?.quality === 'unavailable') paragraphs.push(text('p', t(evidence.note)));
  return paragraphs;
}
function invalidateRange(state: LoadState = 'ready', retain=false) {
  ++rangeVersion; centeredWindowPending = false;
  clearTimeout(rangeTimer);
  worker?.postMessage({ id: 0, kind: 'cancelStatistics' });
  $('statsCancel').hidden = true;
  showStatus('rangeStatus');
  if (!retain && statsPanel.hasRange) clearRangeView();
  pageLoad('statistics', state);
}
function scheduleWindow() {
  const duration = Number(selectById('statsWindow').value);
  const cursor = timeline.frame;
  if (!(duration > 0) || !info?.cycles.length || !cursor) return;
  invalidateRange();
  const center = cursor.t;
  const source = selectById('statsSource').value;
  const bounds = source === '' ? { first: info.cycles[0]!.t, last: info.cycles.at(-1)!.t } : fileBounds.get(Number(source));
  const start = Math.max(bounds?.first ?? Infinity, center - duration / 2);
  const end = Math.min(bounds?.last ?? -Infinity, center + duration / 2);
  if (start > end) {
    inputById('statsStart').value = (center - duration / 2).toFixed(9);
    inputById('statsEnd').value = (center + duration / 2).toFixed(9);
    showStatus('rangeStatus', message('所选来源在该时窗内没有控制周期'));
    return;
  }
  inputById('statsStart').value = start.toFixed(9);
  inputById('statsEnd').value = end.toFixed(9);
  if (selection.tab !== 'statistics') { centeredWindowPending = true; return; }
  const version = rangeVersion;
  pageLoad('statistics', 'loading');
  showStatus('rangeStatus', message('正在更新选中时窗…'));
  rangeTimer = setTimeout(() => { void analyzeRange(version); }, 160);
}
async function analyzeRange(version: number, reuse=false) {
  if (!info || version !== rangeVersion) return;
  pageLoad('statistics', 'loading');
  const start = inputById('statsStart').valueAsNumber, end = inputById('statsEnd').valueAsNumber;
  const source = selectById('statsSource').value;
  $('statsCancel').hidden = false;
  showStatus('rangeStatus', message('正在计算误差统计…'));
  try {
    const result = await rpc('statistics', { start, end, reuse, spectrumStream:selectById('spectrumSource').value || undefined, fileId: source === '' ? undefined : Number(source) }, [],
      (copy, fraction) => { if (version === rangeVersion) showStatus('rangeStatus', message('{0} · {1}%', copy, Math.round(100 * fraction))); });
    if (version !== rangeVersion) return;
    if (!result.reused) statsPanel.applyRange(result);
    showStatus('rangeStatus', message('录包时间 {0} ～ {1} s · {2} 个控制周期', start.toFixed(6), end.toFixed(6), result.count));
    pageLoad('statistics', 'ready');
  } catch (err) {
    if (version === rangeVersion) {
      showStatus('rangeStatus', errorNotice(err));
      pageLoad('statistics', 'failed');
    }
  } finally { if (version === rangeVersion) $('statsCancel').hidden = true; }
}
const pageRenderers: Partial<Record<AnalysisTab, (reset: boolean) => void>> = {
  trajectory: renderTrajectory,
  trajectorySequence: renderTrajectorySequence,
  heading: renderHeading,
  speed: reset => speedPanel.render(reset),
  faults: reset => reset ? faultPanel.refresh() : faultPanel.refreshLanguage(),
  statistics: renderStatistics,
  runtimeState: () => runtimeStatePanel.refresh(),
  cilqrCost: refreshCilqrCost,
  solver: reset => mpcPanel.show(selectedCycle(), selection.frame, reset),
};

function renderActivePage() {
  const tab = selection.tab;
  if (!tab || !dirtyPages.has(tab)) return;
  const reset = dirtyPages.get(tab)!;
  dirtyPages.delete(tab);
  if (tab === 'heading' || tab === 'trajectorySequence') ensureLocalizationHeadings();
  pageRenderers[tab]?.(reset);
}
function refreshPages(reset: boolean, ...tabs: AnalysisTab[]) {
  for (const tab of tabs) dirtyPages.set(tab, reset || !!dirtyPages.get(tab));
  renderActivePage();
}
function render(resetZoom = true) {
  controlErrorsPanel.refresh();
  posePanel.refreshPoses();
  renderControlState(current?.meta ?? info?.cycles[activeIndex]);
  renderTrajectoryMode();
  if (selection.tab === 'runtimeState') runtimeStatePanel.refresh();
  for (const tab of ['trajectory','trajectorySequence','heading','speed','solver'] as const)
    dirtyPages.set(tab,resetZoom || !!dirtyPages.get(tab));
  refreshPages(true,'faults','statistics','cilqrCost');
}
function refreshLanguage() {
  logPanel.schedule(true);
  timeline.refreshLanguage();
  conversionPanel.render();
  renderRecordingNotices(); renderFiles();
  if (info?.cycles.length) selectById('statsSource').options[0].textContent = t('全部来源（保留重复）');
  metaText(false);
  renderTrajectoryMode();
  refreshPages(false, 'trajectory', 'trajectorySequence', 'heading', 'speed', 'faults', 'statistics', 'cilqrCost', 'solver');
  syncCycleActions();
  statsPanel.refreshChartLanguage();
  if (statsPanel.hasRange) renderRangeResult(false);
  else emptyRangeCharts();
  faultPanel.translateSources();
  faultHistoryPanel.refreshLanguage();
  controlErrorsPanel.refresh(true);
  posePanel.refreshLanguage();
  timingPanel.refreshLanguage(); obstaclePanel.refreshLanguage();
  mascot?.refreshLanguage();
  sections.refresh();
}
function chooseTab(tab: SelectionState['tab']) {
  exitChartFullscreen();
  const timing = beginViewTiming(currentButton());
  integrationHelp.hide();
  selection.tab = tab;
  for (const [id, {page}] of analysisTabs) {
    page.hidden = id !== tab;
  }
  const previousFrame=selection.frame; syncCoordinates();
  if (tab && previousFrame!==selection.frame) dirtyPages.set(tab,true);
  drawTabs(tab);
  $('noAnalysisTabs').hidden = tab !== null;
  if (tab === 'cilqrCost' || tab === 'solver' || tab === 'faults') dirtyPages.set(tab, dirtyPages.get(tab) ?? false);
  renderActivePage();
  if (tab === 'faults') faultHistoryPanel.activate();
  if (tab === 'runtimeState') runtimeStatePanel.refresh();
  if (tab === 'statistics') {
    statsPanel.showPendingRange();
    if (centeredWindowPending) scheduleWindow();
  }
  obstaclePanel.setActive(tab === 'obstacles');
  controlErrorsPanel.setActive(tab === 'controlErrors');
  posePanel.setActive(tab === 'localizationPose');
  timingPanel.setActive(tab === 'timing');
  sections.show(tab ? analysisTabs.get(tab)!.page : undefined);
  if (timing) timing.armed = true;
  updateLoadStatus();
}
function applyTabLayout(preferred = selection.tab) {
  const { tabOrder, hiddenTabs } = analysisTabLayout();
  const firstVisible = tabOrder.find(id => !hiddenTabs.includes(id)) ?? null;
  const next = preferred && !hiddenTabs.includes(preferred) ? preferred : firstVisible;
  if (next !== selection.tab) chooseTab(next);
  else drawTabs(next);
}
const pickerChoices = new WeakMap<HTMLInputElement, {replace: boolean; recursive: boolean; opener: HTMLButtonElement}>();
function pickRecordings(kind: InputKind, replace: boolean, recursive: boolean, opener: HTMLButtonElement) {
  const input = kind === 'directory' ? inputById('analysisDirectory') : inputById('files');
  pickerChoices.set(input, {replace, recursive, opener});
  chooseButtonFile(input);
}
function observeRecordingStrip() {
  const zone = $('dropzone'), picker = $('dropzonePicker'), workspace = $('analysisWorkspace');
  function measure() {
    const height = zone.getBoundingClientRect().height;
    const row = picker.getBoundingClientRect().height;
    const inset = row ? Math.min(height, row + 2 * parseFloat(getComputedStyle(picker).top)) : 0;
    // The bottom of the sticky panel and the top of the navigation meet at this inset.
    zone.style.top = (inset - height) + 'px';
    if (workspace.style.getPropertyValue('--recording-strip-height') !== inset + 'px') {
      workspace.style.setProperty('--recording-strip-height', inset + 'px');
      sections.refresh();
    }
  }
  const observer = new ResizeObserver(measure);
  observer.observe(zone, {box: 'border-box'});
  observer.observe(picker, {box: 'border-box'});
  window.addEventListener('pagehide', event => { if (!event.persisted) observer.disconnect(); });
  measure();
}
function bindActions() {
  $('timeline').addEventListener('pointerdown', event => { timelinePointer = event.pointerId; });
  const finishDrag = (event: PointerEvent) => {
    if (timelinePointer !== event.pointerId) return;
    timelinePointer = undefined;
    requestAnimationFrame(updateLoadStatus);
  };
  window.addEventListener('pointerup', finishDrag);
  window.addEventListener('pointercancel', finishDrag);
  headingPanel.bind();
  trajectoryPanel.bind();
  statsPanel.bindExports();
  $('referenceUpdates').closest('details')!.ontoggle = renderReferenceUpdates;
  for (const kind of ['file', 'directory'] as const) {
    const picker = kind === 'directory' ? inputById('analysisDirectory') : inputById('files');
    picker.oncancel = () => { pickerChoices.delete(picker); };
    picker.onchange = () => selectedButtonFile(picker, async () => {
      // Direct use of the original inputs opens a fresh dataset.
      const choice = pickerChoices.get(picker);
      pickerChoices.delete(picker);
      const selected = [...(picker.files ?? [])];
      picker.value = '';
      if (!selected.length) return;
      const files = kind === 'directory' ? directoryRecords(selected, choice?.recursive ?? false, true) : selected;
      if (!files.length) { error('文件夹中未找到匹配的录包。'); return; }
      await openFiles(files, kind, choice?.replace ?? true);
      if (choice && document.activeElement === document.body && !workspaceBusy && window.centuryAccess.allowed('page')) {
        const target = choice.opener.isConnected && !choice.opener.closest('[hidden]') ? choice.opener : buttonById('import');
        target.focus({preventScroll: true});
      }
    });
  }
  for (const name of ['dragover', 'drop'] as const) document.addEventListener(name, e => {
    e.preventDefault();
    if (document.querySelector('dialog[data-guide-document][open]') || dialogById('settingsDialog').open || dialogById('conversionDialog').open) return;
    if (name === 'dragover') $('dropzone').classList.add('drag');
    else { $('dropzone').classList.remove('drag'); void openFiles([...(e.dataTransfer?.files ?? [])]); }
  });
  $('cancel').onclick = () => {
    recordLog('INFO', message('已请求取消录包读取。'));
    if (openingData) {
      openingData.abort();
      renderRecordingNotices([message('操作已取消')]);
    }
  };
  $('retryCycle').onclick = () => jumpTimelineFrame(timeline.index);
  $('prev').onclick = () => jumpTimelineFrame(timeline.index - 1);
  $('next').onclick = () => jumpTimelineFrame(timeline.index + 1);
  const jumpByTime = () => {
    const raw = inputById('timeInput').value.trim();
    const time = Number(raw);
    if (!raw || !Number.isFinite(time)) return;
    timeline.locateTime(time);
  };
  const jumpBySeq = () => {
    const raw = inputById('seqInput').value.trim();
    if (!timeline.locateSequence(raw)) error(timeline.role === 'control' ? '未找到该控制序号。' : '当前来源未找到该序号。');
  };
  $('jumpTime').onclick = jumpByTime;
  $('jumpSeq').onclick = jumpBySeq;
  for (const [input, button, action] of [
    [inputById('timeInput'), $('jumpTime'), jumpByTime],
    [inputById('seqInput'), $('jumpSeq'), jumpBySeq],
  ] as const) {
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing || !timeline.count) return;
      event.preventDefault();
      keyboardButton(button, event.key, action);
    });
  }
  document.addEventListener('keydown', e => {
    if (!timeline.count || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey ||
        document.querySelector('dialog[open]') || !(e.target instanceof Element) ||
        e.target.closest('input, textarea, select, [contenteditable], #tabs, [role="menu"], [role="combobox"], [role="slider"], [data-chart-readout], [data-keyboard-local]')) return;
    for (let el: Element | null = e.target; el && el !== document.body; el = el.parentElement) {
      if (el.scrollWidth > el.clientWidth && /^(auto|scroll)$/.test(getComputedStyle(el).overflowX)) return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const back = e.key === 'ArrowLeft';
      keyboardButton(back ? $('prev') : $('next'), e.key, () => jumpTimelineFrame(timeline.index + (back ? -1 : 1)));
    }
  });
  const coordinate = selectById('coordinate');
  coordinate.onchange = () => {
    preferredFrame = coordinate.value === 'ego' ? 'ego' : 'map';
    syncCoordinates(); obstaclePanel.redraw(); posePanel.refreshCoordinates();
    controlErrorsPanel.refresh();
    refreshPages(true, 'trajectory', 'trajectorySequence', 'heading', 'speed', 'solver', 'statistics');
  };

  $('estimateTargetTravel').onchange = () => refreshPages(true, 'heading', 'statistics');


  $('statsWindow').onchange = () => {
    if (selectById('statsWindow').value === 'custom') invalidateRange();
    else scheduleWindow();
  };
  for (const id of ['statsStart', 'statsEnd']) $(id).oninput = () => {
    selectById('statsWindow').value = 'custom';
    invalidateRange();
  };
  $('statsSource').onchange = () => {
    selectById('spectrumSource').value='';
    if (selectById('statsWindow').value === 'custom') invalidateRange();
    else scheduleWindow();
  };
  $('spectrumSource').onchange = () => {
    invalidateRange();
    void trackButtonWork(analyzeRange(rangeVersion));
  };
  $('statsRun').onclick = () => {
    const file = selectById('statsSource').value;
    const reuse = !!statsPanel.sameRange(inputById('statsStart').valueAsNumber,inputById('statsEnd').valueAsNumber,
        file === '' ? undefined : Number(file));
    const timing = beginViewTiming(currentButton());
    invalidateRange('ready',reuse); void trackButtonWork(analyzeRange(rangeVersion,reuse));
    if (timing) timing.armed = true;
    updateLoadStatus();
  };
  $('statsCancel').onclick = () => { invalidateRange('cancelled'); showStatus('rangeStatus', message('统计已取消')); };


}

function applyIntegrationAnchors(anchors: Partial<IntegrationSettings>) {
  const tabs: Record<IntegrationSetting, AnalysisTab> = { trajectoryIntegrationAnchor: 'trajectorySequence', headingIntegrationAnchor: 'heading', speedIntegrationAnchor: 'speed' };
  const changed: AnalysisTab[] = [];
  for (const key of integrationSettingKeys) {
    const mode = anchors[key];
    if (mode && mode !== profile.defaults[key]) { profile.defaults[key] = mode; changed.push(tabs[key]); }
  }
  refreshPages(false, ...changed);
}
const mascot = __MASCOT_BUNDLED__
  ? new MascotHostCoordinator(document.getElementById('mascotStage'), {
      onOpenMascotSettings: () => settings.openTab('mascot'),
      onExternalConfigCommitted: () => {},
      onSyncSettingsNavigation: () => settings.syncSections(),
    })
  : undefined;
const settings = new Settings(() => profile, () => info, selectedCycle, async (value, project, reload, signal, save, commitLocal) => {
  const sourceWorker = worker;
  let accepted = false;
  busy(true); clearError();
  try {
    let data: (DatasetInfo & {configurationId: number}) | undefined;
    if (info) {
      data = reload
        ? await loadWithProto('configure', { profile: value, reloadProto: true }, project, signal,
          (copy, fraction) => showStatus('settingsProgress', message('{0} · {1}%', copy, Math.round(fraction * 100))))
        : await rpc('configure', { profile: value });
      if (!sourceWorker || worker !== sourceWorker) throw new UiError(message('数据会话已关闭或取消'));
    }
    signal.throwIfAborted(); requireAccess('settings');
    await save();
    signal.throwIfAborted(); requireAccess('settings');
    const previous = timelineSelection();
    const poseDurationChanged = value.defaults.localizationPoseDurationSec !== profile.defaults.localizationPoseDurationSec;
    const pins = selection.pinned.slice(), hidden = new Set(hiddenPins);
    profile = value;
    if (data && sourceWorker) {
      ++revision;
      try {
        const id = await rpc('commitConfiguration', {configurationId:data.configurationId}, [], undefined, sourceWorker);
        if (id !== data.configurationId || worker !== sourceWorker) throw new UiError(message('配置已失效，请重试。'));
        accepted = true;
      } catch (reason) {
        // Storage committed. Never resume a worker whose configuration is uncertain.
        stopWorker(sourceWorker);
        clearDataView();
        await commitLocal();
        if (!window.centuryAccess.allowed('page')) throw reason;
        const files = recordingFiles;
        recordingFiles = [];
        busy(false);
        await openFiles(files, 'file', true);
        if (!info || !worker) throw new UiError(message('设置已保存，请重新添加录包。'));
        data = {...info, configurationId:data.configurationId};
        accepted = true;
      }
      if (worker === sourceWorker) {
        clearDataView(true);
        setDataset(data);
      }
      const known = new Set(pins.length ? data.cycles.map(c => c.id) : []);
      for (const id of pins) {
        try {
          if (!known.has(id)) throw new UiError(message('当前时刻无有效控制周期'));
          const cycle:CycleView = await rpc('cycle',{cycleId:id});
          if (cycle.meta.id !== id || !window.centuryAccess.allowed('page')) continue;
          snapshots.set(id, cycle);
          selection.pinned.push(id);
          if (hidden.has(id)) hiddenPins.add(id);
        } catch (reason) {
          renderRecordingNotices([...recordingNotices,message('未能恢复叠加周期 {0}。{1}',id,errorNotice(reason))]);
        }
      }
    }
    if (!data || worker === sourceWorker) await commitLocal();
    if (poseDurationChanged) posePanel.applyDefault();
    if (data) await restoreTimeline(previous);
    refreshPages(true, 'heading', 'speed');
  } finally {
    if (!accepted && sourceWorker && sourceWorker === worker) sourceWorker.postMessage({id:0,kind:'cancelConfiguration'});
    busy(false);
  }
}, channelId => rpc('fields', { channelId }), () => {
  showStatus('settingsProgress', message('已请求取消，等待当前数据块结束…'));
  void rpc('cancelConfiguration').catch(error);
}, applyTabLayout, redrawWorkspaceHeader, (cycle, role) => readCycleRaw(cycle, role, 'settings'), applyIntegrationAnchors, logPanel, async value => {
  requireAccess('settings');
  profile.defaults.logging = value;
  await logger.configure(value);
}, () => posePanel.applyDefault(), mascot);
window.addEventListener('error', e => { if (e.error) { currentButton()?.mark('failed'); logFailure(e.error); } });
window.addEventListener('unhandledrejection', e => logFailure(e.reason));
$('buildInfo').textContent = __BUILD_INFO__;
const drawTabs = createAnalysisTabs($('tabs'), tab => {
  const changed = tab !== selection.tab;
  if (changed) chooseTab(tab);
  if (changed || !$('dropzone').hidden) {
    $('analysisWorkspace').scrollIntoView({block:'start', inline:'nearest', behavior:'instant'});
  }
});
intakeView($('dropzone'), transfer => {
  $('dropzone').classList.remove('drag');
  void openFiles([...transfer.files]);
});
const header = createWorkspaceHeader($('workspaceHeader'), $('dropzonePicker'), {
  pick: pickRecordings,
  convert: () => conversionPanel.open(),
  settings: () => settings.open(),
  close: () => {
    if (info || openingData) recordLog('INFO', message('已关闭数据集。'));
    openingData?.abort();
    revision++;
    stopWorker();
    clearDataView();
    recordingFiles = []; renderRecordingNotices([]);
    conversionPanel.updateAnalysis([], [], 'file');
    busy(false);
    clearError();
  },
  setLocale: changeLanguage,
  toggleTheme,
}, releaseShell);
function redrawWorkspaceHeader() {
  const {locale, theme, startupDiagnostics} = appearancePreferences();
  header(locale, theme === 'dark', workspaceBusy, !!info, startupDiagnostics ?? startupDiagnosticsDefault);
}
function redrawHeader() {
  redrawWorkspaceHeader();
  drawTabs(selection.tab);
}
onPlotLoadChange(updateLoadStatus);
setChartSampler(samples => rpc('chartSamples',{samples},[samples.y.buffer,samples.column.buffer,samples.run.buffer] as ArrayBuffer[]));
installButtonTiming($('businessHost'));
bindActions();
initAppearance(refreshLanguage, redrawHeader);
observeRecordingStrip();
installWorkbench();
recordLog(releaseShell === 'full' ? 'INFO' : 'WARNING', message(shellNotice[releaseShell]['zh-CN']));
recordLog('INFO', message('工作区已就绪。'));
applyTabLayout(analysisTabLayout().startupTab);
syncCycleActions();
sections.show(selection.tab ? analysisTabs.get(selection.tab)!.page : undefined);
faultPanel.reset();
mascot?.boot();
window.centuryAccess.onLock(scope => {
  mascot?.cancelLibraryWrites();
  rawCache = new WeakMap();
  closeGuide(); hideFeatureHint();
  settings.cancel();
  if (scope === 'page') {
    mascot?.setPauseReason('locked', true);
    beginViewTiming();
    conversionPanel.cancel();
    integrationHelp.hide(); faultPanel.cancel(); faultHistoryPanel.suspend(); mpcPanel.suspend();
    stateNavigationSuspended = true; runtimeStatePanel.releaseDataset();
    worker?.postMessage({ id: 0, kind: 'cancelStateEvents' });
    timeline.dismiss();
    if (pageLoads.get('statistics') === 'loading') {
      invalidateRange('cancelled');
      centeredWindowPending = Number(selectById('statsWindow').value) > 0;
    }
    obstaclePanel.lock(); hideFeatureHint(); controlErrorsPanel.setActive(false); posePanel.setActive(false);
    ++sourceVersion;
    worker?.postMessage({ id: 0, kind: 'cancelTimelineFrames' });
    timeline.sourceStatus(timeline.role);
    timingPanel.setActive(false);
    openingData?.abort();
    worker?.postMessage({ id: 0, kind: 'cancelStatistics' });
    worker?.postMessage({ id: 0, kind: 'cancelTiming' });
  }
});

$('accessDialog').addEventListener('close', () => {
  if (!window.centuryAccess.allowed('page')) return;
  mascot?.setPauseReason('locked', false);
  if (stateNavigationSuspended) {
    obstaclePanel.unlock(); stateNavigationSuspended = false; runtimeStatePanel.releaseDataset();
    if (selection.tab === 'runtimeState') runtimeStatePanel.refresh();
  }
  if (deferredSelection) { deferredSelection = false; void selectTimelineFrame(timeline.index); }
  if (selection.tab === 'solver') refreshPages(false, 'solver');
  if (selection.tab === 'faults') { faultHistoryPanel.activate(); void faultPanel.renderRaw(); }
  if (selection.tab === 'statistics' && $('referenceUpdates').closest('details')!.open) renderReferenceUpdates();
  if (selection.tab === 'statistics' && centeredWindowPending) scheduleWindow();
  controlErrorsPanel.setActive(selection.tab === 'controlErrors');
  posePanel.setActive(selection.tab === 'localizationPose');
  timingPanel.setActive(selection.tab === 'timing');
  if (window.centuryAccess.allowed('settings')) { void settings.preview(); logPanel.schedule(true); }
});
