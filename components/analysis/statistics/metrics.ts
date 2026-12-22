import FFT from 'fft.js';
import { finite, stats } from '../../../base/util';
export function quantileSorted(sorted: readonly number[], fraction: number) {
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  return sorted[lower] + (sorted[Math.ceil(position)] - sorted[lower]) * (position - lower);
}
export function distribution(values: (number | null | undefined)[]) {
  const a = values.filter(finite), s = stats(a), sorted = a.map(Math.abs).sort((a, b) => a - b);
  if (!a.length) return s;
  return { ...s, p95: quantileSorted(sorted,.95), p99: quantileSorted(sorted,.99), coverage3Sigma: a.filter(v => Math.abs(v - s.mean!) <= 3 * s.std!).length / a.length, coverage6Sigma: a.filter(v => Math.abs(v - s.mean!) <= 6 * s.std!).length / a.length };
}
type Complex = [number, number];
const multiply = (a: Complex, b: Complex): Complex => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
function squareRoot(a: Complex): Complex { const r = Math.hypot(...a); return [Math.sqrt(Math.max(0, (r + a[0]) / 2)), (a[1] < 0 ? -1 : 1) * Math.sqrt(Math.max(0, (r - a[0]) / 2))]; }
export function butterworthBand(values: number[], fs: number, low = 5, high = 20): number[] | undefined {
  if (high >= fs / 2 || high <= low || values.length < 28) return undefined;
  const w1 = 2 * fs * Math.tan(Math.PI * low / fs), w2 = 2 * fs * Math.tan(Math.PI * high / fs), bandwidth = w2 - w1, w0 = Math.sqrt(w1 * w2);
  const poles: Complex[] = []; let denominator: Complex = [1, 0];
  for (let k = 0; k < 4; k++) {
    const angle = Math.PI * (2 * k + 1) / 8, p: Complex = [-Math.sin(angle) * bandwidth / 2, Math.cos(angle) * bandwidth / 2];
    const p2 = multiply(p, p), root = squareRoot([p2[0] - w0 * w0, p2[1]]);
    for (const sign of [-1, 1]) { const analog: Complex = [p[0] + sign * root[0], p[1] + sign * root[1]], d: Complex = [2 * fs - analog[0], -analog[1]]; denominator = multiply(denominator, d);
      const top = multiply([2 * fs + analog[0], analog[1]], [d[0], -d[1]]), scale = d[0] ** 2 + d[1] ** 2; poles.push([top[0] / scale, top[1] / scale]); }
  }
  const gain = bandwidth ** 4 * (2 * fs) ** 4 / denominator[0], g = gain ** .25;
  const sections = poles.filter(p => p[1] > 1e-12).sort((a, b) => Math.hypot(...a) - Math.hypot(...b)).map(p => [g, 0, -g, -2 * p[0], p[0] ** 2 + p[1] ** 2]);
  if (sections.length !== 4 || !finite(g)) return undefined;
  const edge = 27, mean = values.reduce((s, x) => s + x, 0) / values.length, x = values.map(v => v - mean);
  let padded = [...x.slice(1, edge + 1).reverse().map(v => 2 * x[0]! - v), ...x, ...x.slice(-edge - 1, -1).reverse().map(v => 2 * x.at(-1)! - v)];
  function filter(input: number[]) {
    let output = input;
    for (const [b0, b1, b2, a1, a2] of sections) {
      const dc = (b0! + b1! + b2!) / (1 + a1! + a2!), initial = output[0]!; let z1 = (dc - b0!) * initial, z2 = (b2! - a2! * dc) * initial;
      output = output.map(value => { const result = b0! * value + z1; z1 = b1! * value - a1! * result + z2; z2 = b2! * value - a2! * result; return result; });
    }
    return output;
  }
  padded = filter(filter(padded).reverse()).reverse(); return padded.slice(edge, edge + values.length);
}
export function spectral(times: number[], values: number[], low = 5, high = 20, window?: [number, number]) {
  if (times.length < 16 || times.length !== values.length || values.some(v => !finite(v))) return undefined;
  const delta = times.slice(1).map((t, i) => t - times[i]!);
  if (delta.some(d => !finite(d) || d <= 0)) return undefined;
  const sorted = [...delta].sort((a, b) => a - b), step = quantileSorted(sorted, .5);
  if (delta.some(d => d > 5 * step)) return undefined;
  const span = times.at(-1)! - times[0]!;
  const intervals = span / step;
  // Allow roundoff accumulated while stepping a regular grid, never extrapolate.
  const epsilon = Math.max(1e-9, 8 * Number.EPSILON * Math.max(1, Math.abs(times[0]), Math.abs(times.at(-1)!)) * intervals);
  const contextCount = Math.floor((span + Math.min(epsilon, step * 1e-6)) / step) + 1;
  if (contextCount > 131072) return undefined;
  const context: number[] = [], contextGrid: number[] = []; let k = 0;
  for (let i = 0; i < contextCount; i++) { const t = Math.min(times.at(-1)!, times[0]! + i * step); contextGrid.push(t); while (k + 1 < times.length - 1 && times[k + 1]! < t) k++; const f = (t - times[k]!) / (times[k + 1]! - times[k]!); context.push(values[k]! + f * (values[k + 1]! - values[k]!)); }
  const selected = contextGrid.map((t, i) => ({ t, i })).filter(q => !window || q.t >= window[0] && q.t < window[1]);
  const uniform = Float64Array.from(selected.map(q => context[q.i]!)), grid = selected.map(q => q.t), count = selected.length;
  if (count < 16) return undefined;
  const fullBand = butterworthBand(context, 1 / step, low, high);
  const mean = uniform.reduce((s, x) => s + x, 0) / count, middle = (count - 1) / 2; let xy = 0, xx = 0;
  for (let i = 0; i < count; i++) { xy += (i - middle) * (uniform[i]! - mean); xx += (i - middle) ** 2; }
  const n = 2 ** Math.ceil(Math.log2(count)), real = new Float64Array(n); let windowEnergy = 0;
  for (let i = 0; i < count; i++) { const detrended = uniform[i]! - mean - xy / xx * (i - middle), w = .5 - .5 * Math.cos(2 * Math.PI * i / (count - 1)); real[i] = detrended * w; windowEnergy += w * w; }
  const transform = new FFT(n);
  const spectrum = new Float64Array(2 * n);
  transform.realTransform(spectrum, real);
  const fs = 1 / step, frequency: number[] = [], power: number[] = [];
  for (let i = 0; i <= n / 2; i++) { frequency.push(i * fs / n); power.push((spectrum[2 * i]! ** 2 + spectrum[2 * i + 1]! ** 2) / (fs * windowEnergy) * (i === 0 || i === n / 2 ? 1 : 2)); }
  const band = selected.map(q => fullBand?.[q.i] ?? NaN), candidates = frequency.flatMap((f, i) =>
    f >= low && f <= high && power[i] > (power[i-1] ?? 0) && power[i] >= (power[i+1] ?? 0)
      ? [{f, p:power[i]}] : []).sort((a,b) => b.p-a.p).slice(0,5);
  return { frequency, power, time: grid, band, samplingHz: fs, frequencyResolutionHz: fs / n, bandAvailable: !!fullBand, bandLowHz: low, bandHighHz: high, bandRms: fullBand ? Math.sqrt(band.reduce((s, x) => s + x * x, 0) / band.length) : NaN, peaksHz: candidates.map(c => c.f) };
}
export function correlation(a: number[], b: number[]): number | null { if (a.length !== b.length || a.length < 2) return null; const am = a.reduce((s, x) => s + x, 0) / a.length, bm = b.reduce((s, x) => s + x, 0) / b.length; let ab = 0, aa = 0, bb = 0; for (let i = 0; i < a.length; i++) { ab += (a[i]! - am) * (b[i]! - bm); aa += (a[i]! - am) ** 2; bb += (b[i]! - bm) ** 2; } return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : null; }
