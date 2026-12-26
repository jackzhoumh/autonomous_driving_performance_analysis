import {CaretRightOutlined, PauseOutlined, StopOutlined} from '@ant-design/icons';
import {Button, Space, Typography} from 'antd';
import {useEffect, useRef, useState} from 'react';
import {t} from '../../../base/i18n/i18n';
import {accessOperation} from '../../../components/security/access';
import type {CanvasSize} from '../../../components/mascot/canvas-size';
import type {MascotModelRepository} from '../../../components/mascot/model-store';
import type {MascotModelRecord} from '../../../components/mascot/types';
import type {MascotPanelHostCallbacks, PreviewRenderer} from './protocol';

interface PreviewProps {
  model: MascotModelRecord;
  callbacks: MascotPanelHostCallbacks;
  store: MascotModelRepository;
}

type PreviewState = 'idle' | 'loading' | 'playing' | 'paused' | 'failed';

/** The settings tab is hidden, not unmounted, when navigating the dialog. */
export function ModelPreview({model, callbacks, store}: PreviewProps) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<PreviewState>('idle');
  const [size, setSize] = useState<CanvasSize>();
  const action = useRef<{pause(value: boolean): void; stop(): void} | undefined>(undefined);
  const active = state === 'loading' || state === 'playing' || state === 'paused';

  useEffect(() => {
    const area = host.current!;
    const panel = area.closest<HTMLElement>('[role="tabpanel"]')!;
    const dialog = area.closest('dialog')!;
    const body = document.getElementById('settingsBody')!;
    const layout = area.closest<HTMLElement>('[data-model-details]')!;
    const stop = () => action.current?.stop();
    const observer = new MutationObserver(() => {
      if (!dialog.open || panel.hidden) stop();
    });
    observer.observe(panel, {attributes: true, attributeFilter: ['hidden']});
    observer.observe(dialog, {attributes: true, attributeFilter: ['open']});
    dialog.addEventListener('close', stop);
    window.addEventListener('pagehide', stop);
    // Keep the upper bound tied to the visible, scrollable settings body.
    const resize = new ResizeObserver(() => {
      const fraction = layout.clientWidth >= 640 ? 0.6 : 0.5;
      layout.toggleAttribute('data-preview-wide', fraction === 0.6);
      area.style.height = Math.floor(body.clientHeight * fraction) + 'px';
    });
    resize.observe(body);
    resize.observe(layout);
    return () => {
      observer.disconnect();
      resize.disconnect();
      dialog.removeEventListener('close', stop);
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, []);

  function start() {
    const area = host.current;
    if (!area || action.current || !window.centuryAccess.allowed('settings')) return;
    const {signal} = accessOperation('settings');
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-label', t('模型预览 {0}', model.name));
    let renderer: PreviewRenderer | undefined;
    let frame = 0, last = 0, frames = 0;
    let stopped = false, paused = false;
    let native: CanvasSize | undefined;
    const current = () => !stopped && !signal.aborted && canvas.isConnected &&
      !area.closest('[hidden]') && !!area.closest('dialog[open]');
    const resize = new ResizeObserver(fit);
    function fit() {
      if (!renderer || !native || !current()) return;
      const scale = Math.min(area!.clientWidth / native.width, area!.clientHeight / native.height);
      if (!(scale > 0)) return;
      try {
        renderer.resize(Math.max(1, Math.floor(native.width * scale)), Math.max(1, Math.floor(native.height * scale)));
        renderer.draw(0);
      } catch { fail(); }
    }
    function stop() {
      if (stopped) return;
      stopped = true;
      cancelAnimationFrame(frame);
      resize.disconnect();
      document.removeEventListener('visibilitychange', schedule);
      signal.removeEventListener('abort', stop);
      canvas.removeEventListener('webglcontextlost', fail);
      canvas.remove();
      renderer?.dispose();
      action.current = undefined;
      setState('idle');
    }
    function fail() {
      if (stopped) return;
      stop();
      setState('failed');
    }
    function tick(now: number) {
      if (!current()) { stop(); return; }
      if (!renderer || paused || document.hidden) return;
      if (now - last >= 1000 / 30) {
        try { renderer.draw(Math.min((now - last) / 1000, 0.05)); }
        catch { fail(); return; }
        last = now;
        canvas.dataset.frames = String(++frames);
      }
      frame = requestAnimationFrame(tick);
    }
    function schedule() {
      cancelAnimationFrame(frame);
      if (!stopped && !paused && !document.hidden && native) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    }
    action.current = {stop, pause(value) {
      paused = value;
      setState(value ? 'paused' : 'playing');
      schedule();
    }};
    setState('loading');
    area.append(canvas);
    signal.addEventListener('abort', stop, {once: true});
    canvas.addEventListener('webglcontextlost', fail);
    document.addEventListener('visibilitychange', schedule);
    const config = {...callbacks.getDraft(), activeModelId: model.id};
    void (async () => {
      const bundle = await store.loadImportedBundle(model.id, current);
      if (!current()) { stop(); return; }
      if (!bundle) throw Error('Missing preview model');
      const instance = await callbacks.createPreview();
      if (!current()) { instance.dispose(); stop(); return; }
      renderer = instance;
      native = await instance.load(canvas, bundle, config, current);
      if (!current()) { stop(); return; }
      if (!(native.width > 0 && native.height > 0 && Number.isFinite(native.width + native.height))) {
        throw Error('Invalid preview dimensions');
      }
      setSize(native);
      resize.observe(area);
      fit();
      if (stopped) return;
      setState('playing');
      schedule();
    })().catch(fail);
  }

  return <div className="mascot-preview" data-help="mascot-preview" data-preview-state={state}>
    <div className="mascot-preview-box" ref={host}>
      {!active && <Typography.Text type={state === 'failed' ? 'danger' : 'secondary'} role="status">
        {state === 'failed' ? t('预览失败，请检查模型资源或重试。') : t('点击下方按钮预览待机动画')}
      </Typography.Text>}
    </div>
    {size && <Typography.Text type="secondary">{t('原始画布 {0} × {1} px', Math.round(size.width), Math.round(size.height))}</Typography.Text>}
    <Space wrap>
      {!active ? <Button data-help="mascot-preview" onClick={start} icon={<CaretRightOutlined/>}>{t('开始预览')}</Button> :
        <>
          <Button data-help="mascot-preview" loading={state === 'loading'}
            icon={state === 'playing' ? <PauseOutlined/> : <CaretRightOutlined/>}
            onClick={() => action.current?.pause(state === 'playing')}>
            {state === 'paused' ? t('继续预览') : state === 'loading' ? t('正在加载预览…') : t('暂停预览')}
          </Button>
          <Button data-help="mascot-preview-stop" icon={<StopOutlined/>} onClick={() => action.current?.stop()}>{t('停止预览')}</Button>
        </>}
    </Space>
  </div>;
}
