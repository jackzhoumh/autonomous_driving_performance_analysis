import { Button, Progress, Select, Table } from 'antd';
import { createRoot } from 'react-dom/client';
import { currentLanguage, errorNotice, message, t, translate, type UiMessage } from '../../../../base/i18n/i18n';
import { faultDescription, faultName, sourceNames } from '../../../../components/analysis/faults/faults';
import {
  controlBlockingId, faultHistoryPageSize, type FaultHistoryEvent, type FaultHistoryItem, type FaultHistoryMode,
  type FaultHistoryPage, type FaultHistoryQuery, type FaultHistorySummary, type FaultMoment,
} from '../../../../components/analysis/faults/fault-history';
import type { DatasetInfo, TimelineFrame } from '../../../../components/contracts/types';
import { AntProvider } from '../../../../ui/ant-provider';
import { $ } from '../../../../ui/ui';
import { trackButtonWork } from '../../logging/button-timing';

const labels = {
  fault: '故障触发', 'fault-blocking': '所选故障阻断', 'control-blocking': '控制整周期阻断', log: '监控日志上报',
} as const;
type Mode = keyof typeof labels;
type Endpoint = 'start' | 'release';
interface Ports {
  scan(progress: (copy: UiMessage, fraction: number) => void): Promise<FaultHistorySummary>;
  page(query: FaultHistoryQuery): Promise<FaultHistoryPage>;
  cancel(): void;
  cursor(): TimelineFrame | undefined;
  jump(moment: FaultMoment): Promise<boolean>;
}
interface Selection { ordinal: number; endpoint: Endpoint; moment: FaultMoment; }

const stateFrame = (ns: bigint) => (ns / 1000000000n) + '.' + String(ns % 1000000000n).padStart(9, '0') + ' s';
const sourceName = (role: string) => sourceNames[role] ?? role;

function faultLabel(item: FaultHistoryItem) {
  const name = faultName(item.row), technical = item.code ?? item.row.slotId ?? item.row.name;
  return [name, technical !== name ? technical : undefined, t(sourceName(item.row.source))].filter(Boolean).join(' · ');
}

function searchText(item: FaultHistoryItem) {
  const { row } = item;
  return [faultLabel(item), faultName(row, 'en'), faultName(row, 'zh-CN'), row.name, row.slotId, row.component,
    faultDescription(row, 'en'), faultDescription(row, 'zh-CN'), item.code, ...item.paths, ...item.bits,
    sourceName(row.source), translate(sourceName(row.source), 'en')].join(' ').toLowerCase();
}

function evidenceText(value: unknown) {
  if (value == null) return t('未记录');
  if (typeof value !== 'object') return String(value);
  return JSON.stringify(value, (_, entry) => typeof entry === 'bigint' ? String(entry) : entry);
}

export class FaultHistoryPanel {
  private readonly panel = $('faultHistoryPanel') as HTMLDetailsElement;
  private readonly host = $('faultHistoryContent');
  private readonly root = createRoot(this.host);
  private dataset?: DatasetInfo;
  private summary?: FaultHistorySummary;
  private mode: Mode = 'fault';
  private file?: number;
  private faultId?: string;
  private logId?: string;
  private page?: FaultHistoryPage;
  private selected?: Selection;
  private scanVersion = 0;
  private queryVersion = 0;
  private jumpVersion = 0;
  private scanning = false;
  private reading = false;
  private scanStatus?: UiMessage;
  private actionStatus?: UiMessage;
  private fraction = 0;

  constructor(private readonly ports: Ports) {
    this.panel.ontoggle = () => this.activate();
  }

  setDataset(dataset?: DatasetInfo) {
    if (this.dataset === dataset && this.summary) return;
    this.reset();
    this.dataset = dataset;
    this.file = undefined;
    this.faultId = this.logId = undefined;
    this.activate();
  }

  suspend() {
    if (this.scanning) this.ports.cancel();
    this.reset();
    this.render();
  }

  private reset() {
    this.scanVersion++;
    this.clearPage();
    this.summary = undefined;
    this.scanning = false;
    this.scanStatus = undefined;
  }

  activate() {
    if (this.panel.open && !$('faultsPage').hidden && this.dataset && !this.summary && !this.scanStatus && !this.scanning &&
      window.centuryAccess.allowed('page')) void trackButtonWork(this.scan());
    else this.render();
  }

  refreshLanguage() { if (this.panel.open) this.render(); }

  private async scan() {
    if (!this.dataset || this.scanning || !window.centuryAccess.allowed('page')) return;
    const version = ++this.scanVersion;
    this.scanning = true;
    this.scanStatus = message('正在准备全包统计…');
    this.fraction = 0;
    this.render();
    try {
      const summary = await this.ports.scan((copy, fraction) => {
        if (version !== this.scanVersion) return;
        this.scanStatus = copy;
        this.fraction = fraction;
        this.render();
      });
      if (version !== this.scanVersion || !window.centuryAccess.allowed('page')) return;
      this.summary = summary;
      this.scanStatus = undefined;
      if (this.item) await this.readPage(0);
    } catch (reason) {
      if (version !== this.scanVersion) return;
      const notice = errorNotice(reason);
      this.scanStatus = notice.key === '全包统计已取消' ? notice :
        { ...message('全包统计失败 · {0}', notice), detail: notice.detail };
    } finally {
      if (version === this.scanVersion) {
        this.scanning = false;
        this.render();
      }
    }
  }

  private cancel() {
    this.scanVersion++;
    this.ports.cancel();
    this.scanning = false;
    this.scanStatus = message('全包统计已取消');
    this.render();
  }

  private get modeKey(): FaultHistoryMode {
    return this.mode === 'fault' || this.mode === 'log' ? this.mode : 'blocking';
  }

  private get item() {
    const id = this.mode === 'control-blocking' ? controlBlockingId : this.mode === 'log' ? this.logId : this.faultId;
    return this.summary?.items.find(item => item.id === id);
  }

  private get counts() {
    const item = this.item;
    return this.file === undefined ? item?.counts : item?.files.find(file => file.file === this.file)?.counts;
  }

  private get total() {
    const counts = this.counts;
    return (this.modeKey === 'log' ? counts?.logs : counts?.[this.modeKey].runs) ?? 0;
  }

  private clearPage() {
    this.queryVersion++;
    this.jumpVersion++;
    this.reading = false;
    this.page = this.selected = undefined;
    this.actionStatus = undefined;
  }

  private changeSelection() {
    this.clearPage();
    this.render();
    if (this.item) void trackButtonWork(this.readPage(0));
  }

  private async readPage(offset: number, ordinal?: number, seek?: FaultHistoryQuery['seek']) {
    const item = this.item;
    if (!item || !this.total) return;
    const version = ++this.queryVersion;
    this.reading = true;
    this.actionStatus = undefined;
    this.render();
    try {
      const page = await this.ports.page({ id: item.id, file: this.file, mode: this.modeKey, offset, seek });
      if (version !== this.queryVersion || !window.centuryAccess.allowed('page')) return;
      this.page = page;
      const target = seek ? page.target : ordinal;
      if (target !== undefined) await this.jump(target, 'start');
      else if (seek) this.actionStatus = message(seek.direction > 0 ? '后面没有统计时刻' : '前面没有统计时刻');
    } catch (reason) {
      if (version === this.queryVersion) this.actionStatus = errorNotice(reason);
    } finally {
      if (version === this.queryVersion) {
        this.reading = false;
        this.render();
      }
    }
  }

  private async jump(ordinal: number, endpoint: Endpoint) {
    const event = this.page?.events[ordinal - this.page.offset];
    const moment = event?.[endpoint];
    if (!moment) return;
    const version = ++this.jumpVersion;
    this.actionStatus = undefined;
    try {
      if (!await this.ports.jump(moment) || version !== this.jumpVersion) return;
      this.selected = { ordinal, endpoint, moment };
    } catch (reason) {
      if (version === this.jumpVersion) this.actionStatus = errorNotice(reason);
    }
    this.render();
  }

  private step(direction: -1 | 1) {
    const cursor = this.ports.cursor();
    if (cursor && this.selected?.moment.frame.id !== cursor.id)
      return this.readPage(this.page?.offset ?? 0, undefined, { logNs: cursor.logNs, direction });
    const ordinal = (this.selected?.ordinal ?? (direction > 0 ? -1 : this.total)) + direction;
    if (ordinal < 0 || ordinal >= this.total) {
      this.actionStatus = message(direction > 0 ? '后面没有统计时刻' : '前面没有统计时刻');
      this.render();
      return Promise.resolve();
    }
    if (this.page?.events[ordinal - this.page.offset]) return this.jump(ordinal, 'start');
    return this.readPage(ordinal, ordinal);
  }

  private fileLabel(file: number) {
    return 'F' + (file + 1) + ' · ' + (this.dataset?.files[file]?.name ?? '');
  }

  private time(frame: TimelineFrame) {
    return stateFrame(BigInt(frame.logNs) - BigInt(this.dataset!.originNs));
  }

  private evidence(moment: FaultMoment) {
    const { frame, evidence, topic } = moment;
    return <>
      <div>{[this.fileLabel(frame.file), topic, this.time(frame), frame.seq !== undefined && t('来源序号 {0}', frame.seq)].filter(Boolean).join(' · ')}</div>
      <div><code>{evidence.path}{evidence.bit === undefined ? '' : ' · bit ' + evidence.bit}</code> <code>{evidenceText(evidence.value)}</code></div>
      {evidence.conflict && evidence.conflict.path !== evidence.path &&
        <div><code>{evidence.conflict.path}</code> <code>{evidenceText(evidence.conflict.value)}</code></div>}
      {evidence.episode && <div>{[evidence.episode.reasons, evidence.episode.detail,
        t('来源自报累计次数 {0}', evidence.episode.count)].filter(Boolean).join(' · ')}</div>}
    </>;
  }

  private controls() {
    const isLog = this.mode === 'log';
    const mode = this.modeKey;
    const options = this.summary!.items.filter(item => item.kind === (isLog ? 'log' : 'fault')).map(item => {
      const counts = this.file === undefined ? item.counts : item.files.find(file => file.file === this.file)?.counts;
      const channel = item.unmappedChannel;
      const topic = channel && this.dataset?.channels.find(value => value.id === channel.file + ':' + channel.channel)?.topic;
      const origin = channel && [this.fileLabel(channel.file), topic].filter(Boolean).join(' · ');
      return { value: item.id, label: [faultLabel(item), origin].filter(Boolean).join(' · '),
        keywords: [searchText(item), origin?.toLowerCase()].filter(Boolean).join(' '),
        count: (mode === 'log' ? counts?.logs : counts?.[mode].runs) ?? 0 };
    }).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, currentLanguage()));
    return <div className="fault-history-controls" data-help="fault-history-selection">
      <label>{t('统计类型')} <Select virtual={false} aria-label={t('统计类型')} value={this.mode}
        options={Object.entries(labels).map(([value, label]) => ({ value: value as Mode, label: t(label) }))}
        onChange={mode => { this.mode = mode; this.changeSelection(); }}/></label>
      <label>{t('来源文件')} <Select virtual={false} aria-label={t('统计文件')} value={this.file ?? -1}
        options={[{ value: -1, label: t('全部文件') }, ...(this.dataset?.files ?? []).map((_, file) => ({ value: file, label: this.fileLabel(file) }))]}
        onChange={file => { this.file = file < 0 ? undefined : file; this.changeSelection(); }}/></label>
      {this.mode !== 'control-blocking' && <label>{t(isLog ? '选择日志' : '选择故障')}
        <Select aria-label={t(isLog ? '选择日志' : '选择故障')} value={isLog ? this.logId : this.faultId}
          placeholder={t(isLog ? '搜索组件或日志文本' : '搜索名称、故障码、字段或位号')}
          showSearch={{ filterOption: (query, option) => query.trim().toLowerCase().split(/\s+/).every(word => option?.keywords.includes(word)) }}
          allowClear options={options} onChange={id => {
            if (isLog) this.logId = id;
            else this.faultId = id;
            this.changeSelection();
          }}/>
      </label>}
    </div>;
  }

  private metrics() {
    const counts = this.counts, mode = this.modeKey;
    if (!this.item && this.mode !== 'control-blocking') return null;
    if (mode === 'log') return <p role="status">{t('日志上报 {0} 次', counts?.logs ?? 0)}</p>;
    const values = counts?.[mode], blocking = mode === 'blocking' ? counts?.blocking : undefined;
    const known = !!values && values.active + values.clear > 0;
    return <>
      <dl className="fault-history-metrics" aria-label={t(labels[this.mode])} aria-live="polite">
        {([
          [mode === 'fault' ? '触发次数' : '阻断段数', known ? values.runs : t('无法判定')],
          [mode === 'fault' ? '异常帧数' : '阻断帧数', values?.active ?? 0],
          ...(mode === 'blocking' ? [['非阻断帧数', values?.clear ?? 0], ['未知帧数', values?.unknown ?? 0],
            ['累计可确认阻断时长', known ? stateFrame(BigInt(blocking!.durationNs)) : '—']] : []),
        ] as [string, number | string][]).map(([label, value]) =>
          <div key={label}><dt>{t(label)}</dt><dd>{typeof value === 'number' ? value.toLocaleString() : value}</dd></div>)}
      </dl>
      {blocking?.firstConflict && <details className="fault-history-evidence">
        <summary>{t('冲突 {0} 帧 · 查看首个冲突的录包证据', blocking.conflicts)}</summary>
        {this.evidence(blocking.firstConflict)}
      </details>}
    </>;
  }

  private endpoint(event: FaultHistoryEvent, endpoint: Endpoint, ordinal: number) {
    const moment = event[endpoint], mode = this.modeKey;
    if (!moment) return <span className="muted">{t('未观测到解除')}</span>;
    const label = endpoint === 'release' ? '解除阻断 {0}' : mode === 'blocking' ? '进入阻断 {0}' :
      mode === 'log' ? '上报 {0}' : '触发 {0}';
    const selected = this.selected?.ordinal === ordinal && this.selected.endpoint === endpoint;
    return <div>
      <Button size="small" type={selected ? 'primary' : 'default'} aria-current={selected ? 'true' : undefined}
        data-help="fault-history-jump" onClick={() => void trackButtonWork(this.jump(ordinal, endpoint))}>
        {t(label, this.time(moment.frame))}
      </Button>
      {moment.frame.seq !== undefined && <small>{t('来源序号 {0}', moment.frame.seq)}</small>}
    </div>;
  }

  private events() {
    const page = this.page, blocking = this.modeKey === 'blocking';
    const offset = page?.offset ?? 0, count = page?.events.length ?? 0;
    if (!this.total) return null;
    return <>
      <div className="fault-history-actions" data-help="fault-history-jump">
        <Button disabled={this.reading} onClick={() => void trackButtonWork(this.step(-1))}>{t('上一次')}</Button>
        <Button disabled={this.reading} onClick={() => void trackButtonWork(this.step(1))}>{t('下一次')}</Button>
      </div>
      <div className="table-scroll fault-history-events" aria-busy={this.reading}>
        <Table size="small" pagination={false} rowKey="ordinal" loading={this.reading}
          dataSource={page?.events.map((event, i) => ({ event, ordinal: offset + i })) ?? []}
          columns={[
            { key: 'source', title: t('来源'), render: (_, { event }) =>
              <>{this.fileLabel(event.start.frame.file)}<small>{event.start.topic}</small></> },
            { key: 'times', title: t('录包时刻'), render: (_, { event, ordinal }) => <>
              {this.endpoint(event, 'start', ordinal)}
              {blocking && this.endpoint(event, 'release', ordinal)}
            </> },
            { key: 'evidence', title: t('证据'), render: (_, { event }) => <>
              {this.modeKey !== 'log' && t(blocking ? '{0} 帧阻断' : '{0} 帧异常', event.frames)}
              {blocking && <small>{stateFrame(BigInt(event.durationNs))}</small>}
              {event.alreadyActive && <small>{t(blocking ? '首次观测时已阻断' : '首次观测时已异常')}</small>}
              {event.gap && <small>{t('有缺测')}</small>}
              {this.modeKey === 'log' && <code>{event.start.evidence.path}</code>}
            </> },
          ]}/>
      </div>
      <div className="fault-history-actions" data-help="fault-history-jump">
        <Button size="small" disabled={this.reading || offset === 0}
          onClick={() => void trackButtonWork(this.readPage(offset - faultHistoryPageSize))}>{t('上一页')}</Button>
        <span>{t('第 {0}～{1} 项，共 {2} 项', count ? offset + 1 : 0, offset + count, this.total)}</span>
        <Button size="small" disabled={this.reading || offset + count >= this.total}
          onClick={() => void trackButtonWork(this.readPage(offset + faultHistoryPageSize))}>{t('下一页')}</Button>
      </div>
    </>;
  }

  private render() {
    this.root.render(<AntProvider container={this.host}>
      {!this.dataset && <p className="muted">{t('打开录包后可统计故障和阻断。')}</p>}
      {this.scanStatus && <p role="status" title={this.scanStatus.detail}>{translate(this.scanStatus)}</p>}
      {this.scanning && <div className="fault-history-actions" data-help="fault-history">
        <Progress percent={Math.floor(this.fraction * 100)} size="small" aria-label={t('扫描进度')}/>
        <Button onClick={() => this.cancel()}>{t('取消统计')}</Button>
      </div>}
      {!this.scanning && this.scanStatus && <Button onClick={() => void trackButtonWork(this.scan())}>{t('重试')}</Button>}
      {this.summary && <>
        {!!this.summary.unreadable && <p className="muted">{t('{0} 条来源消息无法解码，已按缺测处理。', this.summary.unreadable)}</p>}
        {this.controls()}
        {this.metrics()}
        {this.events()}
        {this.actionStatus && <p role="status" title={this.actionStatus.detail}>{translate(this.actionStatus)}</p>}
        {this.selected && <div className="fault-history-evidence" role="region" aria-label={t('所选时刻的录包证据')}>
          {this.evidence(this.selected.moment)}
        </div>}
      </>}
    </AntProvider>);
  }
}
