import { expect, it } from 'bun:test';
import {
  FIXTURE_PAGE_HTML, chromeExecutablePath, compileBrowserFixture, failOnCiWithoutChrome,
  htmlResponse, launchChrome, scriptResponse, withTimeout, type OwnedChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for native viewer regressions.');

(chromeExecutablePath ? it : it.skip)('turning on another repository selects it instead of the first checkout', async () => {
  const bundle = compileBrowserFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { RepoIndexPage } from './src/ui/viewer/components/RepoIndexPage';
    createRoot(document.getElementById('root')).render(<RepoIndexPage draft={{ lastSection: 'general', leaveQuestion: null }} />);
    const until = async read => { for (;;) { const value = read(); if (value) return value; await new Promise(requestAnimationFrame); } };
    const button = words => [...document.querySelectorAll('button')].find(element => element.textContent === words);
    (async () => {
      const select = await until(() => document.querySelector('.repo-index-checkout select'));
      // The person is on the second checkout, then turns on a third.
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, '/repos/b');
      select.dispatchEvent(new Event('change', { bubbles: true }));
      (await until(() => button('Turn on'))).click();
      await until(() => select.options.length === 3 && !button('Enabling…'));
      await fetch('/result', { method: 'POST', body: JSON.stringify(select.value) });
    })();
  `);
  const checkout = (root: string) => ({ root, name: root.slice(-1), fileCount: 1, files: [], decisions: [] });
  const roots = ['/repos/a', '/repos/b'];
  let report!: (value: unknown) => void;
  const selected = new Promise<unknown>(resolve => { report = resolve; });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    switch (new URL(request.url).pathname) {
      case '/': return htmlResponse(FIXTURE_PAGE_HTML);
      case '/fixture.js': return scriptResponse(bundle);
      case '/result': report(await request.json()); return new Response('ok');
      case '/api/repo-index/state': return Response.json({
        enabled: true, supported: true, upgradeRequired: false, canSetupInApp: true, folders: roots,
        recall: true, paused: false, watch: true, watcherRunning: true, capabilities: [], checkouts: roots.map(checkout),
      });
      case '/api/repo-index/recent-repos': return Response.json({ repos: [{ root: '/repos/c', name: 'c', enrolled: roots.includes('/repos/c') }] });
      case '/api/repo-index/enroll': roots.push('/repos/c'); return Response.json({ ok: true, root: '/repos/c' });
      default: return Response.json({ candidates: [] });
    }
  } });
  let chrome: OwnedChrome | undefined;
  try {
    chrome = launchChrome(server.url.href, { profilePrefix: 'cm-repo-index-' });
    expect(await withTimeout(selected, 20_000, 'Browser timed out')).toBe('/repos/c');
  } finally { await chrome?.close(); server.stop(true); }
}, 30_000);
