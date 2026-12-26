declare module 'lz4js' { export function decompress(data: Uint8Array, size?: number): Uint8Array; export function compress(data: Uint8Array): Uint8Array; }
declare module 'seek-bzip' { const decoder: { decode(input: Uint8Array, output?: number): Uint8Array }; export default decoder; }
declare module '*.mjs' { const factory: (options: any) => Promise<any>; export default factory; }
declare module '*.wasm' { const bytes: Uint8Array; export default bytes; }
declare module '@foxglove/wasm-zstd/dist/wasm-zstd.js' {
  interface ZstdModule {
    HEAPU8: Uint8Array;
    _malloc(bytes: number): number;
    _free(pointer: number): void;
    _compressBound(length: number): number;
    _compress(output: number, capacity: number, input: number, length: number, level: number): number;
    _decompress(output: number, capacity: number, input: number, length: number): number;
  }
  export default function createModule(options: { wasmBinary: Uint8Array }): Promise<ZstdModule>;
}
declare module 'live2d-cubism-runtime' {
  export interface CubismIdHandle {
    getString(): string;
  }
  export class CubismMoc {
    static create(bytes: ArrayBuffer, checkConsistency: boolean): CubismMoc | null;
    createModel(): CubismModel | null;
    deleteModel(model: CubismModel): void;
    release(): void;
  }
  export class CubismModel {
    getCanvasWidth(): number;
    getCanvasHeight(): number;
    getPixelsPerUnit(): number;
    getParameterCount(): number;
    getParameterId(index: number): CubismIdHandle;
    getParameterMinimumValue(index: number): number;
    getParameterMaximumValue(index: number): number;
    getParameterDefaultValue(index: number): number;
    getParameterValueById(id: CubismIdHandle): number;
    saveParameters(): void;
    loadParameters(): void;
    update(): void;
  }
  export class CubismModelMatrix {
    setupFromLayout(layout: Map<string, number>): void;
  }
  export class CubismMatrix44 {
    scale(x: number, y: number): void;
    scaleRelative(x: number, y: number): void;
    translateRelative(x: number, y: number): void;
    multiplyByMatrix(matrix: CubismModelMatrix | CubismMatrix44): void;
  }
  export class CubismTargetPoint {
    set(x: number, y: number): void;
    update(dt: number): void;
    getX(): number;
    getY(): number;
  }
  export class BreathParameterData {
    constructor(id: CubismIdHandle, offset: number, peak: number, cycle: number, weight: number);
  }
  export class CubismBreath {
    static create(): CubismBreath;
    setParameters(parameters: BreathParameterData[]): void;
    updateParameters(model: CubismModel, dt: number): void;
  }
  export class CubismEyeBlink {
    static create(setting?: CubismModelSettingJson): CubismEyeBlink;
    setBlinkingInterval(interval: number): void;
    setParameterIds(ids: CubismIdHandle[]): void;
    updateParameters(model: CubismModel, dt: number): void;
  }
  export class LookParameterData {
    constructor(id: CubismIdHandle, x: number, y: number, z: number);
  }
  export class CubismLook {
    static create(): CubismLook;
    setParameters(parameters: LookParameterData[]): void;
    updateParameters(model: CubismModel, dragX: number, dragY: number): void;
  }
  export class ACubismMotion {}
  export class CubismMotion extends ACubismMotion {
    setEffectIds(eyeBlinkIds: CubismIdHandle[], lipSyncIds: CubismIdHandle[]): void;
  }
  export class CubismMotionManager {
    isFinished(): boolean;
    reserveMotion(priority: number): boolean;
    startMotionPriority(motion: ACubismMotion, autoDelete: boolean, priority: number): number;
    updateMotion(model: CubismModel, dt: number): boolean;
    stopAllMotions(): void;
  }
  export class CubismExpressionMotionManager {
    startMotion(motion: ACubismMotion, autoDelete: boolean): number;
    updateMotion(model: CubismModel, dt: number): boolean;
    stopAllMotions(): void;
  }
  export class CubismPhysics {
    evaluate(model: CubismModel, dt: number): void;
  }
  export class CubismPose {
    updateParameters(model: CubismModel, dt: number): void;
  }
  export class CubismRenderer_WebGL {
    startUp(gl: WebGLRenderingContext | WebGL2RenderingContext): void;
    setIsPremultipliedAlpha(value: boolean): void;
    loadShaders(shaderPath?: string): void;
    bindTexture(index: number, texture: WebGLTexture): void;
    setMvpMatrix(matrix: CubismMatrix44): void;
    setRenderTargetSize(width: number, height: number): void;
    drawModel(): void;
  }
  export class CubismShader_WebGL {
    _isShaderLoaded: boolean;
  }
  export class CubismShaderManager_WebGL {
    static getInstance(): CubismShaderManager_WebGL;
    static deleteInstance(): void;
    getShader(gl: WebGLRenderingContext | WebGL2RenderingContext): CubismShader_WebGL | undefined;
  }
  export class CubismModelSettingJson {
    constructor(buffer: ArrayBuffer, size: number);
    getModelFileName(): string;
    getTextureCount(): number;
    getTextureFileName(index: number): string;
    getPhysicsFileName(): string;
    getPoseFileName(): string;
    getExpressionCount(): number;
    getExpressionName(index: number): string;
    getExpressionFileName(index: number): string;
    getMotionGroupCount(): number;
    getMotionGroupName(index: number): string;
    getMotionCount(group: string): number;
    getMotionFileName(group: string, index: number): string;
    getEyeBlinkParameterCount(): number;
    getEyeBlinkParameterId(index: number): CubismIdHandle;
    getLipSyncParameterCount(): number;
    getLipSyncParameterId(index: number): CubismIdHandle;
    getHitAreasCount(): number;
    getHitAreaId(index: number): CubismIdHandle;
    getHitAreaName(index: number): string;
    getLayoutMap(out: Map<string, number>): boolean;
  }
  export class CubismUserModel {
    protected _modelMatrix: CubismModelMatrix | null;
    protected _motionManager: CubismMotionManager | null;
    protected _expressionManager: CubismExpressionMotionManager | null;
    protected _eyeBlink: CubismEyeBlink | null;
    protected _breath: CubismBreath | null;
    protected _physics: CubismPhysics | null;
    protected _pose: CubismPose | null;
    loadModel(buffer: ArrayBuffer, shouldCheckMocConsistency?: boolean): void;
    loadMotion(
      buffer: ArrayBuffer,
      size: number,
      name: string,
      onFinished?: () => void,
      onBegan?: () => void,
      setting?: CubismModelSettingJson,
      group?: string,
      index?: number,
      consistency?: boolean,
    ): CubismMotion | null;
    loadExpression(buffer: ArrayBuffer, size: number, name: string): ACubismMotion | null;
    loadPhysics(buffer: ArrayBuffer, size: number): void;
    loadPose(buffer: ArrayBuffer, size: number): void;
    createRenderer(width?: number, height?: number): void;
    deleteRenderer(): void;
    getRenderer(): CubismRenderer_WebGL | null;
    getModel(): CubismModel;
    isHit(drawableId: CubismIdHandle, x: number, y: number): boolean;
    isInitialized(): boolean;
    setInitialized(v: boolean): void;
    setUpdating(v: boolean): void;
    setOpacity(opacity: number): void;
    setRenderTargetSize(width: number, height: number): void;
    release(): void;
  }
  export const CubismFramework: {
    startUp(options?: { logFunction?: (msg: string) => void; loggingLevel?: number }): boolean;
    initialize(): void;
    dispose(): void;
    getIdManager(): { getId(name: string): CubismIdHandle };
  };
  export function ensureCubismCoreReady(): Promise<void>;
}
