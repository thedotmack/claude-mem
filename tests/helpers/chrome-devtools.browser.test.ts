import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPOSITORY_ROOT, chromeExecutablePath, connectToPage, failOnCiWithoutChrome, launchChrome, type OwnedChrome } from './chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the Chrome teardown test');

// close() falls back to SIGKILL after 5 s. Once Chrome exits sooner, nothing
// from close() may keep the test process alive; 2 s leaves headroom for a
// loaded runner while staying well under that 5 s fallback.
const MAX_EXIT_DELAY_AFTER_CLOSE_MS = 2000;

(chromeExecutablePath ? it : it.skip)('close() leaves no timer running once Chrome has exited', async () => {
  const helperPath = join(REPOSITORY_ROOT, 'tests/helpers/chrome-devtools.ts');
  const script = `
    const { launchChrome } = await import(${JSON.stringify(helperPath)});
    const chrome = launchChrome('about:blank', { profilePrefix: 'claude-mem-close-timer-' });
    await Bun.sleep(500);
    await chrome.close();
    console.log('closed');
  `;
  const child = Bun.spawn([process.execPath, '-e', script], { cwd: REPOSITORY_ROOT, stdout: 'pipe', stderr: 'pipe' });
  const reader = child.stdout.getReader();
  let output = '';
  while (!output.includes('closed')) {
    const { value, done } = await reader.read();
    if (done) break;
    output += new TextDecoder().decode(value);
  }
  expect(output).toContain('closed');
  const closedAt = Date.now();
  const exitCode = await child.exited;
  expect(exitCode).toBe(0);
  expect(Date.now() - closedAt).toBeLessThan(MAX_EXIT_DELAY_AFTER_CLOSE_MS);
}, 20000);

(chromeExecutablePath ? it : it.skip)('evaluate rejects with the error from the page', async () => {
  const browser = launchChrome('about:blank', { remoteDebugging: true });
  let page: Awaited<ReturnType<typeof connectToPage>> | undefined;
  try {
    page = await connectToPage(browser, 'about:blank');
    await expect(page.evaluate("(() => { throw new Error('x') })()")).rejects.toThrow('x');
  } finally {
    page?.close();
    await browser.close();
  }
}, 20000);

it('connectToPage waits for the requested page after the debugging port is ready', async () => {
  let lists = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === '/json/list') {
        const page = { type: 'page', url: server.url.href + 'fixture', webSocketDebuggerUrl: `ws://${url.host}/page` };
        lists++;
        if (lists === 1) return Response.json([]);
        if (lists === 2) return Response.json([{ ...page, url: page.url + '?other' }, { ...page, type: 'worker' }]);
        return Response.json([page]);
      }
      if (url.pathname === '/page' && server.upgrade(request)) return;
      return new Response(null, { status: 404 });
    },
    websocket: { message() {} },
  });
  const profileDirectory = mkdtempSync(join(tmpdir(), 'claude-mem-page-'));
  let page: Awaited<ReturnType<typeof connectToPage>> | undefined;
  try {
    writeFileSync(join(profileDirectory, 'DevToolsActivePort'), String(server.port));
    page = await connectToPage({ profileDirectory } as OwnedChrome, server.url.href + 'fixture');
    expect(lists).toBe(3);
  } finally {
    page?.close();
    server.stop(true);
    rmSync(profileDirectory, { recursive: true, force: true });
  }
});
