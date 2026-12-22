import {
  finalStateId, initialStateId, type StateEdge, type StateNode,
} from '../../../../components/analysis/runtime_state/state-machine';

interface Point { x: number; y: number; }
type Measure = (text: string, title: boolean) => number;
interface TextBlock { lines: string[]; title: boolean; activity: boolean; }
export interface StateBox extends Point {
  state: StateNode;
  width: number;
  height: number;
  blocks: TextBlock[];
}
interface Route {
  edge: StateEdge;
  from: number;
  to: number;
  side: number;
  lane: number;
  label: string;
  labelWidth: number;
  labelX: number;
  row: number;
  gap: number;
  startPort: number;
  endPort: number;
}

export const isPseudostate = (id: string) => id === initialStateId || id === finalStateId;
export const transitionRef = (index: number) => 'T' + String(index + 1).padStart(2, '0');
export const stateTitleFont = '600 15px system-ui, sans-serif';
export const stateBodyFont = '400 13px system-ui, sans-serif';
export const titleLineHeight = 20;
export const bodyLineHeight = 18;
const activityPattern = /^(entry|do|exit)\s*\//i;
const segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'});

// Preserve explicit lines and wrap whole words where possible, including long CJK
// strings and identifiers without whitespace. Keep combining characters together.
function wrapText(value: string, limit: number, measure: (value: string) => number) {
  const lines: string[] = [];
  for (const paragraph of value.split(/\r\n?|\n/)) {
    let line = '';
    for (const word of paragraph.match(/\s+|\S+/gu) ?? []) {
      if (measure(line + word) <= limit) { line += word; continue; }
      if (line.trimEnd()) lines.push(line.trimEnd());
      line = word.trimStart();
      if (measure(line) <= limit) continue;
      line = '';
      for (const {segment} of segmenter.segment(word.trimStart())) {
        if (line && measure(line + segment) > limit) { lines.push(line); line = ''; }
        line += segment;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

function arrangeRoutes(states: StateNode[], edges: StateEdge[], measure: Measure) {
  const index = new Map(states.map((state, i) => [state.id, i]));
  const lanes = new Map<number, number[]>([[-1, []], [1, []]]);
  const ports = states.map(() => new Map<number, {route: Route; start: boolean; peer: number}[]>());
  const routes: Route[] = edges.map((edge, i) => {
    const from = index.get(edge.from)!, to = index.get(edge.to)!;
    const label = transitionRef(i) + (edge.disabled ? ' [false]' : '');
    return {edge, from, to, side: to === from + 1 ? 0 : to >= from ? -1 : 1,
      lane: 0, label, labelWidth: Math.ceil(measure(label, false)) + 8, labelX: 0, row: 0,
      gap: from === to ? from : Math.floor((from + to - 1) / 2), startPort: .5, endPort: .5};
  });
  // Disjoint vertical spans can share a rail. Attach incident arrows to distinct ports.
  for (const route of routes.filter(r => r.side).sort((a,b) =>
    Math.min(a.from,a.to) - Math.min(b.from,b.to) || Math.max(a.from,a.to) - Math.max(b.from,b.to))) {
    const ends = lanes.get(route.side)!;
    const low = Math.min(route.from, route.to);
    const free = ends.findIndex(end => end < low);
    route.lane = free < 0 ? ends.length : free;
    ends[route.lane] = Math.max(route.from, route.to);
    for (const start of [true, false]) {
      if (!start && route.from === route.to) continue;
      const sides = ports[start ? route.from : route.to];
      const group = sides.get(route.side) ?? [];
      group.push({route, start, peer: start ? route.to : route.from});
      sides.set(route.side, group);
    }
  }
  const portCounts = ports.map(sides => {
    let count = 0;
    for (const group of sides.values()) {
      count = Math.max(count, group.length);
      group.sort((a,b) => a.peer - b.peer).forEach(({route, start}, i) => {
        const fraction = (i + 1) / (group.length + 1);
        if (start) route.startPort = fraction;
        else route.endPort = fraction;
      });
    }
    return count;
  });
  return {routes, lanes, portCounts};
}

export function stateDiagramLayout(states: StateNode[], edges: StateEdge[], width: number, measure: Measure) {
  const ordered = [...states.filter(s => s.id === initialStateId), ...states.filter(s => !isPseudostate(s.id)),
    ...states.filter(s => s.id === finalStateId)];
  const {routes, lanes, portCounts} = arrangeRoutes(ordered, edges, measure);
  const margin = Math.min(16, width * .04);
  const inside = width - 2 * margin;
  const railWidth = (side: number) => Math.min(inside * .26, lanes.get(side)!.length * 25);
  const boxLimit = inside - 2 * Math.max(railWidth(-1), railWidth(1));
  const padding = Math.min(12, boxLimit / 6);
  const textLimit = Math.max(1, boxLimit - 2 * padding);
  const widest = (value: string, title: boolean) =>
    value.split(/\r\n?|\n/).reduce((max,line) => Math.max(max,measure(line,title)), 0);
  const compact = width < 900 || ordered.some(s => !isPseudostate(s.id) &&
    (widest(s.label, true) > textLimit || s.actions.some(a => widest(a, false) > textLimit)));
  const boxes: StateBox[] = ordered.map((state, i) => {
    if (isPseudostate(state.id)) {
      const size = state.id === initialStateId ? 14 : 22;
      return {state, x: width / 2, y: 0, width: size, height: size, blocks: []};
    }
    const actions = compact ? state.actions.filter(a => activityPattern.test(a.trim())).slice(0, 1) : state.actions;
    const blocks = [state.label, ...actions].map((value, j) => ({
      lines: wrapText(value, textLimit, text => measure(text, j === 0)),
      title: j === 0, activity: j > 0 && activityPattern.test(value.trim()),
    }));
    let contentWidth = 0, contentHeight = 16 + (actions.length ? 9 : 0);
    for (const block of blocks) {
      for (const line of block.lines) contentWidth = Math.max(contentWidth, measure(line, block.title));
      contentHeight += block.lines.length * (block.title ? titleLineHeight : bodyLineHeight);
    }
    const boxWidth = Math.min(boxLimit, Math.max(108, Math.ceil(contentWidth + padding * 2)));
    return {state, x: width / 2, y: 0, width: boxWidth, height: Math.max(contentHeight, 16 + 8 * portCounts[i]), blocks};
  });
  const half = boxes.reduce((max, box) => Math.max(max, box.width / 2), 0);
  const trackX = (r: Route) => width / 2 + r.side * (half + railWidth(r.side) * (r.lane + 1) / lanes.get(r.side)!.length);
  // Captions share a row only when their actual horizontal extents are disjoint.
  const rows = boxes.map(() => [] as [number, number][][]);
  for (const route of routes) {
    const radius = route.labelWidth / 2;
    const anchor = route.side ? trackX(route) : width / 2 + radius + 6;
    route.labelX = Math.max(radius + 2, Math.min(width - radius - 2, anchor));
    const slot = rows[route.gap], left = route.labelX - radius - 3, right = route.labelX + radius + 3;
    const available = slot.findIndex(row => row.every(([a,b]) => right < a || left > b));
    route.row = available < 0 ? slot.length : available;
    (slot[route.row] ??= []).push([left, right]);
  }
  let cursor = 15;
  boxes.forEach((box, i) => {
    box.y = cursor + box.height / 2;
    cursor += box.height;
    if (i + 1 < boxes.length || rows[i].length) cursor += 16 + Math.max(1, rows[i].length) * 23;
  });
  const paths = routes.map(route => {
    const from = boxes[route.from], to = boxes[route.to], side = route.side;
    const labelY = boxes[route.gap].y + boxes[route.gap].height / 2 + 19 + 23 * route.row;
    let points: Point[];
    if (!side) {
      points = [{x: from.x, y: from.y + from.height / 2 + 1}, {x: to.x, y: to.y - to.height / 2 - 2}];
    } else {
      const x = trackX(route);
      const startY = from.y + (route.startPort - .5) * (from.height - 10);
      points = [{x: from.x + side * (from.width / 2 + 1), y: startY}, {x, y: startY}];
      if (from === to) {
        const dock = from.x + side * from.width * .30;
        points.push({x, y: labelY}, {x: dock, y: labelY}, {x: dock, y: from.y + from.height / 2 + 2});
      } else {
        const endY = to.y + (route.endPort - .5) * (to.height - 10);
        points.push({x, y: endY}, {x: to.x + side * (to.width / 2 + 2), y: endY});
      }
    }
    return {edge: route.edge, points, label: route.label, labelX: route.labelX, labelY, labelWidth: route.labelWidth};
  });
  return {boxes, paths, width, height: cursor + 15, compact};
}

/** Orthogonal segments with rounded corners and a straight tangent at each arrowhead. */
export function roundedPath(points: Point[]) {
  let path = 'M ' + points[0]!.x + ' ' + points[0]!.y;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i-1]!, here = points[i]!, next = points[i+1]!;
    const r = Math.min(7, Math.hypot(prev.x-here.x, prev.y-here.y)/2, Math.hypot(next.x-here.x, next.y-here.y)/2);
    path += ' L ' + (here.x + Math.sign(prev.x-here.x)*r) + ' ' + (here.y + Math.sign(prev.y-here.y)*r)
      + ' Q ' + here.x + ' ' + here.y + ' ' + (here.x + Math.sign(next.x-here.x)*r) + ' ' + (here.y + Math.sign(next.y-here.y)*r);
  }
  return path + ' L ' + points.at(-1)!.x + ' ' + points.at(-1)!.y;
}
