import React, { useState } from 'react';
import { interpolate, useI18n } from '../../i18n';
import type { FeedItem } from '../types';
import { API_ENDPOINTS } from '../constants/api';
import { repoIndexHash } from '../utils/memory-route';
import { isLoopbackHttpOrigin } from '../../../shared/viewer-url';

export function canShowPinRepoRule(item: Pick<FeedItem, 'itemType'> & { type?: string }, isLocal: boolean): boolean {
  return isLocal && item.itemType === 'observation' && item.type === 'decision';
}

type PinState =
  | { stage: 'idle' }
  | { stage: 'loading' }
  | { stage: 'pinned'; path?: string; alreadyPinned?: boolean }
  | {
    stage: 'needs-enroll';
    repoRoot: string;
    repoName: string;
    canSetupInApp: boolean;
    needsRuntimeInstall: boolean;
  }
  | { stage: 'error'; message: string; showLink?: boolean };

interface PinObservationResponse {
  ok?: boolean;
  id?: number;
  path?: string;
  alreadyPinned?: boolean;
  needsEnrollment?: boolean;
  repoRoot?: string;
  repoName?: string;
  canSetupInApp?: boolean;
  needsRuntimeInstall?: boolean;
  upgradeRequired?: boolean;
  unpinnable?: boolean;
  error?: string;
}

/**
 * Localhost-only 1-click control on opened `decision` observations in the normal Memory feed.
 * Makes zero network requests until clicked, never silently enrolls an unenrolled repository,
 * and delegates all index/eligibility checks to the worker's Python-backed route.
 */
export function PinRepoRuleButton({ item }: { item: FeedItem }) {
  const { t } = useI18n();
  const isLocal = typeof window !== 'undefined' && isLoopbackHttpOrigin(window.location);
  const [pinState, setPinState] = useState<PinState>({ stage: 'idle' });

  if (!canShowPinRepoRule(item, isLocal)) return null;

  const submitPin = async (options?: { enrollIfNeeded?: boolean; confirmRuntimeInstall?: boolean }) => {
    setPinState({ stage: 'loading' });
    try {
      const res = await fetch(API_ENDPOINTS.REPO_INDEX_PIN_OBSERVATION, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          observationId: item.id,
          ...(options?.enrollIfNeeded ? { enrollIfNeeded: true, recall: true, watch: true } : {}),
          ...(options?.confirmRuntimeInstall ? { confirmRuntimeInstall: true } : {}),
        }),
      });
      const data = await res.json().catch(() => ({})) as PinObservationResponse;
      if (res.ok && data.ok) {
        setPinState({ stage: 'pinned', path: data.path, alreadyPinned: data.alreadyPinned });
        return;
      }
      if (res.ok && data.needsEnrollment && data.repoRoot && data.repoName) {
        setPinState({
          stage: 'needs-enroll',
          repoRoot: data.repoRoot,
          repoName: data.repoName,
          canSetupInApp: data.canSetupInApp === true,
          needsRuntimeInstall: data.needsRuntimeInstall === true,
        });
        return;
      }
      setPinState({
        stage: 'error',
        message: data.error || `HTTP ${res.status}`,
        showLink: Boolean(data.unpinnable || data.upgradeRequired),
      });
    } catch {
      setPinState({ stage: 'error', message: t('Could not load repository index state.') });
    }
  };

  return (
    <>
      <button
        type="button"
        className="mem-textbtn"
        disabled={pinState.stage === 'loading' || pinState.stage === 'pinned'}
        onClick={() => { void submitPin(); }}
      >
        {pinState.stage === 'loading'
          ? t('Pinning…')
          : pinState.stage === 'pinned'
            ? t('Pinned')
            : t('Pin as repo rule')}
      </button>

      {pinState.stage === 'pinned' && (
        <div className="mem-pin-rule-panel" role="status">
          <span className="success">
            {pinState.alreadyPinned
              ? t('Already pinned as a repo rule.')
              : pinState.path
                ? interpolate(t('Pinned to {path}'), { path: pinState.path })
                : t('Decision saved.')}
          </span>
          <a className="mem-textbtn" href={repoIndexHash()}>{t('Open repository index')}</a>
        </div>
      )}

      {pinState.stage === 'needs-enroll' && (
        <div className="mem-pin-rule-panel" role="status">
          <p className="mem-meta">
            {interpolate(t('Repository index is off for {name}.'), { name: pinState.repoName })}
            {pinState.canSetupInApp && pinState.needsRuntimeInstall
              ? ` ${t('First-time setup downloads a small isolated Python environment from PyPI. No AI models run during indexing.')}`
              : ''}
          </p>
          <div className="mem-pin-rule-actions">
            {pinState.canSetupInApp ? (
              <button
                type="button"
                className="mem-btn"
                onClick={() => {
                  void submitPin({
                    enrollIfNeeded: true,
                    confirmRuntimeInstall: pinState.needsRuntimeInstall,
                  });
                }}
              >
                {t('Enable & pin')}
              </button>
            ) : (
              <a className="mem-textbtn" href={repoIndexHash()}>{t('Open repository index')}</a>
            )}
            <button
              type="button"
              className="mem-textbtn"
              onClick={() => setPinState({ stage: 'idle' })}
            >
              {t('Cancel')}
            </button>
          </div>
        </div>
      )}

      {pinState.stage === 'error' && (
        <div className="mem-pin-rule-panel" role="alert">
          <span className="error">{pinState.message}</span>
          {pinState.showLink && (
            <a className="mem-textbtn" href={repoIndexHash()}>{t('Open repository index')}</a>
          )}
        </div>
      )}
    </>
  );
}
