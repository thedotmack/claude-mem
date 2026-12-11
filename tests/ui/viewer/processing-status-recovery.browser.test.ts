import { expect, it } from 'bun:test';
import {
  FIXTURE_PAGE_HTML, chromeExecutablePath, compileBrowserFixture, failOnCiWithoutChrome,
  htmlResponse, launchChrome, scriptResponse, withTimeout, type OwnedChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for processing-status recovery tests');

for (const scenario of ['focus', 'reconnect', 'stale-response', 'push'] as const) {
  (chromeExecutablePath ? it : it.skip)(`viewer reconciles processing status: ${scenario}`, async () => {
    let finish!: (result: any) => void;
    const result = new Promise<any>(resolve => { finish = resolve; });
    const bundle = compileBrowserFixture(`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {useSSE} from './src/ui/viewer/hooks/useSSE';
      let stream, release, requested=false, settled=false, reads=0, pollTimers=0;
      const originalInterval=window.setInterval.bind(window);
      window.setInterval=(fn,ms,...args)=>{
        if(ms===15000)pollTimers++;
        return originalInterval(fn,ms,...args);
      };
      window.EventSource=class { constructor(){stream=this;} close(){} };
      const originalFetch=window.fetch.bind(window);
      window.fetch=async (url,options)=>{
        if(url!='/api/processing-status')return originalFetch(url,options);
        reads++;requested=true;
        if(${JSON.stringify(scenario)}==='stale-response'){
          await new Promise(resolve=>{release=resolve});settled=true;
          return new Response(JSON.stringify({isProcessing:true,queueDepth:399}));
        }
        return new Response(JSON.stringify({isProcessing:false,queueDepth:0}));
      };
      function Fixture(){
        const status=useSSE({onItemDeleted(){},onSessionDeleted(){},onLiveItem(){}});
        return <output id="status">{JSON.stringify({processing:status.isProcessing})}</output>;
      }
      createRoot(document.getElementById('root')).render(<Fixture/>);
      const wait=async predicate=>{const end=Date.now()+10000;while(!predicate()){
        if(Date.now()>end)throw Error('Status fixture timed out');await new Promise(resolve=>setTimeout(resolve,10));}};
      const current=()=>JSON.parse(document.getElementById('status').textContent);
      const emit=isProcessing=>stream.onmessage({data:JSON.stringify({type:'processing_status',isProcessing})});
      const initial=push=>stream.onmessage({data:JSON.stringify({type:'initial_load',capabilities:{memorySearch:true,processingStatusPush:push}})});
      async function run(){
        await wait(()=>stream?.onmessage);
        stream.onopen();
        initial(${JSON.stringify(scenario)}==='push');
        if(${JSON.stringify(scenario)}==='push'){
          emit(true);await wait(()=>current().processing===true);
          window.dispatchEvent(new Event('focus'));
          document.dispatchEvent(new Event('visibilitychange'));
          stream.onopen();initial(true);emit(false);
          await wait(()=>current().processing===false);
          await originalFetch('/result',{method:'POST',body:JSON.stringify({status:current(),reads,pollTimers})});
          return;
        }
        await wait(()=>requested);
        if(${JSON.stringify(scenario)}==='stale-response'){
          emit(false);release();await wait(()=>settled);
          await new Promise(resolve=>setTimeout(resolve,50));
        }else{
          await wait(()=>current().processing===false);
          emit(true);await wait(()=>current().processing===true);
          if(${JSON.stringify(scenario)}==='focus')window.dispatchEvent(new Event('focus'));
          else {stream.onopen();initial(false);}
          await wait(()=>reads>1 && current().processing===false);
        }
        await originalFetch('/result',{method:'POST',body:JSON.stringify({status:current(),reads})});
      }
      run().catch(error=>originalFetch('/result',{method:'POST',body:JSON.stringify({error:String(error)})}));
    `);
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/fixture.js') return scriptResponse(bundle);
      if (path === '/result') { finish(await request.json()); return new Response('ok'); }
      return htmlResponse(FIXTURE_PAGE_HTML);
    } });
    let chrome: OwnedChrome | undefined;
    try {
      chrome = launchChrome(server.url.href, { profilePrefix: 'claude-mem-processing-status-' });
      const actual = await withTimeout(result, 30000, 'Processing-status browser did not finish');
      expect(actual.error).toBeUndefined();
      expect(actual.status).toEqual({ processing: false });
      if (scenario === 'push') {
        expect(actual.reads).toBe(0);
        expect(actual.pollTimers).toBe(0);
      } else if (scenario !== 'stale-response') expect(actual.reads).toBeGreaterThan(1);
    } finally {
      await chrome?.close();
      server.stop(true);
    }
  }, 75000);
}
