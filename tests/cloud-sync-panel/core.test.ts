import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import panelFailures from '../../plugin/skills/cloud-sync/scripts/panel-failures.json';
import {
  ADD_CARD_URL,
  buildBillingPayload,
  formatTrialEndDateUtc,
  formatTrialEndIsoDateUtc,
  getMemoryBucket,
  getRunwayBucket,
  getTrialEra,
  hasWrappedCollision,
  isCloudSyncPanelEnabled,
  isTrack1BillingEligible,
  maintainTrack1Lease,
  readCachedAccountStatus,
  releasePanelLease,
  reserveTrack1Lease,
  resolveCloudSyncPanelHost,
  runCloudSyncPanel,
  scheduleCloudSyncPanel,
  waitForNativePanel,
  type NativePanelProcess,
} from '../../src/cli/cloud-sync-panel';
import { ALLOWED_PROPERTY_KEYS, scrubProperties } from '../../src/services/telemetry/scrub';
import type { CloudSyncAccountStatus } from '../../src/shared/sync-status-line';

const DAY_MS = 86_400_000;
const NOW = Date.parse('2026-12-23T12:00:00.000Z');

function makeTempDir(prefix = 'cs-panel-core-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeAccountJson(
  dataDir: string,
  status: unknown,
  userId = 'user-1',
  fetchedAt = NOW,
  configureSettings = true,
): void {
  writeFileSync(
    join(dataDir, 'cloud-sync-account.json'),
    JSON.stringify({ userId, fetchedAt, status }),
  );
  if (configureSettings) {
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
}

function baseTrialStatus(overrides: Partial<CloudSyncAccountStatus> = {}): CloudSyncAccountStatus {
  return {
    version: 1,
    plan: 'trial',
    trial: {
      endsAt: new Date(NOW + 8 * DAY_MS).toISOString(),
      cardSaved: false,
      addCardUrl: ADD_CARD_URL,
    },
    memories: 50,
    devices: 1,
    lastSyncAt: new Date(NOW - 60_000).toISOString(),
    actionUrl: null,
    ...overrides,
  };
}

describe('scrubProperties whitelist', () => {
  test('allows all cloud_sync_panel segmentation and arm keys and drops unknown keys', () => {
    for (const key of ['runway_bucket', 'memory_bucket', 'trial_era', 'header_arm', 'cta_arm', 'track']) {
      expect(ALLOWED_PROPERTY_KEYS.has(key)).toBe(true);
    }
    const scrubbed = scrubProperties({
      track: 'billing',
      runway_bucket: 'le_10d',
      memory_bucket: '50_199',
      trial_era: 'post_pr770',
      header_arm: 'H1',
      cta_arm: 'keep_syncing',
      platform: 'darwin',
      ide: 'claude-code',
      outcome: 'visible',
      error_category: 'wpf_start',
      email: 'secret@example.com',
      cwd: '/Users/secret/project',
    });
    expect(scrubbed).toEqual({
      track: 'billing',
      runway_bucket: 'le_10d',
      memory_bucket: '50_199',
      trial_era: 'post_pr770',
      header_arm: 'H1',
      cta_arm: 'keep_syncing',
      platform: 'darwin',
      ide: 'claude-code',
      outcome: 'visible',
      error_category: 'wpf_start',
    });
  });
});

describe('Track 1 eligibility and bucketing boundaries', () => {
  test('enforces memories = 49 vs 50, devices = 0 vs 1 vs null, memories = null, cardSaved, addCardUrl, and expired trial', () => {
    expect(isTrack1BillingEligible(baseTrialStatus({ memories: 49 }), NOW)).toBe(false);
    expect(isTrack1BillingEligible(baseTrialStatus({ memories: 50 }), NOW)).toBe(true);
    expect(isTrack1BillingEligible(baseTrialStatus({ memories: null }), NOW)).toBe(false);
    expect(isTrack1BillingEligible(baseTrialStatus({ devices: 0 }), NOW)).toBe(false);
    expect(isTrack1BillingEligible(baseTrialStatus({ devices: 1 }), NOW)).toBe(true);
    expect(isTrack1BillingEligible(baseTrialStatus({ devices: null }), NOW)).toBe(true);

    expect(
      isTrack1BillingEligible(
        baseTrialStatus({
          trial: { endsAt: new Date(NOW + 8 * DAY_MS).toISOString(), cardSaved: true, addCardUrl: ADD_CARD_URL },
        }),
        NOW,
      ),
    ).toBe(false);

    expect(
      isTrack1BillingEligible(
        baseTrialStatus({
          trial: { endsAt: new Date(NOW + 8 * DAY_MS).toISOString(), cardSaved: false, addCardUrl: null },
        }),
        NOW,
      ),
    ).toBe(false);

    expect(
      isTrack1BillingEligible(
        baseTrialStatus({
          trial: { endsAt: new Date(NOW).toISOString(), cardSaved: false, addCardUrl: ADD_CARD_URL },
        }),
        NOW,
      ),
    ).toBe(false);

    expect(
      isTrack1BillingEligible(
        baseTrialStatus({
          trial: { endsAt: new Date(NOW - 1).toISOString(), cardSaved: false, addCardUrl: ADD_CARD_URL },
        }),
        NOW,
      ),
    ).toBe(false);

    expect(isTrack1BillingEligible(baseTrialStatus({ plan: 'paid', trial: null }), NOW)).toBe(false);
    expect(isTrack1BillingEligible(baseTrialStatus({ plan: 'stopped', trial: null }), NOW)).toBe(false);
  });

  test('parseCloudSyncAccountStatus rejects query-tagged addCardUrl in cloud-sync-account.json', () => {
    const dir = makeTempDir();
    try {
      for (const badUrl of [
        'https://cmem.ai/add-card?from=panel',
        'https://cmem.ai/add-card?utm_source=panel',
        'https://cmem.ai/add-card?renewal_source=panel',
        'https://cmem.ai/add-card#frag',
      ]) {
        writeAccountJson(dir, {
          ...baseTrialStatus(),
          trial: { endsAt: new Date(NOW + 5 * DAY_MS).toISOString(), cardSaved: false, addCardUrl: badUrl },
        });
        const parsed = readCachedAccountStatus(dir);
        expect(parsed).not.toBeNull();
        expect(parsed!.trial!.addCardUrl).toBeNull();
        expect(isTrack1BillingEligible(parsed!, NOW)).toBe(false);
        expect(readCachedAccountStatus(dir, 'user-1')).not.toBeNull();
        expect(readCachedAccountStatus(dir, 'other-user')).toBeNull();
        expect(readCachedAccountStatus(dir, '')).toBeNull();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('runCloudSyncPanel rejects cached account status after account switch or disconnect', async () => {
    const dir = makeTempDir();
    try {
      // Cached file belongs to previous-user, settings switched to current-user
      writeAccountJson(dir, baseTrialStatus({ memories: 250 }), 'previous-user', NOW, false);
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'current-user' }));
      const events: Array<{ event: string; props: Record<string, unknown> }> = [];
      const resSwitch = await runCloudSyncPanel(['com.anthropic.claudefordesktop', 'claude-code', 'compact'], {
        platform: 'darwin',
        dataDir: dir,
        homeDir: dir,
        env: {},
        now: () => NOW,
        captureEvent: async (event, props) => { events.push({ event, props }); },
      });
      expect(resSwitch).toBe('suppressed_ineligible');
      expect(events.at(-1)?.props.outcome).toBe('suppressed_ineligible');

      // Disconnected: CLAUDE_MEM_CLOUD_SYNC_USER_ID removed from settings
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({}));
      const resDisconnected = await runCloudSyncPanel(['com.anthropic.claudefordesktop', 'claude-code', 'compact'], {
        platform: 'darwin',
        dataDir: dir,
        homeDir: dir,
        env: {},
        now: () => NOW,
        captureEvent: async (event, props) => { events.push({ event, props }); },
      });
      expect(resDisconnected).toBe('suppressed_ineligible');
      // Without a Cloud Sync account the check sends nothing (only the switch above did).
      expect(events).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('computes trial_era pre/post PR#770, runway_bucket, and memory_bucket accurately', () => {
    expect(getTrialEra('2027-01-20T21:14:23.999Z')).toBe('pre_pr770');
    expect(getTrialEra('2027-01-20T21:14:24.000Z')).toBe('post_pr770');

    expect(getRunwayBucket(new Date(NOW + 1 * DAY_MS).toISOString(), NOW)).toBe('le_10d');
    expect(getRunwayBucket(new Date(NOW + 10 * DAY_MS).toISOString(), NOW)).toBe('le_10d');
    expect(getRunwayBucket(new Date(NOW + 10 * DAY_MS + 1).toISOString(), NOW)).toBe('d11_14');
    expect(getRunwayBucket(new Date(NOW + 14 * DAY_MS).toISOString(), NOW)).toBe('d11_14');
    expect(getRunwayBucket(new Date(NOW + 14 * DAY_MS + 1).toISOString(), NOW)).toBe('gt_14d');

    expect(getMemoryBucket(null)).toBeUndefined();
    expect(getMemoryBucket(0)).toBe('0');
    expect(getMemoryBucket(49)).toBe('1_49');
    expect(getMemoryBucket(50)).toBe('50_199');
    expect(getMemoryBucket(199)).toBe('50_199');
    expect(getMemoryBucket(200)).toBe('200_999');
    expect(getMemoryBucket(999)).toBe('200_999');
    expect(getMemoryBucket(1000)).toBe('1000_plus');
  });
});

describe('Wrapped collision guard (read-only)', () => {
  test('handles missing file, empty fresh DB, active/stale pending, <24h/>=24h events, symlink, and SQLITE_BUSY', () => {
    const dir = makeTempDir();
    try {
      expect(hasWrappedCollision(dir, NOW)).toBe(false);

      const yirDir = join(dir, 'year-in-review');
      mkdirSync(yirDir, { recursive: true });
      const wrappedDbPath = join(yirDir, 'announcements-2026.sqlite');

      // Fresh DB with no pending or events tables
      const emptyDb = new Database(wrappedDbPath, { create: true });
      emptyDb.exec('CREATE TABLE IF NOT EXISTS lines (kind TEXT PRIMARY KEY, at INTEGER NOT NULL);');
      emptyDb.close();
      expect(hasWrappedCollision(dir, NOW)).toBe(false);

      // Active pending lease (within 75s) -> collision
      const db = new Database(wrappedDbPath);
      db.exec('CREATE TABLE IF NOT EXISTS pending (id INTEGER PRIMARY KEY, token TEXT, stamp INTEGER);');
      db.exec('CREATE TABLE IF NOT EXISTS events (kind TEXT PRIMARY KEY, at INTEGER NOT NULL);');
      db.run('INSERT OR REPLACE INTO pending (id, token, stamp) VALUES (1, ?, ?)', ['tok', NOW - 75_000]);
      expect(hasWrappedCollision(dir, NOW)).toBe(true);

      // Stale pending lease (> 75s) -> no collision
      db.run('INSERT OR REPLACE INTO pending (id, token, stamp) VALUES (1, ?, ?)', ['tok', NOW - 75_001]);
      expect(hasWrappedCollision(dir, NOW)).toBe(false);

      // Recent event (< 24h) -> collision
      db.run('INSERT OR REPLACE INTO events (kind, at) VALUES (?, ?)', ['welcome', NOW - DAY_MS + 1]);
      expect(hasWrappedCollision(dir, NOW)).toBe(true);

      // Older event (>= 24h) -> no collision
      db.run('INSERT OR REPLACE INTO events (kind, at) VALUES (?, ?)', ['welcome', NOW - DAY_MS]);
      expect(hasWrappedCollision(dir, NOW)).toBe(false);

      // Simulate SQLITE_BUSY via an exclusive write lock from another handle
      db.exec('BEGIN EXCLUSIVE;');
      db.run('INSERT OR REPLACE INTO events (kind, at) VALUES (?, ?)', ['compact', NOW - 10 * DAY_MS]);
      expect(hasWrappedCollision(dir, NOW)).toBe(true);
      db.exec('ROLLBACK;');
      db.close();

      // Corrupt/non-regular file -> fail safe true
      rmSync(wrappedDbPath);
      symlinkSync('/tmp/nonexistent-wrapped-target', wrappedDbPath);
      expect(hasWrappedCollision(dir, NOW)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Kill switches, settings precedence, and host resolution', () => {
  test('enforces env-over-settings precedence, settingsTarget env block, CI/SSH suppressions, and Windows gate', () => {
    const dir = makeTempDir();
    const home = makeTempDir('cs-home-');
    try {
      // macOS defaults ON
      expect(isCloudSyncPanelEnabled('darwin', {}, dir, home)).toBe(true);
      // Windows defaults OFF
      expect(isCloudSyncPanelEnabled('win32', {}, dir, home)).toBe(false);
      // Windows enabled when flag is on/true/1
      expect(isCloudSyncPanelEnabled('win32', { CLAUDE_MEM_CLOUD_SYNC_PANEL_WINDOWS: 'on' }, dir, home)).toBe(true);
      expect(isCloudSyncPanelEnabled('win32', { CLAUDE_MEM_CLOUD_SYNC_PANEL_WINDOWS: 'true' }, dir, home)).toBe(true);
      expect(isCloudSyncPanelEnabled('win32', { CLAUDE_MEM_CLOUD_SYNC_PANEL_WINDOWS: '1' }, dir, home)).toBe(true);
      // Global kill switch overrides Windows flag
      expect(
        isCloudSyncPanelEnabled(
          'win32',
          { CLAUDE_MEM_CLOUD_SYNC_PANEL: 'off', CLAUDE_MEM_CLOUD_SYNC_PANEL_WINDOWS: 'on' },
          dir,
          home,
        ),
      ).toBe(false);

      // CI, SSH_TTY, SSH_CONNECTION, CLAUDE_MEM_ANNOUNCEMENTS=off suppress
      for (const env of [
        { CI: '1' },
        { SSH_TTY: '/dev/ttys001' },
        { SSH_CONNECTION: '1.2.3.4 22 5.6.7.8 22' },
        { CLAUDE_MEM_ANNOUNCEMENTS: 'off' },
        { CLAUDE_MEM_CLOUD_SYNC_PANEL: 'false' },
        { CLAUDE_MEM_CLOUD_SYNC_PANEL: '0' },
      ]) {
        expect(isCloudSyncPanelEnabled('darwin', env, dir, home)).toBe(false);
      }

      // Nested env block in settings.json supersedes stale root key, and process.env supersedes settings.json
      writeFileSync(
        join(dir, 'settings.json'),
        JSON.stringify({
          CLAUDE_MEM_CLOUD_SYNC_PANEL: 'on',
          env: {
            CLAUDE_MEM_CLOUD_SYNC_PANEL: 'off',
            CLAUDE_MEM_CLOUD_SYNC_PANEL_WINDOWS: 'on',
          },
        }),
      );
      expect(isCloudSyncPanelEnabled('darwin', {}, dir, home)).toBe(false);
      expect(isCloudSyncPanelEnabled('darwin', { CLAUDE_MEM_CLOUD_SYNC_PANEL: 'on' }, dir, home)).toBe(true);
      expect(isCloudSyncPanelEnabled('win32', {}, dir, home)).toBe(false);
      expect(isCloudSyncPanelEnabled('win32', { CLAUDE_MEM_CLOUD_SYNC_PANEL: 'on' }, dir, home)).toBe(true);

      // Corrupt settings.json fails closed
      writeFileSync(join(dir, 'settings.json'), '{bad');
      expect(isCloudSyncPanelEnabled('darwin', {}, dir, home)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('resolves desktop hosts only and ignores terminals, VS Code, tmux, and Linux', () => {
    expect(
      resolveCloudSyncPanelHost('claude-code', { __CFBundleIdentifier: 'com.anthropic.claudefordesktop' }, 'darwin'),
    ).toEqual({ host: 'com.anthropic.claudefordesktop', ide: 'claude-code', clientLabel: 'Claude' });
    expect(
      resolveCloudSyncPanelHost('claude-code', { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, 'darwin'),
    ).toEqual({ host: 'com.anthropic.claudefordesktop', ide: 'claude-code', clientLabel: 'Claude' });
    expect(
      resolveCloudSyncPanelHost('codex', { __CFBundleIdentifier: 'com.openai.codex' }, 'darwin'),
    ).toEqual({ host: 'com.openai.codex', ide: 'codex', clientLabel: 'Codex' });
    expect(
      resolveCloudSyncPanelHost('codex', { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop' }, 'darwin'),
    ).toEqual({ host: 'com.openai.codex', ide: 'codex', clientLabel: 'Codex' });

    expect(
      resolveCloudSyncPanelHost('claude-code', { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, 'win32'),
    ).toEqual({ host: 'Claude', ide: 'claude-code', clientLabel: 'Claude' });
    expect(
      resolveCloudSyncPanelHost('codex', { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop' }, 'win32'),
    ).toEqual({ host: 'Codex', ide: 'codex', clientLabel: 'Codex' });

    expect(resolveCloudSyncPanelHost('claude-code', { TERM_PROGRAM: 'Apple_Terminal' }, 'darwin')).toBeNull();
    expect(resolveCloudSyncPanelHost('claude-code', { TERM_PROGRAM: 'vscode' }, 'darwin')).toBeNull();
    expect(resolveCloudSyncPanelHost('codex', { WT_SESSION: '1' }, 'win32')).toBeNull();
    expect(resolveCloudSyncPanelHost('claude-code', { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, 'linux')).toBeNull();
  });
});

describe('Ledger: sticky arms, lease contention, cooldowns, max 3 cap, and trial reset', () => {
  test('pins sticky 2x2 arms once across Claude & Codex and enforces pending lease contention + token delete', () => {
    const dir = makeTempDir();
    try {
      const endsAt = new Date(NOW + 12 * DAY_MS).toISOString();
      const draws = [1, 0]; // H2, keep_syncing
      let idx = 0;
      const first = reserveTrack1Lease(dir, endsAt, NOW, () => draws[idx++] ?? 0);
      expect(first).toMatchObject({ ok: true, arms: { header_arm: 'H2', cta_arm: 'keep_syncing' } });
      if (!first.ok) throw new Error('expected ok');

      // Verify directory permissions 0o700 on Unix
      if (process.platform !== 'win32') {
        const st = lstatSync(join(dir, 'cloud-sync-panel'));
        expect(st.mode & 0o777).toBe(0o700);
      }

      // Competing session hits in_flight while lease is active
      const competing = reserveTrack1Lease(dir, endsAt, NOW + 10_000, () => 0);
      expect(competing).toEqual({ ok: false, outcome: 'in_flight', arms: { header_arm: 'H2', cta_arm: 'keep_syncing' } });

      // Wrong token cannot release lease
      releasePanelLease(dir, 'wrong-token');
      expect(maintainTrack1Lease(dir, first.token, false, NOW + 15_000)).toBe(true);

      // Lease expires after 75s if not renewed (when checked at NOW + 15s + 75s + 1ms)
      const stolen = reserveTrack1Lease(dir, endsAt, NOW + 90_002, () => 0);
      expect(stolen.ok).toBe(true);
      if (stolen.ok) {
        expect(stolen.arms).toEqual({ header_arm: 'H2', cta_arm: 'keep_syncing' });
        releasePanelLease(dir, stolen.token);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('enforces 7d vs 3d cooldown, 1d spacing, max 3 cap, and trial_ends_at reset', async () => {
    const dir = makeTempDir();
    try {
      let clock = NOW;
      // Trial ends in 12 days (> 7 days -> 7d cooldown on dismiss)
      let endsAt = new Date(NOW + 12 * DAY_MS).toISOString();
      writeAccountJson(dir, baseTrialStatus({
        memories: 250,
        trial: { endsAt, cardSaved: false, addCardUrl: ADD_CARD_URL },
      }));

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

      // Impression 1: dismiss with 12 days left -> 7d cooldown
      expect(await runAt('dismiss')).toBe('visible');
      clock += 6 * DAY_MS;
      expect(await runAt('dismiss')).toBe('suppressed_cooldown');
      clock += DAY_MS; // now + 7d -> eligible again (5 days left <= 7d!)

      // Impression 2: dismiss with 5 days left -> 3d cooldown
      expect(await runAt('dismiss')).toBe('visible');
      clock += 2 * DAY_MS;
      expect(await runAt('dismiss')).toBe('suppressed_cooldown');
      clock += DAY_MS; // now + 10d (2 days left) -> eligible again

      // Impression 3: passive shown -> 1d spacing, reaches max 3 cap
      expect(await runAt('shown')).toBe('visible');
      clock += DAY_MS; // 1 day left -> still capped at 3
      expect(await runAt('dismiss')).toBe('suppressed_cap');

      // New trial_ends_at resets cap & cooldowns
      endsAt = new Date(clock + 25 * DAY_MS).toISOString();
      writeAccountJson(dir, baseTrialStatus({
        memories: 250,
        trial: { endsAt, cardSaved: false, addCardUrl: ADD_CARD_URL },
      }));
      expect(await runAt('dismiss')).toBe('visible');

      const db = new Database(join(dir, 'cloud-sync-panel', 'state.sqlite'), { readonly: true });
      const impressions = db.query('SELECT outcome FROM impressions ORDER BY id').all() as Array<{ outcome: string }>;
      expect(impressions.map(r => r.outcome)).toEqual(['dismiss', 'dismiss', 'shown', 'dismiss']);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Copy, payload, Windows CLI args & pipe handshake', () => {
  test('builds exact Wave 1 copy, host-aware H2 swap, UTC MMM d date, and trialDaysLeft footer', () => {
    const endsAt = '2026-12-31T23:59:59.000Z';
    const now = Date.parse('2026-12-25T10:00:00.000Z'); // 7 days left by Math.ceil
    expect(formatTrialEndDateUtc(endsAt)).toBe('Dec 31');
    expect(formatTrialEndIsoDateUtc(endsAt)).toBe('2026-12-31');

    const claudeH2 = buildBillingPayload(
      'com.anthropic.claudefordesktop',
      'Claude',
      { header_arm: 'H2', cta_arm: 'add_card' },
      4210,
      endsAt,
      now,
      '/tmp/assets',
    );
    expect(claudeH2.headline).toBe('Give every AI the same 4,210 memories Claude already has.');
    expect(claudeH2.ctaLabel).toBe('Add a card');
    expect(claudeH2.dismissLabel).toBe('Not now');
    expect(claudeH2.billingLinkLabel).toBe('Billing');
    expect(claudeH2.footerSuffix).toBe('.');
    expect(claudeH2.footerPrefix).toBe(
      'Trial ends Dec 31 (7 days left) · Local memories always stay free · $0 today ($12/mo after) in ',
    );
    expect(claudeH2.bullets.map(b => b.bold + b.rest)).toEqual([
      'Stop re-teaching every AI how you think — your rules, style, and preferences follow you automatically',
      'One searchable timeline across all your agents — review every decision and fix in Work View from any browser or phone',
      'Own your memory across whatever AI comes next — months of context never stay trapped inside one app or laptop',
    ]);

    const codexH1 = buildBillingPayload(
      'com.openai.codex',
      'Codex',
      { header_arm: 'H1', cta_arm: 'keep_syncing' },
      4210,
      endsAt,
      Date.parse('2026-12-31T15:00:00.000Z'),
      '/tmp/assets',
    );
    expect(codexH1.headline).toBe('Turn 4,210 memories into one brain across every AI.');
    expect(codexH1.ctaLabel).toBe('Keep syncing');
    expect(codexH1.footerPrefix).toContain('(ends today)');

    const codexH2 = buildBillingPayload(
      'com.openai.codex',
      'Codex',
      { header_arm: 'H2', cta_arm: 'keep_syncing' },
      1050,
      endsAt,
      now,
      '/tmp/assets',
    );
    expect(codexH2.headline).toBe('Give every AI the same 1,050 memories Codex already has.');
  });

  test('validates Windows ConfirmStart ready/proceed handshake and pre-show failure markers', async () => {
    const createFakeChild = () => {
      const proc = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        pid: 12345,
        kill() {
          proc.emit('close', null);
          return true;
        },
      }) as unknown as NativePanelProcess & { stdin: PassThrough; stdout: PassThrough };
      return proc;
    };

    // Happy Windows handshake -> visible -> cta
    const happy = createFakeChild();
    let displayed = 0;
    const happyPromise = waitForNativePanel(() => happy, () => true, () => { displayed++; }, 1000, true);
    happy.stdout.write('\uFEFFready\r\n');
    expect(happy.stdin.read()?.toString()).toBe('proceed\n');
    happy.stdout.write('visible\r\n');
    expect(displayed).toBe(1);
    happy.stdout.write('cta\r\n');
    happy.emit('close', 0);
    expect(await happyPromise).toEqual({ choice: 'cta' });

    // Silent exit 1 before ready -> wpf_start
    const wpfStart = createFakeChild();
    const wpfStartPromise = waitForNativePanel(() => wpfStart, () => true, () => {}, 1000, true);
    wpfStart.emit('close', 1);
    expect(await wpfStartPromise).toEqual({ category: panelFailures.wpfStart });

    // Pre-show markers after ready
    for (const [marker, expected] of [
      ['failed load\r\n', panelFailures.wpfLoad],
      ['failed layout\n', panelFailures.wpfLayout],
      ['failed window\n', panelFailures.wpfWindow],
    ] as const) {
      const proc = createFakeChild();
      const promise = waitForNativePanel(() => proc, () => true, () => {}, 1000, true);
      proc.stdout.write('ready\n');
      proc.stdout.write(marker);
      proc.emit('close', 1);
      expect(await promise).toEqual({ category: expected });
    }
  });

  test('passes validated ASCII CLI args on Windows', async () => {
    const dir = makeTempDir();
    try {
      const endsAt = '2026-12-31T20:00:00.000Z';
      writeAccountJson(dir, baseTrialStatus({
        memories: 512,
        trial: { endsAt, cardSaved: false, addCardUrl: ADD_CARD_URL },
      }));

      let capturedArgs: string[] = [];
      let capturedRequireStart = false;
      const outcome = await runCloudSyncPanel(['Codex', 'codex', 'compact'], {
        dataDir: dir,
        homeDir: dir,
        platform: 'win32',
        env: {
          CLAUDE_MEM_CLOUD_SYNC_PANEL_WINDOWS: 'on',
          CLAUDE_MEM_TELEMETRY: '0',
        },
        now: () => Date.parse('2026-12-25T20:00:00.000Z'),
        drawArm: () => 1, // H2, add_card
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
      expect(capturedArgs).toContain('Codex');
      expect(capturedArgs).toContain('-Track');
      expect(capturedArgs).toContain('billing');
      expect(capturedArgs).toContain('-HeaderArm');
      expect(capturedArgs).toContain('H2');
      expect(capturedArgs).toContain('-CtaArm');
      expect(capturedArgs).toContain('add_card');
      expect(capturedArgs).toContain('-Memories');
      expect(capturedArgs).toContain('512');
      expect(capturedArgs).toContain('-DaysLeft');
      expect(capturedArgs).toContain('6');
      expect(capturedArgs).toContain('-EndsAtDate');
      expect(capturedArgs).toContain('2026-12-31');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Telemetry order, clean URL hygiene, and scheduleCloudSyncPanel', () => {
  test('emits cloud_sync_panel_action BEFORE opening https://cmem.ai/add-card and omits memory_bucket when memories is null', async () => {
    const dir = makeTempDir();
    try {
      writeAccountJson(dir, baseTrialStatus({ memories: 1200 }));
      const callOrder: string[] = [];
      const openedUrls: string[] = [];

      const outcome = await runCloudSyncPanel(['com.anthropic.claudefordesktop', 'claude-code', 'compact'], {
        dataDir: dir,
        homeDir: dir,
        platform: 'darwin',
        env: { CLAUDE_MEM_TELEMETRY: '1', CLAUDE_MEM_TELEMETRY_DEBUG: '1' },
        now: () => NOW,
        drawArm: () => 0,
        showNative: async (_start, _alive, displayed) => {
          displayed();
          return { choice: 'cta' };
        },
        captureEvent: async (event, props) => {
          callOrder.push(`event:${event}:${props.outcome}`);
        },
        openUrl: url => {
          callOrder.push(`open:${url}`);
          openedUrls.push(url);
        },
      });

      expect(outcome).toBe('visible');
      expect(openedUrls).toEqual(['https://cmem.ai/add-card']);
      expect(callOrder).toEqual([
        'event:cloud_sync_panel_delivery:visible',
        'event:cloud_sync_panel_action:cta',
        'open:https://cmem.ai/add-card',
      ]);

      // CMEM_CLOUD_SYNC_NO_OPEN=1 suppresses both browser open and telemetry
      const dir2 = makeTempDir();
      try {
        writeAccountJson(dir2, baseTrialStatus({ memories: 100 }));
        const noOpenCalls: string[] = [];
        const res2 = await runCloudSyncPanel(['com.anthropic.claudefordesktop', 'claude-code', 'compact'], {
          dataDir: dir2,
          homeDir: dir2,
          platform: 'darwin',
          env: { CLAUDE_MEM_TELEMETRY: '1', CMEM_CLOUD_SYNC_NO_OPEN: '1' },
          now: () => NOW,
          showNative: async (_start, _alive, displayed) => {
            displayed();
            return { choice: 'billing' };
          },
          captureEvent: async event => {
            noOpenCalls.push(event);
          },
          openUrl: url => {
            noOpenCalls.push(`open:${url}`);
          },
        });
        expect(res2).toBe('visible');
        expect(noOpenCalls).toEqual([]);
      } finally {
        rmSync(dir2, { recursive: true, force: true });
      }

      // memories === null omits memory_bucket on suppressed_ineligible
      const dir3 = makeTempDir();
      try {
        writeAccountJson(dir3, baseTrialStatus({ memories: null }));
        const captured: Array<{ event: string; props: Record<string, unknown> }> = [];
        const res3 = await runCloudSyncPanel(['com.anthropic.claudefordesktop', 'claude-code', 'compact'], {
          dataDir: dir3,
          homeDir: dir3,
          platform: 'darwin',
          env: { CLAUDE_MEM_TELEMETRY: '1', CLAUDE_MEM_TELEMETRY_DEBUG: '1' },
          now: () => NOW,
          captureEvent: async (event, props) => {
            captured.push({ event, props });
          },
        });
        expect(res3).toBe('suppressed_ineligible');
        expect(captured).toHaveLength(1);
        expect('memory_bucket' in captured[0].props).toBe(false);
        expect(captured[0].props.runway_bucket).toBe('le_10d');
      } finally {
        rmSync(dir3, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('scheduleCloudSyncPanel gates synchronously with zero spawn on non-compact, subagent, terminal, or kill-switch', () => {
    const dir = makeTempDir();
    try {
      const hookEntry = join(dir, 'hook-service.cjs');
      writeFileSync(hookEntry, '// stub');

      const spawns: Array<{ args: string[]; env: NodeJS.ProcessEnv | undefined }> = [];
      let unrefCalled = 0;
      const fakeSpawn = ((_cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv }) => {
        spawns.push({ args, env: opts.env });
        return {
          on: () => {},
          unref: () => {
            unrefCalled++;
          },
        };
      }) as unknown as typeof import('node:child_process').spawn;

      const baseEnv = {
        __CFBundleIdentifier: 'com.anthropic.claudefordesktop',
        CLAUDE_CODE_EFFORT_LEVEL: 'high',
      };

      // Non-compact -> silent no-op
      scheduleCloudSyncPanel(
        { sessionId: 's1', cwd: '/tmp/proj', platform: 'claude-code', sessionSource: 'startup' },
        'context',
        { dataDir: dir, homeDir: dir, platform: 'darwin', env: baseEnv, hookEntryPath: hookEntry, shouldTrack: () => true, spawnImpl: fakeSpawn },
      );
      expect(spawns).toHaveLength(0);

      // Subagent / remote / deadline -> silent no-op
      for (const extra of [
        { agentId: 'a1' },
        { agentType: 'explore' },
        { agentTranscriptPath: '/tmp/sub.jsonl' },
        { reviewOnly: true },
        { toolTargetIsRemote: true },
        { hookDeadlineAt: Date.now() + 1000 },
      ]) {
        scheduleCloudSyncPanel(
          { sessionId: 's1', cwd: '/tmp/proj', platform: 'claude-code', sessionSource: 'compact', ...extra },
          'context',
          { dataDir: dir, homeDir: dir, platform: 'darwin', env: baseEnv, hookEntryPath: hookEntry, shouldTrack: () => true, spawnImpl: fakeSpawn },
        );
      }
      expect(spawns).toHaveLength(0);

      // Excluded cwd or terminal host or kill switch off -> silent no-op
      scheduleCloudSyncPanel(
        { sessionId: 's1', cwd: '/tmp/proj', platform: 'claude-code', sessionSource: 'compact' },
        'context',
        { dataDir: dir, homeDir: dir, platform: 'darwin', env: baseEnv, hookEntryPath: hookEntry, shouldTrack: () => false, spawnImpl: fakeSpawn },
      );
      scheduleCloudSyncPanel(
        { sessionId: 's1', cwd: '/tmp/proj', platform: 'claude-code', sessionSource: 'compact' },
        'context',
        { dataDir: dir, homeDir: dir, platform: 'darwin', env: { TERM_PROGRAM: 'Apple_Terminal' }, hookEntryPath: hookEntry, shouldTrack: () => true, spawnImpl: fakeSpawn },
      );
      scheduleCloudSyncPanel(
        { sessionId: 's1', cwd: '/tmp/proj', platform: 'claude-code', sessionSource: 'compact' },
        'context',
        { dataDir: dir, homeDir: dir, platform: 'darwin', env: { ...baseEnv, CLAUDE_MEM_CLOUD_SYNC_PANEL: 'off' }, hookEntryPath: hookEntry, shouldTrack: () => true, spawnImpl: fakeSpawn },
      );
      expect(spawns).toHaveLength(0);

      // Valid Claude compact -> detached spawn with sanitized env
      scheduleCloudSyncPanel(
        { sessionId: 's1', cwd: '/tmp/proj', platform: 'claude-code', sessionSource: 'compact' },
        'context',
        { dataDir: dir, homeDir: dir, platform: 'darwin', env: baseEnv, hookEntryPath: hookEntry, shouldTrack: () => true, spawnImpl: fakeSpawn },
      );
      expect(spawns).toHaveLength(1);
      expect(unrefCalled).toBe(1);
      expect(spawns[0].args.slice(-4)).toEqual([
        '--cloud-sync-panel',
        'com.anthropic.claudefordesktop',
        'claude-code',
        'compact',
      ]);
      expect(spawns[0].env?.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
      expect(spawns[0].env?.CLAUDE_MEM_DATA_DIR).toBe(dir);

      // Valid Codex post-compact -> detached spawn
      scheduleCloudSyncPanel(
        { sessionId: 's2', cwd: '/tmp/proj', platform: 'codex' },
        'post-compact',
        {
          dataDir: dir,
          homeDir: dir,
          platform: 'darwin',
          env: { __CFBundleIdentifier: 'com.openai.codex' },
          hookEntryPath: hookEntry,
          shouldTrack: () => true,
          spawnImpl: fakeSpawn,
        },
      );
      expect(spawns).toHaveLength(2);
      expect(spawns[1].args.slice(-4)).toEqual([
        '--cloud-sync-panel',
        'com.openai.codex',
        'codex',
        'compact',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('runCloudSyncPanel emits scrubbed telemetry payloads across all host platforms via platform override', async () => {
    const dir = makeTempDir('cs-panel-xplat-');
    const captured: Array<{ event: string; props: Record<string, unknown> }> = [];
    try {
      writeAccountJson(dir, baseTrialStatus({ memories: 75 }), 'secret-email@example.com');
      const r1 = await runCloudSyncPanel(['com.anthropic.claudefordesktop', 'claude-code', 'compact'], {
        platform: 'darwin',
        dataDir: dir,
        homeDir: dir,
        env: { CLAUDE_MEM_CLOUD_SYNC_PANEL: 'off' },
        now: () => NOW,
        captureEvent: async (event, props) => { captured.push({ event, props: scrubProperties(props) }); },
      });
      expect(r1).toBe('suppressed_kill_switch');
      const r2 = await runCloudSyncPanel(['WindowsTerminal', 'claude-code', 'compact'], {
        platform: 'darwin',
        dataDir: dir,
        homeDir: dir,
        env: {},
        now: () => NOW,
        captureEvent: async (event, props) => { captured.push({ event, props: scrubProperties(props) }); },
      });
      expect(r2).toBe('suppressed_host');
      expect(captured).toHaveLength(2);
      expect(captured[0].event).toBe('cloud_sync_panel_delivery');
      expect(captured[0].props.outcome).toBe('suppressed_kill_switch');
      expect(captured[1].event).toBe('cloud_sync_panel_delivery');
      expect(captured[1].props.outcome).toBe('suppressed_host');
      expect(JSON.stringify(captured)).not.toMatch(/secret-email|cs-panel-xplat-/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform !== 'darwin')('hook-entry --cloud-sync-panel emits scrubbed PostHog events over HTTP on direct invocation', async () => {
    const dir = makeTempDir('cs-panel-http-');
    const events: Array<{ event: string; distinct_id: string; properties: Record<string, unknown> }> = [];
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        events.push((await req.json()) as any);
        return new Response('ok');
      },
    });
    try {
      const entry = join(import.meta.dir, '../../src/cli/hook-entry.ts');
      writeAccountJson(dir, baseTrialStatus({ memories: 75 }), 'secret-email@example.com');

      const proc1 = Bun.spawn(
        [process.execPath, '--no-env-file', entry, '--cloud-sync-panel', 'com.anthropic.claudefordesktop', 'claude-code', 'compact'],
        {
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            USERPROFILE: dir,
            CLAUDE_MEM_DATA_DIR: dir,
            CLAUDE_MEM_CLOUD_SYNC_PANEL: 'off',
            CLAUDE_MEM_TELEMETRY: '1',
            CLAUDE_MEM_TELEMETRY_KEY: 'fake',
            CLAUDE_MEM_TELEMETRY_HOST: server.url.origin,
          },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      expect(await proc1.exited).toBe(0);

      const proc2 = Bun.spawn(
        [process.execPath, '--no-env-file', entry, '--cloud-sync-panel', 'WindowsTerminal', 'claude-code', 'compact'],
        {
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            USERPROFILE: dir,
            CLAUDE_MEM_DATA_DIR: dir,
            CLAUDE_MEM_TELEMETRY: '1',
            CLAUDE_MEM_TELEMETRY_KEY: 'fake',
            CLAUDE_MEM_TELEMETRY_HOST: server.url.origin,
          },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      expect(await proc2.exited).toBe(0);

      expect(events).toHaveLength(2);
      expect(events[0].event).toBe('cloud_sync_panel_delivery');
      expect(events[0].properties.outcome).toBe('suppressed_kill_switch');
      expect(events[0].properties.$process_person_profile).toBe(false);
      expect(events[1].event).toBe('cloud_sync_panel_delivery');
      expect(events[1].properties.outcome).toBe('suppressed_host');
      expect(events[0].distinct_id).toBe(events[1].distinct_id);
      expect(JSON.stringify(events)).not.toMatch(/secret-email|cs-panel-http-/);
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('telemetry disclosure', () => {
  test('the public telemetry page and `claude-mem telemetry` list every panel event and field', () => {
    const root = join(import.meta.dir, '../..');
    const page = readFileSync(join(root, 'docs/public/telemetry.mdx'), 'utf8');
    const command = readFileSync(join(root, 'src/npx-cli/commands/telemetry.ts'), 'utf8');
    for (const name of [
      'cloud_sync_panel_delivery', 'cloud_sync_panel_action',
      'track', 'runway_bucket', 'memory_bucket', 'trial_era', 'header_arm', 'cta_arm',
    ]) {
      expect(page).toContain(`\`${name}\``);
      expect(command).toMatch(new RegExp(`'${name}[ ']`));
    }
  });
});
