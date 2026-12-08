export type StartupCopy = readonly [string, string];
export type StartupLocale = 'zh-CN' | 'en';

export const startupWaiting = ['正在打开网页…', 'Opening the page…'] as const;
export const startupHelp = ['无法打开？', 'Having trouble opening the page?'] as const;

export const startupSteps = {
  waiting: ['0/5 · 等待启动', '0/5 · Waiting to start'],
  verify: ['1/5 · 正在校验页面 SHA-512', '1/5 · Checking the page SHA-512'],
  authEntry: ['2/5 · 正在加载认证入口', '2/5 · Loading the authentication component'],
  authorize: ['3/5 · 正在检查网页授权', '3/5 · Checking page access'],
  password: ['3/5 · 等待网页口令', '3/5 · Waiting for the page password'],
  resources: ['4/5 · 正在解密并解压分析资源', '4/5 · Decrypting and unpacking analysis resources'],
  workspace: ['5/5 · 正在初始化工作区', '5/5 · Initializing the workspace'],
} as const;
export type StartupStep = keyof typeof startupSteps;

export const attachmentGuide = [
  '若一直停在这里，请在腾讯文档中单独导入原始 HTML 文件，再从文件列表直接打开，或下载后用系统浏览器打开。',
  'If this message stays on screen, import the original HTML as a separate file in Tencent Docs and open it from the file list, or download it and open it in your browser.',
] as const;

export const startupErrors = {
  structure: ['文件校验失败。页面结构、发布数据或校验记录不完整。请重新获取可信的原 HTML。',
    'File verification failed. The page structure, release data or digest record is invalid. Obtain a trusted copy of the original HTML.'],
  unsupported: ['文件校验失败。当前打开方式未匹配此构建启用的检查。请使用允许的入口打开原 HTML。',
    'File verification failed. This page matches none of the checks enabled in this build. Open the original HTML in an allowed environment.'],
  mismatch: ['文件校验失败。页面 SHA-512 摘要不一致。请重新获取可信的原 HTML。',
    'File verification failed. The page SHA-512 digest does not match. Obtain a trusted copy of the original HTML.'],
  digest: ['无法完成页面 SHA-512 摘要计算。请用系统浏览器打开原 HTML 后重试。',
    'The page SHA-512 check could not be completed. Open the original HTML in your browser and try again.'],
  releaseData: ['页面校验已通过，发布包格式无效。请重新获取可信的原 HTML。',
    'The page check passed, but the release package format is invalid. Obtain a trusted copy of the original HTML.'],
  authResource: ['页面校验已通过，认证资源读取或解压失败。请重新获取原 HTML 并用系统浏览器打开。',
    'The page check passed, but the authentication resources could not be read or unpacked. Obtain the original HTML and open it in your browser.'],
  authScript: ['页面校验已通过，认证组件未启动。请从文件列表直接打开原 HTML，或下载后用系统浏览器打开。',
    'The page check passed, but the authentication component did not start. Open the original HTML from the file list or download it and use your browser.'],
  authorization: ['页面校验已通过，授权组件无法完成验证。请用系统浏览器重新打开原 HTML。',
    'The page check passed, but access verification could not be completed. Reopen the original HTML in your browser.'],
  resources: ['页面校验已通过，分析资源解密、解压或校验失败。请重新获取可信的原 HTML。',
    'The page check passed, but analysis resources could not be decrypted, unpacked or verified. Obtain a trusted copy of the original HTML.'],
  workspaceScript: ['页面校验已通过，工作区脚本未启动。请下载原 HTML 并用系统浏览器打开。',
    'The page check passed, but the workspace script did not start. Download the original HTML and open it in your browser.'],
  workspace: ['页面校验已通过，工作区初始化失败。请用系统浏览器重新打开原 HTML。',
    'The page check passed, but workspace initialization failed. Reopen the original HTML in your browser.'],
} as const;
export type StartupFailure = keyof typeof startupErrors;

export function startupText(copy: StartupCopy, locale?: StartupLocale) {
  return locale ? copy[locale === 'en' ? 1 : 0] : copy.join(' / ');
}
