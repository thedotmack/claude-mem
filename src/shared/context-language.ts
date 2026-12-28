// Only the surrounding text is localized. Mode names, type IDs, references,
// tool calls, paths and the user's own text are never translated.
const english = {
  locale: 'en-US',
  pointer: 'Access Claude-Mem Rules + Tools:',
  title: '# Claude-Mem Rules + Tools',
  timeline: '## Reading the startup timeline',
  description: "The SessionStart message is this project's recent claude-mem timeline, grouped by day, oldest first; the newest entry is last.",
  format: 'Format: ID TIME TYPE TITLE (a `"` time is the same as the row above)',
  legend: 'Legend:',
  mode: 'Mode:',
  projectMode: (mode: string, legend: string) => `This project's mode: ${mode}. Legend: ${legend}`,
  workerFetch: 'Fetch details: get_observations([IDs]) | Search: mem-search skill',
  serverFetch: 'Fetch details: observation_search by title (short refs are display-only)',
  untitled: 'Untitled',
  session: 'Session started',
  investigated: 'Investigated',
  learned: 'Learned',
  completed: 'Completed',
  nextSteps: 'Next Steps',
  notes: 'Notes',
  previously: 'Previously',
  assistant: 'A:',
  empty: 'No previous sessions found.',
};

const chinese: Partial<typeof english> = {
  locale: 'zh-CN',
  pointer: '查看 Claude-Mem 规则与工具：',
  title: '# Claude-Mem 规则与工具',
  timeline: '## 如何阅读启动时的时间线',
  description: 'SessionStart 消息展示本项目最近的 claude-mem 记录，按天分组，从旧到新排列，最新的记录在最后。',
  format: '格式：ID 时间 类型 标题（时间栏中的 `"` 表示与上一行相同）',
  legend: '图例：',
  mode: '模式：',
  projectMode: (mode, legend) => `本项目的模式：${mode}。图例：${legend}`,
  workerFetch: '查看详情：get_observations([IDs]) | 搜索：mem-search 技能',
  serverFetch: '查看详情：使用 observation_search 按标题搜索（短标识仅供显示）',
  untitled: '无标题',
  session: '会话开始',
  investigated: '已调查',
  learned: '发现',
  completed: '已完成',
  nextSteps: '下一步',
  notes: '备注',
  previously: '上次会话',
  assistant: '助手：',
  empty: '未找到以往的会话。',
};

const localized = { ...english, ...chinese };
export function contextStrings(language?: string) {
  return language === 'zh' ? localized : english;
}
