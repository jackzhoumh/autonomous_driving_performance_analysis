import type {FaultFilter, FaultRow} from '../../contracts/types';
import {matchesFault} from './faults';
import {isMpcSummary} from './mpc-diagnostics';

export interface FaultGroup {
  id: string;
  representative: FaultRow;
  fields: FaultRow[];
  matching: FaultRow[];
}

export function faultRecordKind(row:FaultRow) {
  if (isMpcSummary(row)) return 'summary';
  if (/^fault_data\.\d+$/.test(row.path)) return 'container';
  return row.bit === undefined ? 'field' : 'bit';
}

/** One group belongs to a single source message. Never combine separate log entries. */
export function diagnosticGroups(rows:FaultRow[], filter?:FaultFilter, stale = new Set<string>()) {
  const codes = new Map<string, string>();
  for (const r of rows) {
    const match=/^(fault_data\.\d+)(?:\.code)?$/.exec(r.path);
    if (match && typeof r.value==='string' && r.value.trim()) codes.set(r.source+'/'+match[1],r.value);
  }
  const groups=new Map<string,FaultGroup>();
  const priority = (row:FaultRow) => row.state==='abnormal' ? 2 : row.state==='normal' ? 1 : 0;
  for (const row of rows) {
    if (isMpcSummary(row) && filter) continue;
    let path=row.path;
    const monitor=/^fault_data\.\d+/.exec(path);
    if (monitor) path=codes.get(row.source+'/'+monitor[0]) ?? monitor[0];
    else if (row.source==='system') path=path.replace(/\.(status|message|msg|error_msg)$/,'');
    else if (row.source==='monitorLog') path=/^item\.\d+/.exec(path)?.[0] ?? path;
    const id=JSON.stringify([row.source,row.component,row.slotGroup ?? path,row.slotId ?? row.bit]);
    let group=groups.get(id);
    if (!group) {
      group={id,representative:row,fields:[],matching:[]};
      groups.set(id,group);
    }
    group.fields.push(row);
    if (!matchesFault(row,filter)) continue;
    if (!group.matching.length || priority(row)>priority(group.representative)) group.representative=row;
    group.matching.push(row);
  }
  const items = [...groups.values()].filter(g=>g.matching.length);
  const active = items.filter(g=>!stale.has(g.representative.source) && g.representative.state==='abnormal');
  const abnormalFields = active.reduce((sum,g)=>sum+g.matching.filter(r=>r.state==='abnormal' && faultRecordKind(r)!=='container').length,0);
  const unknown = items.filter(g=>g.representative.state==='unknown'||stale.has(g.representative.source)).length;
  const blocking = items.filter(g=>g.representative.source==='control' && g.representative.blocking===true).length;
  return {items,abnormalItems:active.length,abnormalFields,unknown,blocking};
}
