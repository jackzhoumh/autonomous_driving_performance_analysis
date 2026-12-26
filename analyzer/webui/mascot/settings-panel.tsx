/**
 * Ant Design Mascot settings panel (lazy-loaded via entry/mascot-panel).
 * Fully functional while mascot is disabled so users can organize built-in and imported models
 * without creating any WebGL context or running animation frames.
 */

import {
  CheckCircleFilled,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  FileZipOutlined,
  FolderOpenOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Empty,
  Input,
  InputNumber,
  Popconfirm,
  Segmented,
  Select,
  Slider,
  Space,
  Switch,
  Tag,
  Typography,
} from 'antd';
import {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { errorNotice, setLanguage, t, translate } from '../../../base/i18n/i18n';
import { IndexedDbModelStore, type MascotModelRepository } from '../../../components/mascot/model-store';
import type {ModelDirectoryHandle, ModelSyncResult} from '../../../components/mascot/model-directory';
import {accessOperation} from '../../../components/security/access';
import {
  BUILTIN_CHARACTER_SPECS,
  DEFAULT_MASCOT_CONFIG,
  type MascotConfig,
  type MascotModelRecord,
} from '../../../components/mascot/types';
import { AntProvider } from '../../../ui/ant-provider';
import {folderImportHelp, zipImportHelp} from './import-help';
import {FolderStatus, ImportIssues} from './folder-status';
import {ModelDrop} from './model-drop';
import type { MascotPanelController, MascotPanelHostCallbacks } from './protocol';

function syncLocaleFromDocument(): 'zh-CN' | 'en' {
  const locale = document.documentElement.lang === 'en' ? 'en' : 'zh-CN';
  setLanguage(locale);
  return locale;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function displayModelName(record: MascotModelRecord, locale: 'zh-CN' | 'en'): string {
  if (record.origin === 'builtin') {
    const spec = BUILTIN_CHARACTER_SPECS.find(item => item.id === record.id);
    if (spec) return locale === 'en' ? spec.displayNameEn : spec.displayNameZh;
  }
  return record.name;
}

const SIZE_PRESETS: Readonly<Record<string, { width: number; height: number }>> = {
  small: { width: 180, height: 225 },
  medium: { width: 240, height: 300 },
  large: { width: 320, height: 400 },
};

interface MascotSettingsAppProps {
  readonly container: HTMLElement;
  readonly builtinCatalog: readonly MascotModelRecord[];
  readonly store: MascotModelRepository;
  readonly callbacks: MascotPanelHostCallbacks;
  readonly draft: MascotConfig;
  readonly applied: MascotConfig;
  readonly locale: 'zh-CN' | 'en';
}

function MascotSettingsApp({
  container,
  builtinCatalog,
  store,
  callbacks,
  draft,
  applied,
  locale,
}: MascotSettingsAppProps) {
  const [imported, setImported] = useState<MascotModelRecord[]>([]);
  const [storageBytes, setStorageBytes] = useState(0);
  const folder = useSyncExternalStore(store.subscribeFolder, store.folderSnapshot);
  const [importBusy, setBusy] = useState(false);
  const busy = importBusy || folder.busy;
  const [notice, setNotice] = useState<{
    kind: 'success' | 'error' | 'info' | 'warning'; text: string; detail?: string; result?: ModelSyncResult;
  } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [inspectedId, setInspectedId] = useState<string | null>(null);

  const folderInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const importing = useRef(false);
  const fallbackPicker = useRef(false);
  const listRevision = useRef(0);

  const refreshLibrary = useCallback(async () => {
    const revision = ++listRevision.current;
    const list = await store.listImported();
    if (revision !== listRevision.current) return;
    setImported(list);
    setStorageBytes(list.reduce((sum, item) => sum + item.totalBytes, 0));
    callbacks.onCatalogUpdated(list);
  }, [store, callbacks]);

  useEffect(() => {
    void refreshLibrary();
  }, [refreshLibrary, folder.result]);

  useEffect(() => {
    void store.restoreDirectory().catch(error => {
      const parsed = errorNotice(error);
      setNotice({kind: 'error', text: translate(parsed, locale), detail: parsed.detail});
    });
  }, [store, locale]);

  useEffect(() => {
    callbacks.onSyncNavigation();
  }, [imported.length, inspectedId, draft.activeModelId, callbacks]);

  const allModels = useMemo(() => [...builtinCatalog, ...imported], [builtinCatalog, imported]);
  const selectedModel = useMemo(
    () => allModels.find(item => item.id === draft.activeModelId),
    [allModels, draft.activeModelId],
  );
  const activeOverride = draft.modelOverrides[draft.activeModelId] ?? {};

  const updateDraft = (patch: Partial<MascotConfig>) => {
    callbacks.onDraftChange({ ...draft, ...patch });
  };

  const updateActiveOverride = (patch: Partial<NonNullable<MascotConfig['modelOverrides'][string]>>) => {
    const nextOverride = { ...activeOverride, ...patch };
    for (const key of Object.keys(nextOverride) as (keyof typeof nextOverride)[]) {
      if (nextOverride[key] === undefined || nextOverride[key] === '') delete nextOverride[key];
    }
    const nextOverrides = { ...draft.modelOverrides };
    if (Object.keys(nextOverride).length) nextOverrides[draft.activeModelId] = nextOverride;
    else delete nextOverrides[draft.activeModelId];
    updateDraft({ modelOverrides: nextOverrides });
  };

  const sizePreset = useMemo(() => {
    for (const [key, size] of Object.entries(SIZE_PRESETS)) {
      if (draft.width === size.width && draft.height === size.height) return key;
    }
    return 'custom';
  }, [draft.width, draft.height]);

  type FolderAction = 'choose' | 'reload' | 'authorize' | 'forget' | {folderFiles: File[]};
  const handleImportFiles = async (source: File[] | FolderAction) => {
    // A second drop can arrive before React renders the loading state.
    if ((Array.isArray(source) && !source.length) || importing.current || store.folderSnapshot().busy) return;
    const picker = (window as Window & {showDirectoryPicker?: (options: {
      mode: 'read'; id: string;
    }) => Promise<ModelDirectoryHandle>}).showDirectoryPicker;
    if (source === 'choose' && (!picker || fallbackPicker.current)) {
      folderInputRef.current?.click();
      return;
    }
    importing.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const access = accessOperation('settings');
      if (source === 'forget') {
        await store.forgetDirectory();
        setNotice({kind: 'info', text: t('已忘记文件夹，已导入的模型仍保留。')});
        return;
      }
      let added: MascotModelRecord[];
      if (!Array.isArray(source)) {
        let input: ModelDirectoryHandle | File[] | undefined;
        if (source === 'choose') {
          try {
            input = await picker!.call(window, {mode: 'read', id: 'adpa-mascot-models'});
          } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') return;
            fallbackPicker.current = true;
            setNotice({kind: 'info', text: t('目录授权不可用，再次选择可手动导入文件夹。')});
            return;
          }
        } else if (source === 'authorize') {
          await folder.directory?.handle?.requestPermission({mode: 'read'});
        } else if (typeof source === 'object') {
          input = source.folderFiles;
        }
        access.check();
        const result = await store.syncDirectory(input, callbacks.getApplied().activeModelId || draft.activeModelId);
        if (!result?.records.length) return;
        added = result.records;
      } else {
        const result = await store.importFileBatch(source, callbacks.getApplied().activeModelId || draft.activeModelId);
        added = result.records;
        if (added.length) await refreshLibrary();
        access.check();
        setNotice({
          kind: !added.length ? 'error' : result.failed ? 'warning' : 'success',
          text: t('本次导入：新增 {0}，重复 {1}，跳过 {2}，失败 {3}。',
            result.added, result.duplicates, result.skipped, result.failed),
          result,
        });
      }
      access.check();
      const latest = callbacks.getDraft();
      if (!selectedModel && added.length && latest.activeModelId === draft.activeModelId) {
        callbacks.onDraftChange({...latest, activeModelId: added[0]!.id});
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      const parsed = errorNotice(error);
      setNotice({ kind: 'error', text: translate(parsed, locale), detail: parsed.detail });
    } finally {
      importing.current = false;
      setBusy(false);
    }
  };

  const handleRenameCommit = async (id: string) => {
    const trimmed = editingName.trim();
    if (!trimmed) return;
    try {
      await store.renameImported(id, trimmed);
      setEditingId(null);
      setEditingName('');
      await refreshLibrary();
      setNotice({ kind: 'success', text: t('已更新模型名称。') });
    } catch (error) {
      const parsed = errorNotice(error);
      setNotice({ kind: 'error', text: translate(parsed, locale), detail: parsed.detail });
    }
  };

  const handleDeleteModel = async (id: string) => {
    try {
      await store.deleteImported(id);
      if (inspectedId === id) setInspectedId(null);
      await callbacks.onModelDeleted(id);
      await refreshLibrary();
      setNotice({ kind: 'info', text: t('已删除外部模型。') });
    } catch (error) {
      const parsed = errorNotice(error);
      setNotice({ kind: 'error', text: translate(parsed, locale), detail: parsed.detail });
    }
  };

  const handleClearImported = async () => {
    try {
      const existing = await store.listImported();
      await store.clearImported();
      setInspectedId(null);
      for (const item of existing) await callbacks.onModelDeleted(item.id);
      await refreshLibrary();
      setNotice({ kind: 'info', text: t('已清空全部外部导入模型。') });
    } catch (error) {
      const parsed = errorNotice(error);
      setNotice({ kind: 'error', text: translate(parsed, locale), detail: parsed.detail });
    }
  };

  const inspectedModel = inspectedId ? allModels.find(m => m.id === inspectedId) : undefined;

  return (
    <AntProvider container={container} language={locale}>
      <div className="mascot-settings-root">
        <ModelDrop container={container} busy={busy} onFiles={files => void handleImportFiles(files)}/>
        {(notice || importBusy) && (
          <div className="mascot-import-notice" data-mascot-import-notice="">
            <Alert
              type={notice?.kind ?? 'info'}
              showIcon
              closable={!importBusy}
              onClose={() => setNotice(null)}
              title={notice?.text ?? t('正在导入模型…')}
              description={notice?.result?.issues.length
                ? <ImportIssues result={notice.result} locale={locale}/> : notice?.detail}
            />
          </div>
        )}
        {!store.persistent && (
          <Alert
            type="warning"
            showIcon
            title={t('浏览器限制了本地 IndexedDB 存储，外部导入模型仅在当前会话内保留。')}
          />
        )}

        <Card size="small" title={t('启用与外观')} data-jump="启用与外观">
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            <div className="mascot-field-row">
              <Space align="center" size={10}>
                <Switch
                  id="mascotEnabledSwitch"
                  disabled={!selectedModel}
                  checked={Boolean(selectedModel) && draft.enabled}
                  onChange={checked => updateDraft({ enabled: checked })}
                />
                <label htmlFor="mascotEnabledSwitch">
                  <strong>{t('启用网页 Live2D 看板娘')}</strong>
                </label>
                <Tag color={applied.enabled ? 'green' : 'default'}>
                  {applied.enabled ? t('当前运行中') : t('当前未启用（零 WebGL 开销）')}
                </Tag>
              </Space>
            </div>
            <Typography.Text type="secondary">
              {t('请先从本地导入有权使用的模型，选定角色后启用并应用。所有分析页面共用这个角色。')}
            </Typography.Text>

            <div className="mascot-grid">
              <label className="mascot-control" data-help="mascot-size">
                <span>{t('尺寸预设')}</span>
                <Segmented
                  size="small"
                  value={sizePreset}
                  options={[
                    { label: t('小'), value: 'small' },
                    { label: t('中'), value: 'medium' },
                    { label: t('大'), value: 'large' },
                    { label: t('自定义'), value: 'custom', disabled: true },
                  ]}
                  onChange={value => {
                    const preset = SIZE_PRESETS[String(value)];
                    if (preset) updateDraft({ width: preset.width, height: preset.height });
                  }}
                />
              </label>

              <label className="mascot-control" data-help="mascot-width">
                <span>{t('画布宽度（px）')}</span>
                <InputNumber
                  id="mascotWidth"
                  min={120}
                  max={640}
                  step={10}
                  value={draft.width}
                  onChange={v => { if (typeof v === 'number') updateDraft({ width: v }); }}
                />
              </label>

              <label className="mascot-control" data-help="mascot-height">
                <span>{t('画布高度（px）')}</span>
                <InputNumber
                  id="mascotHeight"
                  min={140}
                  max={800}
                  step={10}
                  value={draft.height}
                  onChange={v => { if (typeof v === 'number') updateDraft({ height: v }); }}
                />
              </label>

              <label className="mascot-control" data-help="mascot-scale">
                <span>{t('模型缩放倍率')} ({draft.scale.toFixed(2)}×)</span>
                <Slider tooltip={{open:false}}
                  min={0.5}
                  max={2.0}
                  step={0.05}
                  value={draft.scale}
                  onChange={v => updateDraft({ scale: v })}
                />
              </label>

              <label className="mascot-control" data-help="mascot-offsetX">
                <span>{t('画布水平偏移')} ({draft.offsetX.toFixed(2)})</span>
                <Slider tooltip={{open:false}}
                  min={-0.6}
                  max={0.6}
                  step={0.05}
                  value={draft.offsetX}
                  onChange={v => updateDraft({ offsetX: v })}
                />
              </label>

              <label className="mascot-control" data-help="mascot-offsetY">
                <span>{t('画布垂直偏移')} ({draft.offsetY.toFixed(2)})</span>
                <Slider tooltip={{open:false}}
                  min={-0.6}
                  max={0.6}
                  step={0.05}
                  value={draft.offsetY}
                  onChange={v => updateDraft({ offsetY: v })}
                />
              </label>

              <label className="mascot-control" data-help="mascot-opacity">
                <span>{t('不透明度')} ({Math.round(draft.opacity * 100)}%)</span>
                <Slider tooltip={{open:false}}
                  min={0.2}
                  max={1.0}
                  step={0.05}
                  value={draft.opacity}
                  onChange={v => updateDraft({ opacity: v })}
                />
              </label>

              <label className="mascot-control" data-help="mascot-maxFps">
                <span>{t('帧率上限（FPS）')}</span>
                <Select
                  virtual={false}
                  value={draft.maxFps}
                  options={[
                    { value: 30, label: '30 FPS' },
                    { value: 60, label: '60 FPS' },
                    { value: 120, label: '120 FPS' },
                  ]}
                  onChange={v => updateDraft({ maxFps: v })}
                />
              </label>

              <label className="mascot-control" data-help="mascot-maxDpr">
                <span>{t('最大渲染像素比（DPR）')}</span>
                <Select
                  virtual={false}
                  value={draft.maxDpr}
                  options={[
                    { value: 1, label: '1×' },
                    { value: 1.5, label: '1.5×' },
                    { value: 2, label: '2×' },
                  ]}
                  onChange={v => updateDraft({ maxDpr: v })}
                />
              </label>
            </div>
          </Space>
        </Card>

        <Card size="small" title={t('位置与拖拽')} data-jump="位置与拖拽">
          <Space wrap align="center" size={16}>
            <Space align="center" size={8}>
              <Switch
                id="mascotDraggableSwitch"
                checked={draft.draggable}
                onChange={checked => updateDraft({ draggable: checked })}
              />
              <label htmlFor="mascotDraggableSwitch">{t('允许拖拽移动位置')}</label>
            </Space>
            <Typography.Text type="secondary">
              {t('当前距右下角：右 {0} px，下 {1} px', draft.position.right, draft.position.bottom)}
            </Typography.Text>
            <Button
              id="mascotResetPosition"
              size="small"
              icon={<ReloadOutlined aria-hidden />}
              onClick={() => updateDraft({ position: structuredClone(DEFAULT_MASCOT_CONFIG.position) })}
            >
              {t('重置到右下角')}
            </Button>
          </Space>
        </Card>

        <Card size="small" title={t('动作与交互')} data-jump="动作与交互">
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            <Space wrap size={18}>
              <Space align="center" size={8}>
                <Switch
                  id="mascotPointerSwitch"
                  checked={draft.pointerTracking}
                  onChange={checked => updateDraft({ pointerTracking: checked })}
                />
                <label htmlFor="mascotPointerSwitch">{t('鼠标视线跟随')}</label>
              </Space>
              <Space align="center" size={8}>
                <Switch
                  id="mascotTapSwitch"
                  checked={draft.tapInteraction}
                  onChange={checked => updateDraft({ tapInteraction: checked })}
                />
                <label htmlFor="mascotTapSwitch">{t('点击角色交互')}</label>
              </Space>
              <Space align="center" size={8}>
                <Switch
                  id="mascotBreathSwitch"
                  checked={draft.breathEnabled}
                  onChange={checked => updateDraft({ breathEnabled: checked })}
                />
                <label htmlFor="mascotBreathSwitch">{t('启用呼吸参数')}</label>
              </Space>
              <Space align="center" size={8}>
                <Switch
                  id="mascotBlinkSwitch"
                  checked={draft.blinkEnabled}
                  onChange={checked => updateDraft({ blinkEnabled: checked })}
                />
                <label htmlFor="mascotBlinkSwitch">{t('启用眨眼参数')}</label>
              </Space>
            </Space>

            <div className="mascot-grid">
              <label className="mascot-control" data-help="mascot-breathScale">
                <span>{t('呼吸幅度倍率')} ({draft.breathScale.toFixed(2)}×)</span>
                <Slider tooltip={{open:false}}
                  min={0}
                  max={2}
                  step={0.1}
                  disabled={!draft.breathEnabled}
                  value={draft.breathScale}
                  onChange={v => updateDraft({ breathScale: v })}
                />
              </label>

              <label className="mascot-control" data-help="mascot-blinkIntervalSec">
                <span>{t('平均眨眼间隔（s）')}</span>
                <InputNumber
                  min={1}
                  max={12}
                  step={0.5}
                  disabled={!draft.blinkEnabled}
                  value={draft.blinkIntervalSec}
                  onChange={v => { if (typeof v === 'number') updateDraft({ blinkIntervalSec: v }); }}
                />
              </label>
            </div>

            <Space wrap size={18}>
              <Space align="center" size={8}>
                <Switch
                  id="mascotPreferIdleSwitch"
                  checked={draft.preferNativeIdleMotion}
                  onChange={checked => updateDraft({ preferNativeIdleMotion: checked })}
                />
                <label htmlFor="mascotPreferIdleSwitch">{t('导入模型优先播放自带待机动作')}</label>
              </Space>
              <Space align="center" size={8}>
                <Switch
                  id="mascotFallbackBreathSwitch"
                  checked={draft.fallbackBreathBlink}
                  onChange={checked => updateDraft({ fallbackBreathBlink: checked })}
                />
                <label htmlFor="mascotFallbackBreathSwitch">{t('无待机动作时回退呼吸与眨眼')}</label>
              </Space>
            </Space>

            {selectedModel && selectedModel.origin === 'imported' && (
              <div className="mascot-grid">
                <label className="mascot-control" data-help="mascot-motion">
                  <span>{t('当前导入模型待机动作组')}</span>
                  <Select
                    virtual={false}
                    allowClear
                    placeholder={t('自动识别（优先 Idle）')}
                    value={activeOverride.idleMotionGroup || undefined}
                    options={selectedModel.allMotionGroups.map(group => ({
                      value: group,
                      label: `${group} (${selectedModel.motionCounts[group] ?? 0})`,
                    }))}
                    onChange={val => updateActiveOverride({ idleMotionGroup: val ?? '' })}
                  />
                </label>

                <label className="mascot-control" data-help="mascot-motion">
                  <span>{t('当前导入模型默认表情')}</span>
                  <Select
                    virtual={false}
                    allowClear
                    placeholder={t('默认表情')}
                    value={activeOverride.expression || undefined}
                    options={selectedModel.expressions.map(name => ({ value: name, label: name }))}
                    onChange={val => updateActiveOverride({ expression: val ?? '' })}
                  />
                </label>
              </div>
            )}
          </Space>
        </Card>

        <Card size="small" title={t('模型库管理')} data-jump="模型库管理" data-help="mascot-library">
          <Space orientation="vertical" size={14} style={{ width: '100%' }}>
            <Typography.Text type="secondary">
              {t('当前选中角色：')} <strong>{selectedModel ? displayModelName(selectedModel, locale) : t('尚未选择角色')}</strong>
              {' · '}
              {t('优先播放模型自带的待机动作。')}
            </Typography.Text>

            {builtinCatalog.length > 0 && <div>
              <h4 className="mascot-subheading">{t('官方内置角色（{0}）', builtinCatalog.length)}</h4>
              <div className="mascot-model-grid" id="mascotBuiltinGrid">
                {builtinCatalog.map(model => {
                  const active = draft.activeModelId === model.id;
                  return (
                    <div
                      key={model.id}
                      className={`mascot-model-card${active ? ' mascot-model-active' : ''}`}
                      data-model-id={model.id}
                      data-model-origin="builtin"
                    >
                      <div className="mascot-model-head">
                        <strong>{displayModelName(model, locale)}</strong>
                        {active && (
                          <Tag color="blue" icon={<CheckCircleFilled aria-hidden />}>
                            {t('当前选中')}
                          </Tag>
                        )}
                      </div>
                      <div className="mascot-model-meta">
                        <Tag>{t('内置')}</Tag>
                        <span>{model.cubismVersion}</span>
                        <span>{formatBytes(model.totalBytes)}</span>
                      </div>
                      <div className="mascot-model-params">
                        <span>{t('呼吸')}：{model.breathParams[0] ?? '-'}</span>
                        <span>{t('眨眼')}：{model.eyeBlinkParams.join(', ') || '-'}</span>
                      </div>
                      <Space size={6} wrap>
                        <Button
                          size="small"
                          type={active ? 'primary' : 'default'}
                          disabled={active}
                          onClick={() => updateDraft({ activeModelId: model.id })}
                        >
                          {active ? t('已选用') : t('设为当前角色')}
                        </Button>
                        <Button
                          size="small"
                          icon={<EyeOutlined aria-hidden />}
                          onClick={() => setInspectedId(inspectedId === model.id ? null : model.id)}
                        >
                          {t('详情')}
                        </Button>
                      </Space>
                    </div>
                  );
                })}
              </div>
            </div>}

            <div className="mascot-import-zone" aria-busy={busy}>
              <div className="mascot-import-header">
                <h4 className="mascot-subheading">
                  {t('外部导入角色（{0}）', imported.length)}
                  <span className="muted"> · {t('本地存储占用 {0}', formatBytes(storageBytes))}</span>
                </h4>
                <Space wrap size={8}>
                  <input
                    ref={folderInputRef}
                    id="mascotImportFolderInput"
                    type="file"
                    multiple
                    hidden
                    webkitdirectory=""
                    onChange={event => {
                      const list = [...(event.target.files ?? [])];
                      event.target.value = '';
                      if (list.length) void handleImportFiles({folderFiles: list});
                    }}
                  />
                  <input
                    ref={zipInputRef}
                    id="mascotImportZipInput"
                    type="file"
                    multiple
                    accept=".zip"
                    hidden
                    onChange={event => {
                      const list = [...(event.target.files ?? [])];
                      event.target.value = '';
                      void handleImportFiles(list);
                    }}
                  />
                  <Button
                    id="mascotImportFolderBtn"
                    size="small"
                    disabled={busy}
                    loading={busy}
                    icon={<FolderOpenOutlined aria-hidden />}
                    onClick={() => void handleImportFiles('choose')}
                  >
                    {t('导入模型文件夹')}
                  </Button>
                  <Button
                    id="mascotImportZipBtn"
                    size="small"
                    disabled={busy}
                    loading={busy}
                    icon={<FileZipOutlined aria-hidden />}
                    onClick={() => zipInputRef.current?.click()}
                  >
                    {t('导入 ZIP 压缩包')}
                  </Button>
                  {imported.length > 0 && (
                    <Popconfirm
                      title={t('确定清空全部外部导入模型？')}
                      okText={t('清空')}
                      cancelText={t('取消')}
                      onConfirm={() => void handleClearImported()}
                    >
                      <Button id="mascotClearImportedBtn" size="small" disabled={busy} danger icon={<DeleteOutlined aria-hidden />}>
                        {t('清空外部模型')}
                      </Button>
                    </Popconfirm>
                  )}
                </Space>
              </div>
              <FolderStatus snapshot={folder} locale={locale} busy={busy} persistent={store.persistent}
                onReload={() => void handleImportFiles('reload')}
                onAuthorize={() => void handleImportFiles('authorize')}
                onForget={() => void handleImportFiles('forget')}/>
              <Typography.Text type="secondary">
                {t('支持 Cubism 3 / 4 / 5 / 6 运行模型（.model3.json、.moc3 和贴图）及多模型合集（含 model_list.json）。不支持 Cubism 2（.moc）或编辑工程。')}
                <br />
                {zipImportHelp[locale === 'en' ? 1 : 0]}
                <br />
                {folderImportHelp[locale === 'en' ? 1 : 0]}
              </Typography.Text>

              {imported.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('尚未导入外部模型')} />
              ) : (
                <div className="mascot-model-grid" id="mascotImportedGrid">
                  {imported.map(model => {
                    const active = draft.activeModelId === model.id;
                    const isEditing = editingId === model.id;
                    return (
                      <div
                        key={model.id}
                        className={`mascot-model-card${active ? ' mascot-model-active' : ''}`}
                        data-model-id={model.id}
                        data-model-origin="imported"
                      >
                        <div className="mascot-model-head">
                          {isEditing ? (
                            <Space size={6}>
                              <Input
                                size="small"
                                value={editingName}
                                onChange={e => setEditingName(e.target.value)}
                                onPressEnter={() => void handleRenameCommit(model.id)}
                                aria-label={t('新模型名称')}
                              />
                              <Button size="small" type="primary" onClick={() => void handleRenameCommit(model.id)}>
                                {t('保存')}
                              </Button>
                              <Button size="small" onClick={() => setEditingId(null)}>
                                {t('取消')}
                              </Button>
                            </Space>
                          ) : (
                            <>
                              <strong>{model.name}</strong>
                              {active && (
                                <Tag color="blue" icon={<CheckCircleFilled aria-hidden />}>
                                  {t('当前选中')}
                                </Tag>
                              )}
                            </>
                          )}
                        </div>
                        <div className="mascot-model-meta">
                          <Tag color="purple">{t('外部导入')}</Tag>
                          <span>{model.cubismVersion}</span>
                          <span>{formatBytes(model.totalBytes)}</span>
                        </div>
                        <div className="mascot-model-params">
                          <span>
                            {t('待机动作')}：
                            {model.idleMotionGroups.length
                              ? model.idleMotionGroups.join(', ')
                              : t('无（自动回退呼吸与眨眼）')}
                          </span>
                          {model.warnings.length > 0 && (
                            <Tag color="orange">{t('{0} 项提示', model.warnings.length)}</Tag>
                          )}
                        </div>
                        <Space size={6} wrap>
                          <Button
                            size="small"
                            type={active ? 'primary' : 'default'}
                            disabled={active}
                            onClick={() => updateDraft({ activeModelId: model.id })}
                          >
                            {active ? t('已选用') : t('设为当前角色')}
                          </Button>
                          <Button
                            size="small"
                            disabled={busy}
                            icon={<EditOutlined aria-hidden />}
                            onClick={() => {
                              setEditingId(model.id);
                              setEditingName(model.name);
                            }}
                          >
                            {t('重命名')}
                          </Button>
                          <Button
                            size="small"
                            icon={<EyeOutlined aria-hidden />}
                            onClick={() => setInspectedId(inspectedId === model.id ? null : model.id)}
                          >
                            {t('详情')}
                          </Button>
                          <Popconfirm
                            title={t('确定删除此模型？')}
                            okText={t('删除')}
                            cancelText={t('取消')}
                            onConfirm={() => void handleDeleteModel(model.id)}
                          >
                            <Button size="small" disabled={busy} danger icon={<DeleteOutlined aria-hidden />}>
                              {t('删除')}
                            </Button>
                          </Popconfirm>
                        </Space>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {inspectedModel && (
              <Card
                size="small"
                title={t('模型详情：{0}', displayModelName(inspectedModel, locale))}
                extra={
                  <Button size="small" onClick={() => setInspectedId(null)}>
                    {t('收起')}
                  </Button>
                }
              >
                <Descriptions size="small" column={{ xs: 1, sm: 2 }} bordered>
                  <Descriptions.Item label={t('模型标识')}>
                    <code>{inspectedModel.id}</code>
                  </Descriptions.Item>
                  <Descriptions.Item label={t('格式版本')}>{inspectedModel.cubismVersion}</Descriptions.Item>
                  <Descriptions.Item label={t('入口清单')}>
                    <code>{inspectedModel.entryFile}</code>
                  </Descriptions.Item>
                  <Descriptions.Item label={t('资源体积 / 贴图')}>
                    {formatBytes(inspectedModel.totalBytes)} / {inspectedModel.textureCount}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('物理 / 姿态')}>
                    {inspectedModel.hasPhysics ? t('有物理') : t('无物理')} · {inspectedModel.hasPose ? t('有姿态') : t('无姿态')}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('眨眼参数')}>
                    <code>{inspectedModel.eyeBlinkParams.join(', ') || '-'}</code>
                  </Descriptions.Item>
                  <Descriptions.Item label={t('呼吸参数')}>
                    <code>{inspectedModel.breathParams.join(', ') || '-'}</code>
                  </Descriptions.Item>
                  <Descriptions.Item label={t('待机动作组')}>
                    <code>{inspectedModel.idleMotionGroups.join(', ') || t('无')}</code>
                  </Descriptions.Item>
                  <Descriptions.Item label={t('全部动作组')} span={2}>
                    <code>
                      {inspectedModel.allMotionGroups.length
                        ? inspectedModel.allMotionGroups.map(g => `${g}(${inspectedModel.motionCounts[g] ?? 0})`).join(', ')
                        : t('无')}
                    </code>
                  </Descriptions.Item>
                  {inspectedModel.expressions.length > 0 && (
                    <Descriptions.Item label={t('可用表情')} span={2}>
                      <code>{inspectedModel.expressions.join(', ')}</code>
                    </Descriptions.Item>
                  )}
                  {inspectedModel.licenseNote && (
                    <Descriptions.Item label={t('许可说明')} span={2}>
                      {inspectedModel.licenseNote}
                    </Descriptions.Item>
                  )}
                  {inspectedModel.warnings.length > 0 && (
                    <Descriptions.Item label={t('校验提示')} span={2}>
                      <pre style={{ margin: 0 }}>{inspectedModel.warnings.join('\n')}</pre>
                    </Descriptions.Item>
                  )}
                </Descriptions>
              </Card>
            )}
          </Space>
        </Card>
      </div>
    </AntProvider>
  );
}

export function mountMascotSettingsPanel(
  container: HTMLElement,
  builtinCatalog: readonly MascotModelRecord[],
  callbacks: MascotPanelHostCallbacks,
): MascotPanelController {
  const store = callbacks.modelStore(beginWrite => new IndexedDbModelStore(beginWrite));
  let root: Root | null = createRoot(container);

  const render = () => {
    if (!root) return;
    const locale = syncLocaleFromDocument();
    flushSync(() => {
      root!.render(
        <MascotSettingsApp
          container={container}
          builtinCatalog={builtinCatalog}
          store={store}
          callbacks={callbacks}
          draft={callbacks.getDraft()}
          applied={callbacks.getApplied()}
          locale={locale}
        />,
      );
    });
  };

  render();

  return {
    render,
    refreshLanguage: render,
    unmount() {
      root?.unmount();
      root = null;
    },
  };
}
