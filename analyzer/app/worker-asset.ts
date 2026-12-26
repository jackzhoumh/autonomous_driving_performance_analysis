import {bindFeatureLoader} from '../../ui/feature-loader';
import { accessOperation, requireAccess } from '../../components/security/access';
import type { FeatureId, WorkerAssets } from '../../components/security/release-payload';
import type {SettingsCache} from '../common/settings-cache';
import type {ReleaseShell} from '../../components/security/release-shell';
import {message, UiError} from '../../base/i18n/i18n';
import { forwardLogEvent, type LogEvent } from '../../components/logging/runtime-log';
import type { MascotModelRecord, ModelAssetBundle } from '../../components/mascot/types';
import type {
  MascotPanelModuleApi,
  MascotRuntimeModuleApi,
  MascotVaultBridge,
} from '../webui/mascot/protocol';

const currentScript = document.currentScript as HTMLScriptElement & {
  reactRuntime?: unknown;
  assets: WorkerAssets & { features?:Partial<Record<FeatureId,string>>; loadResource?(id:string, tool?:'analysis'|'conversion'): Promise<Blob>; historyScope: string; mascot?: MascotVaultBridge; settingsCache: SettingsCache; shell: ReleaseShell; startupDiagnosticsDefault: boolean };
};
const assets = currentScript.assets;
export const releaseShell = assets.shell;
export const settingsCache = assets.settingsCache;
export const startupDiagnosticsDefault = assets.startupDiagnosticsDefault;
const sharedReactRuntime = currentScript.reactRuntime;
if (assets.loadResource) bindFeatureLoader(assets.loadResource, sharedReactRuntime);
else if (assets.features) bindFeatureLoader(async id => {
  const source=assets.features?.[id];
  if (!source) throw Error('Missing inline feature: ' + id);
  return new Blob([source]);
},sharedReactRuntime);
const mascotBridge = assets.mascot;
export const mascotAvailable = Boolean(mascotBridge);
export const logHistoryName = 'adpa-runtime-logs-v2-' + assets.historyScope;
const files = assets.binaries?.map(({id,tools,bytes})=>({id,tools,blob:new Blob([bytes],{type:'application/wasm'})})) ?? [];
delete assets.binaries;

let panelCache: Promise<{ api: MascotPanelModuleApi; catalog: MascotModelRecord[] }> | undefined;
// The SDK's shader manager is a module singleton. Use the same signed code in
// two module scopes so releasing a preview cannot delete the stage's shaders.
const runtimeCache = new Map<'stage' | 'preview', Promise<MascotRuntimeModuleApi>>();

function executeInlineBundle<T>(source: string, withReact: boolean): T {
  let registered: T | undefined;
  const script = Object.assign(document.createElement('script'), {
    ...(withReact ? { reactRuntime: sharedReactRuntime } : {}),
    mascotHost: {
      register(api: T) {
        registered = api;
      },
    },
  });
  script.textContent = source;
  document.body.append(script);
  script.remove();
  if (!registered) throw Error('Lazy mascot module failed to register');
  return registered;
}

export function loadMascotPanelModule(): Promise<{ api: MascotPanelModuleApi; catalog: MascotModelRecord[] }> {
  requireAccess('settings');
  if (!mascotBridge) return Promise.reject(Error('Mascot feature is not bundled in this build'));
  if (!panelCache) {
    panelCache = (async () => {
      const { js, catalogJson } = await mascotBridge.decryptPanel();
      const catalog = JSON.parse(catalogJson) as MascotModelRecord[];
      const api = executeInlineBundle<MascotPanelModuleApi>(js, true);
      return { api, catalog };
    })().catch(error => {
      panelCache = undefined;
      throw error;
    });
  }
  return panelCache;
}

export function loadMascotRuntimeModule(target: 'stage' | 'preview' = 'stage'): Promise<MascotRuntimeModuleApi> {
  const scope = target === 'preview' ? 'settings' : 'page';
  requireAccess(scope);
  if (!mascotBridge) return Promise.reject(Error('Mascot feature is not bundled in this build'));
  let entry = runtimeCache.get(target);
  if (!entry) {
    entry = (async () => {
      const js = await mascotBridge.decryptRuntime();
      requireAccess(scope);
      return executeInlineBundle<MascotRuntimeModuleApi>(js, false);
    })().catch(error => {
      runtimeCache.delete(target);
      throw error;
    });
    runtimeCache.set(target, entry);
  }
  return entry;
}

export async function loadBuiltinMascotModel(id: string): Promise<ModelAssetBundle | undefined> {
  requireAccess('page');
  if (!mascotBridge) return undefined;
  const pack = await mascotBridge.decryptModel(id);
  const fileMap = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const item of pack.files) fileMap.set(item.path, item.bytes);
  return { id, origin: 'builtin', entryFile: pack.entryFile, files: fileMap };
}

function launch(source: string | Blob, name: string, binaries: unknown) {
  requireAccess('page');
  const url = URL.createObjectURL(source instanceof Blob ? source.slice(0,source.size,'text/javascript') : new Blob([source], { type: 'text/javascript' }));
  let worker: Worker | undefined;
  try {
    worker = new Worker(url, { name });
    worker.postMessage(binaries);
    return worker;
  } catch (error) { worker?.terminate(); throw error; }
  finally { URL.revokeObjectURL(url); }
}
export function createLoggingWorker() {
  if (!assets.logging || !assets.glogWasm) throw Error('Missing glog');
  return launch(assets.logging, 'analysis-glog', assets.glogWasm);
}

/** Restricted previews may reject construction or report a scriptless startup error asynchronously. */
export function recordingWorkerError(reason: unknown): Error {
  const error = reason instanceof Error ? reason : new Error(String(reason ?? ''));
  if (releaseShell !== 'full' && (!error.message || error.name === 'SecurityError' ||
      typeof Worker === 'undefined' || /content security policy|access is denied|worker.*disallowed/i.test(error.message))) {
    return new UiError(message('预览环境限制了此操作所需的 Worker。请下载原 HTML 并用系统浏览器打开。'));
  }
  return error;
}

export async function createRecordingWorker(tool: 'analysis' | 'conversion', cancelled: () => boolean) {
  const access = accessOperation('page');
  const binaries = Object.fromEntries(files.filter(file=>file.tools.includes(tool)).map(file=>[file.id,file.blob]));
  let worker: Worker;
  try {
    const source = assets.loadResource ? await assets.loadResource(tool) : assets[tool];
    access.check();
    if (cancelled()) throw new DOMException('Cancelled', 'AbortError');
    worker = launch(source, 'recording-' + tool,
        [assets.recordWasm, tool==='analysis' ? assets.solverWasm : undefined, binaries, Boolean(assets.loadResource)]);
  } catch (error) { throw recordingWorkerError(error); }
  worker.addEventListener('message', (event: MessageEvent<{ runtimeLog?: LogEvent; resourceRequest?: string }>) => {
    if (event.data.resourceRequest && event.ports[0] && assets.loadResource) {
      event.stopImmediatePropagation();
      const port = event.ports[0];
      void assets.loadResource(event.data.resourceRequest, tool)
        .then(blob => { requireAccess('page'); port.postMessage(blob); })
        .catch(reason => port.postMessage(String(reason))).finally(() => port.close());
      return;
    }
    if (!event.data.runtimeLog) return;
    event.stopImmediatePropagation();
    forwardLogEvent(event.data.runtimeLog);
  });
  return worker;
}
export async function launchLocalTool(id: 'conversion', cancelled: () => boolean) {
  if (cancelled()) throw new DOMException('Cancelled', 'AbortError');
  return createRecordingWorker(id, cancelled);
}
