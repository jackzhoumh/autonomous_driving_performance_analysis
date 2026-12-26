import {compareRecordingRefs} from './time-index';
import type {MessageRef} from '../contracts/types';
import {workerAsset} from '../../base/worker-binaries';
import {tableFromArrays, tableToIPC} from 'apache-arrow';
import type {DuckDBConnection} from '@duckdb/duckdb-wasm/blocking';

declare const __OFFLINE_PRODUCT__: boolean;
let started: ReturnType<typeof start> | undefined;

async function start() {
  const wasm = await import('@duckdb/duckdb-wasm/blocking');
  const browser = typeof __OFFLINE_PRODUCT__ !== 'undefined' && __OFFLINE_PRODUCT__;
  let url: string;
  if (browser) {
    const binary = await workerAsset(require('@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm'));
    url = URL.createObjectURL(binary instanceof Blob ? binary.slice(0,binary.size,'application/wasm') : new Blob([binary],{type:'application/wasm'}));
  } else {
    const {createRequire} = await import('node:module');
    url = createRequire(import.meta.url).resolve('@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm');
  }
  try {
    const runtime = wasm as unknown as typeof wasm & {BROWSER_RUNTIME:typeof wasm.DEFAULT_RUNTIME; NODE_RUNTIME:typeof wasm.DEFAULT_RUNTIME};
    const db = await wasm.createDuckDB({mvp:{mainModule:url,mainWorker:''}},new wasm.VoidLogger(),
        browser ? runtime.BROWSER_RUNTIME : runtime.NODE_RUNTIME);
    await db.instantiate(() => {});
    db.open({query:{castBigIntToDouble:false}});
    return db;
  } finally { if (browser) URL.revokeObjectURL(url); }
}

export function prepareQueryDatabase() {
  return started ??= start().catch(error => { started = undefined; throw error; });
}

async function query<T>(operation: (db: DuckDBConnection) => T): Promise<T> {
  const connection = (await prepareQueryDatabase()).connect();
  try { return operation(connection); }
  finally { connection.close(); }
}

/** Stable BigInt ordering, retaining scan order for exact physical ties. */
export async function orderRecordingRefs(refs: readonly MessageRef[]) {
  return [...refs].sort(compareRecordingRefs);
}

export interface PixelSamples { y:Float64Array; column:Int32Array; run:Uint32Array; }

/** M4 selects original row numbers; the final sort preserves loop and extremum order. */
export function m4Rows(input: PixelSamples) {
  if (input.y.length !== input.column.length || input.y.length !== input.run.length) throw Error('Invalid sample columns');
  const {y,run,column} = input;
  // Each ordered bucket occupies a contiguous interval. Track four source indices
  // directly and avoid copying each chart into an Arrow table.
  const ordered = orderedExtrema(run,column,y);
  if (ordered) return Promise.resolve(ordered);
  return query(connection => {
    connection.insertArrowFromIPCStream(tableToIPC(tableFromArrays({
      idx:Uint32Array.from(input.y,(_,i) => i), y:input.y, col:input.column, segment:input.run,
    })),{name:'plot_samples',create:true});
    try {
      const table = connection.query(`
        WITH buckets AS (
          SELECT min(idx) AS first_idx, max(idx) AS last_idx,
                 arg_min(idx,struct_pack(value:=y,tie:=idx)) AS low_idx,
                 arg_max(idx,struct_pack(value:=y,tie:=-CAST(idx AS BIGINT))) AS high_idx
          FROM plot_samples GROUP BY segment,col
        )
        SELECT DISTINCT unnest([first_idx,low_idx,high_idx,last_idx]) AS idx
        FROM buckets ORDER BY idx`);
      return Uint32Array.from(table.getChildAt(0)!);
    } finally { connection.query('DROP TABLE plot_samples'); }
  });
}

function orderedExtrema(run: Uint32Array, column:Int32Array, y: Float64Array) {
  const rows=new Uint32Array(y.length);
  let count=0;
  for (let start=0; start<y.length;) {
    let end=start+1, low=start, high=start;
    while (end<y.length && run[end]===run[start] && column[end]===column[start]) {
      const value=y[end]!;
      // DuckDB orders NaN after all numeric values. Equal extrema keep the first row.
      if (value<y[low]! || (Number.isNaN(y[low]) && !Number.isNaN(value))) low=end;
      if (value>y[high]! || (!Number.isNaN(y[high]) && Number.isNaN(value))) high=end;
      ++end;
    }
    if (end<y.length && (run[end]!<run[start]! || (run[end]===run[start] && column[end]!<column[start]!))) {
      return undefined;
    }
    rows[count++]=start;
    const a=Math.min(low,high), b=Math.max(low,high);
    if (a>start && a<end-1) rows[count++]=a;
    if (b!==a && b>start && b<end-1) rows[count++]=b;
    if (end>start+1) rows[count++]=end-1;
    start=end;
  }
  return rows.slice(0,count);
}

type Column = Float64Array | Uint32Array | string[];
async function tableQuery(columns:Record<string,Column>, sql:string) {
  return query(db => {
    db.insertArrowFromIPCStream(tableToIPC(tableFromArrays(columns)), {name:'analysis_samples',create:true});
    try { return db.query(sql).toArray().map(row => row.toJSON() as Record<string, number>); }
    finally { db.query('DROP TABLE analysis_samples'); }
  });
}

export async function consumedCandidates(samples:{key:string; stamp:number}[], requests:{key:string; stamp:number}[]) {
  if (!samples.length || !requests.length) return [] as [number,number][];
  return query(db => {
    const keyIds = new Map<string,number>();
    const insert = (name:string, rows:typeof samples) => {
      const key = new Uint32Array(rows.length), stamp = new Float64Array(rows.length), i = new Uint32Array(rows.length);
      for (let index=0; index<rows.length; index++) {
        const row = rows[index]!;
        let id = keyIds.get(row.key);
        if (id === undefined) { id = keyIds.size; keyIds.set(row.key,id); }
        key[index]=id; stamp[index]=row.stamp; i[index]=index;
      }
      db.insertArrowFromIPCStream(tableToIPC(tableFromArrays({key,stamp,i})),{name,create:true});
    };
    try {
      insert('published',samples); insert('consumed',requests);
      const pairs = db.query('SELECT c.i,s.i FROM consumed c JOIN published s ON c.key=s.key AND abs(c.stamp-s.stamp)<0.000001 ORDER BY c.i,s.i');
      const a = pairs.getChildAt(0)!.toArray(), b = pairs.getChildAt(1)!.toArray();
      return Array.from(a,(v:number,i:number)=>[v,Number(b[i])] as [number,number]);
    } finally { db.query('DROP TABLE IF EXISTS consumed; DROP TABLE IF EXISTS published'); }
  });
}

export async function distributions(columns:{name:string; values:(number|undefined|null)[]}[]) {
  const group:number[] = [], value:number[] = [];
  columns.forEach((c,i)=>{for (const v of c.values) if (v != null && Number.isFinite(v)) {group.push(i);value.push(v);}});
  const result: Record<string,Record<string,number>> = Object.fromEntries(columns.map(c=>[c.name,{count:0}]));
  if (!value.length) return result;
  const rows = await tableQuery({gid:Uint32Array.from(group),v:Float64Array.from(value)},`
    WITH summary AS (SELECT gid,count(*)::INTEGER AS count,min(v) AS min,max(v) AS max,avg(v) AS mean,
      sqrt(avg(v*v)) AS rms,stddev_pop(v) AS std,quantile_cont(abs(v),0.95) AS p95,
      quantile_cont(abs(v),0.99) AS p99 FROM analysis_samples GROUP BY gid)
    SELECT s.*,avg((abs(v-s.mean)<=3*s.std)::INT) AS coverage3Sigma,
      avg((abs(v-s.mean)<=6*s.std)::INT) AS coverage6Sigma
    FROM summary s JOIN analysis_samples d USING(gid) GROUP BY ALL`);
  for (const {gid,...stats} of rows) result[columns[gid!]!.name] = stats;
  return result;
}

export async function timingSummaries(metrics:{points:{ms:number; calls?:number; maxMs?:number}[]; report?:boolean}[]) {
  const count = metrics.reduce((sum,row)=>sum+row.points.length,0);
  if (!count) return [];
  const gid = new Uint32Array(count), v = new Float64Array(count), w = new Float64Array(count), hi = new Float64Array(count);
  let index=0;
  metrics.forEach((row,i) => {
    for (const point of row.points) {
      gid[index]=i; v[index]=point.ms; hi[index]=point.maxMs ?? point.ms;
      w[index]=row.report ? point.calls ?? 0 : 1;
      index++;
    }
  });
  return tableQuery({gid,v,w,hi},`
    SELECT gid,sum(w) AS calls,sum(v*w)/sum(w) AS mean,max(hi) AS max,quantile_cont(abs(v),0.95) AS p95
    FROM analysis_samples GROUP BY gid ORDER BY gid`);
}

export async function sparseIterationDeltas(rows:{index:number; key:string; value?:number}[]) {
  if (!rows.length) return [] as {index:number;key:string;delta:number}[];
  const result = await tableQuery({i:Uint32Array.from(rows,r=>r.index),k:rows.map(r=>r.key),
    cost:Float64Array.from(rows,r=>r.value ?? NaN)},
    'SELECT i,k,CASE WHEN i-lag(i) OVER w=1 THEN cost-lag(cost) OVER w END AS delta FROM analysis_samples WINDOW w AS (PARTITION BY k ORDER BY i)');
  return result.filter(row=>Number.isFinite(row.delta)).map(row=>({index:row.i!,key:String(row.k),delta:row.delta!}));
}
