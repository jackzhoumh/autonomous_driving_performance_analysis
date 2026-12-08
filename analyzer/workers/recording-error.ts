import {errorNotice, message, type UiMessage} from '../../base/i18n/i18n';

/** Distinguish a single unreadable file from a Worker that cannot read even its own Blobs. */
export async function recordingErrorNotice(reason: unknown): Promise<UiMessage> {
  const notice = errorNotice(reason);
  if (notice.key !== '操作失败。原始错误见提示。') return notice;
  try {
    await new Blob(['x']).arrayBuffer();
  } catch {
    return message('当前环境限制了录包 Worker 读取本地文件。请用支持本地文件读取的浏览器打开原 HTML。');
  }
  return notice;
}
