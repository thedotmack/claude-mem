export type BoardLocale = 'en' | 'zh';

export interface BoardStrings {
  title: string;
  statusOnline: (provider: string, version: string) => string;
  statusOffline: string;
  subtitle: (dbSize: string, port: number) => string;
  btnAddMemory: string;
  btnBackup: string;
  btnWebViewer: string;
  btnRefresh: string;
  statObservations: string;
  statSummaries: string;
  statSessions: string;
  statBackup: string;
  backupEnabled: string;
  backupDisabled: string;
  tabObservations: string;
  tabSummaries: string;
  tabSessions: string;
  allProjects: string;
  searchPlaceholder: string;
  loading: string;
  retry: string;
  noDataError: string;
  loadFailed: (msg: string) => string;
  emptyObsSearchTitle: string;
  emptyObsSearchDesc: string;
  emptyObsTitle: string;
  emptyObsDesc: string;
  emptySummariesTitle: string;
  emptySummariesDesc: string;
  emptySessionsTitle: string;
  untitled: string;
  noPrompt: string;
  btnDelete: string;
  btnConfirmDelete: string;
  deletedToast: (id: number) => string;
  deleteFailed: (msg: string) => string;
  fillRequiredToast: string;
  addedToast: string;
  addSkippedToast: string;
  addFailed: (msg: string) => string;
  backupDoneToast: (detail: string) => string;
  backupDisabledToast: string;
  backupFailed: (msg: string) => string;
  openLinkFallback: (url: string) => string;
  sumRequest: string;
  sumInvestigated: string;
  sumLearned: string;
  sumCompleted: string;
  sumNextSteps: string;
  sumNotes: string;
  sessionItems: (count: number) => string;
  modalTitle: string;
  fieldTitle: string;
  fieldTitlePlaceholder: string;
  fieldType: string;
  fieldProject: string;
  fieldContent: string;
  fieldContentPlaceholder: string;
  btnCancel: string;
  btnSave: string;
  summaryBadge: string;
  typeLabels: Record<string, string>;
}

const EN_STRINGS: BoardStrings = {
  title: 'Claude-Mem Memory',
  statusOnline: (provider, version) =>
    `Online · ${provider || 'local'}${version ? ` · v${version}` : ''}`,
  statusOffline: 'Worker Offline',
  subtitle: (dbSize, port) => `Local Worker :${port} · Database ${dbSize}`,
  btnAddMemory: '+ Add Memory',
  btnBackup: 'Backup',
  btnWebViewer: 'Web Viewer ↗',
  btnRefresh: 'Refresh',
  statObservations: 'Memories',
  statSummaries: 'Summaries',
  statSessions: 'Sessions',
  statBackup: 'Local Backup',
  backupEnabled: 'Enabled',
  backupDisabled: 'Not Configured',
  tabObservations: 'Memories',
  tabSummaries: 'Summaries',
  tabSessions: 'Recent Sessions',
  allProjects: 'All Projects',
  searchPlaceholder: 'Search memories, press Enter…',
  loading: 'Loading Claude-Mem records…',
  retry: 'Retry',
  noDataError: 'No memory data received. Click Refresh to try again.',
  loadFailed: (msg) => `Failed to load: ${msg}`,
  emptyObsSearchTitle: 'No matching memories found',
  emptyObsSearchDesc: 'Try a different keyword or switch the project filter to All Projects.',
  emptyObsTitle: 'Memory store is ready',
  emptyObsDesc:
    'Claude-Mem captures project decisions, fixes, and preferences automatically as you work. You can also click "+ Add Memory" to save one manually.',
  emptySummariesTitle: 'No session summaries yet',
  emptySummariesDesc:
    'Completed sessions are summarized automatically and appear here.',
  emptySessionsTitle: 'No recorded sessions yet',
  untitled: '(Untitled)',
  noPrompt: '(No initial prompt recorded)',
  btnDelete: 'Delete',
  btnConfirmDelete: 'Confirm?',
  deletedToast: (id) => `Deleted memory #${id}`,
  deleteFailed: (msg) => `Delete failed: ${msg}`,
  fillRequiredToast: 'Please enter both a title and memory content.',
  addedToast: 'Saved to Claude-Mem',
  addSkippedToast: 'Skipped: project is excluded in Claude-Mem settings.',
  addFailed: (msg) => `Save failed: ${msg}`,
  backupDoneToast: (detail) => `Backup complete${detail ? ` (${detail})` : ''}`,
  backupDisabledToast:
    'Backups are disabled. Enable CLAUDE_MEM_BACKUP_ENABLED in settings.json and restart the worker.',
  backupFailed: (msg) => `Backup failed: ${msg}`,
  openLinkFallback: (url) => `Open in browser: ${url}`,
  sumRequest: 'Request: ',
  sumInvestigated: 'Investigated: ',
  sumLearned: 'Learned: ',
  sumCompleted: 'Completed: ',
  sumNextSteps: 'Next steps: ',
  sumNotes: 'Notes: ',
  sessionItems: (count) => `${count} items`,
  modalTitle: 'Add Long-Term Memory',
  fieldTitle: 'Title',
  fieldTitlePlaceholder: 'e.g. Deployment and coding preferences',
  fieldType: 'Category',
  fieldProject: 'Project',
  fieldContent: 'Content',
  fieldContentPlaceholder: 'Write what you want Claude-Mem to remember across sessions…',
  btnCancel: 'Cancel',
  btnSave: 'Save Memory',
  summaryBadge: 'Summary',
  typeLabels: {
    decision: 'Decision',
    bugfix: 'Bugfix',
    feature: 'Feature',
    discovery: 'Discovery',
    preference: 'Preference',
    refactor: 'Refactor',
    change: 'Change',
    manual: 'Manual',
    commitment: 'Commitment',
  },
};

const ZH_STRINGS: BoardStrings = {
  title: 'Claude-Mem 全局记忆',
  statusOnline: (provider, version) =>
    `运行中 · ${provider || 'local'}${version ? ` · v${version}` : ''}`,
  statusOffline: '后台待机',
  subtitle: (dbSize, port) => `本地服务 :${port} · 数据库 ${dbSize}`,
  btnAddMemory: '+ 新增记忆',
  btnBackup: '快照备份',
  btnWebViewer: '原版网页 ↗',
  btnRefresh: '刷新',
  statObservations: '记忆条目',
  statSummaries: '会话总结',
  statSessions: '已记录会话',
  statBackup: '本地备份',
  backupEnabled: '已开启',
  backupDisabled: '未开启',
  tabObservations: '全部记忆',
  tabSummaries: '会话总结',
  tabSessions: '最近会话',
  allProjects: '全部项目（全局）',
  searchPlaceholder: '搜索记忆标题或正文，按回车…',
  loading: '正在读取 Claude-Mem 记忆库…',
  retry: '重试',
  noDataError: '未获取到记忆数据，请点击刷新重试。',
  loadFailed: (msg) => `加载失败：${msg}`,
  emptyObsSearchTitle: '没有匹配的记忆条目',
  emptyObsSearchDesc: '试试换个关键词，或将项目筛选切换为「全部项目」。',
  emptyObsTitle: '记忆库已就绪',
  emptyObsDesc:
    '日常会话中，Claude-Mem 会自动提炼你的偏好、项目决策与修复经验；你也可以点击右上角「+ 新增记忆」手动写入一条。',
  emptySummariesTitle: '暂无会话总结',
  emptySummariesDesc: '每当你完成一段对话后，后台会自动生成结构化总结并沉淀在这里。',
  emptySessionsTitle: '暂无已记录会话',
  untitled: '（无标题）',
  noPrompt: '（无首条提问记录）',
  btnDelete: '删除',
  btnConfirmDelete: '确认删除？',
  deletedToast: (id) => `已删除记忆 #${id}`,
  deleteFailed: (msg) => `删除失败：${msg}`,
  fillRequiredToast: '请填写标题和记忆内容',
  addedToast: '已写入记忆库',
  addSkippedToast: '已跳过：该项目在配置中被排除',
  addFailed: (msg) => `写入失败：${msg}`,
  backupDoneToast: (detail) => `快照备份完成${detail ? `（${detail}）` : ''}`,
  backupDisabledToast: '未开启本地备份：请在 settings.json 中将 CLAUDE_MEM_BACKUP_ENABLED 设为 true 并重启 worker',
  backupFailed: (msg) => `备份失败：${msg}`,
  openLinkFallback: (url) => `请在浏览器打开 ${url}`,
  sumRequest: '需求：',
  sumInvestigated: '排查：',
  sumLearned: '收获：',
  sumCompleted: '完成：',
  sumNextSteps: '下一步：',
  sumNotes: '备注：',
  sessionItems: (count) => `${count} 条记录`,
  modalTitle: '手动新增长期记忆',
  fieldTitle: '标题',
  fieldTitlePlaceholder: '例如：后端技术栈与部署偏好',
  fieldType: '分类',
  fieldProject: '归属项目',
  fieldContent: '记忆内容',
  fieldContentPlaceholder: '写下你想让 Antigravity 跨会话长期记住的信息…',
  btnCancel: '取消',
  btnSave: '保存记忆',
  summaryBadge: '会话总结',
  typeLabels: {
    decision: '决策',
    bugfix: '修复',
    feature: '功能',
    discovery: '发现',
    preference: '偏好',
    refactor: '重构',
    change: '变更',
    manual: '手动记忆',
    commitment: '约定',
  },
};

export function detectLocale(hostLocale?: string): BoardLocale {
  const raw = (hostLocale || (typeof navigator !== 'undefined' ? navigator.language : '') || '').toLowerCase();
  return raw.startsWith('zh') ? 'zh' : 'en';
}

export function getStrings(locale: BoardLocale): BoardStrings {
  return locale === 'zh' ? ZH_STRINGS : EN_STRINGS;
}
