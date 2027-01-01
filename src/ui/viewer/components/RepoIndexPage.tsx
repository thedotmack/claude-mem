import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import type { SettingsDraft } from '../hooks/useSettingsDraft';
import { API_ENDPOINTS } from '../constants/api';
import { settingsHash } from '../utils/memory-route';
import { isLoopbackHttpOrigin } from '../../../shared/viewer-url';
import { LeaveQuestion } from './ContextSettingsModal';
import { ChevronLeftIcon } from './icons';

export interface RepoIndexDecision {
  id: number;
  path: string;
  kind: 'decision' | 'success' | 'failure';
  approach: string;
  reason: string;
  evidence: string;
  share: boolean;
  date: string | null;
  status: 'current' | 'changed' | 'superseded' | 'removed';
}

export interface RepoIndexDecisionCandidate {
  observationId: number;
  path: string;
  title: string;
  approach: string;
  reason: string;
  evidence: string;
  date: string | null;
}

interface RepoIndexCheckout {
  root: string;
  name: string;
  fileCount: number;
  files: string[];
  decisionCount?: number;
  decisionsTruncated?: boolean;
  decisions: RepoIndexDecision[];
}

interface RepoIndexState {
  enabled: boolean;
  supported: boolean;
  upgradeRequired: boolean;
  canSetupInApp?: boolean;
  needsRuntimeInstall?: boolean;
  folders: string[];
  recall: boolean;
  paused: boolean;
  watch: boolean;
  watcherRunning: boolean;
  capabilities: string[];
  checkouts: RepoIndexCheckout[];
}

export interface RecentRepoEntry {
  root: string;
  name: string;
  project: string;
  sessionCount: number;
  lastSeenEpoch: number;
  enrolled: boolean;
  directlyEnrolled: boolean;
  coveredByParent: boolean;
}

interface RepoIndexPageProps {
  draft: SettingsDraft;
}

const MAX_COMBINED_DECISION_CHARS = 220;
const DECISION_SEPARATOR_CHARS = 6; // two " | " separators

export function combinedDecisionChars(approach: string, reason: string, evidence: string): number {
  return approach.trim().length + reason.trim().length + evidence.trim().length + DECISION_SEPARATOR_CHARS;
}

export function canUpdateAsDecision(item: Pick<RepoIndexDecision, 'kind'>): boolean {
  return item.kind === 'decision';
}

export function canApproveCandidateForCheckout(candidateRoot: string, activeRoot: string): boolean {
  return Boolean(candidateRoot) && candidateRoot === activeRoot;
}

export function visibleCandidatesForCheckout(
  candidatesState: { root: string; items: readonly RepoIndexDecisionCandidate[] },
  activeRoot: string,
): readonly RepoIndexDecisionCandidate[] {
  return canApproveCandidateForCheckout(candidatesState.root, activeRoot) ? candidatesState.items : [];
}

export function resolveStateRefresh(
  prevRoot: string,
  checkouts: readonly Pick<RepoIndexCheckout, 'root'>[],
  reloadCandidates: boolean,
  chosenRoot = prevRoot,
): { nextRoot: string; rootChanged: boolean; shouldReloadSameRootCandidates: boolean } {
  const nextRoot = [chosenRoot, prevRoot].find(root => root && checkouts.some(c => c.root === root))
    ?? checkouts[0]?.root ?? '';
  const rootChanged = nextRoot !== prevRoot;
  return {
    nextRoot,
    rootChanged,
    shouldReloadSameRootCandidates: Boolean(reloadCandidates && !rootChanged && nextRoot),
  };
}

const STATUS_LABELS: Record<RepoIndexDecision['status'], string> = {
  current: 'Current',
  changed: 'Changed',
  superseded: 'Superseded',
  removed: 'Removed',
};

const KIND_LABELS: Record<RepoIndexDecision['kind'], string> = {
  decision: 'Decision',
  success: 'Success',
  failure: 'Failure',
};

/**
 * Local repository index, reviewed checkout decisions, 1-click promotion from Memory,
 * and local recall preview (#/repo-index). Only talks to the local worker on loopback
 * origins and never triggers AI model calls.
 */
export function RepoIndexPage({ draft }: RepoIndexPageProps) {
  const { t } = useI18n();
  const idPrefix = useId();
  const isLocal = typeof window !== 'undefined' && isLoopbackHttpOrigin(window.location);
  const [state, setState] = useState<RepoIndexState | null>(null);
  const [isLoading, setIsLoading] = useState(isLocal);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedRoot, setSelectedRoot] = useState('');

  // Recent repositories from session history and 1-click enroll/unenroll state
  const [recentRepos, setRecentRepos] = useState<RecentRepoEntry[]>([]);
  const [enrollRecall, setEnrollRecall] = useState(true);
  const [enrollWatch, setEnrollWatch] = useState(true);
  const [manualRepoPath, setManualRepoPath] = useState('');
  const [enrollingRoot, setEnrollingRoot] = useState<string | null>(null);
  const [removingRoot, setRemovingRoot] = useState<string | null>(null);
  const [disablingAll, setDisablingAll] = useState(false);
  const [manageMessage, setManageMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // Recent Memory decision candidates (tagged with their owning root and guarded by request token)
  const candidatesRequestIdRef = useRef(0);
  const [candidatesState, setCandidatesState] = useState<{
    root: string;
    items: RepoIndexDecisionCandidate[];
    upgradeRequired: boolean;
  }>({ root: '', items: [], upgradeRequired: false });
  const [candidatesRefreshNonce, setCandidatesRefreshNonce] = useState(0);
  const [candidatesError, setCandidatesError] = useState<string | null>(null);
  const [approvingId, setApprovingId] = useState<number | null>(null);
  const [candidateMessage, setCandidateMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // Decision form state
  const [filePath, setFilePath] = useState('');
  const [approach, setApproach] = useState('');
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [shareWithModel, setShareWithModel] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // Local recall preview state (token drops stale replies after switching checkouts)
  const previewRequestIdRef = useRef(0);
  const [previewPrompt, setPreviewPrompt] = useState('');
  const [previewOutput, setPreviewOutput] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const combinedChars = combinedDecisionChars(approach, reason, evidence);
  const overCombinedLimit = combinedChars > MAX_COMBINED_DECISION_CHARS;

  const activeRootRef = useRef('');

  const loadState = useCallback(async (reloadCandidates = false, chosenRoot?: string) => {
    if (!isLocal) return;
    setIsLoading(true);
    setLoadError(null);
    try {
      const res = await fetch(API_ENDPOINTS.REPO_INDEX_STATE);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as RepoIndexState;
      const { nextRoot, rootChanged, shouldReloadSameRootCandidates } = resolveStateRefresh(
        activeRootRef.current,
        data.checkouts,
        reloadCandidates,
        chosenRoot,
      );
      if (rootChanged) {
        previewRequestIdRef.current += 1;
        candidatesRequestIdRef.current += 1;
        setCandidatesState({ root: '', items: [], upgradeRequired: false });
        setCandidatesError(null);
        setCandidateMessage(null);
        setFilePath('');
        setSaveMessage(null);
        setPreviewOutput(null);
        setPreviewError(null);
        setPreviewLoading(false);
      }
      setState(data);
      setSelectedRoot(nextRoot);
      if (shouldReloadSameRootCandidates) {
        setCandidatesRefreshNonce(n => n + 1);
      }
    } catch {
      setLoadError('Could not load repository index state.');
    } finally {
      setIsLoading(false);
    }
  }, [isLocal]);

  const loadRecentRepos = useCallback(async () => {
    if (!isLocal) return;
    try {
      const res = await fetch(API_ENDPOINTS.REPO_INDEX_RECENT_REPOS);
      if (!res.ok) return;
      const data = await res.json() as { repos?: RecentRepoEntry[] };
      setRecentRepos(Array.isArray(data.repos) ? data.repos : []);
    } catch { /* Recent repos are optional; keep empty on transient error. */ }
  }, [isLocal]);

  useEffect(() => {
    void loadState();
    void loadRecentRepos();
  }, [loadState, loadRecentRepos]);

  const activeCheckout = useMemo(
    () => state?.checkouts.find(c => c.root === selectedRoot) ?? state?.checkouts[0] ?? null,
    [state, selectedRoot],
  );
  activeRootRef.current = activeCheckout?.root ?? '';

  const loadCandidates = useCallback(async (root: string) => {
    if (!isLocal || !root) {
      setCandidatesState({ root: '', items: [], upgradeRequired: false });
      setCandidatesError(null);
      return;
    }
    const requestId = ++candidatesRequestIdRef.current;
    setCandidatesState(prev => (prev.root === root ? prev : { root: '', items: [], upgradeRequired: false }));
    setCandidatesError(null);
    try {
      const res = await fetch(`${API_ENDPOINTS.REPO_INDEX_CANDIDATES}?root=${encodeURIComponent(root)}`);
      if (candidatesRequestIdRef.current !== requestId) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as {
        candidates?: RepoIndexDecisionCandidate[];
        upgradeRequired?: boolean;
      };
      if (candidatesRequestIdRef.current !== requestId || activeRootRef.current !== root) return;
      setCandidatesState({
        root,
        items: Array.isArray(data.candidates) ? data.candidates : [],
        upgradeRequired: data.upgradeRequired === true,
      });
    } catch {
      if (candidatesRequestIdRef.current !== requestId) return;
      setCandidatesState({ root: '', items: [], upgradeRequired: false });
      setCandidatesError('Could not load recent Memory decisions.');
    }
  }, [isLocal]);

  useEffect(() => {
    if (activeCheckout?.root) {
      void loadCandidates(activeCheckout.root);
    } else {
      setCandidatesState({ root: '', items: [], upgradeRequired: false });
      setCandidatesError(null);
    }
  }, [activeCheckout?.root, candidatesRefreshNonce, loadCandidates]);

  const handleRefresh = useCallback(async () => {
    await Promise.all([loadState(true), loadRecentRepos()]);
  }, [loadState, loadRecentRepos]);

  const busyManaging = enrollingRoot !== null || removingRoot !== null || disablingAll || saving || approvingId !== null;

  const handleEnrollRepo = async (targetRoot: string) => {
    const trimmed = targetRoot.trim();
    if (!trimmed || busyManaging) return;
    setEnrollingRoot(trimmed);
    setManageMessage(null);
    try {
      const res = await fetch(API_ENDPOINTS.REPO_INDEX_ENROLL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          root: trimmed,
          ...(!state?.enabled ? { recall: enrollRecall, watch: enrollWatch } : {}),
          confirmRuntimeInstall: state?.needsRuntimeInstall === true,
        }),
      });
      const data = await res.json().catch(() => ({})) as { ok?: boolean; root?: string; error?: string };
      if (!res.ok || !data.ok) {
        setManageMessage({ ok: false, text: data.error || `HTTP ${res.status}` });
      } else {
        setManageMessage({ ok: true, text: t('Repository enabled.') });
        setManualRepoPath('');
        // The new checkout is not in the list yet: the read that brings it also selects it.
        await Promise.all([loadState(true, data.root), loadRecentRepos()]);
      }
    } catch {
      setManageMessage({ ok: false, text: t('Could not load repository index state.') });
    } finally {
      setEnrollingRoot(null);
    }
  };

  const handleRemoveRepo = async (targetRoot: string) => {
    if (!targetRoot || busyManaging) return;
    setRemovingRoot(targetRoot);
    setManageMessage(null);
    try {
      const res = await fetch(API_ENDPOINTS.REPO_INDEX_UNENROLL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ root: targetRoot }),
      });
      const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setManageMessage({ ok: false, text: data.error || `HTTP ${res.status}` });
      } else {
        setManageMessage({ ok: true, text: t('Repository removed.') });
        await Promise.all([loadState(true), loadRecentRepos()]);
      }
    } catch {
      setManageMessage({ ok: false, text: t('Could not load repository index state.') });
    } finally {
      setRemovingRoot(null);
    }
  };

  const handleDisableAll = async () => {
    if (busyManaging) return;
    setDisablingAll(true);
    setManageMessage(null);
    try {
      const res = await fetch(API_ENDPOINTS.REPO_INDEX_UNENROLL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ disableAll: true }),
      });
      const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setManageMessage({ ok: false, text: data.error || `HTTP ${res.status}` });
      } else {
        setManageMessage({ ok: true, text: t('Repository index disabled.') });
        await Promise.all([loadState(true), loadRecentRepos()]);
      }
    } catch {
      setManageMessage({ ok: false, text: t('Could not load repository index state.') });
    } finally {
      setDisablingAll(false);
    }
  };

  const visibleCandidates = useMemo(
    () => visibleCandidatesForCheckout(candidatesState, activeCheckout?.root ?? ''),
    [candidatesState, activeCheckout?.root],
  );

  const handleApproveCandidate = async (candidate: RepoIndexDecisionCandidate, candidateRoot: string) => {
    if (
      !activeCheckout
      || !canApproveCandidateForCheckout(candidateRoot, activeRootRef.current)
      || approvingId !== null
      || saving
    ) {
      return;
    }
    const targetRoot = candidateRoot;
    setApprovingId(candidate.observationId);
    setCandidateMessage(null);
    try {
      const res = await fetch(API_ENDPOINTS.REPO_INDEX_DECISIONS, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          root: targetRoot,
          path: candidate.path,
          approach: candidate.approach,
          reason: candidate.reason,
          evidence: candidate.evidence,
          kind: 'decision',
          share: true,
        }),
      });
      const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string };
      if (activeRootRef.current !== targetRoot) return;
      if (!res.ok || !data.ok) {
        setCandidateMessage({ ok: false, text: data.error || `HTTP ${res.status}` });
      } else {
        setCandidateMessage({ ok: true, text: t('Decision saved.') });
        await loadState();
        if (activeRootRef.current === targetRoot) {
          await loadCandidates(targetRoot);
        }
      }
    } catch {
      if (activeRootRef.current === targetRoot) {
        setCandidateMessage({ ok: false, text: t('Could not load repository index state.') });
      }
    } finally {
      setApprovingId(null);
    }
  };

  const prefillCandidate = (candidate: RepoIndexDecisionCandidate, candidateRoot: string) => {
    if (!canApproveCandidateForCheckout(candidateRoot, activeRootRef.current)) return;
    setFilePath(candidate.path);
    setApproach(candidate.approach);
    setReason(candidate.reason);
    setEvidence(candidate.evidence);
    setShareWithModel(true);
    setSaveMessage(null);
    setCandidateMessage(null);
  };

  const handleSaveDecision = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeCheckout || saving || approvingId !== null) return;
    if (overCombinedLimit) {
      setSaveMessage({
        ok: false,
        text: t('Combined approach, reason, and evidence must fit within 220 characters.'),
      });
      return;
    }
    const targetRoot = activeCheckout.root;
    setSaving(true);
    setSaveMessage(null);
    try {
      const res = await fetch(API_ENDPOINTS.REPO_INDEX_DECISIONS, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          root: targetRoot,
          path: filePath.trim(),
          approach: approach.trim(),
          reason: reason.trim(),
          evidence: evidence.trim(),
          kind: 'decision',
          share: shareWithModel,
        }),
      });
      const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string };
      if (activeRootRef.current !== targetRoot) return;
      if (!res.ok || !data.ok) {
        setSaveMessage({ ok: false, text: data.error || `HTTP ${res.status}` });
      } else {
        setSaveMessage({ ok: true, text: t('Decision saved.') });
        setApproach('');
        setReason('');
        setEvidence('');
        await loadState();
        if (activeRootRef.current === targetRoot) {
          await loadCandidates(targetRoot);
        }
      }
    } catch {
      if (activeRootRef.current === targetRoot) {
        setSaveMessage({ ok: false, text: t('Could not load repository index state.') });
      }
    } finally {
      setSaving(false);
    }
  };

  const handlePreview = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeCheckout || !previewPrompt.trim() || previewLoading) return;
    const requestId = ++previewRequestIdRef.current;
    const targetRoot = activeCheckout.root;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await fetch(API_ENDPOINTS.REPO_INDEX_PREVIEW, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ root: targetRoot, prompt: previewPrompt.trim() }),
      });
      const data = await res.json().catch(() => ({})) as { text?: string; error?: string };
      if (previewRequestIdRef.current !== requestId) return;
      if (!res.ok) {
        setPreviewError(data.error || `HTTP ${res.status}`);
        setPreviewOutput(null);
      } else {
        setPreviewOutput(data.text || '');
      }
    } catch {
      if (previewRequestIdRef.current !== requestId) return;
      setPreviewError(t('Could not load repository index state.'));
      setPreviewOutput(null);
    } finally {
      if (previewRequestIdRef.current === requestId) {
        setPreviewLoading(false);
      }
    }
  };

  const prefillSupersede = (item: RepoIndexDecision) => {
    if (!canUpdateAsDecision(item)) return;
    setFilePath(item.path);
    setApproach(item.approach);
    setReason(item.reason);
    setEvidence(item.evidence);
    setShareWithModel(item.share);
    setSaveMessage(null);
  };

  return (
    <main className="mem-scroll settings-page repo-index-page" aria-labelledby={`${idPrefix}-title`}>
      <div className="mem-page mem-page--reading">
        <nav className="mem-crumbs" aria-label={t('Breadcrumb')}>
          <a href={settingsHash(draft.lastSection)}><ChevronLeftIcon size={14} />{t('Memory settings')}</a>
        </nav>

        <header className="mem-pagehead">
          <h1 className="mem-title" id={`${idPrefix}-title`} tabIndex={-1}>{t('Repository index')}</h1>
          <p className="mem-leadtext">
            {t('Manage enrolled repositories, reviewed checkout decisions, and local recall preview.')}
          </p>
        </header>

        {!isLocal ? (
          <div className="repo-index-card" role="status">
            <p className="mem-meta">{t('Local repository index is only available when viewing on this machine.')}</p>
          </div>
        ) : loadError ? (
          <div className="repo-index-card" role="alert">
            <p>{t(loadError)}</p>
            <button type="button" className="mem-btn" onClick={() => { void handleRefresh(); }}>{t('Refresh')}</button>
          </div>
        ) : isLoading && !state ? (
          <div className="repo-index-card" role="status">
            <p className="mem-meta">{t('Loading repository index…')}</p>
          </div>
        ) : state && !state.enabled ? (
          <section className="repo-index-card" aria-labelledby={`${idPrefix}-setup-heading`}>
            <h2 id={`${idPrefix}-setup-heading`}>{t('Enable for a repository')}</h2>
            {state.canSetupInApp ? (
              <>
                <div className="repo-index-form repo-index-setup-opts">
                  <label className="repo-index-check">
                    <input
                      type="checkbox"
                      checked={enrollRecall}
                      onChange={event => setEnrollRecall(event.target.checked)}
                    />
                    <span>{t('Include matched file hints and approved decisions in AI prompts')}</span>
                  </label>
                  <label className="repo-index-check">
                    <input
                      type="checkbox"
                      checked={enrollWatch}
                      onChange={event => setEnrollWatch(event.target.checked)}
                    />
                    <span>{t('Keep index updated automatically in the background')}</span>
                  </label>
                  {state.needsRuntimeInstall && (
                    <p className="mem-meta">
                      {t('First-time setup downloads a small isolated Python environment from PyPI. No AI models run during indexing.')}
                    </p>
                  )}
                </div>

                <h3 className="repo-index-subheading">{t('Repositories from your recent sessions')}</h3>
                {recentRepos.length === 0 ? (
                  <p className="mem-meta">{t('No recent Git repositories found in your session history yet.')}</p>
                ) : (
                  <ul className="repo-index-list">
                    {recentRepos.map(repo => (
                      <li key={repo.root} className="repo-index-item">
                        <div className="repo-index-item-head">
                          <div className="repo-index-item-meta">
                            <strong>{repo.name}</strong>
                            <code>{repo.root}</code>
                          </div>
                          <button
                            type="button"
                            className="mem-btn"
                            disabled={busyManaging}
                            onClick={() => { void handleEnrollRepo(repo.root); }}
                          >
                            {enrollingRoot === repo.root
                              ? t('Enabling…')
                              : state.needsRuntimeInstall
                                ? t('Prepare & turn on')
                                : t('Turn on')}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                <form
                  className="repo-index-form repo-index-manual-form"
                  onSubmit={event => {
                    event.preventDefault();
                    void handleEnrollRepo(manualRepoPath);
                  }}
                >
                  <div className="mem-formrow">
                    <label htmlFor={`${idPrefix}-manual-repo`}>{t('Or enter a local Git repository folder')}</label>
                    <div className="repo-index-inline-form">
                      <input
                        id={`${idPrefix}-manual-repo`}
                        type="text"
                        className="repo-index-input"
                        value={manualRepoPath}
                        onChange={event => setManualRepoPath(event.target.value)}
                        placeholder="/path/to/repo"
                      />
                      <button
                        type="submit"
                        className="mem-btn"
                        disabled={busyManaging || !manualRepoPath.trim()}
                      >
                        {enrollingRoot === manualRepoPath.trim() && manualRepoPath.trim()
                          ? t('Enabling…')
                          : state.needsRuntimeInstall
                            ? t('Prepare & turn on')
                            : t('Turn on')}
                      </button>
                    </div>
                  </div>
                </form>

                {manageMessage && (
                  <p role={manageMessage.ok ? 'status' : 'alert'} className={manageMessage.ok ? 'success' : 'error'}>
                    {manageMessage.text}
                  </p>
                )}

                <p className="mem-meta repo-index-cli-hint">{t('Or run the setup command in a terminal:')}</p>
                <pre className="repo-index-code">npx claude-mem repo-index setup</pre>
              </>
            ) : (
              <>
                <p>{t('No local workspace is enrolled yet. Run the setup command below in a terminal to choose Git folders.')}</p>
                <pre className="repo-index-code">npx claude-mem repo-index setup</pre>
              </>
            )}
          </section>
        ) : state?.upgradeRequired ? (
          <div className="repo-index-card">
            <p>{t('Your local repository index runtime needs a quick refresh to enable this page. Re-run the setup command in a terminal.')}</p>
            <pre className="repo-index-code">npx claude-mem repo-index setup</pre>
          </div>
        ) : state ? (
          <>
            <div className="repo-index-badges">
              <span className="repo-index-pill">
                {state.paused ? t('Recall paused') : state.recall ? t('Recall enabled') : t('Recall off')}
              </span>
              <span className="repo-index-pill">
                {state.watcherRunning ? t('Watcher running') : t('Watcher stopped')}
              </span>
              <button type="button" className="mem-btn" onClick={() => { void handleRefresh(); }} disabled={isLoading}>
                {t('Refresh')}
              </button>
            </div>

            {state.checkouts.length > 0 && (
              <div className="mem-formrow repo-index-checkout">
                <label htmlFor={`${idPrefix}-checkout`}>{t('Local checkout')}</label>
                <select
                  id={`${idPrefix}-checkout`}
                  className="mem-select"
                  value={activeCheckout?.root ?? ''}
                  onChange={event => {
                    previewRequestIdRef.current += 1;
                    candidatesRequestIdRef.current += 1;
                    setSelectedRoot(event.target.value);
                    setFilePath('');
                    setSaveMessage(null);
                    setCandidateMessage(null);
                    setCandidatesState({ root: '', items: [], upgradeRequired: false });
                    setCandidatesError(null);
                    setPreviewOutput(null);
                    setPreviewError(null);
                    setPreviewLoading(false);
                  }}
                >
                  {state.checkouts.map(co => (
                    <option key={co.root} value={co.root}>
                      {co.name} ({co.fileCount})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {activeCheckout && (
              <>
                <section className="repo-index-card" aria-labelledby={`${idPrefix}-candidates-heading`}>
                  <h2 id={`${idPrefix}-candidates-heading`}>
                    {t('Promote from recent Memory decisions')}
                  </h2>
                  {candidatesError ? (
                    <p className="error" role="alert">{t(candidatesError)}</p>
                  ) : candidatesState.root === activeCheckout.root && candidatesState.upgradeRequired ? (
                    <>
                      <p className="mem-meta">
                        {t('Your local repository index runtime needs a quick refresh to enable this page. Re-run the setup command in a terminal.')}
                      </p>
                      <pre className="repo-index-code">npx claude-mem repo-index setup</pre>
                    </>
                  ) : visibleCandidates.length === 0 ? (
                    <p className="mem-meta">
                      {t('No recent decision observations match indexed files in this checkout yet.')}
                    </p>
                  ) : (
                    <ul className="repo-index-list">
                      {visibleCandidates.map(candidate => (
                        <li key={`${candidate.observationId}:${candidate.path}`} className="repo-index-item">
                          <div className="repo-index-item-head">
                            <div className="repo-index-item-meta">
                              <code>{candidate.path}</code>
                              {candidate.date && <span className="mem-meta">{candidate.date}</span>}
                            </div>
                            <div className="repo-index-item-actions">
                              <button
                                type="button"
                                className="mem-btn"
                                disabled={approvingId !== null || saving}
                                onClick={() => { void handleApproveCandidate(candidate, candidatesState.root); }}
                              >
                                {approvingId === candidate.observationId ? t('Saving…') : t('Approve as decision')}
                              </button>
                              <button
                                type="button"
                                className="mem-textbtn"
                                disabled={approvingId !== null || saving}
                                onClick={() => prefillCandidate(candidate, candidatesState.root)}
                              >
                                {t('Edit before saving')}
                              </button>
                            </div>
                          </div>
                          <div className="repo-index-item-body">
                            <div><strong>{t('Approach')}:</strong> {candidate.approach}</div>
                            <div><strong>{t('Reason')}:</strong> {candidate.reason}</div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  {candidateMessage && (
                    <p role={candidateMessage.ok ? 'status' : 'alert'} className={candidateMessage.ok ? 'success' : 'error'}>
                      {candidateMessage.text}
                    </p>
                  )}
                </section>

                <section className="repo-index-card" aria-labelledby={`${idPrefix}-decisions-heading`}>
                  <h2 id={`${idPrefix}-decisions-heading`}>
                    {t('Reviewed checkout decisions')}
                  </h2>
                  {activeCheckout.decisionsTruncated && (
                    <p className="mem-meta">{t('Showing the latest 50 entries for this checkout.')}</p>
                  )}
                  {activeCheckout.decisions.length === 0 ? (
                    <p className="mem-meta">{t('No reviewed decisions recorded for this checkout yet.')}</p>
                  ) : (
                    <ul className="repo-index-list">
                      {activeCheckout.decisions.map(item => (
                        <li key={item.id} className="repo-index-item">
                          <div className="repo-index-item-head">
                            <div className="repo-index-item-meta">
                              <code>{item.path}</code>
                              <span className="repo-index-pill">{t(STATUS_LABELS[item.status])}</span>
                              <span className="repo-index-pill">{t(KIND_LABELS[item.kind])}</span>
                              <span className="repo-index-pill">{item.share ? t('Shared') : t('Local only')}</span>
                              {item.date && <span className="mem-meta">{item.date}</span>}
                            </div>
                            {canUpdateAsDecision(item) && (
                              <button type="button" className="mem-textbtn" onClick={() => prefillSupersede(item)}>
                                {t('Update decision')}
                              </button>
                            )}
                          </div>
                          <div className="repo-index-item-body">
                            <div><strong>{t('Approach')}:</strong> {item.approach}</div>
                            <div><strong>{t('Reason')}:</strong> {item.reason}</div>
                            <div><strong>{t('Evidence')}:</strong> {item.evidence}</div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="repo-index-card" aria-labelledby={`${idPrefix}-record-heading`}>
                  <h2 id={`${idPrefix}-record-heading`}>
                    {t('Record or update a decision')}
                  </h2>
                  <form className="repo-index-form" onSubmit={handleSaveDecision}>
                    <div className="mem-formrow">
                      <label htmlFor={`${idPrefix}-file`}>{t('File path')}</label>
                      <input
                        id={`${idPrefix}-file`}
                        type="text"
                        list={`${idPrefix}-file-list`}
                        className="repo-index-input"
                        value={filePath}
                        onChange={event => setFilePath(event.target.value)}
                        placeholder="src/example.ts"
                        required
                      />
                      <datalist id={`${idPrefix}-file-list`}>
                        {activeCheckout.files.map(p => <option key={p} value={p} />)}
                      </datalist>
                    </div>
                    <div className="mem-formrow">
                      <label htmlFor={`${idPrefix}-approach`}>{t('Approach')}</label>
                      <input
                        id={`${idPrefix}-approach`}
                        type="text"
                        className="repo-index-input"
                        value={approach}
                        onChange={event => setApproach(event.target.value)}
                        required
                        minLength={8}
                        maxLength={200}
                      />
                    </div>
                    <div className="mem-formrow">
                      <label htmlFor={`${idPrefix}-reason`}>{t('Reason')}</label>
                      <input
                        id={`${idPrefix}-reason`}
                        type="text"
                        className="repo-index-input"
                        value={reason}
                        onChange={event => setReason(event.target.value)}
                        required
                        minLength={8}
                        maxLength={200}
                      />
                    </div>
                    <div className="mem-formrow">
                      <label htmlFor={`${idPrefix}-evidence`}>{t('Evidence')}</label>
                      <input
                        id={`${idPrefix}-evidence`}
                        type="text"
                        className="repo-index-input"
                        value={evidence}
                        onChange={event => setEvidence(event.target.value)}
                        required
                        minLength={8}
                        maxLength={200}
                      />
                    </div>
                    <p className={overCombinedLimit ? 'error' : 'mem-meta'}>
                      {combinedChars} / {MAX_COMBINED_DECISION_CHARS}
                      {overCombinedLimit ? ` — ${t('Combined approach, reason, and evidence must fit within 220 characters.')}` : ''}
                    </p>
                    <label className="repo-index-check">
                      <input
                        type="checkbox"
                        checked={shareWithModel}
                        onChange={event => setShareWithModel(event.target.checked)}
                      />
                      <span>{t('Share with model in recall and trace')}</span>
                    </label>
                    <div className="repo-index-actions">
                      <button type="submit" className="mem-btn" disabled={saving || approvingId !== null || overCombinedLimit}>
                        {saving ? t('Saving…') : t('Save decision')}
                      </button>
                      {saveMessage && (
                        <span role={saveMessage.ok ? 'status' : 'alert'} className={saveMessage.ok ? 'success' : 'error'}>
                          {saveMessage.text}
                        </span>
                      )}
                    </div>
                  </form>
                </section>

                <section className="repo-index-card" aria-labelledby={`${idPrefix}-preview-heading`}>
                  <h2 id={`${idPrefix}-preview-heading`}>
                    {t('Local recall preview')}
                  </h2>
                  <form className="repo-index-form" onSubmit={handlePreview}>
                    <div className="mem-formrow">
                      <label htmlFor={`${idPrefix}-prompt`}>{t('Test prompt')}</label>
                      <input
                        id={`${idPrefix}-prompt`}
                        type="text"
                        className="repo-index-input"
                        value={previewPrompt}
                        onChange={event => setPreviewPrompt(event.target.value)}
                        required
                        maxLength={2000}
                      />
                    </div>
                    <div>
                      <button type="submit" className="mem-btn" disabled={previewLoading || !previewPrompt.trim()}>
                        {t('Preview recall')}
                      </button>
                    </div>
                  </form>
                  {previewError && <p className="error" role="alert">{previewError}</p>}
                  {previewOutput !== null && (
                    <pre className="repo-index-code repo-index-preview-out">
                      {previewOutput || t('No additional context.')}
                    </pre>
                  )}
                </section>
              </>
            )}

            {state.canSetupInApp && (
              <section className="repo-index-card" aria-labelledby={`${idPrefix}-manage-heading`}>
                <div className="repo-index-item-head">
                  <h2 id={`${idPrefix}-manage-heading`}>{t('Manage repositories')}</h2>
                  <button
                    type="button"
                    className="mem-textbtn"
                    disabled={busyManaging}
                    onClick={() => { void handleDisableAll(); }}
                  >
                    {disablingAll ? t('Disabling…') : t('Disable all')}
                  </button>
                </div>

                {state.checkouts.length > 0 && (
                  <ul className="repo-index-list">
                    {state.checkouts.map(co => {
                      const directlyEnrolled = state.folders.includes(co.root);
                      return (
                        <li key={co.root} className="repo-index-item">
                          <div className="repo-index-item-head">
                            <div className="repo-index-item-meta">
                              <strong>{co.name}</strong>
                              <span className="repo-index-pill">{t('Enrolled')}</span>
                              <code>{co.root}</code>
                            </div>
                            {directlyEnrolled ? (
                              <button
                                type="button"
                                className="mem-textbtn"
                                disabled={busyManaging}
                                onClick={() => { void handleRemoveRepo(co.root); }}
                              >
                                {removingRoot === co.root ? t('Removing…') : t('Remove')}
                              </button>
                            ) : (
                              <span className="mem-meta">{t('Covered by parent folder')}</span>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {state.needsRuntimeInstall && (
                  <p className="mem-meta">
                    {t('First-time setup downloads a small isolated Python environment from PyPI. No AI models run during indexing.')}
                  </p>
                )}

                {recentRepos.some(r => !r.enrolled) && (
                  <>
                    <h3 className="repo-index-subheading">{t('Repositories from your recent sessions')}</h3>
                    <ul className="repo-index-list">
                      {recentRepos.filter(r => !r.enrolled).map(repo => (
                        <li key={repo.root} className="repo-index-item">
                          <div className="repo-index-item-head">
                            <div className="repo-index-item-meta">
                              <strong>{repo.name}</strong>
                              <code>{repo.root}</code>
                            </div>
                            <button
                              type="button"
                              className="mem-btn"
                              disabled={busyManaging}
                              onClick={() => { void handleEnrollRepo(repo.root); }}
                            >
                              {enrollingRoot === repo.root
                                ? t('Enabling…')
                                : state.needsRuntimeInstall
                                  ? t('Prepare & turn on')
                                  : t('Turn on')}
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </>
                )}

                <form
                  className="repo-index-form repo-index-manual-form"
                  onSubmit={event => {
                    event.preventDefault();
                    void handleEnrollRepo(manualRepoPath);
                  }}
                >
                  <div className="mem-formrow">
                    <label htmlFor={`${idPrefix}-add-repo`}>{t('Or enter a local Git repository folder')}</label>
                    <div className="repo-index-inline-form">
                      <input
                        id={`${idPrefix}-add-repo`}
                        type="text"
                        className="repo-index-input"
                        value={manualRepoPath}
                        onChange={event => setManualRepoPath(event.target.value)}
                        placeholder="/path/to/repo"
                      />
                      <button
                        type="submit"
                        className="mem-btn"
                        disabled={busyManaging || !manualRepoPath.trim()}
                      >
                        {enrollingRoot === manualRepoPath.trim() && manualRepoPath.trim()
                          ? t('Enabling…')
                          : state.needsRuntimeInstall
                            ? t('Prepare & turn on')
                            : t('Turn on')}
                      </button>
                    </div>
                  </div>
                </form>

                {manageMessage && (
                  <p role={manageMessage.ok ? 'status' : 'alert'} className={manageMessage.ok ? 'success' : 'error'}>
                    {manageMessage.text}
                  </p>
                )}
              </section>
            )}
          </>
        ) : null}

        {draft.leaveQuestion && (
          <footer className="settings-footer">
            <LeaveQuestion draft={draft} />
          </footer>
        )}
      </div>
    </main>
  );
}
