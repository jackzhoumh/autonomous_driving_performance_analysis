/** Explicit choices only. Responsive overrides never replace saved preferences. */
export interface WorkbenchLayout {
  mode:'standard'|'compact'|'focus';
  sidebar:number;
  collapsed:boolean;
  inspector:number;
  pane:'directory'|'cycle'|'readings'|'sources'|'hidden';
}

export function normalizeWorkbench(value:unknown):WorkbenchLayout {
  const p = (value && typeof value === 'object' ? value : {}) as Partial<WorkbenchLayout>;
  const width = (size:number|undefined, min:number, max:number, fallback:number) =>
    typeof size === 'number' && Number.isFinite(size) ? Math.min(max,Math.max(min,Math.round(size))) : fallback;
  return {
    mode:p.mode === 'compact' || p.mode === 'focus' ? p.mode : 'standard',
    sidebar:width(p.sidebar,160,260,184),
    collapsed:p.collapsed === true,
    inspector:width(p.inspector,260,420,300),
    pane:p.pane === 'cycle' || p.pane === 'readings' || p.pane === 'sources' || p.pane === 'hidden' ? p.pane : 'directory',
  };
}
