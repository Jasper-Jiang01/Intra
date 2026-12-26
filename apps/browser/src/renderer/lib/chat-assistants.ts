export interface ChatAssistantPreset {
  id: 'general' | 'triage' | 'docs' | 'research';
  nameZh: string;
  nameEn: string;
  descZh: string;
  descEn: string;
  defaultToolMode: 'operate' | 'observe';
  systemPrompt: string;
}

export const CHAT_ASSISTANT_PRESETS: readonly ChatAssistantPreset[] = [
  {
    id: 'general',
    nameZh: '通用助手',
    nameEn: 'General',
    descZh: '日常对话与安全网页协作',
    descEn: 'Everyday chat & safe page assistance',
    defaultToolMode: 'operate',
    systemPrompt: '',
  },
  {
    id: 'triage',
    nameZh: '报错排障',
    nameEn: 'Error Triage',
    descZh: '定位根因、堆栈与影响范围（优先只读）',
    descEn: 'Root cause, stack frames & blast radius',
    defaultToolMode: 'observe',
    systemPrompt:
      'Focus on incident triage: summarize error type, root cause hypothesis, key stack frames, affected endpoint/release, and concrete next verification steps in concise bullet points. Avoid destructive actions.',
  },
  {
    id: 'docs',
    nameZh: '文档查证',
    nameEn: 'Doc Review',
    descZh: '提炼结论、争议点与可回跳原文依据',
    descEn: 'Distill facts, open questions & citations',
    defaultToolMode: 'observe',
    systemPrompt:
      'Focus on factual document review: quote short exact passages as evidence, distinguish facts from assumptions, and present key takeaways, risks, and open questions clearly.',
  },
  {
    id: 'research',
    nameZh: '调研提取',
    nameEn: 'Extract',
    descZh: '把网页整理为结构化 Markdown 表格与对比',
    descEn: 'Turn pages into clean Markdown tables',
    defaultToolMode: 'operate',
    systemPrompt:
      'Focus on structured extraction: organize pricing, specs, features, or table data into crisp Markdown tables, explicitly noting any missing or ambiguous fields.',
  },
];

export interface ChatSlashCommand {
  cmd: string;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
  kind: 'prompt' | 'action';
  promptZh?: string;
  promptEn?: string;
  readOnly?: boolean;
}

export const CHAT_SLASH_COMMANDS: readonly ChatSlashCommand[] = [
  {
    cmd: '/summary',
    labelZh: '总结当前页面',
    labelEn: 'Summarize page',
    descZh: '提炼核心要点与关键结论',
    descEn: 'Extract key takeaways',
    kind: 'prompt',
    promptZh: '请总结当前网页的核心要点，用简洁列表输出关键结论与下一步建议。',
    promptEn: 'Summarize the current webpage into concise bullet points and next steps.',
    readOnly: true,
  },
  {
    cmd: '/triage',
    labelZh: '排查当前报错',
    labelEn: 'Triage error',
    descZh: '分析堆栈、根因与影响面',
    descEn: 'Analyze error, stack & cause',
    kind: 'prompt',
    promptZh: '请分析当前页面中的报错信息，给出错误类型、疑似根因、关键证据与排查建议。',
    promptEn: 'Analyze the error on this page: type, likely root cause, key evidence, and next steps.',
    readOnly: true,
  },
  {
    cmd: '/extract',
    labelZh: '提取为表格',
    labelEn: 'Extract table',
    descZh: '将关键数据整理成 Markdown 表格',
    descEn: 'Format key data as Markdown table',
    kind: 'prompt',
    promptZh: '请将当前页面中的关键信息（如参数、价格、状态、列表项）提取为清晰的 Markdown 表格。',
    promptEn: 'Extract the key structured data on this page into a clean Markdown table.',
    readOnly: true,
  },
  {
    cmd: '/observe',
    labelZh: '扫描可操作控件',
    labelEn: 'Inspect controls',
    descZh: '查看当前页面与 @N 控件清单',
    descEn: 'Read page & list @N controls',
    kind: 'prompt',
    promptZh: '读取当前网页内容和可操作控件清单（标注哪些控件被锁定）。',
    promptEn: 'Observe the current page and list interactive @N controls (noting locked ones).',
    readOnly: true,
  },
  {
    cmd: '/clear',
    labelZh: '清除上下文',
    labelEn: 'Clear context',
    descZh: '插入分割线，保留历史记录并重置 AI 记忆',
    descEn: 'Insert divider and reset model memory',
    kind: 'action',
  },
  {
    cmd: '/export',
    labelZh: '导出 Markdown',
    labelEn: 'Export Markdown',
    descZh: '将当前对话保存为 .md 文件',
    descEn: 'Save this conversation as .md',
    kind: 'action',
  },
];
