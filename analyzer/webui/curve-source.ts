import {t} from '../../base/i18n/i18n';
import {qualityLabels} from './page-state';
import type {AnalysisProfile, CycleView, Quality} from '../../components/contracts/types';

export function sourceText(parts: readonly (string | undefined)[]) {
  const lines = new Set(parts.flatMap(part => part?.split('\n').filter(Boolean) ?? []));
  const ranges = new Map<string, string[]>();
  for (const line of lines) {
    const match = /^(acadoVariables\.\w+)\[\d+\](\[\d+\])$/.exec(line);
    if (!match) continue;
    const field = match[1] + '[]' + match[2];
    const nodes = ranges.get(field) ?? [];
    nodes.push(line);
    ranges.set(field, nodes);
  }
  for (const nodes of ranges.values()) {
    if (nodes.length < 4) continue;
    nodes.forEach(node => lines.delete(node));
    lines.add(nodes[0] + ' … ' + nodes[nodes.length - 1] + ' (' + nodes.length + ')');
  }
  return [...lines].join('\n');
}

/** Associate each distinct extraction or reconstruction path with the quality of the nodes using it. */
export function qualitySources<T extends {quality:Quality}>(samples:readonly T[], path:(sample:T)=>string) {
  const grouped = new Map<Quality,Set<string>>();
  for (const sample of samples) {
    const paths = grouped.get(sample.quality) ?? new Set<string>();
    paths.add(path(sample)); grouped.set(sample.quality,paths);
  }
  return [...grouped].map(([quality,paths])=>t(qualityLabels[quality])+' · '+sourceText([...paths]));
}

export function cycleSource(cycle: CycleView | undefined, roles: string[], details: (string | undefined)[], unit: string) {
  if (!cycle) return t('打开数据包后，选择控制周期查看。');
  const sources = cycle.associations.filter(a => roles.includes(a.role) && a.messageId);
  return sourceText([t('控制序号 {0}', cycle.meta.seq ?? '—'),
    ...cycle.associations.filter(a=>roles.includes(a.role) && (!a.messageId || a.stale)).map(a=>[a.role,t(a.stale?'消息已过期':'未记录'),a.topic].filter(Boolean).join(' · ')),
    ...sources.map(a => [a.file, a.topic, a.sequence === undefined ? '' : '#' + a.sequence].filter(Boolean).join(' · ')),
    ...details, t('单位：{0}', unit)]);
}

export function bindingPaths(profile: AnalysisProfile, keys: string[]) {
  return keys.map(key => profile.bindings[key]).filter(b => b?.path)
    .map(b => b.path + (b.unit ? ' (' + b.unit + ')' : ''));
}
