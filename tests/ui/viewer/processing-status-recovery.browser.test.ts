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
    const capabilities = {liveProcessingStatus:true};
    let reads=0;
    let holdRead=false;
    let releaseRead;
    let completedReads=0;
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
      if(holdRead)await new Promise(resolve=>{releaseRead=resolve;});
      completedReads++;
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
    const initial=(stream,capabilities)=>stream.onmessage({data:JSON.stringify({type:'initial_load',projects:[],capabilities})});
    const emit=(stream,isProcessing)=>stream.onmessage({data:JSON.stringify({type:'processing_status',isProcessing})});
    async function run(){
      await wait(()=>streams[0]?.onmessage);
      const first=streams[0];
      first.onopen();initial(first,capabilities);emit(first,true);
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
      second.onopen();initial(second,capabilities);emit(second,true);
      await wait(()=>current().connected && current().processing);
      emit(first,false);
      await new Promise(resolve=>setTimeout(resolve,50));
      if(!current().processing)throw Error('obsolete connection overwrote live status');
      emit(second,false);
      await wait(()=>!current().processing);
      const liveReads=reads;
      // Reconnect to a snapshot-only runtime; its queue can change without SSE.
      second.onerror(new Error('legacy restart'));
      await wait(()=>streams[2]?.onmessage);
      const legacy=streams[2];legacy.onopen();initial(legacy,undefined);emit(legacy,false);
      const legacyTick=intervals.find(item=>item.delay===15000);
      if(!legacyTick)throw Error('legacy status reconciliation not started');
      legacyTick.callback(...legacyTick.args);
      await wait(()=>reads===1 && current().processing);
      // An in-flight legacy response must not overwrite a newer frame, even
      // if the underlying fetch ignores abort signals.
      holdRead=true;
      legacyTick.callback(...legacyTick.args);
      await wait(()=>reads===2 && typeof releaseRead==='function');
      emit(legacy,false);
      await wait(()=>!current().processing);
      releaseRead();releaseRead=undefined;
      await wait(()=>completedReads===2);
      await new Promise(resolve=>setTimeout(resolve,50));
      if(current().processing)throw Error('late HTTP response overwrote newer frame');
      // Also hold a legacy read across reconnect to a live producer.
      legacyTick.callback(...legacyTick.args);
      await wait(()=>reads===3 && typeof releaseRead==='function');
      legacy.onerror(new Error('live restart'));
      await wait(()=>streams[3]?.onmessage);
      const live=streams[3];live.onopen();initial(live,capabilities);emit(live,false);
      await wait(()=>current().connected && !current().processing);
      releaseRead();releaseRead=undefined;
      await wait(()=>completedReads===3);
      legacyTick.callback(...legacyTick.args);
      await new Promise(resolve=>setTimeout(resolve,50));
      if(current().processing)throw Error('late legacy response overwrote live snapshot');
      await originalFetch('/result',{method:'POST',body:JSON.stringify({status:current(),reads,liveReads})});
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
    expect(actual.liveReads).toBe(0);
    expect(actual.reads).toBe(3);
  } finally {
    await chrome?.close();
    server.stop(true);
  }
}, 75000);
