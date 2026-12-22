import {workerAsset} from '../../base/worker-binaries';
import {tableFromArrays, tableToIPC} from 'apache-arrow';
import type {DuckDBConnection} from '@duckdb/duckdb-wasm/blocking';
import type {MessageRef} from '../contracts/types';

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

export function orderRecordingRefs(refs: readonly MessageRef[]) {
  // Failed or empty intake has no SQL rows. Return its file diagnostics even in restricted previews.
  if (!refs.length) return Promise.resolve<MessageRef[]>([]);
  return query(connection => {
    const count = refs.length;
    const rowId = new Uint32Array(count), stamp = new BigUint64Array(count);
    const fileId = new Uint32Array(count), chunkId = new Uint32Array(count), entryId = new Uint32Array(count);
    for (let i=0; i<count; i++) {
      const ref = refs[i]!;
      rowId[i]=i; stamp[i]=ref.time; fileId[i]=ref.file; chunkId[i]=ref.chunk; entryId[i]=ref.entry;
    }
    connection.insertArrowFromIPCStream(tableToIPC(tableFromArrays({
      row_id:rowId,stamp,file_id:fileId,chunk_id:chunkId,entry_id:entryId
    })), {name:'record_refs',create:true});
    try {
      const table = connection.query('SELECT row_id FROM record_refs ORDER BY stamp,file_id,chunk_id,entry_id,row_id');
      return Array.from(table.getChildAt(0)!.toArray(), (i: number) => refs[i]!);
    } finally { connection.query('DROP TABLE record_refs'); }
  });
}

export interface PixelSamples { y:Float64Array; column:Int32Array; run:Uint32Array; }

/** M4 selects original row numbers; the final sort preserves loop and extremum order. */
export function m4Rows(input: PixelSamples) {
  if (input.y.length !== input.column.length || input.y.length !== input.run.length) throw Error('Invalid sample columns');
  const {y,run,column} = input;
  const bucket = new Uint32Array(y.length);
  let ordered = true, last = 0;
  for (let i=1; i<y.length; i++) {
    if (run[i]<run[i-1] || (run[i]===run[i-1] && column[i]<column[i-1])) {
      ordered=false;
      break;
    }
    if (run[i]!==run[i-1] || column[i]!==column[i-1]) last++;
    bucket[i]=last;
  }
  if (ordered && y.length) return orderedExtrema(bucket,y,last+1);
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

// Ordered runs contain contiguous buckets. DuckDB computes the extrema,
// then one linear pass resolves ties to the earliest original row. No SQL
// unnest, hash distinct or global row sort is necessary for this common case.
function orderedExtrema(bucket: Uint32Array, y: Float64Array, groups: number) {
  return query(connection => {
    connection.insertArrowFromIPCStream(tableToIPC(tableFromArrays({bucket,y})),
      {name:'plot_samples',create:true});
    try {
      const table=connection.query('SELECT bucket, min(y), max(y) FROM plot_samples GROUP BY bucket ORDER BY bucket');
      const low=table.getChildAt(1)!.toArray(), high=table.getChildAt(2)!.toArray();
      const selected=new Uint32Array(Math.min(4*groups,y.length));
      let count=0;
      for (let i=0; i<y.length;) {
        const start=i, group=bucket[i];
        let min=-1, max=-1;
        while (i<y.length && bucket[i]===group) {
          if (min<0 && (y[i]===low[group] || Object.is(y[i],low[group]))) min=i;
          if (max<0 && (y[i]===high[group] || Object.is(y[i],high[group]))) max=i;
          i++;
        }
        selected[count++]=start;
        const first=Math.min(min,max), second=Math.max(min,max);
        if (first>start && first<i-1) selected[count++]=first;
        if (second!==first && second>start && second<i-1) selected[count++]=second;
        if (i-1>start) selected[count++]=i-1;
      }
      return selected.slice(0,count);
    } finally { connection.query('DROP TABLE plot_samples'); }
  });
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
