/**
 * Offline pure-memory adapter for official Live2D Cubism Web Framework (5-r.6)
 * and Live2D Cubism Core (06.00.0001). Performs zero network requests.
 */

import {
  BreathParameterData,
  CubismBreath,
  CubismEyeBlink,
  CubismFramework,
  CubismLook,
  CubismMatrix44,
  CubismMoc,
  CubismModelSettingJson,
  CubismMotion,
  CubismShaderManager_WebGL,
  CubismTargetPoint,
  CubismUserModel,
  LookParameterData,
  ensureCubismCoreReady,
  type ACubismMotion,
  type CubismIdHandle,
  type CubismModel,
} from 'live2d-cubism-runtime';
import {
  createIdleStrategy,
  type IdleBehaviorPlan,
  type IdleStrategyOptions,
  type ModelParameterDescriptor,
} from './idle-strategy';
import type { MascotConfig, ModelAssetBundle } from './types';

export interface ModelRenderOptions {
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly opacity: number;
  readonly pointerTracking: boolean;
  readonly tapInteraction: boolean;
  readonly breathEnabled: boolean;
  readonly breathScale: number;
  readonly blinkEnabled: boolean;
  readonly blinkIntervalSec: number;
  readonly preferNativeIdleMotion: boolean;
  readonly fallbackBreathBlink: boolean;
  readonly preferredIdleGroup?: string;
  readonly expression?: string;
}

export interface LoadedModelTelemetry {
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly strategyKind: 'breath-blink' | 'motion-first' | 'motion-fallback';
  readonly idleMotionGroup: string | null;
  readonly breathParams: readonly string[];
  readonly eyeBlinkParams: readonly string[];
  readonly availableMotions: readonly string[];
  readonly availableExpressions: readonly string[];
}

export interface ILive2DEngineAdapter {
  initialize(canvas: HTMLCanvasElement, maxDpr: number): Promise<void>;
  loadModel(bundle: ModelAssetBundle, options: ModelRenderOptions, current?: () => boolean): Promise<LoadedModelTelemetry>;
  resize(cssWidth: number, cssHeight: number, maxDpr: number): void;
  setPointer(normX: number, normY: number): void;
  clearPointer(): void;
  triggerTap(normX: number, normY: number): boolean;
  applyOptions(options: ModelRenderOptions): void;
  update(dtSec: number): void;
  render(): void;
  sampleDiagnostics(): {
    activeMotionCount: number;
    lastBreathValue: number | null;
    lastEyeOpenValue: number | null;
  };
  dispose(): void;
}

function toArrayBuffer(bytes: Uint8Array<ArrayBuffer>): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer;
  }
  return bytes.slice().buffer;
}

function resolveBundleEntry(
  files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
  relativePath: string,
): Uint8Array<ArrayBuffer> | undefined {
  const normalized = relativePath.replaceAll('\\', '/').replace(/^\.\//, '');
  const exact = files.get(normalized);
  if (exact) return exact;
  const lower = normalized.toLowerCase();
  for (const [key, value] of files) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

async function decodeImageFromBytes(bytes: Uint8Array<ArrayBuffer>, filePath: string): Promise<TexImageSource> {
  const lower = filePath.toLowerCase();
  const mime = lower.endsWith('.webp')
    ? 'image/webp'
    : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      ? 'image/jpeg'
      : 'image/png';
  const blob = new Blob([bytes], { type: mime });
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(blob, { premultiplyAlpha: 'premultiply' });
  }
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Failed to decode texture ${filePath}`));
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

const PRIORITY_IDLE = 1;
const PRIORITY_NORMAL = 2;

let frameworkStarted = false;

async function ensureFrameworkInitialized(): Promise<void> {
  await ensureCubismCoreReady();
  if (!frameworkStarted) {
    // The two framework scopes share one Core. Registering a second log
    // callback would exhaust its fixed WebAssembly function table.
    CubismFramework.startUp();
    CubismFramework.initialize();
    frameworkStarted = true;
  }
}

/** Inspect the native canvas without a renderer, texture decoding or an animation loop. */
export async function measureModelCanvas(bytes: Uint8Array<ArrayBuffer>) {
  await ensureFrameworkInitialized();
  const moc = CubismMoc.create(toArrayBuffer(bytes), true);
  if (!moc) throw Error('Invalid Cubism model');
  try {
    const model = moc.createModel();
    if (!model) throw Error('Cannot read the Cubism canvas');
    try {
      const unit = model.getPixelsPerUnit();
      const width = model.getCanvasWidth() * unit;
      const height = model.getCanvasHeight() * unit;
      if (!(width > 0 && height > 0 && Number.isFinite(width + height))) throw Error('Invalid canvas size');
      return {width, height};
    } finally {
      moc.deleteModel(model);
    }
  } finally {
    moc.release();
  }
}

function extractParameterDescriptors(model: CubismModel): ModelParameterDescriptor[] {
  const count = model.getParameterCount();
  const out: ModelParameterDescriptor[] = [];
  for (let i = 0; i < count; i++) {
    const idHandle = model.getParameterId(i);
    const id = idHandle.getString();
    out.push({
      id,
      min: model.getParameterMinimumValue(i),
      max: model.getParameterMaximumValue(i),
      defaultValue: model.getParameterDefaultValue(i),
    });
  }
  return out;
}

class OfflineCubismModel extends CubismUserModel {
  private setting: InstanceType<typeof CubismModelSettingJson> | null = null;
  private textures: WebGLTexture[] = [];
  private gl: WebGL2RenderingContext | WebGLRenderingContext | null = null;
  private motions = new Map<string, CubismMotion[]>();
  private expressions = new Map<string, ACubismMotion>();
  private eyeBlinkIds: CubismIdHandle[] = [];
  private lipSyncIds: CubismIdHandle[] = [];
  private look: InstanceType<typeof CubismLook> | null = null;
  private drag = new CubismTargetPoint();
  private origin: 'builtin' | 'imported' = 'builtin';
  private parameters: ModelParameterDescriptor[] = [];
  private declaredEyeBlinkIds: string[] = [];
  private plan: IdleBehaviorPlan = {
    kind: 'breath-blink',
    idleMotionGroup: null,
    breathChannels: [],
    eyeBlinkParamIds: [],
    applyBreath: false,
    applyBlink: false,
  };
  private options: ModelRenderOptions | null = null;
  private motionCursor = new Map<string, number>();
  private activeExpressionName: string | null = null;
  private pointerActive = false;

  async loadFromBundle(
    gl: WebGL2RenderingContext | WebGLRenderingContext,
    bundle: ModelAssetBundle,
    options: ModelRenderOptions,
    canvasWidth: number,
    canvasHeight: number,
    check: () => void,
  ): Promise<LoadedModelTelemetry> {
    this.gl = gl;
    this.origin = bundle.origin;
    this.options = options;

    const manifestBytes = resolveBundleEntry(bundle.files, bundle.entryFile);
    if (!manifestBytes) throw new Error(`Missing model manifest ${bundle.entryFile}`);
    const manifestBuffer = toArrayBuffer(manifestBytes);
    const setting = new CubismModelSettingJson(manifestBuffer, manifestBuffer.byteLength);
    this.setting = setting;

    const mocFile = setting.getModelFileName();
    const mocBytes = resolveBundleEntry(bundle.files, mocFile);
    if (!mocBytes) throw new Error(`Missing .moc3 binary ${mocFile}`);
    this.loadModel(toArrayBuffer(mocBytes), true);
    if (!this.getModel()) throw new Error(`Failed to instantiate Cubism model from ${mocFile}`);

    // Physics & Pose (optional)
    const physicsFile = setting.getPhysicsFileName();
    if (physicsFile) {
      const bytes = resolveBundleEntry(bundle.files, physicsFile);
      if (bytes) {
        const ab = toArrayBuffer(bytes);
        this.loadPhysics(ab, ab.byteLength);
      }
    }
    const poseFile = setting.getPoseFileName();
    if (poseFile) {
      const bytes = resolveBundleEntry(bundle.files, poseFile);
      if (bytes) {
        const ab = toArrayBuffer(bytes);
        this.loadPose(ab, ab.byteLength);
      }
    }

    // Expressions (loaded for imported models; harmless if empty for built-in)
    const exprCount = setting.getExpressionCount();
    for (let i = 0; i < exprCount; i++) {
      const name = setting.getExpressionName(i);
      const file = setting.getExpressionFileName(i);
      const bytes = file ? resolveBundleEntry(bundle.files, file) : undefined;
      if (!bytes) continue;
      const ab = toArrayBuffer(bytes);
      const expr = this.loadExpression(ab, ab.byteLength, name);
      if (expr) this.expressions.set(name, expr);
    }

    // Declared EyeBlink and LipSync parameter IDs from model3.json Groups
    this.declaredEyeBlinkIds = [];
    this.eyeBlinkIds = [];
    for (let i = 0; i < setting.getEyeBlinkParameterCount(); i++) {
      const handle = setting.getEyeBlinkParameterId(i);
      this.eyeBlinkIds.push(handle);
      this.declaredEyeBlinkIds.push(handle.getString());
    }
    this.lipSyncIds = [];
    for (let i = 0; i < setting.getLipSyncParameterCount(); i++) {
      this.lipSyncIds.push(setting.getLipSyncParameterId(i));
    }

    // Preload motion clips ONLY for externally imported models (built-in models rely strictly on
    // their own breath and eye-blink parameters without loading .motion3.json files).
    if (bundle.origin === 'imported') {
      const groupCount = setting.getMotionGroupCount();
      for (let g = 0; g < groupCount; g++) {
        const group = setting.getMotionGroupName(g);
        const count = setting.getMotionCount(group);
        const list: CubismMotion[] = [];
        for (let i = 0; i < count; i++) {
          const file = setting.getMotionFileName(group, i);
          const bytes = file ? resolveBundleEntry(bundle.files, file) : undefined;
          if (!bytes) continue;
          const ab = toArrayBuffer(bytes);
          const motion = this.loadMotion(ab, ab.byteLength, `${group}_${i}`, undefined, undefined, setting, group, i, false);
          if (motion) {
            motion.setEffectIds(this.eyeBlinkIds, this.lipSyncIds);
            list.push(motion);
          }
        }
        if (list.length) this.motions.set(group, list);
      }
    }

    // Parameter table inspection for native breath/blink & gaze (handles both camelCase and Wanko PARAM_*)
    this.parameters = extractParameterDescriptors(this.getModel());
    this.setupLook();
    this.setupLayout();
    this.getModel().saveParameters();

    // Renderer & offline textures
    this.createRenderer(canvasWidth, canvasHeight);
    const renderer = this.getRenderer();
    if (!renderer) throw new Error('Failed to create Cubism WebGL renderer');
    renderer.startUp(gl);
    renderer.setIsPremultipliedAlpha(true);
    renderer.loadShaders('');

    // Wait for CubismShader_WebGL's microtask-based inlined shader registration to finish
    await this.waitForShadersReady(gl);
    check();

    const textureCount = setting.getTextureCount();
    for (let i = 0; i < textureCount; i++) {
      const file = setting.getTextureFileName(i);
      if (!file) continue;
      const bytes = resolveBundleEntry(bundle.files, file);
      if (!bytes) throw new Error(`Missing model texture ${file}`);
      const image = await decodeImageFromBytes(bytes, file);
      try {
        check();
        const tex = this.uploadTexture(gl, image);
        this.textures.push(tex);
        renderer.bindTexture(i, tex);
      } finally {
        if ('close' in image && typeof image.close === 'function') image.close();
      }
    }

    this.reconfigureIdleAndEffects(options);
    this.setInitialized(true);
    this.setUpdating(false);

    const model = this.getModel();
    return {
      canvasWidth: model.getCanvasWidth() * model.getPixelsPerUnit(),
      canvasHeight: model.getCanvasHeight() * model.getPixelsPerUnit(),
      strategyKind: this.plan.kind,
      idleMotionGroup: this.plan.idleMotionGroup,
      breathParams: this.plan.breathChannels.map(ch => ch.parameterId),
      eyeBlinkParams: this.plan.eyeBlinkParamIds,
      availableMotions: [...this.motions.keys()],
      availableExpressions: [...this.expressions.keys()],
    };
  }

  private async waitForShadersReady(gl: WebGL2RenderingContext | WebGLRenderingContext): Promise<void> {
    const shader = CubismShaderManager_WebGL.getInstance().getShader(gl);
    for (let i = 0; i < 60 && shader && !shader._isShaderLoaded; i++) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  }

  private uploadTexture(gl: WebGL2RenderingContext | WebGLRenderingContext, image: TexImageSource): WebGLTexture {
    const tex = gl.createTexture();
    if (!tex) throw new Error('Failed to allocate WebGL texture');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  private setupLayout(): void {
    if (!this.setting || !this._modelMatrix) return;
    const layout = new Map<string, number>();
    this.setting.getLayoutMap(layout);
    this._modelMatrix.setupFromLayout(layout);
  }

  private setupLook(): void {
    const existing = new Set(this.parameters.map(p => p.id));
    const idManager = CubismFramework.getIdManager();
    const pick = (...ids: string[]) => ids.find(id => existing.has(id));
    const entries: LookParameterData[] = [];
    const angleX = pick('ParamAngleX', 'PARAM_ANGLE_X');
    const angleY = pick('ParamAngleY', 'PARAM_ANGLE_Y');
    const angleZ = pick('ParamAngleZ', 'PARAM_ANGLE_Z');
    const bodyX = pick('ParamBodyAngleX', 'PARAM_BODY_ANGLE_X');
    const eyeX = pick('ParamEyeBallX', 'PARAM_EYE_BALL_X');
    const eyeY = pick('ParamEyeBallY', 'PARAM_EYE_BALL_Y');
    if (angleX) entries.push(new LookParameterData(idManager.getId(angleX), 30, 0, 0));
    if (angleY) entries.push(new LookParameterData(idManager.getId(angleY), 0, 30, 0));
    if (angleZ) entries.push(new LookParameterData(idManager.getId(angleZ), 0, 0, -20));
    if (bodyX) entries.push(new LookParameterData(idManager.getId(bodyX), 10, 0, 0));
    if (eyeX) entries.push(new LookParameterData(idManager.getId(eyeX), 1, 0, 0));
    if (eyeY) entries.push(new LookParameterData(idManager.getId(eyeY), 0, 1, 0));
    this.look = CubismLook.create();
    this.look.setParameters(entries);
  }

  reconfigureIdleAndEffects(options: ModelRenderOptions): void {
    this.options = options;
    this.setOpacity(options.opacity);
    const strategy = createIdleStrategy(this.origin);
    const strategyOptions: IdleStrategyOptions = {
      origin: this.origin,
      breathEnabled: options.breathEnabled,
      breathScale: options.breathScale,
      blinkEnabled: options.blinkEnabled,
      blinkIntervalSec: options.blinkIntervalSec,
      preferNativeIdleMotion: options.preferNativeIdleMotion,
      fallbackBreathBlink: options.fallbackBreathBlink,
      preferredIdleGroup: options.preferredIdleGroup,
    };
    const nextPlan = strategy.plan(
      this.parameters,
      this.declaredEyeBlinkIds,
      [...this.motions.keys()],
      strategyOptions,
    );
    const prevIdleGroup = this.plan.idleMotionGroup;
    this.plan = nextPlan;

    const idManager = CubismFramework.getIdManager();

    // Configure CubismBreath strictly from the model's own verified parameters
    this._breath = CubismBreath.create();
    this._breath.setParameters(
      nextPlan.breathChannels.map(
        ch => new BreathParameterData(idManager.getId(ch.parameterId), ch.offset, ch.peak, ch.cycle, ch.weight),
      ),
    );

    // Configure CubismEyeBlink strictly from the model's own EyeBlink group / eye-open parameters
    this._eyeBlink = CubismEyeBlink.create();
    this._eyeBlink.setBlinkingInterval(options.blinkIntervalSec);
    this._eyeBlink.setParameterIds(nextPlan.eyeBlinkParamIds.map(id => idManager.getId(id)));

    // If switching idle motion group or disabling native idle motion, stop current idle motion cleanly
    if (prevIdleGroup !== nextPlan.idleMotionGroup) {
      this._motionManager?.stopAllMotions();
    }

    // Apply requested expression if present
    const desiredExpr = options.expression ?? null;
    if (desiredExpr !== this.activeExpressionName) {
      this.activeExpressionName = desiredExpr;
      if (desiredExpr && this.expressions.has(desiredExpr)) {
        this._expressionManager?.startMotion(this.expressions.get(desiredExpr)!, false);
      } else {
        this._expressionManager?.stopAllMotions();
      }
    }
  }

  setPointer(normX: number, normY: number): void {
    this.pointerActive = true;
    this.drag.set(Math.max(-1, Math.min(1, normX)), Math.max(-1, Math.min(1, normY)));
  }

  clearPointer(): void {
    this.pointerActive = false;
    this.drag.set(0, 0);
  }

  triggerTap(normX: number, normY: number): boolean {
    if (!this.options?.tapInteraction || !this.setting || !this.getModel()) return false;
    // Brief gaze nudge toward tap point even for built-in models without motion clips
    this.drag.set(Math.max(-1, Math.min(1, normX)), Math.max(-1, Math.min(1, normY)));
    if (this.origin !== 'imported' || this.motions.size === 0) return true;

    // Prefer hit-area matched motion group (e.g. TapHead, TapBody, Tap) for imported models
    const hitCount = this.setting.getHitAreasCount();
    let hitName: string | null = null;
    for (let i = 0; i < hitCount; i++) {
      const id = this.setting.getHitAreaId(i);
      if (this.isHit(id, normX, normY)) {
        hitName = this.setting.getHitAreaName(i);
        break;
      }
    }
    const candidates: string[] = [];
    if (hitName) {
      candidates.push(`Tap${hitName}`, hitName);
    }
    candidates.push('TapBody', 'TapHead', 'Tap', 'Flick', 'FlickHead');
    for (const group of candidates) {
      const matched = [...this.motions.keys()].find(k => k.toLowerCase() === group.toLowerCase());
      if (matched) return this.startNextMotionInGroup(matched, PRIORITY_NORMAL);
    }
    const nonIdle = [...this.motions.keys()].find(k => k !== this.plan.idleMotionGroup);
    if (nonIdle) return this.startNextMotionInGroup(nonIdle, PRIORITY_NORMAL);
    return true;
  }

  private startNextMotionInGroup(group: string, priority: number): boolean {
    const clips = this.motions.get(group);
    if (!clips?.length || !this._motionManager) return false;
    if (!this._motionManager.reserveMotion(priority)) return false;
    const cursor = this.motionCursor.get(group) ?? 0;
    const clip = clips[cursor % clips.length]!;
    this.motionCursor.set(group, (cursor + 1) % clips.length);
    this._motionManager.startMotionPriority(clip, false, priority);
    return true;
  }

  step(dtSec: number): void {
    const model = this.getModel();
    if (!model || !this.isInitialized()) return;

    this.drag.update(dtSec);
    model.loadParameters();

    let motionUpdated = false;
    if (this.plan.idleMotionGroup && this._motionManager) {
      if (this._motionManager.isFinished()) {
        this.startNextMotionInGroup(this.plan.idleMotionGroup, PRIORITY_IDLE);
      }
      motionUpdated = this._motionManager.updateMotion(model, dtSec);
    } else if (this._motionManager && !this._motionManager.isFinished()) {
      motionUpdated = this._motionManager.updateMotion(model, dtSec);
    }

    model.saveParameters();

    // Eye blink: always active for built-in models; for imported models active when motion does not drive eyes
    if (this.plan.applyBlink && this._eyeBlink && !motionUpdated) {
      this._eyeBlink.updateParameters(model, dtSec);
    }

    if (this._expressionManager) {
      this._expressionManager.updateMotion(model, dtSec);
    }

    // Gaze / pointer tracking
    if (this.options?.pointerTracking && this.look) {
      this.look.updateParameters(model, this.drag.getX(), this.drag.getY());
    } else if (!this.pointerActive && this.look) {
      this.look.updateParameters(model, 0, 0);
    }

    // Breath parameters
    if (this.plan.applyBreath && this._breath) {
      this._breath.updateParameters(model, dtSec);
    }

    if (this._physics) {
      this._physics.evaluate(model, dtSec);
    }

    if (this._pose) {
      this._pose.updateParameters(model, dtSec);
    }

    model.update();
  }

  draw(canvasWidth: number, canvasHeight: number): void {
    const renderer = this.getRenderer();
    if (!renderer || !this.getModel() || !this.isInitialized() || !this.options) return;
    const projection = new CubismMatrix44();
    const aspect = canvasWidth > 0 && canvasHeight > 0 ? canvasWidth / canvasHeight : 1;
    if (aspect >= 1) {
      projection.scale(1 / aspect, 1);
    } else {
      projection.scale(1, aspect);
    }
    projection.translateRelative(this.options.offsetX, this.options.offsetY);
    projection.scaleRelative(this.options.scale, this.options.scale);
    if (this._modelMatrix) {
      projection.multiplyByMatrix(this._modelMatrix);
    }
    renderer.setMvpMatrix(projection);
    renderer.drawModel();
  }

  sampleDiagnostics(): {
    activeMotionCount: number;
    lastBreathValue: number | null;
    lastEyeOpenValue: number | null;
  } {
    const model = this.getModel();
    if (!model) return { activeMotionCount: 0, lastBreathValue: null, lastEyeOpenValue: null };
    const idManager = CubismFramework.getIdManager();
    const firstBreath = this.plan.breathChannels[0]?.parameterId;
    const firstEye = this.plan.eyeBlinkParamIds[0];
    const lastBreathValue = firstBreath ? model.getParameterValueById(idManager.getId(firstBreath)) : null;
    const lastEyeOpenValue = firstEye ? model.getParameterValueById(idManager.getId(firstEye)) : null;
    const activeMotionCount = this._motionManager && !this._motionManager.isFinished() ? 1 : 0;
    return { activeMotionCount, lastBreathValue, lastEyeOpenValue };
  }

  disposeModel(): void {
    this.setInitialized(false);
    this._motionManager?.stopAllMotions();
    this._expressionManager?.stopAllMotions();
    for (const tex of this.textures) {
      try {
        this.gl?.deleteTexture(tex);
      } catch {
        // Ignore already-lost context during teardown.
      }
    }
    this.textures = [];
    this.motions.clear();
    this.expressions.clear();
    this.deleteRenderer();
    this.release();
    this.setting = null;
    this.gl = null;
  }
}

export class CubismWebAdapter implements ILive2DEngineAdapter {
  private version = 0;
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | WebGLRenderingContext | null = null;
  private model: OfflineCubismModel | null = null;
  private cssWidth = 240;
  private cssHeight = 300;
  private maxDpr = 2;

  async initialize(canvas: HTMLCanvasElement, maxDpr: number): Promise<void> {
    const version = ++this.version;
    await ensureFrameworkInitialized();
    if (version !== this.version) throw new DOMException('Cancelled', 'AbortError');
    this.canvas = canvas;
    this.maxDpr = maxDpr;
    const attrs: WebGLContextAttributes = {
      alpha: true,
      premultipliedAlpha: true,
      antialias: true,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'default',
    };
    const gl = canvas.getContext('webgl2', attrs) ?? canvas.getContext('webgl', attrs);
    if (!gl) throw new Error('WebGL context unavailable for Live2D mascot rendering');
    this.gl = gl;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  async loadModel(bundle: ModelAssetBundle, options: ModelRenderOptions, current = () => true): Promise<LoadedModelTelemetry> {
    if (!this.gl || !this.canvas) throw new Error('CubismWebAdapter not initialized');
    const version = ++this.version;
    const check = () => {
      if (version !== this.version || !current()) throw new DOMException('Cancelled', 'AbortError');
    };
    // Keep the last valid model until its replacement has all its textures.
    const next = new OfflineCubismModel();
    try {
      const telemetry = await next.loadFromBundle(
        this.gl, bundle, options,
        this.canvas.width || Math.round(this.cssWidth * this.effectiveDpr()),
        this.canvas.height || Math.round(this.cssHeight * this.effectiveDpr()), check);
      check();
      this.model?.disposeModel();
      this.model = next;
      return telemetry;
    } catch (error) {
      next.disposeModel();
      throw error;
    }
  }

  private effectiveDpr(): number {
    return Math.min(this.maxDpr, Math.max(1, window.devicePixelRatio || 1));
  }

  resize(cssWidth: number, cssHeight: number, maxDpr: number): void {
    this.cssWidth = Math.max(1, Math.round(cssWidth));
    this.cssHeight = Math.max(1, Math.round(cssHeight));
    this.maxDpr = maxDpr;
    if (!this.canvas || !this.gl) return;
    const dpr = this.effectiveDpr();
    const pixelWidth = Math.max(1, Math.round(this.cssWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(this.cssHeight * dpr));
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }
    this.canvas.style.width = `${this.cssWidth}px`;
    this.canvas.style.height = `${this.cssHeight}px`;
    this.gl.viewport(0, 0, pixelWidth, pixelHeight);
    this.model?.setRenderTargetSize(pixelWidth, pixelHeight);
  }

  setPointer(normX: number, normY: number): void {
    this.model?.setPointer(normX, normY);
  }

  clearPointer(): void {
    this.model?.clearPointer();
  }

  triggerTap(normX: number, normY: number): boolean {
    return this.model?.triggerTap(normX, normY) ?? false;
  }

  applyOptions(options: ModelRenderOptions): void {
    this.model?.reconfigureIdleAndEffects(options);
  }

  update(dtSec: number): void {
    this.model?.step(dtSec);
  }

  render(): void {
    if (!this.gl || !this.canvas) return;
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.gl.clearColor(0, 0, 0, 0);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
    this.model?.draw(this.canvas.width, this.canvas.height);
  }

  sampleDiagnostics() {
    return this.model?.sampleDiagnostics() ?? {
      activeMotionCount: 0,
      lastBreathValue: null,
      lastEyeOpenValue: null,
    };
  }

  dispose(): void {
    this.version++;
    this.model?.disposeModel();
    this.model = null;
    if (this.gl) {
      try {
        CubismShaderManager_WebGL.deleteInstance();
      } catch {
        // Ignore shader cleanup error if context was already lost.
      }
      try {
        this.gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch {
        // Ignore if browser disallows explicit loseContext.
      }
    }
    this.gl = null;
    this.canvas = null;
  }
}

export function renderOptionsFromConfig(config: MascotConfig): ModelRenderOptions {
  const override = config.modelOverrides[config.activeModelId];
  return {
    scale: override?.scale ?? config.scale,
    offsetX: override?.offsetX ?? config.offsetX,
    offsetY: override?.offsetY ?? config.offsetY,
    opacity: config.opacity,
    pointerTracking: config.pointerTracking,
    tapInteraction: config.tapInteraction,
    breathEnabled: config.breathEnabled,
    breathScale: config.breathScale,
    blinkEnabled: config.blinkEnabled,
    blinkIntervalSec: config.blinkIntervalSec,
    preferNativeIdleMotion: config.preferNativeIdleMotion,
    fallbackBreathBlink: config.fallbackBreathBlink,
    preferredIdleGroup: override?.idleMotionGroup,
    expression: override?.expression,
  };
}
