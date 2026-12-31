import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, launchChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chromium for the memory board.');

(chromeExecutablePath ? it : it.skip)('a pending save keeps its draft in place until the tool answers', async () => {
  const board = compileBrowserFixture("import './src/ui/memory-board/app';");
  const chrome = launchChrome('about:blank', { remoteDebugging: true });
  try {
    const page = await connectToPage(chrome, 'about:blank');
    try {
      await page.evaluate(`document.body.innerHTML = '<div id="app"></div>'; ${board}`);
      const result = await page.evaluate(`(() => {
        document.querySelector('[data-action=open-modal]').click();
        for (const [id, text] of [['f-title', 'Release'], ['f-content', 'Ship on Friday']]) {
          const field = document.getElementById(id);
          field.value = text;
          field.dispatchEvent(new Event('input'));
        }
        // Stay in this task so the save cannot settle between submit and click.
        document.getElementById('add-form').requestSubmit();
        const editable = [...document.querySelectorAll('#add-form input, #add-form textarea')]
          .filter(field => !field.disabled && !field.readOnly).map(field => field.id);
        document.querySelector('.modal .btn-icon').click();
        document.querySelector('.modal-backdrop')?.click();
        return { editable, draft: document.getElementById('f-content')?.value };
      })()`);
      expect(result).toEqual({ editable: [], draft: 'Ship on Friday' });
    } finally { page.close(); }
  } finally { await chrome.close(); }
}, 30_000);
