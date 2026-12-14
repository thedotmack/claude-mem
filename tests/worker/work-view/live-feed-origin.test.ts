import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../../src/services/worker/SessionManager.js';
import type { DatabaseManager } from '../../../src/services/worker/DatabaseManager.js';
import { processAgentResponse, snapshotResponseContext } from '../../../src/services/worker/agents/ResponseProcessor.js';
import { handleGeneratorExit } from '../../../src/services/worker/session/GeneratorExitHandler.js';
import { ClassifiedProviderError, CODEX_LOGIN_REQUIRED_CODE, DEFAULT_MODEL_DISABLED_CODE, HOST_MODEL_NOT_SERVED_CODE,
  OWN_MODEL_NOT_SERVED_CODE, SESSION_ENDPOINT_REFUSED_CODE } from '../../../src/services/worker/provider-errors.js';
import { classifyCodexError } from '../../../src/services/worker/CodexProvider.js';
import { OpenRouterProvider, type OpenRouterConfig } from '../../../src/services/worker/OpenRouterProvider.js';
import { OpenAICompatProvider, resolveOpenAICompatConfig, type OpenAICompatConfig } from '../../../src/services/worker/OpenAICompatProvider.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { paidSendBudgetForClaimedBatch } from '../../../src/services/worker/paid-send-budget.js';
import { LiveFeedOrigin, type LiveFeedCompose } from '../../../src/services/work-view/live-feed-origin.js';
import { publishSharedRecords } from '../../../src/services/work-view/shared-record-store.mjs';
import { isSharedProjectionValue } from '../../../src/services/work-view/shared-projection.mjs';
import { WorkFeedReader } from '../../../src/services/work-view/feed-reader.js';
import { listFeedRecords } from '../../../src/services/work-view/feed-index.js';
import { resolveDeliverablesDir } from '../../../src/shared/deliverables.js';
import { MAIN_THREAD_AGENT_ID } from '../../../src/services/sqlite/prompt-storage.js';

const principal = {deviceId:'desk',readerId:'owner'};
const cleanup:Array<() => void|Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
function worker() {
  const defaults = SettingsDefaultsManager.getAllDefaults();
  const settings = {...defaults,CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER:'',CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED:'false'};
  const load = spyOn(SettingsDefaultsManager,'loadFromFile').mockImplementation(() => settings);
  cleanup.push(() => load.mockRestore());
  const mode = ModeManager.getInstance() as unknown as {activeMode:unknown;activeModeId:unknown;loadMode(id:string):unknown};
  const old = [mode.activeMode,mode.activeModeId];
  mode.loadMode('code');
  cleanup.push(() => { [mode.activeMode,mode.activeModeId] = old; });
  const store = new SessionStore(':memory:');
  cleanup.push(() => store.close());
  const {db} = store;
  const origin = new LiveFeedOrigin(db,() => principal,() => {});
  const deps = {liveFeed:origin,getSessionStore:() => store,getCloudSync:() => null,
    getSessionById:(id:number) => store.getSessionById(id)} as unknown as DatabaseManager;
  const manager = new SessionManager(deps);
  const content = 'checkout-request';
  const sid = store.createSDKSession(content,'shop','Fix checkout',undefined,'claude');
  store.ensureMemorySessionIdRegistered(sid,'checkout-memory');
  const first = store.saveUserPrompt(content,1,'Fix checkout',sid,undefined,undefined,undefined,MAIN_THREAD_AGENT_ID);
  db.query('UPDATE user_prompts SET live_owner_input=1 WHERE id=?').run(first);
  const session = manager.initializeSession(sid,undefined,1);
  session.currentProvider = 'openrouter';
  session.memorySessionId = 'checkout-memory';
  const messages = manager.getMessageIterator(sid);
  cleanup.push(async () => { session.abortController.abort(); await messages.return(undefined); manager.removeSessionImmediate(sid); });
  const entries = () => listFeedRecords(db,{...new WorkFeedReader(db,principal).options('feed-entry')}).items
    .flatMap(r => r.kind === 'feed-entry' ? [r.value] : []);
  async function answer(xml:string, compose:LiveFeedCompose, paidSends=1, selectFeedComposer=(model:string): LiveFeedCompose | null => model ? null : compose) {
    const summary = xml.startsWith('<summary>');
    if (summary) manager.queueSummarize(sid,'Saved the checkpoint',session.lastPromptNumber);
    else manager.queueObservation(sid,{tool_name:'Read',tool_input:{},tool_response:'result',prompt_number:session.lastPromptNumber});
    await messages.next();
    const budget = paidSendBudgetForClaimedBatch(session)!;
    for (let i=0; i<paidSends; i++) budget.recordPaidSend();
    session.lastGeneratorSource = summary ? 'summarize' : 'ingest';
    return processAgentResponse(xml,session,deps,manager,undefined,10,null,'OpenRouter',undefined,undefined,
      {...snapshotResponseContext(session),selectFeedComposer});
  }
  return {store,db,deps,origin,manager,session,sid,first,content,settings,entries,answer};
}

describe('fresh origin commits', () => {
  it.each([[1,'applies'],[1,'waived'],[2,'applies'],[2,'waived']] as const)(
    'grounds the checkpoint on prompt %d in its earlier unlinked observation (%s)',async (number,policy) => {
    const w = worker();
    const condition = 'The checkout signoff requirement '+(policy === 'applies' ? 'applies to' : 'was waived for')+' this release.';
    const checkpoint = 'The checkout payment tests passed.';
    const blocked = 'Payment tests passed. Checkout still needs signoff.';
    const cleared = 'Payment tests passed. Signoff was waived for this release.';
    const prompts:string[] = [];
    // Both cases use the same deterministic composer. Only the evidence actually
    // delivered to it can change its wording.
    const compose:LiveFeedCompose = async(prompt,budget) => {
      prompts.push(prompt);
      expect(budget.spentPaidSends).toBe(1);
      budget.recordPaidSend();
      const payload = JSON.parse(prompt.split('\n').at(-1)!);
      const prior = payload.items.find((i:{text:string})=>i.text.startsWith('The checkout signoff requirement'));
      const body = prior?.text.includes('was waived') ? cleared : prior ? blocked : checkpoint;
      return JSON.stringify({token:/\nTOKEN=([^\n]+)/.exec(prompt)![1],entries:[{purpose:'general',
        headline:'Checkout payment tests passed',body,sources:prior ? ['fresh:0',prior.source] : ['fresh:0']}]});
    };
    const otherNumber = number === 1 ? 2 : 1;
    const second = w.store.saveUserPrompt(w.content,2,number === 2 ? 'Verify the payment release' : 'Design a shipping label',w.sid);
    if (number===2) w.manager.initializeSession(w.sid,'Verify the payment release',number);
    await w.answer('<observation><type>discovery</type><title>'+condition+'</title></observation>',compose);
    expect(prompts).toHaveLength(0);
    expect(w.entries()).toEqual([]);
    // A same-project observation on a different request cannot explain this checkpoint.
    const other = w.store.createSDKSession('other-shopping-request','shop','Plan the storefront',undefined,'claude');
    w.store.ensureMemorySessionIdRegistered(other,'other-shopping-memory');
    w.db.query(`INSERT INTO observations(memory_session_id,project,type,title,prompt_number,created_at,created_at_epoch)
      VALUES('other-shopping-memory','shop','discovery','The storefront needs finance approval.',1,'now',1)`).run();
    w.db.query(`INSERT INTO observations(memory_session_id,project,type,title,prompt_number,created_at,created_at_epoch)
      VALUES('checkout-memory','shop','discovery','The shipping label needs approval.',?,'now',1)`).run(otherNumber);
    const saved = w.db.query<{id:number},[string]>('SELECT id FROM observations WHERE title=?').get(condition)!;
    const source = {kind:'observation',device:principal.deviceId,row:String(saved.id)};
    const summary = '<summary><request>Fix checkout</request><completed>'+checkpoint+'</completed></summary>';
    await w.answer(summary,compose);
    await w.answer(summary,compose);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain('storefront needs');
    expect(prompts[0]).not.toContain('shipping label needs');
    expect(w.entries()).toHaveLength(1);
    expect(w.entries()[0].body).toBe(policy === 'applies' ? blocked : cleared);
    expect(w.entries()[0].evidence).toContainEqual(source);
    expect(w.entries()[0].request).toEqual({kind:'prompt',device:principal.deviceId,row:String(w.first)});
    expect(w.entries()[0].evidence).toContainEqual({kind:'prompt',device:principal.deviceId,row:String(number === 2 ? second : w.first)});
    // Revocation of the background source withdraws wording derived from it.
    w.db.query('DELETE FROM observations WHERE id=?').run(saved.id);
    expect(w.entries()).toEqual([]);
  });

  it.each(['discovery first','feature first','summary only'])('uses observations saved before the live transaction (%s)',async order=>{
    const w = worker();
    const prompts:string[][] = [];
    const compose:LiveFeedCompose = async(prompt,budget)=>{
      budget.recordPaidSend();
      const items = JSON.parse(prompt.split('\n').at(-1)!).items as {role:string;text:string}[];
      prompts.push(items.filter(item=>item.role==='Earlier saved observation').map(item=>item.text));
      return JSON.stringify({token:/\nTOKEN=([^\n]+)/.exec(prompt)![1],entries:[]});
    };
    const observation = (type:string,title:string)=>`<observation><type>${type}</type><title>${title}</title></observation>`;
    const prior = 'Release requires signoff.';
    await w.answer(observation('discovery',prior),compose);
    if (order==='summary only') {
      const afterCommit = spyOn(w.store,'notifySearchDocumentsSaved').mockImplementation((_ids,summaryId)=>{
        w.db.query(`INSERT INTO observations(memory_session_id,project,type,title,prompt_number,created_at,created_at_epoch)
          SELECT memory_session_id,project,'discovery','Later observation at the same time',prompt_number,created_at,created_at_epoch
          FROM session_summaries WHERE id=?`).run(summaryId!);
      });
      try { await w.answer('<summary><request>Release</request><completed>Checkout passed.</completed></summary>',compose); }
      finally { afterCommit.mockRestore(); }
      expect(w.db.query('SELECT count(*) AS n FROM observations').get()).toEqual({n:2});
    } else {
      const repeat = observation('discovery','Checkout also requires a merchant account.');
      await w.answer(repeat,compose);
      const fresh = observation('feature','Checkout passed.');
      const sibling = observation('discovery','A payment condition changed.');
      await w.answer(repeat+(order==='feature first' ? fresh+sibling : sibling+fresh),compose);
      expect(w.db.query('SELECT count(*) AS n FROM observations').get()).toEqual({n:4});
    }
    expect(prompts).toEqual([[prior]]);
  });

  it('writes checkout developments with the browser closed, using only the accepted turn’s leftover budget',async () => {
    const w = worker();
    const sent:string[] = [];
    const compose:LiveFeedCompose = async(prompt,budget) => {
      expect(budget.spentPaidSends).toBe(1);
      budget.recordPaidSend(); sent.push(prompt);
      const token = /\nTOKEN=([^\n]+)/.exec(prompt)![1];
      const title = sent.length === 1 ? 'Checkout is ready for review' : 'Payment timeout covered';
      return JSON.stringify({token,entries:sent.length === 2 ? [] : [{purpose:'general',headline:title,body:title+'.',sources:['fresh:0']}]});
    };
    const obs = (kind:string,title:string) => `<observation><type>${kind}</type><title>${title}</title></observation>`;
    for (let i=0;i<5;i++) await w.answer(obs('discovery','Examined checkout step '+i),compose);
    expect(sent).toHaveLength(0);
    const fix = obs('bugfix','Checkout is ready for review');
    await w.answer(fix,compose);
    await w.answer(fix,compose);
    const summary = '<summary><request>Fix checkout</request><completed>Checkout fixed and ready for review</completed></summary>';
    await w.answer(summary,compose);
    await w.answer(summary,compose);
    expect(sent).toHaveLength(2);
    expect(w.entries().map(e=>e.headline)).toEqual(['Checkout is ready for review']);
    expect(w.session.conversationHistory.some(m=>m.content.includes('TOKEN='))).toBe(false);
    await w.answer(obs('bugfix','Payment timeout covered'),compose);
    expect(w.entries().map(e=>e.headline).sort()).toEqual(['Checkout is ready for review','Payment timeout covered']);
    expect(w.db.query('SELECT count(*) AS n FROM observations').get()).toEqual({n:7});
  });

  it('declines exhausted, disabled and repeated ambiguous decisions while preserving source rows',async () => {
    const w = worker();
    let calls = 0;
    const fail:LiveFeedCompose = async(_,budget) => { budget.recordPaidSend(); calls++; throw new Error('ambiguous timeout'); };
    const xml = (s:string) => `<summary><request>Checkout</request><completed>${s}</completed></summary>`;
    await w.answer(xml('Card payments tested'),fail,2);
    w.settings.CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER = 'off';
    await w.answer(xml('Cash payments tested'),fail);
    expect(calls).toBe(0);
    w.settings.CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER = '';
    await w.answer(xml('Owner review ready'),fail);
    await w.answer(xml('Owner review ready'),fail);
    expect(calls).toBe(1);
    expect(w.entries()).toEqual([]);
    expect(w.db.query('SELECT completed FROM session_summaries').get()).toEqual({completed:'Owner review ready'});
    await w.answer(xml('Regression suite complete'),fail);
    expect(calls).toBe(2);
  });

  for (const providerName of ['openrouter','openai-compatible'] as const) {
    for (const servedModel of [undefined,'test/served']) {
      it(`pins the optional ${providerName} request to ${servedModel ?? 'the primary model'} without an override`,async () => {
        const w = worker();
        const config = {apiKey:'fixture',apiKeys:['fixture'],model:'test/primary'};
        const fallback = 'test/secondary';
        const routerUrl = 'https://openrouter.ai/api/v1/chat/completions';
        const compatUrl = 'https://test.invalid/v1/chat/completions';
        class Router extends OpenRouterProvider {
          protected getConfig() { return {...config,apiUrl:routerUrl,fallbackModels:[fallback]}; }
        }
        class Compat extends OpenAICompatProvider {
          protected getConfig() { return {...resolveOpenAICompatConfig(),...config,apiUrl:compatUrl}; }
        }
        w.settings.CLAUDE_MEM_PROVIDER = providerName;
        w.settings.CLAUDE_MEM_OBSERVE_BARE_PROMPTS = 'false';
        w.settings.CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW = '100000';
        w.settings.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS = fallback;
        w.settings.CLAUDE_MEM_WORK_VIEW_COPY_MODEL = '';
        w.session.currentProvider = providerName;
        const provider = providerName === 'openrouter' ? new Router(w.deps,w.manager) : new Compat(w.deps,w.manager);
        const messages = w.manager.getMessageIterator(w.sid);
        const iterator = spyOn(w.manager,'getMessageIterator').mockImplementation(async function*() {
          for await (const message of messages) { yield message; return; }
        });
        cleanup.push(() => iterator.mockRestore());
        const requests:Array<{url:string;model?:string;models?:string[]}> = [];
        const fetchStub = spyOn(globalThis,'fetch').mockImplementation((async (url:unknown, init:RequestInit) => {
          const body = JSON.parse(String(init.body));
          requests.push({url:String(url),model:body.model,models:body.models});
          const answer = requests.length > 1 ? '{}' : servedModel
            ? '<observation><type>bugfix</type><title>Reconciled the refund ledger</title></observation>'
            : '<summary><request>Audit checkout</request><completed>Reconciled the refund ledger</completed></summary>';
          return Response.json({model:servedModel,choices:[{message:{content:answer},finish_reason:'stop'}]});
        }) as typeof fetch);
        cleanup.push(() => fetchStub.mockRestore());
        if (servedModel) w.manager.queueObservation(w.sid,{tool_name:'Write',tool_input:{},tool_response:'Fixed refunds',prompt_number:1});
        else w.manager.queueSummarize(w.sid,'Refunds fixed',1);
        await provider.startSession(w.session);
        const url = providerName === 'openrouter' ? routerUrl : compatUrl;
        expect(requests).toEqual([
          providerName === 'openrouter' ? {url,models:[config.model,fallback],model:undefined} : {url,model:config.model,models:undefined},
          {url,model:servedModel ?? config.model,models:undefined},
        ]);
      });
    }
  }

  it('honors an explicit provider and pinned model before claiming a cause, including tier aliases and fallback routes',async () => {
    const w = worker();
    class Router extends OpenRouterProvider { select(config: OpenRouterConfig, model:string) { return this.feedComposer(w.session,config,model); } }
    const compatibleModels:string[] = [];
    class Compat extends OpenAICompatProvider {
      select(config: OpenAICompatConfig, model:string) { return this.feedComposer(w.session,config,model); }
      protected async queryChatCompletions(...args:Parameters<OpenAICompatProvider['queryChatCompletions']>):Promise<never> {
        compatibleModels.push(args[3].model);
        throw new ClassifiedProviderError('copy model unavailable',{kind:'unrecoverable',code:OWN_MODEL_NOT_SERVED_CODE,cause:null});
      }
    }
    const router = new Router({getSessionStore:() => w.store} as DatabaseManager,w.manager);
    const compat = new Compat({} as DatabaseManager,w.manager);
    const config = {apiKey:'fixture',apiKeys:['fixture'],apiUrl:'https://openrouter.ai/api/v1/chat/completions',
      model:'test/observer',fallbackModels:['test/fallback']};
    const requests:Record<string,unknown>[] = [];
    const fetchStub = spyOn(globalThis,'fetch').mockImplementation((async (_:unknown, init:RequestInit) => {
      requests.push(JSON.parse(String(init.body)));
      return Response.json({model:'test/copy',choices:[{message:{content:'{}'},finish_reason:'stop'}]});
    }) as typeof fetch);
    cleanup.push(() => fetchStub.mockRestore());
    w.settings.CLAUDE_MEM_WORK_VIEW_COPY_MODEL = '$TIER:fast';
    w.settings.CLAUDE_MEM_TIER_FAST_MODEL = 'test/copy';
    const claimCount = () => w.db.query('SELECT count(*) AS n FROM work_feed_spent_causes').get();
    const report = (result:string) => '<summary><request>Checkout</request><completed>' + result + '</completed></summary>';
    const unused: LiveFeedCompose = async () => { throw new Error('unexpected default model'); };
    w.settings.CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER = 'openai-compatible';
    await w.answer(report('fixed taxes'),unused,1,model=>router.select(config,model));
    w.session.currentProvider = 'openai-compatible';
    const compatConfig = {...resolveOpenAICompatConfig(),apiKey:'fixture',apiKeys:['fixture'],
      apiUrl:'https://feed-test.invalid/v1/chat/completions',model:'test/observer'};
    await w.answer(report('fixed refunds'),unused,1,model=>compat.select({...compatConfig,defaultDisabled:true},model));
    w.session.currentProvider = 'openrouter';
    w.settings.CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER = 'openrouter';
    await w.answer(report('fixed discounts'),unused,1,model=>router.select({...config,apiUrl:'https://cmem.ai/api/inference/v1/chat/completions'},model));
    expect(requests).toHaveLength(0);
    expect(claimCount()).toEqual({n:0});
    await w.answer(report('fixed payouts'),unused,1,model=>router.select(config,model));
    expect(requests).toHaveLength(1);
    expect(requests[0].model).toBe('test/copy');
    expect(requests[0].models).toBeUndefined();
    expect(claimCount()).not.toEqual({n:0});
    w.session.currentProvider = 'openai-compatible';
    w.settings.CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER = 'openai-compatible';
    w.settings.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS = 'other-model';
    await expect(w.answer(report('fixed international taxes'),unused,1,model=>compat.select(compatConfig,model))).rejects.toThrow('copy model unavailable');
    expect(compatibleModels).toEqual(['test/copy']);
  });

  for (const error of [
    ...['quota_exhausted','auth_invalid'].map(kind => new ClassifiedProviderError('provider refused',{kind,cause:null})),
    ...[SESSION_ENDPOINT_REFUSED_CODE,HOST_MODEL_NOT_SERVED_CODE,OWN_MODEL_NOT_SERVED_CODE,DEFAULT_MODEL_DISABLED_CODE]
      .map(code => new ClassifiedProviderError('endpoint refused the request',{kind:'unrecoverable',code,cause:null})),
    classifyCodexError(Object.assign(new Error('Codex login required'),{code:CODEX_LOGIN_REQUIRED_CODE})),
  ]) {
    it(`follows the normal ${error.code ?? error.kind} discard if the isolated feed call gets refused`,async () => {
      const w = worker();
      const refuse:LiveFeedCompose = async () => {
        w.manager.queueObservation(w.sid,{tool_name:'Read',tool_input:{},tool_response:'next queued input'});
        throw error;
      };
      await expect(w.answer('<summary><request>Fix checkout</request><completed>Tests passed</completed></summary>',refuse)).rejects.toBe(error);
      expect(w.session.abortController.signal.aborted).toBe(true);
      await handleGeneratorExit(w.session,w.session.abortReason,{sessionManager:w.manager,completionHandler:{} as never});
      expect(w.manager.getTotalQueueDepth()).toBe(0);
      expect(w.db.query('SELECT completed FROM session_summaries').get()).toEqual({completed:'Tests passed'});
      expect(w.entries()).toEqual([]);
    });
  }

  it('ties a reviewed owner decision to its actual group and clears it after resolution',() => {
    const w = worker();
    const conversation = JSON.stringify(['conversation','claude',w.content]), key = 'g_0123456789ab';
    const publish = (updates: Parameters<typeof publishSharedRecords>[1]['updates']) =>
      publishSharedRecords(w.db,{deviceId:principal.deviceId,project:'shop',validateValue:isSharedProjectionValue,updates});
    const cited = {kind:'prompt',device:principal.deviceId,row:String(w.first)};
    const review = {groupId:key,percent:90,state:'in-progress',checkedAt:'2026-01-01T01:00:00Z',summary:'Ready for review',evidence:[cited]};
    publish([{kind:'group',key,value:{group:{title:'Checkout fix',anchor:conversation,projectRoot:'shop'},members:[conversation]}},
      {kind:'progress',key,value:{...review,state:'in-progress',ownerMove:{what:'Review the checkout change.',since:'2026-01-01'}}}]);
    w.origin.progressReview(key,'2');
    expect(w.entries()).toEqual([]);
    w.origin.progressReview(key,'1');
    expect(w.entries()[0]?.ownerAction?.text).toBe('Review the checkout change.');
    publish([{kind:'progress',key,value:{...review,state:'shipped',percent:100,checkedAt:'2026-01-02T01:00:00Z',summary:'The owner accepted the fix.'}}]);
    w.origin.progressReview(key,'2');
    expect(w.entries()).toHaveLength(2);
    expect(w.entries().filter(e=>e.ownerAction)).toHaveLength(0);
  });

  it('records a changed attested direction and only actual task transitions',() => {
    const w = worker();
    const prompt = w.store.saveUserPrompt(w.content,2,'focus on refunds first',w.sid,undefined,undefined,undefined,MAIN_THREAD_AGENT_ID);
    w.origin.ownerDirection(prompt);
    expect(w.entries()).toEqual([]);
    w.db.query('UPDATE user_prompts SET live_owner_input=1 WHERE id=?').run(prompt);
    w.origin.ownerDirection(prompt);
    w.origin.ownerDirection(prompt);
    const task = (status:string) => {
      const id = w.store.appendWorkStateEntry({project:'shop',listName:'checkout tasks',fields:{task:'Refund reconciliation',status}});
      w.origin.workState(id);
    };
    task('open'); task('done'); task('done');
    expect(w.entries().map(e=>e.headline).sort()).toEqual(['Refund reconciliation','The owner changed the requested work']);
    expect(w.entries().find(e=>e.headline==='Refund reconciliation')?.body).toContain('open to done');
  });

  it('requires matching bytes for a captured file, and keeps replayed metadata inert',async () => {
    const w = worker();
    const folder = mkdtempSync(join(tmpdir(),'feed-origin-file-'));
    const old = process.env.CLAUDE_MEM_DATA_DIR;
    process.env.CLAUDE_MEM_DATA_DIR = folder;
    cleanup.push(() => {
      if (old === undefined) delete process.env.CLAUDE_MEM_DATA_DIR; else process.env.CLAUDE_MEM_DATA_DIR = old;
      rmSync(folder,{recursive:true,force:true});
    });
    const root = resolveDeliverablesDir();
    mkdirSync(root,{recursive:true});
    const path = join(root,'checklist.md');
    writeFileSync(path,'fake');
    const id = w.store.recordDeliverable({project:'shop',platformSource:'claude',contentSessionId:w.content,
      title:'Checkout checklist',kind:'document',sourcePath:path,bucketPath:path,bytes:4,
      sha256:createHash('sha256').update('real').digest('hex'),declared:false,occurredAtEpoch:Date.now()}).id;
    expect(w.entries()).toEqual([]);
    await w.origin.verifiedDeliverable(id);
    expect(w.entries()).toEqual([]);
    writeFileSync(path,'real');
    await w.origin.verifiedDeliverable(id); await w.origin.verifiedDeliverable(id);
    expect(w.entries()).toHaveLength(1);
    expect(w.entries()[0].assetIds).toHaveLength(1);
    expect(w.entries()[0].ownerAction).toBeUndefined();
    const heads = w.db.query<{kind:string;batch:string;value:string},[]>(`
      SELECT h.kind,json_extract(e.fields,'$.batch') AS batch,json_extract(e.fields,'$.payload') AS value
      FROM work_feed_heads h JOIN work_state_entries e ON e.id=h.source_id
      WHERE h.kind IN ('feed-asset','feed-entry') ORDER BY h.kind`).all();
    expect(heads.map(head => head.kind)).toEqual(['feed-asset','feed-entry']);
    expect(heads[0].batch).toBe(heads[1].batch);
    expect(JSON.parse(heads[0].value).availability).toBe('origin-only');
    expect(heads[0].value).not.toContain(path);
  });
});
