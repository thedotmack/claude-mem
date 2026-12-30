import { expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { chromeExecutablePath, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome } from './helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome or Chromium for the TeamBrain agent form.');

(chromeExecutablePath ? it : it.skip)('TeamBrain dropdowns align and stack based on the form width', async () => {
  const css = await Bun.file(createRequire(import.meta.url).resolve('claude-mem/cloud-work-view/agent-form.css')).text();
  const row = (name: string, value: string) =>
    `<label class="tb-row"><strong>${name}</strong><select aria-label="${name}"><option>${value}</option></select></label>`;
  const fields = row('Agent', 'Codex') + row('Access role', 'Viewer (Read-only summary)') + row('Expiration', 'No expiration');
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch: () => htmlResponse(`<!doctype html><style>
      .tb-row { display: flex; align-items: center; justify-content: space-between; gap: 12px }
      select { font: 16px Arial; min-width: 0 }
      ${css}
    </style><div class="tb-columns">
      <section style="width:466px">${fields}</section>
      <section style="width:288px">${fields}</section>
      <section>${row('Unrelated', 'Test')}</section>
    </div>`),
  });
  const url = `http://127.0.0.1:${server.port}/`;
  const chrome = launchChrome(url, { remoteDebugging: true });
  try {
    const page = await connectToPage(chrome, url);
    try {
      const deadline = Date.now() + 10_000;
      while (true) {
        try {
          if (await page.evaluate("document.querySelectorAll('select').length === 7")) break;
        } catch (error) {
          if (!(error instanceof Error && error.message.includes('Execution context was destroyed'))) throw error;
        }
        if (Date.now() >= deadline) throw new Error('The agent form did not load');
        await Bun.sleep(20);
      }
      const [wide, narrow, other] = await page.evaluate(`Array.from(document.querySelectorAll('section'), section =>
        Array.from(section.querySelectorAll('select'), select => {
          const box = select.getBoundingClientRect();
          const label = select.previousElementSibling.getBoundingClientRect();
          const style = getComputedStyle(select);
          const context = document.createElement('canvas').getContext('2d');
          context.font = style.font;
          return {
            width: box.width, tall: box.height >= 44, stacked: box.top >= label.bottom,
            fits: context.measureText(select.value).width <= select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
            display: getComputedStyle(select.parentElement).display,
          };
        }))`);
      expect(wide).toEqual(Array(3).fill({ width: 272, tall: true, stacked: false, fits: true, display: 'grid' }));
      expect(narrow).toEqual(Array(3).fill({ width: 288, tall: true, stacked: true, fits: true, display: 'grid' }));
      expect(other[0].display).toBe('flex');
    } finally { page.close(); }
  } finally {
    await chrome.close();
    server.stop(true);
  }
}, 30_000);
