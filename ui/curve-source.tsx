import {Popover, Tooltip} from 'antd';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {AntProvider} from './ant-provider';

interface HintPanel {
  content?: HTMLElement;
  show(): void;
  hide(): void;
  allowed?(): boolean;
}
const panels = new WeakMap<Element, HintPanel>();
export function registerHintPanel(trigger: HTMLElement | SVGElement, panel: HintPanel) {
  trigger.dataset.hintPanel = '';
  panels.set(trigger, panel);
  return () => { closeHintPanel(trigger); panels.delete(trigger); delete trigger.dataset.hintPanel; };
}
export function openHintPanel(trigger: HTMLElement | SVGElement) {
  trigger.dispatchEvent(new CustomEvent('show-feature-hint', {bubbles:true}));
}
export function closeHintPanel(trigger: HTMLElement | SVGElement) {
  trigger.dispatchEvent(new CustomEvent('hide-feature-hint', {bubbles:true}));
}

const actions = '[data-guide-open],[data-help],[data-curve-source],button,input:not([type="hidden"]),textarea,select,summary,a[href],[role="tab"],[role="option"],[role="menuitem"],[role="slider"],[role="switch"],[role="combobox"],[role="checkbox"],[role="button"],[data-hint-title],[title]';
/** Native forms, React controls and dynamically rebuilt legends share one gesture and one overlay. */
export function installFeatureHints(workspace: HTMLElement, delaySeconds: () => number, describe: (node: HTMLElement) => string) {
  const host = document.createElement('div');
  host.dataset.curveSourceHost = ''; host.style.display = 'contents';
  workspace.append(host);
  const root = createRoot(host);
  let active: HTMLElement | undefined, pending: HTMLElement | undefined, timer = 0, leaving = 0;
  let mouse: {x:number;y:number} | undefined;
  let restoring = false;
  let keyboard = true, sticky = false, content = '';
  let description: {trigger: HTMLElement; id: string} | undefined;
  let panel: HintPanel | undefined, placeholder: Comment | undefined;
  let press: {id:number; x:number; y:number; target:HTMLElement; start:number; delay:number; shown:boolean} | undefined;
  let consumed: HTMLElement | undefined, pointerTarget: HTMLElement | undefined;
  const touches = new Set<number>();
  const signal = new AbortController();
  const events = {capture:true, signal:signal.signal};
  function targetOf(raw: EventTarget | null) {
    if (!(raw instanceof Element) || !workspace.contains(raw)) return;
    if (raw.closest('[data-guide-document],[data-hint-content]')) return;
    const rich = raw.closest<HTMLElement>('[data-hint-panel]');
    if (rich) return panels.get(rich)?.allowed?.() === false ? undefined : rich;
    const curve = raw.closest<HTMLElement>('[data-curve-source]');
    if (curve) return curve;
    const label = raw.closest('label');
    const node = raw.closest<HTMLElement>(actions);
    if (label && (!node || !label.contains(node))) return label.control ?? label.querySelector<HTMLElement>(actions) ?? label;
    return node ?? undefined;
  }
  function clearPending() { clearTimeout(timer); clearTimeout(leaving); pending = undefined; }
  function hide() {
    clearPending();
    sticky = false;
    observer.disconnect();
    if (!active) return;
    const previousPanel=panel, previousPlaceholder=placeholder, previousDescription=description;
    // Moving a focused control out of a portal can synchronously dispatch focusout.
    description = undefined; active = undefined; panel = undefined; placeholder = undefined;
    if (previousDescription) {
      const {trigger, id} = previousDescription;
      const keep = (trigger.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(v => v && v !== id);
      if (keep.length) trigger.setAttribute('aria-describedby', keep.join(' '));
      else trigger.removeAttribute('aria-describedby');
    }
    if (previousPanel) {
      previousPanel.hide();
      if (previousPanel.content) {
        previousPanel.content.hidden = true;
        previousPlaceholder?.replaceWith(previousPanel.content);
      }
    }
    root.render(null);
  }
  function valid(node: HTMLElement) {
    if (!node.isConnected || node.closest('[hidden],[inert]') || !node.getClientRects().length) return false;
    const dialogs=document.querySelectorAll('dialog:modal'), top=dialogs[dialogs.length-1];
    return !top || top.contains(node);
  }
  function draw() {
    if (!active || (panel && !panel.content)) return;
    const node = active;
    const rect = (node.closest('[data-hint-anchor]') ?? node).getBoundingClientRect();
    const container = active.closest<HTMLElement>('dialog[open],.chart-frame') ?? workspace;
    if (host.parentElement !== container) container.append(host);
    const anchor = <span aria-hidden style={{position:'fixed', pointerEvents:'none', left:rect.left, top:rect.top, width:rect.width, height:rect.height}}/>;
    const rich = panel?.content;
    const height = document.documentElement.clientHeight;
    const above = Math.min(height,Math.max(0,rect.top)), below = Math.min(height,Math.max(0,height-rect.bottom));
    const placement = rich && above>below ? 'top' as const : 'bottom' as const;
    if (rich) {
      // Leave space for Ant's container padding, arrow and viewport edge.
      rich.style.maxHeight = 'min(65dvh, 480px, '+Math.max(48,Math.max(above,below)-36)+'px)';
      rich.style.overflowY = 'auto';
    }
    const props = {open:true, trigger:[] as [], fresh:true, motion:{motionName:''}, placement, getPopupContainer:()=>container};
    flushSync(() => root.render(<AntProvider container={container}>{rich ?
      <Popover {...props} content={<div data-hint-content="" ref={element => {
        if (element && rich.parentElement !== element) element.append(rich);
      }}/>} styles={{root:{maxWidth:'calc(100vw - 16px)'},container:{padding:8}}}>{anchor}</Popover> :
      <Tooltip {...props} styles={{root:{maxWidth:'min(620px, 90vw)',pointerEvents:'none'},
        container:{whiteSpace:'pre-line',overflowWrap:'anywhere'}}}
        title={<div id="curveSourceDetail" tabIndex={-1} data-hint-content="" ref={detail => {
          if (!detail || active !== node) return;
          const trigger = node.matches('input,button,[tabindex],select,textarea') ? node :
            node.querySelector<HTMLElement>('input,button,[tabindex],select,textarea') ?? node;
          const ids = (trigger.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
          trigger.setAttribute('aria-describedby', [...new Set([...ids, detail.id])].join(' '));
          description = {trigger, id: detail.id};
          const overflow = detail.clientHeight > 0 && detail.scrollHeight > detail.clientHeight;
          detail.style.pointerEvents = overflow && (sticky || node.hasAttribute('data-curve-source')) ? 'auto' : 'none';
        }} style={{maxHeight:'58dvh',overflowY:'auto',overscrollBehavior:'contain'}}>{content}</div>}>{anchor}</Tooltip>}</AntProvider>));
  }
  function reveal(node: HTMLElement, pinned = false) {
    clearPending();
    if (!valid(node)) return;
    if (active === node) { sticky ||= pinned; return; }
    hide();
    const rich = panels.get(node);
    content = rich ? '' : describe(node);
    if (!rich && !content) return;
    active = node; sticky = pinned; panel = rich;
    if (rich) {
      if (rich.content) {
        placeholder = document.createComment('');
        rich.content.before(placeholder);
        rich.content.hidden = false;
      }
      rich.show();
    }
    draw();
    observer.observe(workspace,{subtree:true,childList:true,attributes:true,attributeFilter:['open','hidden','inert','data-curve-source','data-signal']});
  }
  const observer = new MutationObserver(() => {
    if (!active) return;
    if (!valid(active)) { hide(); return; }
    if (!panel) {
      const next = describe(active);
      if (next !== content) { content = next; draw(); }
    }
  });
  function arm(node: HTMLElement, wait: number, done: () => void) {
    clearPending(); pending = node;
    if (!wait) { done(); return; }
    // Positive thresholds are strict, including exact integer-millisecond test clocks.
    const since=performance.now();
    const schedule=() => {
      const remaining=wait-(performance.now()-since);
      if (remaining < 0) done();
      else timer=window.setTimeout(schedule,Math.min(2147483647,Math.floor(remaining)+1));
    };
    schedule();
  }
  function insidePanel(node: EventTarget | null) {
    return node instanceof Element && !!node.closest('[data-hint-content]');
  }
  function cancelGesture() { press = undefined; hide(); }
  workspace.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch' || touches.size || insidePanel(e.target)) {
      if (insidePanel(e.target)) clearTimeout(leaving);
      return;
    }
    const samePosition=mouse && mouse.x===e.clientX && mouse.y===e.clientY;
    if (keyboard && samePosition && active?.contains(document.activeElement)) return;
    if (!samePosition) keyboard=false;
    mouse={x:e.clientX,y:e.clientY};
    const node = targetOf(e.target);
    if (!node) return;
    for (const el of [node, e.target instanceof Element ? e.target.closest<HTMLElement>('[title]') : null]) {
      if (el?.title) { el.dataset.hintTitle = el.title; el.removeAttribute('title'); }
    }
    if (node === active || node === pending) { clearTimeout(leaving); return; }
    hide(); arm(node, delaySeconds()*1000, () => reveal(node));
  }, events);
  workspace.addEventListener('pointerout', e => {
    if (e.pointerType === 'touch' || sticky) return;
    const from=targetOf(e.target);
    if (!insidePanel(e.target) && from!==active && from!==pending) return;
    if (keyboard && active?.contains(document.activeElement)) return;
    const next = targetOf(e.relatedTarget);
    if (insidePanel(e.relatedTarget) || (next && (next === active || next === pending))) return;
    if (active) { clearTimeout(leaving); leaving = window.setTimeout(hide,180); }
    else hide();
  }, events);
  document.addEventListener('pointerdown', e => {
    keyboard = false; consumed = undefined;
    if (e.pointerType==='touch') {
      mouse=undefined; touches.add(e.pointerId);
      if (touches.size>1) { cancelGesture(); return; }
    }
    if (insidePanel(e.target)) return;
    const node = targetOf(e.target); pointerTarget = node;
    if (e.pointerType !== 'touch') { if (active !== node) hide(); return; }
    cancelGesture();
    if (touches.size !== 1 || !e.isPrimary || !node) return;
    const gesture = {id:e.pointerId,x:e.clientX,y:e.clientY,target:node,start:performance.now(),delay:delaySeconds()*1000,shown:false};
    press = gesture;
    arm(node,gesture.delay,() => {
      if (press !== gesture) return;
      reveal(node,true); gesture.shown = active === node;
    });
  }, events);
  document.addEventListener('pointermove', e => {
    if (e.pointerType==='mouse') mouse={x:e.clientX,y:e.clientY};
    if (press?.id === e.pointerId && Math.hypot(e.clientX-press.x,e.clientY-press.y) > 8) cancelGesture();
  }, events);
  document.addEventListener('pointerup', e => {
    touches.delete(e.pointerId);
    if (press?.id !== e.pointerId) return;
    const elapsed = performance.now()-press.start;
    if (!press.shown && elapsed > press.delay) reveal(press.target,true);
    if (active === press.target && elapsed > (press.delay || 1000)) consumed = press.target;
    clearPending(); press = undefined;
  }, events);
  document.addEventListener('pointercancel', e => { touches.delete(e.pointerId); cancelGesture(); }, events);
  const suppress = (event: MouseEvent) => {
    const node = targetOf(event.target);
    if ((event.type === 'contextmenu' && press && node === press.target) || (consumed && node === consumed)) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.type === 'click') consumed = undefined;
    }
  };
  for (const kind of ['click','mousedown','mouseup','contextmenu'] as const) document.addEventListener(kind,suppress,events);
  document.addEventListener('keydown', e => {
    keyboard = true;
    if (active && !valid(active)) hide();
    if (e.key === 'Escape' && !active) { clearPending(); return; }
    if (e.key === 'Escape' && active) {
      const returnToTrigger = insidePanel(document.activeElement) || (sticky && panel?.content);
      const restore = returnToTrigger ? active.querySelector<HTMLElement>('button') ?? active : undefined;
      restoring=true;
      try { hide(); restore?.focus({preventScroll:true}); } finally { restoring=false; }
      e.preventDefault(); e.stopImmediatePropagation();
    } else if (e.key === 'ArrowDown' && active && !panel && active.hasAttribute('data-curve-source') && active.contains(e.target as Node)) {
      const details = document.getElementById('curveSourceDetail');
      if (details && details.scrollHeight > details.clientHeight) { e.preventDefault(); details.focus({preventScroll:true}); }
    } else if (e.key === 'Enter' && panel?.content && active === e.target) {
      e.preventDefault(); panel.content.querySelector<HTMLElement>('button,select,input')?.focus();
    }
  }, events);
  workspace.addEventListener('focusin', e => {
    if (restoring) return;
    const previousDialog=e.relatedTarget instanceof Element ? e.relatedTarget.closest('dialog') : null;
    const nextDialog=e.target instanceof Element ? e.target.closest('dialog') : null;
    // Native dialog autofocus and focus restoration are part of opening/closing that layer.
    if (previousDialog!==nextDialog) { hide(); return; }
    const node = targetOf(e.target);
    if (!node) return;
    if (!touches.size && node!==pointerTarget && (node.hasAttribute('data-curve-source') || panels.has(node))) keyboard=true;
    if (keyboard) reveal(node);
  }, events);
  workspace.addEventListener('focusout', e => {
    if (keyboard && !insidePanel(e.relatedTarget) && active !== targetOf(e.relatedTarget)) hide();
  }, events);
  workspace.addEventListener('show-feature-hint', e => { const node = targetOf(e.target); if (node) reveal(node,true); });
  workspace.addEventListener('hide-feature-hint', e => { if (active === e.target || pending === e.target) hide(); });
  window.addEventListener('scroll', e => {
    if (insidePanel(e.target)) return;
    if (keyboard && active && !press && !sticky && active.contains(document.activeElement)) {
      const rect=active.getBoundingClientRect();
      if (valid(active) && rect.bottom>0 && rect.top<innerHeight) draw();
      else hide();
      return;
    }
    const previous=active ?? pending;
    const hovered=mouse && !press && !sticky ? targetOf(document.elementFromPoint(mouse.x,mouse.y)) : undefined;
    cancelGesture();
    // A browser can finish scrolling an element into view after pointerover.
    // Restart dwell when the stationary pointer still hits the same control.
    if (previous && hovered===previous) arm(previous,delaySeconds()*1000,()=>reveal(previous));
  }, events);
  window.addEventListener('resize', () => { if (active) draw(); }, events);
  window.addEventListener('blur', () => { mouse=undefined; touches.clear(); cancelGesture(); }, {signal:signal.signal});
  window.addEventListener('pagehide', e => { if (!e.persisted) { signal.abort(); hide(); root.unmount(); } });
  return hide;
}
