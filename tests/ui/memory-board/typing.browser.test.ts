import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, launchChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chromium for the memory board.');

(chromeExecutablePath ? it : it.skip)('typing and an IME composition go on through a reply that redraws the board', async () => {
  const board = compileBrowserFixture(`
    import { App } from '@modelcontextprotocol/ext-apps/app-with-deps';
    import './src/ui/memory-board/app';
    const reads = [];
    App.prototype.callServerTool = () => new Promise(resolve => reads.push(resolve));
    window.reply = async title => {
      reads.shift()({ structuredContent: {
        worker: { online: true, port: 1 }, stats: {}, errors: {}, projects: [], summaries: [], sessions: [], pagination: {},
        observations: [{ id: 1, type: 'bugfix', title, facts: [], factsOmittedCount: 0, concepts: [] }],
      } });
      await new Promise(resolve => setTimeout(resolve));
    };
  `);
  const chrome = launchChrome('about:blank', { remoteDebugging: true });
  try {
    const page = await connectToPage(chrome, 'about:blank');
    try {
      const shown = `({ title: document.querySelector('.mem-title')?.textContent, words: document.activeElement.value })`;
      await page.evaluate(`document.body.innerHTML = '<div id="app"></div>'; ${board}`);
      await page.evaluate(`document.querySelector('[data-action=refresh]').click(); document.getElementById('search-input').focus()`);
      await page.send('Input.insertText', { text: 'lin' });
      await page.evaluate(`document.activeElement.setSelectionRange(1, 1); window.reply('First read')`);
      await page.send('Input.insertText', { text: 'og' });
      expect(await page.evaluate(shown)).toEqual({ title: 'First read', words: 'login' });

      await page.evaluate(`document.querySelector('[data-action=refresh]').click();
        document.querySelector('[data-action=open-modal]').click(); document.getElementById('f-content').focus()`);
      await page.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
      await page.evaluate(`window.reply('Second read')`);
      await page.send('Input.insertText', { text: '中' });
      expect(await page.evaluate(shown)).toEqual({ title: 'Second read', words: '中' });
    } finally { page.close(); }
  } finally { await chrome.close(); }
}, 30_000);
