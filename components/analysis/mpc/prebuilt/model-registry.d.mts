import type {ModelContract} from '../model-contract';
export interface Backend {
  digest:string;
  tolerances?:number[];
  load():Promise<{factory:(options: object) => Promise<any>; bytes:Uint8Array}>;
}
export const registeredModels: {model: ModelContract; backends:Partial<Record<'acados'|'acado', Backend>>}[];
