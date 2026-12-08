import {createTimeSlider, drawEventRail, drawFaultRail, type Glyph} from './controls';
import { TimelineMetaPopovers } from './meta-popovers';
import { keyboardButton } from '../logging/button-timing';
import type { AebLevel, DatasetInfo, LoadState, TimelineEndpoint, TimelineMoment, TimelineSource } from '../../../components/contracts/types';
import { lowerBound } from '../../../base/util';
import { message, t } from '../../../base/i18n/i18n';
import { showStatus } from '../appearance';
import { appendCells, $, text, inputById, dialogById } from '../../../ui/ui';

const sources = ['aeb', 'planning'] as const;
const eventUi = {
  aeb: { button: 'listAeb', rail: 'aebRail', hits: 'aebHits', name: 'AEB 时刻', empty: '没有可确认的 AEB 时刻。',
    sequence: 'AEB 序号', time: 'AEB 录包时间（s）', cluster: '选择此处的 {0} 个 AEB 时刻', consumed: '实际消费的 AEB', timeOnly: '仅时间关联的 AEB' },
  planning: { button: 'listReplans', rail: 'replanRail', hits: 'replanHits', name: '重规划时刻', empty: '没有可确认的重规划时刻。',
    sequence: '规划序号', time: '规划录包时间（s）', cluster: '选择此处的 {0} 个重规划时刻', consumed: '实际消费的规划', timeOnly: '仅时间关联的规划' },
} as const;
const positions = { single: '单次', start: '段首', middle: '段中', end: '段尾' } as const;
const loadLabels = { loading: '数据加载中', ready: '数据加载完成', failed: '数据加载失败', cancelled: '数据加载已取消' } as const;
const markerHeight = 8;
const levelRank: Record<AebLevel, number> = { LOW: 1, MEDIUM: 2, HIGH: 3 };
const pageSize = 128;
type LinkedEndpoint = TimelineEndpoint & { target: NonNullable<TimelineEndpoint['target']> };
function segmentLabel(segment: number, position: TimelineMoment['position']) {
  return t('第 {0} 段', segment) + ' · ' + t(positions[position]);
}

function levelDirection({ previousLevel, level }: Pick<TimelineMoment, 'previousLevel' | 'level'>) {
  if (previousLevel && level) return levelRank[level] > levelRank[previousLevel] ? 'up' : 'down';
}

function changeLabel(event: Pick<TimelineMoment, 'previousLevel' | 'level'>) {
  const direction = levelDirection(event);
  if (direction) return t(direction === 'up' ? '升级 {0} → {1}' : '降级 {0} → {1}', event.previousLevel!, event.level!);
}

function currentRow(current: TimelineMoment | undefined, event: TimelineEndpoint) {
  if (current?.messageId === event.messageId) return '当前';
  if (current?.segment === event.segment && current.position === 'middle' && !current.previousLevel && event.kind !== 'middle') return '当前段';
}

function relativeSeconds(logNs: string, originNs: string): string {
  const ns = BigInt(logNs) - BigInt(originNs);
  return String(ns / 1000000000n) + '.' + String(ns % 1000000000n).padStart(9, '0');
}

export class TimelineNavigation {
  private readonly range = $('timeline');
  private readonly drawSlider = createTimeSlider(this.range, time => {
    this.pendingTime = time;
    if (!this.dragFrame) this.dragFrame = requestAnimationFrame(() => {
      this.dragFrame = 0;
      this.seek(this.pendingTime);
    });
  });
  private first = 0;
  private last = 0;
  private sliderTime = NaN;
  private pendingTime = 0;
  private readonly dialog = dialogById('replanDialog');
  private readonly popovers = new TimelineMetaPopovers($('cycleMeta'), [
    { trigger: $('cycleControlState'), details: $('controlStateDetails') },
    { trigger: $('trajectoryMode'), details: $('modeDetails') },
    { trigger: $('cycleReplan'), details: $('replanDetails') },
  ]);
  private info?: DatasetInfo;
  private linked: Record<TimelineSource, LinkedEndpoint[]> = { aeb: [], planning: [] };
  private listSource: TimelineSource = 'planning';
  private listed: TimelineEndpoint[] = [];
  private firstShown = 0;
  private afterShown = 0;
  private current = -1;
  private dragFrame = 0;

  constructor(private jump: (index: number) => void) {
    this.range.addEventListener('keydown', event => {
      if (!this.info?.cycles.length) return;
      const destinations: Record<string, number> = { ArrowLeft: this.current - 1, ArrowDown: this.current - 1,
        ArrowRight: this.current + 1, ArrowUp: this.current + 1, Home: 0, End: this.info.cycles.length - 1 };
      if (!Object.hasOwn(destinations, event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const control = event.key === 'Home' || event.key === 'End' ? this.range : destinations[event.key]! < this.current ? $('prev') : $('next');
      keyboardButton(control, event.key, () => this.jump(destinations[event.key]!));
    }, true);
    const track=$('timelineTrack');
    let releaseX:number|undefined;
    track.addEventListener('pointerup',event=>{if (event.isPrimary) releaseX=event.clientX;},true);
    track.addEventListener('pointercancel',()=>{releaseX=undefined;});
    track.onclick = event => {
      // Touch targeting can relocate the synthetic click to a nearby painted
      // track. Keep the actual finger position for nearest-cycle selection.
      const clientX=event.detail>0 ? releaseX ?? event.clientX : event.clientX;
      releaseX=undefined;
      if (!(event.target instanceof Element) || event.target.closest('button,[role="slider"]')) return;
      const eventsBox = $('events').getBoundingClientRect();
      const box = eventsBox.width ? eventsBox : (() => {
        const slider = this.range.getBoundingClientRect();
        return { left: slider.left + 8, width: Math.max(0, slider.width - 16) };
      })();
      if (!box.width) return;
      const fraction = Math.max(0, Math.min(1, (clientX - box.left) / box.width));
      this.seek(this.first + fraction * (this.last - this.first));
    };
    const resize = new ResizeObserver(() => this.drawMarkers());
    for (const source of sources) {
      const ui = eventUi[source];
      $(ui.button).onclick = () => this.openList(source, this.info?.timelineEvents[source].endpoints ?? []);
      resize.observe($(ui.rail));
    }
    $('closeReplans').onclick = () => this.dialog.close();
    $('earlierMoments').onclick = () => this.addPage(true);
    $('moreReplans').onclick = () => this.addPage(false);
    $('cycleMeta').addEventListener('keydown', event => {
      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && $('cycleMeta').scrollWidth > $('cycleMeta').clientWidth) {
        event.stopPropagation();
      }
    });
  }

  indexAtTime(time: number) {
    const cycles = this.info?.cycles ?? [];
    const i = lowerBound(cycles, time, c => c.t);
    if (!i) return 0;
    if (i === cycles.length) return i - 1;
    const absoluteNs = BigInt(this.info!.originNs) + BigInt(Math.round(time * 1e9));
    return absoluteNs * 2n <= BigInt(cycles[i - 1]!.logNs) + BigInt(cycles[i]!.logNs) ? i - 1 : i;
  }

  private seek(time: number) {
    const index = this.indexAtTime(time);
    if (index !== this.current) this.jump(index);
    else if (this.info?.cycles[index]) this.showTime(this.info.cycles[index].t);
  }

  showTime(time: number) {
    if (time === this.sliderTime) return;
    this.sliderTime = time;
    this.drawSlider(this.first, this.last, time);
  }

  private cancelDrag() {
    cancelAnimationFrame(this.dragFrame);
    this.dragFrame = 0;
  }

  dismiss() {
    this.cancelDrag();
    if (this.dialog.open) this.dialog.close();
    this.popovers.dismiss();
  }

  repositionPopovers() {
    this.popovers.reposition();
  }

  setLoadState(state?: LoadState) {
    const label = $('cycleLoadStatus');
    if (label.dataset.state === state) return;
    label.hidden = !state;
    if (state) label.dataset.state = state;
    else delete label.dataset.state;
    showStatus('cycleLoadStatus', state && message(loadLabels[state]));
  }

  setDataset(info?: DatasetInfo) {
    this.dismiss();
    this.setLoadState(undefined);
    this.info = info;
    this.current = -1;
    for (const source of sources) {
      this.linked[source] = (info?.timelineEvents[source].endpoints ?? []).filter((e): e is LinkedEndpoint => !!e.target)
        .sort((a, b) => a.target.index - b.target.index);
      $(eventUi[source].rail).hidden = !this.linked[source].length;
    }
    this.listed = [];
    $('replanRows').replaceChildren();
    const cycles = info?.cycles ?? [];
    $('timelinePanel').hidden = !info;
    for (const id of ['cycleControls', 'coordinatePicker', 'timelineTrack', 'cycleMeta']) $(id).hidden = !cycles.length;
    this.select(-1);
    if (!cycles.length) {
      this.drawMarkers();
      return;
    }
    const first = cycles[0]!.t, last = cycles.at(-1)!.t;
    this.first = first;
    this.last = last;
    this.sliderTime = NaN;
    this.showTime(first);
    $('startTime').textContent = first.toFixed(3) + ' s';
    $('endTime').textContent = last.toFixed(3) + ' s';
    this.drawMarkers();
  }

  select(index: number) {
    this.cancelDrag();
    const changed = this.current !== index;
    this.current = index;
    this.updateButtons();
    if (changed && this.dialog.open) this.showList();
  }

  private updateButtons() {
    for (const source of sources) {
      const ui = eventUi[source], button = $(ui.button);
      const moment = this.info?.timelineEvents[source].byCycle[this.current];
      button.classList.toggle('current-event', !!moment);
      button.textContent = [t(ui.name), moment && segmentLabel(moment.segment, moment.position),
        moment && (changeLabel(moment) ?? moment.level)].filter(Boolean).join(' · ');
    }
  }

  private drawMarkers() {
    const host = $('events');
    if (host.clientWidth && this.info) {
      const pixels = new Map<number, boolean>();
      for (const cycle of this.info.cycles) {
        if (!cycle.hasFault && !cycle.hasBlockingFault) continue;
        const x = Math.round((cycle.t - this.first) / (this.last - this.first || 1) * (host.clientWidth - 2));
        pixels.set(x, Boolean(pixels.get(x) || cycle.hasBlockingFault));
      }
      drawFaultRail(host, pixels);
    }
    for (const source of sources) this.drawRail(source);
  }

  private drawRail(source: TimelineSource) {
    const ui = eventUi[source], rail = $(ui.rail), hits = $(ui.hits), graphic = rail.querySelector<HTMLElement>('[data-event-graphic]')!;
    const width = rail.getBoundingClientRect().width, linked = this.linked[source];
    hits.replaceChildren();
    if (!this.info || !width || !linked.length) {
      drawEventRail(graphic, [], [], 0);
      return;
    }
    const first = this.first, duration = this.last - first;
    const height = rail.clientHeight;
    const top = source === 'aeb' && this.linked.planning.length ? height - markerHeight : (height - markerHeight) / 2;
    const groups: { left: number; right: number; events: LinkedEndpoint[] }[] = [];
    const glyphs = new Map<string, Glyph>();
    function mark(x: number, kind: Glyph['kind']) { glyphs.set(x + '/' + kind, {x, kind}); }
    for (const event of linked) {
      const x = Math.round((this.info.cycles[event.target.index]!.t - first) / (duration || 1) * width);
      if (event.kind !== 'middle') mark(x, event.kind);
      const direction = levelDirection(event);
      if (direction) {
        // At a run end, the left-facing endpoint and the level triangle share one hit target.
        const center = event.kind === 'end' ? x + 4 : x;
        mark(center, direction);
      }
      const left = Math.max(-8, x - 10), right = Math.min(width + 8, x + 10);
      const group = groups.at(-1);
      if (group && left < group.right) {
        group.right = Math.max(group.right, right);
        group.events.push(event);
      } else groups.push({ left, right, events: [event] });
    }
    const targets = [];
    const buttons = document.createDocumentFragment();
    for (const group of groups) {
      const button = document.createElement('button'), first = group.events[0]!;
      button.type = 'button';
      button.style.left = group.left + 'px';
      button.style.width = (group.right - group.left) + 'px';
      const cycle = this.info.cycles[first.target.index]!;
      button.title = group.events.length > 1 ? t(ui.cluster, group.events.length)
        : [t(ui.name), segmentLabel(first.segment, first.kind), changeLabel(first) ?? first.level, t('控制序号 {0}', cycle.seq ?? '—'),
          relativeSeconds(cycle.logNs, this.info.originNs) + ' s'].filter(Boolean).join(' · ');
      button.setAttribute('aria-label', button.title);
      const activate = () => group.events.length > 1 ? this.openList(source, group.events) : this.jump(first.target.index);
      button.onclick = activate;
      targets.push({...group, activate, label:button.title});
      buttons.append(button);
    }
    hits.append(buttons);
    drawEventRail(graphic, [...glyphs.values()], targets, top);
  }

  refreshLanguage() {
    this.updateButtons();
    this.drawMarkers();
    if (this.dialog.open) this.showList();
  }

  private openList(source: TimelineSource, events: TimelineEndpoint[]) {
    this.listSource = source;
    this.listed = events;
    this.dialog.showModal();
    this.showList();
  }

  private showList() {
    const ui = eventUi[this.listSource], table = $('replanTable');
    const current = this.info?.timelineEvents[this.listSource].byCycle[this.current];
    const match = current ? this.listed.findIndex(e => currentRow(current, e)) : -1;
    this.firstShown = match < pageSize ? 0 : Math.min(match - Math.floor(pageSize / 2), this.listed.length - pageSize);
    this.afterShown = this.firstShown;
    $('replanRows').replaceChildren();
    $('replanTitle').textContent = t(ui.name);
    $('eventKindHeading').textContent = t(this.listSource === 'aeb' ? '时刻类型' : '端点');
    $('eventSeqHeading').textContent = t(ui.sequence);
    $('eventTimeHeading').textContent = t(ui.time);
    $('eventLevelHeading').hidden = this.listSource !== 'aeb';
    table.hidden = !this.listed.length;
    $('replanSummary').textContent = this.listed.length
      ? t('共 {0} 次命中，{1} 次可定位到控制周期。', this.listed.length, this.listed.filter(e => e.target).length)
      : t(ui.empty);
    this.addPage(false);
    table.scrollTop = 0;
    table.scrollLeft = 0;
    const row = $('replanRows').querySelector<HTMLElement>('tr[data-current-segment]');
    if (row) {
      const box = table.getBoundingClientRect();
      table.scrollTop += row.getBoundingClientRect().top - box.top - (table.clientHeight - row.offsetHeight) / 2;
      const badge = row.querySelector('.moment-badge')!;
      table.scrollLeft += Math.max(0, badge.getBoundingClientRect().right - box.left - table.clientWidth);
    }
  }

  private addPage(earlier: boolean) {
    if (!this.info) return;
    const start = earlier ? Math.max(0, this.firstShown - pageSize) : this.afterShown;
    const stop = earlier ? this.firstShown : Math.min(start + pageSize, this.listed.length);
    const rows = $('replanRows'), table = $('replanTable'), ui = eventUi[this.listSource];
    const current = this.info.timelineEvents[this.listSource].byCycle[this.current];
    const fragment = document.createDocumentFragment();
    for (const event of this.listed.slice(start, stop)) {
      const cycle = event.target && this.info.cycles[event.target.index], row = document.createElement('tr');
      const destination = text('td', t('无关联控制周期'));
      if (cycle) {
        const jump = text('button', cycle.seq === undefined ? t('周期 {0}', cycle.index + 1) : t('控制序号 {0}', cycle.seq));
        jump.onclick = () => { this.dialog.close(); this.jump(cycle.index); };
        destination.replaceChildren(jump);
      }
      const endpoint = text('td', segmentLabel(event.segment, event.kind));
      const selected = currentRow(current, event);
      if (selected) {
        row.dataset.currentSegment = 'true';
        if (selected === '当前') row.setAttribute('aria-current', 'true');
        endpoint.append(text('span', t(selected), 'moment-badge'));
      }
      const change = changeLabel(event);
      if (change) endpoint.append(text('span', change, 'moment-change'));
      const file = text('span', this.info.files[event.file]!.name, 'moment-file');
      file.title = file.textContent!;
      file.tabIndex = 0;
      const sourceCell = document.createElement('td');
      sourceCell.append(file);
      appendCells(row, sourceCell, endpoint, String(event.seq ?? '—'), relativeSeconds(event.logNs, this.info.originNs), cycle ? relativeSeconds(cycle.logNs, this.info.originNs) : '—', event.target ? t(event.target.mode === 'consumed' ? ui.consumed : ui.timeOnly) : '—');
      if (this.listSource === 'aeb') row.append(text('td', event.level ?? '—'));
      row.append(destination);
      fragment.append(row);
    }
    if (earlier) {
      const anchor = rows.firstElementChild, top = anchor?.getBoundingClientRect().top;
      rows.prepend(fragment);
      if (anchor && top !== undefined) table.scrollTop += anchor.getBoundingClientRect().top - top;
      this.firstShown = start;
    } else {
      rows.append(fragment);
      this.afterShown = stop;
    }
    $('earlierMoments').hidden = this.firstShown === 0;
    $('moreReplans').hidden = this.afterShown >= this.listed.length;
  }
}
