/** Canvas dimensions are CSS pixels. The model's projection scale is independent. */
export interface CanvasSize {
  width: number;
  height: number;
}

export interface ModelCanvas extends CanvasSize {
  digest: string;
}

export const SIZE_PRESETS = {
  small: {width: 180, height: 225},
  medium: {width: 240, height: 300},
  large: {width: 320, height: 400},
} as const;
export const MIN_SIZE = {width: 120, height: 140};
export const MAX_SIZE = {width: 640, height: 800};

export type CanvasPreset = keyof typeof SIZE_PRESETS | 'custom';

export interface CanvasSettings {
  preset: CanvasPreset;
  base: CanvasSize;
  locked: boolean;
  /** Kept separately so changing a rounded dimension cannot accumulate ratio drift. */
  aspect: number;
  tenths: number;
  native?: ModelCanvas;
}

const minAspect = MIN_SIZE.width / MAX_SIZE.height;
const maxAspect = MAX_SIZE.width / MIN_SIZE.height;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const ratio = (size: CanvasSize) => size.width / size.height;

export function limitedAspect(native?: CanvasSize): boolean {
  return !!native && (ratio(native) < minAspect || ratio(native) > maxAspect);
}

function aspectSize(aspect: number, height: number): CanvasSize {
  const h = clamp(height, Math.max(MIN_SIZE.height, MIN_SIZE.width / aspect),
    Math.min(MAX_SIZE.height, MAX_SIZE.width / aspect));
  return {width: Math.round(h * aspect), height: Math.round(h)};
}

/** First fit the preset box, then expand uniformly if a side is below the global minimum. */
export function presetCanvas(preset: keyof typeof SIZE_PRESETS = 'medium', native?: ModelCanvas,
  locked = true): CanvasSettings {
  const box = SIZE_PRESETS[preset];
  const aspect = clamp(ratio(native ?? box), minAspect, maxAspect);
  const base = aspectSize(aspect, Math.min(box.height, box.width / aspect));
  return {preset, base, locked, aspect, tenths: 10, ...(native && {native})};
}

export function legacyCanvas(size: CanvasSize): CanvasSettings {
  for (const preset of ['small', 'medium', 'large'] as const) {
    const box = SIZE_PRESETS[preset];
    if (size.width === box.width && size.height === box.height) return presetCanvas(preset);
  }
  return {preset: 'custom', base: {width: size.width, height: size.height}, locked: true,
    aspect: ratio(size), tenths: 10};
}

export function canvasLimits({base}: CanvasSettings) {
  return {
    min: Math.ceil(Math.max(MIN_SIZE.width * 10 / base.width, MIN_SIZE.height * 10 / base.height)),
    max: Math.floor(Math.min(MAX_SIZE.width * 10 / base.width, MAX_SIZE.height * 10 / base.height)),
  };
}

export function canvasPixels({base, tenths}: CanvasSettings): CanvasSize {
  return {width: Math.round(base.width * tenths / 10), height: Math.round(base.height * tenths / 10)};
}

/** Fit only the displayed canvas. Restore the requested dimensions when space returns. */
export function fitViewport(size: CanvasSize, viewportWidth: number, viewportHeight: number): CanvasSize {
  const factor = Math.min(1, viewportWidth / size.width, viewportHeight / size.height);
  return {width: Math.max(1, Math.round(size.width * factor)), height: Math.max(1, Math.round(size.height * factor))};
}

export function scaleCanvas(settings: CanvasSettings, tenths: number): CanvasSettings {
  const {min, max} = canvasLimits(settings);
  return {...settings, tenths: clamp(finite(tenths) ? Math.round(tenths) : 10, min, max)};
}

export function setCanvasLock(settings: CanvasSettings, locked: boolean): CanvasSettings {
  return {...settings, locked, aspect: locked ? ratio(canvasPixels(settings)) : settings.aspect};
}

export function editCanvas(settings: CanvasSettings, axis: keyof CanvasSize, value: number): CanvasSettings {
  if (!finite(value)) return settings;
  const pixels = clamp(Math.round(value), MIN_SIZE[axis], MAX_SIZE[axis]);
  const base = settings.locked ?
    aspectSize(settings.aspect, axis === 'height' ? pixels : pixels / settings.aspect) :
    {...canvasPixels(settings), [axis]: pixels};
  return {...settings, preset: 'custom', base, aspect: settings.locked ? settings.aspect : ratio(base), tenths: 10};
}

export function chooseCanvasPreset(settings: CanvasSettings, preset: CanvasPreset): CanvasSettings {
  if (preset !== 'custom') return presetCanvas(preset, settings.native, settings.locked);
  const base = canvasPixels(settings);
  return {...settings, preset, base, tenths: 10, aspect: ratio(base)};
}

/** Update the native reference without replacing the user's custom geometry. */
export function withModelCanvas(settings: CanvasSettings, native?: ModelCanvas): CanvasSettings {
  const {native: previous, ...rest} = settings;
  if (settings.preset === 'custom') return {...rest, ...(native && {native})};
  if (previous && native && previous.width === native.width && previous.height === native.height) {
    return {...rest, native};
  }
  return scaleCanvas(presetCanvas(settings.preset, native, settings.locked), settings.tenths);
}

export function normalizeCanvas(raw: unknown): CanvasSettings | undefined {
  if (!raw || typeof raw !== 'object') return;
  const item = raw as Partial<CanvasSettings>;
  const {preset, base, aspect} = item;
  const locked = item.locked !== false;
  const ref = item.native;
  const native = ref && finite(ref.width) && ref.width > 0 && finite(ref.height) && ref.height > 0 &&
    finite(ratio(ref)) && ratio(ref) > 0 && typeof ref.digest === 'string' && /^[a-f0-9]{64}$/.test(ref.digest)
    ? {width: ref.width, height: ref.height, digest: ref.digest} : undefined;
  const tenths = finite(item.tenths) ? item.tenths : 10;
  if (preset === 'small' || preset === 'medium' || preset === 'large') {
    return scaleCanvas(presetCanvas(preset, native, locked), tenths);
  }
  if (preset !== 'custom' || !base || !finite(base.width) || !finite(base.height)) return;
  const size = {
    width: clamp(Math.round(base.width), MIN_SIZE.width, MAX_SIZE.width),
    height: clamp(Math.round(base.height), MIN_SIZE.height, MAX_SIZE.height),
  };
  const validAspect = finite(aspect) && aspect >= minAspect && aspect <= maxAspect &&
    Math.abs(size.width - size.height * aspect) <= Math.max(1, aspect);
  return scaleCanvas({preset, base: size, locked, aspect: validAspect ? aspect : ratio(size),
    tenths: 10, ...(native && {native})}, tenths);
}
