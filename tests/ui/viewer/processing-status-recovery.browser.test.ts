import { expect, it } from 'bun:test';
import {
  FIXTURE_PAGE_HTML, chromeExecutablePath, compileBrowserFixture, failOnCiWithoutChrome,
  htmlResponse, launchChrome, scriptResponse, withTimeout, type OwnedChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for processing-status recovery tests');

(chromeExecutablePath ? it : it.skip)('viewer consumes processing snapshots and mutations without status polling', async () => {
  let finish!: (result: any) => void;
  const result = new Promise<any>(resolve => { finish = resolve; });
  const bundle = compileBrowserFixture(`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {useSSE} from './src/ui/viewer/hooks/useSSE';
    const streams=[], intervals=[];
    let reads=0;
    window.EventSource=class { constructor(){streams.push(this);} close(){} };
    const originalInterval=window.setInterval.bind(window);
    window.setInterval=(callback,delay,...args)=>{
      intervals.push({callback,delay,args});
      return originalInterval(callback,delay,...args);
    };
    const originalFetch=window.fetch.bind(window);
    window.fetch=async (url,options)=>{
      if(url!='/api/processing-status')return originalFetch(url,options);
      reads++;
      return new Response(JSON.stringify({isProcessing:true,queueDepth:399}));
    };
    function Fixture(){
      const status=useSSE({onItemDeleted(){},onSessionDeleted(){},onLiveItem(){}});
      return <output id="status">{JSON.stringify({processing:status.isProcessing,connected:status.isConnected})}</output>;
    }
    createRoot(document.getElementById('root')).render(<Fixture/>);
    const wait=async predicate=>{const end=Date.now()+10000;while(!predicate()){
      if(Date.now()>end)throw Error('Status fixture timed out');await new Promise(resolve=>setTimeout(resolve,10));}};
    const current=()=>JSON.parse(document.getElementById('status').textContent);
    const emit=(stream,isProcessing)=>stream.onmessage({data:JSON.stringify({type:'processing_status',isProcessing})});
    async function run(){
      await wait(()=>streams[0]?.onmessage);
      const first=streams[0];
      first.onopen();emit(first,true);
      await wait(()=>current().connected && current().processing);
      // Exercise every registered recurring callback, and focus/visibility.
      for(const {callback,args} of intervals)callback(...args);
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise(resolve=>setTimeout(resolve,50));
      if(reads!==0 || !current().processing)throw Error('quiet stream polled or lost status');
      emit(first,false);
      await wait(()=>!current().processing);
      first.onerror(new Error('network'));
      await wait(()=>!current().connected && streams[1]?.onmessage);
      const second=streams[1];
      second.onopen();emit(second,true);
      await wait(()=>current().connected && current().processing);
      emit(first,false);
      await new Promise(resolve=>setTimeout(resolve,50));
      if(!current().processing)throw Error('obsolete connection overwrote live status');
      emit(second,false);
      await wait(()=>!current().processing);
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
    expect(actual.status).toEqual({ processing: false, connected: true });
    expect(actual.reads).toBe(0);
  } finally {
    await chrome?.close();
    server.stop(true);
  }
}, 75000);
