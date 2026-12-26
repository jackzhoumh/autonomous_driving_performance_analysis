/** Shared zero-overhead protocol interfaces between main coordinator and lazy mascot bundles. */

import type {
  MascotConfig,
  MascotModelRecord,
  MascotRuntimeTelemetry,
  ModelAssetBundle,
} from '../../../components/mascot/types';
import type { MascotPauseReason } from '../../../components/mascot/lifecycle';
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
  getDraft(): MascotConfig;
  getApplied(): MascotConfig;
  onDraftChange(next: MascotConfig): void;
  onModelDeleted(deletedId: string): Promise<void>;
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
  applyConfig(config: MascotConfig, reloadModel?: boolean): Promise<void>;
  setPaused(reason: MascotPauseReason, paused: boolean): void;
  refreshLanguage(): void;
  telemetry(): MascotRuntimeTelemetry;
  dispose(): void;
}

export interface MascotRuntimeModuleApi {
  createStage(host: HTMLElement, callbacks: MascotStageCallbacks): MascotRuntimeController;
}
