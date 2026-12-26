import type {CanvasSize} from '../../../components/mascot/canvas-size';
import type {MascotConfig, MascotModelRecord} from '../../../components/mascot/types';

interface FirstFrame {
  png: Blob;
  native: CanvasSize;
}

/** Only the model and settings used by the independent preview affect its image. */
export function firstFrameKey(model: Pick<MascotModelRecord, 'id' | 'contentHash' | 'importedAt'>,
    config: MascotConfig): string {
  const override = config.modelOverrides[model.id];
  return JSON.stringify([model.id, model.contentHash ?? model.importedAt,
    override?.idleMotionGroup, override?.expression, config.opacity,
    config.preferNativeIdleMotion, config.fallbackBreathBlink, config.breathEnabled,
    config.breathScale, config.blinkEnabled, config.blinkIntervalSec]);
}

/** Keep only PNGs and dimensions. The visible details view owns the object URL. */
export class FirstFrameCache {
  private readonly frames = new Map<string, FirstFrame>();

  get(key: string): FirstFrame | undefined {
    const frame = this.frames.get(key);
    if (frame) this.put(key, frame);
    return frame;
  }

  put(key: string, frame: FirstFrame) {
    this.frames.delete(key);
    this.frames.set(key, frame);
    if (this.frames.size > 8) this.frames.delete(this.frames.keys().next().value!);
  }

  clear() {
    this.frames.clear();
  }
}

// Each settings grant has its own lifetime, including across dialog reopenings.
const caches = new WeakMap<AbortSignal, FirstFrameCache>();

export function firstFramesFor(signal: AbortSignal): FirstFrameCache {
  signal.throwIfAborted();
  const existing = caches.get(signal);
  if (existing) return existing;
  const cache = new FirstFrameCache();
  caches.set(signal, cache);
  signal.addEventListener('abort', () => cache.clear(), {once: true});
  return cache;
}
