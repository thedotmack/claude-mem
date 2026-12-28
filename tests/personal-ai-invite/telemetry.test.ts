import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import campaigns from '../../plugin/skills/2026/scripts/campaigns.json';

test('its events carry fixed words only, and none after an opt-out', async () => {
  const home = mkdtempSync(join(tmpdir(), 'invite-telemetry-'));
  const events: any[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req) { events.push(await req.json()); return new Response('ok'); },
  });
  try {
    const proc = Bun.spawn([process.execPath, '--no-env-file', '-e', `
      import { runWrappedPanel, reportDelivery } from ${JSON.stringify(join(import.meta.dir, '../../src/cli/wrapped-panel.ts'))};
      const args = ['Claude','/me','PRIVATE','PRIVATE','','prepare'];
      await reportDelivery(args,'cooldown');
      await reportDelivery(args,'PRIVATE');
      await reportDelivery(['Claude','/other','','',''],'cooldown');
      for (const choice of ['open','thread','dismiss','shown','constructor']) await runWrappedPanel(args, async (_, note) => {
        note('visible'); await Bun.sleep(40); note(choice); note(choice); return 'visible';
      });
      await runWrappedPanel(['com.openai.codex','$claude-mem:me','','','compact','prepare'], async (_, __, failed) => { failed('native_spawn'); return 'helper_failed'; });
      process.env.DO_NOT_TRACK = '1';
      await reportDelivery(args,'cooldown');
      await runWrappedPanel(args, async (_, note) => { note('visible'); note('open'); return 'visible'; });
    `], { env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, CLAUDE_MEM_DATA_DIR: home,
      CLAUDE_MEM_TELEMETRY_KEY: 'fake', CLAUDE_MEM_TELEMETRY_HOST: server.url.origin }, stderr: 'pipe' });
    expect(await proc.exited).toBe(0);
    const visible = ['personal_ai_invite_delivery', 'visible'];
    expect(events.map(e => [e.event, e.properties.outcome])).toEqual([
      ['personal_ai_invite_delivery', 'cooldown'],
      ...['open_mine', 'watch', 'dismissed', 'closed'].flatMap(outcome => [visible, ['personal_ai_invite_shown', outcome]]),
      visible, ['personal_ai_invite_delivery', 'helper_failed'],
    ]);
    expect(events[1].properties).toMatchObject({ ide: 'claude-code', offer_surface: 'desktop', trigger: 'startup' });
    expect(events.at(-1).properties).toMatchObject({ ide: 'codex', trigger: 'compact', error_category: 'native_spawn' });
    expect(events.every(e => e.properties.$process_person_profile === false && e.properties.wrapped_layout === undefined)).toBe(true);
    expect(JSON.stringify(events)).not.toMatch(/PRIVATE|invite-telemetry-|cmem\.ai\/me/);
  } finally {
    server.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);

test('every invitation event is in the docs and in the list the telemetry command prints', () => {
  const file = (path: string) => readFileSync(join(import.meta.dir, '../..', path), 'utf8');
  for (const { delivery, shown, outcomes } of Object.values(campaigns)) for (const event of [delivery, shown]) {
    const row = file('docs/public/telemetry.mdx').split('\n').find(line => line.startsWith(`| \`${event}\``));
    expect(row).toBeDefined();
    if (event === shown) for (const outcome of Object.values(outcomes)) expect(row).toContain(outcome);
    expect(file('src/npx-cli/commands/telemetry.ts')).toContain(`'${event}'`);
  }
});
