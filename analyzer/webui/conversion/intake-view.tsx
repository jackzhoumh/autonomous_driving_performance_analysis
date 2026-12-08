import {InboxOutlined} from '@ant-design/icons';
import {Button, Checkbox, Space, Upload} from 'antd';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {AntProvider} from '../../../ui/ant-provider';
import {t} from '../../../base/i18n/i18n';

interface IntakeActions {
  files():void; directory():void; reset():void; clear():void;
}
function Intake({drop,actions}: {drop:(transfer:DataTransfer)=>void;actions?:IntakeActions}) {
  const [recursive,setRecursive] = useState(false);
  const controls = actions && <Space wrap size={8} id="conversionIntakeActions">
    <Button id="conversionAddFiles" onClick={actions.files}>{t('添加文件')}</Button>
    <Button id="conversionAddDirectory" onClick={actions.directory}>{t('添加文件夹')}</Button>
    <Checkbox id="conversionRecursive" checked={recursive}
        onChange={e=>setRecursive(e.target.checked)}>{t('包含子文件夹')}</Checkbox>
    <Button id="conversionReset" onClick={actions.reset}>{t('清除设置')}</Button>
    <Button id="conversionClear" onClick={actions.clear}>{t('清除全部数据')}</Button>
  </Space>;
  const dragger = <div onDropCapture={event=>{
    event.preventDefault();event.stopPropagation();drop(event.dataTransfer);
  }}>
    <Upload.Dragger multiple hasControlInside openFileDialogOnClick={false} showUploadList={false}
        styles={!actions ? {trigger:{background:'transparent', border:0}} : undefined}
        beforeUpload={()=>Upload.LIST_IGNORE}>
      {controls ?? <div id="dropzoneContent">
        <span className="dropzone-glyph" aria-hidden="true"><InboxOutlined/></span>
        <strong>{t('将 record / MCAP 拖到这里')}</strong>
        <span>{t('支持多个录制分段。所有解码与计算均在本机浏览器中完成。')}</span>
        <span className="muted">{t('无需服务器 · 无需上传 · 无需安装运行环境')}</span>
      </div>}
    </Upload.Dragger>
  </div>;
  return <>{dragger}{!actions && <div id="dropzonePicker"/>}</>;
}

export function intakeView(host:HTMLElement,drop:(transfer:DataTransfer)=>void,actions?:IntakeActions) {
  const root = createRoot(host);
  const render = () => flushSync(()=>root.render(<AntProvider container={host}>
    <Intake actions={actions} drop={drop}/>
  </AntProvider>));
  render();
  const observer = new MutationObserver(render);
  observer.observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
}
