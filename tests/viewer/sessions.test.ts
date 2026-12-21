import { describe, it, expect } from 'bun:test';
import {
  deleteSession,
  describeSessionDeleteFailure,
  emptyCatalogJournal,
  mergeCatalogPage,
  removeSessionRows,
  sameSession,
  sessionDeletedTarget,
  sessionKey,
  sessionRefOf,
  sessionName,
  sessionNameText,
  SESSION_NAME_SOURCES,
  SESSION_NAME_SOURCE_WORDS,
  shortSessionId,
  matchesSessionSearch,
  SESSION_DELETE_STOPPED,
} from '../../src/ui/viewer/utils/sessions';
import {
  contextPreviewHash, correctedSettingsHash, logsHash, MEMORY_TABS, parseViewRoute, profileHash, routeHash, sessionHash, sessionsHash, settingsHash,
  tabHash, tabOfRoute, timelineHash, type ViewRoute,
} from '../../src/ui/viewer/utils/memory-route';
import { SETTINGS_SECTIONS } from '../../src/ui/viewer/utils/settings-form';
import { MEMORY_PROFILE_ADDRESS, MEMORY_SETTINGS_ADDRESS, MEMORY_PLACE, memoryFindAddress } from '../../src/ui/app-places';
import { translateViewerError } from '../../src/ui/i18n/errors';
import type { SessionCatalogEntry } from '../../src/ui/viewer/types';

const claudeRef = { platformSource: 'claude', contentSessionId: 'abc-123' };
const codexRef = { platformSource: 'codex', contentSessionId: 'abc-123' };

describe('session identity is (platform, content session id)', () => {
  it('keys and compares on both halves', () => {
    expect(sessionKey(claudeRef)).not.toBe(sessionKey(codexRef));
    expect(sameSession(claudeRef, { ...claudeRef })).toBe(true);
    expect(sameSession(claudeRef, codexRef)).toBe(false);
    expect(sameSession(claudeRef, null)).toBe(false);
  });

  it('reads the session off observations, prompts (content_session_id) and summaries (session_id)', () => {
    expect(sessionRefOf({ content_session_id: 'abc-123', platform_source: 'codex' })).toEqual(codexRef);
    expect(sessionRefOf({ session_id: 'abc-123', platform_source: 'claude' })).toEqual(claudeRef);
    expect(sessionRefOf({ content_session_id: 'abc-123' })).toEqual(claudeRef);
    expect(sessionRefOf({ platform_source: 'claude' })).toBeNull();
  });
});

describe('view routes (design pass Phase 11: every Memory page has its own address)', () => {
  it('round-trips a session through the hash, including characters that need encoding', () => {
    const odd = { platformSource: 'codex', contentSessionId: 'thread/42 #a' };
    expect(parseViewRoute(sessionHash(odd))).toEqual({ view: 'session', session: odd });
  });

  it('maps the list hash, the empty hash and anything else', () => {
    expect(parseViewRoute(sessionsHash())).toEqual({ view: 'sessions' });
    expect(parseViewRoute('')).toEqual({ view: 'timeline', find: null });
    expect(parseViewRoute('#')).toEqual({ view: 'timeline', find: null });
    expect(parseViewRoute('#/')).toEqual({ view: 'timeline', find: null });
    expect(parseViewRoute('#/something-else')).toEqual({ view: 'timeline', find: null });
  });

  it('falls back to the list for a malformed session hash', () => {
    expect(parseViewRoute('#/sessions/claude')).toEqual({ view: 'sessions' });
    expect(parseViewRoute('#/sessions/claude/%E0%A4%A')).toEqual({ view: 'sessions' });
  });

  it('reads the timeline\'s find words, settings on a category, the context preview and the logs', () => {
    expect(parseViewRoute(timelineHash('chroma sync'))).toEqual({ view: 'timeline', find: 'chroma sync' });
    expect(parseViewRoute('#/?find=%20%20')).toEqual({ view: 'timeline', find: null });
    expect(parseViewRoute('#/?find=focus+links')).toEqual({ view: 'timeline', find: 'focus links' });
    expect(timelineHash('  ')).toBe('#/');
    for (const section of SETTINGS_SECTIONS) expect(parseViewRoute(settingsHash(section))).toEqual({ view: 'settings', section });
    // Settings with no category, or one this version does not have, open the first category.
    expect(parseViewRoute(settingsHash())).toEqual({ view: 'settings', section: SETTINGS_SECTIONS[0] });
    expect(parseViewRoute('#/settings/no-such-category')).toEqual({ view: 'settings', section: SETTINGS_SECTIONS[0] });
    expect(parseViewRoute(contextPreviewHash())).toEqual({ view: 'context-preview' });
    expect(parseViewRoute(logsHash())).toEqual({ view: 'logs' });
  });

  it('puts right only the address of a settings category this version does not have', () => {
    for (const hash of ['#/settings/no-such-category', '#/settings/']) expect(correctedSettingsHash(hash)).toBe(settingsHash(SETTINGS_SECTIONS[0]));
    // A known category, settings with no category (My Work's link) and every other page read right as they are.
    for (const [old, group] of [
      ['loading', 'next-session'], ['display', 'next-session'], ['context', 'next-session'],
      ['provider', 'record-and-summarize'], ['fallbacks', 'record-and-summarize'], ['images', 'privacy'],
    ] as const) {
      expect(parseViewRoute(`#/settings/${old}`)).toEqual({ view: 'settings', section: group });
      expect(correctedSettingsHash(`#/settings/${old}`)).toBe(settingsHash(group));
    }
    for (const section of SETTINGS_SECTIONS) expect(correctedSettingsHash(settingsHash(section))).toBeNull();
    expect(correctedSettingsHash(settingsHash('record-and-summarize', 'CLAUDE_MEM_PROVIDER'))).toBeNull();
    // An older category keeps the field it names.
    expect(correctedSettingsHash('#/settings/provider?setting=CLAUDE_MEM_PROVIDER')).toBe(settingsHash('record-and-summarize', 'CLAUDE_MEM_PROVIDER'));
    for (const hash of [settingsHash(), timelineHash(), sessionsHash(), contextPreviewHash(), logsHash()]) expect(correctedSettingsHash(hash)).toBeNull();
  });

  it('allows only fixed profile sections in an address', () => {
    for (const name of ['Resume', 'Projects', 'Files', 'Decisions', 'History', 'Workflow', 'Evidence']) {
      const hash = '#/profile/' + name.toLowerCase();
      expect(profileHash(name)).toBe(hash);
      expect(parseViewRoute(hash)).toEqual({ view: 'profile', section: name });
      expect(tabOfRoute(parseViewRoute(hash))).toBe('profile');
      expect(routeHash(parseViewRoute(hash))).toBe(hash);
    }
    for (const other of ['private-file', 'Decisions?find=private', 'Resume/123', '%', 'Overview']) {
      expect(profileHash(other)).toBe('#/profile');
      expect(parseViewRoute('#/profile/' + other.toLowerCase())).toEqual({ view: 'profile' });
    }
  });

  it('preserves an explicitly selected profile on reload without including user data', () => {
    for (const scope of ['workspace', 'portfolio'] as const) {
      const base = '#/profile/' + scope;
      expect(routeHash({ view: 'profile', scope })).toBe(base);
      expect(parseViewRoute(base)).toEqual({ view: 'profile', scope });
      expect(profileHash('Resume', scope)).toBe(base + '/resume');
      expect(parseViewRoute(base + '/resume')).toEqual({ view: 'profile', section: 'Resume', scope });
      expect(routeHash(parseViewRoute(base + '/decisions'))).toBe(base + '/decisions');
      for (const input of ['resume/project', 'resume?project=private', 'portfolio', '%']) {
        expect(routeHash(parseViewRoute(base + '/' + input))).toBe(base);
      }
    }
    expect(routeHash(parseViewRoute('#/profile/unknown/resume'))).toBe('#/profile');
  });

  it('writes every route back to an address that reads as the same route', () => {
    const routes: ViewRoute[] = [
      { view: 'timeline', find: null }, { view: 'timeline', find: 'a/b & c' }, { view: 'sessions' }, { view: 'profile' },
      { view: 'session', session: { platformSource: 'codex', contentSessionId: 'x y' } },
      { view: 'settings', section: 'record-and-summarize', setting: 'CLAUDE_MEM_PROVIDER' },
      ...SETTINGS_SECTIONS.map(section => ({ view: 'settings', section }) as const), { view: 'context-preview' }, { view: 'logs' },
    ];
    for (const route of routes) expect(parseViewRoute(routeHash(route))).toEqual(route);
  });

  it('reads the addresses My Work links to (src/ui/app-places.ts)', () => {
    const hashOf = (address: string) => address.slice(address.indexOf('#'));
    expect(MEMORY_PROFILE_ADDRESS.startsWith(`${MEMORY_PLACE.address}#`)).toBe(true);
    expect(parseViewRoute(hashOf(MEMORY_PROFILE_ADDRESS))).toEqual({ view: 'profile' });
    expect(MEMORY_SETTINGS_ADDRESS.startsWith(`${MEMORY_PLACE.address}#`)).toBe(true);
    expect(parseViewRoute(hashOf(MEMORY_SETTINGS_ADDRESS))).toEqual({ view: 'settings', section: SETTINGS_SECTIONS[0] });
    expect(parseViewRoute(hashOf(memoryFindAddress('focus links')))).toEqual({ view: 'timeline', find: 'focus links' });
  });

  it('puts each tab\'s pages under it and no tab over settings, preview or logs', () => {
    for (const tab of MEMORY_TABS) expect(tabOfRoute(parseViewRoute(tabHash(tab)))).toBe(tab);
    expect(tabOfRoute({ view: 'session', session: claudeRef })).toBe('sessions');
    for (const hash of [settingsHash(), contextPreviewHash(), logsHash()]) expect(tabOfRoute(parseViewRoute(hash))).toBeNull();
  });
});

describe('session_deleted SSE events', () => {
  it('names the deleted session', () => {
    expect(sessionDeletedTarget({ type: 'session_deleted', platformSource: 'codex', contentSessionId: 'abc-123' })).toEqual(codexRef);
  });

  it('ignores other events and malformed payloads', () => {
    expect(sessionDeletedTarget({ type: 'item_deleted', itemType: 'observation', id: 1 })).toBeNull();
    expect(sessionDeletedTarget({ type: 'session_deleted', contentSessionId: 'abc-123' })).toBeNull();
    expect(sessionDeletedTarget({ type: 'session_deleted', platformSource: 'claude' })).toBeNull();
  });
});

describe('deleting a session from the viewer', () => {
  it('DELETEs the composite route with both halves encoded', async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method });
      return new Response('{"success":true}', { status: 200 });
    }) as typeof fetch;

    await deleteSession({ platformSource: 'codex', contentSessionId: 'thread/42' }, fetchImpl);

    expect(calls).toEqual([{ url: '/api/sessions/codex/thread%2F42', method: 'DELETE' }]);
  });

  it('explains each refusal', async () => {
    const refuse = (status: number) => (async () => new Response('{}', { status })) as typeof fetch;
    await expect(deleteSession(claudeRef, refuse(409))).rejects.toThrow('synced from another device');
    await expect(deleteSession(claudeRef, refuse(503))).rejects.toThrow('cloud sync is unavailable');
    await expect(deleteSession(claudeRef, refuse(404))).rejects.toThrow('already gone');
    await expect(deleteSession(claudeRef, (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch))
      .rejects.toThrow('worker could not be reached');
    expect(describeSessionDeleteFailure(500)).toBe('Not deleted: the worker answered HTTP 500.');
  });
});

describe('loaded page bookkeeping after a session delete', () => {
  it('drops only that session\'s rows and reports how far the page offset moves back', () => {
    const rows = [
      { id: 1, content_session_id: 'abc-123', platform_source: 'claude' },
      { id: 2, content_session_id: 'abc-123', platform_source: 'codex' },
      { id: 3, content_session_id: 'abc-123', platform_source: 'claude' },
      { id: 4, content_session_id: 'other', platform_source: 'claude' },
    ];
    const result = removeSessionRows(rows, claudeRef);
    expect(result.rows.map(row => row.id)).toEqual([2, 4]);
    expect(result.removedCount).toBe(2);
  });
});

describe('catalog pages merge with live changes made while they loaded', () => {
  const entry = (contentSessionId: string, overrides: Partial<SessionCatalogEntry> = {}): SessionCatalogEntry => ({
    content_session_id: contentSessionId,
    project: 'proj',
    platform_source: 'claude',
    custom_title: null,
    started_at_epoch: 1000,
    item_count: 1,
    ...overrides,
  });
  const ids = (entries: SessionCatalogEntry[]) => entries.map(e => e.content_session_id);

  it('a refresh keeps a session first seen live mid-request, preferring the page row when it has one', () => {
    const journal = emptyCatalogJournal();
    journal.added.push(entry('fresh'), entry('both', { custom_title: null, item_count: 1 }));
    const page = [entry('both', { custom_title: 'Titled', item_count: 7 }), entry('older')];

    const merged = mergeCatalogPage([entry('stale-list-row')], page, journal, 'replace');

    expect(ids(merged)).toEqual(['fresh', 'both', 'older']);
    expect(merged[1]).toMatchObject({ custom_title: 'Titled', item_count: 7 });
  });

  // A summary that arrives live while a page is in flight is newer than a page whose query may have run before the
  // summary was stored: its title wins over the page's (the row would otherwise go by a weaker name until the next fetch).
  it('a refresh keeps a title a live summary gave a loaded session while the page loaded', () => {
    const key = sessionKey({ platformSource: 'claude', contentSessionId: 'live' });
    const journal = emptyCatalogJournal();
    journal.touched.add(key);
    journal.retitled.set(key, 'The live summary');
    const current = [entry('live', { summary_title: 'The live summary', item_count: 5 })];
    const page = [entry('live', { summary_title: null, item_count: 4 }), entry('other', { summary_title: 'Other title' })];

    const merged = mergeCatalogPage(current, page, journal, 'replace');
    expect(merged.map(row => [row.content_session_id, row.summary_title, row.item_count]))
      .toEqual([['live', 'The live summary', 5], ['other', 'Other title', 1]]);
    // The page's own metadata still wins where nothing live changed it.
    const quiet = mergeCatalogPage(current, [entry('live', { summary_title: 'Older page title', custom_title: 'Set on purpose' })], emptyCatalogJournal(), 'replace');
    expect(quiet[0]).toMatchObject({ summary_title: 'Older page title', custom_title: 'Set on purpose' });
  });

  it('a refresh never restores a session deleted mid-request', () => {
    const journal = emptyCatalogJournal();
    journal.removed.add(sessionKey({ platformSource: 'claude', contentSessionId: 'doomed' }));

    expect(ids(mergeCatalogPage([], [entry('doomed'), entry('kept')], journal, 'replace'))).toEqual(['kept']);
  });

  it('an older page extends the list once per session and skips sessions deleted mid-request', () => {
    const journal = emptyCatalogJournal();
    journal.removed.add(sessionKey({ platformSource: 'claude', contentSessionId: 'gone' }));
    const current = [entry('a'), entry('b')];
    // The server list shifted while the page loaded, so it repeats 'b'.
    const page = [entry('b'), entry('gone'), entry('c'), entry('b', { platform_source: 'codex' })];

    expect(mergeCatalogPage(current, page, journal, 'append').map(e => `${e.platform_source}/${e.content_session_id}`))
      .toEqual(['claude/a', 'claude/b', 'claude/c', 'codex/b']);
  });
});

describe('what a session is called (one rule for the list and the session page)', () => {
  const entry = (fields: Partial<SessionCatalogEntry>): SessionCatalogEntry => ({
    content_session_id: '66055a58-9ed9-4251-9443-136ea61e2089', project: 'repo', platform_source: 'claude', custom_title: null,
    started_at_epoch: 1, item_count: 1, ...fields,
  });
  const id = '66055a58-9ed9-4251-9443-136ea61e2089';
  const name = (fields: Partial<SessionCatalogEntry>, loadedSummary?: string | null) => sessionName(id, entry(fields), loadedSummary);
  const t = (english: string) => `<${english}>`;

  // A title set on purpose wins; then the newest summary's request; then how the session opened; then its own record.
  it('names a session by its custom title, then its newest summary, then its first prompt, then "Session {id}"', () => {
    const all = { custom_title: 'Custom', summary_title: '  Ship the titles ', first_prompt: 'Fix the focus area links' };
    expect(name(all)).toEqual({ title: 'Custom', source: 'custom-title' });
    expect(name({ ...all, custom_title: '   ' })).toEqual({ title: 'Ship the titles', source: 'summary' });
    expect(name({ ...all, custom_title: null, summary_title: null })).toEqual({ title: 'Fix the focus area links', source: 'first-prompt' });
    expect(name({ summary_title: '  ', first_prompt: ' \n ' })).toEqual({ title: '66055a58', source: 'record' });
    expect(name({ summary_title: null, first_prompt: null })).toEqual({ title: '66055a58', source: 'record' });
    // A worker that sends titles but not first_prompt (17.0.2) still never says "No summary yet".
    expect(name({ summary_title: null })).toEqual({ title: '66055a58', source: 'record' });
    expect(sessionNameText(name({ summary_title: null }), t)).toBe('<Session {id}>'.replace('{id}', '66055a58'));
    expect(sessionNameText(name(all), t)).toBe('Custom');
  });

  it('keeps an older worker\'s name (custom title, else the project) when it sends no summary_title (G19)', () => {
    expect(name({})).toEqual({ title: 'repo', source: 'project' });
    // The list used `||` and the page `??`: an empty custom title read as the project on one and blank on the other.
    expect(name({ custom_title: '' })).toEqual({ title: 'repo', source: 'project' });
    expect(name({ custom_title: 'Custom' })).toEqual({ title: 'Custom', source: 'custom-title' });
    // A row with first_prompt and no summary_title field (an older worker): the first prompt still comes before the project.
    expect(name({ first_prompt: 'Opening ask' })).toEqual({ title: 'Opening ask', source: 'first-prompt' });
  });

  it('lets the session page use its newest loaded summary where there is no custom title, with or without a catalog row', () => {
    expect(name({ custom_title: 'Custom' }, 'Loaded summary')).toEqual({ title: 'Custom', source: 'custom-title' });
    expect(name({}, 'Loaded summary')).toEqual({ title: 'Loaded summary', source: 'summary' });
    expect(name({ summary_title: 'Catalog title' }, 'Loaded summary')).toEqual({ title: 'Catalog title', source: 'summary' });
    expect(name({ summary_title: null, first_prompt: 'Opening ask' }, 'Loaded summary')).toEqual({ title: 'Loaded summary', source: 'summary' });
    expect(sessionName(id, null, ' Loaded summary ')).toEqual({ title: 'Loaded summary', source: 'summary' });
    expect(sessionName(id, undefined, null)).toEqual({ title: '66055a58', source: 'record' });
    expect(sessionName('saved-0', null)).toEqual({ title: 'saved-0', source: 'record' });
  });

  it('words every source, each differently, and never as "No summary yet"', () => {
    const words = SESSION_NAME_SOURCES.map(source => SESSION_NAME_SOURCE_WORDS[source](english => english));
    expect(words.every(word => word.trim().length > 0)).toBe(true);
    expect(new Set(words).size).toBe(SESSION_NAME_SOURCES.length);
    expect(words).not.toContain('No summary yet');
    // The app records the session's first prompt, not who typed it (an agent's instructions can be it), so it is never "Your prompt".
    expect(SESSION_NAME_SOURCE_WORDS['first-prompt'](english => english)).toBe('First prompt');
    // Each source the rule can return is in the one list, so a screen that words it has words for it.
    const returned = new Set([name({ custom_title: 'a' }), name({ summary_title: 'a' }), name({ summary_title: null, first_prompt: 'a' }),
      name({}), name({ summary_title: null })].map(result => result.source));
    expect([...returned].sort()).toEqual([...SESSION_NAME_SOURCES].sort());
  });

  it('chips the first eight characters of an id and keeps short ids whole', () => {
    expect(shortSessionId('66055a58-9ed9-4251-9443-136ea61e2089')).toBe('66055a58');
    expect(shortSessionId('saved-0')).toBe('saved-0');
  });

  it('finds a session by every word of the query across title, first prompt, project, tool and id', () => {
    const row = entry({ summary_title: 'Ship the session titles', first_prompt: 'Calibrate the zebra telescope', project: 'acme/repo', content_session_id: '66055a58-9ed9' });
    expect(matchesSessionSearch(row, 'zebra telescope')).toBe(true);
    expect(matchesSessionSearch(row, 'SHIP titles')).toBe(true);
    expect(matchesSessionSearch(row, 'acme 66055a58')).toBe(true);
    expect(matchesSessionSearch(row, 'claude')).toBe(true);
    expect(matchesSessionSearch(row, 'ship missing')).toBe(false);
    const accented = entry({ project: 'Cafe\u0301', summary_title: 'Résumé' });
    expect(matchesSessionSearch(accented, 'CAFÉ re\u0301sume\u0301')).toBe(true);
    expect(matchesSessionSearch(accented, 'resume')).toBe(false);
    expect(matchesSessionSearch(row, '   ')).toBe(true);
  });
});

describe('stopping a session delete', () => {
  it('says the outcome is unknown when the reader stops waiting or the worker does not answer in time', async () => {
    const hang = ((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })) as typeof fetch;
    const stop = new AbortController();
    const stopped = deleteSession(claudeRef, hang, { signal: stop.signal });
    stop.abort();
    await expect(stopped).rejects.toThrow(SESSION_DELETE_STOPPED);
    await expect(deleteSession(claudeRef, hang, { timeoutMs: 20 })).rejects.toThrow(
      'No answer from the worker in 0.02 seconds, so the viewer stopped waiting. If the delete finishes anyway, this session leaves the list.');
    const t = (english: string) => `<${english}>`;
    expect(translateViewerError(SESSION_DELETE_STOPPED, t)).toBe(`<${SESSION_DELETE_STOPPED}>`);
    expect(translateViewerError('No answer from the worker in 10 seconds, so the viewer stopped waiting. If the delete finishes anyway, this session leaves the list.', t))
      .toBe('<No answer from the worker in {seconds} seconds, so the viewer stopped waiting. If the delete finishes anyway, this session leaves the list.>'.replace('{seconds}', '10'));
  });
});
