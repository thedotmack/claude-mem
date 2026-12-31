export type BoardLocale = 'en' | 'zh';

export interface BoardStrings {
  title: string;
  statusOnline: (provider: string, version: string) => string;
  statusOffline: string;
  subtitle: (dbSize: string | null, port: number) => string;
  btnAddMemory: string;
  btnBackup: string;
  btnCheckUpdate: string;
  checkingUpdate: string;
  btnFeedback: string;
  btnWebViewer: string;
  btnRefresh: string;
  btnSearch: string;
  btnClearFilters: string;
  btnLoadMore: string;
  loadingMore: string;
  loadMoreFailed: (msg: string) => string;
  showingCount: (shown: number, total: number | null) => string;
  updateUpToDate: (version: string) => string;
  updateAvailable: (current: string, latest: string) => string;
  updateCheckFailed: (msg: string) => string;
  btnCopyCommand: string;
  copiedCommandToast: string;
  copyCommandFallback: (cmd: string) => string;
  btnReleaseNotes: string;
  btnDismiss: string;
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
  allTypes: string;
  searchPlaceholder: string;
  conceptSearchHint: (concept: string) => string;
  loading: string;
  retry: string;
  noDataError: string;
  loadFailed: (msg: string) => string;
  workerErrorTitle: string;
  statsErrorBanner: (msg: string) => string;
  searchErrorTitle: string;
  observationsErrorTitle: string;
  summariesErrorTitle: string;
  sessionsErrorTitle: string;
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
  deleteButtonHint: string;
  deletePermanentWarning: string;
  btnConfirmPermanentDelete: string;
  deletedToast: (id: number) => string;
  deleteFailed: (msg: string) => string;
  factsOmittedNote: (count: number) => string;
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
  subtitle: (dbSize, port) =>
    dbSize ? `Local Worker :${port} · Database ${dbSize}` : `Local Worker :${port}`,
  btnAddMemory: '+ Add Memory',
  btnBackup: 'Backup',
  btnCheckUpdate: 'Check Updates',
  checkingUpdate: 'Checking…',
  btnFeedback: 'Feedback ↗',
  btnWebViewer: 'Web Viewer ↗',
  btnRefresh: 'Refresh',
  btnSearch: 'Search',
  btnClearFilters: 'Clear',
  btnLoadMore: 'Load more',
  loadingMore: 'Loading…',
  loadMoreFailed: (msg) => `Failed to load more: ${msg}`,
  showingCount: (shown, total) =>
    total !== null ? `Showing ${shown} of ${total}` : `Showing ${shown}`,
  updateUpToDate: (version) => `Up to date — running the latest promoted release (v${version}).`,
  updateAvailable: (current, latest) => `Update available: v${current} → v${latest}`,
  updateCheckFailed: (msg) => `Update check failed: ${msg}`,
  btnCopyCommand: 'Copy command',
  copiedCommandToast: 'Copied update command to clipboard',
  copyCommandFallback: (cmd) => `Run in terminal: ${cmd}`,
  btnReleaseNotes: 'Release notes ↗',
  btnDismiss: 'Dismiss',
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
  allTypes: 'All Types',
  searchPlaceholder: 'Search memories…',
  conceptSearchHint: (concept) => `Search memories tagged "${concept}"`,
  loading: 'Loading Claude-Mem records…',
  retry: 'Retry',
  noDataError: 'No memory data received. Click Refresh to try again.',
  loadFailed: (msg) => `Failed to load: ${msg}`,
  workerErrorTitle: 'Could not reach the Claude-Mem worker',
  statsErrorBanner: (msg) => `Could not load database statistics: ${msg}`,
  searchErrorTitle: 'Search request failed',
  observationsErrorTitle: 'Could not load memories',
  summariesErrorTitle: 'Could not load session summaries',
  sessionsErrorTitle: 'Could not load recent sessions',
  emptyObsSearchTitle: 'No matching memories found',
  emptyObsSearchDesc: 'Try a different keyword or reset the project and type filters.',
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
  deleteButtonHint: 'Permanently delete this memory (cannot be undone)',
  deletePermanentWarning: 'Permanent delete — cannot be undone',
  btnConfirmPermanentDelete: 'Delete permanently',
  deletedToast: (id) => `Permanently deleted memory #${id}`,
  deleteFailed: (msg) => `Delete failed: ${msg}`,
  factsOmittedNote: (count) =>
    `+${count} more ${count === 1 ? 'fact' : 'facts'} not shown (open Web Viewer to see all)`,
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
    security_alert: 'Security Alert',
    security_note: 'Security Note',
    sensitive: 'Sensitive',
  },
};

const ZH_STRINGS: BoardStrings = {
  title: 'Claude-Mem 全局记忆',
  statusOnline: (provider, version) =>
    `运行中 · ${provider || 'local'}${version ? ` · v${version}` : ''}`,
  statusOffline: '后台待机',
  subtitle: (dbSize, port) =>
    dbSize ? `本地服务 :${port} · 数据库 ${dbSize}` : `本地服务 :${port}`,
  btnAddMemory: '+ 新增记忆',
  btnBackup: '快照备份',
  btnCheckUpdate: '检查更新',
  checkingUpdate: '检查中…',
  btnFeedback: '反馈 ↗',
  btnWebViewer: '原版网页 ↗',
  btnRefresh: '刷新',
  btnSearch: '搜索',
  btnClearFilters: '清除',
  btnLoadMore: '加载更多',
  loadingMore: '加载中…',
  loadMoreFailed: (msg) => `加载更多失败：${msg}`,
  showingCount: (shown, total) =>
    total !== null ? `已显示 ${shown} / ${total} 条` : `已显示 ${shown} 条`,
  updateUpToDate: (version) => `已是最新版本（当前 v${version}）。`,
  updateAvailable: (current, latest) => `发现新版本：v${current} → v${latest}`,
  updateCheckFailed: (msg) => `检查更新失败：${msg}`,
  btnCopyCommand: '复制命令',
  copiedCommandToast: '已复制更新命令到剪贴板',
  copyCommandFallback: (cmd) => `请在终端运行：${cmd}`,
  btnReleaseNotes: '更新日志 ↗',
  btnDismiss: '关闭',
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
  allTypes: '全部类型',
  searchPlaceholder: '搜索记忆，按回车…',
  conceptSearchHint: (concept) => `搜索包含「${concept}」的记忆`,
  loading: '正在读取 Claude-Mem 记忆库…',
  retry: '重试',
  noDataError: '未获取到记忆数据，请点击刷新重试。',
  loadFailed: (msg) => `加载失败：${msg}`,
  workerErrorTitle: '无法连接 Claude-Mem 后台服务',
  statsErrorBanner: (msg) => `统计信息加载失败：${msg}`,
  searchErrorTitle: '搜索请求失败',
  observationsErrorTitle: '记忆列表加载失败',
  summariesErrorTitle: '会话总结加载失败',
  sessionsErrorTitle: '最近会话加载失败',
  emptyObsSearchTitle: '没有匹配的记忆条目',
  emptyObsSearchDesc: '试试换个关键词，或重置项目与类型筛选条件。',
  emptyObsTitle: '记忆库已就绪',
  emptyObsDesc:
    '日常会话中，Claude-Mem 会自动提炼你的偏好、项目决策与修复经验；你也可以点击右上角「+ 新增记忆」手动写入一条。',
  emptySummariesTitle: '暂无会话总结',
  emptySummariesDesc: '每当你完成一段对话后，后台会自动生成结构化总结并沉淀在这里。',
  emptySessionsTitle: '暂无已记录会话',
  untitled: '（无标题）',
  noPrompt: '（无首条提问记录）',
  btnDelete: '删除',
  deleteButtonHint: '永久删除此条记忆（无法撤销）',
  deletePermanentWarning: '永久删除，无法撤销',
  btnConfirmPermanentDelete: '确认永久删除',
  deletedToast: (id) => `已永久删除记忆 #${id}`,
  deleteFailed: (msg) => `删除失败：${msg}`,
  factsOmittedNote: (count) => `另有 ${count} 条要点未显示（可打开原版网页查看全部）`,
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
    security_alert: '安全告警',
    security_note: '安全备注',
    sensitive: '敏感信息',
  },
};

export function detectLocale(hostLocale?: string): BoardLocale {
  const raw = (hostLocale || (typeof navigator !== 'undefined' ? navigator.language : '') || '').toLowerCase();
  return raw.startsWith('zh') ? 'zh' : 'en';
}

export function getStrings(locale: BoardLocale): BoardStrings {
  return locale === 'zh' ? ZH_STRINGS : EN_STRINGS;
}
