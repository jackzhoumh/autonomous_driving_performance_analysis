import type { Association, CycleMeta, FaultFilter, FaultFormat, FaultRow } from '../../contracts/types';
import { faultStateLabel, sourceNames } from './faults';
import {diagnosticGroups, faultRecordKind} from './grouping';
import {analysisVersion} from '../statistics/signals';
import { csvRow } from '../../../base/csv';

export interface DiagnosticBatch { association: Association; rows: FaultRow[]; cycle?: CycleMeta; }
export const associationNames = {
  consumed: '实际消费', time: '时间关联', missing: '未记录', ambiguous: '冲突', recorded: '原始消息',
};

function exportRow(row: FaultRow, { association: a, cycle }: DiagnosticBatch, groupId:string) {
  return {
    timestampNs: a.logNs ?? cycle?.logNs ?? null, timestampOrigin: a.logNs ? '来源录包' : '控制周期录包',
    source: row.source, sourceName: sourceNames[row.source] ?? row.source, component: row.component,
    path: row.path, bit: row.bit ?? null, name: row.name, value: row.value, physicalMeaning: row.physicalMeaning,
    level: row.level ?? null, blocking: row.blocking ?? null, state: row.state, stateLabel: faultStateLabel(row),
    file: a.file ?? null, fileIndex: a.fileIndex ?? cycle?.file ?? null, topic: a.topic ?? null,
    headerTimeSec: a.headerTimeSec ?? null, sourceSeq: a.sequence ?? null, messageId: a.messageId ?? null,
    association: a.mode, stale: a.mode === 'time' ? a.stale : null, ageSec: a.age ?? null,
    controlSeq: cycle?.seq ?? null, controlLogNs: cycle?.logNs ?? null, solveTimeSec: cycle?.solve ?? null,
    slotGroup: row.slotGroup, slotId: row.slotId, unit: row.unit, conflictPath: row.conflict?.path, conflictValue: row.conflict?.value,
    signal: row.episode?.signal, reasons: row.episode?.reasons, startSec: row.episode?.startSec,
    durationSec: row.episode?.durationSec, count: row.episode?.count, detail: row.episode?.detail,
    groupId, recordKind:faultRecordKind(row), channel:a.channel ?? null, analysisVersion,
  };
}
const columns: Record<keyof ReturnType<typeof exportRow>, string> = {
  timestampNs: '时间戳（ns）', timestampOrigin: '时间戳来源', source: '来源标识', sourceName: '来源', component: '涉及组件',
  path: '字段', bit: '位号', name: '含义', value: '原始值', physicalMeaning: '物理含义', level: '等级', blocking: '阻断',
  state: '状态标识', stateLabel: '状态', file: '文件', fileIndex: '文件索引', topic: 'Topic', headerTimeSec: '消息头时间（s）',
  sourceSeq: '消息序号', messageId: '消息标识', association: '关联方式', stale: '已过期', ageSec: '消息年龄（s）',
  controlSeq: 'Control 序号', controlLogNs: '控制周期录包时间（ns）', solveTimeSec: '求解时间（s）',
  slotGroup: '槽位类别', slotId: '槽位枚举', unit: '单位', conflictPath: '冲突字段', conflictValue: '冲突原始值', signal: '记录信号', reasons: '记录原因',
  startSec: '故障开始时间（s）', durationSec: '故障持续时间（s）', count: '故障发生次数', detail: '记录详情', groupId:'归并标识', recordKind:'记录类别', channel:'物理通道', analysisVersion:'计算版本',
};
const keys = Object.keys(columns) as (keyof typeof columns)[];

/** Both export scopes share the same row representation, filtering and CSV escaping. */
export async function writeDiagnostics(
  format: FaultFormat, metadata: Record<string, unknown>, batches: AsyncIterable<DiagnosticBatch> | Iterable<DiagnosticBatch>,
  filter: FaultFilter | undefined, write: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>,
) {
  const encoder = new TextEncoder();
  let buffer = format === 'json'
    ? JSON.stringify(metadata).slice(0, -1) + (Object.keys(metadata).length ? ',' : '') + '"faults":['
    : '\uFEFF' + csvRow(Object.values(columns)) + '\r\n';
  let rowCount = 0, messageCount = 0;
  for await (const batch of batches) {
    if (batch.association.messageId) messageCount++;
    const groups = diagnosticGroups(batch.rows,filter);
    const groupIds = new Map<FaultRow,string>();
    for (const group of groups.items) for (const row of group.matching) groupIds.set(row,group.id);
    for (const row of batch.rows) {
      const group = groupIds.get(row);
      if (!group) continue;
      const record = exportRow(row, batch, group);
      buffer += format === 'csv'
        ? csvRow(keys.map(key => record[key])) + '\r\n'
        : (rowCount ? ',\n' : '') + JSON.stringify(record);
      rowCount++;
      if (buffer.length >= 256 * 1024) {
        await write(encoder.encode(buffer));
        buffer = '';
      }
    }
  }
  if (format === 'json') buffer += `],"rowCount":${rowCount},"messageCount":${messageCount}}`;
  if (buffer) await write(encoder.encode(buffer));
  return { rowCount, messageCount };
}
