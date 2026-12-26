import {closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors} from '@dnd-kit/core';
import {restrictToVerticalAxis} from '@dnd-kit/modifiers';
import {arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy} from '@dnd-kit/sortable';
import {CSS} from '@dnd-kit/utilities';
import {DownOutlined, HolderOutlined, UpOutlined} from '@ant-design/icons';
import {Alert, Button, Card, Checkbox, InputNumber, Segmented, Space, Switch, Typography} from 'antd';
import {useEffect, useId, useRef, useState} from 'react';
import {t} from '../../../base/i18n/i18n';
import {DEFAULT_MINUTES, durationMinutes, playlist, type PlaybackStatus, type RotationConfig} from '../../../components/mascot/rotation';
import type {MascotConfig, MascotModelRecord} from '../../../components/mascot/types';
import type {MascotPanelHostCallbacks} from './protocol';

type Parts = {hours: number | null; minutes: number | null};

function Countdown({deadline}: {deadline: number}) {
  const [now, setNow] = useState(Date.now);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const panel = ref.current!.closest('[role="tabpanel"]')!;
    const dialog = ref.current!.closest('dialog')!;
    let timer: number | undefined;
    function schedule() {
      clearTimeout(timer);
      if (document.hidden || !dialog.open || panel.hasAttribute('hidden')) return;
      const time = Date.now();
      setNow(time);
      if (deadline > time) timer = window.setTimeout(schedule, Math.min(1000, deadline - time));
    }
    const observer = new MutationObserver(schedule);
    observer.observe(dialog, {attributes: true, attributeFilter: ['open']});
    observer.observe(panel, {attributes: true, attributeFilter: ['hidden']});
    document.addEventListener('visibilitychange', schedule);
    schedule();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [deadline]);
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  const clock = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
  return <span ref={ref} data-rotation-countdown="">
    {seconds ? t('下次切换 {0} · 剩余 {1}', new Date(deadline).toLocaleString(document.documentElement.lang), clock) :
      t('已到切换时间，退出设置后切换一次。')}
  </span>;
}

function PlaybackSummary({status, names, retry}: {
  status: PlaybackStatus; names: Map<string, string>; retry(): void;
}) {
  return <div className="mascot-playback">
    {status.current && <strong>{t('当前播放 {0}', names.get(status.current) ?? status.current)}</strong>}
    {status.deadline > 0 && <Countdown deadline={status.deadline}/>}
    {status.failed.length > 0 && <Alert type="warning" showIcon
      title={status.stopped ? t('轮播已暂停，请检查模型后重试。') : t('已跳过加载失败的角色。')}
      action={status.stopped && <Button size="small" data-help="mascot-retry" onClick={retry}>{t('重试轮播')}</Button>}
      description={status.failed.map(id => names.get(id) ?? id).join(' · ')}/>}
  </div>;
}

function RotationRow({model, selected, index, count, parts, toggle, change, move}: {
  model: MascotModelRecord; selected: boolean; index: number; count: number; parts: Parts;
  toggle(): void; change(value: Parts): void; move(delta: number): void;
}) {
  const sort = useSortable({id: model.id, disabled: !selected || count <= 1});
  const errorId = useId();
  const invalid = durationMinutes(parts.hours, parts.minutes) === undefined;
  function field(unit: keyof Parts, label: string) {
    return <label data-help="mascot-duration">
      <InputNumber aria-label={label + ' · ' + model.name} aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined} status={invalid ? 'error' : undefined}
        value={parts[unit]} step={1} size="small" style={{width: 70}}
        onChange={value => change({...parts, [unit]: value})}/>
      {label}
    </label>;
  }
  return <li data-rotation-row={model.id} ref={sort.setNodeRef} style={{
    transform: CSS.Transform.toString(sort.transform), transition: sort.transition, zIndex: sort.isDragging ? 1 : undefined,
  }}>
    <div className="mascot-rotation-name">
      <Button size="small" type="text" ref={sort.setActivatorNodeRef} {...sort.attributes} {...sort.listeners}
        disabled={!selected || count < 2} style={{touchAction: 'none', cursor: 'grab'}}
        data-help="mascot-order" icon={<HolderOutlined/>} aria-label={t('拖动调整顺序') + ' ' + model.name}/>
      <Checkbox checked={selected} onChange={toggle} data-help="mascot-members">{model.name}</Checkbox>
    </div>
    <div className="mascot-duration">
      {field('hours', t('小时'))}
      {field('minutes', t('分钟'))}
    </div>
    <Space size={4}>
      <Button size="small" data-help="mascot-order" aria-label={t('上移') + ' ' + model.name}
        icon={<UpOutlined/>} disabled={!selected || index === 0} onClick={() => move(-1)}/>
      <Button size="small" data-help="mascot-order" aria-label={t('下移') + ' ' + model.name}
        icon={<DownOutlined/>} disabled={!selected || index === count - 1} onClick={() => move(1)}/>
    </Space>
    {invalid && <Typography.Text type="danger" role="alert" id={errorId}>
      {t('请输入 1 分钟至 48 小时，分钟取 0～59 的整数。')}
    </Typography.Text>}
  </li>;
}

export function RotationControls({config, models, callbacks}: {
  config: MascotConfig; models: MascotModelRecord[]; callbacks: MascotPanelHostCallbacks;
}) {
  const {rotation} = config;
  const [invalid, setInvalid] = useState<Record<string, Parts>>({});
  const byId = new Map(models.map(model => [model.id, model]));
  const ids = [...byId.keys()];
  const members = playlist(rotation, ids);
  const selected = new Set(members);
  const rows = [...members, ...ids.filter(id => !selected.has(id))];
  const sensors = useSensors(useSensor(PointerSensor, {activationConstraint: {distance: 5}}),
    useSensor(KeyboardSensor, {coordinateGetter: sortableKeyboardCoordinates}));
  const update = (patch: Partial<RotationConfig>) => callbacks.onDraftChange({
    ...config, rotation: {...rotation, ...patch},
  });
  const reorder = (from: number, to: number) => {
    if (from >= 0 && to >= 0 && to < members.length && from !== to) {
      update({scope: 'custom', order: arrayMove(members, from, to)});
    }
  };
  function editDuration(id: string, value: Parts) {
    const total = durationMinutes(value.hours, value.minutes);
    const next = {...invalid};
    if (total === undefined) next[id] = value;
    else delete next[id];
    setInvalid(next);
    callbacks.onInvalidDuration(Object.keys(next).length > 0);
    if (total !== undefined) {
      callbacks.onDraftChange({...config, modelOverrides: {...config.modelOverrides,
        [id]: {...config.modelOverrides[id], durationMinutes: total}}});
    }
  }
  useEffect(() => {
    const kept = Object.fromEntries(Object.entries(invalid).filter(([id]) => models.some(model => model.id === id)));
    if (Object.keys(kept).length !== Object.keys(invalid).length) {
      setInvalid(kept);
      callbacks.onInvalidDuration(Object.keys(kept).length > 0);
    }
  }, [models, invalid, callbacks]);

  return <Card size="small" title={t('多角色轮播')} data-jump="多角色轮播" data-help="mascot-rotation">
    <div className="mascot-rotation">
      <Space wrap size={12}>
        <Switch id="mascotRotationEnabled" checked={rotation.enabled} onChange={enabled => {
          if (!enabled) { setInvalid({}); callbacks.onInvalidDuration(false); }
          update({enabled});
        }}/>
        <label htmlFor="mascotRotationEnabled">{t('启用轮播')}</label>
        <Typography.Text type="secondary">{t('开启看板娘并应用后生效。每个角色默认显示 1 小时。')}</Typography.Text>
      </Space>
      {rotation.enabled && <>
        <div className="mascot-field-row">
          <div className="mascot-control" data-help="mascot-rotation-mode">
            <span>{t('播放模式')}</span>
            <Segmented<RotationConfig['mode']> aria-label={t('播放模式')} value={rotation.mode}
              options={[{value: 'sequence', label: t('顺序播放')}, {value: 'random', label: t('随机播放')}]}
              onChange={mode => update({mode})}/>
          </div>
          <div className="mascot-control" data-help="mascot-members">
            <span>{t('参与范围')}</span>
            <Segmented<RotationConfig['scope']> aria-label={t('参与范围')} value={rotation.scope}
              options={[{value: 'all', label: t('全部角色')}, {value: 'custom', label: t('自定义名单')}]}
              onChange={scope => update({scope, order: scope === 'custom' && !rotation.order.length ? ids : rotation.order})}/>
          </div>
        </div>
        <Typography.Text type="secondary">
          {t('已选 {0} / {1}，按角色设置显示时长（1 分钟～48 小时）。勾选或排序会切换到自定义名单。', members.length, models.length)}
        </Typography.Text>
        {members.length < 2 && <Typography.Text type="secondary">
          {members.length ? t('只有一个参与角色，将持续显示。') : t('没有可播放角色，请导入或勾选模型。')}
        </Typography.Text>}
        <DndContext sensors={sensors} modifiers={[restrictToVerticalAxis]} collisionDetection={closestCenter}
          onDragEnd={({active, over}) => { if (over) reorder(members.indexOf(String(active.id)), members.indexOf(String(over.id))); }}>
          <SortableContext items={members} strategy={verticalListSortingStrategy}>
            <ol className="mascot-rotation-list">
              {rows.map((id, index) => {
                const minutes = config.modelOverrides[id]?.durationMinutes ?? DEFAULT_MINUTES;
                return <RotationRow key={id} model={byId.get(id)!} selected={selected.has(id)} index={index} count={members.length}
                  parts={invalid[id] ?? {hours: Math.floor(minutes / 60), minutes: minutes % 60}}
                  change={parts => editDuration(id, parts)} move={delta => reorder(index, index + delta)}
                  toggle={() => update({scope: 'custom', order: selected.has(id) ?
                    members.filter(item => item !== id) : [...members, id]})}/>;
              })}
            </ol>
          </SortableContext>
        </DndContext>
        <PlaybackSummary status={callbacks.playback()} names={new Map(models.map(m => [m.id, m.name]))}
          retry={callbacks.retryPlayback}/>
      </>}
    </div>
  </Card>;
}
