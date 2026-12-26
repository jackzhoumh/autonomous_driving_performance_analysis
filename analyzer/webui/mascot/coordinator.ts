/**
 * Lightweight Virtual Proxy resident in entry/main.
 * The model database, Live2D runtime and mascot UI are loaded on demand:
 *  - The settings panel loads on first use. Selecting an uncached model loads Cubism for measurement.
 *  - The main stage and explicit details preview own independent rendering resources.
 */

import {
  DEFAULT_BUILTIN_MODEL_ID,
  DEFAULT_MASCOT_CONFIG,
  activeCanvas,
  normalizeMascotConfig,
  selectMascot,
  withCanvas,
  type MascotConfig,
  type MascotModelRecord,
  type MascotRuntimeTelemetry,
  type ModelAssetBundle,
} from '../../../components/mascot/types';
import {withModelCanvas, type ModelCanvas} from '../../../components/mascot/canvas-size';
import {checkpoint, EMPTY_PLAYBACK, playlist, rotationTurns, type Playback, type PlaybackStatus} from '../../../components/mascot/rotation';
import {digestHex} from '../../../components/security/crypto-platform';
import type { MascotPauseReason } from '../../../components/mascot/lifecycle';
import type {MascotModelRepository} from '../../../components/mascot/model-store';
import {accessOperation, requireAccess} from '../../../components/security/access';
import {message, t, UiError} from '../../../base/i18n/i18n';
import { recordLog, logFailure } from '../../../components/logging/runtime-log';
import {showStatus} from '../appearance';
import {
  loadBuiltinMascotModel,
  loadMascotPanelModule,
  loadMascotRuntimeModule,
  mascotAvailable,
  settingsCache,
} from '../../app/worker-asset';
import type {
  MascotLibraryHost,
  MascotPanelController,
  MascotRuntimeController,
} from './protocol';

const durationError = '请将每个角色的显示时长设为 1 分钟至 48 小时。';

export interface MascotCoordinatorCallbacks {
  onOpenMascotSettings(): void;
  onExternalConfigCommitted(config: MascotConfig): void;
  onSyncSettingsNavigation(): void;
}

export class MascotHostCoordinator {
  private applied: MascotConfig;
  private draft: MascotConfig;
  private panelController?: MascotPanelController;
  private panelLoading?: Promise<void>;
  private runtimeController?: MascotRuntimeController;
  private runtimeLoading?: Promise<MascotRuntimeController>;
  private panelLoaded = false;
  private runtimeLoaded = false;
  private readonly pauseReasons = new Set<MascotPauseReason>();
  private generation = 0;
  private draftVersion = 0;
  private invalidDuration = false;
  private pendingSelection = '';
  private progress: Playback = settingsCache.read('mascotPlayback') ?? EMPTY_PLAYBACK;
  private status: PlaybackStatus = {current: '', deadline: 0, failed: [], stopped: false};
  private rotationTimer?: number;
  private changing = false;
  private readonly settings = document.getElementById('settingsDialog') as HTMLDialogElement;
  private sizeRevision = 0;
  private measuring?: Promise<void>;
  private sizeStatus: 'ready' | 'loading' | 'fallback' = 'ready';
  private readonly measurements = new Map<string, Promise<ModelCanvas>>();
  private library?: MascotModelRepository;
  private libraryWrites?: AbortController;
  private restorePending = false;
  private folderButton?: HTMLButtonElement;
  private readonly modelStore: MascotLibraryHost['modelStore'] = create => {
    if (this.library) return this.library;
    const library = this.library = create(() => {
      requireAccess('settings');
      const signal = (this.libraryWrites ??= new AbortController()).signal;
      return {signal, check() {
        requireAccess('settings');
        signal.throwIfAborted();
      }};
    });
    // Both lazy modules use this same store, regardless of which one opened it first.
    let last = library.folderSnapshot().result;
    library.subscribeFolder(() => {
      this.updateFolderStatus();
      const {result, busy} = library.folderSnapshot();
      if (busy || last === result) return;
      last = result;
      const reload = result?.changedIds.includes(this.status.current || this.applied.activeModelId);
      if (this.applied.enabled && (reload || (this.applied.rotation.enabled && result?.records.length))) {
        this.refreshPlayback(reload);
      }
      if (this.panelController && result?.changedIds.includes(this.draft.activeModelId)) this.measureDraft();
    });
    return library;
  };

  cancelLibraryWrites(): void {
    this.cancelMeasurement();
    if (this.applied.enabled && this.library?.folderSnapshot().busy) this.restorePending = true;
    this.library?.cancelDirectorySync();
    this.libraryWrites?.abort();
    this.libraryWrites = undefined;
  }

  private resumeDirectorySync() {
    if (!this.restorePending || !this.applied.enabled || !this.library ||
        !window.centuryAccess.allowed('settings')) return;
    this.restorePending = false;
    void this.library.syncDirectory(undefined, this.status.current || this.applied.activeModelId, true).catch(error => {
      if (error?.name !== 'AbortError') logFailure(error, {operation: 'mascotFolder'});
    });
  }

  private updateFolderStatus() {
    if (!this.stageHost) return;
    const snapshot = this.library?.folderSnapshot();
    const permission = snapshot?.permission;
    const blocked = permission === 'denied' || permission === 'prompt';
    const failed = snapshot?.directory && (snapshot.error || permission === 'unavailable' && snapshot.directory.handle ||
      (snapshot.result && !snapshot.result.records.length));
    const state = !this.applied.enabled ? 'off' : snapshot?.busy ? 'scanning' :
      blocked ? 'permission' : failed ? 'error' : snapshot?.directory?.handle ? 'ready' : 'idle';
    this.stageHost.dataset.mascotFolder = state;
    if (state !== 'error' && state !== 'permission') {
      this.folderButton?.remove();
      return;
    }
    if (!this.folderButton) {
      this.folderButton = document.createElement('button');
      this.folderButton.type = 'button';
      this.folderButton.className = 'mascot-folder-status';
      this.folderButton.dataset.help = 'mascotReloadFolderBtn';
      this.folderButton.onclick = () => this.callbacks.onOpenMascotSettings();
    }
    this.folderButton.textContent = blocked ? t('模型文件夹需要授权') : t('查看模型加载问题');
    if (!this.folderButton.isConnected) this.stageHost.append(this.folderButton);
  }

  constructor(
    private readonly stageHost: HTMLElement | null,
    private readonly callbacks: MascotCoordinatorCallbacks,
  ) {
    this.applied = normalizeMascotConfig(settingsCache.read('mascot') ?? DEFAULT_MASCOT_CONFIG);
    this.draft = structuredClone(this.applied);
    if (document.hidden) this.pauseReasons.add('background');
    this.updateStageAttributes();
  }

  get available(): boolean {
    return mascotAvailable && !!this.stageHost;
  }

  getApplied(): MascotConfig {
    return structuredClone(this.applied);
  }

  getDraft(): MascotConfig {
    return structuredClone(this.draft);
  }

  private cancelMeasurement() {
    ++this.sizeRevision;
    this.measuring = undefined;
    this.sizeStatus = 'ready';
  }

  async prepareForSave() {
    if (this.invalidDuration) {
      throw new UiError(message(durationError));
    }
    while (this.measuring) await this.measuring;
  }

  private resetEditor() {
    this.draftVersion++;
    this.pendingSelection = '';
    this.invalidDuration = false;
    this.cancelMeasurement();
  }

  private async measure(config: MascotConfig): Promise<ModelCanvas | undefined> {
    const library = this.library;
    if (!library || !config.activeModelId) return;
    const record = await library.getImported(config.activeModelId);
    if (!record) return;
    const cached = activeCanvas(config).native;
    if (cached && cached.digest === record.contentHash) return cached;
    // Legacy records do not have a bundle digest until their next import.
    const key = record.contentHash ?? record.id + ':' + record.importedAt;
    let read = this.measurements.get(key);
    if (!read) {
      read = (async () => {
        const bytes = await library.loadImportedMoc(record);
        if (!bytes) throw Error('Missing model data');
        const digest = record.contentHash ?? await digestHex('SHA-256', bytes);
        if (cached?.digest === digest) return cached;
        const api = await loadMascotRuntimeModule();
        this.runtimeLoaded = true;
        this.updateStageAttributes();
        return {...await api.measureModelCanvas(bytes), digest};
      })();
      this.measurements.set(key, read);
    }
    try { return await read; }
    catch {
      this.measurements.delete(key);
      return undefined;
    }
  }

  private measureDraft() {
    this.cancelMeasurement();
    const id = this.draft.activeModelId;
    if (!id || !this.library || !window.centuryAccess.allowed('settings')) return;
    const revision = this.sizeRevision;
    this.sizeStatus = 'loading';
    this.measuring = this.measure(this.draft).then(native => {
      if (revision !== this.sizeRevision || this.draft.activeModelId !== id ||
          !window.centuryAccess.allowed('settings')) return;
      this.sizeStatus = native ? 'ready' : 'fallback';
      this.draft = withCanvas(this.draft, withModelCanvas(activeCanvas(this.draft), native));
      // A measured default alone is not an unsaved settings edit.
      if (this.applied.activeModelId === id) {
        this.applied = withCanvas(this.applied, withModelCanvas(activeCanvas(this.applied), native));
      }
    }).finally(() => {
      if (revision === this.sizeRevision) {
        this.measuring = undefined;
        this.panelController?.render();
      }
    });
    this.panelController?.render();
  }

  setDraft(next: MascotConfig): void {
    this.resetEditor();
    this.draft = normalizeMascotConfig(next);
    this.measureDraft();
    this.panelController?.render();
  }

  restoreDraft(): void {
    this.resetEditor();
    this.draft = structuredClone(this.applied);
    this.panelController?.render();
  }

  hasDraftChanges(): boolean {
    return this.invalidDuration || !!this.pendingSelection || JSON.stringify(this.draft) !== JSON.stringify(this.applied);
  }

  /** Called once after workspace mount. Does nothing when mascot is disabled (default). */
  boot(): void {
    if (!this.available) return;
    this.settings.addEventListener('close', () => this.armRotation());
    document.addEventListener('visibilitychange', () => {
      this.setPauseReason('background', document.hidden);
    });
    window.addEventListener('pagehide', () => this.setPauseReason('background', true));
    window.addEventListener('pageshow', () => this.setPauseReason('background', document.hidden));
    document.addEventListener('freeze', () => this.setPauseReason('background', true));
    document.addEventListener('resume', () => this.setPauseReason('background', document.hidden));

    if (this.applied.enabled) {
      // Draw the last committed model first. Never open a picker during startup.
      void this.syncRuntime(this.applied).then(() => {
        this.restorePending = this.applied.enabled;
        this.resumeDirectorySync();
      }).catch(error => logFailure(error, {operation: 'mascotRuntime'}));
    }
  }

  /** Lazily loads and mounts the mascot settings UI only when the user visits Settings -> Mascot. */
  async openSettingsPanel(container: HTMLElement): Promise<void> {
    if (!this.available) return;
    this.resumeDirectorySync();
    if (this.panelController) {
      this.measureDraft();
      this.panelController.render();
      return;
    }
    if (!this.panelLoading) {
      this.panelLoading = (async () => {
        const { api, catalog } = await loadMascotPanelModule();
        this.panelLoaded = true;
        this.updateStageAttributes();
        recordLog('INFO', message('已按需加载看板娘设置与模型库模块。'));
        this.panelController = api.mountSettingsPanel(container, catalog, {
          modelStore: this.modelStore,
          createPreview: async () => (await loadMascotRuntimeModule('preview')).createPreview(),
          playback: () => this.status,
          pendingSelection: () => this.pendingSelection,
          retryPlayback: () => {
            if (!this.changing && this.status.stopped && this.applied.enabled && this.applied.rotation.enabled) {
              this.refreshPlayback();
            }
          },
          draftVersion: () => this.draftVersion,
          onInvalidDuration: invalid => {
            if (this.invalidDuration && !invalid &&
                document.getElementById('settingsError')?.textContent === t(durationError)) {
              showStatus('settingsError');
            }
            this.invalidDuration = invalid;
          },
          canvasStatus: () => this.sizeStatus,
          getDraft: () => this.getDraft(),
          getApplied: () => this.getApplied(),
          onDraftChange: (next, manualSelection) => {
            const changed = next.activeModelId !== this.draft.activeModelId;
            this.draft = normalizeMascotConfig(next);
            if (changed || !next.rotation.enabled) this.pendingSelection = '';
            if (manualSelection && next.rotation.enabled) this.pendingSelection = this.draft.activeModelId;
            if (changed) this.measureDraft();
            this.panelController?.render();
          },
          onModelsDeleted: ids => this.removeModels(ids),
          onCatalogUpdated: imported => {
            this.callbacks.onSyncSettingsNavigation();
            if (this.applied.enabled && this.applied.rotation.enabled && !this.changing) {
              const members = playlist(this.applied.rotation, imported.map(item => item.id));
              if (JSON.stringify(members) !== JSON.stringify(this.progress.members)) this.refreshPlayback();
            }
          },
          onSyncNavigation: () => this.callbacks.onSyncSettingsNavigation(),
        });
        this.measureDraft();
        this.callbacks.onSyncSettingsNavigation();
      })().catch(error => {
        this.panelLoading = undefined;
        logFailure(error, { operation: 'mascotPanelLoad' });
        throw error;
      });
    }
    await this.panelLoading;
  }

  /** Applies committed configuration; loads WebGL runtime only if enabled, otherwise disposes resources. */
  async applyConfig(next: MascotConfig): Promise<void> {
    const restart = !!this.pendingSelection && this.pendingSelection === next.activeModelId;
    this.resetEditor();
    const normalized = normalizeMascotConfig(next);
    this.applied = structuredClone(normalized);
    this.draft = structuredClone(normalized);
    this.panelController?.render();
    if (!this.available) return;
    await this.syncRuntime(this.applied, {restart});
  }

  setPauseReason(reason: MascotPauseReason, paused: boolean): void {
    if (paused) this.pauseReasons.add(reason);
    else this.pauseReasons.delete(reason);
    if (reason === 'locked' && this.stageHost) {
      this.stageHost.hidden = paused || !this.applied.enabled;
      if (!paused) this.resumeDirectorySync();
    }
    this.runtimeController?.setPaused(reason, paused);
    this.armRotation();
    this.updateStageAttributes();
  }

  refreshLanguage(): void {
    this.updateFolderStatus();
    this.panelController?.refreshLanguage();
    this.runtimeController?.refreshLanguage();
  }

  telemetry(): MascotRuntimeTelemetry {
    if (this.runtimeController) return this.runtimeController.telemetry();
    return {
      state: this.panelLoaded ? 'settingsOnly' : 'unloaded',
      activeModelId: null,
      activeStrategy: null,
      activeIdleGroup: null,
      activeMotionCount: 0,
      frameCount: 0,
      breathParams: [],
      eyeBlinkParams: [],
      lastBreathValue: null,
      lastEyeOpenValue: null,
      contextLostCount: 0,
      webglActive: false,
    };
  }

  private async ensureRuntime(): Promise<MascotRuntimeController> {
    if (this.runtimeController) return this.runtimeController;
    if (!this.runtimeLoading) {
      this.runtimeLoading = (async () => {
        const api = await loadMascotRuntimeModule();
        this.runtimeLoaded = true;
        this.updateStageAttributes();
        recordLog('INFO', message('已按需加载 Live2D WebGL 运行时。'));
        const controller = api.createStage(this.stageHost!, {
          modelStore: this.modelStore,
          loadBuiltinBundle: (id: string): Promise<ModelAssetBundle | undefined> => loadBuiltinMascotModel(id),
          onPositionCommitted: (right, bottom) => {
            const position = { anchor: 'bottom-right' as const, right, bottom };
            const before = this.applied;
            this.applied = { ...this.applied, position };
            this.draft = { ...this.draft, position };
            void settingsCache.save([{group: 'mascot', before, after: this.applied}], accessOperation('page'))
                .catch(reason => { if (reason?.name !== 'AbortError') logFailure(reason); });
            this.panelController?.render();
          },
          onRequestOpenSettings: () => this.callbacks.onOpenMascotSettings(),
          onRequestDisable: () => {
            const disabled = { ...this.applied, enabled: false };
            void settingsCache.save([{group: 'mascot', before: this.applied, after: disabled}], accessOperation('page'))
                .then(() => this.applyConfig(disabled)).then(() => {
              this.callbacks.onExternalConfigCommitted(disabled);
            }).catch(reason => { if (reason?.name !== 'AbortError') logFailure(reason); });
          },
          onStatusError: reason => {
            logFailure(reason, { operation: 'mascotRuntime' });
          },
        });
        for (const reason of this.pauseReasons) {
          controller.setPaused(reason, true);
        }
        this.runtimeController = controller;
        return controller;
      })().catch(error => {
        this.runtimeLoading = undefined;
        logFailure(error, { operation: 'mascotRuntimeLoad' });
        throw error;
      });
    }
    return this.runtimeLoading;
  }

  private async removeModels(ids: string[]) {
    const removed = new Set(ids);
    const remove = (config: MascotConfig) => {
      const next = removed.has(config.activeModelId) ? selectMascot({
        ...config, enabled: config.enabled && config.rotation.enabled,
      }, DEFAULT_BUILTIN_MODEL_ID) : config;
      return {...next, rotation: {...next.rotation, order: next.rotation.order.filter(id => !removed.has(id))}};
    };
    if (removed.has(this.draft.activeModelId)) this.cancelMeasurement();
    if (removed.has(this.pendingSelection)) this.pendingSelection = '';
    this.draft = remove(this.draft);
    const before = this.applied;
    const next = remove(before);
    if (JSON.stringify(next) !== JSON.stringify(before)) {
      await settingsCache.save([{group: 'mascot', before, after: next}], accessOperation('settings'));
    }
    this.applied = next;
    if (before.enabled && (removed.has(this.status.current) || before.rotation.enabled ||
        removed.has(before.activeModelId))) await this.syncRuntime(next);
    this.panelController?.render();
  }

  private refreshPlayback(reload = false, timed = false) {
    void this.syncRuntime(this.applied, {reload, timed}).catch(error => {
      if (error?.name !== 'AbortError') logFailure(error, {operation: 'mascotRuntime'});
    });
  }

  private deferred() {
    return this.settings.open || this.pauseReasons.size > 0 || document.hidden ||
      !window.centuryAccess.allowed('page');
  }

  /** Wall-clock deadlines survive timer throttling. Never schedule a backlog. */
  private armRotation() {
    clearTimeout(this.rotationTimer);
    if (this.changing || !this.applied.enabled || !this.applied.rotation.enabled ||
        !this.status.deadline || this.status.stopped || this.deferred()) return;
    const wait = Math.max(0, this.status.deadline - Date.now());
    this.rotationTimer = window.setTimeout(() => {
      if (this.deferred()) return;
      if (Date.now() < this.status.deadline) this.armRotation();
      else this.refreshPlayback(false, true);
    }, wait);
  }

  private saveProgress(next: Playback) {
    const before = this.progress;
    this.progress = next;
    if (JSON.stringify(next) === JSON.stringify(before) || !window.centuryAccess.allowed('page')) return;
    void settingsCache.save([{group: 'mascotPlayback', before, after: next}], accessOperation('page'))
      .catch(error => { if (error?.name !== 'AbortError') logFailure(error, {operation: 'mascotPlayback'}); });
  }

  private releaseStage() {
    // A pending module load is shared with any subsequent enable request.
    if (this.runtimeController) {
      this.runtimeController.dispose();
      this.runtimeController = undefined;
      this.runtimeLoading = undefined;
    }
    if (this.stageHost) this.stageHost.hidden = true;
  }

  private async syncRuntime(config: MascotConfig, options: {
    reload?: boolean; timed?: boolean; restart?: boolean;
  } = {}): Promise<void> {
    const {reload, timed, restart} = options;
    const token = ++this.generation;
    const current = () => token === this.generation && this.applied.enabled &&
      window.centuryAccess.allowed('page') && (!timed || !this.deferred());
    clearTimeout(this.rotationTimer);
    this.changing = true;
    try {
      if (!config.enabled) {
        this.restorePending = false;
        this.library?.cancelDirectorySync();
        this.releaseStage();
        this.saveProgress(EMPTY_PLAYBACK);
        this.status = {current: '', deadline: 0, failed: [], stopped: false};
        recordLog('INFO', message('已关闭看板娘并释放 WebGL 渲染资源。'));
        return;
      }
      const controller = await this.ensureRuntime();
      if (!current()) {
        if (!this.applied.enabled && controller === this.runtimeController) this.releaseStage();
        return;
      }
      const rotating = config.rotation.enabled;
      const members = rotating ? playlist(config.rotation, (await this.library!.listImported()).map(model => model.id)) :
        [config.activeModelId];
      if (!current()) return;
      if (!rotating) this.saveProgress(EMPTY_PLAYBACK);
      const progress = restart && members.includes(config.activeModelId) ? EMPTY_PLAYBACK : this.progress;
      const turns = rotating ? rotationTurns(config, members, progress, Date.now(), this.deferred()) :
        [{id: config.activeModelId, remaining: []}];
      const failed: string[] = [];
      for (const turn of turns) {
        if (!current()) return;
        let display = selectMascot(this.applied, turn.id);
        if (reload || controller.telemetry().activeModelId !== turn.id || turn.id !== this.applied.activeModelId) {
          const native = await this.measure(display);
          if (!current()) return;
          display = withCanvas(display, withModelCanvas(activeCanvas(display), native));
          if (this.applied.activeModelId === turn.id) this.applied = display;
          if (this.draft.activeModelId === turn.id) {
            this.draft = withCanvas(this.draft, withModelCanvas(activeCanvas(this.draft), native));
            this.sizeStatus = native ? 'ready' : 'fallback';
          }
        }
        if (this.stageHost) this.stageHost.hidden = this.pauseReasons.has('locked');
        const loaded = await controller.applyConfig(display, reload, current);
        if (!current()) return;
        if (!loaded) { failed.push(turn.id); continue; }
        if (rotating) this.saveProgress(checkpoint(config, members, turn, Date.now()));
        this.status = {current: turn.id, deadline: this.progress.deadline, failed, stopped: false};
        return;
      }
      // No usable candidate. Keep a valid current character, but stop retrying.
      const previous = controller.telemetry().activeModelId;
      const keep = previous && members.includes(previous) ? previous : '';
      if (!keep) this.releaseStage();
      this.status = {current: keep, deadline: 0, failed, stopped: true};
      if (!members.length) this.saveProgress(EMPTY_PLAYBACK);
    } finally {
      if (token === this.generation) {
        this.changing = false;
        this.updateStageAttributes();
        this.panelController?.render();
        this.armRotation();
      }
    }
  }

  private updateStageAttributes(): void {
    if (!this.stageHost) return;
    this.stageHost.dataset.mascotPanelLoaded = String(this.panelLoaded);
    this.stageHost.dataset.mascotRuntimeLoaded = String(this.runtimeLoaded);
    this.stageHost.dataset.mascotEnabled = String(this.applied.enabled);
    this.updateFolderStatus();
  }
}
