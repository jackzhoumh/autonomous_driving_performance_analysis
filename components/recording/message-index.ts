import {consumedCandidates} from './query-database';
import {compareRecordingRefs} from './time-index';
import {finite} from '../../base/util';
import type {AnalysisProfile, Association, IndexedMessage, Message} from '../contracts/types';
import type {RecordedFile} from './readers';

export const consumedBindings: Record<string, string> = { planning: 'consumedPlanning', aeb: 'consumedAeb', chassis: 'consumedChassis', localization: 'consumedLocalization' };

export function messageTime(ref: IndexedMessage): number { return ref.stamp ?? Number(ref.time) / 1e9; }

export class MessageIndex {
  readonly bySequence = new Map<string, IndexedMessage[]>();
  readonly roles = new Map<string, IndexedMessage[]>();

  private linked?: Map<string, IndexedMessage | IndexedMessage[]>;
  async prepare(profile: AnalysisProfile) {
    // Most sequences have one timestamp, even when the same trip is loaded
    // in both formats. Reuse those groups instead of duplicating the full
    // publication and request tables in JS, Arrow and the WASM heap.
    const refs: IndexedMessage[]=[];
    const repeatedClocks=new Set<string>();
    for (const [key,group] of this.bySequence) {
      if (group.length<2 || !Object.hasOwn(consumedBindings,group[0].role)) continue;
      // Identical captures in two formats usually arrive in file order.
      if (group.length > 2 || compareRecordingRefs(group[0]!,group[1]!) > 0) group.sort(compareRecordingRefs);
      if (!group.some(item=>item.stamp!==group[0].stamp)) continue;
      repeatedClocks.add(key);
      for (const item of group) if (finite(item.stamp)) refs.push(item);
    }
    if (!refs.length) return;
    const requests = new Map<string,{key:string;stamp:number}>();
    const fields = Object.fromEntries(Object.entries(profile.sources).map(([role,source]) => [role,{
      sequence:source.sequence.split('.').at(-1)!, timestamp:source.timestamp.split('.').at(-1)!,
      scale: {s:1,ms:.001,ns:1e-9}[source.timeUnit ?? 's']
    }]));
    for (const control of this.roles.get('control') ?? []) {
      for (const [role,header] of Object.entries(control.consumedHeaders ?? {})) {
        const field = fields[role];
        if (!field) continue;
        const seq = header[field.sequence];
        const stamp = Number(header[field.timestamp])*field.scale;
        if (seq == null || !finite(stamp)) continue;
        const key = role+':'+seq;
        if (repeatedClocks.has(key)) requests.set(key+'@'+stamp,{key,stamp});
      }
    }
    const keys = [...requests.keys()], matches = new Map<string,IndexedMessage | IndexedMessage[]>();
    const pairs = await consumedCandidates(refs.map(r=>({key:r.role+':'+r.seq,stamp:r.stamp!})),[...requests.values()]);
    for (const [query,index] of pairs) {
      const key = keys[query]!, list = matches.get(key);
      if (Array.isArray(list)) list.push(refs[index]!);
      else matches.set(key,list ? [list,refs[index]!] : refs[index]!);
    }
    this.linked = matches;
  }
  discardFile(file: number) {
    for (const index of [this.roles,this.bySequence]) for (const [key,rows] of index) {
      const retained=rows.filter(row=>row.file!==file);
      if (retained.length) index.set(key,retained); else index.delete(key);
    }
  }
  add(item: IndexedMessage) {
    const role = this.roles.get(item.role);
    if (role) role.push(item);
    else this.roles.set(item.role, [item]);
    if (item.seq == null || !(Object.hasOwn(consumedBindings,item.role) ||
        item.role==='cilqr' || item.role==='cilqrMetrics')) return;
    const key = item.role + ':' + item.seq;
    const sequence = this.bySequence.get(key);
    if (sequence) sequence.push(item);
    else this.bySequence.set(key, [item]);
  }

  async consumed(profile: AnalysisProfile, files: RecordedFile[], role: string, header: Message, ownFile: number): Promise<IndexedMessage | 'ambiguous' | undefined> {
    const source = profile.sources[role]; if (!source) return undefined;
    const seqKey = source.sequence.split('.').at(-1)!, timeKey = source.timestamp.split('.').at(-1)!;
    const seq = header[seqKey], stamp = Number(header[timeKey]) * ({ s: 1, ms: .001, ns: 1e-9 }[source.timeUnit ?? 's']);
    if (seq == null || !finite(stamp)) return undefined;
    const key=role+':'+seq;
    const group=this.bySequence.get(key);
    if (!group?.length) return;
    const match=this.linked?.get(key+'@'+stamp);
    if (match && !Array.isArray(match)) return match;
    const matchesClock = (m:IndexedMessage)=>finite(m.stamp) && Math.abs(m.stamp-stamp)<1e-6;
    if (group.length===1) return matchesClock(group[0]) ? group[0] : undefined;
    let candidates = match ?? group.filter(matchesClock);
    if (candidates.length <= 1) return candidates[0];
    if (candidates.some(m => m.file === ownFile)) candidates = candidates.filter(m => m.file === ownFile);
    if (candidates.length > 1) {
      const content = await Promise.all(candidates.map(m => files[m.file]!.message(m).then(JSON.stringify)));
      if (new Set(content).size !== 1) return 'ambiguous';
    }
    return candidates[0];
  }
  private latest(role: string, time: bigint, ownFile: number): IndexedMessage | undefined {
    const list = this.roles.get(role) ?? []; let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (list[mid]!.time <= time) lo = mid + 1; else hi = mid; }
    if (!lo) return undefined;
    const last = list[lo - 1]!;
    for (let i = lo - 1; i >= 0 && list[i]!.time === last.time; i--) if (list[i]!.file === ownFile) return list[i];
    return last;
  }
  async associated(profile: AnalysisProfile, files: RecordedFile[], role: string, control: IndexedMessage, header: Message | undefined, time: number): Promise<Association & { ref?: IndexedMessage }> {
    let ref: IndexedMessage | undefined, mode: Association['mode'] = 'consumed', note: string | undefined;
    if (role === 'control') ref = control;
    else if (header) {
      const matched = await this.consumed(profile, files, role, header, control.file);
      if (matched === 'ambiguous') return { role, mode: 'ambiguous', stale: false, note: '同序号/时间存在不同内容，未自动选择。' };
      if (!matched) return { role, mode: 'missing', stale: false, note: '包内未找到控制实际使用的消息。' };
      ref = matched;
    } else {
      mode = 'time'; ref = this.latest(role, control.time, control.file);
      note = consumedBindings[role] ? '缺少消费消息头，仅供上下文查看。' : '关联不晚于当前控制周期的最近录包消息。';
    }
    if (!ref) return { role, mode: 'missing', stale: false, note: '所选时刻之前未记录该消息。' };
    const age = time - messageTime(ref);
    return { role, ref, mode, note, age, stale: mode === 'time' && (age > profile.sources[role]!.maxAge || age < -1e-6) };
  }
}
