import { expect, it } from 'bun:test';
import { createGate, SESSION_COOKIE } from '../src/gate.js';
import { signToken } from '../src/token.js';

it('forwards an authenticated same-origin Feed instruction save through the hosted gate',async () => {
  const secret='fixture'.repeat(8), origin='https://viewer.test', upstream='http://127.0.0.1:37777';
  const sent:Request[]=[];
  const gate=createGate({secret,ownerUserId:'owner',publicOrigin:origin,upstreamOrigin:upstream,signInUrl:origin,
    fetchImpl:(async (input,init) => {
      sent.push(new Request(input,init));
      return Response.json({id:'created',revision:'1'});
    }) as typeof fetch});
  const post=(sub:string,source:string,path='/api/work-view/feed/definitions') => gate(new Request(origin+path,{
    method:'POST',body:'{}',headers:{'Content-Type':'application/json',Origin:source,'Idempotency-Key':'7f122ecf-ca50-4d44-aecd-9575ff23ec76',
      Cookie:SESSION_COOKIE+'='+signToken(secret,{sub,aud:'session',exp:Math.floor(Date.now()/1000)+60})}}));
  expect((await post('other',origin)).ok).toBe(false);
  expect((await post('owner','https://other.test')).status).toBe(403);
  expect((await post('owner',origin,'/api/work-view/feed/entries')).status).toBe(403);
  expect(sent).toHaveLength(0);
  expect((await post('owner',origin)).status).toBe(200);
  expect(sent).toHaveLength(1);
  expect(sent[0].url).toBe(upstream+'/api/work-view/feed/definitions');
  expect(sent[0].headers.get('Origin')).toBe(upstream);
  expect(sent[0].headers.get('Idempotency-Key')).toBe('7f122ecf-ca50-4d44-aecd-9575ff23ec76');
  expect(sent[0].headers.get('Cookie')).toBeNull();
});
