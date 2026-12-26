import {CaretRightOutlined, PauseOutlined, StopOutlined} from '@ant-design/icons';
import {Button, Space, Typography} from 'antd';
import {useLayoutEffect, useRef, useState} from 'react';
import {t} from '../../../base/i18n/i18n';
import {accessOperation} from '../../../components/security/access';
import type {CanvasSize} from '../../../components/mascot/canvas-size';
import type {MascotModelRepository} from '../../../components/mascot/model-store';
import type {MascotModelRecord} from '../../../components/mascot/types';
import {firstFramesFor} from './first-frame';
import type {MascotPanelHostCallbacks, PreviewRenderer} from './protocol';

interface PreviewProps {
  frameKey: string;
  model: MascotModelRecord;
  callbacks: MascotPanelHostCallbacks;
  store: MascotModelRepository;
}

type PreviewState = 'capturing' | 'idle' | 'frameFailed' | 'loading' | 'playing' | 'paused' | 'failed';
interface PreviewControls {
  load(play: boolean): void;
  pause(value: boolean): void;
  stop(): void;
  close(): void;
}

/** A single in-flight render can supply both the still and a requested animation. */
function openPreview(area: HTMLElement, {frameKey, model, callbacks, store}: PreviewProps,
    setState: (state: PreviewState) => void, setSize: (size?: CanvasSize) => void,
    setImage: (url?: string) => void, close: () => void): PreviewControls {
  const {signal} = accessOperation('settings');
  const cache = firstFramesFor(signal);
  let url: string | undefined;
  let task: {play: boolean; capturing: boolean; cancel(): void; pause(value: boolean): void} | undefined;
  const visible = () => !signal.aborted && area.isConnected && !area.closest('[hidden]') &&
    !!area.closest('dialog[open]');
  function show(png: Blob, native: CanvasSize) {
    url = URL.createObjectURL(png);
    setImage(url);
    setSize(native);
  }

  function load(play: boolean) {
    if (!visible()) return;
    if (play) setState('loading');
    if (task) {
      // The user can press Start before the texture read or PNG encoding finishes.
      if (play) task.play = true;
      return;
    }
    if (!play) setState('capturing');
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-label', t('模型预览 {0}', model.name));
    let renderer: PreviewRenderer | undefined;
    let native: CanvasSize | undefined;
    let frame = 0, last = 0, frames = 0;
    let paused = false;
    const resize = new ResizeObserver(fit);
    const request = {play, capturing: !url, cancel, pause(value: boolean) {
      paused = value;
      setState(value ? 'paused' : 'playing');
      schedule();
    }};
    task = request;
    const current = () => task === request && visible();
    function cancel() {
      if (task !== request) return;
      task = undefined;
      cancelAnimationFrame(frame);
      resize.disconnect();
      document.removeEventListener('visibilitychange', schedule);
      canvas.removeEventListener('webglcontextlost', fail);
      canvas.remove();
      renderer?.dispose();
    }
    function fail() {
      if (task !== request) return;
      cancel();
      setState(request.play ? 'failed' : 'frameFailed');
    }
    function fit() {
      if (!renderer || !native || !current()) return;
      const scale = Math.min(area.clientWidth / native.width, area.clientHeight / native.height);
      if (!(scale > 0)) return;
      try {
        renderer.resize(Math.max(1, Math.floor(native.width * scale)), Math.max(1, Math.floor(native.height * scale)));
        renderer.draw(0);
      } catch { fail(); }
    }
    function tick(now: number) {
      if (!current()) { cancel(); return; }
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
      if (current() && !paused && !document.hidden) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    }

    canvas.addEventListener('webglcontextlost', fail);
    const config = {...callbacks.getDraft(), activeModelId: model.id};
    void (async () => {
      const bundle = await store.loadImportedBundle(model.id, current);
      if (!current()) return;
      if (!bundle) throw Error('Missing preview model');
      const instance = await callbacks.createPreview();
      if (!current()) { instance.dispose(); return; }
      renderer = instance;
      native = await instance.load(canvas, bundle, config, current);
      if (!current()) return;
      if (!(native.width > 0 && native.height > 0 && Number.isFinite(native.width + native.height))) {
        throw Error('Invalid preview dimensions');
      }
      setSize(native);
      fit();
      if (!current()) return;
      if (request.capturing) {
        // Capture in the same task as draw(0). WebGL has preserveDrawingBuffer disabled.
        const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png')).catch(() => null);
        if (!current()) return;
        request.capturing = false;
        if (png?.size) {
          show(png, native);
          cache.put(frameKey, {png, native});
        }
      }
      if (!request.play) {
        cancel();
        setState(url ? 'idle' : 'frameFailed');
        return;
      }
      area.append(canvas);
      resize.observe(area);
      document.addEventListener('visibilitychange', schedule);
      setState('playing');
      schedule();
    })().catch(fail);
  }

  signal.addEventListener('abort', close, {once: true});
  const cached = cache.get(frameKey);
  if (cached) {
    show(cached.png, cached.native);
    setState('idle');
  } else load(false);

  return {
    load,
    pause(value) { task?.pause(value); },
    stop() {
      if (task?.capturing) {
        // Stopping a pending animation still lets the requested still image finish.
        task.play = false;
        setState('capturing');
        return;
      }
      task?.cancel();
      setState(url ? 'idle' : 'frameFailed');
    },
    close() {
      signal.removeEventListener('abort', close);
      task?.cancel();
      if (url) URL.revokeObjectURL(url);
      setImage(undefined);
      setSize(undefined);
      setState('capturing');
    },
  };
}

/** The settings tab is hidden, not unmounted, when navigating the dialog. */
export function ModelPreview(props: PreviewProps) {
  const {frameKey, model, store, callbacks} = props;
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<PreviewState>('capturing');
  const [size, setSize] = useState<CanvasSize>();
  const [image, setImage] = useState<string>();
  const action = useRef<PreviewControls | undefined>(undefined);
  const active = state === 'loading' || state === 'playing' || state === 'paused';

  useLayoutEffect(() => {
    const area = host.current!;
    const panel = area.closest<HTMLElement>('[role="tabpanel"]')!;
    const dialog = area.closest('dialog')!;
    const body = document.getElementById('settingsBody')!;
    const layout = area.closest<HTMLElement>('[data-model-details]')!;
    function close() {
      action.current?.close();
      action.current = undefined;
    }
    function sync() {
      if (!dialog.open || panel.hidden || !window.centuryAccess.allowed('settings')) {
        close();
        return;
      }
      const wide = layout.clientWidth >= 640;
      layout.toggleAttribute('data-preview-wide', wide);
      area.style.height = Math.floor(body.clientHeight * (wide ? 0.6 : 0.5)) + 'px';
      if (!action.current && !document.hidden && area.clientWidth && area.clientHeight) {
        action.current = openPreview(area, {frameKey, model, store, callbacks}, setState, setSize, setImage, close);
      }
    }
    const observer = new MutationObserver(sync);
    observer.observe(panel, {attributes: true, attributeFilter: ['hidden']});
    observer.observe(dialog, {attributes: true, attributeFilter: ['open']});
    dialog.addEventListener('close', close);
    window.addEventListener('pagehide', close);
    window.addEventListener('pageshow', sync);
    document.addEventListener('visibilitychange', sync);
    const resize = new ResizeObserver(sync);
    resize.observe(body);
    resize.observe(layout);
    sync();
    return () => {
      observer.disconnect();
      resize.disconnect();
      dialog.removeEventListener('close', close);
      window.removeEventListener('pagehide', close);
      window.removeEventListener('pageshow', sync);
      document.removeEventListener('visibilitychange', sync);
      close();
    };
  }, [frameKey, store, callbacks]);

  return <div className="mascot-preview" data-help="mascot-preview" data-preview-state={state}>
    <div className="mascot-preview-box" ref={host}>
      {image && state !== 'playing' && state !== 'paused' &&
        <img src={image} alt={t('模型首帧 {0}', model.name)}/>}
      {!image && !active && <Typography.Text type={state === 'capturing' ? 'secondary' : 'danger'} role="status">
        {state === 'capturing' ? t('正在生成模型首帧…') :
          state === 'frameFailed' ? t('首帧生成失败，可重试或直接开始预览。') : t('预览失败，请检查模型资源或重试。')}
      </Typography.Text>}
      {!image && state === 'loading' && <Typography.Text type="secondary" role="status">{t('正在加载预览…')}</Typography.Text>}
    </div>
    {image && state === 'failed' && <Typography.Text type="danger" role="alert">
      {t('预览失败，请检查模型资源或重试。')}
    </Typography.Text>}
    {size && <Typography.Text type="secondary">{t('原始画布 {0} × {1} px', Math.round(size.width), Math.round(size.height))}</Typography.Text>}
    <Space wrap>
      {!active ? <>
        <Button data-help="mascot-preview" onClick={() => action.current?.load(true)} icon={<CaretRightOutlined/>}>{t('开始预览')}</Button>
        {!image && state !== 'capturing' && <Button data-help="mascot-preview-retry"
          onClick={() => action.current?.load(false)}>{t('重试首帧')}</Button>}
      </> : <>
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
