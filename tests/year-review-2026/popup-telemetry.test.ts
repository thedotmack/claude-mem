import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { panelOutcome } from '../../src/cli/wrapped-panel';

test('only native display and action results count as impressions', () => {
  for (const value of ['', 'skip', 'ready', 'error', 'private prompt', 'open\nthread']) {
    expect(panelOutcome(value)).toBeNull();
  }
  expect(['shown', 'dismiss', 'open', 'thread'].map(panelOutcome))
    .toEqual(['closed', 'dismissed', 'view_recap', 'support_x']);
});

test('one anonymous event per displayed panel with no local stats and a consent-gated trial label', async () => {
  const home = mkdtempSync(join(tmpdir(), 'panel-telemetry-'));
  const events: any[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req) { events.push(await req.json()); return new Response('ok'); },
  });
  try {
    const entry = join(import.meta.dir, '../../src/cli/wrapped-panel.ts');
    // Isolate consent and the transport from both the test runner and real profiles.
    const run = async (choice: string, extra: Record<string, string> = {}, desktop = true) => {
      const input = desktop
        ? ['com.openai.codex', '$claude-mem:2026', 'PRIVATE', '1234567 memories', 'compact']
        : ['WindowsTerminal', '/2026', 'PRIVATE', '1234567 memories', ''];
      const code = `import { runWrappedPanel } from ${JSON.stringify(entry)};
        await runWrappedPanel(${JSON.stringify(input)}, (_, report) => {
          if (process.env.OPT_OUT_AT_CLOSE) process.env.DO_NOT_TRACK = '1';
          console.log(report(${JSON.stringify(choice)}), report(${JSON.stringify(choice)}));
        });`;
      const proc = Bun.spawn([process.execPath, '--no-env-file', '-e', code], {
        env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, CLAUDE_MEM_DATA_DIR: home,
          CLAUDE_MEM_TELEMETRY_KEY: 'fake', CLAUDE_MEM_TELEMETRY_HOST: server.url.origin, ...extra },
        stdout: 'pipe', stderr: 'pipe',
      });
      const result = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      return result.trim();
    };
    expect(await run('open')).toBe('true false');
    expect(await run('thread', {}, false)).toBe('true false');
    expect(await run('shown')).toBe('true false');
    expect(await run('dismiss')).toBe('true false');
    expect(await run('skip')).toBe('false false');
    for (const env of [{DO_NOT_TRACK:'1'}, {CLAUDE_MEM_TELEMETRY:'0'}, {OPT_OUT_AT_CLOSE:'1'},
      {CI:'1'}, {CMEM_REVIEW_NO_OPEN:'1'}]) {
      expect(await run('open', env)).toBe('false false');
    }
    writeFileSync(join(home, 'telemetry.json'), JSON.stringify({enabled:false,installId:'test'}));
    expect(await run('open')).toBe('false false');
    writeFileSync(join(home, 'telemetry.json'), '{');
    expect(await run('thread')).toBe('false false');
    expect(events).toHaveLength(4);
    expect(new Set(events.map(e => e.distinct_id)).size).toBe(1);
    expect(events[0].distinct_id).toBeTruthy();
    for (const e of events) {
      expect(e.event).toBe('wrapped_2026_popup_shown');
      expect(e.properties.$process_person_profile).toBe(false);
      expect(JSON.stringify(e)).not.toMatch(/PRIVATE|1234567|memories|com\.openai|panel-telemetry-/);
    }
    expect(events[0].properties).toMatchObject({outcome:'view_recap',offer_surface:'desktop',ide:'codex',trigger:'compact'});
    expect(events[1].properties).toMatchObject({outcome:'support_x',offer_surface:'terminal',ide:'claude-code',trigger:'startup'});
  } finally {
    server.stop(true);
    rmSync(home, {recursive:true, force:true});
  }
}, 30000);

test('delivery reports use closed codes, one visible outcome, and the same anonymous id', async () => {
  const home = mkdtempSync(join(tmpdir(), 'delivery-telemetry-'));
  const events: any[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req) { events.push(await req.json()); return new Response('ok'); },
  });
  try {
    const entry = join(import.meta.dir, '../../src/cli/wrapped-panel.ts');
    const proc = Bun.spawn([process.execPath, '--no-env-file', '-e', `
      import { runWrappedPanel, reportDelivery } from ${JSON.stringify(entry)};
      const args = ['Claude','/2026','PRIVATE','12345 memories','','prepare'];
      import { mkdirSync, rmdirSync } from 'node:fs';
      import { join } from 'node:path';
      const lock = join(process.env.CLAUDE_MEM_DATA_DIR, 'telemetry.json.lock');
      mkdirSync(lock);
      setTimeout(() => rmdirSync(lock), 25);
      await reportDelivery(args,'cooldown');
      await reportDelivery(args,'PRIVATE');
      await runWrappedPanel(args,async()=> 'no_window');
      await runWrappedPanel(args,async()=> 'PRIVATE');
      await runWrappedPanel(args,async(_,note)=>{ note('visible','single'); note('visible','single'); await Bun.sleep(60); note('thread','single'); return 'not_visible'; });
      process.env.DO_NOT_TRACK='1';
      await runWrappedPanel(args,async()=> 'not_foreground');
      await reportDelivery(args,'empty');
    `], { env: { PATH:process.env.PATH, HOME:home, USERPROFILE:home, CLAUDE_MEM_DATA_DIR:home,
      CLAUDE_MEM_TELEMETRY_KEY:'fake',CLAUDE_MEM_TELEMETRY_HOST:server.url.origin }});
    expect(await proc.exited).toBe(0);
    expect(events.map(e=>[e.event, e.properties.outcome])).toEqual([
      ['wrapped_2026_delivery','cooldown'], ['wrapped_2026_delivery','no_window'], ['wrapped_2026_delivery','visible'],
      ['wrapped_2026_popup_shown','support_x'],
    ]);
    expect(events.slice(2).map(e=>e.properties.wrapped_layout)).toEqual(['single','single']);
    expect(events[0].properties.wrapped_layout).toBeUndefined();
    expect(events.every(e=>e.properties.delivery_version==='v2')).toBe(true);
    expect(new Set(events.map(e=>e.distinct_id)).size).toBe(1);
    expect(JSON.stringify(events)).not.toMatch(/PRIVATE|12345 memories/);
  } finally {
    server.stop(true);
    rmSync(home,{recursive:true,force:true});
  }
});

test('live actions require explicit telemetry consent and forward only one copy of each action', async () => {
  const home = mkdtempSync(join(tmpdir(), 'recap-actions-'));
  const events: any[] = [];
  const server = Bun.serve({
    hostname:'127.0.0.1',port:0,
    async fetch(req) { events.push(await req.json()); return new Response('ok'); },
  });
  try {
    const entry = join(import.meta.dir, '../../src/cli/wrapped-actions.ts');
    const proc = Bun.spawn([process.execPath, '--no-env-file', '-e', `
      import { liveActions } from ${JSON.stringify(entry)};
      import assert from 'node:assert/strict';
      assert.equal(await liveActions('popup'),undefined);
      process.env.CLAUDE_MEM_TELEMETRY='1';
      assert.equal(await liveActions('PRIVATE'),undefined);
      const relay=await liveActions('popup',3500);
      try {
        const post=(key,origin='null',body='')=>fetch(relay.endpoint+'/'+key,{method:'POST',headers:{origin},body});
        assert.equal((await post('PRIVATE')).status,404);
        assert.equal((await post('support_x','null','PRIVATE')).status,404);
        assert.equal((await post('support_x','https://example.org')).status,404);
        assert.equal((await post('cards_seen')).status,204);
        assert.equal((await post('cards_seen')).status,204);
        await Bun.sleep(70);
        process.env.DO_NOT_TRACK='1';
        await post('support_x');
        await Bun.sleep(60);
      } finally { relay.close() }
    `],{env:{HOME:home,USERPROFILE:home,PATH:process.env.PATH,CLAUDE_MEM_DATA_DIR:home,
      CLAUDE_MEM_TELEMETRY_KEY:'fake',CLAUDE_MEM_TELEMETRY_HOST:server.url.origin}});
    expect(await proc.exited).toBe(0);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('wrapped_2026_action');
    expect(events[0].properties).toMatchObject({trigger:'popup',outcome:'cards_seen',$process_person_profile:false});
    expect(JSON.stringify(events)).not.toMatch(/PRIVATE|127\.0\.0\.1|recap-actions-/);
  } finally {
    server.stop(true);
    rmSync(home,{recursive:true,force:true});
  }
});
