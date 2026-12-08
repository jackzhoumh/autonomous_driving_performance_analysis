export const shellNotice = {
  full: {
    'zh-CN': '完整检查通过。',
    en: 'Full integrity check passed.',
  },
  feishu: {
    'zh-CN': '飞书内嵌网页检查通过。当前预览使用飞书的内容安全策略，复制和打印由飞书管理。',
    en: 'Feishu embedded page check passed. Feishu controls the content security policy, copying and printing in this preview.',
  },
  kdocs: {
    'zh-CN': '金山文档小程序检查通过。当前预览已移除原网页的内容安全策略标签，请确认文件来源。',
    en: 'KDocs mini program check passed. This preview removed the original content security policy tag. Check the source of the file.',
  },
} as const;
