import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, launchChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chromium for the memory board.');

(chromeExecutablePath ? it : it.skip)('composing Enter and Escape leave the search field and draft intact', async () => {
  const board = compileBrowserFixture("import './src/ui/memory-board/app';");
  const chrome = launchChrome('about:blank', { remoteDebugging: true });
  try {
    const page = await connectToPage(chrome, 'about:blank');
    try {
      await page.evaluate(`document.body.innerHTML = '<div id="app"></div>'; ${board}`);
      const result = await page.evaluate(`(() => {
        const key = (field, key, options) => field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...options }));
        const search = document.getElementById('search-input');
        search.focus();
        search.value = '中国';
        search.dispatchEvent(new Event('input'));
        key(search, 'Enter', { isComposing: true });
        key(search, 'Enter', { keyCode: 229 });
        const keptSearch = document.activeElement === search;
        key(search, 'Enter');
        const submitted = !!document.querySelector('[data-action=clear-filters]');

        document.querySelector('[data-action=open-modal]').click();
        const draft = document.getElementById('f-content');
        draft.focus();
        draft.value = 'Keep this note';
        draft.dispatchEvent(new Event('input'));
        key(draft, 'Escape', { isComposing: true });
        key(draft, 'Escape', { keyCode: 229 });
        const keptDraft = document.getElementById('f-content')?.value;
        key(draft, 'Escape');
        return { keptSearch, submitted, keptDraft, dismissed: !document.getElementById('f-content') };
      })()`);
      expect(result).toEqual({ keptSearch: true, submitted: true, keptDraft: 'Keep this note', dismissed: true });
    } finally { page.close(); }
  } finally { await chrome.close(); }
}, 30_000);
