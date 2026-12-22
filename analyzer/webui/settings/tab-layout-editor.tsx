import {closestCenter, DndContext, type DragEndEvent, KeyboardSensor, PointerSensor, useSensor, useSensors} from '@dnd-kit/core';
import {DownOutlined, UpOutlined} from '@ant-design/icons';
import {restrictToVerticalAxis} from '@dnd-kit/modifiers';
import {arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy} from '@dnd-kit/sortable';
import {CSS} from '@dnd-kit/utilities';
import {Button, Checkbox, Select, Space, Table} from 'antd';
import {createContext, useContext, type HTMLAttributes} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {t} from '../../../base/i18n/i18n';
import type {AnalysisTab} from '../../../components/contracts/types';
import {AntProvider} from '../../../ui/ant-provider';
import {$} from '../../../ui/ui';
import type {TabLayout} from '../../common/tab-layout';
import {analysisTabs, defaultTabOrder} from '../appearance';

type Sortable = ReturnType<typeof useSortable>;
const HandleContext = createContext<Pick<Sortable, 'attributes' | 'listeners' | 'setActivatorNodeRef'> | null>(null);

function SortableRow(props: HTMLAttributes<HTMLTableRowElement> & {'data-row-key': string}) {
  const sortable = useSortable({id: props['data-row-key']});
  const style = {...props.style, transform: CSS.Transform.toString(sortable.transform),
    transition: sortable.transition, position: 'relative' as const,
    zIndex: sortable.isDragging ? 1 : undefined};
  return <HandleContext.Provider value={sortable}>
    <tr {...props} data-tab-id={props['data-row-key']} ref={sortable.setNodeRef} style={style}/>
  </HandleContext.Provider>;
}

function DragHandle({name}: {name: string}) {
  const handle = useContext(HandleContext)!;
  return <Button type="text" ref={handle.setActivatorNodeRef} {...handle.attributes} {...handle.listeners}
      aria-label={t('拖动调整顺序') + ' ' + name} style={{touchAction:'none', cursor:'grab'}}>⠿</Button>;
}

function LayoutTable({value, update}: {value: TabLayout; update: (value: TabLayout) => void}) {
  const {tabOrder, hiddenTabs, startupTab} = value;
  const rows = tabOrder.map(key => ({key, label: t(analysisTabs.get(key)!.label)}));
  const sensors = useSensors(useSensor(PointerSensor, {activationConstraint:{distance:4}}),
      useSensor(KeyboardSensor, {coordinateGetter:sortableKeyboardCoordinates}));
  function move(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || to >= rows.length) return;
    update({...value, tabOrder:arrayMove(tabOrder, from, to)});
  }
  function drop({active, over}: DragEndEvent) {
    if (over) move(tabOrder.indexOf(active.id as AnalysisTab), tabOrder.indexOf(over.id as AnalysisTab));
  }
  function visibility(key: AnalysisTab, checked: boolean) {
    const selected = new Set(hiddenTabs);
    if (checked) selected.delete(key);
    else selected.add(key);
    update({...value, hiddenTabs:defaultTabOrder.filter(id => selected.has(id))});
  }
  function step(key: AnalysisTab, delta: number) {
    const destination = tabOrder.indexOf(key) + delta;
    move(tabOrder.indexOf(key), destination);
    const up = $('tab-up-' + key) as HTMLButtonElement;
    const down = $('tab-down-' + key) as HTMLButtonElement;
    (delta < 0 && !up.disabled || down.disabled ? up : down).focus();
  }
  return <div data-help="tab-layout">
    <Space wrap><label htmlFor="startupTab">{t('启动页')}</label>
      <Select virtual={false} id="startupTab" value={startupTab} aria-describedby="startupTabHint"
          options={rows.map(row => ({value:row.key, label:row.label}))}
          onChange={key => update({...value, startupTab:key})}/>
    </Space>
    <p id="startupTabHint">{t('启动页隐藏时，打开排序后的第一个可见页。')}</p>
    <DndContext sensors={sensors} modifiers={[restrictToVerticalAxis]} collisionDetection={closestCenter} onDragEnd={drop}>
      <SortableContext items={tabOrder} strategy={verticalListSortingStrategy}>
        <Table rowKey="key" pagination={false} showHeader={false} size="small" dataSource={rows}
            components={{body:{row:SortableRow}}} columns={[
              {key:'drag', width:48, render:(_, row) => <DragHandle name={row.label}/>},
              {key:'label', render:(_, row) => <Checkbox value={row.key} checked={!hiddenTabs.includes(row.key)}
                onChange={event => visibility(row.key, event.target.checked)}>{row.label}</Checkbox>},
              {key:'actions', align:'right', render:(_, row, index) => <Space>
                <Button id={'tab-up-' + row.key} disabled={!index} onClick={() => step(row.key, -1)}
                    icon={<UpOutlined aria-hidden/>} title={t('上移') + ' ' + row.label}
                    aria-label={t('上移') + ' ' + row.label}><span className="move-caption">{t('上移')}</span></Button>
                <Button id={'tab-down-' + row.key} disabled={index + 1 === rows.length}
                    icon={<DownOutlined aria-hidden/>} title={t('下移') + ' ' + row.label}
                    aria-label={t('下移') + ' ' + row.label} onClick={() => step(row.key, 1)}>
                  <span className="move-caption">{t('下移')}</span>
                </Button>
              </Space>},
            ]}/>
      </SortableContext>
    </DndContext>
  </div>;
}

export class TabLayoutEditor {
  private readonly container = $('tabVisibility');
  private readonly root = createRoot(this.container);
  private value: TabLayout = {tabOrder:[...defaultTabOrder], hiddenTabs:[], startupTab:'trajectory'};

  read(): TabLayout { return structuredClone(this.value); }

  write(value: TabLayout) {
    this.value = structuredClone(value);
    flushSync(() => this.root.render(<AntProvider container={this.container}>
      <LayoutTable value={this.value} update={next => this.write(next)}/>
    </AntProvider>));
  }
}
