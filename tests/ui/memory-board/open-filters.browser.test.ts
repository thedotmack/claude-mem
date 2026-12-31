import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, launchChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chromium for the memory board.');

(chromeExecutablePath ? it : it.skip)('a board opened with a search keeps its results when the first unfiltered read answers last', async () => {
  const board = compileBrowserFixture(`
    import { App } from '@modelcontextprotocol/ext-apps/app-with-deps';
    const dashboard = title => ({
      worker: { online: true, port: 1 }, stats: {}, errors: {}, projects: ['api'], summaries: [], sessions: [],
      pagination: {}, observations: [{ id: 1, type: 'bugfix', title, facts: [], factsOmittedCount: 0, concepts: [] }],
    });
    const shown = () => document.querySelector('.mem-title')?.textContent;
    const settle = () => new Promise(resolve => setTimeout(resolve));
    window.reads = [];
    App.prototype.connect = async function () { window.board = this; };
    App.prototype.getHostContext = () => undefined;
    App.prototype.callServerTool = ({ arguments: filters }) => new Promise(resolve => window.reads.push({
      query: filters.query,
      answer: () => resolve({ structuredContent: dashboard(filters.query ? 'Login fix' : 'Newest memory') }),
    }));
    // After the stubs: loading the board connects it.
    require('./src/ui/memory-board/app');
    window.open = async () => {
      await settle();
      // The order of the MCP Apps protocol: the view is initialized, then its tool input and result arrive.
      window.board.ontoolinput({ arguments: { query: 'login', project: 'api' } });
      window.board.ontoolresult({ structuredContent: dashboard('Login fix') });
      const opened = shown();
      for (const read of [...window.reads].reverse()) { read.answer(); await settle(); }
      return { opened, search: document.getElementById('search-input').value, settled: shown(), reads: window.reads.map(read => read.query) };
    };
  `);
  const chrome = launchChrome('about:blank', { remoteDebugging: true });
  try {
    const page = await connectToPage(chrome, 'about:blank');
    try {
      await page.evaluate(`document.body.innerHTML = '<div id="app"></div>'; ${board}`);
      expect(await page.evaluate('window.open()')).toEqual({
        opened: 'Login fix', search: 'login', settled: 'Login fix', reads: ['', 'login'],
      });
    } finally { page.close(); }
  } finally { await chrome.close(); }
}, 30_000);
