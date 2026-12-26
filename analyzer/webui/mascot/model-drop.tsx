import {FileZipOutlined} from '@ant-design/icons';
import {useEffectEvent, useLayoutEffect, useState} from 'react';
import {createPortal} from 'react-dom';
import {t} from '../../../base/i18n/i18n';

interface ModelDropProps {
  container: HTMLElement;
  busy: boolean;
  onFiles(files: File[]): void;
}

/** The panel stays mounted when switching tabs, so check the live dialog on every drop. */
export function ModelDrop({container, busy, onFiles}: ModelDropProps) {
  const [active, setActive] = useState(false);
  const dialog = container.closest('dialog');
  const panel = container.closest<HTMLElement>('[role="tabpanel"]');
  const receive = useEffectEvent(onFiles);

  useLayoutEffect(() => {
    if (!dialog || !panel || busy) {
      setActive(false);
      return;
    }
    const controller = new AbortController();
    const options = {signal: controller.signal, capture: true};
    let leaveFrame = 0;
    function clear() {
      cancelAnimationFrame(leaveFrame);
      setActive(false);
    }
    const eligible = () => dialog.open && !panel.closest('[hidden],[inert]') &&
      !Array.from(document.querySelectorAll('dialog:modal')).some(other => other !== dialog) &&
      window.centuryAccess.allowed('settings');

    const handle = (event: DragEvent) => {
      const data = event.dataTransfer;
      if (!data || (!data.types.includes('Files') && !data.files.length)) return;
      // A native modal retargets backdrop events to the dialog itself.
      if (event.target === dialog) {
        const box = dialog.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX >= box.right ||
            event.clientY < box.top || event.clientY >= box.bottom) {
          clear();
          return;
        }
      }
      if (!eligible()) { clear(); return; }
      event.preventDefault();
      event.stopPropagation();
      cancelAnimationFrame(leaveFrame);
      if (event.type === 'drop') {
        clear();
        receive(Array.from(data.files));
      } else {
        data.dropEffect = 'copy';
        setActive(true);
      }
    };
    for (const type of ['dragenter', 'dragover', 'drop'] as const) dialog.addEventListener(type, handle, options);
    dialog.addEventListener('dragleave', event => {
      if (event.relatedTarget instanceof Node && dialog.contains(event.relatedTarget)) return;
      // Some browsers omit relatedTarget when crossing child controls.
      cancelAnimationFrame(leaveFrame);
      leaveFrame = requestAnimationFrame(clear);
    }, options);
    dialog.addEventListener('close', clear, options);
    window.addEventListener('dragend', clear, options);
    window.addEventListener('blur', clear, options);
    window.addEventListener('keydown', event => { if (event.key === 'Escape') clear(); }, options);
    document.addEventListener('focusin', event => {
      if (event.target instanceof Element && event.target.closest('dialog') !== dialog) clear();
    }, options);
    const visibility = new MutationObserver(clear);
    visibility.observe(panel, {attributes: true, attributeFilter: ['hidden']});
    visibility.observe(dialog, {attributes: true, attributeFilter: ['open']});
    return () => {
      controller.abort();
      visibility.disconnect();
      cancelAnimationFrame(leaveFrame);
    };
  }, [dialog, panel, busy]);

  return active && dialog && createPortal(
    <div className="mascot-drop-overlay" data-mascot-drop="" role="status">
      <div>
        <FileZipOutlined aria-hidden />
        <strong>{t('松开即可导入 Live2D 模型压缩包，支持多个 ZIP')}</strong>
      </div>
    </div>, dialog);
}
