import {createTimeSlider, drawEventRail, drawFaultRail, type Glyph} from './controls';
import { TimelineMetaPopovers } from './meta-popovers';
import { keyboardButton } from '../logging/button-timing';
import type { AebLevel, DatasetInfo, LoadState, TimelineEndpoint, TimelineFrame, TimelineMoment, TimelineSource } from '../../../components/contracts/types';
import { nearestFrameIndex } from '../../common/timeline-frame';
import { message, t } from '../../../base/i18n/i18n';
import { showStatus } from '../appearance';
import { appendCells, $, text, inputById, dialogById, selectById, buttonById } from '../../../ui/ui';

const sources = ['aeb', 'planning'] as const;
const eventUi = {
  aeb: { button: 'listAeb', rail: 'aebRail', hits: 'aebHits', name: 'AEB 时刻', empty: '没有可确认的 AEB 时刻。',
    sequence: 'AEB 序号', time: 'AEB 录包时间（s）', cluster: '选择此处的 {0} 个 AEB 时刻', consumed: '实际消费的 AEB', timeOnly: '仅时间关联的 AEB' },
  planning: { button: 'listReplans', rail: 'replanRail', hits: 'replanHits', name: '重规划时刻', empty: '没有可确认的重规划时刻。',
    sequence: '规划序号', time: '规划录包时间（s）', cluster: '选择此处的 {0} 个重规划时刻', consumed: '实际消费的规划', timeOnly: '仅时间关联的规划' },
} as const;
const positions = { single: '单次', start: '段首', middle: '段中', end: '段尾' } as const;
const loadLabels = { loading: '数据加载中', ready: '数据加载完成', failed: '数据加载失败', cancelled: '数据加载已取消' } as const;
const sourceLabels: Record<string, string> = {control: '控制消息', localization: '定位消息', chassis: '底盘消息',
  planning: '规划消息', perception: '感知消息', prediction: '预测消息', aeb: 'AEB 消息',
  cilqr: 'CiLQR 调试消息', cilqrMetrics: 'CiLQR 指标', monitor: 'x86 监控消息', monitorArm: 'ARM 监控消息',
  system: '系统状态消息', monitorLog: '监控日志消息'};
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
  private readonly sources = selectById('timelineSignalSource');
  private frames: readonly TimelineFrame[] = [];
  private ids?: Map<string,number>;
  private numericOrder=false;
  private sequences?: Map<string,number | number[]>;
  private files?: Map<number,TimelineFrame[]>;
  private activeRole = 'control';
  private selectedControl = -1;
  private linked: Record<TimelineSource, LinkedEndpoint[]> = { aeb: [], planning: [] };
  private listSource: TimelineSource = 'planning';
  private listed: TimelineEndpoint[] = [];
  private firstShown = 0;
  private afterShown = 0;
  private current = -1;
  private dragFrame = 0;

  constructor(private jump: (index: number) => void, private jumpControl: (index: number) => void,
    changeSource: (role: string) => void) {
    this.sources.onchange = () => changeSource(this.sources.value);
    this.range.addEventListener('keydown', event => {
      if (!this.frames.length) return;
      const destinations: Record<string, number> = { ArrowLeft: this.current - 1, ArrowDown: this.current - 1,
        ArrowRight: this.current + 1, ArrowUp: this.current + 1, Home: 0, End: this.frames.length - 1 };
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
    if (!this.info || !this.frames.length || time <= this.first) return 0;
    if (time > this.last) return this.frames.length - 1;
    return nearestFrameIndex(this.frames, BigInt(this.info.originNs) + BigInt(Math.round(time * 1e9)));
  }

  indexNear(frame: TimelineFrame) {
    const exact = this.indexForMessage(frame.id);
    if (exact >= 0) return exact;
    if (!this.files) {
      this.files = new Map();
      for (const candidate of this.frames) {
        let stream = this.files.get(candidate.file);
        if (!stream) this.files.set(candidate.file,stream=[]);
        stream.push(candidate);
      }
    }
    const sameFile = this.files.get(frame.file);
    const time = BigInt(frame.logNs);
    if (!sameFile?.length) return nearestFrameIndex(this.frames,time);
    return this.indexForMessage(sameFile[nearestFrameIndex(sameFile,time)].id);
  }

  indexForMessage(id: string) {
    this.ids ??= new Map(this.frames.map((frame,i)=>[frame.id,i]));
    return this.ids.get(id) ?? -1;
  }

  locateSequence(sequence: string) {
    if (!sequence) return false;
    if (this.numericOrder) {
      const key=Number(sequence);
      if (!Number.isSafeInteger(key) || String(key)!==sequence) return false;
      let lo=0,hi=this.frames.length;
      while(lo<hi) {
        const mid=(lo+hi)>>>1;
        if ((this.frames[mid]!.seq as number)<key) lo=mid+1;
        else hi=mid;
      }
      if (this.frames[lo]?.seq!==key) return false;
      if (this.frames[lo+1]?.seq!==key) this.jump(lo);
      else {
        const hits=[lo];
        while(this.frames[++lo]?.seq===key) hits.push(lo);
        this.chooseFrame(hits);
      }
      return true;
    }
    if (!this.sequences) {
      this.sequences = new Map();
      this.frames.forEach(({seq},i)=>{
        if (seq === undefined) return;
        const key = String(seq), first = this.sequences!.get(key);
        if (Array.isArray(first)) first.push(i);
        else this.sequences!.set(key, first === undefined ? i : [first, i]);
      });
    }
    const match = this.sequences.get(sequence);
    if (match === undefined) return false;
    if (typeof match === 'number') this.jump(match);
    else this.chooseFrame(match);
    return true;
  }

  locateTime(time: number) {
    if (!this.count) return;
    // Re-entering the formatted microseconds must retain the selected nanosecond.
    const i = this.frame && time === Number(this.frame.t.toFixed(this.role === 'control' ? 6 : 9))
      ? this.index : this.indexAtTime(time);
    const ns = this.frames[i]!.logNs;
    let start = i, end = i;
    while (this.frames[start - 1]?.logNs === ns) --start;
    while (this.frames[end + 1]?.logNs === ns) ++end;
    if (start === end) this.jump(i);
    else this.chooseFrame(Array.from({length:end-start+1}, (_,n) => start+n));
  }

  private chooseFrame(indices: number[]) {
    const dialog = dialogById('frameChoices'), options = selectById('frameOptions');
    const frames = this.frames, current = this.frame;
    const rank = (f: TimelineFrame) => f.id === current?.id ? 0 : f.file !== current?.file ? 3 : f.channel === current.channel ? 1 : 2;
    const offset = (f: TimelineFrame) => {
      const d = BigInt(f.logNs) - BigInt(current?.logNs ?? 0);
      return d < 0n ? -d : d;
    };
    let best = frames[indices[0]!]!;
    options.replaceChildren(...indices.map(index => {
      const f = frames[index]!;
      if (rank(f) < rank(best) || (rank(f) === rank(best) && offset(f) < offset(best))) best = f;
      return new Option(['F' + (f.file+1), this.info!.files[f.file]?.name, this.frameTopic(f),
        '['+(f.channel ?? '—')+']', '#'+(f.seq ?? '—'), relativeSeconds(f.logNs,this.info!.originNs)+' s',
        (index+1)+' / '+frames.length].join(' · '),f.id);
    }));
    options.value = best.id;
    const accept = () => {
      if (frames !== this.frames || !dialog.open) return;
      const index = this.indexForMessage(options.value);
      dialog.close();
      if (index >= 0) this.jump(index);
    };
    $('confirmFrame').onclick = accept;
    $('cancelFrame').onclick = () => dialog.close();
    options.ondblclick = accept;
    options.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); accept(); } };
    dialog.onclose = () => {
      if (dialog.open) return;
      options.replaceChildren();
      options.ondblclick = options.onkeydown = $('confirmFrame').onclick = null;
    };
    dialog.showModal();
    options.focus();
  }

  get role() { return this.activeRole; }
  get index() { return this.current; }
  get count() { return this.frames.length; }
  get frame() { return this.frames[this.current]; }
  frameAt(index: number) { return this.frames[index]; }
  frameTopic(frame: TimelineFrame) {
    return frame.channel === undefined ? undefined : this.info?.channels.find(channel => channel.id === `${frame.file}:${frame.channel}`)?.topic;
  }

  private seek(time: number) {
    const index = this.indexAtTime(time);
    if (index !== this.current) this.jump(index);
    else if (this.frames[index]) this.showTime(this.frames[index].t);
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
    dialogById('frameChoices').close();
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
    for (const source of sources) {
      this.linked[source] = (info?.timelineEvents[source].endpoints ?? []).filter((e): e is LinkedEndpoint => !!e.target)
        .sort((a, b) => a.target.index - b.target.index);
    }
    this.listed = [];
    $('replanRows').replaceChildren();
    $('timelinePanel').hidden = !info;
    this.setFrames('control', info?.cycles ?? []);
    this.renderSources();
  }

  setFrames(role: string, frames: readonly TimelineFrame[]) {
    dialogById('frameChoices').close();
    this.activeRole = role;
    this.frames = frames;
    this.numericOrder=frames.every((frame,i)=>typeof frame.seq==='number' && Number.isSafeInteger(frame.seq) &&
      (!i || frame.seq >= (frames[i-1]!.seq as number)));
    this.ids = this.sequences = this.files = undefined;
    this.sources.value = role;
    this.sources.removeAttribute('aria-busy');
    $('timelineSourceStatus').hidden = true;
    for (const id of ['cycleControls', 'timelineTrack', 'cycleMeta']) $(id).hidden = !frames.length;
    this.select(-1, -1);
    const first = frames[0]?.t ?? 0, last = frames.at(-1)?.t ?? 0;
    this.first = first;
    this.last = last;
    this.sliderTime = NaN;
    this.showTime(first);
    $('startTime').textContent = first.toFixed(3) + ' s';
    $('endTime').textContent = last.toFixed(3) + ' s';
    this.drawMarkers();
    this.renderFrameLabels();
  }

  sourceStatus(role: string, status?: ReturnType<typeof message>) {
    this.sources.value = role;
    if (role === this.activeRole) this.sources.removeAttribute('aria-busy');
    else this.sources.setAttribute('aria-busy', 'true');
    $('timelineSourceStatus').hidden = !status;
    showStatus('timelineSourceStatus', status);
  }

  select(index: number, controlIndex: number) {
    this.cancelDrag();
    const changed = this.selectedControl !== controlIndex;
    this.current = index;
    this.selectedControl = controlIndex;
    this.updateButtons();
    if (changed && this.dialog.open) this.showList();
  }

  syncInputs() {
    const frame = this.frame;
    if (!frame) return;
    this.showTime(frame.t);
    inputById('timeInput').value = frame.t.toFixed(this.role === 'control' ? 6 : 9);
    inputById('seqInput').value = String(frame.seq ?? '');
    buttonById('prev').disabled = this.index === 0;
    buttonById('next').disabled = this.index === this.count - 1;
  }

  private renderSources() {
    const value = this.sources.getAttribute('aria-busy') ? this.sources.value : this.role;
    const choices = this.info?.timelineSources ?? [];
    this.sources.replaceChildren(...choices.map(({role}) => new Option(Object.hasOwn(sourceLabels, role) ? t(sourceLabels[role]!) : role, role)));
    if (choices.some(choice => choice.role === value)) this.sources.value = value;
    else this.sources.selectedIndex = -1;
    $('timelineSourceField').hidden = !choices.length;
  }

  private renderFrameLabels() {
    const control = this.role === 'control';
    $('timelineSequenceLabel').textContent = t(control ? '控制序号' : '来源序号');
    $('prev').title = t(control ? '上一周期' : '上一帧');
    $('next').title = t(control ? '下一周期' : '下一帧');
  }

  private updateButtons() {
    for (const source of sources) {
      const ui = eventUi[source], button = $(ui.button);
      const moment = this.info?.timelineEvents[source].byCycle[this.selectedControl];
      button.classList.toggle('current-event', !!moment);
      button.textContent = [t(ui.name), moment && segmentLabel(moment.segment, moment.position),
        moment && (changeLabel(moment) ?? moment.level)].filter(Boolean).join(' · ');
    }
  }

  private drawMarkers() {
    const host = $('events');
    if (host.clientWidth) {
      const pixels = new Map<number, boolean>();
      for (const cycle of this.info?.cycles ?? []) {
        if (!cycle.hasFault && !cycle.hasBlockingFault) continue;
        if (!this.frames.length || cycle.t < this.first || cycle.t > this.last) continue;
        const x = Math.round((cycle.t - this.first) / (this.last - this.first || 1) * (host.clientWidth - 2));
        pixels.set(x, Boolean(pixels.get(x) || cycle.hasBlockingFault));
      }
      drawFaultRail(host, pixels);
    }
    for (const source of sources) this.drawRail(source);
  }

  private drawRail(source: TimelineSource) {
    const ui = eventUi[source], rail = $(ui.rail), hits = $(ui.hits), graphic = rail.querySelector<HTMLElement>('[data-event-graphic]')!;
    const linked = this.linked[source].filter(event => {
      const cycle = this.info?.cycles[event.target.index];
      return cycle && cycle.t >= this.first && cycle.t <= this.last;
    });
    rail.hidden = !this.frames.length || !linked.length;
    const width = rail.getBoundingClientRect().width;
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
      const activate = () => group.events.length > 1 ? this.openList(source, group.events) : this.jumpControl(first.target.index);
      button.onclick = activate;
      targets.push({...group, activate, label:button.title});
      buttons.append(button);
    }
    hits.append(buttons);
    drawEventRail(graphic, [...glyphs.values()], targets, top);
  }

  refreshLanguage() {
    this.renderSources();
    this.renderFrameLabels();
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
    const current = this.info?.timelineEvents[this.listSource].byCycle[this.selectedControl];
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
        jump.onclick = () => { this.dialog.close(); this.jumpControl(cycle.index); };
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
