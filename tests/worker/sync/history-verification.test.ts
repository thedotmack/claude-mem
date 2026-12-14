import {describe, expect, it} from 'bun:test';
import {classifyHistoryPage,type HistoryIdentity} from '../../../src/services/sync/HistoryVerification.js';
const h='a'.repeat(43), op='b'.repeat(43), d='native';
const local:HistoryIdentity={id:'observation:'+'c'.repeat(43),kind:'observation',origin_local_id:'1',created_at_epoch:'1000',revision:'1',payloadHash:h,operationHash:op};
const content={kind:local.kind,origin_local_id:'1',origin_device_id:d,entity_rev:'1',payload_sha256:h,deleted:false,hub_epoch:'9',hub_seq:'4'};
const head={entity_rev:'1',operation_sha256:op,seq:'4'};
const proof=(item:Record<string,unknown>)=>({epoch:'9',head_seq:'4',items:[{id:local.id,content:null,head:null,possible_alias:false,...item}]});
const state=(item:Record<string,unknown>)=>classifyHistoryPage([local],proof(item),'9',d).states.get(local.id);
describe('full native history verification',()=>{
  it('verifies canonical operation AND projection, never a receipt alone',()=>{
    expect(state({content,head})).toBe('verified');
    expect(state({head})).toBe('projection_incomplete');
    expect(state({content})).toBe('projection_incomplete');
    expect(state({content:{...content,hub_seq:'0',hub_epoch:'0'}})).toBe('legacy_projection');
    expect(state({content:{...content,payload_sha256:'z'.repeat(43)},head})).toBe('conflict');
  });
  it('does not restore known deletion, possible alias or newer content',()=>{
    expect(state({content:{...content,deleted:true},head})).toBe('tombstoned');
    expect(state({possible_alias:true})).toBe('possible_alias');
    expect(state({content:{...content,entity_rev:'2'},head})).toBe('remote_newer');
    expect(state({})).toBe('missing');
  });
  it('fails closed on partial, stale, duplicated, cross-device and impossible replies',()=>{
    expect(()=>classifyHistoryPage([local],{...proof({}),items:[]},'9',d)).toThrow();
    expect(()=>classifyHistoryPage([local],proof({}),'8',d)).toThrow();
    expect(()=>state({content:{...content,origin_device_id:'foreign'},head})).toThrow();
    expect(()=>state({content,head:{...head,seq:'5'}})).toThrow();
    expect(()=>classifyHistoryPage([local,local],{...proof({}),items:[proof({}).items[0],proof({}).items[0]]},'9',d)).toThrow();
  });
});
