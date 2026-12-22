import {Checkbox, Form, Input, InputNumber, Radio, Slider, Typography} from 'antd';
import {useSyncExternalStore} from 'react';
import {createPortal, flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {t} from '../../../base/i18n/i18n';
import {AntProvider} from '../../../ui/ant-provider';
import {$} from '../../../ui/ui';
import {settingsCache} from '../../app/worker-asset';

const cacheDescriptions = {
  indexedDB: 'IndexedDB · 保留浏览器数据时，刷新或重开此页面均可恢复。',
  sessionStorage: '标签页缓存 · 刷新此标签页可恢复，保留到标签页会话结束。',
  memory: '页面内存 · 仅本次页面有效，刷新或关闭后丢失本次修改。',
};

function CacheStatus() {
  const location = useSyncExternalStore(listener => settingsCache.subscribe(listener), () => settingsCache.location);
  return <Form.Item label={t('当前缓存位置')}>
    <Typography.Text id="settingsCacheStatus" role="status" data-location={location}>
      {t(cacheDescriptions[location])}
    </Typography.Text>
  </Form.Item>;
}

interface Fields {name:string; raw:string; applyRaw:boolean; delay:number|null; startupDiagnostics?:boolean;}
/** One form state is shared across the profile and advanced settings panels. */
export class DraftForm {
  private readonly nameHost = $('profileNameField');
  private readonly rawHost = $('profileRawField');
  private readonly root = createRoot(this.nameHost);
  private fields: Fields = {name:'',raw:'',applyRaw:false,delay:1};
  savedRaw = '';
  get value() { return this.fields; }
  update(values:Partial<Fields>) {
    this.fields = {...this.fields,...values};
    this.draw();
  }
  draw() {
    const fields = this.fields;
    flushSync(()=>this.root.render(<AntProvider container={this.nameHost}>
      <Form component={false}>
        <Form.Item label={t('配置名称')} htmlFor="profileName">
          <Input id="profileName" value={fields.name} onChange={e=>this.update({name:e.target.value})}/>
        </Form.Item>
        <CacheStatus/>
        {createPortal(<Form.Item label={<span id="startupDiagnosticsLabel">{t('启动诊断与预览提示')}</span>}>
          <Radio.Group id="startupDiagnostics" aria-labelledby="startupDiagnosticsLabel"
            style={{display: 'flex', flexWrap: 'wrap', gap: '4px 12px'}}
            value={fields.startupDiagnostics === undefined ? 'build' : fields.startupDiagnostics ? 'show' : 'hide'}
            onChange={({target: {value}}) => this.update({startupDiagnostics: value === 'build' ? undefined : value === 'show'})}
            options={[
              {value: 'build', label: t('使用构建默认值')},
              {value: 'show', label: t('显示')},
              {value: 'hide', label: t('隐藏')},
            ]}/>
        </Form.Item>, $('startupDiagnosticsField'))}
        {createPortal(<div data-delay-editor="">
          <label htmlFor="tooltipDelaySec">{t('悬停与长按提示阈值')} (s)</label>
          <Slider orientation="vertical" style={{height:120,touchAction:'none'}} min={0.1} max={10} step={0.1} value={Math.max(.1,Math.min(10,fields.delay ?? 1))}
            ariaLabelForHandle={t('悬停与长按提示阈值')} tooltip={{open:false}}
            onChange={delay=>this.update({delay})}/>
          <InputNumber id="tooltipDelaySec" aria-label={t('悬停与长按提示阈值')} min={0} step={0.1}
            value={fields.delay} onChange={delay=>this.update({delay})}/>
        </div>,$('hintDelayField'))}
        {createPortal(<>
          <Input.TextArea id="profileJson" aria-label={t('高级 JSON')} rows={18} spellCheck={false}
              value={fields.raw} onChange={e=>this.update({raw:e.target.value})}/>
          <Checkbox id="useJson" checked={fields.applyRaw}
              onChange={e=>this.update({applyRaw:e.target.checked})}>{t('应用时使用此 JSON 内容')}</Checkbox>
        </>,this.rawHost)}
      </Form>
    </AntProvider>));
  }
}
