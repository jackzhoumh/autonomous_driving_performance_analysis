import type { FileLike } from '../contracts/types';
import { message, UiError } from '../../base/i18n/i18n';

export type RecordingFormat = 'record' | 'MCAP';
export type InputKind = 'file' | 'directory';
export interface ConversionInput {
  file: FileLike;
  path: string;
  kind: InputKind;
  format: RecordingFormat;
}
export type ConversionMode = 'mcap' | 'record' | 'merge' | 'separate';
export interface ConversionOptions {
  mode: ConversionMode;
  topics: string[];
  start: string;
  end: string;
  timeUnit: 'relative' | 'ns';
  deduplicate: boolean;
  strictSchema: boolean;
  requireIndex: boolean;
}
export const modeLabels: Record<ConversionMode, string> = {
  mcap: '转换为 MCAP', record: '另存为 record', merge: '拼接为一个 MCAP', separate: '分别转换为 MCAP',
};
export function conversionModes(inputs: readonly ConversionInput[]): ConversionMode[] {
  if (!inputs.length) return [];
  if (inputs.length === 1) {
    if (inputs[0].format === 'MCAP') return ['record'];
    return inputs[0].kind === 'directory' ? ['separate','mcap','record'] : ['mcap','record'];
  }
  if (!inputs.every(input => input.format === 'record')) return [];
  return inputs.every(input => input.kind === inputs[0].kind) ? ['merge', 'separate'] : ['separate'];
}
export function outputPaths(inputs: readonly ConversionInput[], mode: ConversionMode) {
  if (!conversionModes(inputs).includes(mode)) throw new UiError(message('当前勾选的输入不适用于此操作。'));
  if (mode === 'merge') return ['merged.mcap'];
  const paths = inputs.map(input => {
    const name = mode === 'separate' ? input.path : input.file.name;
    if (mode === 'record') return input.format === 'record' ? name + '.filtered.record' : name.replace(/\.mcap$/i, '') + '.record';
    return name.replace(/\.record(\.\d+)?$/i, '$1') + '.mcap';
  });
  const occupied = new Set(paths);
  if (occupied.size !== paths.length) throw new UiError(message('独立输出文件重名，请调整勾选项。'));
  for (const path of paths) {
    let parent = '';
    for (const part of path.split('/')) {
      if (!part || part === '.' || part === '..' || part.includes('\\') || occupied.has(parent))
        throw new UiError(message('无效输出路径 {0}', path));
      parent = parent ? parent + '/' + part : part;
    }
  }
  return paths;
}
export function parseConversionTime(text: string, unit: ConversionOptions['timeUnit'], origin: bigint) {
  text = text.trim();
  if (!text) return undefined;
  const pattern = unit === 'ns' ? /^\d+$/ : /^\d+(?:\.\d{1,9})?$/;
  if (!pattern.test(text)) throw new UiError(message('时间须为非负整数纳秒或最多九位小数的相对秒。'));
  const [seconds, fraction = ''] = text.split('.');
  const ns = unit === 'ns' ? BigInt(text) : origin + BigInt(seconds) * 1000000000n + BigInt(fraction.padEnd(9, '0'));
  if (ns > 0xffffffffffffffffn) throw new UiError(message('录包纳秒时间超出范围。'));
  return ns;
}
export function formatConversionTime(ns: bigint, unit: ConversionOptions['timeUnit'], origin: bigint) {
  if (unit === 'ns') return ns.toString();
  if (ns < origin) throw new UiError(message('该时刻早于当前录包零点，无法表示为非负相对秒。'));
  const delta = ns - origin;
  const fraction = (delta % 1000000000n).toString().padStart(9, '0').replace(/0+$/, '');
  return (delta / 1000000000n).toString() + (fraction ? '.' + fraction : '');
}
export function timeBounds(options: Pick<ConversionOptions, 'start' | 'end' | 'timeUnit'>, origin: bigint) {
  const start = parseConversionTime(options.start, options.timeUnit, origin), end = parseConversionTime(options.end, options.timeUnit, origin);
  if (start !== undefined && end !== undefined && end < start) throw new UiError(message('结束时间必须大于或等于开始时间。'));
  return { start, end };
}
export async function detectRecording(file: FileLike): Promise<RecordingFormat> {
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (bytes.length >= 8 && [137,77,67,65,80,48,13,10].every((n,i) => bytes[i] === n)) return 'MCAP';
  if (bytes.length === 16 && new DataView(bytes.buffer).getUint32(0, true) === 0) return 'record';
  throw new UiError(message('无法识别录包文件 {0}', file.name));
}
