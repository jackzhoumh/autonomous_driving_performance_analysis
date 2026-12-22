import {DashboardOutlined, DownloadOutlined, GlobalOutlined, MoonOutlined,
  SearchOutlined, SunOutlined} from '@ant-design/icons';
import {Alert, Button, Card, ConfigProvider, Descriptions, Drawer, Empty, Input,
  Segmented, Space, Table, Tag, Tooltip, Typography, theme} from 'antd';
import type {TableColumnsType} from 'antd';
import enUS from 'antd/locale/en_US';
import zhCN from 'antd/locale/zh_CN';
import {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';

type Language = 'zh' | 'en';
type Format = 'MCAP' | 'record';
interface Recording {
  file: string;
  scene: Record<Language, string>;
  format: Format;
  source: 'vehicle' | 'simulation';
  duration_s: number | null;
  topics: string[];
}

const labels = {
  zh: {
    product: '自动驾驶性能分析', title: '录包清单', sample: '内置示例数据',
    search: '搜索场景或文件名', formats: '文件格式', all: '全部格式',
    scene: '场景与文件', format: '格式', source: '采集来源', duration: '时长',
    vehicle: '实车', simulation: '仿真', missing: '未记录', details: '录包详情',
    file: '文件路径', topics: '话题', light: '切换到浅色模式', dark: '切换到夜间模式',
    download: '导出 JSON', clear: '清除筛选', empty: '没有匹配的录包',
    noData: '清单中还没有录包', close: '关闭详情',
    badData: '请检查 recordings 中的 JSON 格式和字段，并为每条记录使用唯一文件路径。',
    count: (visible: number, total: number) => `显示 ${visible} / ${total} 个录包`,
  },
  en: {
    product: 'Autonomous Driving Performance Analysis', title: 'Recording catalog',
    sample: 'Built-in sample data', search: 'Search scenarios or filenames',
    formats: 'File format', all: 'All formats', scene: 'Scenario and file', format: 'Format',
    source: 'Source', duration: 'Duration', vehicle: 'Vehicle', simulation: 'Simulation',
    missing: 'Not recorded', details: 'Recording details', file: 'File path', topics: 'Topics',
    light: 'Switch to light mode', dark: 'Switch to dark mode', download: 'Export JSON',
    clear: 'Clear filters', empty: 'No matching recordings', noData: 'The catalog is empty',
    close: 'Close details',
    badData: 'Check the JSON syntax, field types and unique file paths in recordings.',
    count: (visible: number, total: number) => `Showing ${visible} of ${total} recordings`,
  },
};

const root = document.getElementById('root')!;
const preferenceKey = 'antd-recording-template.appearance.v1';

function readAppearance(): {language: Language; dark: boolean} {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? '{}');
    return {language: saved?.language === 'en' ? 'en' : 'zh', dark: saved?.dark === true};
  } catch {
    return {language: 'zh', dark: false};
  }
}

/** Read the editable data block in the HTML before mounting the table. */
function readRecordings(): Recording[] | null {
  try {
    const rows = JSON.parse(document.getElementById('recordings')!.textContent);
    if (!Array.isArray(rows) || !rows.every(row => row &&
        typeof row.file === 'string' && row.file.length > 0 &&
        typeof row.scene?.zh === 'string' && typeof row.scene?.en === 'string' &&
        ['MCAP', 'record'].includes(row.format) && ['vehicle', 'simulation'].includes(row.source) &&
        (row.duration_s === null || (Number.isFinite(row.duration_s) && row.duration_s >= 0)) &&
        Array.isArray(row.topics) && row.topics.every((topic: unknown) => typeof topic === 'string'))) {
      return null;
    }
    return new Set(rows.map(row => row.file)).size === rows.length ? rows : null;
  } catch {
    return null;
  }
}

function exportRecordings(rows: readonly Recording[]) {
  const blob = new Blob([JSON.stringify(rows, null, 2)], {type: 'application/json'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'recordings.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function Catalog({rows, language}: {rows: Recording[]; language: Language}) {
  const [query, setQuery] = useState('');
  const [format, setFormat] = useState<Format | 'all'>('all');
  const [selected, setSelected] = useState<Recording | null>(null);
  const t = labels[language];
  const keyword = query.trim().toLowerCase();
  const visible = rows.filter(row => (format === 'all' || row.format === format) &&
    [row.file, row.scene.zh, row.scene.en].some(value => value.toLowerCase().includes(keyword)));
  const duration = (row: Recording) => row.duration_s === null ? t.missing : String(row.duration_s);
  const columns: TableColumnsType<Recording> = [
    {title: t.scene, key: 'scene', render: (_, row) => <>
      <Button className="record-name" type="link" onClick={() => setSelected(row)}>
        {row.scene[language]}
      </Button>
      <Typography.Text className="record-path" type="secondary">{row.file}</Typography.Text>
    </>},
    {title: t.format, dataIndex: 'format', width: 90,
      render: (value: Format) => <Tag color={value === 'MCAP' ? 'blue' : 'purple'}>{value}</Tag>},
    {title: t.source, key: 'source', responsive: ['md'], width: '20%', render: (_, row) => t[row.source]},
    {title: `${t.duration} (s)`, key: 'duration', responsive: ['sm'], width: '17%', align: 'right',
      render: (_, row) => <span className="duration">{duration(row)}</span>},
  ];
  return <main className="frame">
    <div className="page-heading">
      <div><Typography.Title>{t.title}</Typography.Title>
        <Typography.Text type="secondary">{t.sample}</Typography.Text></div>
      <Button type="primary" icon={<DownloadOutlined aria-hidden />} disabled={!visible.length}
          onClick={() => exportRecordings(visible)}>{t.download}</Button>
    </div>
    <Card styles={{body: {padding: 0}}}>
      <div className="filters">
        <Segmented<Format | 'all'> aria-label={t.formats} value={format} onChange={setFormat}
            options={[{value: 'all', label: t.all}, 'MCAP', 'record']} />
        <Input className="search" aria-label={t.search} placeholder={t.search} allowClear
            prefix={<SearchOutlined aria-hidden />} value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      <Table<Recording> rowKey="file" tableLayout="fixed" size="middle" columns={columns}
          dataSource={visible} pagination={false} locale={{emptyText:
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={rows.length ? t.empty : t.noData}>
              {rows.length > 0 && <Button onClick={() => {setFormat('all'); setQuery('');}}>
                {t.clear}</Button>}
            </Empty>}} />
      <div className="result-count" role="status"><Typography.Text type="secondary">
        {t.count(visible.length, rows.length)}
      </Typography.Text></div>
    </Card>
    <Drawer title={t.details} open={selected !== null} onClose={() => setSelected(null)}
        closable={{'aria-label': t.close}} size="min(440px, 100%)" getContainer={() => root}>
      {selected && <div className="metadata"><Typography.Title level={3}>
        {selected.scene[language]}</Typography.Title>
        <Descriptions column={1} items={[
          {key: 'file', label: t.file, children: <code>{selected.file}</code>},
          {key: 'format', label: t.format, children: selected.format},
          {key: 'source', label: t.source, children: t[selected.source]},
          {key: 'duration', label: `${t.duration} (s)`, children: duration(selected)},
          {key: 'topics', label: t.topics, children: selected.topics.length ?
            <ul className="topics">{selected.topics.map((topic, index) =>
              <li key={index}>{topic}</li>)}</ul> : '—'},
        ]} />
      </div>}
    </Drawer>
  </main>;
}

function Workspace({rows, language, dark, toggleLanguage, toggleTheme}: {
  rows: Recording[] | null; language: Language; dark: boolean;
  toggleLanguage: () => void; toggleTheme: () => void;
}) {
  const {token} = theme.useToken();
  const t = labels[language];
  const themeLabel = dark ? t.light : t.dark;
  return <div className="workspace" style={{
    background: token.colorBgLayout, color: token.colorText, fontFamily: token.fontFamily,
  }}>
    <header className="masthead" style={{
      background: token.colorBgContainer, borderColor: token.colorBorderSecondary,
    }}>
      <div className="frame">
        <div className="identity"><span className="product-icon" style={{
          background: token.colorPrimary, color: token.colorTextLightSolid,
        }}><DashboardOutlined aria-hidden /></span>{t.product}</div>
        <Space size={4}>
          <Button type="text" icon={<GlobalOutlined aria-hidden />} onClick={toggleLanguage}>
            {language === 'zh' ? 'English' : '中文'}</Button>
          <Tooltip title={themeLabel} trigger={['hover', 'focus']}>
            <Button type="text" aria-label={themeLabel} onClick={toggleTheme}
                icon={dark ? <SunOutlined aria-hidden /> : <MoonOutlined aria-hidden />} />
          </Tooltip>
        </Space>
      </div>
    </header>
    {rows ? <Catalog rows={rows} language={language} /> :
      <main className="frame"><Alert type="error" showIcon title={t.badData} /></main>}
  </div>;
}

function Template({rows}: {rows: Recording[] | null}) {
  const [appearance, setAppearance] = useState(readAppearance);
  const {language, dark} = appearance;
  useEffect(() => {
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    document.title = `${labels[language].title} · ${labels[language].product}`;
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(appearance));
    } catch {
      // file:// pages may only allow preferences for the current session.
    }
  }, [appearance, dark, language]);
  return <ConfigProvider locale={language === 'zh' ? zhCN : enUS}
      theme={{algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm}}
      button={{autoInsertSpace: false}} getPopupContainer={() => root}>
    <Workspace rows={rows} language={language} dark={dark}
        toggleLanguage={() => setAppearance({...appearance, language: language === 'zh' ? 'en' : 'zh'})}
        toggleTheme={() => setAppearance({...appearance, dark: !dark})} />
  </ConfigProvider>;
}

createRoot(root).render(<Template rows={readRecordings()} />);
