import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { interpolate, useI18n } from '../../i18n';
import { MEMORY_PLACE } from '../../app-places';
import { renderUiMessage, uiMessage, type UiMessage } from '../../ui-message';
import { formatCount, formatShortTime } from '../utils/formatters';
import {
  LOG_COMPONENT_KEYS, LOG_LEVEL_KEYS, LOG_SEVERITIES, LOGS_VIEW_STATE_WORDS, SEVERITY_LEVELS, countLevels, logLineFilter,
  logFileName, logsViewState, parseLogText, searchLogLines, severityCount, timeOfDay, type LogComponent, type LogLevel, type LogSeverity,
  type ParsedLogLine,
} from '../utils/logs-display';
import { timelineHash } from '../utils/memory-route';
import { CopyButton } from './CopyButton';
import { InlineConfirm } from './InlineConfirm';
import { MenuButton, MenuItem, MenuSeparator } from './MenuButton';
import { describeRefusedResponse } from '../utils/save-error';
import { FEED_WINDOW_THRESHOLD } from './WindowedFeed';
import {
  ArrowDownToLineIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, ListFilterIcon, MoreHorizontalIcon, RefreshIcon,
  SearchIcon, TrashIcon, WarningIcon,
} from './icons';

type Translate = (english: string) => string;

/** Each component's word under "Filter". Literal t() keys, so tests/ui-i18n.test.ts sees each one. */
export const COMPONENT_WORDS: Record<LogComponent, (t: Translate) => string> = {
  HOOK: t => t('Hook'),
  WORKER: t => t('Worker'),
  SDK: t => t('SDK'),
  PARSER: t => t('Parser'),
  DB: t => t('DB'),
  SYSTEM: t => t('System'),
  HTTP: t => t('HTTP'),
  SESSION: t => t('Session'),
  OTHER: t => t('Other'),
};
/** The severity control's words (Codex D20: All levels, Warnings, Errors). */
export const SEVERITY_WORDS: Record<LogSeverity, (t: Translate) => string> = {
  all: t => t('All levels'),
  warn: t => t('Warnings'),
  error: t => t('Errors'),
};
const ALL_COMPONENTS = (): Set<LogComponent> => new Set(LOG_COMPONENT_KEYS);

/** The worker empties the file in one synchronous write; a clear with no answer in 5 s has lost its answer, so the page stops waiting and reads the file to see what happened. */
const CLEAR_TIMEOUT_MS = 5000;
/**
 * Every read of GET /api/logs (the page's own, Refresh, each live invalidation, and the read after a lost clear) stops
 * waiting after the same 5 s as the clear: the read answers in 4-6 ms when the worker is up, so a
 * read with no answer in 5 s is lost. Without the bound a stalled worker kept one more open request per event.
 */
const LOG_READ_TIMEOUT_MS = 5000;

/** One logs page per document, so its parts can name each other with fixed ids. */
const FILTERS_ID = 'mem-logs-filters';
const QUESTION_ID = 'mem-logs-clear-question';

/** What GET /api/logs says about the file besides its lines; every field may be missing on an older worker. */
interface LogFileFacts {
  path?: string;
  /** The worker's count of lines in the whole file (an estimate when the file is larger than its read window). */
  totalLines?: number;
}

function readFacts(body: unknown): LogFileFacts {
  const record = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  return {
    path: typeof record.path === 'string' ? record.path : undefined,
    totalLines: typeof record.totalLines === 'number' && Number.isFinite(record.totalLines) ? record.totalLines : undefined,
  };
}

/** Arrow keys move focus among the severity choices, wrapping at the ends; Home and End go to the first and last. */
const SEVERITY_FOCUS_STEP: Record<string, (at: number, last: number) => number> = {
  ArrowRight: at => at + 1, ArrowDown: at => at + 1, ArrowLeft: at => at - 1, ArrowUp: at => at - 1,
  Home: () => 0, End: (_at, last) => last,
};

/**
 * The severity control is one choice of three (a radio group with one Tab stop, the chosen one), keyed the way My
 * Work's single-choice toggle groups are (Radix ToggleGroup, type="single", in Workspace): the arrows move focus and
 * Space or Enter chooses.
 */
function moveSeverityFocus(event: React.KeyboardEvent<HTMLDivElement>): void {
  const step = SEVERITY_FOCUS_STEP[event.key];
  if (!step) return;
  const choices = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const at = choices.indexOf(document.activeElement as HTMLButtonElement);
  if (at === -1) return;
  event.preventDefault();
  choices[(step(at, choices.length - 1) + choices.length) % choices.length].focus();
}

/**
 * "Memory logs" (`#/logs`, Codex D20): the worker's log file on a full-height page, read through GET /api/logs (its
 * last 1,000 lines). The first row finds and picks a severity; the component and alignment filters wait behind
 * "Filter"; Refresh, Auto-refresh, Jump to newest and "Clear logs…" are in "Log actions". Rows stay one line and
 * open in place. Where the read is refused (the Fly host's gate answers 403 with its reason in the body) the page
 * says the logs could not be read and the refusal's own words; it never shows an empty list as if it had loaded, and
 * offers no "Clear logs…" for a file it could not read.
 */
export function LogsPage() {
  // useI18n re-renders the page on a language switch, so the "updated" time follows the reader's language.
  const { t } = useI18n();
  const [logs, setLogs] = useState<string>('');
  const [facts, setFacts] = useState<LogFileFacts>({});
  // B3: the list says "No logs available yet." only after a read came back empty.
  const [hasRead, setHasRead] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [readAt, setReadAt] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [askingClear, setAskingClear] = useState(false);
  const [readError, setError] = useState<UiMessage | string | null>(null);
  // Automatic reads must not erase an explicit clear failure or unknown acknowledgment.
  const [clearError, setClearError] = useState<UiMessage | string | null>(null);
  const error = clearError ?? readError;
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [query, setQuery] = useState('');
  const [severity, setSeverity] = useState<LogSeverity>('all');
  const [activeComponents, setActiveComponents] = useState<Set<LogComponent>>(ALL_COMPONENTS);
  const [alignmentOnly, setAlignmentOnly] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [jumpRequest, setJumpRequest] = useState(0);
  const requestSeqRef = useRef(0);
  const clearingRef = useRef(false);
  // The one read of GET /api/logs on its way, if any: live invalidations coalesce while it runs, Refresh and Clear
  // replace it, and leaving the page stops it. So the page never holds more than one read open.
  const readRef = useRef<AbortController | null>(null);
  const liveEnabledRef = useRef(false);
  const pendingLiveReadRef = useRef(false);
  // Holds "Log actions": once Clear's question goes away, focus goes back to that button.
  const actionsRef = useRef<HTMLDivElement>(null);

  const parsedLines = useMemo(() => parseLogText(logs), [logs]);
  const levelCounts = useMemo(() => countLevels(parsedLines), [parsedLines]);
  const matches = useMemo(() => searchLogLines(parsedLines, query), [parsedLines, query]);
  const shownLines = useMemo(() => {
    const filters = { levels: new Set(SEVERITY_LEVELS[severity]), components: activeComponents, alignmentOnly };
    return matches.filter(logLineFilter(filters));
  }, [matches, severity, activeComponents, alignmentOnly]);
  const searching = query.trim() !== '';
  const viewState = logsViewState({
    hasRead, readFailed, isLoading, lineCount: parsedLines.length, shownCount: shownLines.length, matchCount: matches.length,
  });

  const focusActions = useCallback(() => {
    actionsRef.current?.querySelector<HTMLButtonElement>('.menu-trigger')?.focus();
  }, []);

  /**
   * Reads the log file. The first read and Refresh say they are loading; a live invalidation reads quietly and is queued
   * while another read is on its way. A failure stays on the page, said once, until a read succeeds: clearing it at
   * the start of every tick made the alert go and come back every 2 s, so a screen reader repeated it.
   */
  const fetchLogs = useCallback(async function readLogs({ isAutoRefreshTick }: { isAutoRefreshTick: boolean }) {
    if (clearingRef.current || (readRef.current && isAutoRefreshTick)) {
      if (isAutoRefreshTick) pendingLiveReadRef.current = true;
      return;
    }
    if (readRef.current) {
      readRef.current.abort();
    }
    const request = ++requestSeqRef.current;
    const ownsPage = () => request === requestSeqRef.current;
    const controller = new AbortController();
    readRef.current = controller;
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, LOG_READ_TIMEOUT_MS);
    if (!isAutoRefreshTick) setIsLoading(true);
    try {
      const response = await fetch('/api/logs', { signal: controller.signal });
      if (!response.ok) {
        const reason = await describeRefusedResponse(response);
        if (ownsPage()) {
          setError(uiMessage('Failed to fetch logs: {reason}', { reason }));
          setReadFailed(true);
        }
        return;
      }
      const data = await response.json();
      if (ownsPage()) {
        setLogs(data.logs || '');
        setFacts(readFacts(data));
        setHasRead(true);
        setReadFailed(false);
        setReadAt(Date.now());
        setError(null);
        if (!isAutoRefreshTick) setClearError(null);
      }
    } catch (err) {
      // Replaced by Refresh or Clear, or stopped because the page closed: nothing to say.
      if (!ownsPage() || (controller.signal.aborted && !timedOut)) return;
      setError(timedOut ? uiMessage('The worker did not send the logs in time. Try Refresh.')
        : err instanceof Error ? err.message : uiMessage('Unknown error'));
      setReadFailed(true);
    } finally {
      clearTimeout(timeout);
      if (readRef.current === controller) readRef.current = null;
      if (ownsPage()) setIsLoading(false);
      if (ownsPage() && liveEnabledRef.current && pendingLiveReadRef.current && !clearingRef.current) {
        pendingLiveReadRef.current = false;
        void readLogs({ isAutoRefreshTick: true });
      }
    }
  }, []);

  /** Runs after the reader confirmed the question in the page (no browser confirm box). */
  const runClear = useCallback(async () => {
    setAskingClear(false);
    // The question's buttons go away; focus goes back to "Log actions", whose Clear item says "Clearing…" until the worker answers.
    focusActions();
    const request = ++requestSeqRef.current;
    clearingRef.current = true;
    // A read on its way would only bring back the lines being cleared (its answer is ignored): stop it.
    readRef.current?.abort();
    readRef.current = null;
    setIsClearing(true);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), CLEAR_TIMEOUT_MS);
    setIsLoading(true);
    try {
      const response = await fetch('/api/logs/clear', { method: 'POST', signal: controller.signal });
      if (!response.ok) {
        const reason = await describeRefusedResponse(response);
        if (request === requestSeqRef.current) setClearError(uiMessage('Failed to clear logs: {reason}', { reason }));
        return;
      }
      if (request === requestSeqRef.current) {
        setLogs('');
        setFacts(previous => ({ ...previous, totalLines: 0 }));
        setHasRead(true);
        setReadFailed(false);
        setReadAt(Date.now());
        setOpenKey(null);
        setClearError(null);
        setError(null);
      }
    } catch (err) {
      if (controller.signal.aborted) {
        // Abort only says that the acknowledgment was lost: the worker may
        // already have cleared the file. Reconcile even with auto-refresh off,
        // keeping this operation's request ownership and a bounded read.
        const reconciliation = new AbortController();
        readRef.current = reconciliation;
        const reconciliationTimeout = setTimeout(() => reconciliation.abort(), LOG_READ_TIMEOUT_MS);
        try {
          const response = await fetch('/api/logs', { signal: reconciliation.signal });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = await response.json();
          if (request === requestSeqRef.current) {
            setLogs(data.logs || '');
            setFacts(readFacts(data));
            setHasRead(true);
            setReadAt(Date.now());
            setClearError(uiMessage('Clear request timed out; its outcome is unknown. Displaying current logs.'));
          }
        } catch {
          if (request === requestSeqRef.current) {
            setClearError(uiMessage('Clear request timed out; its outcome is unknown and current logs could not be refreshed. Try Refresh.'));
          }
        } finally {
          clearTimeout(reconciliationTimeout);
          if (readRef.current === reconciliation) readRef.current = null;
        }
      } else if (request === requestSeqRef.current) {
        setClearError(err instanceof Error ? err.message : uiMessage('Unknown error'));
      }
    } finally {
      clearTimeout(timeout);
      clearingRef.current = false;
      setIsClearing(false);
      if (request === requestSeqRef.current) setIsLoading(false);
      if (liveEnabledRef.current && pendingLiveReadRef.current) {
        pendingLiveReadRef.current = false;
        void fetchLogs({ isAutoRefreshTick: true });
      }
    }
  }, [focusActions, fetchLogs]);

  const cancelClear = useCallback(() => {
    setAskingClear(false);
    focusActions();
  }, [focusActions]);

  useEffect(() => {
    fetchLogs({ isAutoRefreshTick: false });
    // Leaving the page stops the read on its way.
    return () => readRef.current?.abort();
  }, [fetchLogs]);

  useEffect(() => {
    if (!autoRefresh) return;
    liveEnabledRef.current = true;
    const source = new EventSource('/api/logs/events');
    let active = true;
    source.onmessage = () => {
      if (active) void fetchLogs({ isAutoRefreshTick: true });
    };
    source.onerror = () => {
      if (!active) return;
      // EventSource reconnects on transient loss; its next notification
      // reconciles missed changes. A terminal refusal must not look live.
      if (!clearingRef.current) setError(previous => previous ?? uiMessage('Failed to fetch logs: {reason}', { reason: 'Live log subscription interrupted' }));
      if (source.readyState === EventSource.CLOSED) setAutoRefresh(false);
    };
    return () => {
      active = false;
      liveEnabledRef.current = false;
      pendingLiveReadRef.current = false;
      source.close();
    };
  }, [autoRefresh, fetchLogs]);

  /** "Clear logs…" chosen while its question is already open: the question stays, and focus goes to its Cancel. */
  const focusClearQuestion = useCallback(() => {
    document.getElementById(QUESTION_ID)?.querySelector<HTMLButtonElement>('.inline-confirm-cancel')?.focus();
  }, []);

  const toggleComponent = useCallback((component: LogComponent) => {
    setActiveComponents(previous => {
      const next = new Set(previous);
      if (next.has(component)) next.delete(component); else next.add(component);
      return next;
    });
  }, []);

  // Clear waits while a read the reader asked for or the clear runs, and is not offered for a file never read.
  const clearUnavailable = isLoading || isClearing || (!hasRead && readFailed);
  const allComponentsOn = activeComponents.size === LOG_COMPONENT_KEYS.length;
  // How many of the two filters behind "Filter" narrow the list now: the components, and alignment only.
  const filtersOn = (allComponentsOn ? 0 : 1) + (alignmentOnly ? 1 : 0);
  const lineCount = parsedLines.length;
  const fileName = logFileName(facts.path);
  const totalLines = facts.totalLines;
  // What the in-page question says will be lost: the whole file, which is usually far longer than the lines shown.
  const clearQuestion = fileName && totalLines !== undefined && totalLines > lineCount
    ? interpolate(t('Clear the whole log file {file}? About {total} lines are erased, not only the {shown} shown here. This cannot be undone.'),
      { file: fileName, total: formatCount(totalLines), shown: formatCount(lineCount) })
    : fileName && totalLines !== undefined
      ? interpolate(t('Clear the whole log file {file}? Its {total} lines are erased. This cannot be undone.'), { file: fileName, total: formatCount(totalLines) })
      : t('Clear the whole log file? Every line in it is erased. This cannot be undone.');
  const stateWords = LOGS_VIEW_STATE_WORDS[viewState]?.(t) ?? null;
  const updated = readAt !== null ? formatShortTime(readAt, { seconds: true }) : '';
  const leadWords = interpolate(
    lineCount === 1 ? t('{count} line from this computer · Updated at {time}.') : t('{count} lines from this computer · Updated at {time}.'),
    { count: formatCount(lineCount), time: updated },
  );

  return (
    <main className="mem-scroll mem-logs-scroll">
      <div className="mem-page mem-logs">
        <nav className="mem-crumbs" aria-label={t('Breadcrumb')}>
          <a href={timelineHash()}><ChevronLeftIcon size={14} />{t(MEMORY_PLACE.label)}</a>
        </nav>
        <header className="mem-pagehead mem-logs-pagehead">
          <h1 className="mem-title" tabIndex={-1}>{t('Memory logs')}</h1>
          {/* No count before the first read: a 0 there would say something nobody measured. */}
          {hasRead && (
            <p className="mem-leadtext">
              {leadWords}
              {autoRefresh && <> {t('Auto-refresh is on.')}</>}
            </p>
          )}
        </header>

        <div className="mem-toolbar mem-logs-toolbar">
          <label className="mem-search">
            <SearchIcon size={18} />
            <span className="visually-hidden">{t('Find in logs')}</span>
            <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={t('Find in logs')} />
          </label>
          <div className="mem-logs-levels" role="radiogroup" aria-label={t('Severity')} onKeyDown={moveSeverityFocus}>
            {LOG_SEVERITIES.map(choice => (
              <button key={choice} type="button" role="radio" className="mem-logs-level" aria-checked={severity === choice}
                tabIndex={severity === choice ? 0 : -1} onClick={() => setSeverity(choice)}>
                {/* The space keeps "Warnings 27" two words for screen readers; the button's gap draws it. */}
                {SEVERITY_WORDS[choice](t)}{' '}
                {hasRead && <span className="mem-tagnum">{formatCount(severityCount(levelCounts, choice))}</span>}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="mem-btn mem-logs-filter"
            aria-expanded={filtersOpen}
            aria-controls={filtersOpen ? FILTERS_ID : undefined}
            onClick={() => setFiltersOpen(open => !open)}
          >
            <ListFilterIcon size={18} />
            {t('Filter')}
            {filtersOn > 0 && <>{' '}<span className="mem-tagnum">{filtersOn}</span></>}
          </button>
          {/* Straight after its button in the page, so Tab goes from Filter into the filters; the stylesheet draws the
              panel under the whole first row. */}
          {filtersOpen && (
            <div className="mem-logs-filters" id={FILTERS_ID}>
              <fieldset className="mem-logs-fieldset">
                <legend>{t('Components')}</legend>
                <div className="mem-logs-choices">
                  {LOG_COMPONENT_KEYS.map(component => (
                    <label key={component} className="mem-checkline">
                      <input type="checkbox" checked={activeComponents.has(component)} onChange={() => toggleComponent(component)} />
                      {COMPONENT_WORDS[component](t)}
                    </label>
                  ))}
                </div>
                <button type="button" className="mem-textbtn mem-logs-select" onClick={() => setActiveComponents(allComponentsOn ? new Set() : ALL_COMPONENTS())}>
                  {allComponentsOn ? t('Select none') : t('Select all')}
                </button>
              </fieldset>
              <label className="mem-checkline mem-logs-alignment">
                <input type="checkbox" checked={alignmentOnly} onChange={event => setAlignmentOnly(event.target.checked)} />
                {t('Show only session alignment logs')}
              </label>
            </div>
          )}
          <div className="mem-logs-actions-wrap" ref={actionsRef}>
            <MenuButton
              label={t('Log actions')}
              icon={<><MoreHorizontalIcon size={18} /><span aria-hidden="true">{t('Log actions')}</span></>}
              triggerClassName="mem-btn mem-logs-actions"
              menuClassName="mem-logs-menu"
            >
              {close => (
                <>
                  <MenuItem icon={<RefreshIcon />} onSelect={() => { close(); return fetchLogs({ isAutoRefreshTick: false }); }}>{t('Refresh')}</MenuItem>
                  {/* A tick box in the menu: the menu stays open, and the page's lead line says when it is on. */}
                  <button type="button" role="menuitemcheckbox" aria-checked={autoRefresh} tabIndex={-1}
                    className={`menu-item mem-logs-auto-refresh${autoRefresh ? ' menu-item--checked' : ''}`}
                    onClick={() => setAutoRefresh(value => !value)}>
                    <span className="menu-item-icon" aria-hidden="true">{autoRefresh && <CheckIcon />}</span>
                    <span className="menu-item-label">{t('Auto-refresh')}</span>
                  </button>
                  <MenuItem icon={<ArrowDownToLineIcon />} onSelect={() => { close(); setJumpRequest(count => count + 1); }}>{t('Jump to newest')}</MenuItem>
                  <MenuSeparator />
                  {/* Last and apart from the others; it only opens the question in the page (or goes back to it when it
                      is open). While a read or the clear runs, or when the file could not be read, it says so with
                      aria-disabled, which the menu's arrow keys skip. */}
                  <button type="button" role="menuitem" tabIndex={-1} className="menu-item menu-item--danger mem-logs-clear"
                    aria-disabled={clearUnavailable || undefined}
                    onClick={() => {
                      if (clearUnavailable) return;
                      close(false);
                      if (askingClear) focusClearQuestion(); else setAskingClear(true);
                    }}>
                    <span className="menu-item-icon" aria-hidden="true"><TrashIcon /></span>
                    <span className="menu-item-label">{isClearing ? t('Clearing…') : t('Clear logs…')}</span>
                  </button>
                </>
              )}
            </MenuButton>
          </div>
        </div>

        {askingClear && (
          <div className="mem-logs-question" id={QUESTION_ID}>
            <InlineConfirm
              question={clearQuestion}
              confirmLabel={t('Clear logs')}
              busyLabel={t('Clearing…')}
              busy={false}
              onConfirm={runClear}
              onCancel={cancelClear}
            />
          </div>
        )}

        {isClearing && <p className="mem-logs-note" role="status">{t('Clearing…')}</p>}

        {searching && hasRead && (
          <p className="mem-logs-note mem-logs-search-note" role="status">
            {interpolate(t('{count} of the last {total} lines match. Older lines in the log file are not searched.'), {
              count: formatCount(matches.length), total: formatCount(lineCount),
            })}
          </p>
        )}

        {error && (
          <div className="mem-logs-error" role="alert">
            <WarningIcon size={16} />
            {renderUiMessage(error, t)}
          </div>
        )}

        <LogList
          lines={shownLines}
          openKey={openKey}
          onToggle={key => setOpenKey(current => (current === key ? null : key))}
          jumpRequest={jumpRequest}
          stateWords={stateWords}
          listLabel={t('Memory logs')}
          copyLabel={t('Copy line')}
          columns={[t('Time'), t('Level'), t('Component'), t('Message')]}
        />
      </div>
    </main>
  );
}

// Rows are recycled past FEED_WINDOW_THRESHOLD (50, UI UX Pro Max virtualize-lists), the timeline's own threshold:
// the review counted 5,522 page elements for 1,000 lines drawn at once.
/** Rows drawn above and below the view: 10 rows (480px at the 48px desktop row) cover a quick wheel flick (Chrome scrolls 100px per notch), so fast scrolling shows no blank space. */
const LOG_WINDOW_OVERSCAN = 10;
/** The row height assumed until the first row is drawn and measured: the template's desktop --mem-log-row. */
const FALLBACK_ROW_HEIGHT = 48;
/** Within 50px (about one row) of the end counts as reading the newest lines, so new lines and filter changes keep the end in view. */
const FOLLOW_SLACK_PX = 50;

interface LogListProps {
  lines: ParsedLogLine[];
  openKey: string | null;
  onToggle: (key: string) => void;
  /** Bumped by "Jump to newest". */
  jumpRequest: number;
  /** The words shown instead of rows (loading, empty, nothing matches), or null when rows show. */
  stateWords: string | null;
  listLabel: string;
  copyLabel: string;
  /** The column heads over the rows on a desktop: time, level, component, message. */
  columns: [string, string, string, string];
}

/**
 * The lines, one fixed-height row each (--mem-log-row), so the window is
 * arithmetic: only the rows in view plus the overscan are in the page. The one
 * opened row adds its measured details height. Like a terminal, the list follows
 * the newest line while the reader is at the end. It fills the page below the
 * first row and scrolls in its own box.
 */
function LogList({ lines, openKey, onToggle, jumpRequest, stateWords, listLabel, copyLabel, columns }: LogListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const [view, setView] = useState({ top: 0, height: 0, rowHeight: FALLBACK_ROW_HEIGHT });
  const [openExtra, setOpenExtra] = useState(0);
  // The row with keyboard focus. It stays drawn, with the rows on either side of it, wherever the list scrolls, so
  // focus never falls to the page and Tab moves on to the next line (the timeline's WindowedFeed does the same).
  const [focusedKey, setFocusedKey] = useState<string | null>(null);

  const readView = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    // The real height of a drawn row (the stylesheet's --mem-log-row, 48px, or 64px on a phone where the message
    // takes a line of its own), so the spacers match the rows even where the stylesheet is missing.
    const sample = element.querySelector<HTMLElement>('.mem-log-toggle');
    const measured = sample ? sample.getBoundingClientRect().height : 0;
    setView(previous => {
      const rowHeight = measured > 0 ? measured : previous.rowHeight;
      return previous.top === element.scrollTop && previous.height === element.clientHeight && previous.rowHeight === rowHeight
        ? previous
        : { top: element.scrollTop, height: element.clientHeight, rowHeight };
    });
  }, []);

  const scrollToEnd = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    readView();
  }, [readView]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const onScroll = () => {
      followRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOW_SLACK_PX;
      readView();
    };
    readView();
    element.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(readView);
    observer.observe(element);
    return () => {
      element.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, [readView]);

  // New lines or other filters: stay at the end if the reader was there (before paint, so no blank frame). The first
  // drawn row's measured height counts too: on a phone it is 64px, not the 48px the first scroll assumed, and the end
  // moves further down. A reader who scrolled away is not following and stays put.
  useLayoutEffect(() => {
    if (followRef.current) scrollToEnd();
  }, [lines, view.rowHeight, scrollToEnd]);

  useLayoutEffect(() => {
    if (!jumpRequest) return;
    followRef.current = true;
    scrollToEnd();
  }, [jumpRequest, scrollToEnd]);

  const count = lines.length;
  const openIndex = openKey === null ? -1 : lines.findIndex(line => line.key === openKey);
  const extra = openIndex >= 0 ? openExtra : 0;
  const rowHeight = view.rowHeight;
  const windowed = count > FEED_WINDOW_THRESHOLD;
  const rowTop = (index: number) => index * rowHeight + (openIndex >= 0 && index > openIndex ? extra : 0);
  const indexAt = (y: number) => {
    if (openIndex < 0 || y < openIndex * rowHeight) return Math.floor(y / rowHeight);
    const openBottom = (openIndex + 1) * rowHeight + extra;
    return y < openBottom ? openIndex : openIndex + 1 + Math.floor((y - openBottom) / rowHeight);
  };
  const start = windowed ? Math.min(count, Math.max(0, indexAt(view.top) - LOG_WINDOW_OVERSCAN)) : 0;
  const end = windowed ? Math.min(count, indexAt(view.top + view.height) + 1 + LOG_WINDOW_OVERSCAN) : count;
  const drawn = new Set<number>();
  for (let index = start; index < end; index++) drawn.add(index);
  const focusedIndex = focusedKey === null ? -1 : lines.findIndex(line => line.key === focusedKey);
  if (focusedIndex >= 0) {
    for (let index = Math.max(0, focusedIndex - 1); index <= Math.min(count - 1, focusedIndex + 1); index++) drawn.add(index);
  }
  // Rows in order, with a spacer for each run of rows that are not drawn, so the list keeps its full height.
  const children: React.ReactNode[] = [];
  let cursor = 0;
  for (const index of [...drawn].sort((a, b) => a - b)) {
    const top = rowTop(index);
    if (top > cursor) children.push(<div key={`space-${index}`} className="mem-log-spacer" aria-hidden="true" style={{ height: `${top - cursor}px` }} />);
    const line = lines[index];
    children.push(
      <LogRow
        key={line.key}
        line={line}
        position={index + 1}
        count={count}
        open={line.key === openKey}
        onToggle={onToggle}
        onDetailsHeight={setOpenExtra}
        copyLabel={copyLabel}
        onFocusIn={setFocusedKey}
        onFocusOut={key => setFocusedKey(current => (current === key ? null : current))}
      />,
    );
    cursor = rowTop(index + 1);
  }
  if (rowTop(count) > cursor) children.push(<div key="space-end" className="mem-log-spacer" aria-hidden="true" style={{ height: `${rowTop(count) - cursor}px` }} />);

  return (
    <>
      {/* The heads are for the eye; each row's button reads its own cells in order. */}
      {stateWords === null && (
        <div className="mem-logs-head" aria-hidden="true">
          {columns.map(column => <span key={column}>{column}</span>)}
        </div>
      )}
      <div className="mem-logs-list" ref={scrollRef}>
        {stateWords !== null ? (
          <p className="mem-logs-state" role="status">{stateWords}</p>
        ) : (
          <div className="mem-logs-rows" role="list" aria-label={listLabel}>{children}</div>
        )}
      </div>
    </>
  );
}

function LogRow({ line, position, count, open, onToggle, onDetailsHeight, copyLabel, onFocusIn, onFocusOut }: {
  line: ParsedLogLine;
  position: number;
  count: number;
  open: boolean;
  onToggle: (key: string) => void;
  onDetailsHeight: (height: number) => void;
  copyLabel: string;
  /** Keyboard focus came into the row, or left it for something outside it. */
  onFocusIn: (key: string) => void;
  onFocusOut: (key: string) => void;
}) {
  const detailsId = useId();
  const detailsRef = useRef<HTMLDivElement>(null);
  // A row drawn again while already open (scrolled back into the window) must not pull the list to itself.
  const wasOpenRef = useRef(open);
  useLayoutEffect(() => {
    const opening = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    const details = detailsRef.current;
    if (!open || !details) return;
    const measure = () => onDetailsHeight(details.getBoundingClientRect().height);
    measure();
    // A row opened near the bottom would open out of sight: bring its full line into the list.
    if (opening) details.scrollIntoView?.({ block: 'nearest' });
    const observer = new ResizeObserver(measure);
    observer.observe(details);
    return () => observer.disconnect();
  }, [open, onDetailsHeight]);

  const level = LOG_LEVEL_KEYS.includes(line.level as LogLevel) ? line.level as LogLevel : null;
  const classes = ['mem-log-row'];
  if (!line.timestamp) classes.push('mem-log-row--continued');
  if (open) classes.push('mem-log-row--open');
  if (line.timestamp && level === 'ERROR') classes.push('mem-log-row--error');
  return (
    <div role="listitem" aria-setsize={count} aria-posinset={position} className={classes.join(' ')}
      onFocusCapture={() => onFocusIn(line.key)}
      onBlurCapture={event => {
        // Focus moving to another row of the list: that row's focus names the new row. Clearing here would re-render
        // first (focus events flush at once) and unmount the row focus is moving to, dropping focus to the page.
        const next = event.relatedTarget as Node | null;
        if (next && event.currentTarget.parentElement?.contains(next)) return;
        onFocusOut(line.key);
      }}>
      <button type="button" className="mem-log-toggle" aria-expanded={open} aria-controls={open ? detailsId : undefined} onClick={() => onToggle(line.key)}>
        {line.timestamp ? (
          <>
            <span className="mem-log-cell mem-log-time" title={line.timestamp}>{timeOfDay(line.timestamp)}</span>
            {/* The log's own level, as the file writes it (and Find in logs matches it), in title case as Codex draws it:
                like the time and the component it is not translated, and it always fits its column. */}
            <span className="mem-log-cell mem-log-level" data-level={level ?? undefined}>{line.level?.toLowerCase()}</span>
            <span className="mem-log-cell mem-log-component">{line.component}</span>
            <span className="mem-log-cell mem-log-text">
              {line.correlationId && <span className="mem-log-correlation">{line.correlationId}</span>}
              <span className={`mem-log-message${line.mark ? ` mem-log-message--${line.mark}` : ''}`}>{line.message}</span>
            </span>
          </>
        ) : (
          <span className="mem-log-cell mem-log-continued"><span className="mem-log-raw">{line.raw}</span></span>
        )}
        <span className="mem-log-chev" aria-hidden="true"><ChevronRightIcon size={16} /></span>
      </button>
      {open && (
        <div className="mem-log-details" id={detailsId} ref={detailsRef}>
          <pre className="mem-log-full">{line.raw}</pre>
          <CopyButton text={() => line.raw} label={copyLabel} className="mem-btn" />
        </div>
      )}
    </div>
  );
}
