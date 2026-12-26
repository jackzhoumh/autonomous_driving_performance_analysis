import {$} from './ui';
import {sectionLinks,type SectionLink} from './section-links';
import { t } from '../base/i18n/i18n';

type Destination = HTMLElement | SVGSVGElement;
const sections = ':is(h3, h4, [data-jump]):not([data-jump-ignore])';

function visibleTarget(node: Destination) {
  if (!node.getClientRects().length || (node.hasAttribute('data-jump-content') && !node.textContent?.trim())) return false;
  for (let details = node.closest('details:not([open])'); details; details = details.parentElement?.closest('details:not([open])') ?? null) {
    if (!details.querySelector(':scope > summary')?.contains(node)) return false;
  }
  return true;
}

function sectionLabel(node: Destination) {
  const key = node.dataset.jump, name = key ? t(key) : node.textContent?.trim();
  const heading = node.closest('.runtime-state-card')?.querySelector('[data-part="componentName"]');
  return heading && heading !== node ? [heading.textContent, name].filter(Boolean).join(' · ') : name;
}

/** A directory for one scroll surface. Observe section structure, not SVG nodes or table rows. */
export class SectionNavigation {
  private panel?: HTMLElement;
  private targets: Destination[] = [];
  private links: SectionLink[] = [];
  private active = -1;
  private readonly renderLinks: ReturnType<typeof sectionLinks>;
  private landed?: { index: number; position: number };
  private serial = 0;
  private frame = 0;
  private needsList = false;
  private readonly structure = new MutationObserver(() => this.schedule(true));
  private readonly layout: HTMLElement;
  private readonly list: HTMLElement;
  private readonly size: ResizeObserver;

  constructor(private nav: HTMLElement, private scroller?: HTMLElement, private sticky?: HTMLElement) {
    this.layout = nav.parentElement!;
    this.list = nav.querySelector('div')!;
    this.size = new ResizeObserver(() => this.resize());
    this.size.observe(this.layout);
    if (sticky) this.size.observe(sticky);
    if (scroller) this.size.observe(scroller);
    window.addEventListener('resize', () => this.resize());
    (scroller ?? window).addEventListener('scroll', () => this.schedule(false), { passive: true });
    this.renderLinks = sectionLinks(this.list,scroller,index=>this.jump(index));
  }

  show(panel?: HTMLElement) {
    this.panel = panel;
    this.landed = undefined;
    this.resize();
    this.refresh();
  }

  private resize() {
    const wide = !!this.panel && innerHeight >= 600 && this.layout.clientWidth >= (this.scroller ? 900 : 1100);
    if (this.layout.classList.contains('with-section-nav') !== wide) {
      this.layout.classList.toggle('with-section-nav', wide);
      this.schedule(true);
    }
    if (this.sticky) this.sticky.parentElement!.style.setProperty('--navigation-height', this.sticky.getBoundingClientRect().height + 'px');
    if (this.scroller?.clientHeight) this.layout.style.setProperty('--section-height', (this.scroller.clientHeight - 8) + 'px');
    this.schedule(false);
  }

  private schedule(list: boolean) {
    this.needsList ||= list;
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.needsList) { this.needsList = false; this.refresh(); }
      else this.highlight();
    });
  }

  refresh() {
    this.structure.disconnect();
    if (!this.panel || (this.scroller && !this.layout.classList.contains('with-section-nav'))) return;
    const candidates = [...this.panel.querySelectorAll<Destination>(sections)];
    const watch = new Set<Element>(this.panel.querySelectorAll('[data-jump-list]'));
    for (const node of candidates) {
      for (let parent: Element | null = node; parent && parent !== this.panel; parent = parent.parentElement) watch.add(parent);
    }
    for (const node of watch) this.structure.observe(node, {
      attributes: true, attributeFilter: ['hidden', 'open'],
      childList: node.matches('[data-jump-list], [data-jump-content], h3, h4, summary'),
    });
    const targets = candidates.filter(node => visibleTarget(node) && sectionLabel(node));
    const labels = [t('返回顶部'), ...targets.map(node => sectionLabel(node)!)];
    if (this.targets.length !== targets.length || targets.some((node, i) => node !== this.targets[i])) this.landed = undefined;
    this.targets = targets;
    this.links = labels.map((label,i)=>{
      const target = targets[i-1];
      if (target && !target.id) target.setAttribute('id', this.nav.id + '-section-' + ++this.serial);
      return {id:target?.id ?? (this.scroller ? this.panel!.id : $('workspaceHeader').id), label};
    });
    if (!this.scroller) {
      const quick = $<HTMLSelectElement>('quickSections');
      quick.replaceChildren(new Option(t('目录'),''), ...this.links.map((link,i)=>new Option(link.label,String(i))));
      quick.onchange = () => {
        if (quick.value === '') return;
        this.jump(Number(quick.value));
        quick.value = '';
      };
    }
    this.active = -1;
    this.highlight();
  }

  private position() { return this.scroller?.scrollTop ?? window.scrollY; }
  private readingTop() {
    if (this.scroller) return this.scroller.getBoundingClientRect().top + 4;
    const top = parseFloat(getComputedStyle(this.nav).top);
    return Number.isFinite(top) ? top : (this.sticky?.getBoundingClientRect().bottom ?? 0) + 14;
  }

  private jump(index: number) {
    if (index < 0) return;
    const target = this.targets[index - 1];
    const top = target ? this.position() + target.getBoundingClientRect().top - this.readingTop() : 0;
    (this.scroller ?? window).scrollTo({ top, behavior: 'instant' });
    this.landed = { index, position: this.position() };
    this.highlight();
  }

  private highlight() {
    if (!this.panel || !this.layout.classList.contains('with-section-nav')) return;
    const position = this.position();
    let active = 0;
    if (this.landed && Math.abs(position - this.landed.position) <= 1) active = this.landed.index;
    else {
      this.landed = undefined;
      if (position > 0) {
        const edge = this.readingTop() + 2;
        for (const [i, node] of this.targets.entries()) if (node.getBoundingClientRect().top <= edge) active = i + 1;
        const viewport = this.scroller?.clientHeight ?? innerHeight;
        if (position + viewport >= (this.scroller ?? document.documentElement).scrollHeight - 1) active = this.targets.length;
      }
    }
    if (active !== this.active) {
      this.active = active;
      const offset = this.scroller ? 4 : this.readingTop();
      this.renderLinks(this.links,active,Number.isFinite(offset) ? offset : 0);
    }
  }
}
