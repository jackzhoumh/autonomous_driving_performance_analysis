import type {AnalysisProfile, Binding} from '../../contracts/types';

/** Stable physical units. Bindings describe source units, displays choose their own labels. */
const units = {
  length: ['m', 'cm', 'mm'], angle: ['rad', 'deg'], angularRate: ['rad/s', 'deg/s'],
  time: ['s', 'ms', 'ns'], speed: ['m/s'], acceleration: ['m/s2'], jerk: ['m/s3'], curvature: ['1/m'],
};
const quantities = new Map(Object.entries(units).flatMap(([quantity, allowed]) =>
  allowed.map(unit => [unit, quantity] as const)));
export function bindingUnits(binding?: Binding) {
  const quantity = binding && quantities.get(binding.unit);
  return quantity ? units[quantity as keyof typeof units] : undefined;
}

export function signalContract(bindings: AnalysisProfile['bindings']) {
  return Object.fromEntries(Object.entries(bindings).map(([key,b]) => [key,
    {source:b.source, path:b.path, quantity:quantities.get(b.unit) ?? 'raw', unit:b.unit, frame:b.frame}]));
}

export const analysisVersion = 2;
export function streamId(file: number, channel?: string) { return file + ':' + (channel ?? ''); }
export interface SpectrumStream {id:string; file:number; channel:string; topic:string}
export const displayUnit = (unit: string) => ({deg:'°',degps:'°/s',mps:'m/s'} as Record<string,string>)[unit] ?? unit;
