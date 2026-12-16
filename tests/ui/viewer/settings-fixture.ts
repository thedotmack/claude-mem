import {
  compileBrowserFixture, connectToPage, launchChrome, readViewerTemplateStyles,
  scriptResponse, withTimeout, type OwnedChrome,
} from '../../helpers/chrome-devtools';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager';
import { SETTING_KEYS, SETTINGS_SCHEMA } from '../../../src/shared/settings-schema';
import { settingsHash } from '../../../src/ui/viewer/utils/memory-route';
import type { MeaningSearchStatus } from '../../../src/ui/meaning-search-state';

/** Where every settings fixture opens: the settings page on its first category, as the bar's "…" > Settings does. */
export const SETTINGS_START_HASH = settingsHash('next-session');

/**
 * The settings and preview pages wired as App wires them: useSettings, the draft held above both pages
 * (useSettingsDraft, called before the page's own hashchange listener as in App), Memory's bar with its "…" menu going
 * through the draft's requestLeave, and a page switch on the address. Any other address draws `#left-settings` with the
 * view's name, so a test can see that the settings were left. A star count read this minute is kept, so opening the
 * menu never asks GitHub.
 */
export function compileSettingsFixture(script = "fetch('/ready');"): string {
  return compileBrowserFixture(`
    import React, { useEffect, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { Header } from './src/ui/viewer/components/Header';
    import { starCountStorageKey } from './src/ui/viewer/hooks/useGitHubStars';
    import { SettingsPage } from './src/ui/viewer/components/ContextSettingsModal';
    import { ContextPreviewPage } from './src/ui/viewer/components/ContextPreviewPage';
    import { useSettings } from './src/ui/viewer/hooks/useSettings';
    import { useSettingsDraft } from './src/ui/viewer/hooks/useSettingsDraft';
    import { parseViewRoute } from './src/ui/viewer/utils/memory-route';
    window.timelineProjects = [];
    // The pages ask in the page; the browser's own confirm box must never open.
    window.confirm = () => { throw new Error('window.confirm was called'); };
    localStorage.setItem(starCountStorageKey('thedotmack', 'claude-mem'), JSON.stringify({ count: 1, readAt: Date.now() }));
    function Page({ route, state, draft }) {
      if (route.view === 'settings') {
        return <SettingsPage route={route} settings={state.settings} isLoaded={state.isLoaded} loadError={state.loadError}
          metadata={state.metadata} metadataLoadError={state.metadataLoadError} isMetadataRefreshing={state.isMetadataRefreshing} onRetryLoad={state.reload} onSave={state.saveSettings} isSaving={state.isSaving} saveStatus={state.saveStatus} draft={draft} onThemeChange={() => {}} />;
      }
      if (route.view === 'context-preview') {
        return <ContextPreviewPage settings={state.settings} draft={draft} onShowInTimeline={project => window.timelineProjects.push(project)} />;
      }
      return <p id="left-settings">{route.view}</p>;
    }
    function Fixture() {
      const state = useSettings();
      const [route, setRoute] = useState(() => parseViewRoute(window.location.hash));
      const draft = useSettingsDraft(state, route);
      useEffect(() => {
        const onHashChange = () => setRoute(parseViewRoute(window.location.hash));
        window.addEventListener('hashchange', onHashChange);
        return () => window.removeEventListener('hashchange', onHashChange);
      }, []);
      return (
        <>
          <Header isProcessing={false} themePreference="system" onThemeChange={() => {}} onNavigate={draft.requestLeave} />
          <Page route={route} state={state} draft={draft} />
        </>
      );
    }
    createRoot(document.getElementById('root')).render(<Fixture />);
    ${script}
  `);
}

/** In-page expression: choose the settings category named `name` in the desktop column (one category shows at a time). */
export const showSection = (name: string) =>
  `[...document.querySelectorAll('.settings-categories a')].find(link => link.firstElementChild?.textContent === ${JSON.stringify(name)}).click()`;

export function settingsFixtureHtml(): string {
  return '<style>' + readViewerTemplateStyles() + '</style><div id="root"></div><script src="/fixture.js"></script>';
}

/**
 * GET /api/settings/metadata as the worker answers it for these saved settings. The settings fields stay disabled until
 * it loads, so any page test that opens Memory settings serves it.
 */
export function settingsMetadataResponse(settings: object | (() => Response | Promise<Response>) = {}): Response {
  const defaults = SettingsDefaultsManager.getAllDefaults();
  const configured = (key: string) => typeof settings !== 'function' && Boolean(Object.getOwnPropertyDescriptor(settings, key)?.value);
  return Response.json({
    defaults: Object.fromEntries(SETTING_KEYS.filter(key => !SETTINGS_SCHEMA[key].secret).map(key => [key, defaults[key]])),
    envOverriddenKeys: [],
    fileOnlyKeys: SETTING_KEYS.filter(key => SETTINGS_SCHEMA[key].fileOnly),
    restartRequiredKeys: SETTING_KEYS.filter(key => SETTINGS_SCHEMA[key].restart),
    restartPendingKeys: [],
    configuredSecretKeys: SETTING_KEYS.filter(key => SETTINGS_SCHEMA[key].secret && configured(key)),
    clearableSecretKeys: SETTING_KEYS.filter(key => SETTINGS_SCHEMA[key].secret && !SETTINGS_SCHEMA[key].fileOnly && configured(key)),
    remainingSecretKeys: [],
  });
}

export function serveSettingsFixture(options: {
  settings: object | (() => Response | Promise<Response>);
  post: (request: Request) => Response | Promise<Response>;
  script?: string;
  route?: (request: Request) => Response | undefined | Promise<Response | undefined>;
  /** GET /api/projects; empty by default, so the preview has no project. */
  projects?: { projects: string[]; sources: string[]; projectsBySource: Record<string, string[]> };
}) {
  const defaults = SettingsDefaultsManager.getAllDefaults();
  const bundle = compileSettingsFixture(options.script);
  const html = settingsFixtureHtml();
  let markReady!: () => void;
  const ready = new Promise<void>(resolve => { markReady = resolve; });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/fixture.js') return scriptResponse(bundle);
    if (path === '/ready') { markReady(); return new Response('ready'); }
    if (path === '/api/settings' && request.method === 'POST') return options.post(request);
    if (path === '/api/settings') return typeof options.settings === 'function'
      ? options.settings() : Response.json({ ...defaults, ...options.settings });
    if (path === '/api/projects') return Response.json(options.projects ?? { projects: [], sources: [], projectsBySource: {} });
    const response = await options.route?.(request);
    if (response) return response;
    if (path === '/api/settings/metadata') return settingsMetadataResponse(options.settings);
    if (path === '/api/search/status') return Response.json({ state: 'off', model: null, indexed: 0, total: 0 } satisfies MeaningSearchStatus);
    return new Response(html, { headers: { 'Content-Type': 'text/html' } });
  } });
  return { server, ready };
}

/** Opens the fixture server at `url` on the settings page (SETTINGS_START_HASH). */
export async function launchSettingsFixture(url: string, ready: Promise<void>, profilePrefix: string, extraFlags?: string[]) {
  const chrome = launchChrome(url + SETTINGS_START_HASH, { profilePrefix, extraFlags, remoteDebugging: true });
  try {
    await withTimeout(ready, 30000, 'Owned browser did not become ready');
    return chrome;
  } catch (error) { await chrome.close(); throw error; }
}

export async function connectLoadedSettings(chrome: OwnedChrome, url: string, timeoutMs = 10000) {
  const page = await connectToPage(chrome, url + SETTINGS_START_HASH);
  try {
    const deadline = Date.now() + timeoutMs;
    // The settings fieldset stays disabled until both settings and metadata have loaded.
    while (!await page.evaluate('!!document.querySelector("fieldset.settings-fields:not(:disabled)")')) {
      if (Date.now() > deadline) throw new Error('Settings did not load');
      await Bun.sleep(10);
    }
    return page;
  } catch (error) { page.close(); throw error; }
}

/** Own the server as soon as it is created, even if Chrome or CDP fails. */
export async function withSettingsFixture(
  { server, ready }: ReturnType<typeof serveSettingsFixture>,
  profilePrefix: string,
  run: (page: Awaited<ReturnType<typeof connectToPage>>) => Promise<void>,
  {
    launch = launchSettingsFixture,
    connect = (chrome: OwnedChrome, url: string) => connectToPage(chrome, url + SETTINGS_START_HASH),
  } = {},
): Promise<void> {
  let chrome: OwnedChrome | undefined;
  let page: Awaited<ReturnType<typeof connectToPage>> | undefined;
  try {
    chrome = await launch(server.url.href, ready, profilePrefix);
    page = await connect(chrome, server.url.href);
    await run(page);
  } finally {
    try {
      page?.close();
    } finally {
      try {
        await chrome?.close();
      } finally {
        server.stop(true);
      }
    }
  }
}
