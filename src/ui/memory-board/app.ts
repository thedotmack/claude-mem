import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps/app-with-deps';
import { epochMs } from '../epoch-ms.js';
import { KNOWN_OBSERVATION_TYPES } from '../memory-search-contract.js';
import { CLAUDE_MEM_FEEDBACK_URL, CLAUDE_MEM_RELEASES_URL } from '../update-check-contract.js';
import {
  LANGUAGE_STORAGE_KEY,
  LOCALE_NAMES,
  LOCALES,
  detectLocale,
  getStrings,
  parseBoardLocale,
  type BoardLocale,
} from './i18n.js';
import type {
  MemoryBoardAddResult,
  MemoryBoardBackupResult,
  MemoryBoardDashboardData,
  MemoryBoardDeleteResult,
  MemoryBoardObservation,
  MemoryBoardPageResult,
  MemoryBoardSession,
  MemoryBoardSummary,
  MemoryBoardUpdateCheckResult,
} from './types.js';

const app = new App({ name: 'Claude-Mem Memory Board', version: '1.0.0' }, {});

type ActiveTab = 'observations' | 'summaries' | 'sessions';

const OBS_TYPE_FILTER_OPTIONS = [
  ...KNOWN_OBSERVATION_TYPES,
  'preference',
  'commitment',
];

interface MemoryDraft {
  title: string;
  project: string;
  content: string;
}

interface BoardState {
  locale: BoardLocale;
  manualLocale: boolean;
  tab: ActiveTab;
  query: string;
  queryInput: string;
  project: string;
  obsType: string;
  loading: boolean;
  loadingMoreSection: ActiveTab | null;
  loadMoreError: { section: ActiveTab; message: string } | null;
  checkingUpdate: boolean;
  updateResult: MemoryBoardUpdateCheckResult | null;
  busyAction: boolean;
  error: string;
  toast: string;
  confirmDeleteId: number | null;
  modalOpen: boolean;
  modalError: string;
  draft: MemoryDraft;
  data: MemoryBoardDashboardData | null;
}

function readSavedLocale(): BoardLocale | null {
  try {
    return parseBoardLocale(window.localStorage.getItem(LANGUAGE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeSavedLocale(locale: BoardLocale): void {
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, locale);
  } catch {
    // Sandboxed MCP App iframes may block storage access; keep the choice in memory.
  }
}

const initialSavedLocale = readSavedLocale();

const state: BoardState = {
  locale: initialSavedLocale ?? detectLocale(),
  manualLocale: initialSavedLocale !== null,
  tab: 'observations',
  query: '',
  queryInput: '',
  project: 'all',
  obsType: 'all',
  loading: true,
  loadingMoreSection: null,
  loadMoreError: null,
  checkingUpdate: false,
  updateResult: null,
  busyAction: false,
  error: '',
  toast: '',
  confirmDeleteId: null,
  modalOpen: false,
  modalError: '',
  draft: { title: '', project: 'global', content: '' },
  data: null,
};

let fetchSeq = 0;
let updateSeq = 0;
let toastTimer: number | null = null;
let composing = false;
let renderAfterComposition = false;

function currentFilterKey(): string {
  return `${state.query}\0${state.project}\0${state.obsType}`;
}

let awaitingToolResult = true;
let expectedToolResultFilterKey = currentFilterKey();

function strings() {
  return getStrings(state.locale);
}

function showToast(msg: string) {
  state.toast = msg;
  render();
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    state.toast = '';
    render();
  }, 3500);
}

function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(isoOrEpoch: string | number): string {
  if (!isoOrEpoch) return '';
  const date = new Date(typeof isoOrEpoch === 'number' ? epochMs(isoOrEpoch) : isoOrEpoch);
  if (Number.isNaN(date.getTime())) return String(isoOrEpoch);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const TYPE_CLASS: Record<string, string> = {
  decision: 'tag-purple',
  bugfix: 'tag-red',
  feature: 'tag-green',
  discovery: 'tag-blue',
  preference: 'tag-amber',
  refactor: 'tag-teal',
  change: 'tag-gray',
  manual: 'tag-amber',
  commitment: 'tag-purple',
  security_alert: 'tag-red',
  security_note: 'tag-amber',
  sensitive: 'tag-red',
};

function typeBadge(rawType: string): string {
  const key = (rawType || '').toLowerCase();
  const cls = TYPE_CLASS[key] || 'tag-gray';
  const label = strings().typeLabels[key] || rawType || strings().typeLabels.discovery;
  return `<span class="tag ${cls}">${escapeHtml(label)}</span>`;
}

function isDashboardData(value: unknown): value is MemoryBoardDashboardData {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<MemoryBoardDashboardData>;
  return Boolean(candidate.stats && candidate.worker && Array.isArray(candidate.observations));
}

function isPageResult(value: unknown): value is MemoryBoardPageResult {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<MemoryBoardPageResult>;
  return (
    (candidate.section === 'observations' || candidate.section === 'summaries' || candidate.section === 'sessions')
    && typeof candidate.hasMore === 'boolean'
  );
}

function resetDraft() {
  state.draft = {
    title: '',
    project: state.project !== 'all' ? state.project : 'global',
    content: '',
  };
  state.modalError = '';
}

function hasActiveFilters(): boolean {
  return Boolean(state.query || state.project !== 'all' || state.obsType !== 'all');
}

function dedupeById<T extends { id: number }>(existing: T[], incoming: T[]): T[] {
  const seen = new Set(existing.map((item) => item.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

function dedupeSessions(existing: MemoryBoardSession[], incoming: MemoryBoardSession[]): MemoryBoardSession[] {
  const keyOf = (s: MemoryBoardSession) => `${s.platformSource}:${s.contentSessionId}`;
  const seen = new Set(existing.map(keyOf));
  const merged = [...existing];
  for (const item of incoming) {
    const key = keyOf(item);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

function applySearchAndFetch(): void {
  state.query = state.queryInput.trim();
  state.confirmDeleteId = null;
  void fetchDashboard();
}

async function fetchDashboard(silent = false, source: 'user' | 'host' = 'user'): Promise<void> {
  if (source === 'user') {
    awaitingToolResult = false;
  }
  const seq = ++fetchSeq;
  state.loadingMoreSection = null;
  state.loadMoreError = null;
  if (!silent) {
    state.loading = true;
    state.error = '';
    render();
  }
  try {
    const res = await app.callServerTool({
      name: 'app_fetch_dashboard',
      arguments: {
        query: state.query,
        project: state.project,
        obsType: state.obsType,
        limit: 60,
      },
    });
    if (seq !== fetchSeq) return;
    const typedRes = res as { structuredContent?: unknown; content?: Array<{ text?: string }>; isError?: boolean };
    const sc = typedRes?.structuredContent;
    if (isDashboardData(sc)) {
      state.data = sc;
      state.error = '';
    } else {
      const errText = typedRes?.content?.map((c) => c.text).filter(Boolean).join(' ') || '';
      state.error = errText ? strings().loadFailed(errText) : strings().noDataError;
    }
  } catch (err: unknown) {
    if (seq !== fetchSeq) return;
    state.error = strings().loadFailed(err instanceof Error ? err.message : String(err));
  } finally {
    if (seq === fetchSeq) {
      state.loading = false;
      render();
    }
  }
}

async function handleLoadMore(): Promise<void> {
  const d = state.data;
  const section = state.tab;
  if (!d || state.loading || state.loadingMoreSection === section) return;
  const p = d.pagination;
  if (!p) return;

  const hasMore =
    section === 'observations'
      ? p.observationsHasMore
      : section === 'summaries'
        ? p.summariesHasMore
        : p.sessionsHasMore;
  if (!hasMore) return;

  awaitingToolResult = false;
  const seq = fetchSeq;
  state.loadingMoreSection = section;
  if (state.loadMoreError?.section === section) {
    state.loadMoreError = null;
  }
  render();

  const args: Record<string, unknown> = {
    section,
    query: state.query,
    project: state.project,
    obsType: state.obsType,
    limit: section === 'sessions' ? 40 : 60,
  };
  if (section === 'observations') {
    if (p.observationsNextCursor) args.cursor = p.observationsNextCursor;
    else args.offset = p.observationsNextOffset;
  } else if (section === 'summaries') {
    if (p.summariesNextCursor) args.cursor = p.summariesNextCursor;
    else args.offset = p.summariesNextOffset;
  } else {
    args.offset = p.sessionsNextOffset;
  }

  try {
    const res = await app.callServerTool({
      name: 'app_fetch_dashboard',
      arguments: args,
    });
    if (seq !== fetchSeq || !state.data) return;
    const typedRes = res as { structuredContent?: unknown; content?: Array<{ text?: string }> };
    const sc = typedRes?.structuredContent;
    if (!isPageResult(sc)) {
      const msg = typedRes?.content?.map((c) => c.text).filter(Boolean).join(' ') || strings().noDataError;
      state.loadMoreError = { section, message: strings().loadMoreFailed(msg) };
      return;
    }
    if (sc.error) {
      state.loadMoreError = { section, message: strings().loadMoreFailed(sc.error) };
      return;
    }
    if (sc.section === 'observations') {
      state.data.observations = dedupeById<MemoryBoardObservation>(state.data.observations, sc.observations ?? []);
      state.data.pagination.observationsHasMore = sc.hasMore;
      state.data.pagination.observationsNextCursor = sc.nextCursor;
      state.data.pagination.observationsNextOffset = sc.nextOffset;
    } else if (sc.section === 'summaries') {
      state.data.summaries = dedupeById<MemoryBoardSummary>(state.data.summaries, sc.summaries ?? []);
      state.data.pagination.summariesHasMore = sc.hasMore;
      state.data.pagination.summariesNextCursor = sc.nextCursor;
      state.data.pagination.summariesNextOffset = sc.nextOffset;
    } else {
      state.data.sessions = dedupeSessions(state.data.sessions, sc.sessions ?? []);
      state.data.pagination.sessionsHasMore = sc.hasMore;
      state.data.pagination.sessionsNextOffset = sc.nextOffset;
    }
  } catch (err: unknown) {
    if (seq !== fetchSeq) return;
    state.loadMoreError = {
      section,
      message: strings().loadMoreFailed(err instanceof Error ? err.message : String(err)),
    };
  } finally {
    if (seq === fetchSeq) {
      if (state.loadingMoreSection === section) {
        state.loadingMoreSection = null;
      }
      render();
    }
  }
}

async function handleDelete(id: number): Promise<void> {
  if (state.confirmDeleteId !== id) {
    state.confirmDeleteId = id;
    render();
    return;
  }
  if (state.busyAction) return;
  state.busyAction = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_delete_memory',
      arguments: { id },
    });
    const typedRes = res as { structuredContent?: MemoryBoardDeleteResult; content?: Array<{ text?: string }> };
    const sc = typedRes?.structuredContent;
    if (sc?.ok) {
      state.confirmDeleteId = null;
      showToast(strings().deletedToast(id));
      await fetchDashboard(true);
    } else {
      const msg = sc?.error || typedRes?.content?.[0]?.text || 'unknown error';
      showToast(strings().deleteFailed(msg));
    }
  } catch (err: unknown) {
    showToast(strings().deleteFailed(err instanceof Error ? err.message : String(err)));
  } finally {
    state.busyAction = false;
    render();
  }
}

async function handleAddMemory(): Promise<void> {
  const title = state.draft.title.trim();
  const project = state.draft.project.trim() || 'global';
  const content = state.draft.content.trim();
  if (!title || !content) {
    state.modalError = strings().fillRequiredToast;
    render();
    return;
  }
  if (state.busyAction) return;
  state.busyAction = true;
  state.modalError = '';
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_add_memory',
      arguments: {
        title,
        project,
        narrative: content,
      },
    });
    const typedRes = res as { structuredContent?: MemoryBoardAddResult; content?: Array<{ text?: string }> };
    const sc = typedRes?.structuredContent;
    if (sc?.ok) {
      state.modalOpen = false;
      resetDraft();
      showToast(strings().addedToast);
      await fetchDashboard(true);
    } else if (sc?.skipped) {
      state.modalError = strings().addSkippedToast;
    } else {
      const msg = sc?.error || typedRes?.content?.[0]?.text || 'unknown error';
      state.modalError = strings().addFailed(msg);
    }
  } catch (err: unknown) {
    state.modalError = strings().addFailed(err instanceof Error ? err.message : String(err));
  } finally {
    state.busyAction = false;
    render();
  }
}

async function handleBackup(): Promise<void> {
  if (state.busyAction) return;
  state.busyAction = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_trigger_backup',
      arguments: {},
    });
    const typedRes = res as { structuredContent?: MemoryBoardBackupResult; content?: Array<{ text?: string }> };
    const sc = typedRes?.structuredContent;
    if (sc?.ok) {
      const detail = sc.snapshot?.bytes
        ? formatBytes(sc.snapshot.bytes)
        : (sc.snapshot?.name || '');
      showToast(strings().backupDoneToast(detail));
      await fetchDashboard(true);
    } else if (sc?.configured === false) {
      showToast(strings().backupDisabledToast);
    } else {
      const msg = sc?.error || typedRes?.content?.[0]?.text || 'unknown error';
      showToast(strings().backupFailed(msg));
    }
  } catch (err: unknown) {
    showToast(strings().backupFailed(err instanceof Error ? err.message : String(err)));
  } finally {
    state.busyAction = false;
    render();
  }
}

async function openExternalUrl(url: string): Promise<void> {
  if (!isSafeHttpUrl(url)) return;
  try {
    await app.openLink({ url });
  } catch {
    showToast(strings().openLinkFallback(url));
  }
}

async function handleOpenWebViewer(): Promise<void> {
  await openExternalUrl(state.data?.worker?.viewerUrl || '');
}

async function handleCheckUpdate(force = false): Promise<void> {
  if (state.checkingUpdate) return;
  const seq = ++updateSeq;
  state.checkingUpdate = true;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_check_update',
      arguments: force ? { force: true } : {},
    });
    if (seq !== updateSeq) return;
    const typedRes = res as { structuredContent?: MemoryBoardUpdateCheckResult; content?: Array<{ text?: string }> };
    const sc = typedRes?.structuredContent;
    if (sc && typeof sc === 'object' && typeof sc.ok === 'boolean') {
      state.updateResult = sc;
    } else {
      const msg = typedRes?.content?.map((c) => c.text).filter(Boolean).join(' ') || 'unknown error';
      state.updateResult = { ok: false, error: msg };
    }
  } catch (err: unknown) {
    if (seq !== updateSeq) return;
    state.updateResult = { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (seq === updateSeq) {
      state.checkingUpdate = false;
      render();
    }
  }
}

async function handleCopyUpdateCommand(command: string): Promise<void> {
  if (!command) return;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(command);
      showToast(strings().copiedCommandToast);
      return;
    }
  } catch {
    // Sandboxed iframe may block clipboard API; fall through to readable toast.
  }
  showToast(strings().copyCommandFallback(command));
}

function renderUpdateBanner(): string {
  const res = state.updateResult;
  if (!res) return '';
  const t = strings();
  if (!res.ok) {
    return `
      <div class="update-banner update-banner--error" role="alert">
        <div class="update-banner-text">${escapeHtml(t.updateCheckFailed(res.error))}</div>
        <div class="update-banner-actions">
          <button type="button" class="btn" data-action="check-update-force" ${state.checkingUpdate ? 'disabled' : ''}>${escapeHtml(t.retry)}</button>
          <button type="button" class="btn-icon" data-action="dismiss-update" aria-label="${escapeHtml(t.btnDismiss)}">✕</button>
        </div>
      </div>`;
  }
  const releaseUrl = isSafeHttpUrl(res.releaseUrl) ? res.releaseUrl : CLAUDE_MEM_RELEASES_URL;
  if (res.status === 'update-available') {
    return `
      <div class="update-banner update-banner--available" role="status">
        <div class="update-banner-main">
          <strong>${escapeHtml(t.updateAvailable(res.currentVersion, res.latestVersion))}</strong>
          <code class="update-cmd">${escapeHtml(res.updateCommand)}</code>
        </div>
        <div class="update-banner-actions">
          <button type="button" class="btn btn-primary" data-action="copy-update-cmd" data-cmd="${escapeHtml(res.updateCommand)}">${escapeHtml(t.btnCopyCommand)}</button>
          <button type="button" class="btn" data-action="open-external" data-url="${escapeHtml(releaseUrl)}">${escapeHtml(t.btnReleaseNotes)}</button>
          <button type="button" class="btn-icon" data-action="dismiss-update" aria-label="${escapeHtml(t.btnDismiss)}">✕</button>
        </div>
      </div>`;
  }
  return `
    <div class="update-banner update-banner--ok" role="status">
      <div class="update-banner-text">${escapeHtml(t.updateUpToDate(res.currentVersion))}</div>
      <div class="update-banner-actions">
        <button type="button" class="btn" data-action="open-external" data-url="${escapeHtml(releaseUrl)}">${escapeHtml(t.btnReleaseNotes)}</button>
        <button type="button" class="btn-icon" data-action="dismiss-update" aria-label="${escapeHtml(t.btnDismiss)}">✕</button>
      </div>
    </div>`;
}

function renderErrorBox(title: string, detail: string): string {
  const t = strings();
  return `
    <div class="empty-box error-box">
      <h3>${escapeHtml(title)}</h3>
      <p class="err-text">${escapeHtml(detail)}</p>
      <button class="btn btn-primary" data-action="refresh">${escapeHtml(t.retry)}</button>
    </div>`;
}

function renderPaginationFooter(shown: number, total: number | null, hasMore: boolean): string {
  const t = strings();
  const showUnfilteredTotal = !state.query && state.project === 'all' && (state.tab !== 'observations' || state.obsType === 'all');
  const countText = t.showingCount(shown, showUnfilteredTotal ? total : null);
  const isLoadingSection = state.loadingMoreSection === state.tab;
  const sectionError = state.loadMoreError?.section === state.tab ? state.loadMoreError.message : '';
  const errorHtml = sectionError
    ? `<div class="load-more-error" role="alert">${escapeHtml(sectionError)}</div>`
    : '';
  const buttonHtml = hasMore
    ? `<button class="btn" data-action="load-more" ${isLoadingSection ? 'disabled' : ''}>${escapeHtml(isLoadingSection ? t.loadingMore : (sectionError ? t.retry : t.btnLoadMore))}</button>`
    : '';
  return `
    <div class="load-more-bar">
      <span class="load-more-meta">${escapeHtml(countText)}</span>
      ${buttonHtml}
    </div>
    ${errorHtml}`;
}

function renderContent(): string {
  const t = strings();
  const d = state.data;
  if (state.loading && !d) {
    return `<div class="empty-box"><div class="spinner"></div><p>${escapeHtml(t.loading)}</p></div>`;
  }
  if (state.error && !d) {
    return renderErrorBox(t.workerErrorTitle, state.error);
  }
  if (!d) return '';

  const errors = d.errors || {};
  if (!d.worker.online || errors.worker) {
    return renderErrorBox(t.workerErrorTitle, errors.worker || t.statusOffline);
  }

  if (state.tab === 'observations') {
    const obsError = errors.observations || (state.query ? errors.search : undefined);
    if (obsError) {
      return renderErrorBox(state.query ? t.searchErrorTitle : t.observationsErrorTitle, obsError);
    }
    const isFiltered = Boolean(state.query || state.obsType !== 'all' || state.project !== 'all');
    if (!d.observations.length) {
      return `
        <div class="empty-box">
          <h3>${escapeHtml(isFiltered ? t.emptyObsSearchTitle : t.emptyObsTitle)}</h3>
          <p>${escapeHtml(isFiltered ? t.emptyObsSearchDesc : t.emptyObsDesc)}</p>
        </div>`;
    }
    const cards = d.observations
      .map((obs) => {
        const isConfirm = state.confirmDeleteId === obs.id;
        const factsHtml =
          obs.facts.length > 0
            ? `<ul class="facts">${obs.facts.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ul>`
            : '';
        const omittedHtml =
          obs.factsOmittedCount > 0
            ? `<p class="facts-more">${escapeHtml(t.factsOmittedNote(obs.factsOmittedCount))}</p>`
            : '';
        const conceptsHtml =
          obs.concepts.length > 0
            ? `<div class="concepts">${obs.concepts
                .map(
                  (concept) =>
                    `<button type="button" class="concept-pill" data-action="search-concept" data-concept="${escapeHtml(concept)}" title="${escapeHtml(t.conceptSearchHint(concept))}">#${escapeHtml(concept)}</button>`,
                )
                .join('')}</div>`
            : '';
        const deleteControls = isConfirm
          ? `<div class="delete-confirm">
              <span class="delete-warn">${escapeHtml(t.deletePermanentWarning)}</span>
              <button class="btn-del confirming" data-action="delete" data-id="${obs.id}" ${state.busyAction ? 'disabled' : ''}>${escapeHtml(t.btnConfirmPermanentDelete)}</button>
              <button class="btn-del" data-action="cancel-delete" ${state.busyAction ? 'disabled' : ''}>${escapeHtml(t.btnCancel)}</button>
            </div>`
          : `<button class="btn-del" data-action="delete" data-id="${obs.id}" title="${escapeHtml(t.deleteButtonHint)}" ${state.busyAction ? 'disabled' : ''}>${escapeHtml(t.btnDelete)}</button>`;

        return `
          <article class="mem-card">
            <div class="mem-head">
              <div class="mem-meta">
                ${typeBadge(obs.type)}
                <span class="pill-proj">${escapeHtml(obs.project || 'global')}</span>
                <span class="mem-time">${escapeHtml(formatTime(obs.createdAt || obs.createdAtEpoch))}</span>
              </div>
              ${deleteControls}
            </div>
            <h4 class="mem-title">${escapeHtml(obs.title || t.untitled)}</h4>
            ${obs.subtitle ? `<p class="mem-sub">${escapeHtml(obs.subtitle)}</p>` : ''}
            ${obs.narrative ? `<p class="mem-body">${escapeHtml(obs.narrative)}</p>` : ''}
            ${factsHtml}
            ${omittedHtml}
            ${conceptsHtml}
          </article>`;
      })
      .join('');
    return `<div class="card-list">${cards}</div>${renderPaginationFooter(d.observations.length, d.stats.observations, Boolean(d.pagination?.observationsHasMore))}`;
  }

  if (state.tab === 'summaries') {
    const sumError = errors.summaries || (state.query ? errors.search : undefined);
    if (sumError) {
      return renderErrorBox(state.query ? t.searchErrorTitle : t.summariesErrorTitle, sumError);
    }
    if (!d.summaries.length) {
      return `
        <div class="empty-box">
          <h3>${escapeHtml(t.emptySummariesTitle)}</h3>
          <p>${escapeHtml(t.emptySummariesDesc)}</p>
        </div>`;
    }
    const cards = d.summaries
      .map(
        (s) => `
      <article class="mem-card">
        <div class="mem-head">
          <div class="mem-meta">
            <span class="tag tag-blue">${escapeHtml(t.summaryBadge)}</span>
            <span class="pill-proj">${escapeHtml(s.project || 'global')}</span>
            <span class="mem-time">${escapeHtml(formatTime(s.createdAt || s.createdAtEpoch))}</span>
          </div>
        </div>
        ${s.request ? `<div class="sum-row"><strong>${escapeHtml(t.sumRequest)}</strong>${escapeHtml(s.request)}</div>` : ''}
        ${s.investigated ? `<div class="sum-row"><strong>${escapeHtml(t.sumInvestigated)}</strong>${escapeHtml(s.investigated)}</div>` : ''}
        ${s.learned ? `<div class="sum-row"><strong>${escapeHtml(t.sumLearned)}</strong>${escapeHtml(s.learned)}</div>` : ''}
        ${s.completed ? `<div class="sum-row"><strong>${escapeHtml(t.sumCompleted)}</strong>${escapeHtml(s.completed)}</div>` : ''}
        ${s.nextSteps ? `<div class="sum-row"><strong>${escapeHtml(t.sumNextSteps)}</strong>${escapeHtml(s.nextSteps)}</div>` : ''}
        ${s.notes ? `<div class="sum-row"><strong>${escapeHtml(t.sumNotes)}</strong>${escapeHtml(s.notes)}</div>` : ''}
      </article>`,
      )
      .join('');
    return `<div class="card-list">${cards}</div>${renderPaginationFooter(d.summaries.length, d.stats.summaries, Boolean(d.pagination?.summariesHasMore))}`;
  }

  if (errors.sessions) {
    return renderErrorBox(t.sessionsErrorTitle, errors.sessions);
  }
  if (!d.sessions.length) {
    return `
      <div class="empty-box"><h3>${escapeHtml(t.emptySessionsTitle)}</h3></div>
      ${d.pagination?.sessionsHasMore ? renderPaginationFooter(0, d.stats.sessions, true) : ''}`;
  }
  const cards = d.sessions
    .map(
      (s) => `
    <article class="mem-card">
      <div class="mem-head">
        <div class="mem-meta">
          <span class="pill-proj">${escapeHtml(s.project || 'global')}</span>
          ${s.platformSource ? `<span class="tag tag-gray">${escapeHtml(s.platformSource)}</span>` : ''}
          <span class="mem-time">${escapeHtml(formatTime(s.startedAtEpoch))}</span>
        </div>
        <span class="mem-time">${escapeHtml(t.sessionItems(s.itemCount))}</span>
      </div>
      ${s.title ? `<h4 class="mem-title">${escapeHtml(s.title)}</h4>` : ''}
      <p class="mem-body">${escapeHtml(s.firstPrompt || t.noPrompt)}</p>
    </article>`,
    )
    .join('');
  return `<div class="card-list">${cards}</div>${renderPaginationFooter(d.sessions.length, d.stats.sessions, Boolean(d.pagination?.sessionsHasMore))}`;
}

/** Gives focus back to a button that was pressed and is disabled while its action runs (Load more, Confirm). */
let focusOnceEnabled: (() => void) | null = null;

/** The focused control, and a typed field's caret, to give back once a render has replaced it. */
function keepFocus(): () => void {
  const focused = document.activeElement;
  const waiting = focusOnceEnabled;
  focusOnceEnabled = null;
  if (!(focused instanceof HTMLElement) || focused === document.body) return waiting ?? (() => {});
  if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) {
    const { id, selectionStart, selectionEnd, selectionDirection, scrollTop } = focused;
    return () => {
      const field = document.getElementById(id);
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
      field.focus({ preventScroll: true });
      field.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
      field.scrollTop = scrollTop;
    };
  }
  // A select has an id; a button is known by its data attributes (action, tab, memory) and its place among those alike.
  const same = focused.id ? `#${focused.id}` : Object.entries(focused.dataset)
    .map(([name, value]) => `[data-${name}="${CSS.escape(value ?? '')}"]`).join('');
  if (!same) return () => {};
  const place = [...document.querySelectorAll(same)].indexOf(focused);
  const restore = () => {
    const control = document.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(same)[place];
    if (control?.disabled) focusOnceEnabled = restore;
    else control?.focus({ preventScroll: true });
  };
  return restore;
}

function render(): void {
  // Replacing the field would end the IME's composition and lose what it holds.
  if (composing) {
    renderAfterComposition = true;
    return;
  }
  const root = document.getElementById('app');
  if (!root) return;
  const restoreFocus = keepFocus();
  const t = strings();
  const d = state.data;
  const online = Boolean(d?.worker?.online);
  const projects = d?.projects || [];
  const disabled = state.busyAction ? 'disabled' : '';
  const hasViewer = Boolean(d?.worker?.viewerUrl && isSafeHttpUrl(d.worker.viewerUrl));
  const dbSizeLabel = d?.stats?.dbSizeBytes !== null && d?.stats?.dbSizeBytes !== undefined
    ? formatBytes(d.stats.dbSizeBytes)
    : null;
  const obsCount = d?.stats?.observations !== null && d?.stats?.observations !== undefined ? d.stats.observations : '—';
  const sumCount = d?.stats?.summaries !== null && d?.stats?.summaries !== undefined ? d.stats.summaries : '—';
  const sesCount = d?.stats?.sessions !== null && d?.stats?.sessions !== undefined ? d.stats.sessions : '—';
  const backupVal =
    d?.stats?.backupConfigured === true
      ? { text: t.backupEnabled, cls: 'stat-ok' }
      : d?.stats?.backupConfigured === false
        ? { text: t.backupDisabled, cls: 'stat-muted' }
        : { text: '—', cls: 'stat-muted' };

  const statsErrorBanner = d?.errors?.stats && online
    ? `<div class="error-banner" role="alert">${escapeHtml(t.statsErrorBanner(d.errors.stats))}</div>`
    : '';
  const globalErrorBanner = state.error && d
    ? `<div class="error-banner" role="alert">${escapeHtml(state.error)}</div>`
    : '';
  const typeSelectHtml =
    state.tab === 'observations'
      ? `<select id="type-select" class="input select-compact" aria-label="${escapeHtml(t.allTypes)}">
          <option value="all" ${state.obsType === 'all' ? 'selected' : ''}>${escapeHtml(t.allTypes)}</option>
          ${OBS_TYPE_FILTER_OPTIONS.map(
            (typeKey) =>
              `<option value="${escapeHtml(typeKey)}" ${state.obsType === typeKey ? 'selected' : ''}>${escapeHtml(t.typeLabels[typeKey] || typeKey)}</option>`,
          ).join('')}
        </select>`
      : '';

  document.documentElement.lang = state.locale;

  root.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div class="brand">
          <div class="brand-title">
            <span class="dot ${online ? 'dot-ok' : 'dot-off'}"></span>
            <h1>${escapeHtml(t.title)}</h1>
            <span class="badge">${escapeHtml(online ? t.statusOnline(d?.worker?.provider || '', d?.worker?.version || '') : t.statusOffline)}</span>
          </div>
          ${d ? `<div class="brand-sub">${escapeHtml(t.subtitle(dbSizeLabel, d.worker.port))}</div>` : ''}
        </div>
        <div class="actions">
          <button class="btn btn-primary" data-action="open-modal" ${disabled}>${escapeHtml(t.btnAddMemory)}</button>
          <button class="btn" data-action="backup" ${disabled}>${escapeHtml(t.btnBackup)}</button>
          <button class="btn" data-action="check-update" ${state.checkingUpdate ? 'disabled' : ''}>${escapeHtml(state.checkingUpdate ? t.checkingUpdate : t.btnCheckUpdate)}</button>
          <button class="btn" data-action="open-feedback">${escapeHtml(t.btnFeedback)}</button>
          ${hasViewer ? `<button class="btn" data-action="open-web">${escapeHtml(t.btnWebViewer)}</button>` : ''}
          <button class="btn" data-action="refresh">${escapeHtml(t.btnRefresh)}</button>
          <select id="locale-select" class="btn btn-lang" aria-label="${escapeHtml(t.languageLabel)}">
            ${LOCALES.map(
              (loc) =>
                `<option value="${escapeHtml(loc)}" ${state.locale === loc ? 'selected' : ''}>${escapeHtml(LOCALE_NAMES[loc])}</option>`,
            ).join('')}
          </select>
        </div>
      </header>

      ${globalErrorBanner}
      ${statsErrorBanner}
      ${renderUpdateBanner()}

      <section class="stats-grid">
        <button type="button" class="stat-card stat-card-btn ${state.tab === 'observations' ? 'active' : ''}" data-tab="observations">
          <div class="stat-label">${escapeHtml(t.statObservations)}</div>
          <div class="stat-val">${escapeHtml(obsCount)}</div>
        </button>
        <button type="button" class="stat-card stat-card-btn ${state.tab === 'summaries' ? 'active' : ''}" data-tab="summaries">
          <div class="stat-label">${escapeHtml(t.statSummaries)}</div>
          <div class="stat-val">${escapeHtml(sumCount)}</div>
        </button>
        <button type="button" class="stat-card stat-card-btn ${state.tab === 'sessions' ? 'active' : ''}" data-tab="sessions">
          <div class="stat-label">${escapeHtml(t.statSessions)}</div>
          <div class="stat-val">${escapeHtml(sesCount)}</div>
        </button>
        <div class="stat-card">
          <div class="stat-label">${escapeHtml(t.statBackup)}</div>
          <div class="stat-val ${backupVal.cls}">${escapeHtml(backupVal.text)}</div>
        </div>
      </section>

      <section class="toolbar">
        <div class="tabs">
          <button class="tab ${state.tab === 'observations' ? 'active' : ''}" data-tab="observations">${escapeHtml(t.tabObservations)}</button>
          <button class="tab ${state.tab === 'summaries' ? 'active' : ''}" data-tab="summaries">${escapeHtml(t.tabSummaries)}</button>
          <button class="tab ${state.tab === 'sessions' ? 'active' : ''}" data-tab="sessions">${escapeHtml(t.tabSessions)}</button>
        </div>
        <div class="filters">
          ${typeSelectHtml}
          <select id="proj-select" class="input select">
            <option value="all" ${state.project === 'all' ? 'selected' : ''}>${escapeHtml(t.allProjects)}</option>
            ${projects
              .map(
                (p) =>
                  `<option value="${escapeHtml(p)}" ${state.project === p ? 'selected' : ''}>${escapeHtml(p)}</option>`,
              )
              .join('')}
          </select>
          <div class="search-group">
            <input id="search-input" class="input search" type="search" placeholder="${escapeHtml(t.searchPlaceholder)}" value="${escapeHtml(state.queryInput)}" />
            <button type="button" class="btn" data-action="run-search">${escapeHtml(t.btnSearch)}</button>
            ${hasActiveFilters() ? `<button type="button" class="btn" data-action="clear-filters">${escapeHtml(t.btnClearFilters)}</button>` : ''}
          </div>
        </div>
      </section>

      <main class="content">
        ${renderContent()}
      </main>
    </div>

    ${
      state.modalOpen
        ? `
      <div class="modal-backdrop" data-action="close-modal">
        <div class="modal" role="dialog" aria-modal="true">
          <div class="modal-head">
            <h3>${escapeHtml(t.modalTitle)}</h3>
            <button type="button" class="btn-icon" data-action="close-modal" ${disabled} aria-label="${escapeHtml(t.btnCancel)}">✕</button>
          </div>
          ${state.modalError ? `<div class="modal-error" role="alert">${escapeHtml(state.modalError)}</div>` : ''}
          <form id="add-form" class="modal-form">
            <label>${escapeHtml(t.fieldTitle)}
              <input id="f-title" ${disabled} class="input" required placeholder="${escapeHtml(t.fieldTitlePlaceholder)}" value="${escapeHtml(state.draft.title)}" />
            </label>
            <label>${escapeHtml(t.fieldProject)}
              <input id="f-project" ${disabled} class="input" value="${escapeHtml(state.draft.project)}" placeholder="global" />
            </label>
            <label>${escapeHtml(t.fieldContent)}
              <textarea id="f-content" ${disabled} class="input textarea" rows="4" required placeholder="${escapeHtml(t.fieldContentPlaceholder)}">${escapeHtml(state.draft.content)}</textarea>
            </label>
            <div class="modal-foot">
              <button type="button" class="btn" data-action="close-modal" ${disabled}>${escapeHtml(t.btnCancel)}</button>
              <button type="submit" class="btn btn-primary" ${disabled}>${escapeHtml(t.btnSave)}</button>
            </div>
          </form>
        </div>
      </div>`
        : ''
    }

    ${state.toast ? `<div class="toast">${escapeHtml(state.toast)}</div>` : ''}
  `;

  bindEvents();
  restoreFocus();
}

function bindEvents(): void {
  document.querySelectorAll('[data-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      const nextTab = (el as HTMLElement).dataset.tab as ActiveTab;
      if (nextTab === state.tab) return;
      state.tab = nextTab;
      state.confirmDeleteId = null;
      render();
    });
  });

  document.querySelectorAll('[data-action]').forEach((el) => {
    el.addEventListener('click', (ev) => {
      const action = (el as HTMLElement).dataset.action;
      if (action === 'refresh') {
        applySearchAndFetch();
      } else if (action === 'run-search') {
        applySearchAndFetch();
      } else if (action === 'clear-filters') {
        state.query = '';
        state.queryInput = '';
        state.project = 'all';
        state.obsType = 'all';
        state.confirmDeleteId = null;
        void fetchDashboard();
      } else if (action === 'load-more') {
        void handleLoadMore();
      } else if (action === 'search-concept') {
        const concept = (el as HTMLElement).dataset.concept?.trim() || '';
        if (concept) {
          state.tab = 'observations';
          state.queryInput = concept;
          applySearchAndFetch();
        }
      } else if (action === 'backup') {
        void handleBackup();
      } else if (action === 'check-update') {
        void handleCheckUpdate(false);
      } else if (action === 'check-update-force') {
        void handleCheckUpdate(true);
      } else if (action === 'dismiss-update') {
        state.updateResult = null;
        render();
      } else if (action === 'copy-update-cmd') {
        const cmd = (el as HTMLElement).dataset.cmd || '';
        void handleCopyUpdateCommand(cmd);
      } else if (action === 'open-feedback') {
        void openExternalUrl(CLAUDE_MEM_FEEDBACK_URL);
      } else if (action === 'open-external') {
        const url = (el as HTMLElement).dataset.url || '';
        void openExternalUrl(url);
      } else if (action === 'open-web') {
        void handleOpenWebViewer();
      } else if (action === 'open-modal') {
        if (!state.draft.title && !state.draft.content) {
          resetDraft();
        } else {
          state.modalError = '';
        }
        state.modalOpen = true;
        render();
      } else if (action === 'close-modal' && !state.busyAction) {
        if (ev.target === el || (el as HTMLElement).tagName === 'BUTTON') {
          state.modalOpen = false;
          resetDraft();
          render();
        }
      } else if (action === 'delete') {
        const id = Number((el as HTMLElement).dataset.id);
        if (id > 0) void handleDelete(id);
      } else if (action === 'cancel-delete') {
        state.confirmDeleteId = null;
        render();
      }
    });
  });

  const modal = document.querySelector('.modal');
  modal?.addEventListener('click', (e) => e.stopPropagation());

  const titleInput = document.getElementById('f-title') as HTMLInputElement | null;
  titleInput?.addEventListener('input', () => {
    state.draft.title = titleInput.value;
  });

  const projectInput = document.getElementById('f-project') as HTMLInputElement | null;
  projectInput?.addEventListener('input', () => {
    state.draft.project = projectInput.value;
  });

  const contentInput = document.getElementById('f-content') as HTMLTextAreaElement | null;
  contentInput?.addEventListener('input', () => {
    state.draft.content = contentInput.value;
  });

  const localeSel = document.getElementById('locale-select') as HTMLSelectElement | null;
  localeSel?.addEventListener('change', () => {
    const nextLocale = parseBoardLocale(localeSel.value);
    if (!nextLocale) return;
    state.manualLocale = true;
    state.locale = nextLocale;
    writeSavedLocale(nextLocale);
    render();
  });

  const typeSel = document.getElementById('type-select') as HTMLSelectElement | null;
  typeSel?.addEventListener('change', () => {
    state.obsType = typeSel.value;
    applySearchAndFetch();
  });

  const projSel = document.getElementById('proj-select') as HTMLSelectElement | null;
  projSel?.addEventListener('change', () => {
    state.project = projSel.value;
    applySearchAndFetch();
  });

  const searchInput = document.getElementById('search-input') as HTMLInputElement | null;
  searchInput?.addEventListener('input', () => {
    state.queryInput = searchInput.value;
  });
  searchInput?.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      applySearchAndFetch();
    }
  });
  searchInput?.addEventListener('search', () => {
    state.queryInput = searchInput.value;
    if (searchInput.value === '' && state.query !== '') {
      applySearchAndFetch();
    }
  });

  const form = document.getElementById('add-form') as HTMLFormElement | null;
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    void handleAddMemory();
  });
}

document.addEventListener('compositionstart', () => {
  composing = true;
});
document.addEventListener('compositionend', () => {
  composing = false;
  if (!renderAfterComposition) return;
  renderAfterComposition = false;
  render();
});

document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape' && state.modalOpen && !state.busyAction) {
    state.modalOpen = false;
    resetDraft();
    render();
  }
});

// Register handlers BEFORE connect() per MCP Apps spec
app.ontoolinput = ({ arguments: args }) => {
  const input = args as { query?: unknown; project?: unknown; obsType?: unknown } | undefined;
  const { query, project, obsType } = state;
  if (typeof input?.query === 'string') {
    state.query = input.query;
    state.queryInput = input.query;
  }
  if (typeof input?.project === 'string' && input.project.trim()) state.project = input.project.trim();
  if (typeof input?.obsType === 'string' && input.obsType.trim()) state.obsType = input.obsType.trim();
  awaitingToolResult = true;
  expectedToolResultFilterKey = currentFilterKey();
  if (state.query !== query || state.project !== project || state.obsType !== obsType) {
    // The host sends these once the board is connected, when boot() has already asked for the unfiltered board.
    // Ask again, so that reply cannot replace the results these filters describe.
    void fetchDashboard(false, 'host');
  } else if (!state.data) {
    state.loading = true;
    render();
  }
};

app.ontoolresult = (result) => {
  if (!awaitingToolResult || currentFilterKey() !== expectedToolResultFilterKey) return;
  const sc = (result as { structuredContent?: unknown })?.structuredContent;
  if (isDashboardData(sc)) {
    awaitingToolResult = false;
    ++fetchSeq;
    state.loadingMoreSection = null;
    state.loadMoreError = null;
    state.data = sc;
    state.loading = false;
    state.error = '';
    render();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (!state.manualLocale && ctx?.locale) {
    const nextLocale = detectLocale(ctx.locale);
    if (nextLocale !== state.locale) {
      state.locale = nextLocale;
      render();
    }
  }
};

async function boot(): Promise<void> {
  render();
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (!state.manualLocale && ctx?.locale) {
    state.locale = detectLocale(ctx.locale);
    render();
  }
  if (!state.data) {
    await fetchDashboard(false, 'host');
  }
}

void boot();
