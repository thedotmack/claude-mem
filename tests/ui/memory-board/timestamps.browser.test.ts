import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, launchChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chromium for the memory board.');

(chromeExecutablePath ? it : it.skip)('the board shows legacy seconds and current milliseconds in the same calendar', async () => {
  const board = compileBrowserFixture("import './src/ui/memory-board/app';");
  const chrome = launchChrome('about:blank', { remoteDebugging: true });
  try {
    const page = await connectToPage(chrome, 'about:blank');
    try {
      await page.send('Emulation.setTimezoneOverride', { timezoneId: 'UTC' });
      const times = await page.evaluate(`(async () => {
        const frame = document.body.appendChild(document.createElement('iframe'));
        const doc = frame.contentDocument;
        const now = Date.UTC(2026, 6, 2, 0, 15);
        const sessions = [now / 1000, now - 60000].map(startedAtEpoch => ({ startedAtEpoch, itemCount: 1 }));
        const data = {
          worker: { online: true }, stats: { sessions: 2 }, projects: [],
          observations: [], summaries: [], pagination: {}, sessions,
        };
        window.onmessage = ({ data: { method, id, params } }) => {
          if (method !== 'ui/initialize' && method !== 'tools/call') return;
          const result = method === 'ui/initialize'
            ? {
              protocolVersion: params.protocolVersion, hostInfo: { name: 'test', version: '1' },
              hostCapabilities: { serverTools: {} }, hostContext: { locale: 'en-US' },
            }
            : { content: [], structuredContent: data };
          frame.contentWindow.postMessage({ jsonrpc: '2.0', id, result }, '*');
        };
        doc.body.innerHTML = '<div id="app"></div>';
        const script = doc.createElement('script');
        script.textContent = ${JSON.stringify(board)};
        doc.body.appendChild(script);
        const deadline = performance.now() + 5000;
        while (!doc.querySelector('.empty-box h3')) {
          if (performance.now() > deadline) throw new Error('The board did not load');
          await new Promise(requestAnimationFrame);
        }
        doc.querySelector('[data-tab=sessions]').click();
        return Array.from(doc.querySelectorAll('.mem-meta .mem-time'), el => el.textContent);
      })()`);
      expect(times).toEqual(['2026-07-02 00:15', '2026-07-02 00:14']);
    } finally { page.close(); }
  } finally { await chrome.close(); }
}, 30_000);
