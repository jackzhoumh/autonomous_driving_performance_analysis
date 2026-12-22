import { currentLanguage, message } from '../../../base/i18n/i18n';
import { english } from '../../../base/i18n/english';
import { recordLog } from '../../../components/logging/runtime-log';

type Outcome = 'finished' | 'cancelled' | 'failed';
type End = (outcome?: Outcome) => void;
const outcomeLabels = { finished: '执行结束', cancelled: '执行已取消', failed: '执行失败' };
let serial = 0;
let originalLabels: Map<string, string> | undefined;

function caption(control: Element) {
  const ref = control.getAttribute('aria-labelledby')?.split(/\s+/).map(id => document.getElementById(id)?.textContent).filter(Boolean).join(' ');
  const visible = control.textContent?.trim() ?? '', title = control.getAttribute('title');
  return (control.getAttribute('aria-label') || ref || (/\p{L}|\p{N}/u.test(visible) ? visible : title) || visible || title || '')
    .replace(/\s+/g, ' ').trim().slice(0, 180);
}
function labelMessage(label: string) {
  if (currentLanguage() === 'en') {
    originalLabels ??= new Map(Object.entries(english).map(([key,value]) => [value,key]));
    return message(originalLabels.get(label) ?? label);
  }
  return message(label);
}

export class ButtonTiming {
  readonly id = ++serial;
  private readonly markName = 'adpa-button-' + this.id;
  private readonly start = performance.mark(this.markName).startTime;
  private pending = 1;
  private outcome: Outcome = 'finished';
  private pickerMs?: number;
  private readonly buttonName;
  constructor(private label: string, private area: string, private trigger: 'pointer' | 'keyboard' | 'activation', private key?: string) {
    this.buttonName = labelMessage(label);
  }
  hold(): End {
    if (!this.pending) return () => {};
    this.pending++;
    let closed = false;
    return outcome => { if (!closed) { closed = true; this.end(outcome); } };
  }
  mark(outcome: Outcome) {
    if (outcome === 'failed' || this.outcome === 'finished') this.outcome = outcome;
  }
  pickerWait(ms: number) { this.pickerMs = (this.pickerMs ?? 0) + ms; }
  end(outcome: Outcome = 'finished') {
    if (!this.pending) return;
    this.mark(outcome);
    if (--this.pending !== 0) return;
    const measured = performance.measure(this.markName, {start: this.start, end: performance.now()});
    const durationMs = Number(measured.duration.toFixed(3));
    performance.clearMarks(this.markName);
    performance.clearMeasures(this.markName);
    recordLog('INFO', message('「{0}」{1}，耗时 {2} ms', this.buttonName, message(outcomeLabels[this.outcome]), durationMs),
      { operation: 'button', actionId: this.id, button: this.label, area: this.area, trigger: this.trigger, ...(this.key ? { key: this.key } : {}),
        durationMs, outcome: this.outcome,
        ...(this.pickerMs === undefined ? {} : { pickerWaitMs: Number(this.pickerMs.toFixed(3)) }) });
  }
}

let explicit: ButtonTiming | undefined;
let dispatch: Event | undefined;
const activations = new WeakMap<Event, { timing: ButtonTiming; previous?: Event }>();
export function currentButton() {
  return explicit ?? (dispatch?.eventPhase ? activations.get(dispatch)?.timing : undefined);
}
export function duringButton<T>(timing: ButtonTiming | undefined, work: () => T): T {
  const previous = explicit;
  explicit = timing;
  try { return work(); } finally { explicit = previous; }
}
export function trackButtonWork<T>(promise: Promise<T>, timing = currentButton()) {
  const end = timing?.hold();
  if (end) void promise.then(() => end(), reason => {
    const cancelled = reason?.name === 'AbortError' || /已取消|已切换|已关闭或取消/.test(reason?.notice?.detail ?? reason?.notice?.key ?? reason?.message ?? '');
    end(cancelled ? 'cancelled' : 'failed');
  });
  return promise;
}
function begin(control: Element, trigger: 'pointer' | 'keyboard' | 'activation', key?: string) {
  const area = control.closest('[role="tabpanel"], dialog, .page, aside, header, nav, #timelinePanel');
  const areaName = area?.getAttribute('aria-label') || (area?.getAttribute('aria-labelledby') ?
    document.getElementById(area.getAttribute('aria-labelledby')!)?.textContent : area?.querySelector('h1,h2,h3')?.textContent);
  return new ButtonTiming(caption(control), areaName?.trim().slice(0, 160) ?? '', trigger, key);
}
export function keyboardButton(control: Element, key: string, work: () => void) {
  const timing = begin(control, 'keyboard', key === ' ' ? 'Space' : key);
  try { duringButton(timing, work); } catch (error) { timing.mark('failed'); throw error; }
  finally { timing.end(); }
}
export function installButtonTiming(root: HTMLElement) {
  const activationKeys = new WeakMap<HTMLButtonElement, string>();
  root.addEventListener('keydown', event => {
    if (event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' '))
      activationKeys.set(event.target, event.key === ' ' ? 'Space' : 'Enter');
  }, true);
  root.addEventListener('keyup', event => {
    const button = event.target;
    if (button instanceof HTMLButtonElement && activationKeys.has(button)) setTimeout(() => activationKeys.delete(button), 0);
  }, true);
  root.addEventListener('focusout', event => { if (event.target instanceof HTMLButtonElement) activationKeys.delete(event.target); });
  // Capture before the target handler, finish after bubbling. Native Enter/Space activation uses the same click.
  root.addEventListener('click', event => {
    const control = event.target instanceof Element && event.target.closest('button, [role="button"]');
    if (!event.bubbles || !control || !root.contains(control) || control.matches(':disabled, [aria-disabled="true"]')) return;
    const key = !event.detail && control instanceof HTMLButtonElement ? activationKeys.get(control) : undefined;
    if (control instanceof HTMLButtonElement) activationKeys.delete(control);
    activations.set(event, { timing: begin(control, key ? 'keyboard' : event.detail ? 'pointer' : 'activation', key), previous: dispatch });
    dispatch = event;
  }, true);
  root.addEventListener('click', event => {
    const item = activations.get(event);
    if (item) { dispatch = item.previous; activations.delete(event); item.timing.end(); }
  });
  window.centuryAccess.onLock(scope => {
    for (const input of choices.keys()) {
      if (scope === 'page' || input.closest('#settingsDialog, #profileFile')) takeChoice(input)?.end('cancelled');
    }
  });
}

interface Choice { timing: ButtonTiming; end: End; start: number; cancel: () => void }
const choices = new Map<HTMLInputElement, Choice>();
function takeChoice(input: HTMLInputElement) {
  const choice = choices.get(input);
  if (choice) {
    choices.delete(input); input.removeEventListener('cancel', choice.cancel);
    choice.timing.pickerWait(performance.now() - choice.start);
  }
  return choice;
}
export function chooseButtonFile(input: HTMLInputElement) {
  takeChoice(input)?.end('cancelled');
  const timing = currentButton();
  if (timing) {
    const cancel = () => takeChoice(input)?.end('cancelled');
    choices.set(input, { timing, end: timing.hold(), start: performance.now(), cancel });
    input.addEventListener('cancel', cancel);
  }
  try { input.click(); } catch (error) { takeChoice(input)?.end('failed'); throw error; }
}
export function selectedButtonFile(input: HTMLInputElement, work: () => Promise<void> | void) {
  const choice = takeChoice(input);
  if (!choice) return work();
  try {
    const result = duringButton(choice.timing, work);
    if (result) trackButtonWork(result, choice.timing);
    return result;
  } catch (error) { choice.timing.mark('failed'); throw error; }
  finally { choice.end(); }
}
export async function pickerTime<T>(picker: () => Promise<T>) {
  const timing = currentButton(), start = performance.now();
  try { return await picker(); }
  catch (error) { if ((error as Error)?.name === 'AbortError') timing?.mark('cancelled'); throw error; }
  finally { timing?.pickerWait(performance.now() - start); }
}
