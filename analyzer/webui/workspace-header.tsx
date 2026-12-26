import {CloseCircleOutlined, DashboardOutlined, DownOutlined, FolderOpenOutlined, QuestionCircleOutlined, MoonOutlined, SettingOutlined, SunOutlined, SwapOutlined} from '@ant-design/icons';
import {LayoutMenu} from './workbench';
import {Alert, Button, Checkbox, Divider, Popover, Select, Space} from 'antd';
import {useEffect, useRef, useState} from 'react';
import {createPortal, flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import product from '../../base/i18n/product.json';
import {t, type Language} from '../../base/i18n/i18n';
import {AntProvider} from '../../ui/ant-provider';
import type {ReleaseShell} from '../../components/security/release-shell';
import {shellNotice} from '../../base/i18n/release-shell';
import type {InputKind} from '../../components/conversion/conversion-options';

interface HeaderActions {
  pick(kind: InputKind, replace: boolean, recursive: boolean, opener: HTMLButtonElement): void;
  convert(): void;
  settings(): void;
  close(): void;
  setLocale(language: Language): void;
  toggleTheme(): void;
}

interface RecordingPickerProps {
  pick: HeaderActions['pick'];
  busy: boolean;
  loaded: boolean;
}

function RecordingPicker({inHeader, pick, busy, loaded, open, setOpen, recursive, setRecursive}:
    RecordingPickerProps & {inHeader: boolean; open: boolean; setOpen(value: boolean): void;
      recursive: boolean; setRecursive(value: boolean): void}) {
  const [replace, setReplace] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  function toggle(next: boolean) {
    setReplace(false);
    setOpen(next);
  }
  function choose(kind: InputKind) {
    toggle(false);
    const opener = trigger.current;
    if (opener) {
      opener.focus({preventScroll: true});
      pick(kind, replace && loaded, recursive, opener);
    }
  }
  const content = <Space direction="vertical" role="dialog" aria-label={t('添加录包')} aria-hidden={!open} data-hint-anchor=""
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation(); toggle(false); trigger.current?.focus({preventScroll: true});
        }
      }}>
    <Button ref={first} block data-help={replace ? 'replace-recordings' : 'intake-files'}
        onClick={() => choose('file')}>{t(replace ? '用文件更换（可多选）' : '添加文件（可多选）')}</Button>
    <Button block data-help={replace ? 'replace-recordings' : 'intake-directory'}
        onClick={() => choose('directory')}>{t(replace ? '用文件夹更换' : '添加文件夹')}</Button>
    <Checkbox data-help="intake-directory" checked={recursive}
        onChange={event => setRecursive(event.target.checked)}>{t('包含子文件夹')}</Checkbox>
    {loaded && <Button type="link" block data-help="replace-recordings" onClick={() => {
      setReplace(!replace); first.current?.focus({preventScroll: true});
    }}>{t(replace ? '返回追加' : '更换数据集')}</Button>}
  </Space>;
  return <Popover trigger="click" placement={inHeader ? 'bottomLeft' : 'bottom'} content={content} fresh destroyOnHidden
      open={open} onOpenChange={toggle}
      afterOpenChange={visible => { if (visible) first.current?.focus({preventScroll: true}); }}>
    <Button id={inHeader ? 'import' : 'dropzoneImport'} ref={trigger} type="primary" icon={<FolderOpenOutlined aria-hidden/>}
        aria-haspopup="dialog" aria-expanded={open} data-help="recording-picker" disabled={busy}
        onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); toggle(true); } }}>
      {t('添加录包')}<DownOutlined aria-hidden/>
    </Button>
  </Popover>;
}

function RecordingPickers({dropzoneHost, ...props}: RecordingPickerProps & {dropzoneHost: HTMLElement}) {
  const [active, setActive] = useState<'header' | 'dropzone' | null>(null);
  const [recursive, setRecursive] = useState(false);
  useEffect(() => { if (props.busy) setActive(null); }, [props.busy]);
  function button(location: 'header' | 'dropzone') {
    function toggle(open: boolean) {
      if (open) setActive(location);
      else setActive(current => current === location ? null : current);
    }
    return <RecordingPicker {...props} inHeader={location === 'header'} open={!props.busy && active === location}
        recursive={recursive} setRecursive={setRecursive} setOpen={toggle}/>;
  }
  return <>{button('header')}{!props.loaded && createPortal(button('dropzone'), dropzoneHost)}</>;
}

export function createWorkspaceHeader(host: HTMLElement, dropzoneHost: HTMLElement, actions: HeaderActions, shell: ReleaseShell) {
  const root = createRoot(host);
  return (language: Language, dark: boolean, busy: boolean, loaded: boolean, startupDiagnostics: boolean) => {
    flushSync(() => root.render(
      <AntProvider container={host} language={language}>
        {startupDiagnostics && shell !== 'full' && <Alert type="warning" showIcon role="alert" style={{width: '100%'}}
          title={shellNotice[shell][language]}/>}
        <div className="workspace-identity">
          <span className="workspace-mark"><DashboardOutlined aria-hidden/></span>
          <h1>{product[language]}</h1>
        </div>
        <div className="workspace-toolbar">
          <Space wrap size={8} className="workspace-actions">
            <RecordingPickers dropzoneHost={dropzoneHost} pick={actions.pick} busy={busy} loaded={loaded}/>
            <Button id="openConversion" icon={<SwapOutlined aria-hidden/>} onClick={actions.convert}>{t('数据转换')}</Button>
            <LayoutMenu/>
            <Button id="settings" disabled={busy} icon={<SettingOutlined aria-hidden/>} onClick={actions.settings}>{t('设置')}</Button>
            <Button data-guide-open="workspace" icon={<QuestionCircleOutlined aria-hidden/>}>{t('帮助')}</Button>
            <Button id="close" className="workspace-close-btn" icon={<CloseCircleOutlined aria-hidden/>}
                disabled={!loaded && !busy} onClick={actions.close}>{t('关闭数据集')}</Button>
          </Space>
          <Divider orientation="vertical" className="workspace-divider"/>
          <Space size={8} className="workspace-preferences">
            <label htmlFor="language">{t('语言')}</label>
            <span style={{display:'inline-flex', position:'relative'}}>
              <Select virtual={false} id="language" aria-label={t('语言')} value={language} onChange={actions.setLocale}
                  getPopupContainer={trigger => trigger.parentElement!}
                  options={[{value:'zh-CN', label:'中文'}, {value:'en', label:'English'}]}/>
            </span>
            <Button id="theme" type="text" aria-label={t('夜间模式')} aria-pressed={dark} data-help="theme" data-hint-text={t(dark ? '切换到浅色模式' : '切换到夜间模式')}
                icon={dark ? <SunOutlined aria-hidden/> : <MoonOutlined aria-hidden/>}
                onClick={actions.toggleTheme}/>
          </Space>
        </div>
      </AntProvider>));
  };
}
