import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ADD_CARD_URL,
  CONNECT_URL,
  buildConnectPayload,
  isTrack1BillingEligible,
  isTrack2ConnectEligible,
  resolvePanelTrack,
  runCloudSyncPanel,
  type CloudSyncPanelPayload,
} from '../../src/cli/cloud-sync-panel';
import type { CloudSyncAccountStatus } from '../../src/shared/sync-status-line';

const DAY_MS = 86_400_000;
const NOW = Date.parse('2026-12-23T12:00:00.000Z');

function makeTempDir(prefix = 'cs-panel-track2-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeAccountJson(dataDir: string, status: unknown, userId = 'user-1', fetchedAt = NOW): void {
  writeFileSync(
    join(dataDir, 'cloud-sync-account.json'),
    JSON.stringify({ userId, fetchedAt, status }),
  );
  const settingsPath = join(dataDir, 'settings.json');
  let existing: Record<string, unknown> = {};
  if (existsSync(settingsPath)) {
    try {
      existing = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
    } catch {
      existing = {};
    }
  }
  if (!('CLAUDE_MEM_CLOUD_SYNC_USER_ID' in existing)) {
    writeFileSync(settingsPath, JSON.stringify({ ...existing, CLAUDE_MEM_CLOUD_SYNC_USER_ID: userId }));
  }
}

function makeStatus(overrides: Partial<CloudSyncAccountStatus> = {}): CloudSyncAccountStatus {
  return {
    version: 1,
    plan: 'trial',
    trial: {
      endsAt: new Date(NOW + 12 * DAY_MS).toISOString(),
      cardSaved: false,
      addCardUrl: ADD_CARD_URL,
    },
    memories: 0,
    devices: 1,
    lastSyncAt: null,
    actionUrl: null,
    ...overrides,
  };
}

describe('Track 2 eligibility & strict mutual exclusivity', () => {
  test('allows Track 2 connect when (memories === 0 || devices === 0) on trial, paid, and included', () => {
    for (const plan of ['trial', 'paid', 'included'] as const) {
      const trial = plan === 'trial' ? makeStatus().trial : null;
      expect(isTrack2ConnectEligible(makeStatus({ plan, trial, memories: 0, devices: 1 }))).toBe(true);
      expect(isTrack2ConnectEligible(makeStatus({ plan, trial, memories: 100, devices: 0 }))).toBe(true);
      expect(isTrack2ConnectEligible(makeStatus({ plan, trial, memories: 0, devices: 0 }))).toBe(true);
      expect(isTrack2ConnectEligible(makeStatus({ plan, trial, memories: null, devices: 0 }))).toBe(true);
      expect(isTrack2ConnectEligible(makeStatus({ plan, trial, memories: 0, devices: null }))).toBe(true);
    }

    expect(isTrack2ConnectEligible(makeStatus({ plan: 'stopped', trial: null, memories: 0, devices: 0 }))).toBe(false);
    expect(isTrack2ConnectEligible(makeStatus({ plan: 'paid', trial: null, memories: null, devices: 1 }))).toBe(false);
    expect(isTrack2ConnectEligible(makeStatus({ plan: 'included', trial: null, memories: null, devices: null }))).toBe(false);
  });

  test('enforces strict mutual exclusivity between Track 1 billing and Track 2 connect', async () => {
    // memories === 49 && devices === 1 -> suppresses BOTH
    const s49 = makeStatus({ memories: 49, devices: 1 });
    expect(isTrack1BillingEligible(s49, NOW)).toBe(false);
    expect(isTrack2ConnectEligible(s49)).toBe(false);
    expect(resolvePanelTrack(s49, NOW)).toBeNull();

    // memories === 50 && devices === 0 -> Track 2 connect ONLY, NOT Track 1 billing
    const s50d0 = makeStatus({ memories: 50, devices: 0 });
    expect(isTrack1BillingEligible(s50d0, NOW)).toBe(false);
    expect(isTrack2ConnectEligible(s50d0)).toBe(true);
    expect(resolvePanelTrack(s50d0, NOW)).toBe('connect');

    // memories === 50 && devices === 1 -> Track 1 billing ONLY, NOT Track 2 connect
    const s50d1 = makeStatus({ memories: 50, devices: 1 });
    expect(isTrack1BillingEligible(s50d1, NOW)).toBe(true);
    expect(isTrack2ConnectEligible(s50d1)).toBe(false);
    expect(resolvePanelTrack(s50d1, NOW)).toBe('billing');

    // memories === 50 && devices === null -> Track 1 billing ONLY, NOT Track 2 connect
    const s50dNull = makeStatus({ memories: 50, devices: null });
    expect(isTrack1BillingEligible(s50dNull, NOW)).toBe(true);
    expect(isTrack2ConnectEligible(s50dNull)).toBe(false);
    expect(resolvePanelTrack(s50dNull, NOW)).toBe('billing');

    // End-to-end runCloudSyncPanel checks
    const dir = makeTempDir();
    try {
      writeAccountJson(dir, s49);
      const outcome49 = await runCloudSyncPanel(['com.anthropic.claudefordesktop', 'claude-code', 'compact'], {
        dataDir: dir,
        homeDir: dir,
        platform: 'darwin',
        env: { CLAUDE_MEM_TELEMETRY: '0' },
        now: () => NOW,
      });
      expect(outcome49).toBe('suppressed_ineligible');

      writeAccountJson(dir, s50d0);
      let seenTrack: string | undefined;
      const outcome50d0 = await runCloudSyncPanel(['com.anthropic.claudefordesktop', 'claude-code', 'compact'], {
        dataDir: dir,
        homeDir: dir,
        platform: 'darwin',
        env: { CLAUDE_MEM_TELEMETRY: '0' },
        now: () => NOW,
        showNative: async (startArgs, _alive, displayed) => {
          seenTrack = startArgs.payload?.track;
          displayed();
          return { choice: 'dismiss' };
        },
      });
      expect(outcome50d0).toBe('visible');
      expect(seenTrack).toBe('connect');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Track 2 copy, macOS payload, URL hygiene, and telemetry', () => {
  test('builds exact §3.6 Track 2 copy with null arms and null billingLinkLabel', () => {
    const payload = buildConnectPayload('com.anthropic.claudefordesktop', 'Claude', '/tmp/assets');
    expect(payload.track).toBe('connect');
    expect(payload.headerArm).toBeNull();
    expect(payload.ctaArm).toBeNull();
    expect(payload.headline).toBe('Finish connecting this computer');
    expect(payload.bullets.map(b => b.bold + b.rest)).toEqual([
      "Sync this computer's local memories — link this install so your work is backed up to Cloud Sync",
      'Share context across every agent — search the same timeline in Claude, Codex, ChatGPT, and Work View',
      'Takes less than a minute — approve this device in your browser to start syncing automatically',
    ]);
    expect(payload.footerPrefix).toBe('Your Cloud Sync account is ready · Local memories always stay free.');
    expect(payload.billingLinkLabel).toBeNull();
    expect(payload.footerSuffix).toBe('');
    expect(payload.dismissLabel).toBe('Not now');
    expect(payload.ctaLabel).toBe('Finish connecting');
    expect(CONNECT_URL).toBe('https://cmem.ai/connect');
  });

  test('emits Track 2 telemetry without header_arm/cta_arm and opens clean https://cmem.ai/connect AFTER action event', async () => {
    const dir = makeTempDir();
    try {
      // Paid plan with memories: 0, devices: 1 -> no runway_bucket or trial_era, includes memory_bucket: '0'
      writeAccountJson(dir, makeStatus({ plan: 'paid', trial: null, memories: 0, devices: 1 }));
      const callOrder: string[] = [];
      const events: Array<{ event: string; props: Record<string, unknown> }> = [];
      const openedUrls: string[] = [];
      let drawCalls = 0;

      const outcome = await runCloudSyncPanel(['com.openai.codex', 'codex', 'compact'], {
        dataDir: dir,
        homeDir: dir,
        platform: 'darwin',
        env: { CLAUDE_MEM_TELEMETRY: '1', CLAUDE_MEM_TELEMETRY_DEBUG: '1' },
        now: () => NOW,
        drawArm: () => {
          drawCalls++;
          return 0;
        },
        showNative: async (startArgs, _alive, displayed) => {
          const payload = startArgs.payload as CloudSyncPanelPayload;
          expect(payload.track).toBe('connect');
          expect(payload.headerArm).toBeNull();
          expect(payload.ctaArm).toBeNull();
          expect(payload.billingLinkLabel).toBeNull();
          expect(payload.footerSuffix).toBe('');
          displayed();
          return { choice: 'cta' };
        },
        captureEvent: async (event, props) => {
          callOrder.push(`event:${event}:${props.outcome}`);
          events.push({ event, props });
        },
        openUrl: url => {
          callOrder.push(`open:${url}`);
          openedUrls.push(url);
        },
      });

      expect(outcome).toBe('visible');
      expect(drawCalls).toBe(0);
      expect(openedUrls).toEqual(['https://cmem.ai/connect']);
      expect(openedUrls[0]).not.toMatch(/[?#]|from=|utm_|renewal_source=/);
      expect(callOrder).toEqual([
        'event:cloud_sync_panel_delivery:visible',
        'event:cloud_sync_panel_action:cta',
        'open:https://cmem.ai/connect',
      ]);

      for (const ev of events) {
        expect(ev.props.track).toBe('connect');
        expect('header_arm' in ev.props).toBe(false);
        expect('cta_arm' in ev.props).toBe(false);
        expect('runway_bucket' in ev.props).toBe(false);
        expect('trial_era' in ev.props).toBe(false);
        expect(ev.props.memory_bucket).toBe('0');
        expect(ev.props.platform).toBe('darwin');
        expect(ev.props.ide).toBe('codex');
      }

      // Trial plan with memories: null, devices: 0 -> includes runway_bucket & trial_era, omits memory_bucket
      const dirTrial = makeTempDir();
      try {
        writeAccountJson(
          dirTrial,
          makeStatus({
            plan: 'trial',
            trial: {
              endsAt: '2027-01-25T00:00:00.000Z',
              cardSaved: true,
              addCardUrl: null,
            },
            memories: null,
            devices: 0,
          }),
        );
        const trialEvents: Array<{ event: string; props: Record<string, unknown> }> = [];
        const openedTrial: string[] = [];
        const res = await runCloudSyncPanel(['com.anthropic.claudefordesktop', 'claude-code', 'compact'], {
          dataDir: dirTrial,
          homeDir: dirTrial,
          platform: 'darwin',
          env: { CLAUDE_MEM_TELEMETRY: '1', CLAUDE_MEM_TELEMETRY_DEBUG: '1' },
          now: () => NOW,
          showNative: async (_start, _alive, displayed) => {
            displayed();
            return { choice: 'dismiss' };
          },
          captureEvent: async (event, props) => {
            trialEvents.push({ event, props });
          },
          openUrl: url => {
            openedTrial.push(url);
          },
        });
        expect(res).toBe('visible');
        expect(openedTrial).toEqual([]);
        expect(trialEvents).toHaveLength(2);
        expect(trialEvents[0].props).toEqual({
          track: 'connect',
          platform: 'darwin',
          ide: 'claude-code',
          runway_bucket: 'gt_14d',
          trial_era: 'post_pr770',
          outcome: 'visible',
        });
        expect(trialEvents[1].props.outcome).toBe('dismiss');
        expect('memory_bucket' in trialEvents[1].props).toBe(false);
        expect('header_arm' in trialEvents[1].props).toBe(false);
        expect('cta_arm' in trialEvents[1].props).toBe(false);
      } finally {
        rmSync(dirTrial, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Track 2 cooldowns, cap, passive close, and ledger isolation', () => {
  test('enforces 7d vs 3d cooldown, 1d spacing, max 3 cap, and passive shown recording', async () => {
    const dir = makeTempDir();
    try {
      let clock = NOW;
      // Trial with 12 days left (> 7d) -> 7d cooldown on dismiss/cta
      writeAccountJson(
        dir,
        makeStatus({
          plan: 'trial',
          trial: {
            endsAt: new Date(NOW + 12 * DAY_MS).toISOString(),
            cardSaved: false,
            addCardUrl: ADD_CARD_URL,
          },
          memories: 0,
          devices: 1,
        }),
      );

      const runAt = async (choice: string) =>
        runCloudSyncPanel(['com.anthropic.claudefordesktop', 'claude-code', 'compact'], {
          dataDir: dir,
          homeDir: dir,
          platform: 'darwin',
          env: { CLAUDE_MEM_TELEMETRY: '0' },
          now: () => clock,
          showNative: async (_start, _alive, displayed) => {
            displayed();
            return { choice };
          },
          openUrl: () => {},
        });

      // Impression 1: cta with 12 days left -> 7d cooldown
      expect(await runAt('cta')).toBe('visible');
      clock += 6 * DAY_MS;
      expect(await runAt('dismiss')).toBe('suppressed_cooldown');
      clock += DAY_MS; // now + 7d -> 5 days left (<= 7d)

      // Impression 2: dismiss with 5 days left -> 3d cooldown
      expect(await runAt('dismiss')).toBe('visible');
      clock += 2 * DAY_MS;
      expect(await runAt('shown')).toBe('suppressed_cooldown');
      clock += DAY_MS; // now + 10d -> 2 days left

      // Impression 3: passive shown -> 1d spacing, hits max 3 cap
      expect(await runAt('shown')).toBe('visible');
      clock += 12 * 3600_000;
      expect(await runAt('dismiss')).toBe('suppressed_cap');
      clock += 10 * DAY_MS;
      expect(await runAt('dismiss')).toBe('suppressed_cap');

      // Paid plan uses 7d cooldown as well (tested in separate dir)
      const dirPaid = makeTempDir();
      try {
        let paidClock = NOW;
        writeAccountJson(dirPaid, makeStatus({ plan: 'paid', trial: null, memories: 0, devices: 1 }));
        const runPaid = async (choice: string) =>
          runCloudSyncPanel(['com.anthropic.claudefordesktop', 'claude-code', 'compact'], {
            dataDir: dirPaid,
            homeDir: dirPaid,
            platform: 'darwin',
            env: { CLAUDE_MEM_TELEMETRY: '0' },
            now: () => paidClock,
            showNative: async (_start, _alive, displayed) => {
              displayed();
              return { choice };
            },
            openUrl: () => {},
          });
        expect(await runPaid('shown')).toBe('visible');
        paidClock += 12 * 3600_000;
        expect(await runPaid('dismiss')).toBe('suppressed_cooldown'); // 1d spacing
        paidClock += 12 * 3600_000;
        expect(await runPaid('dismiss')).toBe('visible'); // impression 2 -> 7d cooldown
        paidClock += 6 * DAY_MS;
        expect(await runPaid('cta')).toBe('suppressed_cooldown');
        paidClock += DAY_MS;
        expect(await runPaid('cta')).toBe('visible'); // impression 3 -> capped
        paidClock += 8 * DAY_MS;
        expect(await runPaid('cta')).toBe('suppressed_cap');
      } finally {
        rmSync(dirPaid, { recursive: true, force: true });
      }

      const db = new Database(join(dir, 'cloud-sync-panel', 'state.sqlite'), { readonly: true });
      const rows = db
        .query('SELECT track, outcome FROM impressions ORDER BY id')
        .all() as Array<{ track: string; outcome: string }>;
      expect(rows).toEqual([
        { track: 'connect', outcome: 'cta' },
        { track: 'connect', outcome: 'dismiss' },
        { track: 'connect', outcome: 'shown' },
      ]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('isolates ledger state between billing and connect tracks', async () => {
    const dir = makeTempDir();
    try {
      let clock = NOW;
      const endsAt = new Date(NOW + 25 * DAY_MS).toISOString();

      const runAt = async (choice: string) =>
        runCloudSyncPanel(['com.anthropic.claudefordesktop', 'claude-code', 'compact'], {
          dataDir: dir,
          homeDir: dir,
          platform: 'darwin',
          env: { CLAUDE_MEM_TELEMETRY: '0' },
          now: () => clock,
          drawArm: () => 0,
          showNative: async (_start, _alive, displayed) => {
            displayed();
            return { choice };
          },
          openUrl: () => {},
        });

      // Exhaust Track 2 (connect) to max 3 impressions
      writeAccountJson(
        dir,
        makeStatus({
          plan: 'trial',
          trial: { endsAt, cardSaved: false, addCardUrl: ADD_CARD_URL },
          memories: 0,
          devices: 1,
        }),
      );
      for (let i = 0; i < 3; i++) {
        expect(await runAt('shown')).toBe('visible');
        clock += DAY_MS;
      }
      expect(await runAt('shown')).toBe('suppressed_cap');

      // Now user syncs 60 memories on 1 device -> Track 1 (billing) has 0 impressions and must NOT be capped or snoozed!
      writeAccountJson(
        dir,
        makeStatus({
          plan: 'trial',
          trial: { endsAt, cardSaved: false, addCardUrl: ADD_CARD_URL },
          memories: 60,
          devices: 1,
        }),
      );
      expect(await runAt('dismiss')).toBe('visible');

      // And if devices drops to 0 later, connect remains capped at 3
      writeAccountJson(
        dir,
        makeStatus({
          plan: 'trial',
          trial: { endsAt, cardSaved: false, addCardUrl: ADD_CARD_URL },
          memories: 60,
          devices: 0,
        }),
      );
      expect(await runAt('shown')).toBe('suppressed_cap');

      const db = new Database(join(dir, 'cloud-sync-panel', 'state.sqlite'), { readonly: true });
      const states = db
        .query('SELECT track, impression_count FROM track_state ORDER BY track')
        .all() as Array<{ track: string; impression_count: number }>;
      expect(states).toEqual([
        { track: 'billing', impression_count: 1 },
        { track: 'connect', impression_count: 3 },
      ]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Track 2 Windows CLI args', () => {
  test('omits -HeaderArm, -CtaArm, -DaysLeft, -EndsAtDate and keeps -ExecutionPolicy Bypass before -File', async () => {
    const dir = makeTempDir();
    try {
      writeAccountJson(
        dir,
        makeStatus({
          plan: 'included',
          trial: null,
          memories: 120,
          devices: 0,
        }),
      );

      let capturedArgs: string[] = [];
      let capturedRequireStart = false;
      const outcome = await runCloudSyncPanel(['Claude', 'claude-code', 'compact'], {
        dataDir: dir,
        homeDir: dir,
        platform: 'win32',
        env: {
          CLAUDE_MEM_CLOUD_SYNC_PANEL_WINDOWS: 'on',
          CLAUDE_MEM_TELEMETRY: '0',
        },
        now: () => NOW,
        showNative: async (startArgs, _alive, displayed) => {
          capturedArgs = startArgs.args;
          capturedRequireStart = startArgs.requireStart;
          displayed();
          return { choice: 'dismiss' };
        },
      });

      expect(outcome).toBe('visible');
      expect(capturedRequireStart).toBe(true);
      const execPolicyIdx = capturedArgs.indexOf('-ExecutionPolicy');
      const fileIdx = capturedArgs.indexOf('-File');
      expect(execPolicyIdx).toBeGreaterThanOrEqual(0);
      expect(capturedArgs[execPolicyIdx + 1]).toBe('Bypass');
      expect(fileIdx).toBeGreaterThan(execPolicyIdx + 1);
      expect(capturedArgs).toContain('-ConfirmStart');
      expect(capturedArgs).toContain('-Client');
      expect(capturedArgs).toContain('Claude');
      expect(capturedArgs).toContain('-ParentId');
      expect(capturedArgs).toContain('-Track');
      expect(capturedArgs).toContain('connect');
      expect(capturedArgs).toContain('-Memories');
      expect(capturedArgs).toContain('120');

      expect(capturedArgs).not.toContain('-HeaderArm');
      expect(capturedArgs).not.toContain('-CtaArm');
      expect(capturedArgs).not.toContain('-DaysLeft');
      expect(capturedArgs).not.toContain('-EndsAtDate');

      // When memories is null and devices === 0, -Memories is also omitted
      const dirNullMem = makeTempDir();
      try {
        writeAccountJson(
          dirNullMem,
          makeStatus({
            plan: 'paid',
            trial: null,
            memories: null,
            devices: 0,
          }),
        );
        let nullMemArgs: string[] = [];
        const res2 = await runCloudSyncPanel(['Codex', 'codex', 'compact'], {
          dataDir: dirNullMem,
          homeDir: dirNullMem,
          platform: 'win32',
          env: {
            CLAUDE_MEM_CLOUD_SYNC_PANEL_WINDOWS: 'on',
            CLAUDE_MEM_TELEMETRY: '0',
          },
          now: () => NOW,
          showNative: async (startArgs, _alive, displayed) => {
            nullMemArgs = startArgs.args;
            displayed();
            return { choice: 'dismiss' };
          },
        });
        expect(res2).toBe('visible');
        expect(nullMemArgs).toContain('-Track');
        expect(nullMemArgs).toContain('connect');
        expect(nullMemArgs).not.toContain('-Memories');
        expect(nullMemArgs).not.toContain('-HeaderArm');
        expect(nullMemArgs).not.toContain('-CtaArm');
        expect(nullMemArgs).not.toContain('-DaysLeft');
        expect(nullMemArgs).not.toContain('-EndsAtDate');
      } finally {
        rmSync(dirNullMem, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
