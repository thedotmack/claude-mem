import React, { useEffect, useId, useRef } from 'react';
import { interpolate, useI18n } from '../../i18n';
import { CLAUDE_MEM_FEEDBACK_URL, CLAUDE_MEM_RELEASES_URL } from '../../update-check-contract';
import type { UpdateCheckViewState } from '../hooks/useUpdateCheck';
import { nextFocusIndex } from '../utils/media';
import { CopyButton } from './CopyButton';
import { CheckCircleIcon, MessageSquareIcon, RefreshIcon, WarningIcon, XIcon } from './icons';

function safeExternalUrl(url: string | undefined, fallback: string): string {
  if (!url) return fallback;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : fallback;
  } catch {
    return fallback;
  }
}

interface UpdateCheckDialogProps {
  state: UpdateCheckViewState;
  onCheckAgain: () => void;
  onClose: () => void;
}

export function UpdateCheckDialog({ state, onCheckAgain, onClose }: UpdateCheckDialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  // Once, when it opens: the header re-renders while the dialog is up, and must not pull focus off a control in use.
  useEffect(() => {
    const opener = document.activeElement;
    closeBtnRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  // A new check can disable the focused retry button or remove the copy button.
  useEffect(() => {
    if (!dialogRef.current?.contains(document.activeElement)) closeBtnRef.current?.focus();
  }, [state]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') {
        const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]') ?? []);
        const next = nextFocusIndex(controls.indexOf(document.activeElement as HTMLElement), controls.length, event.shiftKey);
        if (next >= 0) {
          event.preventDefault();
          controls[next].focus();
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const result = state.result;
  const releaseHref = safeExternalUrl(result?.releaseUrl, CLAUDE_MEM_RELEASES_URL);
  const currentVersion = result?.currentVersion ?? state.currentVersion;

  return (
    <div
      className="update-dialog-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={dialogRef} className="update-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="update-dialog-head">
          <h2 id={titleId}>{t('Check for updates')}</h2>
          <button
            ref={closeBtnRef}
            type="button"
            className="update-dialog-close"
            aria-label={t('Close')}
            onClick={onClose}
          >
            <XIcon size={18} />
          </button>
        </div>

        <div className="update-dialog-body">
          {state.phase === 'checking' && (
            <p className="update-dialog-status" role="status" aria-live="polite">
              <RefreshIcon size={16} />
              <span>{t('Checking for updates…')}</span>
            </p>
          )}

          {state.phase === 'error' && (
            <div className="update-dialog-alert update-dialog-alert--error" role="alert">
              <WarningIcon size={16} />
              <span>{interpolate(t('Could not check for updates: {error}'), { error: state.error })}</span>
            </div>
          )}

          {result && (
            <>
              <dl className="update-dialog-versions">
                <dt>{t('Current version')}</dt>
                <dd className="tabular">v{result.currentVersion}</dd>
                <dt>{t('Latest release')}</dt>
                <dd className="tabular">v{result.latestVersion}</dd>
              </dl>

              {result.status === 'update-available' ? (
                <div className="update-dialog-alert update-dialog-alert--available" role="status" aria-live="polite">
                  <p className="update-dialog-headline">
                    {interpolate(t('Update available: v{current} → v{latest}'), {
                      current: result.currentVersion,
                      latest: result.latestVersion,
                    })}
                  </p>
                  <p className="update-dialog-note">{t('Run this command in your terminal to update:')}</p>
                  <div className="update-dialog-cmd">
                    <code>{result.updateCommand}</code>
                    <CopyButton text={() => result.updateCommand} label={t('Copy command')} className="update-dialog-copy" />
                  </div>
                </div>
              ) : (
                <div className="update-dialog-alert update-dialog-alert--ok" role="status" aria-live="polite">
                  <CheckCircleIcon size={16} />
                  <span>
                    {interpolate(t('You are on the latest release (v{version}).'), {
                      version: result.currentVersion,
                    })}
                  </span>
                </div>
              )}
            </>
          )}

          {!result && currentVersion && state.phase === 'error' && (
            <dl className="update-dialog-versions">
              <dt>{t('Current version')}</dt>
              <dd className="tabular">v{currentVersion}</dd>
            </dl>
          )}
        </div>

        <div className="update-dialog-foot">
          <div className="update-dialog-links">
            <a href={releaseHref} target="_blank" rel="noopener noreferrer">
              {t('Release notes')}
            </a>
            <a href={CLAUDE_MEM_FEEDBACK_URL} target="_blank" rel="noopener noreferrer">
              <MessageSquareIcon size={14} />
              <span>{t('Send feedback')}</span>
            </a>
          </div>
          <div className="update-dialog-actions">
            <button
              type="button"
              className="update-dialog-btn"
              disabled={state.phase === 'checking'}
              onClick={onCheckAgain}
            >
              {t('Check again')}
            </button>
            <button type="button" className="update-dialog-btn update-dialog-btn--primary" onClick={onClose}>
              {t('Close')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
