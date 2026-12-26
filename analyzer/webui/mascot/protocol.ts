/** Shared zero-overhead protocol interfaces between main coordinator and lazy mascot bundles. */

import type {
  MascotConfig,
  MascotModelRecord,
  MascotRuntimeTelemetry,
  ModelAssetBundle,
} from '../../../components/mascot/types';
import type { MascotPauseReason } from '../../../components/mascot/lifecycle';
import type {CanvasSize} from '../../../components/mascot/canvas-size';
import type {PlaybackStatus} from '../../../components/mascot/rotation';
import type {MascotModelRepository, ModelWriteAccess} from '../../../components/mascot/model-store';

export interface MascotLibraryHost {
  modelStore(create: (beginWrite: () => ModelWriteAccess) => MascotModelRepository): MascotModelRepository;
}

export interface MascotVaultBridge {
  decryptPanel(): Promise<{ js: string; catalogJson: string }>;
  decryptRuntime(): Promise<string>;
  decryptModel(id: string): Promise<{ entryFile: string; files: { path: string; bytes: Uint8Array<ArrayBuffer> }[] }>;
}

export interface MascotPanelHostCallbacks extends MascotLibraryHost {
  createPreview(): Promise<PreviewRenderer>;
  playback(): PlaybackStatus;
  retryPlayback(): void;
  pendingSelection(): string;
  draftVersion(): number;
  onInvalidDuration(invalid: boolean): void;
  canvasStatus(): 'ready' | 'loading' | 'fallback';
  getDraft(): MascotConfig;
  getApplied(): MascotConfig;
  onDraftChange(next: MascotConfig, manualSelection?: boolean): void;
  onModelsDeleted(ids: string[]): Promise<void>;
  onCatalogUpdated(imported: MascotModelRecord[]): void;
  onSyncNavigation(): void;
}

export interface MascotPanelController {
  render(): void;
  refreshLanguage(): void;
  unmount(): void;
}

export interface MascotPanelModuleApi {
  mountSettingsPanel(
    container: HTMLElement,
    builtinCatalog: readonly MascotModelRecord[],
    callbacks: MascotPanelHostCallbacks,
  ): MascotPanelController;
}

export interface MascotStageCallbacks extends MascotLibraryHost {
  loadBuiltinBundle(id: string): Promise<ModelAssetBundle | undefined>;
  onPositionCommitted(right: number, bottom: number): void;
  onRequestOpenSettings(): void;
  onRequestDisable(): void;
  onStatusError(reason: unknown): void;
}

export interface MascotRuntimeController {
  applyConfig(config: MascotConfig, reloadModel?: boolean, current?: () => boolean): Promise<boolean>;
  setPaused(reason: MascotPauseReason, paused: boolean): void;
  refreshLanguage(): void;
  telemetry(): MascotRuntimeTelemetry;
  dispose(): void;
}

export interface PreviewRenderer {
  load(canvas: HTMLCanvasElement, bundle: ModelAssetBundle, config: MascotConfig, current: () => boolean): Promise<CanvasSize>;
  resize(width: number, height: number): void;
  draw(dt: number): void;
  dispose(): void;
}

export interface MascotRuntimeModuleApi {
  createPreview(): PreviewRenderer;
  measureModelCanvas(bytes: Uint8Array<ArrayBuffer>): Promise<CanvasSize>;
  createStage(host: HTMLElement, callbacks: MascotStageCallbacks): MascotRuntimeController;
}
