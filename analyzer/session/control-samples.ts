import {errorKeys, type ControlErrorRow} from '../../components/analysis/statistics/control-errors';
import {directErrors} from '../../components/analysis/statistics/tracking';
import type {CycleMeta, HeadingDirection} from '../../components/contracts/types';

export const extraAngles = ['frontReference','rearReference','frontCommand','rearCommand','frontFeedback','rearFeedback','rawBody'] as const;
const values = [...new Set([...errorKeys,...directErrors,'frontTrackingRateError','rearTrackingRateError'])];
const angles = [...extraAngles,'bodyReference','bodyState','solve'];
const stride = values.length + angles.length;
export interface Sample {
  row: ControlErrorRow;
  angles: Record<string,number|null>;
  planningSeq: number|string|null;
  stateDirection: HeadingDirection|null;
  referenceDirection: HeadingDirection|null;
}
type Metadata = Omit<Sample,'row'|'angles'> & Pick<ControlErrorRow,
  'basis'|'chassisStatus'|'chassisId'|'chassisFile'|'chassisTopic'|'topic'>;
const length = 256;
const blockBytes = length * (stride * 8 + 240);

/** Pages share numeric columns and message references, never decoded protobuf trees. */
export class ControlSampleStore {
  private readonly blocks = new Map<number, {columns:Float64Array; meta:Metadata[]}>();
  private readonly bases = new Map<string,ControlErrorRow['basis']>();
  constructor(private readonly budget:number) {}
  clear() { this.blocks.clear(); this.bases.clear(); }

  get(cycle: CycleMeta): Sample | undefined {
    const block = this.blocks.get(Math.floor(cycle.index / length));
    const index = cycle.index % length;
    const info = block?.meta[index];
    if (!block || !info) return;
    let i = index * stride;
    const read = () => {
      const n = block.columns[i++];
      return Number.isFinite(n) ? n : null;
    };
    const fields:Record<string,number|null> = {};
    for (const key of values) fields[key] = read();
    const data:Sample['angles'] = {};
    for (const key of angles) data[key] = read();
    const {planningSeq,stateDirection,referenceDirection,...meta} = info;
    return {row: {...meta, values:fields as ControlErrorRow['values'], id:cycle.id, seq:cycle.seq, logNs:cycle.logNs,
      file:cycle.file,channel:cycle.channel!,time:cycle.t}, angles:data, planningSeq,stateDirection,referenceDirection};
  }

  set(cycle:CycleMeta, sample:Sample) {
    if (blockBytes > this.budget) return;
    const key = Math.floor(cycle.index / length), index = cycle.index % length;
    let block = this.blocks.get(key);
    if (!block) {
      if ((this.blocks.size+1)*blockBytes > this.budget) this.blocks.delete(this.blocks.keys().next().value!);
      block = {columns:new Float64Array(length*stride), meta:[]};
      this.blocks.set(key,block);
    }
    const {row,planningSeq,stateDirection,referenceDirection} = sample;
    const {chassisId,chassisStatus,chassisFile,chassisTopic,topic} = row;
    const basisKey = Object.values(row.basis).join('/');
    let basis = this.bases.get(basisKey);
    if (!basis) this.bases.set(basisKey, basis = row.basis);
    block.meta[index] = {planningSeq,stateDirection,referenceDirection,chassisId,chassisStatus,chassisFile,chassisTopic,topic,basis};
    let i = index * stride;
    for (const field of values) block.columns[i++] = (row.values as Record<string,number|null>)[field] ?? NaN;
    for (const field of angles) block.columns[i++] = sample.angles[field] ?? NaN;
  }
}
