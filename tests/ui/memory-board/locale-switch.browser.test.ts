import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, launchChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chromium for the memory board.');

(chromeExecutablePath ? it : it.skip)('detects non-English host locales and locks manual language choices from the selector', async () => {
  const board = compileBrowserFixture("import './src/ui/memory-board/app';");
  const chrome = launchChrome('about:blank', { remoteDebugging: true });
  try {
    const page = await connectToPage(chrome, 'about:blank');
    try {
      const result = await page.evaluate(`(async () => {
        const frame = document.body.appendChild(document.createElement('iframe'));
        const doc = frame.contentDocument;
        const data = {
          worker: { online: true, port: 37777, provider: 'claude', version: '18.4.0' },
          stats: { observations: 0, summaries: 0, sessions: 0, dbSizeBytes: 1024, backupConfigured: true },
          errors: {}, projects: [], observations: [], summaries: [], sessions: [], pagination: {},
        };
        window.onmessage = ({ data: { method, id, params } }) => {
          if (method !== 'ui/initialize' && method !== 'tools/call') return;
          const result = method === 'ui/initialize'
            ? {
              protocolVersion: params.protocolVersion, hostInfo: { name: 'test', version: '1' },
              hostCapabilities: { serverTools: {} }, hostContext: { locale: 'ja-JP' },
            }
            : { content: [], structuredContent: data };
          frame.contentWindow.postMessage({ jsonrpc: '2.0', id, result }, '*');
        };
        doc.body.innerHTML = '<div id="app"></div>';
        const script = doc.createElement('script');
        script.textContent = ${JSON.stringify(board)};
        doc.body.appendChild(script);
        const deadline = performance.now() + 5000;
        while (doc.documentElement.lang !== 'ja' || !doc.querySelector('.empty-box h3')) {
          if (performance.now() > deadline) throw new Error('The board did not apply the Japanese host locale');
          await new Promise(requestAnimationFrame);
        }

        const select = doc.getElementById('locale-select');
        const options = Array.from(select.options, opt => opt.value);
        const initial = {
          lang: doc.documentElement.lang,
          selected: select.value,
          title: doc.querySelector('.brand-title h1')?.textContent,
          checkBtn: doc.querySelector('[data-action=check-update]')?.textContent,
        };

        select.value = 'ko';
        select.dispatchEvent(new Event('change'));
        const afterKo = {
          lang: doc.documentElement.lang,
          selected: doc.getElementById('locale-select')?.value,
          title: doc.querySelector('.brand-title h1')?.textContent,
          refreshBtn: doc.querySelector('[data-action=refresh]')?.textContent,
        };

        // A later host context locale update must not overwrite the user's manual choice.
        frame.contentWindow.postMessage({
          jsonrpc: '2.0',
          method: 'ui/notifications/host-context-changed',
          params: { locale: 'fr-FR' },
        }, '*');
        await new Promise(resolve => setTimeout(resolve, 40));
        const afterHostChange = {
          lang: doc.documentElement.lang,
          selected: doc.getElementById('locale-select')?.value,
        };

        const select2 = doc.getElementById('locale-select');
        select2.value = 'tr';
        select2.dispatchEvent(new Event('change'));
        const afterTr = {
          lang: doc.documentElement.lang,
          title: doc.querySelector('.brand-title h1')?.textContent,
        };

        return { options, initial, afterKo, afterHostChange, afterTr };
      })()`);

      expect(result).toEqual({
        options: ['en', 'zh-CN', 'ko', 'tr', 'fr', 'pt-BR', 'ru', 'ja'],
        initial: {
          lang: 'ja',
          selected: 'ja',
          title: 'Claude-Mem 記憶',
          checkBtn: 'アップデートを確認',
        },
        afterKo: {
          lang: 'ko',
          selected: 'ko',
          title: 'Claude-Mem 메모리',
          refreshBtn: '새로 고침',
        },
        afterHostChange: {
          lang: 'ko',
          selected: 'ko',
        },
        afterTr: {
          lang: 'tr',
          title: 'Claude-Mem Bellek',
        },
      });
    } finally { page.close(); }
  } finally { await chrome.close(); }
}, 30_000);
