import {Alert, Button, Form, Input, Modal, Select, Space, Typography} from 'antd';
import type {InputRef} from 'antd';
import {useLayoutEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {AntProvider} from '../../ui/ant-provider';
import type {Scope} from '../../components/security/format';

interface Prompt {
  scope: Scope;
  locale: 'zh-CN' | 'en';
  product: string;
  title: string;
  label: string;
  hint: string;
  startup?: string;
  warning?: string;
  error: string;
  cancel: string;
  submit: string;
  language: string;
  working: boolean;
  changeLanguage(locale: 'zh-CN' | 'en'): void;
  dismiss(): void;
  verify(password: string): void;
}

function AccessForm({prompt}: {prompt: Prompt}) {
  const [password, setPassword] = useState('');
  const input = useRef<InputRef>(null);
  useLayoutEffect(() => { input.current?.focus(); }, [prompt.scope, prompt.error]);
  return <Modal open centered getContainer={false} closable={false} footer={null}
      keyboard={false} mask={{closable: false}} width={420}
      title={<span id="accessTitle">{prompt.title}</span>}>
    <Space orientation="vertical" size="middle" style={{width:'100%'}}>
      <Space wrap style={{width:'100%', justifyContent:'space-between'}}>
        <Typography.Text strong id="accessProduct">{prompt.product}</Typography.Text>
        <Select virtual={false} id="accessLanguage" aria-label={prompt.language} value={prompt.locale}
            onChange={prompt.changeLanguage} options={[
              {value:'zh-CN', label:'中文'}, {value:'en', label:'English'},
            ]}/>
      </Space>
      {prompt.warning && <Alert type="warning" showIcon role="alert" title={prompt.warning}/>}
      {prompt.startup && <Typography.Text role="status" aria-atomic="true">{prompt.startup}</Typography.Text>}
      <Typography.Paragraph id="accessHint">{prompt.hint}</Typography.Paragraph>
      <Form id="accessForm" layout="vertical" onFinish={() => {
        setPassword('');
        prompt.verify(password);
      }}>
        <Form.Item label={<label id="accessLabel" htmlFor="accessPassword">{prompt.label}</label>}
            validateStatus={prompt.error ? 'error' : undefined}
            help={<span id="accessError" role="alert">{prompt.error}</span>}>
          <Input.Password ref={input} id="accessPassword" autoComplete="current-password"
              value={password} onChange={event => setPassword(event.target.value)}
              aria-label={prompt.label} aria-describedby="accessHint accessError"/>
        </Form.Item>
        <Space style={{width:'100%', justifyContent:'flex-end'}}>
          {prompt.scope === 'settings' &&
              <Button id="accessCancel" onClick={prompt.dismiss}>{prompt.cancel}</Button>}
          <Button id="accessSubmit" type="primary" htmlType="submit" loading={prompt.working}>
            {prompt.submit}
          </Button>
        </Space>
      </Form>
    </Space>
  </Modal>;
}

export function createAccessForm(dialog: HTMLDialogElement) {
  const root = createRoot(dialog);
  return (prompt?: Prompt) => flushSync(() => root.render(prompt ?
    <AntProvider container={dialog} language={prompt.locale}>
      <AccessForm key={prompt.scope} prompt={prompt}/>
    </AntProvider> : null));
}
