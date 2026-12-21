import React, { useEffect, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { mountProfile } from '../../../../lab/repo/profile-view.js';
import { useI18n } from '../../i18n';

type Scope = 'workspace' | 'portfolio';
type Snapshot = {
  scope: Scope;
  available: Scope[];
  revision?: string;
  profile: { created: number; projects: unknown[]; localOnly: boolean };
};
type State = Snapshot | 'loading' | 'empty' | 'local' | 'error';

// Keep the same-page session links and the profile's native form controls.
// URI-wide filters also strip input types, SVG geometry and option states.
function profileSanitizer() {
  const purifier = DOMPurify(window);
  purifier.addHook('uponSanitizeAttribute', (_, attr) => {
    const { attrName, attrValue } = attr;
    if (attrName === 'href') attr.keepAttr = /^#\/sessions\/(claude|codex)\/[a-f0-9-]{36}$/.test(attrValue);
    if (attrName === 'style') attr.keepAttr = /^(width|height):\d+(\.\d+)?%$/.test(attrValue);
    if (attrName === 'fill' || attrName === 'stroke') attr.keepAttr = /^(none|#[0-9a-f]{6})$/i.test(attrValue);
  });
  return (markup: string) => purifier.sanitize(markup, {
    ALLOWED_TAGS: ['a', 'b', 'blockquote', 'br', 'button', 'circle', 'code', 'details', 'div', 'g',
      'h2', 'h3', 'i', 'input', 'label', 'option', 'p', 'path', 'section', 'select', 'small', 'span',
      'strong', 'summary', 'svg', 'text', 'textarea'],
    ALLOWED_ATTR: ['class', 'cx', 'cy', 'd', 'fill', 'href', 'id', 'maxlength', 'placeholder', 'r',
      'referrerpolicy', 'rel', 'rows', 'stroke', 'stroke-width', 'style', 'tabindex', 'title',
      'transform', 'type', 'value', 'viewbox', 'x', 'y', 'checked', 'disabled', 'open', 'readonly', 'selected'],
  });
}

// The profile shares the viewer's page, theme, navigation and local-token fetch.
// A shadow root keeps profile selectors and delegated events inside this tab.
// Never load executable content from the user's report directory.
function ProfileContent({ snapshot }: { snapshot: Snapshot }) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const { t } = useI18n();
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const root = node.shadowRoot || node.attachShadow({ mode: 'open' });
    try {
      let revision = snapshot.revision;
      return mountProfile(root, snapshot.profile, {
        integrated: true,
        scrollToTop: () => node.closest('main')?.scrollTo(0, 0),
        sanitize: profileSanitizer(),
        savePreferences: !revision ? undefined : async choices => {
          const response = await fetch('/api/memory/profile/preferences?scope=' + snapshot.scope, {
            method: 'POST', cache: 'no-store', redirect: 'error',
            headers: { 'Content-Type': 'application/json', 'X-Claude-Mem-Profile': '1' },
            body: JSON.stringify({ revision, choices }),
          });
          if (!response.ok) throw new Error('Could not save');
          const result = await response.json();
          if (typeof result?.revision !== 'string' || !result.reviews) throw new Error('Invalid review');
          revision = result.revision;
          return result.reviews;
        },
      });
    } catch {
      root.replaceChildren();
      setFailed(true);
    }
  }, [snapshot]);
  return failed ? <p role="alert">{t('Could not open this profile. Rebuild it locally and refresh.')}</p>
    : <div ref={host} className="mem-profile-content" />;
}

export function PersonalProfile({ header }: { header: React.ReactNode }) {
  const { t } = useI18n();
  const [scope, setScope] = useState<Scope | null>(null);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<State>('loading');

  useEffect(() => {
    const controller = new AbortController();
    const path = '/api/memory/profile' + (scope ? '?scope=' + scope : '');
    setState('loading');
    void (async () => {
      const response = await fetch(path, {
        signal: controller.signal, cache: 'no-store', redirect: 'error',
        headers: { 'X-Claude-Mem-Profile': '1' },
      });
      if (controller.signal.aborted) return;
      if (response.status === 403) return setState('local');
      if (response.status === 404) return setState('empty');
      if (!response.ok) return setState('error');
      const data = await response.json() as Snapshot;
      if (controller.signal.aborted) return;
      if (!Array.isArray(data.available) || !Array.isArray(data.profile?.projects)
        || !Number.isFinite(data.profile.created)
        || (data.scope !== 'workspace' && data.scope !== 'portfolio')) return setState('error');
      setState(data);
    })().catch(() => { if (!controller.signal.aborted) setState('error'); });
    return () => controller.abort();
  }, [scope, revision]);

  const snapshot = typeof state === 'object' ? state : undefined;
  const label = (s: Scope) => s === 'workspace' ? t('Local workspace') : t('Repository portfolio');
  return (
    <main className="mem-scroll" aria-label={t('Profile')}>
      <div className="mem-page mem-profile">
        {header}
        <div className="mem-toolbar">
          {snapshot && (snapshot.available.length === 1
            ? <b>{label(snapshot.scope)}</b>
            : <select className="mem-btn" aria-label={t('Profile')} value={snapshot.scope}
                onChange={event => setScope(event.currentTarget.value as Scope)}>
                {snapshot.available.map(s => <option key={s} value={s}>{label(s)}</option>)}
              </select>)}
          {snapshot && <span className="mem-meta">{t('Private snapshot')} · {new Date(snapshot.profile.created * 1000).toLocaleString()}</span>}
          <button type="button" className="mem-btn" disabled={state === 'loading'}
            onClick={() => { if (!snapshot) setScope(null); setRevision(n => n + 1); }}>{t('Refresh')}</button>
        </div>
        {state === 'loading' && <p role="status" className="mem-meta">{t('Loading profile…')}</p>}
        {state === 'local' && <p role="status">{t('Open this profile on the worker machine.')}</p>}
        {state === 'error' && <p role="alert">{t('Could not open this profile. Rebuild it locally and refresh.')}</p>}
        {(state === 'error' || state === 'empty') && (
          <section className="mem-profile-setup">
            <h2>{t('Start with a local folder')}</h2>
            <p>{t('Choose which folders and memories to include. GitHub is optional. Run setup in your terminal, then refresh this tab.')}</p>
            <code>npx claude-mem deepwiki setup</code>
          </section>
        )}
        {snapshot && <ProfileContent snapshot={snapshot} />}
      </div>
    </main>
  );
}
