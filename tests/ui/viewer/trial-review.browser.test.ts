import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, FIXTURE_PAGE_HTML,
  htmlResponse, launchChrome, scriptResponse, type DevToolsPage,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the private review action.');
const browserIt = chromeExecutablePath ? it : it.skip;

async function until(page: DevToolsPage, expression: string) {
  const deadline = Date.now() + 5000;
  while (!await page.evaluate(expression)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${expression}`);
    await Bun.sleep(25);
  }
}

browserIt('an open is private until the reader confirms, and a failed handoff requires a new choice', async () => {
  const script = compileBrowserFixture(`
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { installLocalApiToken } from './src/ui/local-api-token-client';
    import { RecordRow } from './src/ui/viewer/components/RecordRow';
    history.replaceState(null, '', '/?token=local-test-token');
    installLocalApiToken();
    function Records() {
      const [open, setOpen] = useState(null);
      return [1, 2].map(id => <RecordRow key={id}
        item={{ id, itemType: 'observation', type: 'discovery', project: 'private project', created_at_epoch: Date.now(),
          title: 'private text', reviewVersion: id === 2 ? 'a'.repeat(64) : undefined }}
        search={id === 2 ? { title: 'Private search result' } : undefined}
        open={open === id} onToggle={() => setOpen(open === id ? null : id)} />);
    }
    createRoot(document.getElementById('root')).render(<Records />);
  `);
  const calls: Array<{ path: string; body: unknown; token: string | null }> = [];
  let held = true;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/') return htmlResponse(FIXTURE_PAGE_HTML);
    if (path === '/fixture.js') return scriptResponse(script);
    if (request.method !== 'POST') return new Response(null, { status: 404 });
    calls.push({ path, body: await request.json(), token: request.headers.get('X-Claude-Mem-Token') });
    if (path === '/api/sync/trial-review/prepare') return Response.json({ confirmation: 'ticket-' + calls.length });
    if (held) {
      held = false;
      return Response.json({ recorded: false }, { status: 409 });
    }
    return Response.json({ recorded: true });
  } });
  const chrome = launchChrome(server.url.href, { remoteDebugging: true });
  let page: DevToolsPage | undefined;
  const action = 'document.querySelector(".mem-record-details button[aria-describedby]")';
  const toggle = (index: number) => `document.querySelectorAll('.mem-record-row')[${index}].click()`;
  try {
    page = await connectToPage(chrome, server.url.href);
    await until(page, 'document.querySelectorAll(".mem-record-row").length === 2');
    await page.evaluate(toggle(0));
    await until(page, 'document.querySelector(".mem-record-details") !== null');
    expect(calls).toHaveLength(0);
    await page.evaluate(toggle(1));
    await until(page, `${action}?.textContent === "Add to Trial in Review"`);
    expect(await page.evaluate('document.body.innerText.includes("No memory text is sent")')).toBe(true);
    const common = { id: 2, version: 'a'.repeat(64) };
    expect(calls).toEqual([{ path: '/api/sync/trial-review/prepare', body: common, token: 'local-test-token' }]);
    await page.evaluate(`${action}.click()`);
    await until(page, 'document.body.innerText.includes("Try again after sync finishes")');
    expect(calls[1]).toEqual({ path: '/api/sync/trial-review', token: 'local-test-token',
      body: { ...common, confirmation: 'ticket-1', consent: true } });
    await until(page, `${action}?.textContent === "Try again"`);
    expect(calls).toHaveLength(3);
    expect(calls[2]).toEqual(calls[0]);
    await page.evaluate(`${action}.click()`);
    await until(page, 'document.body.innerText.includes("Confirmed. Each memory counts once, when first added.")');
    expect(await page.evaluate(`${action} === null`)).toBe(true);
    expect(calls).toHaveLength(4);
    expect(calls[3]).toEqual({ path: '/api/sync/trial-review', token: 'local-test-token',
      body: { ...common, confirmation: 'ticket-3', consent: true } });
    expect(JSON.stringify(calls)).not.toContain('private');
  } finally {
    page?.close();
    await chrome.close();
    server.stop(true);
  }
}, 20_000);
