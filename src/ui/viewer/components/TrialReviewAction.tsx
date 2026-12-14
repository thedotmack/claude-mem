import React, { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../../i18n';

const endpoint = '/api/sync/trial-review';
const unconfirmed = 'Couldn’t confirm the handoff. Reopen this memory later to try again.';

function post(path: string, body: unknown, signal: AbortSignal) {
  return fetch(endpoint + path, {
    method: 'POST', mode: 'same-origin', redirect: 'error', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

/** Mounted inside an opened replica only. Preparation never leaves this worker. */
export function TrialReviewAction({ id, version }: { id: number; version: string }) {
  const { t } = useI18n();
  const detail = useId();
  const [ticket, setTicket] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [sending, setSending] = useState(false);
  const [recorded, setRecorded] = useState(false);
  const [message, setMessage] = useState('');
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const timer = setTimeout(() => controller.abort(), 5000);
    post('/prepare', { id, version }, controller.signal)
      .then(response => response.ok ? response.json() : null)
      .then(result => {
        if (!controller.signal.aborted && typeof result?.confirmation === 'string') setTicket(result.confirmation);
      })
      .catch(() => {}) // A disconnected or older worker simply offers no review.
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      active.current?.abort();
    };
  }, [id, version, attempt]);

  async function add() {
    if (sending || !ticket) return;
    const controller = new AbortController();
    active.current = controller;
    const timer = setTimeout(() => controller.abort(), 12_000);
    setSending(true);
    setMessage('');
    try {
      const result = await post('', { id, version, confirmation: ticket, consent: true }, controller.signal);
      if (result.status === 200 && (await result.json()).recorded === true) {
        setRecorded(true);
      } else if (result.status === 412) {
        setMessage('The memory or connection may have changed. Refresh the viewer and reopen this memory.');
      } else if (result.status === 409) {
        // A fresh local ticket enables another click. Never resubmit on its own.
        setAttempt(value => value + 1);
        setMessage('Try again after sync finishes. During a trial, only memories saved during the trial qualify.');
      } else if (result.status === 401 || result.status === 403) {
        setMessage('Check your Cloud Sync access, then reopen this memory.');
      } else {
        setMessage(unconfirmed);
      }
    } catch {
      setMessage(unconfirmed);
    } finally {
      clearTimeout(timer);
      setSending(false);
      setTicket('');
    }
  }

  if (recorded) return <div role="status" className="mem-meta">
    {t('Confirmed. Each memory counts once, when first added.')} <a className="mem-textbtn" href="https://cmem.ai/account"
      target="_blank" rel="noopener noreferrer">{t('View review')}</a>
  </div>;
  if (!ticket) return message ? <div role="status" className="mem-meta">{t(message)}</div> : null;
  return <div className="mem-meta">
    {message && <div role="status">{t(message)}</div>}
    <div id={detail}>{t('For your private review, cmem.ai receives the record ID, device IDs and sync version. No memory text is sent.')}</div>
    <button type="button" className="mem-textbtn" disabled={sending} aria-describedby={detail} onClick={add}>
      {sending ? t('Adding…') : attempt ? t('Try again') : t('Add to Trial in Review')}
    </button>
  </div>;
}
