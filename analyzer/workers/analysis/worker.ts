import {prioritize} from '../../../base/yield-task';
import {readRoadMap, type RoadMap} from '../../../components/analysis/heading/road-map';
import {inspectionSettings} from '../../../components/analysis/obstacles/model';
import {registeredModels,runRegisteredModel,runRegisteredReference} from '../../../components/analysis/mpc/registered-solver';
import {compareModelRuns} from '../../../components/analysis/mpc/model-contract';
import {get as getPath} from '../../../base/util';
import {m4Rows} from '../../../components/recording/query-database';
import { installLogWriter, recordLog } from '../../../components/logging/runtime-log';
import { AnalysisEngine } from '../../session/engine';
import { DEFAULT_PROFILE, validateProfile } from '../../common/profile';
import type { AnalysisProfile, FileLike, ProjectProtoInput } from '../../../components/contracts/types';
import type {RecordingIntake, WorkerRequest, WorkerResponse} from '../../common/worker-protocol';
import { readRecordedMpc } from '../../../components/analysis/mpc/recorded';
import { solveSnapshot } from '../../../components/analysis/mpc/solver';
import { errorNotice, message, UiError, type UiMessage } from '../../../base/i18n/i18n';
import {recordingErrorNotice} from '../recording-error';
installLogWriter(event => globalThis.postMessage({ runtimeLog: event }), 'analysis');
const loggedTasks = new Set(['open', 'configure', 'statistics', 'controlErrors', 'timing', 'obstacleCheck', 'solve', 'exportFaults', 'faultHistorySummary', 'cilqrCost']);
let roadMap: RoadMap | undefined;
let engine = new AnalysisEngine(DEFAULT_PROFILE);
let queue = Promise.resolve();
let controlErrorsVersion = 0, statisticsVersion = 0, exportVersion = 0, timingVersion = 0;
let reloadVersion = 0, obstacleVersion = 0;
let timelineVersion = 0, poseVersion = 0, headingsVersion = 0, faultHistoryVersion = 0;
const stateVersions = new Map<string, number>();
let candidate: AnalysisEngine | undefined;
let prepared: { id: number; next: AnalysisEngine } | undefined;
const send = (value: WorkerResponse) => globalThis.postMessage(value);

async function load(files: FileLike[], profile: AnalysisProfile, project: ProjectProtoInput | undefined,
  progress: (copy: UiMessage, fraction: number) => void, version: number, paths?: string[], intake?: RecordingIntake) {
  const next = new AnalysisEngine(profile), cancelled = () => version !== reloadVersion;
  candidate = next;
  try {
    if (cancelled()) throw Error('操作已取消');
    const data = await next.open(files, progress, project, cancelled, paths, intake);
    if (cancelled()) throw Error('操作已取消');
    return { next, data };
  } catch (reason) {
    next.close();
    throw reason;
  } finally { candidate = undefined; }
}

globalThis.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  if (request.kind === 'commitConfiguration') {
    if (!prepared || prepared.id !== request.configurationId) {
      send({id:request.id,kind:'error',message:message('配置已失效，请重试。')});
      return;
    }
    engine = prepared.next;
    prepared = undefined;
    engine.commitCacheBudget();
    send({id:request.id,kind:'result',data:request.configurationId});
    return;
  }
  if (request.kind === 'cancelObstacleCheck') {obstacleVersion++; return;}
  if (['open','close','configure'].includes(request.kind)) obstacleVersion++;
  const obstacleToken=request.kind==='obstacleCheck'?++obstacleVersion:obstacleVersion;
  if (request.kind === 'cancelControlErrors') { controlErrorsVersion++; return; }
  if (request.kind === 'cancelStatistics') { statisticsVersion++; return; }
  if (request.kind === 'cancelFaultExport') { exportVersion++; return; }
  if (request.kind === 'cancelFaultHistory') { faultHistoryVersion++; return; }
  if (request.kind === 'cancelStateEvents') { stateVersions.clear(); return; }
  if (request.kind === 'cancelTiming') { timingVersion++; return; }
  if (request.kind === 'cancelTimelineFrames') { timelineVersion++; return; }
  if (request.kind === 'cancelLocalizationPose') { poseVersion++; return; }
  if (['open', 'configure', 'close'].includes(request.kind)) {
    exportVersion++; statisticsVersion++; timingVersion++; controlErrorsVersion++; timelineVersion++; poseVersion++; headingsVersion++; faultHistoryVersion++;
  }
  const reload = request.kind === 'open' || (request.kind === 'configure' && request.reloadProto);
  if (reload || request.kind === 'configure' || request.kind === 'close') { reloadVersion++; prepared = undefined; }
  const reloadToken = reloadVersion;
  const stateToken = request.kind === 'stateEvents' ? request.id : undefined;
  if (stateToken !== undefined) stateVersions.set(request.role!, stateToken);
  const errorsToken = request.kind === 'controlErrors' ? ++controlErrorsVersion : controlErrorsVersion;
  const statsToken = request.kind === 'statistics' ? ++statisticsVersion : statisticsVersion;
  const exportToken = exportVersion;
  const faultHistoryToken = request.kind === 'faultHistorySummary' ? ++faultHistoryVersion : faultHistoryVersion;
  const timingToken = request.kind === 'timing' ? ++timingVersion : timingVersion;
  const timelineToken = request.kind === 'timelineFrames' ? ++timelineVersion : timelineVersion;
  const headingsToken = request.kind === 'localizationHeadings' ? ++headingsVersion : headingsVersion;
  const poseToken = request.kind === 'localizationPose' ? ++poseVersion : poseVersion;
  if (request.kind === 'cancel' || request.kind === 'cancelConfiguration') {
    reloadVersion++;
    prepared = undefined;
    if (candidate) candidate.cancel(); else if (request.kind === 'cancel') engine.cancel();
    send({ id: request.id, kind: 'result', data: null });
    return;
  }
  const run = async () => {
    const started = performance.now();
    const progress = (message: UiMessage, fraction: number) => send({ id: request.id, kind: 'progress', message, data: fraction });
    try {
      const task = { operation: request.kind, request: request.id, ...(request.actionId === undefined ? {} : { actionId: request.actionId }), ...(request.cycleId ? { cycle: request.cycleId } : {}) };
      if (loggedTasks.has(request.kind)) recordLog('INFO', message('分析任务开始。'), task);
      let data: unknown;
      if (request.kind === 'timelineFrames' && timelineToken === timelineVersion) {
        data = await engine.timelineFrames(request.role!, () => timelineToken !== timelineVersion);
      }
      if (request.kind === 'localizationHeadings' && headingsToken === headingsVersion) {
        data = await engine.localizationHeadings(request.cycleId!, () => headingsToken !== headingsVersion);
      }
      if (request.kind === 'localizationPose' && poseToken === poseVersion) {
        data = await engine.localizationPose(request.cursor!, request.role!, request.duration!, () => poseToken !== poseVersion);
      }
      if (request.kind === 'open' || request.kind === 'configure') {
        const profile = validateProfile(request.profile ?? DEFAULT_PROFILE);
        const intake: RecordingIntake | undefined = request.retainedFileCount === undefined ? undefined :
          {retained: request.retainedFileCount, accepted: [], duplicates: [], failures: []};
        const result = reload
          ? await load(request.files ?? engine.files.map(file => file.file), profile, request.projectProto, progress, reloadToken, request.paths ?? engine.recordingPaths(), intake)
          : await engine.prepareConfiguration(profile, progress, () => reloadVersion !== reloadToken);
        if (reloadVersion !== reloadToken) throw Error('操作已取消');
        if (request.kind === 'open' || reload) {
          for (const file of result.data.files) for (const notice of file.warnings) recordLog('WARNING', notice, { file: file.name });
          for (const notice of result.data.projectProto?.issues ?? []) recordLog('WARNING', notice);
          recordLog('INFO', message('录包索引完成。'), { files: result.data.files.length, cycles: result.data.cycles.length, messages: result.data.totalMessages });
        }
        if (request.kind === 'configure') {
          prepared = { id: request.id, next: result.next };
          data = { ...result.data, configurationId: request.id };
        } else {
          engine.close(); engine = result.next;
          for (const failure of intake?.failures ?? []) {
            failure.reason = await recordingErrorNotice(new UiError(failure.reason));
            recordLog('WARNING', failure.reason, {file: request.files![failure.index]!.name});
          }
          data = intake ? {...result.data, intake} : result.data;
        }
      }
      if (request.kind === 'stateEvents') {
        const active = engine;
        data = await active.stateEvents(request.role!, request.machine, () => active !== engine || stateVersions.get(request.role!) !== stateToken);
      }
      if (request.kind === 'obstacleCatalog') data=engine.obstacles().catalog;
      if (request.kind === 'obstacleScene') data=await engine.obstacles().scene(request.frameId!,inspectionSettings(request.inspection),request.obstacleEvent);
      if (request.kind === 'obstacleCheck') {
        const active=engine;
        data=await active.obstacles().check(inspectionSettings(request.inspection),fraction=>progress(message('正在检查障碍物'),fraction),
          ()=>obstacleToken!==obstacleVersion || active!==engine);
      }
      if (request.kind === 'roadMap') {
        roadMap = request.roadMap ? await readRoadMap(request.roadMap) : undefined;
        data = roadMap?.lanes.size ?? 0;
      }
      if (request.kind === 'roadHeadings') data = await engine.roadHeadings(request.cycleId!,roadMap);
      if (request.kind === 'cycle') data = await prioritize(()=>engine.cycleView(request.cycleId!));
      if (request.kind === 'cilqrCost') data = await engine.cilqrCost(request.cycleId!);
      if (request.kind === 'chartSamples') data = await m4Rows(request.samples!);
      if (request.kind === 'cycleRaw') data = await engine.cycleRaw(request.cycleId!, request.role!);
      if (request.kind === 'fields') data = await engine.fields(request.channelId!);
      if (request.kind === 'controlErrors') {
        data = await engine.controlErrors(request.start!, request.end!, request.fileId, request.cycleId, progress, () => errorsToken !== controlErrorsVersion);
      }
      if (request.kind === 'statistics') {
        if (statsToken !== statisticsVersion) throw Error('统计时窗已切换');
        const stats = await engine.statistics(request.start!, request.end!, progress, request.fileId, () => statsToken !== statisticsVersion, request.spectrumStream);
        data = request.reuse ? {reused:true,count:stats.count} : stats;
      }
      if (request.kind === 'readingInputs') data=await engine.readingInputs(request.cycleId!);
      if (request.kind === 'timingPoints') data=engine.fullTiming(request.channelId!);
      if (request.kind === 'timing') {
        if (timingToken !== timingVersion) throw Error('耗时查询已取消');
        data = await engine.timing(request.start!, request.end, request.fileId, progress, () => timingToken !== timingVersion);
      }
      if (request.kind === 'faultHistorySummary' || request.kind === 'faultHistoryEvents') {
        const cancelled = () => faultHistoryToken !== faultHistoryVersion;
        if (cancelled()) throw new UiError(message('全包统计已取消'));
        data = request.kind === 'faultHistorySummary' ? await engine.faultHistorySummary(progress, cancelled) :
          engine.faultHistoryEvents(request.faultHistory!);
      }
      if (request.kind === 'exportFaults') {
        const writer = request.sink!.getWriter();
        try {
          data = await engine.exportDiagnostics(request.format!, request.cycleId, request.filter,
            chunk => writer.write(chunk), progress, () => exportToken !== exportVersion);
          await writer.close();
        } catch (error) {
          await writer.abort(error).catch(() => {});
          throw error;
        } finally { writer.releaseLock(); }
      }
      if (request.kind === 'registeredInput' || request.kind === 'registeredSolve') {
        const item = registeredModels.find(r => r.model.id === request.modelId);
        if (!item?.backends.acados) throw Error('Unregistered model');
        const snapshot = await engine.cycle(request.cycleId!);
        if (request.kind === 'registeredInput') {
          data = {x0:item.model.states.map(c => c.path ? getPath(snapshot.raw,c.path) ?? null : null),
            inputs:item.model.inputsPath ? getPath(snapshot.raw,item.model.inputsPath) : undefined};
        } else {
          const run = await runRegisteredModel(item.model,item.backends.acados,request.inputs!,request.options.iterations);
          let reference, referenceError;
          if (request.options.compareReference && item.backends.acado) {
            try {
              reference = await runRegisteredReference(item.model,item.backends.acado,request.inputs!,request.options.iterations);
            } catch (error) {
              referenceError = errorNotice(error);
            }
          }
          const comparison = reference && compareModelRuns(item.model,reference,run.final);
          if (comparison && (run.final.feedback !== 0 || reference?.trace.at(-1)?.feedback !== 0)) comparison.status = 'failed';
          data = {cycle:snapshot.meta, run, reference, referenceError, comparison};
        }
      }
      if (request.kind === 'mpcRecorded') data = readRecordedMpc(await engine.cycle(request.cycleId!), engine.profile);
      if (request.kind === 'solve') data = await solveSnapshot(await engine.cycle(request.cycleId!), engine.profile, request.options);
      if (request.kind === 'close') { roadMap = undefined; engine.close(); data = null; }
      if (loggedTasks.has(request.kind)) recordLog('INFO', message('分析任务完成。'), { ...task, durationMs: Number((performance.now() - started).toFixed(3)) });
      if (data instanceof Uint32Array && request.kind === 'chartSamples') globalThis.postMessage({id:request.id,kind:'result',data},[data.buffer]);
      else send({ id: request.id, kind: 'result', data });
    } catch (error) { send({id: request.id, kind: 'error', message: await recordingErrorNotice(error)}); }
  };
  // Read-only range jobs yield between batches. Foreground cycle reads share the block cache.
  if (request.kind === 'timelineFrames' || request.kind === 'localizationHeadings' || request.kind === 'localizationPose' || request.kind === 'obstacleCheck' || request.kind === 'obstacleScene' || request.kind === 'controlErrors' || request.kind === 'exportFaults' || request.kind === 'timing' || request.kind === 'statistics' || request.kind === 'stateEvents' || request.kind === 'faultHistorySummary' || request.kind === 'faultHistoryEvents') void queue.then(run);
  else queue = queue.then(run);
};
