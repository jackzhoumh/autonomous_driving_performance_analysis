import {Progress} from 'antd';
import {createRoot} from 'react-dom/client';
import {AntProvider} from './ant-provider';

/** Workers report fractions. Coalesce updates on the existing React root. */
export function createTaskProgress(host: HTMLElement, description: HTMLElement) {
  const root = createRoot(host);
  return (fraction: number) => {
    const percent = Number.isFinite(fraction) ? Math.max(0, Math.min(100, fraction * 100)) : 0;
    root.render(<AntProvider container={host}>
      <Progress percent={percent} showInfo={false} size="small" aria-labelledby={description.id}/>
    </AntProvider>);
  };
}
