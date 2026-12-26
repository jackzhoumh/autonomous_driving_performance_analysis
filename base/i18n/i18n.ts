import { english } from './english';

export const headingSeriesLabels: Readonly<Record<string, string>> = Object.freeze({
  planning_body: '规划输出车身航向角', planning_integrated_body: '规划积分车身航向角',
  reference_body: '控制参考车身航向角', target_body: '控制目标车身航向角',
  planning_travel: '规划输出轨迹航向角', planning_integrated_travel: '规划积分轨迹航向角',
  reference_travel: '控制参考轨迹航向角', target_travel: '控制目标轨迹航向角',
  localization_body: '定位输出车身航向角',
  lane_line_heading: '车道线航向角', planning_reference_line_heading: '参考线航向角',
});

export type Language = 'zh-CN' | 'en';
export interface UiMessage {
  key: string;
  args: (string | number | UiMessage)[];
  detail?: string;
}

let language: Language = 'zh-CN';

export function setLanguage(value: Language) { language = value; }
export function currentLanguage() { return language; }
export function message(key: string, ...args: UiMessage['args']): UiMessage { return { key, args }; }

export function translate(copy: string | UiMessage, locale = language): string {
  const key = typeof copy === 'string' ? copy : copy.key;
  const template = locale === 'en' && Object.hasOwn(english, key) ? english[key] : key;
  if (typeof copy === 'string') return template;
  return template.replace(/\{(\d+)\}/g, (token, index) => {
    const value = copy.args[Number(index)];
    return value === undefined ? token : typeof value === 'object' ? translate(value, locale) : String(value);
  });
}

export function t(key: string, ...args: UiMessage['args']): string {
  return args.length ? translate(message(key, ...args)) : translate(key);
}

// The lazy renderer and settings panel share one model store but bundle distinct UiError classes.
const uiErrorTag = Symbol.for('adpa.i18n.UiError');

export class UiError extends Error {
  readonly [uiErrorTag] = true;
  constructor(readonly notice: UiMessage) { super(translate(notice, 'zh-CN')); }
}

export function errorNotice(error: unknown): UiMessage {
  if (error instanceof Error && uiErrorTag in error) return (error as UiError).notice;
  const detail = error instanceof Error ? error.message : String(error);
  if (Object.hasOwn(english, detail)) return message(detail);
  return { ...message('操作失败。原始错误见提示。'), detail };
}

export function defaultText(value: string, original: string | undefined): string {
  return value === original ? t(value) : value;
}
