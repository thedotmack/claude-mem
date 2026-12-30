import { expect, it } from 'bun:test';
import { join } from 'node:path';
import {
  REPOSITORY_ROOT, UNTHROTTLED_TIMER_FLAGS, chromeExecutablePath, connectToPage, failOnCiWithoutChrome,
  htmlResponse, launchChrome, withTimeout,
} from './helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome or Chromium for the connect card.');

const card = Bun.file(join(REPOSITORY_ROOT, 'connect.js'));

(chromeExecutablePath ? it : it.skip)('one line draws the connect card, and each app gets the one step it needs', async () => {
  const server = Bun.serve({
    port: 0,
    fetch: request => new URL(request.url).pathname === '/connect.js'
      ? new Response(card, { headers: { 'Content-Type': 'text/javascript' } })
      : htmlResponse('<!doctype html><main><p>In a chat</p><script src="/connect.js"></script></main>'),
  });
  const url = `http://127.0.0.1:${server.port}/`;
  const chrome = launchChrome(url, { remoteDebugging: true, extraFlags: UNTHROTTLED_TIMER_FLAGS });
  try {
    const page = await connectToPage(chrome, url);
    try {
      await page.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 1, mobile: true });
      // Chrome can list the target while its initial about:blank document is still active.
      // Poll from the runner so the readiness check survives that document being replaced.
      const deadline = Date.now() + 15_000;
      while (true) {
        try {
          if (await page.evaluate(`location.href === ${JSON.stringify(url)} && !!document.querySelector('main > claude-mem-connect')?.shadowRoot`)) break;
        } catch (error) {
          if (!(error instanceof Error && error.message.includes('Execution context was destroyed'))) throw error;
        }
        if (Date.now() >= deadline) throw new Error('The connect card page did not finish loading');
        await Bun.sleep(20);
      }
      const seen = await withTimeout(page.evaluate(`(() => {
        let card = document.querySelector('main > claude-mem-connect'), root = card.shadowRoot;
        const open = () => root.querySelector('[aria-expanded=true] b')?.textContent;
        const find = text => { const box = root.querySelector('input'); box.value = text; box.dispatchEvent(new Event('input')); };
        const seen = { first: open(), claude: root.querySelector('.go').href, sideways: document.documentElement.scrollWidth > innerWidth };
        seen.small = [...root.querySelectorAll('button, .go, input')].filter(el => el.getBoundingClientRect().height < 44).length;
        root.querySelector('[data-app=claude]').click();
        seen.collapsed = root.querySelectorAll('.row').length;
        root.querySelector('[data-app=gemini]').click();
        card.setAttribute('connected', 'claude');
        seen.stays = open();
        card.remove();
        card = document.createElement('claude-mem-connect');
        document.querySelector('main').append(card);
        root = card.shadowRoot;
        card.setAttribute('connected', 'claude,chatgpt');
        seen.next = open();
        seen.marked = root.querySelectorAll('.done').length;
        card.setAttribute('app', 'cursor');
        seen.asked = open();
        const go = root.querySelector('.go');
        seen.cursor = JSON.parse(atob(new URL(go.href).searchParams.get('config')));
        card.openLink = link => { seen.opened = link; };
        go.click();
        seen.sameLink = seen.opened === go.href;
        find('vs code');
        seen.vscode = decodeURIComponent(decodeURIComponent(root.querySelector('.go').href));
        find('kiro');
        seen.command = root.querySelector('code').textContent;
        find('nothing like this');
        seen.none = root.querySelector('ul').textContent;
        return seen;
      })()`), 15_000, 'The connect card did not finish');
      expect(seen).toMatchObject({
        first: 'Claude', sideways: false, small: 0, collapsed: 5, stays: 'Gemini', next: 'Gemini', marked: 2, asked: 'Cursor', sameLink: true,
        command: 'npx --yes claude-mem@latest install --ide kiro',
        none: 'No match yet. Try another name.',
        cursor: { url: 'https://cmem.ai/api/mcp' },
      });
      expect(seen.claude).toStartWith('https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Claude-Mem&connectorUrl=');
      expect(seen.vscode).toContain('"url":"https://cmem.ai/api/mcp"');
    } finally { page.close(); }
  } finally {
    await chrome.close();
    server.stop(true);
  }
}, 40_000);
