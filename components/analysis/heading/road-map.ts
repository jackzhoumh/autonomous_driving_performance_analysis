import protobuf from 'protobufjs';
import {compileProjection} from '../../recording/projection';
import {finite, interpolate, lowerBound} from '../../../base/util';
import type {Message} from '../../contracts/types';

export interface Vertex {x: number; y: number; s?: number; theta?: number; index: number}
interface Width {s: number; width: number}
export interface RoadLane {id: string; points: Vertex[]; left: Width[]; right: Width[]}
export interface RoadMap {file: string; version?: string; lanes: Map<string, RoadLane>}

// Wire-compatible subset of century.hdmap.Map. Skip unrelated layers at decode time.
const schema = [
  'syntax = "proto2";',
  'message Header {optional bytes version=1;}',
  'message Id {optional string id=1;}',
  'message XY {optional double x=1; optional double y=2;}',
  'message Line {repeated XY point=1;}',
  'message Segment {optional Line line_segment=1;}',
  'message Curve {repeated Segment segment=1;}',
  'message Width {optional double s=1; optional double width=2;}',
  'message Lane {optional Id id=1; optional Curve central_curve=2;',
  'repeated Width left_sample=17; repeated Width right_sample=18;}',
  'message Map {optional Header header=1; repeated Lane lane=4;}',
].join('\n');

function widths(list: Width[] = []) {
  const out: Width[] = [];
  for (const point of list) {
    if (!finite(point.s) || !finite(point.width) || point.width < 0) continue;
    if (out.at(-1)?.s === point.s) out.pop();
    out.push(point);
  }
  return out.sort((a,b) => a.s - b.s);
}

export function laneWidth(values: Width[], s: number) {
  const i = lowerBound(values, s, p => p.s);
  const a = values[i-1], b = values[i];
  if (!a || !b) return (a ?? b)?.width;
  return interpolate(a.width, b.width, (s-a.s)/(b.s-a.s));
}

function laneGeometry(lane: Message): RoadLane | undefined {
  const id = lane.id?.id, points: Vertex[] = [];
  if (typeof id !== 'string' || !id.trim()) return;
  let s = 0;
  for (const segment of lane.central_curve?.segment ?? []) {
    if (!segment.line_segment?.point?.length) return;
    for (const {x,y} of segment.line_segment.point) {
      if (!finite(x) || !finite(y)) return;
      const last = points.at(-1);
      if (last) {
        const dx = x-last.x, dy = y-last.y, length = Math.hypot(dx,dy);
        if (length <= 1e-7) continue; // LaneInfo::Init removes duplicate vertices.
        if (!finite(length)) return;
        last.theta = Math.atan2(dy,dx);
        s += length;
      }
      points.push({x,y,s,index:points.length});
    }
  }
  if (points.length < 2) return;
  points.at(-1)!.theta = points.at(-2)!.theta;
  return {id,points,left:widths(lane.left_sample),right:widths(lane.right_sample)};
}

export async function readRoadMap(file: Blob & {name: string}): Promise<RoadMap> {
  if (!/\.bin$/i.test(file.name) || !file.size || file.size > 128 * 1024 ** 2) {
    throw Error('请选择不超过 128 MiB 的 Century 二进制地图。');
  }
  try {
    const root = protobuf.parse(schema, new protobuf.Root(), {keepCase:true}).root;
    const decode = compileProjection(root.lookupType('Map'), [
      'header.version','lane.id.id','lane.central_curve.segment.line_segment.point.x',
      'lane.central_curve.segment.line_segment.point.y','lane.left_sample.s','lane.left_sample.width',
      'lane.right_sample.s','lane.right_sample.width',
    ], true, true);
    const map = decode(new Uint8Array(await file.arrayBuffer()));
    const lanes = new Map<string,RoadLane>();
    for (const row of map.lane ?? []) {
      const lane = laneGeometry(row);
      if (!lane) continue;
      if (lanes.has(lane.id)) throw Error();
      lanes.set(lane.id,lane);
    }
    if (!lanes.size) throw Error();
    const version = map.header?.version as Uint8Array | undefined;
    return {file:file.name,lanes,version:version?.length
      ? protobuf.util.base64.encode(version,0,version.length) : undefined};
  } catch {
    throw Error('地图无效，无法读取唯一车道 ID 和中心线。');
  }
}
