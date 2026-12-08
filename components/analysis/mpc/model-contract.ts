export interface ModelChannel { id: string; unit: string; period?: number; path?: string; }
export interface ModelLimits {
  states?: Record<string, number>;
  controls?: Record<string, number>;
  objective?: {absolute?:number; relative?:number};
}
export interface ModelContract {
  format: 1;
  id: string;
  revision: string;
  states: ModelChannel[];
  controls: ModelChannel[];
  parameters: ModelChannel[];
  stageOutputs: ModelChannel[];
  terminalOutputs: ModelChannel[];
  timeGrid: number[];
  recordMapping: string;
  inputsPath?: string;
  limits?: ModelLimits;
}
export interface ModelSeries { states:number[][]; controls:number[][]; objective:number; }

export function validateModel(model: ModelContract) {
  if (model?.format !== 1 || !/^[a-z0-9][a-z0-9_-]*$/.test(model.id) || !model.revision ||
      !model.recordMapping || !Array.isArray(model.timeGrid) || model.timeGrid.length < 2 ||
      model.timeGrid[0] !== 0 || model.timeGrid.some((t, i, grid) =>
        !Number.isFinite(t) || i > 0 && t <= grid[i - 1]!)) throw new Error('Invalid model identity or time grid');
  for (const name of ['states','controls','parameters','stageOutputs','terminalOutputs'] as const) {
    const channels = model[name];
    if (!Array.isArray(channels) || name !== 'parameters' && !channels.length) throw new Error('Invalid ' + name);
    const ids = new Set<string>();
    for (const channel of channels) {
      if (!channel?.id || typeof channel.unit !== 'string' || ids.has(channel.id) ||
          channel.period !== undefined && (!Number.isFinite(channel.period) || channel.period <= 0)) {
        throw new Error('Invalid channel in ' + name);
      }
      ids.add(channel.id);
    }
  }
  if (model.limits) {
    const limit = (n: number) => Number.isFinite(n) && n >= 0;
    for (const name of ['states','controls'] as const) {
      const limits = model.limits[name] ?? {};
      const known = new Set(model[name].map(channel=>channel.id));
      if (Object.entries(limits).some(([id,value])=>!known.has(id) || !limit(value))) throw Error('Invalid limit in '+name);
    }
    for (const value of Object.values(model.limits.objective ?? {})) if (!limit(value)) throw Error('Invalid objective limit');
  }
  return model;
}

/** Compare only like-for-like states at registered nodes and the first control. */
export function compareModelRuns(model: ModelContract, a: ModelSeries, b: ModelSeries) {
  validateModel(model);
  const max = (name: 'states' | 'controls') => model[name].map((channel, column) => {
    const nodes = name === 'states' ? model.timeGrid.length : 1;
    let difference = 0, node = 0;
    for (let i = 0; i < nodes; i++) {
      const left = a[name][i]?.[column], right = b[name][i]?.[column];
      if (!Number.isFinite(left) || !Number.isFinite(right)) return {...channel, difference:null, node:i, limit:model.limits?.[name]?.[channel.id]};
      let delta = Math.abs(right! - left!);
      if (channel.period) { delta %= channel.period; delta = Math.min(delta, channel.period - delta); }
      if (delta > difference) { difference = delta; node = i; }
    }
    return {...channel, difference, node, limit:model.limits?.[name]?.[channel.id]};
  });
  const states = max('states'), controls = max('controls');
  const rule = model.limits?.objective;
  const bound = rule?.absolute !== undefined && rule.relative !== undefined ?
      rule.absolute + rule.relative * Math.abs(a.objective) : undefined;
  const objective = {difference:Math.abs(b.objective-a.objective), limit:bound};
  const rows = [...states,...controls];
  const shape = (series:ModelSeries) => series.states.length === model.timeGrid.length &&
      series.controls.length === model.timeGrid.length-1 &&
      series.states.every(row=>row.length===model.states.length && row.every(Number.isFinite)) &&
      series.controls.every(row=>row.length===model.controls.length && row.every(Number.isFinite));
  const comparable = shape(a) && shape(b) && Number.isFinite(objective.difference);
  const exceeded = rows.some(row=>row.difference!==null && row.limit!==undefined && row.difference>row.limit) ||
    bound !== undefined && objective.difference>bound;
  const complete = bound !== undefined && rows.every(row=>row.difference!==null && row.limit!==undefined);
  const status = !comparable ? 'unverified' : exceeded ? 'failed' : complete ? 'passed' : 'unverified';
  return {status, states, controls, objective};
}
