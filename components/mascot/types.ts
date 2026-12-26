/** Declarative contracts, built-in character catalog metadata, and normalization for Live2D mascot. */
import {canvasPixels, legacyCanvas, MAX_SIZE, MIN_SIZE, normalizeCanvas, presetCanvas,
  SIZE_PRESETS, type CanvasSettings} from './canvas-size';
import {DEFAULT_ROTATION, normalizeRotation, validMinutes, type RotationConfig} from './rotation';

export type MascotModelOrigin = 'builtin' | 'imported';

export interface MascotPosition {
  readonly anchor: 'bottom-right';
  /** Distance from viewport right edge in CSS pixels. */
  right: number;
  /** Distance from viewport bottom edge in CSS pixels. */
  bottom: number;
}

export interface ModelOverride {
  durationMinutes?: number;
  canvas?: CanvasSettings;
  idleMotionGroup?: string;
  expression?: string;
  scale?: number;
  offsetX?: number;
  offsetY?: number;
}

export interface MascotConfig {
  rotation: RotationConfig;
  enabled: boolean;
  activeModelId: string;
  width: number;
  height: number;
  unselectedCanvas?: CanvasSettings;
  scale: number;
  offsetX: number;
  offsetY: number;
  opacity: number;
  draggable: boolean;
  position: MascotPosition;
  pointerTracking: boolean;
  tapInteraction: boolean;
  breathEnabled: boolean;
  breathScale: number;
  blinkEnabled: boolean;
  blinkIntervalSec: number;
  preferNativeIdleMotion: boolean;
  fallbackBreathBlink: boolean;
  maxFps: number;
  maxDpr: number;
  modelOverrides: Record<string, ModelOverride>;
}

export interface MascotModelRecord {
  id: string;
  contentHash?: string;
  name: string;
  origin: MascotModelOrigin;
  cubismVersion: string;
  entryFile: string;
  totalBytes: number;
  textureCount: number;
  hasPhysics: boolean;
  hasPose: boolean;
  idleMotionGroups: string[];
  allMotionGroups: string[];
  motionCounts: Record<string, number>;
  expressions: string[];
  eyeBlinkParams: string[];
  breathParams: string[];
  hitAreas: string[];
  warnings: string[];
  importedAt: number;
  licenseNote?: string;
}

export interface ModelAssetBundle {
  readonly id: string;
  readonly origin: MascotModelOrigin;
  readonly entryFile: string;
  readonly files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
}

export interface MascotRuntimeTelemetry {
  readonly state: string;
  readonly activeModelId: string | null;
  readonly activeStrategy: 'breath-blink' | 'motion-first' | 'motion-fallback' | null;
  readonly activeIdleGroup: string | null;
  readonly activeMotionCount: number;
  readonly frameCount: number;
  readonly breathParams: readonly string[];
  readonly eyeBlinkParams: readonly string[];
  readonly lastBreathValue: number | null;
  readonly lastEyeOpenValue: number | null;
  readonly contextLostCount: number;
  readonly webglActive: boolean;
}

export interface BuiltinCharacterSpec {
  readonly id: string;
  readonly folder: string;
  readonly displayNameZh: string;
  readonly displayNameEn: string;
  readonly cubismVersion: string;
  readonly defaultBreathParams: readonly string[];
  readonly defaultEyeBlinkParams: readonly string[];
  readonly licenseNote: string;
}

/** All 8 official Live2D Cubism Web Samples (5-r.5) characters. */
export const BUILTIN_CHARACTER_SPECS: readonly BuiltinCharacterSpec[] = [
  {
    id: 'builtin:hiyori',
    folder: 'Hiyori',
    displayNameZh: 'Hiyori（桃濑日和）',
    displayNameEn: 'Hiyori Momose',
    cubismVersion: 'Cubism 4 / moc3 v3',
    defaultBreathParams: ['ParamBreath', 'ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX'],
    defaultEyeBlinkParams: ['ParamEyeLOpen', 'ParamEyeROpen'],
    licenseNote: 'Live2D Free Material License (Hiyori Momose; artwork unmodified)',
  },
  {
    id: 'builtin:haru',
    folder: 'Haru',
    displayNameZh: 'Haru（春）',
    displayNameEn: 'Haru',
    cubismVersion: 'Cubism 3 / moc3 v1',
    defaultBreathParams: ['ParamBreath', 'ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX'],
    defaultEyeBlinkParams: ['ParamEyeLOpen', 'ParamEyeROpen'],
    licenseNote: 'Live2D Free Material License (Haru)',
  },
  {
    id: 'builtin:mao',
    folder: 'Mao',
    displayNameZh: 'Mao（真央）',
    displayNameEn: 'Mao',
    cubismVersion: 'Cubism 5 / moc3 v5',
    defaultBreathParams: ['ParamBreath', 'ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX'],
    defaultEyeBlinkParams: ['ParamEyeLOpen', 'ParamEyeROpen'],
    licenseNote: 'Live2D Free Material License (Mao)',
  },
  {
    id: 'builtin:mark',
    folder: 'Mark',
    displayNameZh: 'Mark（马克）',
    displayNameEn: 'Mark',
    cubismVersion: 'Cubism 4 / moc3 v3',
    defaultBreathParams: ['ParamBreath', 'ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX'],
    defaultEyeBlinkParams: ['ParamEyeLOpen', 'ParamEyeROpen'],
    licenseNote: 'Live2D Free Material License (Mark)',
  },
  {
    id: 'builtin:natori',
    folder: 'Natori',
    displayNameZh: 'Natori（名取仁）',
    displayNameEn: 'Natori',
    cubismVersion: 'Cubism 3 / moc3 v1',
    defaultBreathParams: ['ParamBreath', 'ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX'],
    defaultEyeBlinkParams: ['ParamEyeLOpen', 'ParamEyeROpen'],
    licenseNote: 'Live2D Free Material License (Natori)',
  },
  {
    id: 'builtin:ren',
    folder: 'Ren',
    displayNameZh: 'Ren（莲）',
    displayNameEn: 'Ren',
    cubismVersion: 'Cubism 6 / moc3 v6',
    defaultBreathParams: ['ParamBreath', 'ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX'],
    defaultEyeBlinkParams: ['ParamEyeLOpen', 'ParamEyeROpen'],
    licenseNote: 'Live2D Free Material License (Ren)',
  },
  {
    id: 'builtin:rice',
    folder: 'Rice',
    displayNameZh: 'Rice（莱斯）',
    displayNameEn: 'Rice',
    cubismVersion: 'Cubism 4 / moc3 v3',
    defaultBreathParams: ['ParamAngleX', 'ParamAngleZ', 'ParamBodyAngleX'],
    defaultEyeBlinkParams: ['ParamEyeLOpen', 'ParamEyeROpen'],
    licenseNote: 'Live2D Free Material License (Rice)',
  },
  {
    id: 'builtin:wanko',
    folder: 'Wanko',
    displayNameZh: 'Wanko（碗子麻糬）',
    displayNameEn: 'Wanko',
    cubismVersion: 'Cubism 3 / moc3 v1',
    defaultBreathParams: ['PARAM_BREATH', 'PARAM_ANGLE_X', 'PARAM_ANGLE_Y', 'PARAM_ANGLE_Z', 'PARAM_BODY_ANGLE_X'],
    defaultEyeBlinkParams: ['PARAM_EYE_L_OPEN', 'PARAM_EYE_R_OPEN'],
    licenseNote: 'Live2D Free Material License (Wanko)',
  },
];

export const DEFAULT_BUILTIN_MODEL_ID = '';
export const MASCOT_STORAGE_KEY = 'century-control-analysis-mascot-v1';

export const DEFAULT_MASCOT_CONFIG: MascotConfig = {
  rotation: DEFAULT_ROTATION,
  enabled: false,
  activeModelId: DEFAULT_BUILTIN_MODEL_ID,
  ...SIZE_PRESETS.medium,
  scale: 1,
  offsetX: 0,
  offsetY: 0,
  opacity: 1,
  draggable: true,
  position: { anchor: 'bottom-right', right: 16, bottom: 16 },
  pointerTracking: true,
  tapInteraction: true,
  breathEnabled: true,
  breathScale: 1,
  blinkEnabled: true,
  blinkIntervalSec: 3.5,
  preferNativeIdleMotion: true,
  fallbackBreathBlink: true,
  maxFps: 60,
  maxDpr: 2,
  modelOverrides: {},
};

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function normalizeOverride(raw: unknown): ModelOverride | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const item = raw as Record<string, unknown>;
  const result: ModelOverride = {};
  if (validMinutes(item.durationMinutes)) result.durationMinutes = item.durationMinutes;
  const canvas = normalizeCanvas(item.canvas);
  if (canvas) result.canvas = canvas;
  if (typeof item.idleMotionGroup === 'string' && item.idleMotionGroup.trim()) {
    result.idleMotionGroup = item.idleMotionGroup.trim().slice(0, 128);
  }
  if (typeof item.expression === 'string' && item.expression.trim()) {
    result.expression = item.expression.trim().slice(0, 128);
  }
  if (typeof item.scale === 'number' && Number.isFinite(item.scale)) {
    result.scale = clampNumber(item.scale, 1, 0.3, 3);
  }
  if (typeof item.offsetX === 'number' && Number.isFinite(item.offsetX)) {
    result.offsetX = clampNumber(item.offsetX, 0, -1, 1);
  }
  if (typeof item.offsetY === 'number' && Number.isFinite(item.offsetY)) {
    result.offsetY = clampNumber(item.offsetY, 0, -1, 1);
  }
  return Object.keys(result).length ? result : undefined;
}

/** Normalizes any stored or imported mascot configuration into valid safe bounds. */
export function normalizeMascotConfig(raw: unknown): MascotConfig {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const posRaw = src.position && typeof src.position === 'object' && !Array.isArray(src.position)
    ? (src.position as Record<string, unknown>)
    : {};
  const overridesRaw = src.modelOverrides && typeof src.modelOverrides === 'object' && !Array.isArray(src.modelOverrides)
    ? (src.modelOverrides as Record<string, unknown>)
    : {};
  const modelOverrides: Record<string, ModelOverride> = {};
  for (const [key, value] of Object.entries(overridesRaw)) {
    if (!key || key.length > 160) continue;
    const normalized = normalizeOverride(value);
    if (normalized) modelOverrides[key] = normalized;
  }
  const activeModelId = typeof src.activeModelId === 'string' && src.activeModelId.startsWith('imported:')
    ? src.activeModelId.trim().slice(0, 160)
    : DEFAULT_BUILTIN_MODEL_ID;
  const maxFpsRaw = clampNumber(src.maxFps, DEFAULT_MASCOT_CONFIG.maxFps, 15, 120);
  const maxDprRaw = clampNumber(src.maxDpr, DEFAULT_MASCOT_CONFIG.maxDpr, 1, 3);
  const unselectedCanvas = normalizeCanvas(src.unselectedCanvas);
  const canvas = activeModelId ? modelOverrides[activeModelId]?.canvas : unselectedCanvas;
  const rotation = normalizeRotation(src.rotation);
  return {
    rotation,
    enabled: (Boolean(activeModelId) || rotation.enabled) && src.enabled === true,
    activeModelId,
    ...(unselectedCanvas && {unselectedCanvas}),
    ...(canvas ? canvasPixels(canvas) : {
      width: Math.round(clampNumber(src.width, DEFAULT_MASCOT_CONFIG.width, MIN_SIZE.width, MAX_SIZE.width)),
      height: Math.round(clampNumber(src.height, DEFAULT_MASCOT_CONFIG.height, MIN_SIZE.height, MAX_SIZE.height)),
    }),
    scale: Number(clampNumber(src.scale, DEFAULT_MASCOT_CONFIG.scale, 0.3, 3).toFixed(2)),
    offsetX: Number(clampNumber(src.offsetX, DEFAULT_MASCOT_CONFIG.offsetX, -1, 1).toFixed(2)),
    offsetY: Number(clampNumber(src.offsetY, DEFAULT_MASCOT_CONFIG.offsetY, -1, 1).toFixed(2)),
    opacity: Number(clampNumber(src.opacity, DEFAULT_MASCOT_CONFIG.opacity, 0.2, 1).toFixed(2)),
    draggable: typeof src.draggable === 'boolean' ? src.draggable : DEFAULT_MASCOT_CONFIG.draggable,
    position: {
      anchor: 'bottom-right',
      right: Math.round(clampNumber(posRaw.right, DEFAULT_MASCOT_CONFIG.position.right, 0, 8192)),
      bottom: Math.round(clampNumber(posRaw.bottom, DEFAULT_MASCOT_CONFIG.position.bottom, 0, 8192)),
    },
    pointerTracking: typeof src.pointerTracking === 'boolean' ? src.pointerTracking : DEFAULT_MASCOT_CONFIG.pointerTracking,
    tapInteraction: typeof src.tapInteraction === 'boolean' ? src.tapInteraction : DEFAULT_MASCOT_CONFIG.tapInteraction,
    breathEnabled: typeof src.breathEnabled === 'boolean' ? src.breathEnabled : DEFAULT_MASCOT_CONFIG.breathEnabled,
    breathScale: Number(clampNumber(src.breathScale, DEFAULT_MASCOT_CONFIG.breathScale, 0, 2).toFixed(2)),
    blinkEnabled: typeof src.blinkEnabled === 'boolean' ? src.blinkEnabled : DEFAULT_MASCOT_CONFIG.blinkEnabled,
    blinkIntervalSec: Number(clampNumber(src.blinkIntervalSec, DEFAULT_MASCOT_CONFIG.blinkIntervalSec, 1, 12).toFixed(1)),
    preferNativeIdleMotion: typeof src.preferNativeIdleMotion === 'boolean'
      ? src.preferNativeIdleMotion
      : DEFAULT_MASCOT_CONFIG.preferNativeIdleMotion,
    fallbackBreathBlink: typeof src.fallbackBreathBlink === 'boolean'
      ? src.fallbackBreathBlink
      : DEFAULT_MASCOT_CONFIG.fallbackBreathBlink,
    maxFps: Math.round(maxFpsRaw),
    maxDpr: Number(maxDprRaw.toFixed(2)),
    modelOverrides,
  };
}

export function activeCanvas(config: MascotConfig): CanvasSettings {
  const selected = config.activeModelId ? config.modelOverrides[config.activeModelId]?.canvas : config.unselectedCanvas;
  return selected ?? legacyCanvas(config);
}

/** Keep width and height as the effective CSS size for the stage and legacy readers. */
export function withCanvas(config: MascotConfig, canvas: CanvasSettings): MascotConfig {
  const id = config.activeModelId;
  const size = canvasPixels(canvas);
  if (!id) return {...config, ...size, unselectedCanvas: canvas};
  return {...config, ...size, modelOverrides: {
    ...config.modelOverrides, [id]: {...config.modelOverrides[id], canvas},
  }};
}

export function selectMascot(config: MascotConfig, id: string): MascotConfig {
  if (config.activeModelId === id) return config;
  const previous = withCanvas(config, activeCanvas(config));
  const canvas = id ? previous.modelOverrides[id]?.canvas : previous.unselectedCanvas;
  return withCanvas({...previous, activeModelId: id}, canvas ?? presetCanvas());
}

/** Clamps bottom-right anchored mascot offsets so the stage stays completely inside the viewport. */
export function clampMascotPosition(
  position: MascotPosition,
  boxWidth: number,
  boxHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): MascotPosition {
  const maxRight = Math.max(0, Math.floor(viewportWidth - Math.min(boxWidth, viewportWidth)));
  const maxBottom = Math.max(0, Math.floor(viewportHeight - Math.min(boxHeight, viewportHeight)));
  return {
    anchor: 'bottom-right',
    right: Math.round(Math.min(maxRight, Math.max(0, position.right))),
    bottom: Math.round(Math.min(maxBottom, Math.max(0, position.bottom))),
  };
}

const IDLE_GROUP_PRIORITY = ['idle', 'standby', 'wait', 'taiki'];

/** Picks the preferred idle motion group name from a model's declared motion groups. */
export function resolveIdleMotionGroup(
  motionGroups: readonly string[],
  preferredGroup?: string,
): string | null {
  if (preferredGroup && motionGroups.includes(preferredGroup)) return preferredGroup;
  if (motionGroups.includes('Idle')) return 'Idle';
  for (const candidate of IDLE_GROUP_PRIORITY) {
    const exact = motionGroups.find(name => name.toLowerCase() === candidate);
    if (exact) return exact;
  }
  const prefixed = motionGroups.find(name => /^idle(?:[_\-\s]|$)/i.test(name));
  return prefixed ?? null;
}

export function isBuiltinModelId(id: string): boolean {
  return BUILTIN_CHARACTER_SPECS.some(spec => spec.id === id);
}
