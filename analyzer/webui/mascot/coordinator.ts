/**
 * Lightweight Virtual Proxy resident in entry/main.
 * The model database, Live2D runtime and mascot UI are loaded on demand:
 *  - Stage 1: user opens Settings -> Mascot tab (loads mascot-panel only; no WebGL canvas).
 *  - Stage 2: user enables mascot (or saved config has enabled = true) -> loads mascot-runtime & WebGL canvas.
 */

import {
  DEFAULT_BUILTIN_MODEL_ID,
  DEFAULT_MASCOT_CONFIG,
  normalizeMascotConfig,
  type MascotConfig,
  type MascotModelRecord,
  type MascotRuntimeTelemetry,
  type ModelAssetBundle,
} from '../../../components/mascot/types';
import type { MascotPauseReason } from '../../../components/mascot/lifecycle';
import type {MascotModelRepository} from '../../../components/mascot/model-store';
import {accessOperation, requireAccess} from '../../../components/security/access';
import {message, t} from '../../../base/i18n/i18n';
import { recordLog, logFailure } from '../../../components/logging/runtime-log';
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
      if (this.applied.enabled && result?.changedIds.includes(this.applied.activeModelId)) {
        void this.syncRuntime(this.applied, true).catch(error => logFailure(error, {operation: 'mascotRuntime'}));
      }
    });
    return library;
  };

  cancelLibraryWrites(): void {
    if (this.applied.enabled && this.library?.folderSnapshot().busy) this.restorePending = true;
    this.library?.cancelDirectorySync();
    this.libraryWrites?.abort();
    this.libraryWrites = undefined;
  }

  private resumeDirectorySync() {
    if (!this.restorePending || !this.applied.enabled || !this.library ||
        !window.centuryAccess.allowed('settings')) return;
    this.restorePending = false;
    void this.library.syncDirectory(undefined, this.applied.activeModelId, true).catch(error => {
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

  setDraft(next: MascotConfig): void {
    this.draft = normalizeMascotConfig(next);
    this.panelController?.render();
  }

  restoreDraft(): void {
    this.draft = structuredClone(this.applied);
    this.panelController?.render();
  }

  hasDraftChanges(): boolean {
    return JSON.stringify(this.draft) !== JSON.stringify(this.applied);
  }

  /** Called once after workspace mount. Does nothing when mascot is disabled (default). */
  boot(): void {
    if (!this.available) return;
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
          getDraft: () => this.getDraft(),
          getApplied: () => this.getApplied(),
          onDraftChange: next => {
            this.draft = normalizeMascotConfig(next);
            this.panelController?.render();
          },
          onModelDeleted: async deletedId => {
            if (this.draft.activeModelId === deletedId) {
              this.draft = { ...this.draft, enabled: false, activeModelId: DEFAULT_BUILTIN_MODEL_ID };
            }
            if (this.applied.activeModelId === deletedId) {
              const next = {...this.applied, enabled: false, activeModelId: DEFAULT_BUILTIN_MODEL_ID};
              await settingsCache.save([{group: 'mascot', before: this.applied, after: next}], accessOperation('settings'));
              this.applied = next;
              await this.syncRuntime(this.applied);
            }
            this.panelController?.render();
          },
          onCatalogUpdated: (_imported: MascotModelRecord[]) => {
            this.callbacks.onSyncSettingsNavigation();
          },
          onSyncNavigation: () => this.callbacks.onSyncSettingsNavigation(),
        });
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
    const normalized = normalizeMascotConfig(next);
    this.applied = structuredClone(normalized);
    this.draft = structuredClone(normalized);
    this.panelController?.render();
    if (!this.available) return;
    await this.syncRuntime(this.applied);
  }

  setPauseReason(reason: MascotPauseReason, paused: boolean): void {
    if (paused) this.pauseReasons.add(reason);
    else this.pauseReasons.delete(reason);
    if (reason === 'locked' && this.stageHost) {
      this.stageHost.hidden = paused || !this.applied.enabled;
      if (!paused) this.resumeDirectorySync();
    }
    this.runtimeController?.setPaused(reason, paused);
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

  private async syncRuntime(config: MascotConfig, reloadModel = false): Promise<void> {
    const token = ++this.generation;
    if (!config.enabled) {
      this.restorePending = false;
      this.library?.cancelDirectorySync();
      if (this.runtimeController) {
        this.runtimeController.dispose();
        this.runtimeController = undefined;
        this.runtimeLoading = undefined;
        recordLog('INFO', message('已关闭看板娘并释放 WebGL 渲染资源。'));
      }
      if (this.stageHost) this.stageHost.hidden = true;
      this.updateStageAttributes();
      return;
    }

    const controller = await this.ensureRuntime();
    if (token !== this.generation && this.applied.enabled) return;
    if (!this.applied.enabled) {
      controller.dispose();
      if (this.runtimeController === controller) {
        this.runtimeController = undefined;
        this.runtimeLoading = undefined;
      }
      if (this.stageHost) this.stageHost.hidden = true;
      this.updateStageAttributes();
      return;
    }

    if (this.stageHost) {
      this.stageHost.hidden = this.pauseReasons.has('locked');
    }
    await controller.applyConfig(config, reloadModel);
    this.updateStageAttributes();
  }

  private updateStageAttributes(): void {
    if (!this.stageHost) return;
    this.stageHost.dataset.mascotPanelLoaded = String(this.panelLoaded);
    this.stageHost.dataset.mascotRuntimeLoaded = String(this.runtimeLoaded);
    this.stageHost.dataset.mascotEnabled = String(this.applied.enabled);
    this.updateFolderStatus();
  }
}
