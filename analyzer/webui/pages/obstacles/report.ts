import {t, translate, type UiMessage} from '../../../../base/i18n/i18n';
import {
  beijingTime,
  packageSeconds,
  parameterNames,
  ruleKeys,
  ruleNames,
  type FrameRef,
  type InspectionEvent,
  type InspectionResult,
  type Parameter,
} from '../../../../components/analysis/obstacles/model';
import type {ConversionResultFile} from '../../../../components/conversion/conversion-store';
import {createRecordingWorker} from '../../../app/worker-asset';

export interface Figure extends ConversionResultFile {
  frame: FrameRef;
  event?: string;
}
const cell = (value: unknown) =>
  String(value ?? '—')
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replace(/\r?\n/g, ' ')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
export function coverageText(notice: UiMessage) {
  const raw: string[] = [];
  const collect = (item: UiMessage) => {
    if (item.detail) raw.push(item.detail);
    for (const argument of item.args) if (typeof argument === 'object') collect(argument);
  };
  collect(notice);
  return [translate(notice), ...new Set(raw)].join(' · ');
}
export function frameText(f: FrameRef) {
  return [
    f.file,
    '#' + f.index,
    'seq ' + (f.seq ?? '—'),
    f.topic,
    t('采样时刻 (s)') + ' ' + (f.t ?? '—'),
    t('录制时间 (ns)') + ' ' + f.ns,
    t('包内秒') + ' ' + packageSeconds(f),
    beijingTime(f.ns),
    t('物理消息位置') + ' ' + f.id,
    t('定义来源') + ' ' + (f.definition ?? '—'),
  ].join(' · ');
}
export function markdown(
  result: InspectionResult,
  events: InspectionEvent[],
  figures: Figure[],
  filter: string,
  files: readonly string[],
) {
  const stats = result.stats,
    s = result.settings;
  const rows = [
    '# ' + t('障碍物检查报告'),
    '',
    ...files.map((f) => '- ' + cell(f)),
    '',
    cell(filter),
    '',
    t(
      '感知帧 {0} · 配对预测 {1} · 可判定 {2} · 候选 {3}',
      stats.frames,
      stats.paired,
      stats.checked,
      result.events.length,
    ),
    t('筛选命中 {0}', events.length),
    '',
    '## ' + t('障碍物检查参数'),
    '',
    '| ' + t('参数') + ' | ' + t('值') + ' |',
    '| --- | --- |',
  ];
  rows.push('| ' + t('接续同组分包') + ' | ' + t(s.join ? '是' : '否') + ' |');
  for (const key of ruleKeys)
    rows.push('| ' + t(ruleNames[key]) + ' | ' + t(s.enabled[key] ? '是' : '否') + ' |');
  for (const [key, label] of Object.entries(parameterNames))
    rows.push('| ' + t(label) + ' | ' + s[key as Parameter] + ' |');
  rows.push('', '## ' + t('检查覆盖'), '');
  for (const c of result.coverage)
    rows.push(
      '- ' +
        cell(c.file) +
        ' · ' +
        cell(coverageText(c.reason)) +
        ' × ' +
        c.count +
        ' · #' +
        (c.first ?? '—') +
        '…' +
        (c.last ?? '—'),
    );
  rows.push('', '## ' + t('候选问题与证据'), '');
  for (const e of events) {
    rows.push(
      '### ' + e.number + ' · ' + t(e.subtype),
      '',
      cell(frameText(e.frame)),
      '',
      'ID ' + e.ids.join(', '),
      '',
    );
    for (const [key, value] of Object.entries(e.details))
      rows.push('- ' + t(key) + ' = ' + cell(typeof value === 'string' ? t(value) : value));
    if (e.prediction) rows.push('- ' + t('配对预测帧') + ' · ' + cell(frameText(e.prediction)));
    for (const proof of e.evidence) {
      rows.push('- ' + t(proof.role) + ' · ' + cell(frameText(proof.frame)));
      for (const row of proof.observations) {
        const o = row.target;
        rows.push(
          '  - ID ' +
            row.id +
            ' · ' +
            (o
              ? [
                  'X ' + (o.x ?? '—') + ' m',
                  'Y ' + (o.y ?? '—') + ' m',
                  'θ ' + (o.theta ?? '—') + ' rad',
                  'vx ' + (o.vx ?? '—') + ' m/s',
                  'vy ' + (o.vy ?? '—') + ' m/s',
                ].join(' · ')
              : t(row.duplicate ? '重复 ID' : '本帧未见该目标')),
        );
      }
    }
    rows.push('');
  }
  for (const fig of figures)
    rows.push('![#' + fig.frame.index + '](' + fig.path + ')', '', cell(frameText(fig.frame)), '');
  return rows.join('\n');
}

/** Use the same offline libzip worker as recording conversion, with an independent request lifetime. */
export async function zipReport(files: ConversionResultFile[], signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  const worker = await createRecordingWorker('conversion', () => signal.aborted);
  try {
    signal.throwIfAborted();
    return await new Promise<Blob>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      const finish = (fn: () => void) => {
        signal.removeEventListener('abort', abort);
        fn();
      };
      signal.addEventListener('abort', abort, {once: true});
      worker.onerror = (e) => finish(() => reject(Error(e.message)));
      worker.onmessage = (
        event: MessageEvent<{ready?: boolean; zip?: {blob: Blob}; error?: UiMessage}>,
      ) => {
        const data = event.data;
        if (data.ready) worker.postMessage({id: 'obstacle-report', kind: 'zip', files});
        if (data.error) finish(() => reject(Error(translate(data.error!))));
        if (data.zip) finish(() => resolve(data.zip!.blob));
      };
    });
  } finally {
    worker.terminate();
  }
}
