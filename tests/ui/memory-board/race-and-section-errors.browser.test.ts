import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, launchChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chromium for the memory board.');

(chromeExecutablePath ? it : it.skip)('keeps user filters over a late tool result, isolates section errors, and scopes load-more state per tab', async () => {
  const board = compileBrowserFixture(`
    import { App } from '@modelcontextprotocol/ext-apps/app-with-deps';
    const baseDashboard = (overrides = {}) => ({
      worker: { online: true, port: 37777, provider: 'claude', version: '18.4.0' },
      stats: { observations: 2, summaries: 2, sessions: 0, dbSizeBytes: 2048, backupConfigured: true },
      errors: {},
      projects: ['api'],
      observations: [],
      summaries: [],
      sessions: [],
      pagination: {
        observationsHasMore: false,
        observationsNextCursor: null,
        observationsNextOffset: 0,
        summariesHasMore: false,
        summariesNextCursor: null,
        summariesNextOffset: 0,
        sessionsHasMore: false,
        sessionsNextOffset: 0,
      },
      ...overrides,
    });
    const settle = () => new Promise(resolve => setTimeout(resolve));
    window.calls = [];
    App.prototype.connect = async function () { window.board = this; };
    App.prototype.getHostContext = () => ({ locale: 'en-US' });
    App.prototype.callServerTool = ({ name, arguments: args }) => new Promise(resolve => {
      window.calls.push({ name, args, resolve });
    });
    require('./src/ui/memory-board/app');

    window.runScenario = async () => {
      await settle();
      // 1. User filters before a late initial ontoolresult arrives.
      const searchInput = document.getElementById('search-input');
      searchInput.value = 'auth';
      searchInput.dispatchEvent(new Event('input'));
      document.querySelector('[data-action=run-search]').click();
      await settle();

      const filteredCall = window.calls[window.calls.length - 1];
      filteredCall.resolve({
        structuredContent: baseDashboard({
          observations: [{ id: 10, project: 'api', type: 'bugfix', title: 'Auth fix', subtitle: '', narrative: '', facts: [], factsOmittedCount: 0, concepts: [] }],
          summaries: [{ id: 20, project: 'api', request: 'Auth summary', investigated: '', learned: '', completed: '', nextSteps: '', notes: '' }],
          pagination: {
            observationsHasMore: true,
            observationsNextCursor: 'obs-p2',
            observationsNextOffset: 1,
            summariesHasMore: true,
            summariesNextCursor: 'sum-p2',
            summariesNextOffset: 1,
            sessionsHasMore: false,
            sessionsNextOffset: 0,
          },
        }),
      });
      await settle();

      // Late unfiltered ontoolresult from open_memory_board must not replace the filtered results.
      window.board.ontoolresult({
        structuredContent: baseDashboard({
          observations: [{ id: 1, project: 'api', type: 'discovery', title: 'Stale initial memory', subtitle: '', narrative: '', facts: [], factsOmittedCount: 0, concepts: [] }],
        }),
      });
      await settle();
      const afterLateToolResult = document.querySelector('.mem-title')?.textContent;

      // 2. Load-more started on Memories must not disable Summaries' load-more or leak errors onto Summaries.
      document.querySelector('[data-action=load-more]').click();
      await settle();
      const obsLoadMoreCall = window.calls[window.calls.length - 1];
      document.querySelector('[data-tab=summaries]').click();
      const summariesLoadMoreDisabledWhileObsLoads = document.querySelector('[data-action=load-more]')?.disabled;
      obsLoadMoreCall.resolve({
        structuredContent: { section: 'observations', observations: [], hasMore: true, nextCursor: 'obs-p2', nextOffset: 1, error: 'obs page failed' },
      });
      await settle();
      const summariesErrorAfterObsFail = document.querySelector('.load-more-error')?.textContent ?? null;
      document.querySelector('[data-tab=observations]').click();
      const obsErrorWhenReturning = document.querySelector('.load-more-error')?.textContent ?? null;

      // 3. Section-scoped errors under obsType + query keep the healthy tab visible.
      const typeSel = document.getElementById('type-select');
      typeSel.value = 'bugfix';
      typeSel.dispatchEvent(new Event('change'));
      await settle();
      const typedSearchCall = window.calls[window.calls.length - 1];
      typedSearchCall.resolve({
        structuredContent: baseDashboard({
          errors: { observations: 'observations search failed' },
          summaries: [{ id: 21, project: 'api', request: 'Healthy summary under obs error', investigated: '', learned: '', completed: '', nextSteps: '', notes: '' }],
        }),
      });
      await settle();
      const obsTabError = document.querySelector('.error-box .err-text')?.textContent ?? null;
      document.querySelector('[data-tab=summaries]').click();
      const summariesTabError = document.querySelector('.error-box .err-text')?.textContent ?? null;
      const summariesTabContent = document.querySelector('.sum-row')?.textContent ?? null;

      return {
        afterLateToolResult,
        summariesLoadMoreDisabledWhileObsLoads,
        summariesErrorAfterObsFail,
        obsErrorWhenReturning,
        obsTabError,
        summariesTabError,
        summariesTabContent,
      };
    };
  `);

  const chrome = launchChrome('about:blank', { remoteDebugging: true });
  try {
    const page = await connectToPage(chrome, 'about:blank');
    try {
      await page.evaluate(`document.body.innerHTML = '<div id="app"></div>'; ${board}`);
      expect(await page.evaluate('window.runScenario()')).toEqual({
        afterLateToolResult: 'Auth fix',
        summariesLoadMoreDisabledWhileObsLoads: false,
        summariesErrorAfterObsFail: null,
        obsErrorWhenReturning: 'Failed to load more: obs page failed',
        obsTabError: 'observations search failed',
        summariesTabError: null,
        summariesTabContent: 'Request: Healthy summary under obs error',
      });
    } finally { page.close(); }
  } finally { await chrome.close(); }
}, 30_000);

(chromeExecutablePath ? it : it.skip)('a search or project with no summaries or sessions says nothing matched, not that none exist', async () => {
  const board = compileBrowserFixture(`
    import { App } from '@modelcontextprotocol/ext-apps/app-with-deps';
    App.prototype.connect = async function () { window.board = this; };
    App.prototype.getHostContext = () => undefined;
    App.prototype.callServerTool = async () => ({ structuredContent: {
      worker: { online: true, port: 1 }, stats: { summaries: 40, sessions: 50 }, errors: {}, projects: ['api'],
      observations: [], summaries: [], sessions: [], pagination: {},
    } });
    require('./src/ui/memory-board/app');
    window.emptyWords = async filters => {
      await new Promise(resolve => setTimeout(resolve));
      window.board.ontoolinput({ arguments: filters });
      await new Promise(resolve => setTimeout(resolve));
      return ['summaries', 'sessions'].map(tab => {
        document.querySelector('[data-tab=' + tab + ']').click();
        return document.querySelector('.empty-box h3').textContent;
      });
    };
  `);
  const chrome = launchChrome('about:blank', { remoteDebugging: true });
  try {
    const page = await connectToPage(chrome, 'about:blank');
    try {
      await page.evaluate(`document.body.innerHTML = '<div id="app"></div>'; ${board}`);
      expect(await page.evaluate(`window.emptyWords({ obsType: 'bugfix' })`)).toEqual(['No session summaries yet', 'No recorded sessions yet']);
      expect(await page.evaluate(`window.emptyWords({ query: 'zebra' })`)).toEqual(['No matching memories found', 'No matching memories found']);
    } finally { page.close(); }
  } finally { await chrome.close(); }
}, 30_000);
