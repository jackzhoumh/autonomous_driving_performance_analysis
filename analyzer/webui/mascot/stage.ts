/**
 * Shared floating draggable Live2D mascot stage mounted once across all analysis pages.
 * Manages WebGL canvas creation, pointer drag & viewport clamping, visibility/lock pause,
 * and complete GPU resource teardown when disabled.
 */

import { t } from '../../../base/i18n/i18n';
import {fitViewport, type CanvasSize} from '../../../components/mascot/canvas-size';
import { CubismWebAdapter, renderOptionsFromConfig } from '../../../components/mascot/cubism-web-adapter';
import { createMascotLifecycleMachine, type MascotPauseReason } from '../../../components/mascot/lifecycle';
import {IndexedDbModelStore, type MascotModelRepository} from '../../../components/mascot/model-store';
import {
  clampMascotPosition,
  isBuiltinModelId,
  type MascotConfig,
  type MascotRuntimeTelemetry,
  type ModelAssetBundle,
} from '../../../components/mascot/types';
import type { MascotRuntimeController, MascotStageCallbacks } from './protocol';

const DRAG_THRESHOLD_PX = 4;

export class MascotStageController implements MascotRuntimeController {
  private readonly store: MascotModelRepository;
  private readonly lifecycle = createMascotLifecycleMachine();
  private readonly adapter = new CubismWebAdapter();
  private canvas: HTMLCanvasElement | null = null;
  private settingsBtn: HTMLButtonElement | null = null;
  private closeBtn: HTMLButtonElement | null = null;
  private config: MascotConfig | null = null;
  private requestedSize: CanvasSize | null = null;
  private loadedModelId: string | null = null;
  private strategyKind: MascotRuntimeTelemetry['activeStrategy'] = null;
  private idleMotionGroup: string | null = null;
  private breathParams: readonly string[] = [];
  private eyeBlinkParams: readonly string[] = [];
  private rafId = 0;
  private lastTimestamp = 0;
  private frameCount = 0;
  private contextLostCount = 0;
  private disposed = false;
  private loadSerial = 0;
  private webglActive = false;

  // Drag state
  private draggingPointerId: number | null = null;
  private dragStartClientX = 0;
  private dragStartClientY = 0;
  private dragOriginRight = 16;
  private dragOriginBottom = 16;
  private dragMoved = false;

  private readonly onWindowPointerMove = (event: PointerEvent) => {
    if (this.disposed || !this.canvas || !this.config) return;
    if (this.draggingPointerId === event.pointerId) {
      const dx = event.clientX - this.dragStartClientX;
      const dy = event.clientY - this.dragStartClientY;
      if (!this.dragMoved && Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
        this.dragMoved = true;
        this.host.dataset.mascotDragging = 'true';
      }
      if (this.dragMoved) {
        const clamped = clampMascotPosition(
          { anchor: 'bottom-right', right: this.dragOriginRight - dx, bottom: this.dragOriginBottom - dy },
          this.config.width,
          this.config.height,
          window.innerWidth,
          window.innerHeight,
        );
        this.applyPositionStyle(clamped.right, clamped.bottom);
      }
      return;
    }
    if (!this.config.pointerTracking || this.lifecycle.getSnapshot().value !== 'running') return;
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const normX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    const normY = -(((event.clientY - rect.top) / rect.height) * 2 - 1);
    this.adapter.setPointer(normX, normY);
  };

  private readonly onWindowPointerLeave = () => {
    if (!this.disposed) this.adapter.clearPointer();
  };

  private layout(next: MascotConfig): MascotConfig {
    const size = fitViewport(this.requestedSize ?? next, window.innerWidth, window.innerHeight);
    const position = clampMascotPosition(next.position, size.width, size.height, window.innerWidth, window.innerHeight);
    this.host.style.width = `${size.width}px`;
    this.host.style.height = `${size.height}px`;
    this.applyPositionStyle(position.right, position.bottom);
    return {...next, ...size, position};
  }

  private readonly onWindowResize = () => {
    if (this.disposed || !this.config) return;
    this.config = this.layout(this.config);
    this.adapter.resize(this.config.width, this.config.height, this.config.maxDpr);
  };

  private readonly onCanvasPointerDown = (event: PointerEvent) => {
    if (this.disposed || !this.config || event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest('button')) return;
    this.draggingPointerId = event.pointerId;
    this.dragStartClientX = event.clientX;
    this.dragStartClientY = event.clientY;
    this.dragOriginRight = this.config.position.right;
    this.dragOriginBottom = this.config.position.bottom;
    this.dragMoved = false;
    if (this.config.draggable) {
      try {
        this.host.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not support pointer capture.
      }
    }
  };

  private readonly onCanvasPointerUp = (event: PointerEvent) => {
    if (this.disposed || !this.config || this.draggingPointerId !== event.pointerId) return;
    const moved = this.dragMoved;
    this.draggingPointerId = null;
    this.dragMoved = false;
    delete this.host.dataset.mascotDragging;
    try {
      if (this.host.hasPointerCapture(event.pointerId)) this.host.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore capture release errors.
    }
    if (moved && this.config.draggable) {
      const dx = event.clientX - this.dragStartClientX;
      const dy = event.clientY - this.dragStartClientY;
      const clamped = clampMascotPosition(
        { anchor: 'bottom-right', right: this.dragOriginRight - dx, bottom: this.dragOriginBottom - dy },
        this.config.width,
        this.config.height,
        window.innerWidth,
        window.innerHeight,
      );
      this.config = { ...this.config, position: clamped };
      this.applyPositionStyle(clamped.right, clamped.bottom);
      this.callbacks.onPositionCommitted(clamped.right, clamped.bottom);
    } else if (!moved && this.canvas) {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width && rect.height) {
        const normX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        const normY = -(((event.clientY - rect.top) / rect.height) * 2 - 1);
        this.adapter.triggerTap(normX, normY);
      }
    }
  };

  private readonly onHostKeyDown = (event: KeyboardEvent) => {
    if (this.disposed || !this.config || !this.config.draggable) return;
    if (event.target instanceof Element && event.target.closest('button')) return;
    const step = event.shiftKey ? 48 : 12;
    let nextRight = this.config.position.right;
    let nextBottom = this.config.position.bottom;
    if (event.key === 'ArrowLeft') nextRight += step;
    else if (event.key === 'ArrowRight') nextRight -= step;
    else if (event.key === 'ArrowUp') nextBottom += step;
    else if (event.key === 'ArrowDown') nextBottom -= step;
    else if (event.key === '0') {
      nextRight = 16;
      nextBottom = 16;
    } else return;
    event.preventDefault();
    const clamped = clampMascotPosition(
      { anchor: 'bottom-right', right: nextRight, bottom: nextBottom },
      this.config.width,
      this.config.height,
      window.innerWidth,
      window.innerHeight,
    );
    this.config = { ...this.config, position: clamped };
    this.applyPositionStyle(clamped.right, clamped.bottom);
    this.callbacks.onPositionCommitted(clamped.right, clamped.bottom);
  };

  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    this.contextLostCount++;
    this.webglActive = false;
    this.setPaused('contextLost', true);
  };

  private readonly onContextRestored = () => {
    this.setPaused('contextLost', false);
    if (this.config && !this.disposed) {
      this.loadedModelId = null;
      void this.applyConfig({...this.config, ...this.requestedSize});
    }
  };

  constructor(
    private readonly host: HTMLElement,
    private readonly callbacks: MascotStageCallbacks,
  ) {
    this.store = callbacks.modelStore(beginWrite => new IndexedDbModelStore(beginWrite));
    this.host.tabIndex = 0;
    this.host.setAttribute('role', 'region');
    this.host.setAttribute('aria-label', t('看板娘'));
    this.host.addEventListener('pointerdown', this.onCanvasPointerDown);
    this.host.addEventListener('pointerup', this.onCanvasPointerUp);
    this.host.addEventListener('pointercancel', this.onCanvasPointerUp);
    this.host.addEventListener('keydown', this.onHostKeyDown);
    window.addEventListener('pointermove', this.onWindowPointerMove, { passive: true });
    document.addEventListener('mouseleave', this.onWindowPointerLeave);
    window.addEventListener('resize', this.onWindowResize, { passive: true });
  }

  private ensureStageDom(): HTMLCanvasElement {
    if (this.canvas) return this.canvas;
    this.host.replaceChildren();
    const canvas = document.createElement('canvas');
    canvas.className = 'mascot-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);

    const toolbar = document.createElement('div');
    toolbar.className = 'mascot-toolbar';
    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'mascot-action';
    settingsBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
    settingsBtn.onclick = event => {
      event.stopPropagation();
      this.callbacks.onRequestOpenSettings();
    };
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'mascot-action';
    closeBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    closeBtn.onclick = event => {
      event.stopPropagation();
      this.callbacks.onRequestDisable();
    };
    toolbar.append(settingsBtn, closeBtn);
    this.host.append(canvas, toolbar);

    this.canvas = canvas;
    this.settingsBtn = settingsBtn;
    this.closeBtn = closeBtn;
    this.refreshLanguage();
    return canvas;
  }

  private applyPositionStyle(right: number, bottom: number): void {
    this.host.style.right = `${right}px`;
    this.host.style.bottom = `${bottom}px`;
    this.host.dataset.mascotRight = String(right);
    this.host.dataset.mascotBottom = String(bottom);
  }

  private async resolveModelBundle(modelId: string, current: () => boolean): Promise<ModelAssetBundle> {
    if (isBuiltinModelId(modelId)) {
      const builtin = await this.callbacks.loadBuiltinBundle(modelId);
      if (builtin) return builtin;
    } else {
      const imported = await this.store.loadImportedBundle(modelId, current);
      if (imported) return imported;
    }
    throw new Error(`Unable to load local Live2D model ${modelId}`);
  }

  private display(next: MascotConfig) {
    this.requestedSize = {width: next.width, height: next.height};
    this.config = this.layout(next);
    this.host.style.opacity = String(next.opacity);
    this.host.dataset.mascotDraggable = String(next.draggable);
    this.adapter.resize(this.config.width, this.config.height, this.config.maxDpr);
  }

  async applyConfig(config: MascotConfig, reloadModel = false, current = () => true): Promise<boolean> {
    if (this.disposed || !current()) return false;
    const token = ++this.loadSerial;
    const valid = () => !this.disposed && token === this.loadSerial && current();
    const needsInit = !this.canvas || !this.webglActive;
    const renderOpts = renderOptionsFromConfig(config);
    if (!reloadModel && !needsInit && this.loadedModelId === config.activeModelId) {
      this.display(config);
      this.adapter.applyOptions(renderOpts);
      if (this.lifecycle.getSnapshot().value === 'loadingRuntime') this.lifecycle.send({type: 'RUNTIME_READY'});
      this.syncLoop();
      this.syncDataAttributes();
      return true;
    }

    const snapshot = this.lifecycle.getSnapshot().value;
    if (snapshot === 'unloaded' || snapshot === 'settingsOnly') {
      this.lifecycle.send({type: 'ENABLE', modelId: config.activeModelId});
    } else {
      this.lifecycle.send({type: 'SWITCH_MODEL', modelId: config.activeModelId});
    }
    this.stopLoop();
    this.syncDataAttributes();

    try {
      const canvas = this.ensureStageDom();
      if (needsInit) {
        await this.adapter.initialize(canvas, config.maxDpr);
        this.webglActive = true;
      }
      if (!valid()) throw new DOMException('Cancelled', 'AbortError');
      const bundle = await this.resolveModelBundle(config.activeModelId, valid);
      if (!valid()) throw new DOMException('Cancelled', 'AbortError');
      const loaded = await this.adapter.loadModel(bundle, renderOpts, valid);
      if (!valid()) throw new DOMException('Cancelled', 'AbortError');
      this.display(config);
      this.loadedModelId = bundle.id;
      this.strategyKind = loaded.strategyKind;
      this.idleMotionGroup = loaded.idleMotionGroup;
      this.breathParams = loaded.breathParams;
      this.eyeBlinkParams = loaded.eyeBlinkParams;
      this.lifecycle.send({type: 'RUNTIME_READY'});
      this.adapter.update(1 / 60);
      this.adapter.render();
      this.frameCount++;
      this.syncLoop();
      this.syncDataAttributes();
      return true;
    } catch (error) {
      if (!this.disposed && token === this.loadSerial) {
        if (this.loadedModelId && this.config) {
          this.lifecycle.send({type: 'RUNTIME_READY'});
          this.syncLoop();
        } else {
          this.lifecycle.send({type: 'RUNTIME_FAILED'});
          this.lifecycle.send({type: 'DISPOSED'});
        }
        if (current()) this.callbacks.onStatusError(error);
        this.syncDataAttributes();
      }
      return false;
    }
  }

  setPaused(reason: MascotPauseReason, paused: boolean): void {
    if (this.disposed) return;
    if (paused) this.lifecycle.send({ type: 'PAUSE', reason });
    else this.lifecycle.send({ type: 'RESUME', reason });
    this.syncLoop();
    this.syncDataAttributes();
  }

  refreshLanguage(): void {
    this.host.setAttribute('aria-label', t('看板娘'));
    if (this.settingsBtn) {
      const label = t('看板娘设置');
      this.settingsBtn.title = label;
      this.settingsBtn.setAttribute('aria-label', label);
    }
    if (this.closeBtn) {
      const label = t('关闭看板娘并释放资源');
      this.closeBtn.title = label;
      this.closeBtn.setAttribute('aria-label', label);
    }
  }

  telemetry(): MascotRuntimeTelemetry {
    const diag = this.adapter.sampleDiagnostics();
    return {
      state: String(this.lifecycle.getSnapshot().value),
      activeModelId: this.loadedModelId,
      activeStrategy: this.strategyKind,
      activeIdleGroup: this.idleMotionGroup,
      activeMotionCount: diag.activeMotionCount,
      frameCount: this.frameCount,
      breathParams: this.breathParams,
      eyeBlinkParams: this.eyeBlinkParams,
      lastBreathValue: diag.lastBreathValue,
      lastEyeOpenValue: diag.lastEyeOpenValue,
      contextLostCount: this.contextLostCount,
      webglActive: this.webglActive,
    };
  }

  private stopLoop(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.lastTimestamp = 0;
  }

  private syncLoop(): void {
    if (this.disposed || this.lifecycle.getSnapshot().value !== 'running') {
      this.stopLoop();
      return;
    }
    if (this.rafId) return;
    this.lastTimestamp = performance.now();
    const tick = (now: number) => {
      this.rafId = 0;
      if (this.disposed || this.lifecycle.getSnapshot().value !== 'running' || !this.config) return;
      const minIntervalMs = this.config.maxFps > 0 ? 1000 / this.config.maxFps : 0;
      const elapsedMs = now - this.lastTimestamp;
      if (elapsedMs + 0.5 >= minIntervalMs) {
        const dtSec = Math.min(0.05, Math.max(0.001, elapsedMs / 1000));
        this.lastTimestamp = now;
        this.adapter.update(dtSec);
        this.adapter.render();
        this.frameCount++;
        if (this.frameCount % 15 === 0) this.syncDataAttributes();
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private syncDataAttributes(): void {
    const diag = this.adapter.sampleDiagnostics();
    this.host.dataset.mascotState = String(this.lifecycle.getSnapshot().value);
    this.host.dataset.mascotModel = this.loadedModelId ?? '';
    this.host.dataset.mascotStrategy = this.strategyKind ?? '';
    this.host.dataset.mascotIdleGroup = this.idleMotionGroup ?? '';
    this.host.dataset.mascotFrames = String(this.frameCount);
    this.host.dataset.mascotWebgl = String(this.webglActive);
    this.host.dataset.mascotActiveMotions = String(diag.activeMotionCount);
    this.host.dataset.mascotBreath = diag.lastBreathValue === null ? '' : diag.lastBreathValue.toFixed(4);
    this.host.dataset.mascotEye = diag.lastEyeOpenValue === null ? '' : diag.lastEyeOpenValue.toFixed(4);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loadSerial++;
    this.lifecycle.send({ type: 'DISABLE' });
    this.stopLoop();
    this.host.removeEventListener('pointerdown', this.onCanvasPointerDown);
    this.host.removeEventListener('pointerup', this.onCanvasPointerUp);
    this.host.removeEventListener('pointercancel', this.onCanvasPointerUp);
    this.host.removeEventListener('keydown', this.onHostKeyDown);
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    document.removeEventListener('mouseleave', this.onWindowPointerLeave);
    window.removeEventListener('resize', this.onWindowResize);
    if (this.canvas) {
      this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
      this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    }
    this.adapter.dispose();
    this.webglActive = false;
    this.loadedModelId = null;
    this.strategyKind = null;
    this.idleMotionGroup = null;
    this.canvas = null;
    this.settingsBtn = null;
    this.closeBtn = null;
    this.host.replaceChildren();
    this.host.hidden = true;
    this.lifecycle.send({ type: 'DISPOSED' });
    this.lifecycle.stop();
    this.host.dataset.mascotState = 'disposed';
    this.host.dataset.mascotWebgl = 'false';
    this.host.dataset.mascotModel = '';
  }
}
