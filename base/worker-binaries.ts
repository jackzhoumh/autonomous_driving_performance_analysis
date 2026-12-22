type WasmBytes = Uint8Array<ArrayBuffer>;
type BinaryTable = Record<string, Blob | WasmBytes>;
type Bootstrap = [WasmBytes?, WasmBytes?, BinaryTable?, boolean?];
let binaries: BinaryTable = {};
let remote = false;
export let recordWasm: WasmBytes | string = 'recordWasm';
export default 'solverWasm';

export function receiveWorkerBinaries([record, solver, table = {}, lazy = false]: Bootstrap) {
  binaries = table;
  remote = lazy;
  if (record?.length) binaries.recordWasm = recordWasm = record;
  if (solver?.length) binaries.solverWasm = solver;
}

/** A private reply port keeps resource replies out of the task queue, including during a query. */
export async function workerAsset(asset: string | WasmBytes): Promise<Blob | WasmBytes> {
  if (typeof asset !== 'string') return asset;
  if (Object.hasOwn(binaries, asset)) return binaries[asset]!;
  if (!remote) throw Error('Missing worker binary ' + asset);
  const {port1, port2} = new MessageChannel();
  try {
    return await new Promise<Blob>((resolve, reject) => {
      port1.onmessage = ({data}) => data instanceof Blob ? resolve(data) : reject(Error(String(data)));
      port1.onmessageerror = () => reject(Error('Invalid worker resource reply'));
      (self as DedicatedWorkerGlobalScope).postMessage({resourceRequest:asset}, [port2]);
    });
  } finally { port1.close(); }
}

export async function workerBytes(asset: string | WasmBytes) {
  const value = await workerAsset(asset);
  return value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : value;
}
