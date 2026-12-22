import React, { useEffect, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { mountProfile } from '../../../../lab/repo/profile-view.js';
import { PROFILE_PREFERENCES } from '../../../shared/profile-preferences.js';
import { useI18n } from '../../i18n';
import { parseViewRoute, profileHash, type ProfileScope as Scope } from '../utils/memory-route';

type Progress = {
  phase: 'discovering' | 'indexing' | 'ready';
  projects: number;
  files: number;
  errors: number;
  updated: number;
  asOf?: number;
  recent: boolean;
  watch: boolean;
  mode: 'local' | 'preview' | 'paths' | 'continuity';
};
type Snapshot = {
  progress?: Progress;
  scope: Scope;
  available: Scope[];
  revision?: string;
  canPreview?: boolean;
  profile: { created: number; asOf: number; projects: unknown[]; localOnly: boolean };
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
type Focus = { preference: number } | { checkouts: readonly string[] };
type ProfileLink = { current: Focus | null };

function ProfileContent({ snapshot, scope, link, focus }: {
  snapshot: Snapshot; scope?: Scope; link: ProfileLink; focus?: Focus;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const { t } = useI18n();
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const root = node.shadowRoot || node.attachShadow({ mode: 'open' });
    try {
      let revision = snapshot.revision;
      const save = async (edit: { choices: object } | { record: object }) => {
        const response = await fetch('/api/memory/profile/preferences?scope=' + snapshot.scope, {
          method: 'POST', cache: 'no-store', redirect: 'error',
          headers: { 'Content-Type': 'application/json', 'X-Claude-Mem-Profile': '1' },
          body: JSON.stringify({ revision, ...edit }),
        });
        if (!response.ok) throw new Error('Could not save');
        const result = await response.json();
        if (typeof result?.revision !== 'string' || !result.reviews) throw new Error('Invalid review');
        revision = result.revision;
        return result;
      };
      const preview = async (project: number, prompt: string, signal: AbortSignal) => {
        const response = await fetch('/api/memory/profile/preview?scope=workspace', {
          method: 'POST', cache: 'no-store', redirect: 'error', signal,
          headers: { 'Content-Type': 'application/json', 'X-Claude-Mem-Profile': '1' },
          body: JSON.stringify({ revision, project, prompt }),
        });
        if (!response.ok) throw new Error('Preview unavailable');
        const { packet } = await response.json();
        if (typeof packet !== 'string' || packet.length > 800) throw new Error('Invalid preview');
        return packet;
      };
      const saveDecision = async (input: {
        project: number;
        path: string;
        approach: string;
        reason: string;
        evidence: string;
        share: boolean;
      }) => {
        const response = await fetch('/api/memory/profile/decision?scope=workspace', {
          method: 'POST', cache: 'no-store', redirect: 'error',
          headers: { 'Content-Type': 'application/json', 'X-Claude-Mem-Profile': '1' },
          body: JSON.stringify({ revision, ...input }),
        });
        if (!response.ok) {
          const err = await response.json().catch(() => null);
          const code = typeof err?.code === 'string' ? err.code : 'decision_unavailable';
          throw Object.assign(new Error(code), { code });
        }
        const result = await response.json();
        if (!Number.isSafeInteger(result?.id) || result.id <= 0 || !Array.isArray(result?.lessons)) {
          throw new Error('Invalid decision response');
        }
        return result as {
          id: number;
          lessons: Array<{
            id: number;
            path: string;
            kind: 'decision' | 'success' | 'failure';
            approach: string;
            reason: string;
            evidence: string;
            share: boolean;
            status: 'current' | 'changed' | 'removed' | 'superseded';
            at?: number;
          }>;
        };
      };
      const canRuntime = snapshot.canPreview === true && Boolean(revision)
        && snapshot.scope === 'workspace' && snapshot.profile.localOnly === true;
      return mountProfile(root, snapshot.profile, {
        integrated: true,
        delivery: snapshot.progress?.mode,
        preview: canRuntime ? preview : undefined,
        saveDecision: canRuntime ? saveDecision : undefined,
        navigation: {
          reviewWorkspace: snapshot.scope === 'portfolio' && snapshot.available.includes('workspace')
            ? (name: string) => {
                const index = PROFILE_PREFERENCES.indexOf(name);
                if (index < 0) return;
                link.current = { preference: index };
                window.location.hash = profileHash('Overview', 'workspace');
              } : undefined,
          findCheckout: snapshot.scope === 'portfolio' && snapshot.available.includes('workspace')
            ? (refs: string[]) => {
                if (!refs.length || refs.length > 128 || !refs.every(v => /^[a-f0-9]{32}$/.test(v))) return;
                link.current = { checkouts: refs.slice() };
                window.location.hash = profileHash('Resume', 'workspace');
              } : undefined,
          focusPreference: scope === 'workspace' && focus && 'preference' in focus
            ? PROFILE_PREFERENCES[focus.preference] : undefined,
          checkoutRefs: scope === 'workspace' && focus && 'checkouts' in focus
            ? focus.checkouts : undefined,
          current() {
            const route = parseViewRoute(window.location.hash);
            return route.view === 'profile' ? route.section ?? 'Overview' : null;
          },
          select(name) {
            const hash = profileHash(name, scope);
            if (hash !== window.location.hash) window.location.hash = hash;
          },
        },
        scrollToTop: () => node.closest('main')?.scrollTo(0, 0),
        sanitize: profileSanitizer(),
        savePreferences: revision ? async choices => (await save({ choices })).reviews : undefined,
        saveRecord: revision ? async record => (await save({ record })).recordChoices : undefined,
      });
    } catch {
      root.replaceChildren();
      setFailed(true);
    }
  }, [snapshot, scope, link, focus]);
  return failed ? <p role="alert">{t('Could not open this profile. Rebuild it locally and refresh.')}</p>
    : <div ref={host} className="mem-profile-content" />;
}

function IndexProgress({ progress, profile }: { progress: Progress; profile?: Snapshot['profile'] }) {
  const { t } = useI18n();
  const scanning = progress.phase !== 'ready' && progress.recent;
  const newer = profile && (progress.asOf
    ? progress.asOf > profile.asOf
    : progress.updated > profile.created);
  const title = !scanning ? t('Last scan')
    : progress.phase === 'discovering' ? t('Discovering repositories…') : t('Indexing repositories…');
  const mode = progress.mode === 'preview' ? t('Local preview only. Automatic recall is off.')
    : progress.mode === 'local' ? t('Local profile only')
    : progress.mode === 'continuity' ? t('Continuity enabled') : t('Repository recall enabled');
  return (
    <section className="mem-profile-progress" role="status">
      <div className="mem-meta">
        <strong>{title}</strong>
        <span>{t('Projects')} {progress.projects.toLocaleString()}</span>
        <span>{t('Files')} {progress.files.toLocaleString()}</span>
        {progress.errors > 0 && <span>{t('Scan errors')} {progress.errors.toLocaleString()}</span>}
      </div>
      <div className="mem-meta">
        <span>{mode}</span>
        {progress.watch && <span>{t('Automatic updates enabled')}</span>}
        {newer && <b>{t('Refresh to view newer results.')}</b>}
      </div>
      {scanning && <progress aria-label={title} />}
      {(!profile || progress.errors > 0) && <code>npx claude-mem deepwiki status</code>}
    </section>
  );
}

type ProfileProps = { header: React.ReactNode; scope?: Scope };

export function PersonalProfile(props: ProfileProps) {
  // Carry only a setting position or opaque checkout references for one
  // deliberate navigation. Remount all drafts and request handlers.
  const link = useRef<Focus | null>(null);
  return <ScopedProfile key={props.scope} {...props} link={link} />;
}

function ScopedProfile({ header, scope, link }: ProfileProps & { link: ProfileLink }) {
  const { t } = useI18n();
  const [focus] = useState(() => scope === 'workspace' ? link.current ?? undefined : undefined);
  useEffect(() => { link.current = null; }, [link]);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<State>('loading');
  const [progress, setProgress] = useState<Progress>();

  useEffect(() => {
    const controller = new AbortController();
    const path = '/api/memory/profile' + (scope ? '?scope=' + scope : '');
    setState('loading');
    setProgress(undefined);
    void (async () => {
      const response = await fetch(path, {
        signal: controller.signal, cache: 'no-store', redirect: 'error',
        headers: { 'X-Claude-Mem-Profile': '1' },
      });
      if (controller.signal.aborted) return;
      if (response.status === 403) return setState('local');
      if (response.status === 404) {
        const empty = await response.json().catch(() => null);
        if (!controller.signal.aborted) {
          setProgress(empty?.progress);
          setState('empty');
        }
        return;
      }
      if (!response.ok) return setState('error');
      const data = await response.json() as Snapshot;
      if (controller.signal.aborted) return;
      if (!Array.isArray(data.available) || !Array.isArray(data.profile?.projects)
        || !Number.isFinite(data.profile.created)
        || (scope && data.scope !== scope)
        || (data.scope !== 'workspace' && data.scope !== 'portfolio')) return setState('error');
      setProgress(data.progress);
      setState(data);
    })().catch(() => { if (!controller.signal.aborted) setState('error'); });
    return () => controller.abort();
  }, [scope, revision]);

  const snapshot = typeof state === 'object' ? state : undefined;
  // Load the first usable snapshot automatically. While watching, only poll
  // the counters so a background publication never replaces a draft review.
  useEffect(() => {
    if (!progress) return;
    const scanning = progress.recent && progress.phase !== 'ready';
    if (!scanning && !(progress.watch && snapshot?.scope === 'workspace')) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      if (document.hidden) {
        setProgress({ ...progress });
        return;
      }
      try {
        const response = await fetch('/api/memory/profile?status=1', {
          signal: controller.signal, cache: 'no-store', redirect: 'error',
          headers: { 'X-Claude-Mem-Profile': '1' },
        });
        if (!response.ok) throw new Error('Profile status unavailable');
        const next: Progress | undefined = (await response.json()).progress;
        if (controller.signal.aborted) return;
        if (!next || (!snapshot && (next.updated || next.phase === 'ready'))) {
          setRevision(n => n + 1);
        } else {
          setProgress(next);
        }
      } catch {
        if (!controller.signal.aborted) setProgress({ ...progress, recent: false });
      }
    }, scanning ? 5000 : 60_000);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [progress, snapshot]);

  const label = (s: Scope) => s === 'workspace' ? t('Local workspace') : t('Repository portfolio');
  return (
    <main className="mem-scroll" aria-label={t('Profile')}>
      <div className="mem-page mem-profile">
        {header}
        <div className="mem-toolbar">
          {snapshot && (snapshot.available.length === 1
            ? <b>{label(snapshot.scope)}</b>
            : <select className="mem-btn" aria-label={t('Profile')} value={snapshot.scope}
                onChange={event => {
                  const route = parseViewRoute(window.location.hash);
                  if (route.view === 'profile') {
                    window.location.hash = profileHash(route.section, event.currentTarget.value as Scope);
                  }
                }}>
                {snapshot.available.map(s => <option key={s} value={s}>{label(s)}</option>)}
              </select>)}
          {snapshot && <span className="mem-meta">{t('Private snapshot')} · {new Date(snapshot.profile.created * 1000).toLocaleString()}</span>}
          {scope && (state === 'empty' || state === 'error') && (
            <><b>{label(scope)}</b><a className="mem-btn" href={profileHash()}>{t('Profile')}</a></>
          )}
          <button type="button" className="mem-btn" disabled={state === 'loading'}
            onClick={() => setRevision(n => n + 1)}>{t('Refresh')}</button>
        </div>
        {state === 'loading' && <p role="status" className="mem-meta">{t('Loading profile…')}</p>}
        {state === 'local' && <p role="status">{t('Open this profile on the worker machine.')}</p>}
        {state === 'error' && <p role="alert">{t('Could not open this profile. Rebuild it locally and refresh.')}</p>}
        {progress && <IndexProgress progress={progress} profile={snapshot?.profile} />}
        {(state === 'error' || (state === 'empty' && !progress)) && (
          <section className="mem-profile-setup">
            <h2>{t('Start with a local folder')}</h2>
            <p>{t('Choose which folders and memories to include. GitHub is optional. Run setup in your terminal, then refresh this tab.')}</p>
            <code>npx claude-mem deepwiki setup</code>
          </section>
        )}
        {snapshot && <ProfileContent snapshot={snapshot} scope={scope} link={link}
          focus={revision === 0 ? focus : undefined} />}
      </div>
    </main>
  );
}
