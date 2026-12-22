import {loadFeature} from '../../../../ui/feature-loader';
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {createRoot, type Root} from 'react-dom/client';
import {Popover} from 'antd';
import {openHintPanel, registerHintPanel} from '../../../../ui/curve-source';
import {AntProvider} from '../../../../ui/ant-provider';
import {svgElement} from '../../../../ui/svg';
import {t} from '../../../../base/i18n/i18n';
import {finalStateId, initialStateId, type StateEdge, type StateMachine, type StateNode}
  from '../../../../components/analysis/runtime_state/state-machine';
import {keyboardButton} from '../../logging/button-timing';
import {bodyLineHeight, isPseudostate, roundedPath, stateBodyFont, stateDiagramLayout,
  stateTitleFont, titleLineHeight, transitionRef, type StateBox} from './state-machine-layout';


const mermaidStyles = {graph: {height: 'auto', display: 'block', overflow: 'visible', padding: 0,
  border: 0, background: 'transparent'}};
const mermaidActions = {enableZoom: false, enableCopy: false, enableDownload: false};
type Selection = {state?: StateNode; transition?: StateEdge};
type Choose = {state(id: string): void; edge(from: string, to: string): void};
interface Diagram {
  host: HTMLElement;
  title: string;
  machine: StateMachine;
  edges: StateEdge[];
  choose?: Choose;
  selection: Selection;
  highlight?: () => void;
}
const roots = new WeakMap<HTMLElement, Root>();
let diagramVersion = 0;

export function stateLabel(state: StateNode) {
  if (state.id === initialStateId) return t('状态机起点');
  if (state.id === finalStateId) return t('状态机终点');
  return state.label;
}

function label(text: string) {
  return text.replace(/[\r\n]/g, ' ').replace(/[\x22:;&<>#%{}\[\]|\\]/g, c => '#' + c.codePointAt(0) + ';');
}

function definition({machine, edges}: Diagram) {
  const aliases = new Map<string, string>();
  const lines = ['stateDiagram-v2', 'direction TB'];
  for (const [index, state] of machine.states.entries()) {
    const alias = 'S' + index;
    aliases.set(state.id, isPseudostate(state.id) ? '[*]' : alias);
    if (!isPseudostate(state.id)) {
      lines.push('state "' + label(stateLabel(state)) + '" as ' + alias);
      for (const action of state.actions) lines.push(alias + ' : ' + label(action));
    }
  }
  edges.forEach((edge, i) => lines.push(aliases.get(edge.from) + ' --> ' +
    aliases.get(edge.to) + ' : ' + transitionRef(i) + (edge.disabled ? ' [false]' : '')));
  return lines.join('\n');
}

function StateShape({box, choose}: {box: StateBox; choose?: Choose}) {
  const [open, setOpen] = useState(false);
  const node = useRef<SVGGElement>(null);
  useLayoutEffect(() => {
    if (node.current) return registerHintPanel(node.current,{show:()=>setOpen(true),hide:()=>setOpen(false)});
  },[box.state.id]);
  const {state, width, height} = box;
  if (isPseudostate(state.id)) {
    return <g data-state={state.id} className={state.id === finalStateId ? 'state-final' : undefined}
        aria-label={stateLabel(state)}>
      {state.id === finalStateId && <circle r={width / 2} className="state-ring"/>}
      <circle r={7} className="state-pseudonode"/>
    </g>;
  }
  const detail = <div className="state-detail" data-state-detail={state.id} data-hint-content="">
    <div>{t('状态标识')} <code>{state.id}</code></div>
    {!!state.values.length && <div>{t('枚举值')} <code>{state.values.join(' · ')}</code></div>}
    {!!state.actions.length && <ul>{state.actions.map((action,i) => <li key={i}>{action}</li>)}</ul>}
  </div>;
  let top = -height / 2 + 8;
  const titlesEnd = top + box.blocks[0].lines.length * titleLineHeight;
  return <Popover title={state.label} content={detail} trigger={[]} open={open}
      placement="top" destroyOnHidden
      styles={{root: {maxWidth: 'min(26rem, calc(100vw - 24px))', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap'}}}>
    <g ref={node} className="state-node" data-state={state.id} role="button" tabIndex={0} aria-label={state.label}
        aria-description={[...state.values, ...state.actions].join('\n')}
        onClick={() => choose?.state(state.id)}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            keyboardButton(event.currentTarget, event.key, () => { if (node.current) openHintPanel(node.current); choose?.state(state.id); });
          }
        }}>
      <rect x={-width / 2} y={-height / 2} width={width} height={height} rx={8}/>
      {box.blocks.length > 1 && <line className="state-divider" x1={-width / 2} x2={width / 2}
          y1={titlesEnd + 4} y2={titlesEnd + 4}/>}
      {box.blocks.map((block, index) => {
        if (index === 1) top += 9;
        const spacing = block.title ? titleLineHeight : bodyLineHeight;
        const y = top + (block.title ? 15 : 13);
        top += spacing * block.lines.length;
        return <text key={index} className={block.title ? 'state-name' : 'state-activity'}
            data-state-activity={block.activity ? '' : undefined} textAnchor={block.title ? 'middle' : 'start'}
            style={{font: block.title ? stateTitleFont : stateBodyFont}}>
          {block.lines.map((line,i) => <tspan key={i} x={block.title ? 0 : -width / 2 + Math.min(12, width / 6)}
              y={y + spacing * i}>{line}</tspan>)}
        </text>;
      })}
    </g>
  </Popover>;
}

interface BoundEdge { path: SVGPathElement; caption: SVGGElement; }
interface Bindings {
  svg: SVGSVGElement;
  nodesLayer: SVGElement;
  nodes: Map<string, SVGGElement>;
  edges: Map<StateEdge, BoundEdge>;
}

// Keep Mermaid's stable node groups, directed paths and marker IDs. Its unconstrained
// transforms and label rectangles are replaced together by the width-aware layout.
function bindMermaid(svg: SVGSVGElement, diagram: Diagram): Bindings {
  const nodes = new Map<string, SVGGElement>(), edges = new Map<StateEdge, BoundEdge>();
  for (const group of svg.querySelectorAll<SVGGElement>('g[id]')) {
    const regular = /(?:^|-)state-S(\d+)-/.exec(group.id);
    const boundary = /(?:^|-)state-root_(start|end)-/.exec(group.id);
    const id = regular ? diagram.machine.states[Number(regular[1])]?.id :
      boundary && (boundary[1] === 'start' ? initialStateId : finalStateId);
    if (id) { group.replaceChildren(); nodes.set(id, group); }
  }
  const paths = new Map([...svg.querySelectorAll<SVGPathElement>('path[data-id]')].map(path => [path.dataset.id, path]));
  for (const caption of svg.querySelectorAll<SVGGElement>('g[data-id]')) {
    const ref = /^T(\d+)(?:\s*\[false\])?$/.exec(caption.textContent?.trim() ?? '');
    const edge = ref && diagram.edges[Number(ref[1]) - 1], path = paths.get(caption.dataset.id);
    if (!edge || !path) continue;
    const description = [caption.textContent, ...edge.labels].join(' · ');
    caption.replaceChildren();
    caption.dataset.transitionLabel = transitionRef(Number(ref[1]) - 1);
    path.dataset.from = edge.from;
    path.dataset.to = edge.to;
    path.classList.add('state-edge');
    path.classList.toggle('disabled-guard', Boolean(edge.disabled));
    path.prepend(svgElement('title', {}, description));
    if (diagram.choose && !isPseudostate(edge.from) && !isPseudostate(edge.to)) {
      const select = () => diagram.choose!.edge(edge.from, edge.to);
      path.setAttribute('role', 'button');
      path.setAttribute('tabindex', '0');
      path.setAttribute('aria-label', description);
      path.onclick = select;
      caption.onclick = select;
      path.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          keyboardButton(path, event.key, select);
        }
      };
    }
    edges.set(edge, {path, caption});
  }
  const defs = svgElement('defs', {});
  for (const marker of svg.querySelectorAll<SVGMarkerElement>('marker')) {
    if (marker.id.endsWith('barbEnd')) {
      marker.classList.add('state-arrow');
      const tip = marker.querySelector('path')!;
      tip.setAttribute('d', 'M11 3 L19 7 L11 11');
      tip.style.setProperty('fill', 'none', 'important');
      tip.style.setProperty('stroke', 'context-stroke', 'important');
      tip.setAttribute('stroke-width', '1.6');
    }
    defs.append(marker);
  }
  const pathsLayer = svgElement('g', {}), labelsLayer = svgElement('g', {}), nodesLayer = svgElement('g', {});
  for (const {path, caption} of edges.values()) { pathsLayer.append(path); labelsLayer.append(caption); }
  svg.replaceChildren(defs, pathsLayer, labelsLayer, nodesLayer);
  svg.setAttribute('aria-label', diagram.title);
  return {svg, nodesLayer, nodes, edges};
}

function Drawing({diagram}: {diagram: Diagram}) {
  type Module = typeof import('@ant-design/x/es/mermaid');
  const [runtime,setRuntime] = useState<{api?:Module; error?:string}>({});
  const [attempt,setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    diagram.host.setAttribute('aria-busy','true');
    void loadFeature<Module>('diagram').then(api=>{if (active) setRuntime({api});},error=>{
      if (active) { setRuntime({error:String(error)}); diagram.host.setAttribute('aria-busy','false'); }
    });
    return () => { active=false; };
  },[diagram,attempt]);
  const Mermaid=runtime.api?.default;
  const view = useRef<HTMLDivElement>(null);
  const source = useMemo(() => definition(diagram), [diagram]);
  const [frame, setFrame] = useState<{bound: Bindings; layout: ReturnType<typeof stateDiagramLayout>}>();
  const dark = document.documentElement.dataset.theme === 'dark';
  const config = useMemo(() => ({
    securityLevel: 'strict' as const, theme: dark ? 'dark' as const : 'default' as const,
    htmlLabels: false, startOnLoad: false, state: {useMaxWidth: false},
  }), [dark]);

  useLayoutEffect(() => {
    const surface = view.current!;
    const canvas = document.createElement('canvas').getContext('2d')!;
    const measure = (value: string, title: boolean) => {
      canvas.font = title ? stateTitleFont : stateBodyFont;
      return canvas.measureText(value).width;
    };
    let bound: Bindings | undefined, lastWidth = 0;
    function fit() {
      const svg = surface.querySelector('svg'), width = diagram.host.clientWidth;
      if (!svg || !width || (svg === bound?.svg && lastWidth === width)) return;
      if (svg !== bound?.svg) bound = bindMermaid(svg, diagram);
      lastWidth = width;
      const layout = stateDiagramLayout(diagram.machine.states, diagram.edges, width, measure);
      svg.setAttribute('viewBox', '0 0 ' + width + ' ' + layout.height);
      svg.setAttribute('width', String(width));
      svg.setAttribute('height', String(layout.height));
      svg.style.width = '100%';
      svg.style.maxHeight = 'none';
      diagram.host.dataset.density = layout.compact ? 'compact' : 'full';
      for (const box of layout.boxes) {
        const group = bound.nodes.get(box.state.id);
        if (!group) continue;
        if (group.parentNode !== bound.nodesLayer) bound.nodesLayer.append(group);
        group.setAttribute('transform', 'translate(' + box.x + ' ' + box.y + ')');
      }
      for (const item of layout.paths) {
        const entry = bound.edges.get(item.edge);
        if (!entry) continue;
        entry.path.setAttribute('d', roundedPath(item.points));
        entry.caption.setAttribute('transform', 'translate(' + item.labelX + ' ' + item.labelY + ')');
        entry.caption.replaceChildren(svgElement('rect', {x: -item.labelWidth / 2, y: -9, width: item.labelWidth,
          height: 18, rx: 3}), svgElement('text', {'text-anchor': 'middle', y: 4.5}, item.label));
      }
      setFrame({bound, layout});
    }
    const update = new MutationObserver(fit), resize = new ResizeObserver(fit);
    update.observe(surface, {childList: true, subtree: true});
    resize.observe(diagram.host);
    fit();
    return () => { update.disconnect(); resize.disconnect(); };
  }, [diagram]);

  useLayoutEffect(() => {
    if (!frame) return;
    diagram.highlight = () => {
      const {state, transition} = diagram.selection;
      for (const [id, group] of frame.bound.nodes) {
        const node = group.firstElementChild;
        node?.classList.toggle('is-current', id === state?.id);
        node?.classList.toggle('is-previous', id === transition?.from);
        if (id === state?.id) node?.setAttribute('aria-current', 'true');
        else node?.removeAttribute('aria-current');
      }
      for (const [edge, {path, caption}] of frame.bound.edges) {
        path.classList.toggle('is-transition', edge === transition);
        caption.classList.toggle('is-transition', edge === transition);
      }
    };
    diagram.highlight();
    diagram.host.setAttribute('aria-busy', 'false');
    return () => { diagram.highlight = undefined; };
  }, [diagram, frame]);

  // Ant Design X installs mouse panning separately from its zoom action.
  // Leave the native focus, click and vertical page scroll on this fixed-width surface.
  return <><div ref={view} onMouseDownCapture={event => event.stopPropagation()}>
    {Mermaid ? <Mermaid header={null} config={config} styles={mermaidStyles} actions={mermaidActions}>{source}</Mermaid> : runtime.error && <div role="alert">{runtime.error} <button type="button"
      onClick={()=>{setRuntime({});setAttempt(n=>n+1);}}>{t('重试')}</button></div>}</div>{frame?.layout.boxes.map(box => {
    const holder = frame.bound.nodes.get(box.state.id);
    return holder && createPortal(<StateShape box={box} choose={diagram.choose}/>, holder, box.state.id);
  })}</>;
}

export function clearStateDiagram(host: HTMLElement) {
  roots.get(host)?.unmount();
  roots.delete(host);
  host.removeAttribute('aria-busy');
}

export function renderStateDiagram(host: HTMLElement, machine: StateMachine, edges: StateEdge[], title: string, choose?: Choose) {
  const diagram: Diagram = {host, machine, edges, title, choose, selection: {}};
  const root = roots.get(host) ?? createRoot(host);
  roots.set(host, root);
  host.dataset.orientation = 'vertical';
  host.setAttribute('aria-busy', 'true');
  root.render(<AntProvider container={host.closest('article') ?? host}><Drawing key={++diagramVersion} diagram={diagram}/></AntProvider>);
  return (state?: StateNode, transition?: StateEdge) => {
    diagram.selection = {state, transition};
    diagram.highlight?.();
  };
}
