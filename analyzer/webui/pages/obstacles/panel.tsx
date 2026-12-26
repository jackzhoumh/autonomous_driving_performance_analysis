import {Button, Checkbox, Form, Input, InputNumber, Progress, Select, Space, Table} from 'antd';
import {createRoot, type Root} from 'react-dom/client';
import {useEffect, useState, type ReactNode} from 'react';
import {errorNotice, message, t, translate, type UiMessage} from '../../../../base/i18n/i18n';
import {
  alignedFrame,
  inspectionSettings,
  packageSeconds,
  parameterNames,
  ruleKeys,
  ruleNames,
  type Catalog,
  type Clock,
  type FrameRef,
  type InspectionEvent,
  type InspectionResult,
  type InspectionSettings,
  type Parameter,
  type Scene,
  type Target,
} from '../../../../components/analysis/obstacles/model';
import type {CycleMeta, DatasetInfo, LoadState, TimelineFrame} from '../../../../components/contracts/types';
import {accessOperation} from '../../../../components/security/access';
import {download} from '../../../../components/security/download';
import {AntProvider} from '../../../../ui/ant-provider';
import {$} from '../../../../ui/ui';
import {trackButtonWork} from '../../logging/button-timing';
import {coverageText, frameText, markdown, zipReport, type Figure} from './report';
import {SceneChart} from './scene-chart';

interface Ports {
  catalog(): Promise<Catalog>;
  scene(id: string, s: InspectionSettings, event?: InspectionEvent): Promise<Scene>;
  check(s: InspectionSettings, progress: (fraction: number) => void): Promise<InspectionResult>;
  cancel(): void;
  defaults(): InspectionSettings | undefined;
  save(s: InspectionSettings): void;
  cycle(): CycleMeta | undefined;
  cursor(): TimelineFrame | undefined;
  coordinate(): 'map' | 'ego';
  load(state: LoadState): void;
}
function FrameJump({frame, max, jump}: {frame?: FrameRef; max: number; jump: (n: number) => void}) {
  const [number, setNumber] = useState<number | null>(frame?.index ?? null);
  useEffect(() => setNumber(frame?.index ?? null), [frame?.id]);
  const go = () => {
    if (number !== null && Number.isInteger(number) && number >= 1 && number <= max) jump(number);
  };
  return (
    <Space.Compact>
      <InputNumber
        aria-label={t('原包感知帧号')}
        min={1}
        max={max}
        value={number}
        onChange={setNumber}
        onPressEnter={go}
      />
      <Button onClick={go}>{t('跳转到帧')}</Button>
    </Space.Compact>
  );
}
const unitValue = (n: number | undefined) =>
  n === undefined ? '—' : Number.isFinite(n) ? String(Number(n.toFixed(6))) : String(n);
type EventRow = {first: InspectionEvent; hits: InspectionEvent[]};
export function groupEvents(events: InspectionEvent[], merge: boolean): EventRow[] {
  const rows: EventRow[] = [],
    previous = new Map<string, EventRow>();
  for (const event of events) {
    const key = JSON.stringify([
      event.frame.fileId,
      event.continuity,
      event.rule,
      event.subtype,
      event.ids,
    ]);
    const last = event.ambiguousId ? undefined : previous.get(key);
    if (merge && event.ids.length && last && last.hits.at(-1)!.frame.index + 1 === event.frame.index)
      last.hits.push(event);
    else {
      const row = {first: event, hits: [event]};
      rows.push(row);
      if (event.ambiguousId) previous.delete(key);
      else previous.set(key, row);
    }
  }
  return rows;
}

export class ObstaclePanel {
  private dataset?: DatasetInfo;
  private active = false;
  private suspended = false;
  private catalog?: Catalog;
  private catalogPending = false;
  private frame?: FrameRef;
  private scene?: Scene;
  private currentEvent?: InspectionEvent;
  private ordinal?: number;
  private cycleId?: string;
  private clock: Clock = 'record';
  private following = true;
  private onlyInside = false;
  private draft = inspectionSettings();
  private applied = inspectionSettings();
  private result?: InspectionResult;
  private checkState: LoadState = 'ready';
  private frameState: LoadState = 'ready';
  private started = false;
  private progress = 0;
  private notice?: UiMessage;
  private selectionNote?: UiMessage;
  private datasetVersion = 0;
  private sceneVersion = 0;
  private checkVersion = 0;
  private figures: Figure[] = [];
  private exports = new AbortController();
  private rules: string[] = [];
  private fileFilter?: number;
  private idFilter = '';
  private merged = false;
  private readonly roots = new Map<string, Root>();
  private chart?: SceneChart;
  constructor(private readonly ports: Ports) {}
  private mount(id: string, children: ReactNode) {
    let root = this.roots.get(id);
    if (!root) {
      root = createRoot($(id));
      this.roots.set(id, root);
    }
    root.render(<AntProvider container={$('obstaclesPage')}>{children}</AntProvider>);
  }
  private status() {
    this.ports.load(
      this.frameState === 'failed' || this.checkState === 'failed'
        ? 'failed'
        : this.catalogPending || this.frameState === 'loading' || this.checkState === 'loading'
          ? 'loading'
          : this.checkState,
    );
  }
  private valid(version: number) {
    return this.datasetVersion === version && !this.suspended && window.centuryAccess.allowed('page');
  }
  setDataset(data?: DatasetInfo) {
    this.datasetVersion++;
    this.sceneVersion++;
    this.checkVersion++;
    this.ports.cancel();
    this.exports.abort();
    this.exports = new AbortController();
    this.dataset = data;
    this.catalog = undefined;
    this.catalogPending = false;
    this.result = undefined;
    this.started = false;
    this.frame = undefined;
    this.scene = undefined;
    this.ordinal = undefined;
    this.currentEvent = undefined;
    this.cycleId = undefined;
    this.applied = inspectionSettings(this.ports.defaults());
    this.draft = structuredClone(this.applied);
    this.checkState = this.frameState = 'ready';
    this.progress = 0;
    this.notice = this.selectionNote = undefined;
    this.figures = [];
    this.rules = [];
    this.fileFilter = undefined;
    this.idFilter = '';
    if (this.active) {
      this.render();
      void this.ensure();
    } else if (this.chart) this.draw(true);
  }
  setActive(value: boolean) {
    const entering = value && !this.active;
    this.active = value;
    if (!value) return;
    if (entering && this.catalog) this.cycleChanged();
    this.render();
    void this.ensure();
  }
  lock() {
    this.suspended = true;
    this.datasetVersion++;
    this.sceneVersion++;
    this.checkVersion++;
    this.ports.cancel();
    if (this.checkState === 'loading') {
      this.started = false;
      this.checkState = 'cancelled';
    }
    this.catalogPending = false;
    this.exports.abort();
    this.exports = new AbortController();
  }
  unlock() {
    this.suspended = false;
    if (!this.active) return;
    if (this.frame) void this.select(this.frame, this.currentEvent);
    void this.ensure();
  }
  cycleChanged() {
    if (this.active && this.catalog && (this.ports.cursor() ?? this.ports.cycle())?.id !== this.cycleId) this.follow();
  }
  private async ensure() {
    if (!this.dataset || !this.active || this.suspended || this.catalogPending) return;
    const version = this.datasetVersion;
    if (!this.catalog) {
      this.catalogPending = true;
      this.status();
      try {
        const catalog = await this.ports.catalog();
        if (!this.valid(version)) return;
        this.catalog = catalog;
        this.catalogPending = false;
        this.follow();
      } catch (err) {
        if (this.valid(version)) {
          this.catalogPending = false;
          this.frameState = 'failed';
          this.notice = errorNotice(err);
          this.render();
          this.status();
        }
        return;
      }
    }
    if (!this.started && this.valid(version)) void this.check(this.applied);
  }
  private follow() {
    if (!this.catalog) return;
    const cursor = this.ports.cursor(), cycle = this.ports.cycle();
    const anchor = cursor ?? cycle;
    this.cycleId = anchor?.id;
    this.following = true;
    const {frame, ambiguous} = alignedFrame(this.catalog, this.applied, anchor, cursor ? 'record' : this.clock);
    if (cursor && !frame) {
      const manual = this.catalog.frames.find(candidate => candidate.fileId === cursor.file);
      if (manual) {
        this.following = false;
        this.selectionNote = message('{0} · {1}', message('当前时刻没有可关联的感知帧'), message('按原包感知帧浏览'));
        void this.select(manual);
        return;
      }
    }
    this.selectionNote = frame
      ? cursor ? message('主时间轴来源帧 {0} 的录包时间', String(cursor.seq ?? cursor.id)) : cycle
        ? message('控制周期 {0} 的时间上下文', String(cycle.seq ?? cycle.id))
        : message('按原包感知帧浏览')
      : message(ambiguous ? '感知采样时刻冲突，可按原包翻帧' : '当前时刻没有可关联的感知帧');
    if (cursor && frame && this.selectionNote) {
      const diff = Number(BigInt(cursor.logNs) - BigInt(frame.ns)) / 1e9;
      this.selectionNote = message('{0} · {1} {2} · 时间差 {3} s', this.selectionNote,
        message('录制时间 (ns)'), cursor.logNs, diff.toFixed(9));
    } else if (cycle && frame && this.selectionNote) {
      const recording = this.clock === 'record';
      const basis = recording
        ? '录制时间 (ns)'
        : this.catalog.headerClockCycles?.has(cycle.id)
          ? '控制消息头时间 (s)'
          : '控制求解时刻 (s)';
      const diff = recording
        ? Number(BigInt(cycle.logNs) - BigInt(frame.ns)) / 1e9
        : cycle.solve! - frame.t!;
      this.selectionNote = message(
        '{0} · {1} {2} · 时间差 {3} s',
        this.selectionNote,
        message(basis),
        String(recording ? cycle.logNs : cycle.solve),
        diff.toFixed(9),
      );
    }
    void this.select(frame);
  }
  private browse(frame?: FrameRef, event?: InspectionEvent) {
    this.following = false;
    this.selectionNote = message('按原包感知帧浏览');
    void this.select(frame, event);
  }
  private async select(frame?: FrameRef, event?: InspectionEvent) {
    const version = ++this.sceneVersion,
      dataset = this.datasetVersion;
    this.frame = frame;
    this.currentEvent = event;
    this.ordinal = undefined;
    if (!frame) this.scene = undefined;
    this.frameState = frame ? 'loading' : 'ready';
    this.status();
    if (this.active) {
      this.frames();
      if (!frame) {
        this.targets();
        this.draw(true);
      }
      this.results();
      this.report();
    }
    if (!frame) return;
    try {
      const scene = await this.ports.scene(frame.id, this.applied, event);
      if (version !== this.sceneVersion || !this.valid(dataset)) return;
      this.scene = scene;
      this.frameState = 'ready';
    } catch (err) {
      if (version !== this.sceneVersion || !this.valid(dataset)) return;
      this.scene = undefined;
      this.frameState = 'failed';
      this.notice = errorNotice(err);
    }
    if (this.active) {
      this.frames();
      this.targets();
      this.draw(true);
      if (this.currentEvent) this.results();
      this.report();
    }
    this.status();
  }
  private async check(settings: InspectionSettings) {
    if (!this.catalog || this.suspended) return;
    const version = ++this.checkVersion,
      dataset = this.datasetVersion;
    this.started = true;
    this.applied = structuredClone(settings);
    this.result = undefined;
    this.figures = [];
    this.exports.abort();
    this.exports = new AbortController();
    this.checkState = 'loading';
    this.progress = 0;
    this.notice = undefined;
    this.status();
    if (this.active) {
      this.parameters();
      this.results();
      this.report();
    }
    try {
      const result = await this.ports.check(this.applied, (fraction) => {
        if (version !== this.checkVersion || !this.valid(dataset)) return;
        this.progress = fraction;
        if (this.active) this.report();
      });
      if (version !== this.checkVersion || !this.valid(dataset)) return;
      this.result = result;
      this.checkState = 'ready';
    } catch (err) {
      if (version !== this.checkVersion || !this.valid(dataset)) return;
      this.checkState = 'failed';
      this.notice = errorNotice(err);
    }
    if (this.active) {
      this.parameters();
      this.results();
      this.report();
    }
    this.status();
  }
  private apply(save = false) {
    try {
      const settings = inspectionSettings(this.draft);
      if (save) {
        this.ports.save(settings);
        return;
      }
      this.applied = settings;
      if (this.currentEvent) this.currentEvent = undefined;
      if (this.following) this.follow();
      else if (this.frame) void this.select(this.frame);
      void this.check(settings);
    } catch (err) {
      this.notice = errorNotice(err);
      this.report();
    }
  }
  saved() {
    this.notice = message('已保存障碍物检查默认参数');
    this.report();
  }
  private cancel() {
    this.checkVersion++;
    this.ports.cancel();
    this.checkState = 'cancelled';
    this.status();
    this.parameters();
    this.report();
  }
  private fileFrames() {
    const id = this.frame?.fileId ?? this.catalog?.frames[0]?.fileId;
    return this.catalog?.frames.filter((f) => f.fileId === id) ?? [];
  }
  private frames() {
    const f = this.frame,
      files = this.fileFrames(),
      index = f ? f.index - 1 : -1,
      dataset = this.dataset;
    this.mount(
      'obstacleFrames',
      <>
        <Space wrap>
          <Select
            virtual={false}
            aria-label={t('主轴对时')}
            value={this.clock}
            style={{minWidth: 148}}
            options={[
              {value: 'record', label: t('按录包时间')},
              {value: 'sample', label: t('按采样时间')},
            ]}
            onChange={(value) => {
              this.clock = value;
              this.follow();
            }}
          />
          <Button disabled={!(this.ports.cursor() ?? this.ports.cycle())} onClick={() => this.follow()}>
            {t('返回主轴周期')}
          </Button>
          <Select
            virtual={false}
            aria-label={t('原包')}
            placeholder={t('原包')}
            value={f?.fileId}
            popupMatchSelectWidth={false}
            style={{minWidth: 180, maxWidth: 330}}
            options={this.catalog?.files.map((x) => ({
              value: x.fileId,
              label: x.name,
              disabled: !this.catalog!.frames.some((v) => v.fileId === x.fileId),
            }))}
            onChange={(id) => this.browse(this.catalog?.frames.find((v) => v.fileId === id))}
          />
          <Button disabled={index <= 0} onClick={() => this.browse(files[index - 1])}>
            {t('上一感知帧')}
          </Button>
          <FrameJump frame={f} max={files.length} jump={(n) => this.browse(files[n - 1])} />
          <Button disabled={index + 1 >= files.length} onClick={() => this.browse(files[index + 1])}>
            {t('下一感知帧')}
          </Button>
        </Space>
        <p className="muted" role="status" data-obstacle-frame={f?.index ?? ''}>
          {!dataset
            ? t('打开录包后查看障碍物。')
            : [this.selectionNote && translate(this.selectionNote), f && frameText(f)]
                .filter(Boolean)
                .join(' · ')}
        </p>
        {f && this.scene?.frame.id===f.id && <details data-obstacle-alignment="">
          <summary>{t('感知帧关联依据')}</summary>
          {([['定位',this.scene.poseSources ?? []],['底盘',this.scene.travel ? [this.scene.travel.source] : []],
             ['预测',this.scene.prediction ? [this.scene.prediction] : []]] as const).map(([role,refs])=>
            <div key={role}><strong>{t(role)}</strong> {refs.length ? refs.map(ref=>
              <p key={ref.id}>{frameText(ref)} · Δt {(Number(BigInt(f.ns)-BigInt(ref.ns))/1e9).toFixed(9)} s</p>) : '—'}</div>)}
        </details>}
        {this.frameState === 'loading' && this.scene && this.scene.frame.id !== f?.id && (
          <p role="status">
            {t('读取新帧，图表暂显示 {0} 第 {1} 帧', this.scene.frame.file, this.scene.frame.index)}
          </p>
        )}
        {this.scene && !this.scene.ego && this.ports.coordinate() === 'ego' && (
          <p>{t('当前帧缺少有效定位，图中使用地图坐标。')}</p>
        )}
        {this.scene?.prediction && (
          <p className="muted">
            {t('配对预测帧')} · {frameText(this.scene.prediction)}
          </p>
        )}
        {this.scene?.notes.length ? (
          <p className="muted">{[...new Set(this.scene.notes.map(coverageText))].join(' · ')}</p>
        ) : null}
      </>,
    );
  }
  private targets() {
    const rows = (this.scene?.objects ?? []).filter((o) => !this.onlyInside || o.inside);
    const select = (o: Target) => {
      this.ordinal = o.ordinal;
      this.targets();
      this.draw(false, true);
    };
    const numeric = (
      key: 'x' | 'y' | 'theta' | 'length' | 'width' | 'vx' | 'vy' | 'speed',
      label: string,
    ) => ({title: t(label), dataIndex: key, render: unitValue});
    this.mount(
      'obstacleTargets',
      <>
        <Checkbox
          checked={this.onlyInside}
          onChange={(e) => {
            this.onlyInside = e.target.checked;
            this.targets();
          }}
        >
          {t('只看检测框内目标')}
        </Checkbox>
        <Table<Target>
          size="small"
          rowKey="ordinal"
          dataSource={rows}
          pagination={{pageSize: 12, showSizeChanger: false, hideOnSinglePage: true}}
          scroll={{x: 'max-content'}}
          onRow={(o) => ({onClick: () => select(o), 'aria-selected': o.ordinal === this.ordinal})}
          columns={[
            {
              title: 'ID',
              render: (_, o) => (
                <Button
                  size="small"
                  type={o.ordinal === this.ordinal ? 'primary' : 'link'}
                  aria-label={t('放大目标 {0}', String(o.id ?? '#' + (o.ordinal + 1)))}
                >
                  {o.id ?? '—'}
                </Button>
              ),
            },
            {title: t('目标类型'), dataIndex: 'type', render: (v) => v ?? '—'},
            numeric('x', '地图 X (m)'),
            numeric('y', '地图 Y (m)'),
            numeric('theta', '航向 (rad)'),
            numeric('length', '长 (m)'),
            numeric('width', '宽 (m)'),
            numeric('vx', 'vx (m/s)'),
            numeric('vy', 'vy (m/s)'),
            numeric('speed', '速率 (m/s)'),
            {title: t('轮廓来源'), render: (_, o) => t(o.source ?? '未知')},
            {
              title: t('检测范围'),
              render: (_, o) => t(o.inside === undefined ? '未知' : o.inside ? '框内' : '框外'),
            },
            {
              title: t('候选预测线'),
              render: (_, o) => t(o.predictionState) + ' · ' + (o.lines?.length ?? '—'),
            },
          ]}
        />
      </>,
    );
  }
  private parameters() {
    const draft = this.draft;
    this.mount(
      'obstacleParameters',
      <details>
        <summary>{t('编辑车型、范围与规则')}</summary>
        <Form layout="vertical" component="div">
          <Space wrap>
            {ruleKeys.map((key) => (
              <Checkbox
                key={key} data-help={'inspection.'+key}
                checked={draft.enabled[key]}
                onChange={(e) => {
                  draft.enabled[key] = e.target.checked;
                  this.parameters();
                }}
              >
                {t(ruleNames[key])}
              </Checkbox>
            ))}
            <Checkbox
              checked={draft.join}
              onChange={(e) => {
                draft.join = e.target.checked;
                this.parameters();
              }}
            >
              {t('接续同组分包')}
            </Checkbox>
          </Space>
          <div className="obstacle-parameters">
            {(Object.keys(parameterNames) as Parameter[]).map((key) => (
              <Form.Item key={key} data-help={'inspection.'+key} label={t(parameterNames[key])}>
                <InputNumber
                  aria-label={t(parameterNames[key])}
                  data-obstacle-param={key}
                  value={Number.isNaN(draft[key]) ? null : draft[key]}
                  onChange={(v) => {
                    draft[key] = v ?? NaN;
                    this.parameters();
                  }}
                />
              </Form.Item>
            ))}
          </div>
          <Space wrap>
            <Button type="primary" disabled={!this.catalog} onClick={() => this.apply()}>
              {t('应用并重算')}
            </Button>
            <Button onClick={() => this.apply(true)}>{t('保存为默认')}</Button>
            <Button
              onClick={() => {
                this.draft = inspectionSettings();
                this.parameters();
              }}
            >
              {t('恢复内置参数')}
            </Button>
          </Space>
        </Form>
      </details>,
    );
  }
  private filtered() {
    const id = this.idFilter.trim();
    return (
      this.result?.events.filter(
        (e) =>
          (!this.rules.length || this.rules.includes(e.rule)) &&
          (this.fileFilter === undefined || e.frame.fileId === this.fileFilter) &&
          (!id || e.ids.some((x) => String(x) === id)),
      ) ?? []
    );
  }
  private filtersChanged() {
    this.results();
    this.report();
  }
  private results() {
    const rows = groupEvents(this.filtered(), this.merged),
      event = this.currentEvent;
    const selectHit = (hit: InspectionEvent) => this.browse(hit.frame, hit);
    this.mount(
      'obstacleResults',
      <>
        <Space wrap>
          <Select
            virtual={false}
            mode="multiple"
            allowClear
            aria-label={t('问题类型')}
            placeholder={t('全部问题类型')}
            value={this.rules}
            style={{minWidth: 170, maxWidth: 420}}
            options={ruleKeys.map((key) => ({value: key, label: t(ruleNames[key])}))}
            onChange={(v) => {
              this.rules = v;
              this.filtersChanged();
            }}
          />
          <Select
            virtual={false}
            allowClear
            aria-label={t('问题来源文件')}
            placeholder={t('全部原包')}
            value={this.fileFilter}
            style={{minWidth: 150, maxWidth: 330}}
            options={this.catalog?.files.map((f) => ({value: f.fileId, label: f.name}))}
            onChange={(v) => {
              this.fileFilter = v;
              this.filtersChanged();
            }}
          />
          <Input
            aria-label={t('目标 ID')}
            placeholder={t('目标 ID')}
            style={{width: 125}}
            value={this.idFilter}
            allowClear
            onChange={(e) => {
              this.idFilter = e.target.value;
              this.filtersChanged();
            }}
          />
          <Checkbox
            checked={this.merged}
            onChange={(e) => {
              this.merged = e.target.checked;
              this.results();
            }}
          >
            {t('按包合并连续命中')}
          </Checkbox>
        </Space>
        <Table<EventRow>
          size="small"
          rowKey={(row) => row.first.number}
          dataSource={rows}
          scroll={{x: 'max-content'}}
          pagination={{pageSize: 14, showSizeChanger: false, hideOnSinglePage: true}}
          expandable={
            this.merged
              ? {
                  rowExpandable: (r) => r.hits.length > 1,
                  expandedRowRender: (r) => (
                    <Space wrap>
                      {r.hits.map((h) => (
                        <Button key={h.number} size="small" onClick={() => selectHit(h)}>
                          {h.number} · #{h.frame.index}
                        </Button>
                      ))}
                    </Space>
                  ),
                }
              : undefined
          }
          columns={[
            {
              title: t('事件'),
              render: (_, r) => (
                <Button type="link" onClick={() => selectHit(r.first)}>
                  {r.first.number}
                </Button>
              ),
            },
            {title: t('问题类型'), render: (_, r) => t(r.first.subtype)},
            {title: 'ID', render: (_, r) => r.first.ids.join(', ') || '—'},
            {title: t('原包'), render: (_, r) => r.first.frame.file},
            {
              title: t('原包感知帧号'),
              render: (_, r) =>
                r.hits.length === 1
                  ? r.first.frame.index
                  : r.first.frame.index + ' … ' + r.hits.at(-1)!.frame.index,
            },
            {title: t('包内秒'), render: (_, r) => packageSeconds(r.first.frame)},
          ]}
        />
        {event && (
          <section data-obstacle-evidence={event.number}>
            <h4>
              {event.number} · {t(event.subtype)}
            </h4>
            <p>
              {Object.entries(event.details)
                .map(([key, v]) => t(key) + ' = ' + (typeof v === 'string' ? t(v) : (v ?? '—')))
                .join(' · ')}
            </p>
            <Space wrap>
              <Button
                disabled={this.frameState !== 'ready'}
                onClick={() => this.chart?.focusEvidence()}
              >
                {t('放大事件目标')}
              </Button>
              {event.evidence.map((e, i) => (
                <Button
                  key={i}
                  type={e.frame.id === this.frame?.id ? 'primary' : 'default'}
                  title={frameText(e.frame)}
                  onClick={() => this.browse(e.frame, event)}
                >
                  {t(e.role)} · #{e.frame.index}
                </Button>
              ))}
            </Space>
          </section>
        )}
      </>,
    );
  }
  private draw(reset: boolean, focus = false) {
    this.chart ??= new SceneChart();
    this.chart.draw(this.scene, this.ports.coordinate(), this.ordinal, this.currentEvent, reset, focus);
  }
  redraw() {
    if (this.active) this.draw(true);
  }
  refreshLanguage() {
    if (this.active) this.render();
  }
  private async figure() {
    const scene = this.scene,
      chart = this.chart;
    if (!scene || !chart || this.frame?.id !== scene.frame.id || this.frameState !== 'ready') return;
    const id = this.currentEvent?.number,
      generation = this.sceneVersion;
    const blob = await chart.png(scene);
    if (this.sceneVersion !== generation) throw Error('证据帧已切换');
    return {
      frame: scene.frame,
      event: id,
      path:
        'figures/' +
        (id ?? 'frame') +
        '-F' +
        (scene.frame.fileId + 1) +
        '-' +
        scene.frame.ns +
        '-' +
        scene.frame.index +
        '-' +
        (this.figures.length + 1) +
        '.png',
      blob,
    };
  }
  private export(kind: 'figure' | 'markdown' | 'zip') {
    const operation = accessOperation('page'),
      local = this.exports;
    const signal = AbortSignal.any([operation.signal, local.signal]);
    const execute = async () => {
      const result = this.result;
      if (kind === 'figure') {
        const figure = await this.figure();
        signal.throwIfAborted();
        operation.check();
        if (figure) this.figures.push(figure);
        this.report();
        return;
      }
      if (!result) return;
      const events = this.filtered(),
        numbers = new Set(events.map((e) => e.number));
      const figures =
        kind === 'markdown'
          ? []
          : this.figures.filter((f) =>
              f.event
                ? numbers.has(f.event)
                : this.fileFilter === undefined || f.frame.fileId === this.fileFilter,
            );
      if (
        kind === 'zip' &&
        !this.figures.length &&
        this.scene &&
        (!this.currentEvent || numbers.has(this.currentEvent.number))
      ) {
        const current = await this.figure();
        if (current) figures.push(current);
      }
      signal.throwIfAborted();
      operation.check();
      const filter = [
        this.rules.map((r) => t(ruleNames[r as keyof typeof ruleNames])).join(', ') ||
          t('全部问题类型'),
        this.catalog?.files.find((f) => f.fileId === this.fileFilter)?.name ?? t('全部原包'),
        'ID ' + (this.idFilter || '—'),
      ].join(' · ');
      const report = markdown(
        result,
        events,
        figures,
        filter,
        this.catalog?.files.map((f) => f.name) ?? [],
      );
      if (kind === 'markdown') download('obstacles.md', report, 'text/markdown;charset=utf-8');
      else {
        const blob = await zipReport(
          [
            {path: 'obstacles.md', blob: new Blob([report], {type: 'text/markdown;charset=utf-8'})},
            ...figures,
          ],
          signal,
        );
        signal.throwIfAborted();
        operation.check();
        download('obstacles.zip', blob);
      }
    };
    void trackButtonWork(execute()).catch((err) => {
      if (!signal.aborted) {
        this.notice = errorNotice(err);
        this.report();
      }
    });
  }
  private report() {
    const stats = this.result?.stats,
      checking = this.checkState === 'loading';
    this.mount(
      'obstacleReport',
      <>
        <Space wrap>
          <Button disabled={!this.catalog || checking} onClick={() => void this.check(this.applied)}>
            {t('重新检查')}
          </Button>
          {checking && <Button onClick={() => this.cancel()}>{t('取消检查')}</Button>}
          <Button disabled={!this.result} onClick={() => this.export('markdown')}>
            {t('导出 Markdown')}
          </Button>
          <Button
            disabled={!this.result || !this.scene || this.frameState !== 'ready'}
            onClick={() => this.export('figure')}
          >
            {t('加入配图')} ({this.figures.length})
          </Button>
          <Button disabled={!this.result} onClick={() => this.export('zip')}>
            {t('报告与配图 ZIP')}
          </Button>
        </Space>
        {checking && <Progress percent={Math.round(this.progress * 100)} size="small" />}
        <p role="status" data-obstacle-count={this.result?.events.length ?? ''}>
          {stats
            ? t(
                '感知帧 {0} · 配对预测 {1} · 可判定 {2} · 候选 {3}',
                stats.frames,
                stats.paired,
                stats.checked,
                this.result!.events.length,
              ) +
              ' · ' +
              t('筛选命中 {0}', this.filtered().length)
            : checking
              ? t('正在检查障碍物')
              : this.checkState === 'cancelled'
                ? t('检查已取消')
                : ''}
        </p>
        {this.notice && (
          <p role="status">
            {translate(this.notice)} {this.notice.detail}
          </p>
        )}
        <Table
          size="small"
          rowKey={(c) => JSON.stringify([c.fileId, c.reason])}
          dataSource={this.result?.coverage ?? []}
          scroll={{x: 'max-content'}}
          pagination={{pageSize: 10, showSizeChanger: false, hideOnSinglePage: true}}
          columns={[
            {title: t('原包'), dataIndex: 'file'},
            {title: t('覆盖说明'), render: (_, c) => coverageText(c.reason)},
            {title: t('次数'), dataIndex: 'count'},
            {
              title: t('首末感知帧'),
              render: (_, c) => (c.first === undefined ? '—' : c.first + ' … ' + c.last),
            },
          ]}
        />
      </>,
    );
  }
  private render() {
    this.frames();
    this.targets();
    this.parameters();
    this.results();
    this.report();
    this.draw(false);
  }
}
