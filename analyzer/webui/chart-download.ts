import {download} from '../../components/security/download';
import {logFailure} from '../../components/logging/runtime-log';
import {errorNotice} from '../../base/i18n/i18n';
import {showStatus} from './appearance';
import {trackButtonWork} from './logging/button-timing';
import {$} from '../../ui/ui';

let generation=0, observing=false;
export function bindChartDownload(button:HTMLElement, filename:string, snapshot:()=>Promise<string|undefined>) {
  if (!observing) {
    window.centuryAccess.onLock(scope=>{if (scope==='page') generation++;});
    observing=true;
  }
  button.onclick=()=>{
    if (button.matches(':disabled') || !window.centuryAccess.allowed('page')) return;
    const token=generation;
    void trackButtonWork(snapshot().then(svg=>{
      if (svg === undefined) return;
      if (generation!==token || !window.centuryAccess.allowed('page')) throw new DOMException('Export cancelled','AbortError');
      download(filename,svg,'image/svg+xml');
    })).catch(error=>{
      if (error instanceof DOMException && error.name==='AbortError') return;
      logFailure(error,{operation:'chartExport'});
      $('error').hidden=false;showStatus('error',errorNotice(error));
    });
  };
}
