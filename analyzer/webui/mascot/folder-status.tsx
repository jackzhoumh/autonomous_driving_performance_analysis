import {Button, Space, Typography} from 'antd';
import {t, translate, type Language} from '../../../base/i18n/i18n';
import type {FolderSnapshot, ModelSyncResult} from '../../../components/mascot/model-directory';

export function ImportIssues({result, locale}: {result: ModelSyncResult; locale: Language}) {
  if (!result.issues.length) return null;
  return (
    <details open={!result.records.length}>
      <summary>{t('查看未加载的文件（{0}）', result.issues.length)}</summary>
      <ul style={{maxHeight: 180, overflowY: 'auto', paddingInlineStart: 20, whiteSpace: 'pre-line'}}>
        {result.issues.map(({path, reason}, index) => (
          <li key={index}><bdi>{path}</bdi> · {translate(reason, locale)}{reason.detail && '\n' + reason.detail}</li>
        ))}
      </ul>
    </details>
  );
}

interface FolderStatusProps {
  snapshot: FolderSnapshot;
  locale: Language;
  busy: boolean;
  persistent: boolean;
  onReload: () => void;
  onAuthorize: () => void;
  onForget: () => void;
}

export function FolderStatus({snapshot, locale, busy, persistent, onReload, onAuthorize, onForget}: FolderStatusProps) {
  const {directory, permission, error, result} = snapshot;
  const needsPermission = permission === 'prompt' || permission === 'denied';
  const summary = result ?? directory?.last;
  if (!directory && !error && !result && !snapshot.busy) return null;
  return (
    <div style={{minWidth: 0, overflowWrap: 'anywhere'}} data-mascot-directory="">
      {directory && (
        <Space wrap>
          <strong>{t('上次文件夹')} <bdi>{directory.name}</bdi></strong>
          {directory.handle && (
            <Button id="mascotReloadFolderBtn" size="small" disabled={busy} onClick={onReload}>
              {t('重新加载')}
            </Button>
          )}
          {directory.handle && needsPermission && (
            <Button id="mascotAuthorizeFolderBtn" size="small" disabled={busy} onClick={onAuthorize}>
              {t('重新授权')}
            </Button>
          )}
          <Button id="mascotForgetFolderBtn" size="small" disabled={busy} onClick={onForget}>
            {t('忘记文件夹')}
          </Button>
        </Space>
      )}
      <div role="status" style={{whiteSpace: 'pre-line'}}>
        {directory && <Typography.Text type="secondary">
          {!directory.handle || permission === 'unavailable' ? t('无法自动读取此文件夹。文件变动后请重新选择。') :
            needsPermission ? t('模型文件夹需要授权，现有模型保留。') :
            !persistent ? t('目录授权仅在本页有效。') :
            permission === 'granted' ? t('已获读取权限。开启看板娘后，下次打开网页将自动加载。') :
            t('已记住文件夹，加载时检查读取权限。')}
        </Typography.Text>}
        {snapshot.busy ? <div>{t('正在扫描模型文件夹…')}</div> : error ?
          <div><Typography.Text type="danger">{translate(error, locale)}{error.detail && '\n' + error.detail}</Typography.Text></div> :
          summary && <div>{t('上次加载结果：新增 {0}，更新 {1}，重复 {2}，跳过 {3}，失败 {4}。',
            summary.added, summary.updated, summary.duplicates, summary.skipped, summary.failed)}</div>}
      </div>
      {!error && !snapshot.busy && result && <ImportIssues result={result} locale={locale}/>}
    </div>
  );
}
