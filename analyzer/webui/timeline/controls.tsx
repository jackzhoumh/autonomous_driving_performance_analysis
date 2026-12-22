import {ConfigProvider,Slider} from 'antd';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {t} from '../../../base/i18n/i18n';
import {AntProvider} from '../../../ui/ant-provider';

import {loadFeature} from '../../../ui/feature-loader';
import {logFailure} from '../../../components/logging/runtime-log';
import type {Glyph, Target} from './rails';
export type {Glyph} from './rails';

export function createTimeSlider(host: HTMLElement, seek: (time: number) => void) {
  const root = createRoot(host);
  return (min: number, max: number, value: number) => flushSync(() => root.render(
    <AntProvider container={host}><ConfigProvider theme={{components:{Slider:{
      controlSize:16,handleSize:12,handleSizeHover:12,handleLineWidth:2,handleLineWidthHover:2,
    }}}}>
      <Slider min={min} max={max > min ? max : min + 1} step={1e-9} value={value}
          disabled={max <= min} onChange={seek} tooltip={{open:false}}
          ariaLabelForHandle={t('主时间轴')} style={{margin:'0 8px'}}/>
    </ConfigProvider></AntProvider>));
}


type Rails = typeof import('./rails');
let runtime: Rails | undefined;
const revisions = new WeakMap<HTMLElement,number>();

function paintRail(host: HTMLElement, empty: boolean, paint: (api: Rails) => void) {
  const revision = (revisions.get(host) ?? 0)+1;
  revisions.set(host,revision);
  if (empty) { runtime?.clearRail(host); return; }
  if (!host.clientWidth || !host.clientHeight) return;
  if (runtime) { paint(runtime); return; }
  void loadFeature<Rails>('rails').then(api=>{
    runtime=api;
    if (revisions.get(host)===revision && host.isConnected) paint(api);
  }).catch(error=>{if (revisions.get(host)===revision) logFailure(error);});
}

export function drawEventRail(host: HTMLElement, glyphs: Glyph[], targets: Target[], top: number) {
  paintRail(host,!glyphs.length && !targets.length,api=>api.drawEventRail(host,glyphs,targets,top));
}
export function drawFaultRail(host: HTMLElement, pixels: Map<number,boolean>) {
  paintRail(host,!pixels.size,api=>api.drawFaultRail(host,pixels));
}
