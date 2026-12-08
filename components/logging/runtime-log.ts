import { errorNotice, message, type UiMessage, UiError } from '../../base/i18n/i18n';

export const logLevels = ['INFO', 'WARNING', 'ERROR', 'FATAL'] as const;
export type LogLevel = typeof logLevels[number];
export type LogSource = 'page' | 'analysis' | 'conversion' | 'storage';
export interface LogSettings {
  level: LogLevel; persist: boolean; maxMiB: number; days: number | null; sessions: number | null;
}
export const defaultLogSettings: LogSettings = { level: 'INFO', persist: false, maxMiB: 100, days: null, sessions: null };
export function readLogSettings(input: unknown): LogSettings {
  if (input === undefined) return { ...defaultLogSettings };
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new UiError(message('日志设置无效。'));
  const value = { ...defaultLogSettings, ...input } as LogSettings;
  if (!logLevels.includes(value.level) || typeof value.persist !== 'boolean' || !Number.isSafeInteger(value.maxMiB) ||
      value.maxMiB < 1 || !Number.isSafeInteger(value.maxMiB * 1048576) ||
      [value.days, value.sessions].some(n => n !== null && (!Number.isSafeInteger(n) || n < 1))) {
    throw new UiError(message('日志设置无效。'));
  }
  return { level: value.level, persist: value.persist, maxMiB: value.maxMiB, days: value.days, sessions: value.sessions };
}

export type LogContext = Record<string, string | number>;
export type LogValue = string | number | boolean | null | LogValue[] | {[key: string]: LogValue};
export interface LogEvent { time: number; level: LogLevel; source: LogSource; notice: UiMessage; context?: LogContext; details?: {[key: string]: LogValue}; }
export interface LogEntry extends LogEvent { session: string; started: number; seq: number; message: string; }
let writer: ((event: LogEvent) => void) | undefined;
let defaultSource: LogSource = 'page';
const reported = new WeakSet<object>();
export function installLogWriter(write: (event: LogEvent) => void, source: LogSource) { writer = write; defaultSource = source; }
export function recordLog(level: LogLevel, notice: UiMessage, context?: LogContext, source = defaultSource, details?: LogEvent['details']) {
  if (!writer) return;
  writer({ time: Date.now(), source, level, notice, context, ...(details && {details}) });
}
export function markLogReported(reason: object) { reported.add(reason); return reason; }
export function logFailure(reason: unknown, context?: LogContext, source = defaultSource) {
  if (reason instanceof Object) {
    if (reported.has(reason)) return;
    reported.add(reason);
  }
  const notice = errorNotice(reason);
  const cancelled = (reason instanceof DOMException && reason.name === 'AbortError') ||
    /已取消|已切换|已关闭或取消/.test(notice.detail ?? notice.key);
  recordLog(cancelled ? 'INFO' : 'ERROR', notice, context, source);
}
export function forwardLogEvent(event: LogEvent) { writer?.(event); }
