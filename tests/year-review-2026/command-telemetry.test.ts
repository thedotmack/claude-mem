import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fill, schema } from './fixture.mjs';

test('the shared launcher reports one attempt and one private result across entry points', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wrapped-command-'));
  const events: {event: string; properties: Record<string, unknown>; distinct_id: string}[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req) { events.push(await req.json()); return new Response('ok'); },
  });
  try {
    const skill = join(root, 'plugin/skills/2026');
    const hook = join(root, 'plugin/scripts/hook-service.cjs');
    const done = join(root, 'reported');
    const src = join(import.meta.dir, '../../src/cli/wrapped-command.ts');
    cpSync(join(import.meta.dir, '../../plugin/skills/2026'), skill, { recursive: true });
    mkdirSync(join(root, 'plugin/scripts'), { recursive: true });
    // Use the source reporter before release builds regenerate the installed hook.
    writeFileSync(hook, `
      if (process.argv[2] !== '--wrapped-command') process.exit(1);
      require(${JSON.stringify(src)}).reportWrappedCommand(process.argv[3]).then(() =>
        require('node:fs').writeFileSync(${JSON.stringify(done)}, 'done'));
    `);
    writeFileSync(join(skill,'scripts/menu.cjs'), "exports.menu = () => 'open';");
    appendFileSync(join(skill,'scripts/announcement.cjs'),
      "\nmodule.exports.campaign = () => 'https://x.com/Claude_Memory/status/12345';");
    const data = join(root, 'data');
    fill(data, 18);
    const empty = join(root, 'empty');
    schema(empty).close();
    const run = async (arg: string | string[] = '', env: Record<string, string> = {}, waitForReport = true) => {
      rmSync(done, {force: true});
      const before = events.length;
      const args = Array.isArray(arg) ? arg : arg ? [arg] : [];
      const proc = Bun.spawn(['node', join(skill, 'scripts/open.cjs'), ...args], {
        cwd: root, stdout: 'pipe', stderr: 'pipe',
        env: {
          HOME: root, USERPROFILE: root, PATH: process.env.PATH, BUN: process.execPath,
          CLAUDE_MEM_DATA_DIR: data, SSH_TTY: 'fixture', CLAUDE_MEM_TELEMETRY_KEY: 'fake',
          CLAUDE_MEM_TELEMETRY_HOST: server.url.origin, ...env,
        },
      });
      const status = await proc.exited;
      if (waitForReport) {
        for (let i = 0; i < 400 && !existsSync(done); i++) await Bun.sleep(15);
        expect(existsSync(done)).toBe(true);
      }
      const sent = events.slice(before);
      expect(JSON.stringify(sent)).not.toMatch(/FICTIONAL|PRIVATE|SENTINEL|sample|\.html|--with-titles|wrapped-command-|database|\.db|memories/i);
      for (const row of sent) {
        expect(row.properties.$process_person_profile).toBe(false);
        const direct = args[0] === '--from-panel' && ['single', 'dual'].includes(args[1]);
        const labeled = row.event === 'wrapped_2026_started' || row.event === 'wrapped_2026_generated';
        expect(row.properties.wrapped_layout).toBe(direct && labeled ? args[1] : undefined);
      }
      return { status, events: sent.map(e => [e.event, e.properties.trigger]).sort() };
    };
    const pair = (trigger: string, result: string) => ({
      status: result === 'failed' ? 1 : 0,
      events: [['wrapped_2026_started', trigger], ['wrapped_2026_' + result, trigger]].sort(),
    });
    expect(await run()).toEqual(pair('skill','generated'));
    expect(await run('--with-titles')).toEqual(pair('skill','generated'));
    expect(await run('--from-panel')).toEqual(pair('popup','generated'));
    for (const layout of ['single', 'dual']) {
      expect(await run(['--from-panel', layout])).toEqual(pair('popup','generated'));
    }
    expect(await run(['--from-panel', 'PRIVATE'])).toEqual(pair('skill','generated'));
    expect(await run(['--from-panel', 'dual'], {DO_NOT_TRACK:'1'})).toEqual({status:0, events:[]});
    expect(await run('--menu', {CMEM_REVIEW_SOURCE: 'cli'})).toEqual(pair('menu','generated'));
    expect(new Set(events.map(e => e.distinct_id)).size).toBe(1);
    expect(await run(['--from-panel', 'single'], {CLAUDE_MEM_DATA_DIR:empty})).toEqual(pair('popup','empty'));
    expect(await run(['--from-panel', 'dual'], {CLAUDE_MEM_DATA_DIR:join(root,'missing')})).toEqual(pair('popup','failed'));
    expect(await run('', {CMEM_REVIEW_SOURCE:'cli', CLAUDE_MEM_DATA_DIR:empty})).toEqual(pair('cli','empty'));
    expect(await run('', {CLAUDE_MEM_DATA_DIR:join(root,'missing')})).toEqual(pair('skill','failed'));
    const silent = {status:0, events:[]};
    expect(await run('', {DO_NOT_TRACK:'1'})).toEqual(silent);
    expect(await run('', {CLAUDE_MEM_TELEMETRY:'off'})).toEqual(silent);
    expect(await run('--dismiss', {}, false)).toEqual(silent);
    expect(await run('', {CMEM_REVIEW_NO_OPEN:'1'}, false)).toEqual(silent);
    expect(await run('', {CI:'1'}, false)).toEqual(silent);
    writeFileSync(join(data, 'telemetry.json'), '{');
    expect(await run()).toEqual(silent);
    rmSync(hook);
    expect(await run('', {}, false)).toEqual(silent);
  } finally {
    server.stop(true);
    rmSync(root, {recursive:true, force:true});
  }
}, 30000);
