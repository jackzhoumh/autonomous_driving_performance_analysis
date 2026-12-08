import {randomUuid} from '../security/crypto-platform';
import { currentLanguage, message, translate, type UiMessage } from '../../base/i18n/i18n';
import { installLogWriter, logLevels, recordLog, type LogEntry, type LogEvent, type LogSettings } from './runtime-log';
import { LogStore } from './log-store';

function bounded(copy: UiMessage, depth = 0): UiMessage {
  const args = (copy.args ?? []).slice(0, 10).map(v => typeof v === 'string' ? v.slice(0, 512) :
    typeof v === 'number' ? v : depth < 3 ? bounded(v, depth + 1) : '…');
  return { key: copy.key.slice(0, 1024), args, ...(copy.detail ? { detail: copy.detail.slice(0, 1024) } : {}) };
}
export class RuntimeLogger {
  readonly session = randomUuid();
  readonly started = Date.now();
  readonly store: LogStore;
  private sequence = 0;
  private nextBarrier = 0;
  private barriers = new Map<number, () => void>();
  private worker?: Worker;
  unavailable = false;
  constructor(name: string, private policy: LogSettings, create: () => Worker) {
    this.store = new LogStore(this.session, name, policy);
    this.store.onStorageFailure = () => recordLog('WARNING', message('本机日志存储不可用，继续使用会话缓存。'), undefined, 'storage');
    installLogWriter(event => this.submit(event), 'page');
    try {
      this.worker = create();
      this.worker.onmessage = ({ data }) => {
        if (data.entry) this.store.append(data.entry);
        else if (data.barrier !== undefined) {
          this.barriers.get(data.barrier)?.(); this.barriers.delete(data.barrier);
        } else if (data.failed) this.failed();
      };
      this.worker.onerror = () => this.failed();
    } catch { this.failed(); }
    void this.store.configure(policy);
    document.addEventListener('visibilitychange', () => { if (document.hidden) void this.flush(); });
  }
  private failed() {
    this.unavailable = true;
    this.worker?.terminate(); this.worker = undefined;
    for (const resume of this.barriers.values()) resume();
    this.barriers.clear(); this.store.onChange();
  }
  private submit(event: LogEvent) {
    const minimum = logLevels.indexOf(this.policy.level);
    if (!this.worker || logLevels.indexOf(event.level) < minimum) return;
    const notice = bounded(event.notice);
    const context = event.context && Object.fromEntries(Object.entries(event.context).map(([k, v]) =>
      [k, typeof v === 'string' ? v.slice(0, 512) : v]));
    const entry: LogEntry = { ...event, notice, context, seq: ++this.sequence, session: this.session, started: this.started,
      message: translate(notice, currentLanguage()).replaceAll('\0', '�').slice(0, 3000) };
    this.worker.postMessage({ entry, minimum });
  }
  private barrier(action: () => Promise<void>) {
    if (!this.worker) return action();
    const barrier = ++this.nextBarrier;
    return new Promise<void>((resolve, reject) => {
      this.barriers.set(barrier, () => { action().then(resolve, reject); });
      this.worker!.postMessage({ barrier });
    });
  }
  configure(policy: LogSettings) {
    this.policy = policy;
    return this.barrier(() => this.store.configure(policy));
  }
  flush() { return this.barrier(() => this.store.flush()); }
  clear(scope: string, check: () => void) { return this.barrier(() => this.store.clear(scope, check)); }
}
