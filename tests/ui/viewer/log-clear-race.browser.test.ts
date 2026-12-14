import { expect, it } from 'bun:test';
import {
  FIXTURE_PAGE_HTML, UNTHROTTLED_TIMER_FLAGS, chromeExecutablePath, compileBrowserFixture, failOnCiWithoutChrome,
  htmlResponse, launchChrome, scriptResponse, withTimeout, type OwnedChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for log request-order tests');

// The scaled abort timers must fire on time on a loaded runner.
const launchUnthrottledChrome = (url: string, profilePrefix: string) =>
  launchChrome(url, { profilePrefix, extraFlags: UNTHROTTLED_TIMER_FLAGS });

const PUSH_FIXTURE = `
  let logSource = null;
  window.EventSource = class {
    static CLOSED = 2;
    readyState = 1;
    constructor(url) {
      if (url !== '/api/logs/events') throw Error('Unexpected event stream: ' + url);
      logSource = this;
      queueMicrotask(() => this.emit());
    }
    emit() { if (this.readyState !== 2) this.onmessage?.({data:'changed'}); }
    close() { this.readyState = 2; }
  };
  const push = () => logSource?.emit();
`;
const FAST_TIMERS = `
  for (const name of ['setTimeout', 'setInterval']) {
    const native = window[name].bind(window);
    window[name] = (callback, delay, ...args) => native(callback, delay >= 2000 ? delay / 10 : delay, ...args);
  }
`;

// "Clear logs…" (in Log actions) asks in the page (16.0); its red button sends the clear. The browser's confirm box is
// never used. While the page reads or clears, the item says so with aria-disabled, not the disabled property.
// Auto-refresh is the menu's tick box (role menuitemcheckbox, aria-checked).
const CLEAR_IN_PAGE = `
  window.confirm = () => { throw new Error('the logs page must not use the browser confirm box'); };
  const autoRefresh = () => document.querySelector('.mem-logs-auto-refresh');
  const autoRefreshOn = () => autoRefresh().getAttribute('aria-checked') === 'true';
  const busy = button => button.getAttribute('aria-disabled') === 'true';
  async function confirmClear() {
    const end = Date.now() + 5000;
    while (!document.querySelector('.mem-logs-question .inline-confirm-danger')) {
      if (Date.now() > end) throw new Error('The clear question did not open');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    document.querySelector('.mem-logs-question .inline-confirm-danger').click();
  }
`;

// Chrome's cold start gets its own 30 s window. The page's own phases start
// only once its script fetches /ready, so a slow start cannot eat into them.
async function reportAfterReady(ready: Promise<void>, result: Promise<unknown>, resultWindowMs: number): Promise<unknown> {
  await withTimeout(ready, 30000, 'Chrome did not become ready');
  return withTimeout(result, resultWindowMs, 'Browser timed out');
}

// The page holds at most one read of /api/logs open. An auto-refresh tick reads quietly, so Clear stays available while
// that read is on its way; the clear then stops the read, and its late answer cannot bring the cleared lines back.
(chromeExecutablePath ? it : it.skip)('a read on its way when the logs are cleared is stopped, so its late answer cannot restore them', async () => {
  let chrome: OwnedChrome | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let markHeld!: () => void;
  const heldArrived = new Promise<void>(resolve => { markHeld = resolve; });
  let markReady!: () => void;
  const ready = new Promise<void>(resolve => { markReady = resolve; });
  let requests = 0;
  const line = (message: string) => `[2026-10-05 12:00:00] [INFO ] [WORKER ] ${message}`;
  try {
    const bundle = compileBrowserFixture(`
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { LogsPage } from './src/ui/viewer/components/LogsPage';
        ${FAST_TIMERS}
        ${PUSH_FIXTURE}
        ${CLEAR_IN_PAGE}
        // Counts the reads of /api/logs the page stops (its answer may already be arriving, so the read's own promise
        // has settled: the signal is what says it was stopped).
        const nativeFetch = window.fetch.bind(window);
        let stoppedReads = 0;
        window.fetch = (url, options) => {
          if (url === '/api/logs') options?.signal?.addEventListener('abort', () => { stoppedReads += 1; });
          return nativeFetch(url, options);
        };
        createRoot(document.getElementById('root')).render(<LogsPage />);
        // Each wait is for a change within a few frames or one answer from the fake worker; 9 s names a hang.
        async function waitFor(test) {
          const deadline = Date.now() + 9000;
          while (!test()) {
            if (Date.now() > deadline) throw new Error('Timed out waiting for browser state');
            await new Promise(resolve => setTimeout(resolve, 10));
          }
        }
        function messages() { return [...document.querySelectorAll('.mem-log-message')].map(x => x.textContent); }
        const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        (async () => {
          try {
            await nativeFetch('/ready');
            await waitFor(() => messages().includes('INITIAL'));
            autoRefresh().click();
            // The initial push-triggered read reaches the worker, which sends the start of its answer and holds the rest.
            await nativeFetch('/held');
            autoRefresh().click();
            const clear = document.querySelector('.mem-logs-clear');
            const availableDuringRead = !busy(clear);
            clear.click();
            await confirmClear();
            await waitFor(() => !busy(clear) && messages().length === 0);
            await nativeFetch('/release');
            await frames(); await frames();
            await nativeFetch('/result', { method: 'POST', body: JSON.stringify({ messages: messages(), stoppedReads, availableDuringRead }) });
          } catch (error) {
            await nativeFetch('/result', { method: 'POST', body: JSON.stringify({ failure: String(error) }) });
          }
        })();
      `);
    let report!: (value: unknown) => void;
    const result = new Promise(resolve => { report = resolve; });
    server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/') return htmlResponse(FIXTURE_PAGE_HTML);
      if (path === '/fixture.js') return scriptResponse(bundle);
      if (path === '/ready') { markReady(); return new Response('ready'); }
      if (path === '/held') { await heldArrived; return new Response('held'); }
      if (path === '/api/logs') {
        const number = ++requests;
        if (number === 2) {
          markHeld();
          return new Response(new ReadableStream({
            async start(controller) {
              controller.enqueue(new TextEncoder().encode('{"logs":'));
              await held;
              controller.enqueue(new TextEncoder().encode(JSON.stringify(line('STALE')) + '}'));
              controller.close();
            },
          }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
        }
        return Response.json({ logs: line('INITIAL') });
      }
      if (path === '/api/logs/clear') return Response.json({ success: true });
      if (path === '/release') { release(); return new Response('released'); }
      if (path === '/result') { report(await request.json()); return new Response('received'); }
      return new Response('not found', { status: 404 });
    } });
    chrome = launchUnthrottledChrome(server.url.href, 'claude-mem-log-clear-race-');
    // The test ran 1.0-1.1 s here, Chrome start included (3 runs, 2026-11-29); 25 s, as this file's other tests, for a
    // loaded runner.
    const received = await reportAfterReady(ready, result, 25000);
    // The first read and the held one; no tick after Auto-refresh went off, and no read after the clear.
    expect(requests).toBe(2);
    expect(received).toEqual({ messages: [], stoppedReads: 1, availableDuringRead: true });
  } finally {
    release();
    await chrome?.close();
    server?.stop(true);
  }
// Chrome's 30 s start window and the 25 s result window above, with room to close Chrome.
}, 80000);

// A worker that never answers: auto-refresh keeps one read of /api/logs open at a time (a tick skips while a read is on
// its way), each read stops at the page's read time limit, the failure is said once and stays said (no alert put back
// and no list words flipping on every tick), and leaving the page stops the read on its way.
(chromeExecutablePath ? it : it.skip)('a stalled worker gets no idle reads, coalesces pushes, and closes the subscription on leaving', async () => {
  let chrome: OwnedChrome | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let markReady!: () => void;
  const ready = new Promise<void>(resolve => { markReady = resolve; });
  try {
    const bundle = compileBrowserFixture(`
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { LogsPage } from './src/ui/viewer/components/LogsPage';
        ${FAST_TIMERS}
        ${PUSH_FIXTURE}
        ${CLEAR_IN_PAGE}
        const nativeFetch = window.fetch.bind(window);
        const reads = { started: 0, open: 0, mostOpen: 0, stopped: 0 };
        window.fetch = (url, options) => {
          if (url !== '/api/logs') return nativeFetch(url, options);
          reads.started += 1; reads.open += 1; reads.mostOpen = Math.max(reads.mostOpen, reads.open);
          options?.signal?.addEventListener('abort', () => { reads.stopped += 1; });
          return nativeFetch(url, options).finally(() => { reads.open -= 1; });
        };
        // Every time the alert is put in the page, and every time the list's words change, after the first failure.
        let alertsAdded = 0;
        const listWords = [];
        new MutationObserver(() => {
          const words = document.querySelector('.mem-logs-state')?.textContent ?? null;
          if (words !== listWords[listWords.length - 1]) listWords.push(words);
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
        new MutationObserver(records => {
          for (const record of records) for (const node of record.addedNodes) {
            if (node.nodeType === 1 && (node.matches('.mem-logs-error') || node.querySelector('.mem-logs-error'))) alertsAdded += 1;
          }
        }).observe(document.body, { subtree: true, childList: true });
        const root = createRoot(document.getElementById('root'));
        root.render(<LogsPage />);
        // Each wait is for a change that comes within one scaled read limit (500 ms); 9 s names a hang.
        async function waitFor(test) {
          const deadline = Date.now() + 9000;
          while (!test()) {
            if (Date.now() > deadline) throw new Error('Timed out waiting for browser state');
            await new Promise(resolve => setTimeout(resolve, 10));
          }
        }
        // Plain waits, below the 2,000 ms the scaled timers start at.
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        (async () => {
          try {
            await nativeFetch('/ready');
            // The first read stops at the scaled 500 ms limit and the page says it could not read the logs.
            await waitFor(() => document.querySelector('.mem-logs-state')?.textContent === 'The logs could not be read.');
            const alert = document.querySelector('.mem-logs-error')?.textContent ?? null;
            autoRefresh().click();
            await waitFor(() => reads.open === 1);
            push(); push(); push();
            await waitFor(() => reads.started === 3);
            await waitFor(() => reads.open === 0);
            await wait(1200); // no timer-driven reads even after several old polling periods
            const whileTicking = { ...reads, alertsAdded, listWords: [...listWords], alertNow: document.querySelector('.mem-logs-error')?.textContent ?? null };
            push();
            await waitFor(() => reads.open === 1);
            const stoppedBefore = reads.stopped;
            root.unmount();
            await waitFor(() => reads.open === 0);
            const startedAtLeave = reads.started;
            push();
            await wait(600);
            if (logSource.readyState !== 2) throw Error('Stream not closed on unmount');
            await nativeFetch('/result', { method: 'POST', body: JSON.stringify({ alert, whileTicking,
              stoppedOnLeaving: reads.stopped - stoppedBefore, startedAfterLeaving: reads.started - startedAtLeave }) });
          } catch (error) {
            await nativeFetch('/result', { method: 'POST', body: JSON.stringify({ failure: String(error) }) });
          }
        })();
      `);
    let report!: (value: unknown) => void;
    const result = new Promise(resolve => { report = resolve; });
    server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/') return htmlResponse(FIXTURE_PAGE_HTML);
      if (path === '/fixture.js') return scriptResponse(bundle);
      if (path === '/ready') { markReady(); return new Response('ready'); }
      if (path === '/api/logs') return new Promise<Response>(() => {});
      if (path === '/result') { report(await request.json()); return new Response('received'); }
      return new Response('not found', { status: 404 });
    } });
    chrome = launchUnthrottledChrome(server.url.href, 'claude-mem-log-read-bound-');
    // The test ran 3.3-3.5 s here, Chrome start included (3 runs, 2026-11-29); 25 s, as this file's other tests, for a
    // loaded runner.
    const received = await reportAfterReady(ready, result, 25000) as {
      alert: string | null; stoppedOnLeaving: number; startedAfterLeaving: number;
      whileTicking: { started: number; open: number; mostOpen: number; stopped: number; alertsAdded: number; listWords: (string | null)[]; alertNow: string | null };
    };
    const timedOut = 'The worker did not send the logs in time. Try Refresh.';
    expect(received.alert).toBe(timedOut);
    const ticking = received.whileTicking;
    // Never two reads open; every finished read was stopped at its limit; ticks went on reading.
    expect(ticking.mostOpen).toBe(1);
    expect(ticking.started).toBe(3);
    expect(ticking.stopped).toBe(ticking.started);
    // The alert went into the page once, and the list kept saying the read failed through every tick.
    expect({ alertsAdded: ticking.alertsAdded, alertNow: ticking.alertNow }).toEqual({ alertsAdded: 1, alertNow: timedOut });
    expect(ticking.listWords).toEqual(['Loading logs…', 'The logs could not be read.']);
    expect({ stoppedOnLeaving: received.stoppedOnLeaving, startedAfterLeaving: received.startedAfterLeaving }).toEqual({ stoppedOnLeaving: 1, startedAfterLeaving: 0 });
  } finally {
    await chrome?.close();
    server?.stop(true);
  }
// Chrome's 30 s start window and the 25 s result window above, with room to close Chrome.
}, 80000);

(chromeExecutablePath ? it : it.skip)('a stalled clear request times out and releases queued log pushes', async () => {
  let chrome:OwnedChrome|undefined;
  let server:ReturnType<typeof Bun.serve>|undefined;
  let markReady!:()=>void;
  const ready=new Promise<void>(resolve=>{markReady=resolve});
  let clearPending=false;
  let clearAborted=false;
  let readsDuringClear=0;
  let readsAfterAbort=0;
  let report!:(value:unknown)=>void;
  const result=new Promise(resolve=>{report=resolve});
  try {
    const bundle=compileBrowserFixture(`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {LogsPage} from './src/ui/viewer/components/LogsPage';
        ${FAST_TIMERS}
        ${PUSH_FIXTURE}
        ${CLEAR_IN_PAGE}
        const nativeFetch=window.fetch.bind(window);
        window.fetch=async(url,options)=>{
          try{return await nativeFetch(url,options);}
          catch(error){
            if(url==='/api/logs/clear' && options.signal.aborted) await nativeFetch('/clear-aborted',{method:'POST'});
            throw error;
          }
        };
        createRoot(document.getElementById('root')).render(<LogsPage/>);
        async function waitFor(test){const end=Date.now()+10000;while(!test()){if(Date.now()>end)throw Error('Browser state timeout');await new Promise(r=>setTimeout(r,10));}}
        (async()=>{try{
          await fetch('/ready');
          await waitFor(()=>document.querySelector('.mem-log-message'));
          autoRefresh().click();
          const clear=document.querySelector('.mem-logs-clear');
          clear.click();
          await confirmClear();
          await waitFor(()=>busy(clear));
          push(); push();
          await waitFor(()=>!busy(clear));
          await waitFor(()=>[...document.querySelectorAll('.mem-log-message')].some(x=>x.textContent==='PUSHED_AFTER_CLEAR'));
          await fetch('/result',{method:'POST',body:JSON.stringify({recovered:true,autoRefresh:autoRefreshOn(),unknown:document.querySelector('.mem-logs-error')?.textContent.includes('outcome is unknown')??false})});
        }catch(error){await fetch('/result',{method:'POST',body:JSON.stringify({failure:String(error)})})}})();
      `);
    server=Bun.serve({hostname:'127.0.0.1',port:0,fetch(request){
      const path=new URL(request.url).pathname;
      if(path==='/')return htmlResponse(FIXTURE_PAGE_HTML);
      if(path==='/fixture.js')return scriptResponse(bundle);
      if(path==='/ready'){markReady();return new Response('ready');}
      if(path==='/api/logs'){
        if(clearPending) readsDuringClear++;
        const message=clearAborted ? (++readsAfterAbort===1?'RECONCILED':'PUSHED_AFTER_CLEAR') : 'INITIAL';
        return Response.json({logs:`[2026-10-05 12:00:00] [INFO ] [WORKER ] ${message}`});
      }
      if(path==='/api/logs/clear'){clearPending=true;return new Promise<Response>(()=>{});}
      if(path==='/clear-aborted'){clearPending=false;clearAborted=true;return new Response('aborted');}
      if(path==='/result')return request.json().then(value=>{report(value);return new Response('received')});
      return new Response('missing',{status:404});
    }});
    chrome=launchUnthrottledChrome(server.url.href,'claude-mem-clear-timeout-');
    const received=await reportAfterReady(ready,result,25000);
    expect(readsDuringClear).toBe(0);
    expect(received).toEqual({recovered:true,autoRefresh:true,unknown:true});
    expect(readsAfterAbort).toBeGreaterThanOrEqual(2);
  }finally{
    await chrome?.close();server?.stop(true);
  }
},80000);

for(const scenario of ['reconciled','read-hung'] as const) {
(chromeExecutablePath ? it : it.skip)(`a clear with a lost acknowledgment reconciles current logs while auto-refresh is off: ${scenario}`, async () => {
  let chrome:OwnedChrome|undefined;
  let server:ReturnType<typeof Bun.serve>|undefined;
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve});
  let markReady!:()=>void;
  const ready=new Promise<void>(resolve=>{markReady=resolve});
  let cleared=false;
  let requests=0;
  let report!:(value:unknown)=>void;
  const result=new Promise(resolve=>{report=resolve});
  try {
    const bundle=compileBrowserFixture(`
        import React from 'react';import {createRoot} from 'react-dom/client';
        import {LogsPage} from './src/ui/viewer/components/LogsPage';
        ${FAST_TIMERS}
        ${PUSH_FIXTURE}
        ${CLEAR_IN_PAGE}
        createRoot(document.getElementById('root')).render(<LogsPage/>);
        async function waitFor(test){const end=Date.now()+13000;while(!test()){if(Date.now()>end)throw Error('Browser state timeout');await new Promise(r=>setTimeout(r,10));}}
        (async()=>{try{
          await fetch('/ready');
          await waitFor(()=>document.querySelector('.mem-log-message'));
          const clear=document.querySelector('.mem-logs-clear');clear.click();await confirmClear();
          await waitFor(()=>busy(clear));await waitFor(()=>!busy(clear));
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          await fetch('/result',{method:'POST',body:JSON.stringify({messages:[...document.querySelectorAll('.mem-log-message')].map(row=>row.textContent),unknown:document.querySelector('.mem-logs-error')?.textContent.includes('outcome is unknown')??false,autoRefresh:autoRefreshOn()})});
        }catch(error){await fetch('/result',{method:'POST',body:JSON.stringify({failure:String(error)})})}})();
      `);
    server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request){
      const path=new URL(request.url).pathname;
      if(path==='/')return htmlResponse(FIXTURE_PAGE_HTML);
      if(path==='/fixture.js')return scriptResponse(bundle);
      if(path==='/ready'){markReady();return new Response('ready');}
      if(path==='/api/logs'){requests++;if(scenario==='read-hung'&&requests>1)await held;return Response.json({logs:cleared?'':'[2026-10-05 12:00:00] [INFO ] [WORKER ] OLD_BEFORE_CLEAR'});}
      if(path==='/api/logs/clear'){cleared=true;await held;return Response.json({success:true});}
      if(path==='/result'){report(await request.json());return new Response('received');}
      return new Response('missing',{status:404});
    }});
    chrome=launchUnthrottledChrome(server.url.href,'claude-mem-clear-reconcile-');
    // The read-hung path waits for both scaled aborts: the clear and its reconciliation read.
    const received=await reportAfterReady(ready,result,30000);
    expect(received).toEqual({messages:scenario==='read-hung'?['OLD_BEFORE_CLEAR']:[],unknown:true,autoRefresh:false});expect(requests).toBe(2);
  }finally{
    release();await chrome?.close();server?.stop(true);
  }
},80000);

}

// Use native EventSource rather than the controllable fixture: a real browser
// must reconnect, read changes made while disconnected, and stop on HTTP refusal.
(chromeExecutablePath ? it : it.skip)('native EventSource catches up after stream loss and turns auto-refresh off on refusal', async () => {
  let chrome: OwnedChrome | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let markReady!: () => void;
  const ready = new Promise<void>(resolve => { markReady = resolve; });
  let report!: (value: unknown) => void;
  const result = new Promise(resolve => { report = resolve; });
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  let connections = 0;
  let reads = 0;
  let message = 'BEFORE_RESTART';
  try {
    const bundle = compileBrowserFixture(`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {LogsPage} from './src/ui/viewer/components/LogsPage';
      ${CLEAR_IN_PAGE}
      createRoot(document.getElementById('root')).render(<LogsPage/>);
      async function waitFor(test) {
        const end=Date.now()+12000;
        while(!test()) {
          if(Date.now()>end)throw Error('Browser state timeout');
          await new Promise(r=>setTimeout(r,10));
        }
      }
      const messages=()=>[...document.querySelectorAll('.mem-log-message')].map(row=>row.textContent);
      (async()=>{try{
        await fetch('/ready');
        await waitFor(()=>messages().includes('BEFORE_RESTART'));
        autoRefresh().click();
        // Server waits until the initial stream and its catch-up read arrive.
        await fetch('/disconnect');
        await waitFor(()=>messages().includes('DURING_RESTART'));
        const recovered=autoRefreshOn();
        autoRefresh().click();
        await waitFor(()=>!autoRefreshOn());
        autoRefresh().click();
        await waitFor(()=>!autoRefreshOn() && document.querySelector('.mem-logs-error')?.textContent.includes('Live log subscription interrupted'));
        await fetch('/result',{method:'POST',body:JSON.stringify({recovered,autoRefresh:autoRefreshOn(),messages:messages()})});
      }catch(error){await fetch('/result',{method:'POST',body:JSON.stringify({failure:String(error)})})}})();
    `);
    let initialRead!: () => void;
    const caughtUp = new Promise<void>(resolve => { initialRead = resolve; });
    server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/') return htmlResponse(FIXTURE_PAGE_HTML);
      if (path === '/fixture.js') return scriptResponse(bundle);
      if (path === '/ready') { markReady(); return new Response('ready'); }
      if (path === '/api/logs') {
        reads++;
        if (connections === 1 && reads >= 2) initialRead();
        return Response.json({logs: `[2026-10-05 12:00:00] [INFO ] [WORKER ] ${message}`});
      }
      if (path === '/api/logs/events') {
        if (++connections === 3) return new Response('refused', {status:403});
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
            controller.enqueue(new TextEncoder().encode('retry: 100\ndata: changed\n\n'));
          },
          cancel() { stream = undefined; },
        }), {headers:{'Content-Type':'text/event-stream','Cache-Control':'no-cache'}});
      }
      if (path === '/disconnect') {
        await caughtUp;
        stream!.close();
        stream = undefined;
        // The new line is written after the old connection ends, without a push to it.
        message = 'DURING_RESTART';
        return new Response('disconnected');
      }
      if (path === '/result') { report(await request.json()); return new Response('received'); }
      return new Response('missing', {status:404});
    }});
    chrome = launchUnthrottledChrome(server.url.href, 'claude-mem-native-log-reconnect-');
    expect(await reportAfterReady(ready,result,30000)).toEqual({
      recovered:true, autoRefresh:false, messages:['DURING_RESTART'],
    });
    expect(connections).toBe(3);
    expect(reads).toBe(3);
  } finally {
    await chrome?.close();
    server?.stop(true);
  }
}, 80000);
