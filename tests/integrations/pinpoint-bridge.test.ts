import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { ingestObservation, ingestSummarize, setIngestContext } from '../../src/services/worker/http/shared.js';
import {
  PINPOINT_BRIDGE_DEFAULT_MAX_CHARS,
  PINPOINT_TRACE_INSPECT_MAX_CHARS,
  capTraceInspectionOutput,
  capturePinpointTraceMemory,
  distillPinpointTraceDiff,
  isPinpointBridgeEnabled,
  parsePinpointTracesJsonl,
  redactSensitiveContent,
  resolvePinpointBridgeConfig,
  scrubAndTruncate,
  selectPinpointBeforeAfterTraces,
  shouldSkipObserverForPinpointBridge,
} from '../../src/services/integrations/pinpoint-bridge.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Pinpoint bridge settings & observer skip gate', () => {
  it('defaults to opt-in off with skip-observer off and 1500 max chars', () => {
    const defaults = SettingsDefaultsManager.getAllDefaults();
    expect(defaults.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED).toBe('false');
    expect(defaults.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER).toBe('false');
    expect(defaults.CLAUDE_MEM_PINPOINT_BRIDGE_MAX_CHARS).toBe('1500');

    expect(isPinpointBridgeEnabled({})).toBe(false);
    expect(resolvePinpointBridgeConfig({})).toEqual({
      enabled: false,
      skipObserver: false,
      maxChars: PINPOINT_BRIDGE_DEFAULT_MAX_CHARS,
    });
  });

  it('skips observer only when bridge is enabled, skip-observer is true, and .pinpoint/traces.jsonl exists', () => {
    const untracedRepo = makeTempDir('pinpoint-untraced-');
    const tracedRepo = makeTempDir('pinpoint-traced-');
    mkdirSync(join(tracedRepo, '.pinpoint'), { recursive: true });
    writeFileSync(join(tracedRepo, '.pinpoint', 'traces.jsonl'), '{"traceId":"1","ok":false}\n');

    expect(shouldSkipObserverForPinpointBridge({}, tracedRepo)).toBe(false);
    expect(
      shouldSkipObserverForPinpointBridge(
        { CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED: 'true', CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER: 'false' },
        tracedRepo,
      ),
    ).toBe(false);
    expect(
      shouldSkipObserverForPinpointBridge(
        { CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED: 'false', CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER: 'true' },
        tracedRepo,
      ),
    ).toBe(false);
    expect(
      shouldSkipObserverForPinpointBridge(
        { CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED: 'true', CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER: 'true' },
        untracedRepo,
      ),
    ).toBe(false);
    expect(
      shouldSkipObserverForPinpointBridge(
        { CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED: 'true', CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER: 'true' },
        tracedRepo,
      ),
    ).toBe(true);
    // Honors settings.json values when env vars are unset, and env overrides settings.
    expect(
      shouldSkipObserverForPinpointBridge(
        {},
        tracedRepo,
        { CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED: 'true', CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER: 'true' },
      ),
    ).toBe(true);
    expect(
      shouldSkipObserverForPinpointBridge(
        { CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER: 'false' },
        tracedRepo,
        { CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED: 'true', CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER: 'true' },
      ),
    ).toBe(false);
  });

  it('connects traces BEFORE skipping observer: only skips on new session traces, preserves session/branch/commit, falls back on stale/malformed/unchanged files, and honors settings.json', () => {
    const dataDir = makeTempDir('pinpoint-e2e-data-');
    const tracedRepo = makeTempDir('pinpoint-e2e-traced-');
    const staleRepo = makeTempDir('pinpoint-e2e-stale-');
    const malformedRepo = makeTempDir('pinpoint-e2e-malformed-');
    const untracedRepo = makeTempDir('pinpoint-e2e-untraced-');

    const fakeSecret = ['sk', 'live', 'bridgeE2eSecret9876'].join('-');
    const tracedJsonl = [
      JSON.stringify({
        traceId: 'trace-fail-1',
        endpoint: 'POST /oauth/callback',
        status: 500,
        ok: false,
        error: `Bad redirect for Bearer ${fakeSecret}`,
        spans: [{ name: 'handleCallback', file: 'src/oauth.ts', ok: false }],
      }),
      JSON.stringify({
        traceId: 'trace-pass-2',
        endpoint: 'POST /oauth/callback',
        status: 200,
        ok: true,
        spans: [
          { name: 'handleCallback', file: 'src/oauth.ts', ok: true },
          { name: 'validateRedirect', file: 'src/redirect.ts', ok: true },
        ],
      }),
    ].join('\n') + '\n';

    mkdirSync(join(tracedRepo, '.pinpoint'), { recursive: true });
    mkdirSync(join(staleRepo, '.pinpoint'), { recursive: true });
    writeFileSync(join(staleRepo, '.pinpoint', 'traces.jsonl'), tracedJsonl);

    mkdirSync(join(malformedRepo, '.pinpoint'), { recursive: true });
    writeFileSync(join(malformedRepo, '.pinpoint', 'traces.jsonl'), 'not-json-at-all\n\n');

    // Configure opt-in ONLY via settings.json (no env vars set) to prove settings.json works end-to-end.
    writeFileSync(
      join(dataDir, 'settings.json'),
      JSON.stringify({
        CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED: 'true',
        CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER: 'true',
      }),
    );

    const script = String.raw`
import { join } from 'node:path';
import { utimesSync, writeFileSync } from 'node:fs';
import { SessionStore } from './src/services/sqlite/SessionStore.ts';
import { SessionManager } from './src/services/worker/SessionManager.ts';
import { ingestObservation, ingestSummarize, setIngestContext } from './src/services/worker/http/shared.ts';
import { capturePinpointTraceMemory } from './src/services/integrations/pinpoint-bridge.ts';

const dataDir = process.env.CLAUDE_MEM_DATA_DIR;
const tracedRepo = process.env.TEST_TRACED_REPO;
const staleRepo = process.env.TEST_STALE_REPO;
const malformedRepo = process.env.TEST_MALFORMED_REPO;
const untracedRepo = process.env.TEST_UNTRACED_REPO;
const tracedJsonl = process.env.TEST_TRACED_JSONL;
const branch = 'feat/oauth-redirect';
const commitShaA = 'a'.repeat(40);
const commitShaB = 'b'.repeat(40);
const commitShaC = 'c'.repeat(40);

const store = new SessionStore(join(dataDir, 'claude-mem.db'));
const dbManager = {
  getConnection: () => store.db,
  getSessionStore: () => store,
  getSessionById: (id) => store.getSessionById(id),
  getChromaSync: () => null,
  getCloudSync: () => null,
};
const sessionManager = new SessionManager(dbManager);
setIngestContext({
  sessionManager,
  dbManager,
  eventBroadcaster: {
    broadcastObservationQueued: () => {},
    broadcastSummarizeQueued: () => {},
  },
});

try {
  // 1. New trace written during session: tool calls ALWAYS reach the observer (never swallowed).
  //    Stop #1 inserts a new trace row, marks handoff committed, and skips passive summarization;
  //    subsequent Edits and Stop #2 on the unchanged file (even after mid-session commits B/C)
  //    insert nothing new and DO NOT skip!
  const tracedSessionId = store.createSDKSession('sess-traced', 'traced-proj', 'fix oauth redirect');
  store.saveUserPrompt('sess-traced', 1, 'fix oauth redirect');
  const tracesFile = join(tracedRepo, '.pinpoint', 'traces.jsonl');
  writeFileSync(tracesFile, tracedJsonl);
  const futureTime = new Date(Date.now() + 2000);
  utimesSync(tracesFile, futureTime, futureTime);

  const obs1 = await ingestObservation({
    contentSessionId: 'sess-traced',
    toolName: 'Bash',
    toolInput: { command: 'pinpoint run npm test' },
    toolResponse: 'pass',
    cwd: tracedRepo,
    branch,
    commitSha: commitShaA,
  });
  const pendingAfterObs1 = sessionManager.getMessageBuffer().getPendingCount(tracedSessionId);

  let stop1HandedOff = false;
  const stop1 = await ingestSummarize(
    {
      contentSessionId: 'sess-traced',
      lastAssistantMessage: 'Fixed OAuth redirect.',
      cwd: tracedRepo,
      branch,
      commitSha: commitShaA,
    },
    undefined,
    { markHandedOff: () => { stop1HandedOff = true; } },
  );
  const pendingAfterStop1 = sessionManager.getMessageBuffer().getPendingCount(tracedSessionId);

  const obs2 = await ingestObservation({
    contentSessionId: 'sess-traced',
    toolName: 'Read',
    toolInput: { file_path: 'src/other.ts' },
    toolResponse: 'ok',
    cwd: tracedRepo,
    branch,
    commitSha: commitShaA,
  });
  // Mid-session commits on the SAME unchanged trace file MUST NOT skip observer or Stop!
  const obs3AfterCommitB = await ingestObservation({
    contentSessionId: 'sess-traced',
    toolName: 'Edit',
    toolInput: { file_path: 'src/other.ts' },
    toolResponse: 'ok',
    cwd: tracedRepo,
    branch,
    commitSha: commitShaB,
  });
  const obs4AfterCommitC = await ingestObservation({
    contentSessionId: 'sess-traced',
    toolName: 'Edit',
    toolInput: { file_path: 'src/more.ts' },
    toolResponse: 'ok',
    cwd: tracedRepo,
    branch,
    commitSha: commitShaC,
  });
  const stopAfterCommitC = await ingestSummarize({
    contentSessionId: 'sess-traced',
    lastAssistantMessage: 'Committed follow-up edits.',
    cwd: tracedRepo,
    branch,
    commitSha: commitShaC,
  });
  const pendingAfterStop = sessionManager.getMessageBuffer().getPendingCount(tracedSessionId);

  const savedRows = store.db.query(
    'SELECT id, memory_session_id, title, narrative, metadata, branch, commit_sha FROM observations WHERE project = ?',
  ).all('traced-proj');
  const sessionRow = store.getSessionById(tracedSessionId);

  // 2. Old trace file predating session start MUST NOT skip any tool calls.
  const staleFile = join(staleRepo, '.pinpoint', 'traces.jsonl');
  const oldTime = new Date(Date.now() - 60_000);
  utimesSync(staleFile, oldTime, oldTime);
  const staleSessionId = store.createSDKSession('sess-stale', 'stale-proj', 'unrelated work');
  store.saveUserPrompt('sess-stale', 1, 'unrelated work');
  const staleObs1 = await ingestObservation({
    contentSessionId: 'sess-stale',
    toolName: 'Read',
    toolInput: { file_path: 'src/a.ts' },
    toolResponse: 'ok',
    cwd: staleRepo,
  });
  const staleSum = await ingestSummarize({
    contentSessionId: 'sess-stale',
    lastAssistantMessage: 'Done.',
    cwd: staleRepo,
  });
  const stalePending = sessionManager.getMessageBuffer().getPendingCount(staleSessionId);
  const staleSavedCount = store.db.query('SELECT COUNT(*) AS n FROM observations WHERE project = ?').get('stale-proj').n;

  // 3. Malformed traces.jsonl (including {"ok":false,"spans":[null]}): never throws and falls back to observer.
  writeFileSync(join(malformedRepo, '.pinpoint', 'traces.jsonl'), '{"ok":false,"spans":[null]}\n');
  const malformedSessionId = store.createSDKSession('sess-malformed', 'malformed-proj', 'debug crash');
  store.saveUserPrompt('sess-malformed', 1, 'debug crash');
  const malformedFile = join(malformedRepo, '.pinpoint', 'traces.jsonl');
  utimesSync(malformedFile, futureTime, futureTime);
  const malformedObs = await ingestObservation({
    contentSessionId: 'sess-malformed',
    toolName: 'Read',
    toolInput: { file_path: 'src/app.ts' },
    toolResponse: 'ok',
    cwd: malformedRepo,
  });

  // 4. Completely invalid JSONL: cannot save -> MUST NOT skip passive observer.
  writeFileSync(malformedFile, 'not-json-at-all\n');
  utimesSync(malformedFile, futureTime, futureTime);
  const invalidJsonObs = await ingestObservation({
    contentSessionId: 'sess-malformed',
    toolName: 'Read',
    toolInput: { file_path: 'src/b.ts' },
    toolResponse: 'ok',
    cwd: malformedRepo,
  });
  const malformedPending = sessionManager.getMessageBuffer().getPendingCount(malformedSessionId);

  // 5. Untraced repo: MUST NOT skip passive observer.
  const untracedSessionId = store.createSDKSession('sess-untraced', 'untraced-proj', 'edit docs');
  store.saveUserPrompt('sess-untraced', 1, 'edit docs');
  const untracedObs = await ingestObservation({
    contentSessionId: 'sess-untraced',
    toolName: 'Read',
    toolInput: { file_path: 'README.md' },
    toolResponse: 'ok',
    cwd: untracedRepo,
  });
  const untracedPending = sessionManager.getMessageBuffer().getPendingCount(untracedSessionId);

  const disabledCapture = capturePinpointTraceMemory(dbManager, 'traced-proj', {
    cwd: tracedRepo,
    env: { CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED: 'false' },
    settings: {},
  });

  console.log(JSON.stringify({
    obs1,
    pendingAfterObs1,
    stop1,
    stop1HandedOff,
    pendingAfterStop1,
    obs2,
    obs3AfterCommitB,
    obs4AfterCommitC,
    stopAfterCommitC,
    pendingAfterStop,
    savedRows,
    sessionMemoryId: sessionRow?.memory_session_id,
    staleObs1,
    staleSum,
    stalePending,
    staleSavedCount,
    malformedObs,
    invalidJsonObs,
    malformedPending,
    untracedObs,
    untracedPending,
    disabledCapture,
  }));
} finally {
  store.close();
}
`;

    const childEnv = { ...process.env };
    delete childEnv.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED;
    delete childEnv.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER;
    const run = Bun.spawnSync([process.execPath, '-e', script], {
      cwd: join(import.meta.dir, '../..'),
      env: {
        ...childEnv,
        CLAUDE_MEM_DATA_DIR: dataDir,
        TEST_TRACED_REPO: tracedRepo,
        TEST_STALE_REPO: staleRepo,
        TEST_MALFORMED_REPO: malformedRepo,
        TEST_UNTRACED_REPO: untracedRepo,
        TEST_TRACED_JSONL: tracedJsonl,
      },
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 30_000,
    });
    if (run.exitCode !== 0) {
      throw new Error(new TextDecoder().decode(run.stderr));
    }
    const outcome = JSON.parse(new TextDecoder().decode(run.stdout).trim().split('\n').at(-1)!);

    // 1. Tool calls NEVER get swallowed by Pinpoint bridge; Stop #1 inserts the new trace
    //    row, marks handoff committed, and skips passive summary; subsequent Edits and Stop #2
    //    on the unchanged file (even after mid-session commits B and C) DO NOT skip!
    expect(outcome.obs1.status).not.toBe('skipped');
    expect(outcome.pendingAfterObs1).toBe(1);
    expect(outcome.stop1).toEqual({ status: 'skipped', reason: 'pinpoint_bridge_captured' });
    expect(outcome.stop1HandedOff).toBe(true);
    expect(outcome.pendingAfterStop1).toBe(1);
    expect(outcome.obs2.status).not.toBe('skipped');
    expect(outcome.obs3AfterCommitB.status).not.toBe('skipped');
    expect(outcome.obs4AfterCommitC.status).not.toBe('skipped');
    expect(outcome.stopAfterCommitC.status).not.toBe('skipped');
    expect(outcome.pendingAfterStop).toBe(5);

    // Saved observation carries the active session's memory_session_id, branch, and original commit_sha (NOT cleared).
    expect(outcome.savedRows).toHaveLength(1);
    expect(outcome.savedRows[0].memory_session_id).toBe(outcome.sessionMemoryId);
    expect(outcome.savedRows[0].memory_session_id).not.toMatch(/^manual-/);
    expect(outcome.savedRows[0].branch).toBe('feat/oauth-redirect');
    expect(outcome.savedRows[0].commit_sha).toBe('a'.repeat(40));
    expect(outcome.savedRows[0].narrative).not.toContain(fakeSecret);
    expect(outcome.savedRows[0].narrative).toContain('validateRedirect');
    const meta = JSON.parse(outcome.savedRows[0].metadata);
    expect(meta.source).toBe('pinpoint-bridge');
    expect(meta.verified).toBe(true);

    // 2. Old trace file predating session start does not capture or skip observer.
    expect(outcome.staleObs1.status).not.toBe('skipped');
    expect(outcome.staleSum.status).not.toBe('skipped');
    expect(outcome.stalePending).toBe(2);
    expect(outcome.staleSavedCount).toBe(0);

    // 3 & 4. Malformed spans:[null] does not throw, and invalid JSONL falls back to observer.
    expect(outcome.malformedObs.ok).toBe(true);
    expect(outcome.invalidJsonObs.ok).toBe(true);
    expect(outcome.invalidJsonObs.status).not.toBe('skipped');
    expect(outcome.malformedPending).toBeGreaterThan(0);

    // 5. Untraced repo falls back to observer; disabled returns bridge_disabled.
    expect(outcome.untracedObs.status).not.toBe('skipped');
    expect(outcome.untracedPending).toBeGreaterThan(0);
    expect(outcome.disabledCapture).toEqual({ captured: false, reason: 'bridge_disabled' });
  });

  it('handles malformed spans:[null], lone failures without "-> pass", and never pairs unrelated endpoints', () => {
    // 1. Malformed spans:[null] parses cleanly and never throws in distillation.
    const parsedMalformed = parsePinpointTracesJsonl('{"ok":false,"status":500,"spans":[null,{"name":"realSpan","ok":false}]}\n');
    expect(parsedMalformed).toHaveLength(1);
    expect(parsedMalformed[0]!.spans).toHaveLength(1);
    const malformedDistilled = distillPinpointTraceDiff(
      { ok: false, status: 500, spans: [null as any] },
      null,
      { project: 'shop' },
    );
    expect(malformedDistilled.enabled).toBe(true);

    // 2. Lone failure (no after trace) says "unresolved", never "500 -> pass".
    const loneFail = selectPinpointBeforeAfterTraces([
      { traceId: 'f1', endpoint: 'POST /checkout', status: 500, ok: false, error: 'card declined' },
    ]);
    expect(loneFail.before?.status).toBe(500);
    expect(loneFail.after).toBeNull();
    expect(loneFail.verified).toBe(false);
    const loneDistilled = distillPinpointTraceDiff(loneFail.before, loneFail.after, { project: 'shop' });
    expect(loneDistilled.afterStatus).toBe('unresolved');
    expect(loneDistilled.title).toContain('500 (unresolved)');
    expect(loneDistilled.title).not.toContain('-> pass');
    expect(loneDistilled.diffSummary).toContain('Status: 500 (unresolved)');
    expect(loneDistilled.diffSummary).not.toContain('500 -> pass');

    // 3. Unrelated requests (POST /checkout 500 + GET /health 200) are NEVER paired or marked verified.
    const unrelatedPair = selectPinpointBeforeAfterTraces([
      { traceId: 'f1', endpoint: 'POST /checkout', status: 500, ok: false, error: 'boom' },
      { traceId: 'p1', endpoint: 'GET /health', status: 200, ok: true },
    ]);
    expect(unrelatedPair.before).toBeNull();
    expect(unrelatedPair.after?.endpoint).toBe('GET /health');
    expect(unrelatedPair.verified).toBe(false);
    const unrelatedDistilled = distillPinpointTraceDiff(unrelatedPair.before, unrelatedPair.after, { project: 'shop' });
    expect(unrelatedDistilled.title).not.toContain('500 -> 200');
    expect(unrelatedDistilled.title).toContain('GET /health: 200');

    // 4. Matching endpoint (POST /checkout 500 -> POST /checkout 200) pairs and marks verified.
    const matchedPair = selectPinpointBeforeAfterTraces([
      { traceId: 'f1', endpoint: 'POST /checkout', status: 500, ok: false, error: 'boom' },
      { traceId: 'p1', endpoint: 'GET /health', status: 200, ok: true },
      { traceId: 'p2', endpoint: 'POST /checkout', status: 200, ok: true },
    ]);
    expect(matchedPair.before?.traceId).toBe('f1');
    expect(matchedPair.after?.traceId).toBe('p2');
    expect(matchedPair.verified).toBe(true);

    // 5. Two targetless traces (no endpoint or entryPoint on either) NEVER pair (null !== null).
    const targetlessPair = selectPinpointBeforeAfterTraces([
      { traceId: 'f-no-target', status: 500, ok: false, error: 'boom' },
      { traceId: 'p-no-target', status: 200, ok: true },
    ]);
    expect(targetlessPair.before).toBeNull();
    expect(targetlessPair.after?.traceId).toBe('p-no-target');
    expect(targetlessPair.verified).toBe(false);
  });

  it('scrubs endpoint/entryPoint in saved metadata and never captures traces after a private turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cmem-pinpoint-sec-'));
    const dataDir = mkdtempSync(join(tmpdir(), 'cmem-pinpoint-sec-data-'));
    tempDirs.push(dir, dataDir);
    mkdirSync(join(dir, '.pinpoint'), { recursive: true });
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
      CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED: 'true',
      CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER: 'true',
    }));

    const store = new SessionStore(join(dataDir, 'claude-mem.db'));
    const queuedObs: unknown[] = [];
    const queuedSum: unknown[] = [];
    const dbManager = {
      getConnection: () => store.db,
      getSessionStore: () => store,
      getChromaSync: () => null,
      getCloudSync: () => null,
    };
    const deps = {
      sessionManager: {
        getSession: () => undefined,
        queueObservation: (...args: unknown[]) => { queuedObs.push(args); return queuedObs.length; },
        queueSummarize: (...args: unknown[]) => { queuedSum.push(args); return queuedSum.length; },
        setSessionMode: () => {},
        setObserverClaudeConfigDir: () => {},
      },
      dbManager,
      eventBroadcaster: {
        broadcastObservationQueued: () => {},
        broadcastSummarizeQueued: () => {},
      },
      ensureGeneratorRunning: async () => {},
    } as any;

    const prevEnabled = process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED;
    const prevSkip = process.env.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER;
    process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = 'true';
    process.env.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER = 'true';
    setIngestContext(deps);

    try {
      // 1. Scrub endpoint & entryPoint in metadata.pinpointBridge before saving to SQLite.
      const secretCode = 'oauthSecretCode987654';
      const secretEmail = 'private.user@example.com';
      writeFileSync(
        join(dir, '.pinpoint', 'traces.jsonl'),
        [
          JSON.stringify({
            traceId: 'sec-1',
            endpoint: `GET /oauth/cb?code=${secretCode}&user=${secretEmail}`,
            entryPoint: `handleCb_${secretEmail}`,
            status: 200,
            ok: true,
            spans: [{ name: 'handleCb', file: 'src/oauth.ts', ok: true }],
          }),
        ].join('\n') + '\n',
      );

      const captured = capturePinpointTraceMemory(dbManager as any, 'sec-proj', {
        cwd: dir,
        project: 'sec-proj',
        env: process.env,
      });
      expect(captured.captured).toBe(true);
      if (captured.captured) {
        const savedRow = store.db
          .prepare('SELECT metadata FROM observations WHERE id = ?')
          .get(captured.observationId) as { metadata: string | null };
        expect(savedRow.metadata).toBeTruthy();
        expect(savedRow.metadata).not.toContain(secretCode);
        expect(savedRow.metadata).not.toContain(secretEmail);
        const parsedMeta = JSON.parse(savedRow.metadata!) as {
          pinpointBridge?: { endpoint?: string; entryPoint?: string };
        };
        expect(parsedMeta.pinpointBridge?.endpoint).toContain('<redacted');
        expect(parsedMeta.pinpointBridge?.entryPoint).toContain('<redacted');
      }

      // 2. Private turn followed by a later public Stop/observation in the SAME session MUST NOT
      //    capture .pinpoint/traces.jsonl written during the private turn.
      const contentSessionId = 'sec-private-session';
      const sessionDbId = store.createSDKSession(contentSessionId, 'sec-proj', '', undefined, 'claude');
      store.savePrivatePromptTurn(contentSessionId, sessionDbId, Date.now() - 10_000);

      // Private turn writes a sensitive trace (ordinary private text, not a credential token)
      writeFileSync(
        join(dir, '.pinpoint', 'traces.jsonl'),
        JSON.stringify({
          traceId: 'priv-trace-1',
          endpoint: 'POST /internal/private-note',
          status: 500,
          ok: false,
          error: 'Confidential M&A acquisition target notes',
          spans: [{ name: 'saveDraft', file: 'src/drafts.ts', ok: false }],
        }) + '\n',
      );

      // Later public turn arrives in the same session
      store.saveUserPrompt(contentSessionId, 2, 'Thanks, check formatting', sessionDbId);
      const countBefore = (store.db.prepare('SELECT COUNT(*) AS c FROM observations').get() as { c: number }).c;

      const pubObs = await ingestObservation({
        contentSessionId,
        platformSource: 'claude',
        toolName: 'Bash',
        toolInput: { command: 'npm run lint' },
        toolResponse: 'ok',
        cwd: dir,
      });
      expect(pubObs.ok).toBe(true);
      expect(pubObs.reason).not.toBe('pinpoint_bridge_captured');
      expect(queuedObs).toHaveLength(1);

      const pubSum = await ingestSummarize(
        {
          contentSessionId,
          platformSource: 'claude',
          lastAssistantMessage: 'Formatting looks good',
          cwd: dir,
        },
        deps,
      );
      expect(pubSum.status).toBe('accepted');
      expect(queuedSum).toHaveLength(1);

      const countAfter = (store.db.prepare('SELECT COUNT(*) AS c FROM observations').get() as { c: number }).c;
      expect(countAfter).toBe(countBefore);

      // 3a. Overlapping active private session: Session 1 (with a private turn) is still ACTIVE,
      //     so a concurrent public Session 2 in the SAME cwd MUST NOT read .pinpoint/traces.jsonl.
      const session2Id = 'sec-public-session-2';
      const session2DbId = store.createSDKSession(session2Id, 'sec-proj', '', undefined, 'claude');
      const nowMs = Date.now();
      const session2Start = nowMs - 2_000;
      store.db.prepare('UPDATE sdk_sessions SET started_at_epoch = ? WHERE id = ?').run(session2Start, session2DbId);
      store.setSessionCwd(session2DbId, dir);
      store.saveUserPrompt(session2Id, 1, 'Verify checkout passes', session2DbId);

      writeFileSync(
        join(dir, '.pinpoint', 'traces.jsonl'),
        [
          // Untimestamped private failure from Session 1
          JSON.stringify({
            traceId: 'priv-untimestamped',
            endpoint: 'POST /checkout',
            status: 500,
            ok: false,
            error: 'PRIVATE_UNTIMESTAMPED_LEAK',
            spans: [{ name: 'chargeCard', file: 'src/pay.ts', ok: false }],
          }),
          // Older timestamped private failure from Session 1
          JSON.stringify({
            traceId: 'priv-old-ts',
            wall: new Date(session2Start - 3_000).toISOString(),
            endpoint: 'POST /checkout',
            status: 500,
            ok: false,
            error: 'PRIVATE_TIMESTAMPED_LEAK',
            spans: [{ name: 'chargeCard', file: 'src/pay.ts', ok: false }],
          }),
          // Fresh passing trace
          JSON.stringify({
            traceId: 'pub-s2-pass',
            wall: new Date(nowMs + 500).toISOString(),
            endpoint: 'POST /checkout',
            status: 200,
            ok: true,
            spans: [{ name: 'chargeCard', file: 'src/pay.ts', ok: true }],
          }),
        ].join('\n') + '\n',
      );
      process.env.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER = 'false';

      const overlapSum = await ingestSummarize(
        {
          contentSessionId: session2Id,
          platformSource: 'claude',
          lastAssistantMessage: 'While private session 1 is still active',
          cwd: dir,
        },
        deps,
      );
      expect(overlapSum.status).toBe('accepted');
      expect(
        (store.db.prepare('SELECT COUNT(*) AS c FROM observations WHERE id > ?').get(countAfter) as { c: number }).c,
      ).toBe(0);

      // 3b. Completed prior private session: once Session 1 completed strictly BEFORE Session 2 started,
      //     Session 2 captures ONLY its own timestamped trace (dropping Session 1's timestamped & untimestamped failures).
      store.db
        .prepare("UPDATE sdk_sessions SET status = 'completed', completed_at_epoch = ? WHERE id = ?")
        .run(session2Start - 1_500, sessionDbId);

      const s2Sum = await ingestSummarize(
        {
          contentSessionId: session2Id,
          platformSource: 'claude',
          lastAssistantMessage: 'Checkout passed',
          cwd: dir,
        },
        deps,
      );
      expect(s2Sum.status).toBe('accepted');

      const s2Rows = store.db
        .prepare('SELECT title, narrative, metadata FROM observations WHERE id > ?')
        .all(countAfter) as Array<{ title: string; narrative: string; metadata: string | null }>;
      expect(s2Rows).toHaveLength(1);
      const savedText = `${s2Rows[0]!.title}\n${s2Rows[0]!.narrative}\n${s2Rows[0]!.metadata ?? ''}`;
      expect(savedText).not.toContain('PRIVATE_UNTIMESTAMPED_LEAK');
      expect(savedText).not.toContain('PRIVATE_TIMESTAMPED_LEAK');
      expect(savedText).not.toContain('500 -> 200');
      expect(savedText).not.toContain('Before:');
      expect(savedText).toContain('POST /checkout');

      // 3c. Overlapping newer private session started AFTER Session 2 began: even if Session 3
      //     writes a newer timestamped private trace and completes, Session 2 MUST NOT capture it.
      const session3Id = 'sec-overlapping-private-3';
      const session3DbId = store.createSDKSession(session3Id, 'sec-proj', '', undefined, 'claude');
      store.setSessionCwd(session3DbId, dir);
      store.savePrivatePromptTurn(session3Id, session3DbId, nowMs + 1_000);
      store.db
        .prepare("UPDATE sdk_sessions SET status = 'completed', completed_at_epoch = ? WHERE id = ?")
        .run(nowMs + 1_500, session3DbId);

      writeFileSync(
        join(dir, '.pinpoint', 'traces.jsonl'),
        JSON.stringify({
          traceId: 'priv-s3-overlap',
          wall: new Date(nowMs + 1_200).toISOString(),
          endpoint: 'POST /secret-billing',
          status: 500,
          ok: false,
          error: 'OVERLAPPING_PRIVATE_SESSION_LEAK',
          spans: [{ name: 'billSecret', file: 'src/bill.ts', ok: false }],
        }) + '\n',
      );

      const countBeforeOverlap3 = (store.db.prepare('SELECT COUNT(*) AS c FROM observations').get() as { c: number }).c;
      await ingestSummarize(
        {
          contentSessionId: session2Id,
          platformSource: 'claude',
          lastAssistantMessage: 'Follow-up turn on session 2',
          cwd: dir,
        },
        deps,
      );
      expect(
        (store.db.prepare('SELECT COUNT(*) AS c FROM observations').get() as { c: number }).c,
      ).toBe(countBeforeOverlap3);

      // 3d. Direct capturePinpointTraceMemory refuses latestPrivateTurnEpoch >= sessionStartedAtEpoch.
      const directOverlap = capturePinpointTraceMemory(dbManager as any, 'sec-proj', {
        cwd: dir,
        project: 'sec-proj',
        sessionStartedAtEpoch: session2Start,
        latestPrivateTurnEpoch: nowMs + 1_000,
        env: process.env,
      });
      expect(directOverlap).toEqual({ captured: false, reason: 'private_turn_overlap' });
    } finally {
      setIngestContext(null);
      store.close();
      if (prevEnabled === undefined) delete process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED;
      else process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = prevEnabled;
      if (prevSkip === undefined) delete process.env.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER;
      else process.env.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER = prevSkip;
    }
  });

  it('never swallows tool calls on unrelated traces and only skips Stop when saveMemory really inserts a row (including traceId-only reruns)', async () => {
    const dir = makeTempDir('cmem-pinpoint-probes-');
    const dataDir = makeTempDir('cmem-pinpoint-probes-data-');
    mkdirSync(join(dir, '.pinpoint'), { recursive: true });
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
      CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED: 'true',
      CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER: 'true',
    }));

    const store = new SessionStore(join(dataDir, 'claude-mem.db'));
    const queuedObs: unknown[] = [];
    const queuedSum: unknown[] = [];
    const dbManager = {
      getConnection: () => store.db,
      getSessionStore: () => store,
      getChromaSync: () => null,
      getCloudSync: () => null,
    };
    const deps = {
      sessionManager: {
        getSession: () => undefined,
        queueObservation: (...args: unknown[]) => { queuedObs.push(args); return queuedObs.length; },
        queueSummarize: (...args: unknown[]) => { queuedSum.push(args); return queuedSum.length; },
        setSessionMode: () => {},
        setObserverClaudeConfigDir: () => {},
        getMessageBuffer: () => ({ hasSeenToolUse: () => false, getMessagesByIds: () => [] }),
        lastReadFingerprint: new Map(),
        recordTriageReceived: () => {},
        recordTriageRuleSkipped: () => {},
      },
      dbManager,
      eventBroadcaster: {
        broadcastObservationQueued: () => {},
        broadcastSummarizeQueued: () => {},
      },
      ensureGeneratorRunning: async () => {},
    } as any;

    const prevEnabled = process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED;
    const prevSkip = process.env.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER;
    process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = 'true';
    process.env.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER = 'true';
    setIngestContext(deps);

    try {
      const contentSessionId = 'probe-session-1';
      const sessionDbId = store.createSDKSession(contentSessionId, 'probe-proj', 'edit routes', undefined, 'claude');
      store.setSessionCwd(sessionDbId, dir);
      store.saveUserPrompt(contentSessionId, 1, 'edit routes', sessionDbId);

      // Probe 2: Unrelated traces (GET /status/0, /1, /2 and repeating GET /health) appended
      // between three Edit calls MUST NEVER swallow any Edit call.
      const tracesPath = join(dir, '.pinpoint', 'traces.jsonl');
      const unrelatedLines: string[] = [];
      for (let i = 0; i < 3; i++) {
        unrelatedLines.push(JSON.stringify({
          traceId: `status-${i}`,
          endpoint: `GET /status/${i}`,
          status: 200,
          ok: true,
        }));
        unrelatedLines.push(JSON.stringify({
          traceId: `health-${i}`,
          endpoint: 'GET /health',
          status: 200,
          ok: true,
        }));
        writeFileSync(tracesPath, unrelatedLines.join('\n') + '\n');
        const editRes = await ingestObservation({
          contentSessionId,
          platformSource: 'claude',
          toolName: 'Edit',
          toolInput: { file_path: `src/route-${i}.ts` },
          toolResponse: 'ok',
          cwd: dir,
          toolUseId: `edit-use-${i}`,
        });
        expect(editRes.ok).toBe(true);
        expect(editRes.reason).not.toBe('pinpoint_bridge_captured');
      }
      expect(queuedObs).toHaveLength(3);

      // Probe 3: Write a real trace run; Stop #1 inserts 1 row, marks handoff committed, and skips.
      writeFileSync(
        tracesPath,
        [
          JSON.stringify({
            traceId: 'run1-fail',
            endpoint: 'POST /orders',
            status: 500,
            ok: false,
            error: 'null order total',
            spans: [{ name: 'createOrder', file: 'src/orders.ts', ok: false }],
          }),
          JSON.stringify({
            traceId: 'run1-pass',
            endpoint: 'POST /orders',
            status: 200,
            ok: true,
            spans: [{ name: 'createOrder', file: 'src/orders.ts', ok: true }],
          }),
        ].join('\n') + '\n',
      );
      let stop1Committed = false;
      const stop1 = await ingestSummarize(
        {
          contentSessionId,
          platformSource: 'claude',
          lastAssistantMessage: 'Fixed order total calculation.',
          cwd: dir,
        },
        deps,
        { markHandedOff: () => { stop1Committed = true; } },
      );
      expect(stop1).toEqual({ status: 'skipped', reason: 'pinpoint_bridge_captured' });
      expect(stop1Committed).toBe(true);
      expect(queuedSum).toHaveLength(0);
      expect(
        (store.db.prepare('SELECT COUNT(*) AS c FROM observations WHERE project = ?').get('probe-proj') as { c: number }).c,
      ).toBe(1);

      // Now write a second run that differs ONLY in traceId, followed by 2 Edits and Stop #2.
      // Nothing new is inserted, so NEITHER the 2 Edits NOR Stop #2 may be skipped!
      writeFileSync(
        tracesPath,
        [
          JSON.stringify({
            traceId: 'run2-different-id-fail',
            endpoint: 'POST /orders',
            status: 500,
            ok: false,
            error: 'null order total',
            spans: [{ name: 'createOrder', file: 'src/orders.ts', ok: false }],
          }),
          JSON.stringify({
            traceId: 'run2-different-id-pass',
            endpoint: 'POST /orders',
            status: 200,
            ok: true,
            spans: [{ name: 'createOrder', file: 'src/orders.ts', ok: true }],
          }),
        ].join('\n') + '\n',
      );
      const editAfterRerun1 = await ingestObservation({
        contentSessionId,
        platformSource: 'claude',
        toolName: 'Edit',
        toolInput: { file_path: 'src/orders.ts' },
        toolResponse: 'ok',
        cwd: dir,
      });
      const editAfterRerun2 = await ingestObservation({
        contentSessionId,
        platformSource: 'claude',
        toolName: 'Edit',
        toolInput: { file_path: 'src/orders.test.ts' },
        toolResponse: 'ok',
        cwd: dir,
      });
      expect(editAfterRerun1.reason).not.toBe('pinpoint_bridge_captured');
      expect(editAfterRerun2.reason).not.toBe('pinpoint_bridge_captured');
      expect(queuedObs).toHaveLength(5);

      const stop2 = await ingestSummarize(
        {
          contentSessionId,
          platformSource: 'claude',
          lastAssistantMessage: 'Added unit tests.',
          cwd: dir,
        },
        deps,
      );
      expect(stop2.status).toBe('accepted');
      expect(queuedSum).toHaveLength(1);
      expect(
        (store.db.prepare('SELECT COUNT(*) AS c FROM observations WHERE project = ?').get('probe-proj') as { c: number }).c,
      ).toBe(1);

      // Even if the fingerprint row metadata were altered/absent so sourceFingerprint misses
      // and SQLite content-hash dedup inside storeObservation reuses the existing row,
      // saveMemory reports inserted: false and Stop #3 MUST NOT skip!
      store.db.prepare("UPDATE observations SET metadata = '{}' WHERE project = ?").run('probe-proj');
      const stop3 = await ingestSummarize(
        {
          contentSessionId,
          platformSource: 'claude',
          lastAssistantMessage: 'Refactored formatting.',
          cwd: dir,
        },
        deps,
      );
      expect(stop3.status).toBe('accepted');
      expect(queuedSum).toHaveLength(2);
      expect(
        (store.db.prepare('SELECT COUNT(*) AS c FROM observations WHERE project = ?').get('probe-proj') as { c: number }).c,
      ).toBe(1);
    } finally {
      setIngestContext(null);
      store.close();
      if (prevEnabled === undefined) delete process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED;
      else process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = prevEnabled;
      if (prevSkip === undefined) delete process.env.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER;
      else process.env.CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER = prevSkip;
    }
  });
});

describe('Pinpoint bridge deterministic scrubber & trace diff distillation', () => {
  it('scrubs headers, Bearer, JWTs, prefixed keys, raw/encoded query params, and emails', () => {
    // Construct synthetic credential fixtures dynamically so static secret scanners do not flag test literals.
    const fakeJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ1c2VyXzEyMyJ9', 'sigSecretXYZ123'].join('.');
    const fakeOpenAiKey = ['sk', 'test', 'openai', 'secret', '999999'].join('-');
    const fakeStripeKey = ['pk', 'live', 'stripePublicOrSecret9999'].join('_');
    const fakeWebhookKey = ['whsec', 'webhookSigningSecret123456'].join('_');
    const fakeTokKey = ['tok', 'sessionTokenSecret12345'].join('_');
    const fakeGhPat = ['ghp', 'githubPersonalAccessToken1234567890abcd'].join('_');
    const fakeGoogleKey = ['AIza', 'SyFakeGoogleApiKey1234567890abcdef'].join('');
    const fakeSlackToken = ['xoxb', '1234567890', 'slackbotsecret'].join('-');

    const sampleSecrets = [
      'authHeaderValSecret123',
      'sessionid=cookieSecret999',
      'sid=setCookieSecret888',
      'apiKeySecret777',
      'webhookSecret666',
      'authTokenSecret555',
      'standaloneBearerSecret444',
      fakeJwt,
      fakeOpenAiKey,
      fakeStripeKey,
      fakeWebhookKey,
      fakeTokKey,
      fakeGhPat,
      fakeGoogleKey,
      fakeSlackToken,
      'rawQuerySecretToken111',
      'rawQueryApiKey222',
      'encodedTokenSecret333',
      'encodedApiKey444',
      'alice.dev@example.com',
      'bob.ops%40corp.example.org',
    ];

    const payload = [
      'Authorization: Bearer authHeaderValSecret123',
      'Cookie: sessionid=cookieSecret999; theme=dark',
      'Set-Cookie: sid=setCookieSecret888; HttpOnly',
      'X-API-Key: apiKeySecret777',
      'X-Webhook-Secret: webhookSecret666',
      'X-Auth-Token: authTokenSecret555',
      'Header note: Bearer standaloneBearerSecret444',
      `JWT: ${fakeJwt}`,
      `Keys: ${[fakeOpenAiKey, fakeStripeKey, fakeWebhookKey, fakeTokKey, fakeGhPat, fakeGoogleKey, fakeSlackToken].join(' ')}`,
      'Raw URL: https://api.test/cb?token=rawQuerySecretToken111&api_key=rawQueryApiKey222&page=1',
      'Encoded URL: https://api.test/cb%3Ftoken%3DencodedTokenSecret333%26api_key%3DencodedApiKey444%26ok%3D1',
      'Contacts: alice.dev@example.com and bob.ops%40corp.example.org',
    ].join('\n');

    const res = redactSensitiveContent(payload);
    expect(res.totalCount).toBeGreaterThanOrEqual(15);
    for (const secret of sampleSecrets) {
      expect(res.redacted).not.toContain(secret);
    }
    expect(res.redacted).toContain('&page=1');
    expect(res.redacted).toContain('%26ok%3D1');
  });

  it('scrubs BEFORE truncation so trailing secrets never leak past maxChars', () => {
    const padding = 'step_ok '.repeat(350); // ~2800 chars
    const leadingSecret = ['sk', 'test', 'leading', 'secret', '999'].join('-');
    const input = `start ${leadingSecret} ${padding} tail_secret https://app.test/oauth%3Ftoken%3DtrailingEncodedSecret999%26api_key%3DtrailingKey888 alice@tail.example.com`;
    const result = scrubAndTruncate(input, 1500);

    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(1500);
    expect(result.redactedCount).toBeGreaterThanOrEqual(3);
    expect(result.text).not.toContain(leadingSecret);
    expect(result.text).not.toContain('trailingEncodedSecret999');
    expect(result.text).not.toContain('trailingKey888');
    expect(result.text).not.toContain('alice@tail.example.com');
  });

  it('scrubs JSON set-cookie arrays, mixed query params, multi-line Set-Cookie without double counting, and boundary prefixed keys without partial <redacted tags', () => {
    const cookieJson = JSON.stringify({
      headers: {
        'set-cookie': ['sid=cookie_one', 'csrf=cookie_two', 'prefs=cookie_three'],
      },
    });
    const scrubbedCookieJson = redactSensitiveContent(cookieJson);
    expect(scrubbedCookieJson.redacted).not.toContain('cookie_one');
    expect(scrubbedCookieJson.redacted).not.toContain('cookie_two');
    expect(scrubbedCookieJson.redacted).not.toContain('cookie_three');
    expect(scrubbedCookieJson.totalCount).toBe(3);
    expect(() => JSON.parse(scrubbedCookieJson.redacted)).not.toThrow();

    const multiLineCookies = 'Set-Cookie: sid=cookie_one; Path=/\nSet-Cookie: csrf=cookie_two; HttpOnly';
    const scrubbedMultiLine = redactSensitiveContent(multiLineCookies);
    expect(scrubbedMultiLine.redacted).not.toContain('cookie_one');
    expect(scrubbedMultiLine.redacted).not.toContain('cookie_two');
    expect(scrubbedMultiLine.totalCount).toBe(2);

    const mixedUrl = 'https://cb.test?token%3Dsecret_mixed_123&api_key%3Dkey_mixed_456&other=1';
    const scrubbedMixed = redactSensitiveContent(mixedUrl);
    expect(scrubbedMixed.redacted).not.toContain('secret_mixed_123');
    expect(scrubbedMixed.redacted).not.toContain('key_mixed_456');
    expect(scrubbedMixed.redacted).toContain('&other=1');
    expect(scrubbedMixed.totalCount).toBe(2);

    const boundaryKey = ['sk', 'secretBoundaryKey9876543210'].join('-');
    for (const padLen of [1490, 1493, 1496]) {
      const boundaryInput = `${'A'.repeat(padLen)}${boundaryKey} tail`;
      const boundaryRes = scrubAndTruncate(boundaryInput, 1500);
      expect(boundaryRes.redactedCount).toBe(1);
      expect(boundaryRes.text.length).toBeLessThanOrEqual(1500);
      expect(boundaryRes.text).not.toContain('sk-');
      expect(boundaryRes.text).not.toContain('secretBoundaryKey');
      expect(boundaryRes.text).not.toMatch(/<redacted[^>]*$/);
      expect(boundaryRes.text).not.toMatch(/<r(?:e(?:d(?:a(?:c(?:t(?:ed?)?)?)?)?)?)?\.\.\.$/);
    }

    // Benign lowercase kebab-case words remain untouched.
    const benign = redactSensitiveContent('task-runner ask-question disk-usage');
    expect(benign.totalCount).toBe(0);
    expect(benign.redacted).toBe('task-runner ask-question disk-usage');
  });

  it('parses JSONL traces and distills a compact <=1500-char before/after trace diff', () => {
    const fakeTraceJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxIn0', 'abc123456'].join('.');
    const jsonl = [
      JSON.stringify({
        traceId: 't-fail',
        endpoint: 'POST /oauth/callback',
        status: 500,
        ok: false,
        error: `Invalid redirect with Bearer ${fakeTraceJwt}`,
        durationMs: 42,
        spans: [
          { name: 'handleCallback', file: 'src/oauth.ts', caller: 'router', ok: false, error: 'redirect mismatch for user@example.com' },
        ],
      }),
      'not-valid-json',
      JSON.stringify({
        traceId: 't-pass',
        endpoint: 'POST /oauth/callback',
        status: 200,
        ok: true,
        durationMs: 18,
        spans: [
          { name: 'handleCallback', file: 'src/oauth.ts', caller: 'router', ok: true, output: { ok: true } },
          { name: 'validateRedirectUri', file: 'src/redirect.ts', ok: true },
        ],
      }),
    ].join('\n');

    const traces = parsePinpointTracesJsonl(jsonl);
    expect(traces).toHaveLength(2);

    const distilled = distillPinpointTraceDiff(traces[0], traces[1], {
      scenarioId: 'v3_02-mcphub-ssrf-redirect-oauth',
      filesChanged: ['src/oauth.ts', 'src/redirect.ts'],
    });

    expect(distilled.enabled).toBe(true);
    expect(distilled.beforeStatus).toBe('500');
    expect(distilled.afterStatus).toBe('200');
    expect(distilled.callPath).toEqual([
      'POST /oauth/callback',
      'router',
      'handleCallback',
      'validateRedirectUri',
    ]);
    expect(distilled.filesChanged).toEqual(['src/oauth.ts', 'src/redirect.ts']);
    expect(distilled.charCount).toBeLessThanOrEqual(1500);
    expect(distilled.redactedCount).toBeGreaterThanOrEqual(2);
    expect(distilled.text).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(distilled.text).not.toContain('user@example.com');
    expect(distilled.diffSummary).toContain('Added spans: validateRedirectUri');
    expect(distilled.diffSummary).toContain('42ms -> 18ms');
  });

  it('ranks gitDiff-matched spans + caller/callee above CancelledError outer wrapper and normalizes root prefixes', () => {
    const beforeTrace = {
      traceId: 't-v3-03-fail',
      entryPoint: 'Agent.invoke',
      status: 'fail',
      ok: false,
      error: 'CancelledError: outer timeout aborted run',
      spans: [
        { name: 'emitMetric', file: 'telemetry/emitter.ts', line: 5, ok: true },
        { name: '_throwIfCancelled', file: 'agent/agent.ts', line: 1058, caller: 'invoke', ok: false, error: 'CancelledError: Aborted' },
        { name: 'retryModel', file: 'retry/model-retry-strategy.ts', line: 45, caller: 'runTurn', callee: 'sleep', ok: true },
        { name: 'sleep', file: 'retry/model-retry-strategy.ts', line: 88, caller: 'retryModel', ok: true },
      ],
    };
    const afterTrace = {
      traceId: 't-v3-03-pass',
      entryPoint: 'Agent.invoke',
      status: 'pass',
      ok: true,
      spans: [
        { name: 'retryModel', file: 'retry/model-retry-strategy.ts', line: 45, caller: 'runTurn', callee: 'sleep', ok: true },
        { name: 'sleep', file: 'retry/model-retry-strategy.ts', line: 88, caller: 'retryModel', ok: true },
      ],
    };

    const distilled = distillPinpointTraceDiff(beforeTrace, afterTrace, {
      scenarioId: 'v4_04-strands-retry-agent',
      gitDiff: {
        filesChanged: ['src/retry/model-retry-strategy.ts'],
        changedSymbols: ['retryModel', 'sleep'],
        changedHunks: {
          'src/retry/model-retry-strategy.ts': [{ startLine: 40, endLine: 92 }],
        },
      },
    });

    expect(distilled.callPath).toContain('runTurn');
    expect(distilled.callPath).toContain('retryModel');
    expect(distilled.callPath).toContain('sleep');
    expect(distilled.callPath).not.toContain('_throwIfCancelled');
    expect(distilled.callPath).not.toContain('emitMetric');
    expect(distilled.callPath.indexOf('retryModel')).toBeLessThan(distilled.callPath.indexOf('sleep'));
    expect(distilled.diffSummary).toContain('retryModel [trace error:');
    expect(distilled.diffSummary).toContain('CancelledError');

    // Also verify packages/ prefix normalization for monorepo spans
    const monorepoDistilled = distillPinpointTraceDiff(
      {
        traceId: 't-mono-fail',
        ok: false,
        error: 'CancelledError',
        spans: [
          { name: 'dispatch', file: 'core/dispatch.ts', line: 10, ok: false, error: 'CancelledError' },
          { name: 'readCacheWithAuth', file: 'client/src/client/client.ts', line: 52, caller: 'request', ok: true },
        ],
      },
      {
        traceId: 't-mono-pass',
        ok: true,
        spans: [
          { name: 'readCacheWithAuth', file: 'client/src/client/client.ts', line: 52, caller: 'request', ok: true },
        ],
      },
      {
        gitDiff: {
          filesChanged: ['packages/client/src/client/client.ts'],
          changedHunks: {
            'packages/client/src/client/client.ts': [{ startLine: 48, endLine: 60 }],
          },
        },
      },
    );
    expect(monorepoDistilled.callPath).toContain('request');
    expect(monorepoDistilled.callPath).toContain('readCacheWithAuth');
    expect(monorepoDistilled.callPath).not.toContain('dispatch');
  });

  it('capTraceInspectionOutput scrubs 30KB output before slicing to <= 6000 chars and handles 5990..6000 boundaries', () => {
    expect(PINPOINT_TRACE_INSPECT_MAX_CHARS).toBe(6000);

    const inspectSecretPrefix = ['sk', 'test', 'inspect', 'secret', ''].join('-');
    const inspectTrailingTok = ['tok', 'inspect_trailing_9988'].join('_');
    const inspectTrailingWhsec = ['whsec', 'inspect_trailing_11223344'].join('_');
    const lines = [
      '1 POST /api/oauth/callback -> 500 (42 calls, 120ms)',
      ...Array.from(
        { length: 450 },
        (_, i) => `  #${i + 1} step_${i} Authorization: Bearer ${inspectSecretPrefix}${i}999 -> ok`,
      ),
      'threw: Error at callback (src/oauth.ts:88) for alice.ops@example.org',
      'slowest: fetchToken (src/oauth.ts:44) 98.4ms',
      `io: POST https://auth.example.test/token?token=${inspectTrailingTok} -> 401`,
      `trailing ${inspectTrailingWhsec}`,
    ];
    const raw30k = lines.join('\n');
    expect(raw30k.length).toBeGreaterThan(30_000);

    const capped = capTraceInspectionOutput(raw30k);
    expect(capped.truncated).toBe(true);
    expect(capped.text.length).toBeLessThanOrEqual(6000);
    expect(capped.redactedCount).toBeGreaterThanOrEqual(400);
    expect(capped.text).toContain('1 POST /api/oauth/callback');
    expect(capped.text).toContain('threw:');
    expect(capped.text).toContain('slowest:');
    expect(capped.text).toContain('io:');
    expect(capped.text).toContain('--under <n> or --fn <name>');
    expect(capped.text).not.toContain(inspectSecretPrefix);
    expect(capped.text).not.toContain('alice.ops@example.org');
    expect(capped.text).not.toContain(inspectTrailingTok);
    expect(capped.text).not.toContain(inspectTrailingWhsec);

    const boundary6kKey = ['sk', 'secretBoundary6000Key987654'].join('-');
    for (const padLen of [5988, 5992, 5996]) {
      const boundaryInput = `${'A'.repeat(padLen)}${boundary6kKey} tail`;
      const boundaryRes = capTraceInspectionOutput(boundaryInput, 6000);
      expect(boundaryRes.text.length).toBeLessThanOrEqual(6000);
      expect(boundaryRes.text).not.toContain('sk-');
      expect(boundaryRes.text).not.toContain('secretBoundary6000Key');
      expect(boundaryRes.text).not.toMatch(/<redacted[^>]*$/);
    }
  });

  it('scrubs multi-line pretty-printed JSON set-cookie arrays and never splits surrogate pairs at 1500/6000 boundaries', () => {
    const prettyCookieJson = JSON.stringify(
      {
        headers: {
          'set-cookie': [
            'sid=multiline_cookie_secret_1; HttpOnly',
            'csrf=multiline_cookie_secret_2; Path=/',
          ],
          'content-type': 'application/json',
        },
      },
      null,
      2,
    );
    const scrubbed = redactSensitiveContent(prettyCookieJson);
    expect(scrubbed.redacted).not.toContain('multiline_cookie_secret_1');
    expect(scrubbed.redacted).not.toContain('multiline_cookie_secret_2');
    expect(scrubbed.totalCount).toBe(2);
    expect(() => JSON.parse(scrubbed.redacted)).not.toThrow();

    const loneSurrogateRe = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    for (const limit of [1500, 6000]) {
      for (let delta = -4; delta <= 4; delta++) {
        const raw = `${'A'.repeat(Math.max(0, limit - 4 + delta))}🚀${'Z'.repeat(500)}`;
        const truncRes = scrubAndTruncate(raw, limit);
        expect(truncRes.text.length).toBeLessThanOrEqual(limit);
        expect(truncRes.text).not.toMatch(loneSurrogateRe);

        const hint = `\n...[truncated to <= ${limit} chars (~${Math.round(limit / 4)} tokens); narrow with --under <n> or --fn <name>]`;
        const inspectRaw = `${'B'.repeat(Math.max(0, limit - hint.length - 1 + delta))}🚀${'Z'.repeat(500)}`;
        const inspectRes = capTraceInspectionOutput(inspectRaw, limit);
        expect(inspectRes.text.length).toBeLessThanOrEqual(limit);
        expect(inspectRes.text).not.toMatch(loneSurrogateRe);
      }
    }
  });

  it('scrubs multi-line JSON set-cookie array items containing escaped quotes', () => {
    const nastyCookieJson = JSON.stringify(
      {
        headers: {
          'set-cookie': [
            'sid="escaped_cmem_1"; HttpOnly',
            'meta=val[with]brackets_cmem_2; Path=/',
            'csrf=cmem_3',
          ],
          'content-type': 'application/json',
        },
      },
      null,
      2,
    );
    const scrubbed = redactSensitiveContent(nastyCookieJson);
    expect(scrubbed.redacted).not.toContain('escaped_cmem_1');
    expect(scrubbed.redacted).not.toContain('val[with]brackets_cmem_2');
    expect(scrubbed.redacted).not.toContain('cmem_3');
    expect(() => JSON.parse(scrubbed.redacted)).not.toThrow();
  });

  it('handles circular and BigInt span args/output without throwing during distillation', () => {
    const circular: Record<string, unknown> = { ok: true };
    circular.self = circular;
    const distilled = distillPinpointTraceDiff(
      {
        traceId: 't-circ-fail',
        ok: false,
        spans: [{ name: 'encode', args: circular, output: BigInt(42), ok: false }],
      },
      {
        traceId: 't-circ-pass',
        ok: true,
        spans: [{ name: 'encode', args: { id: 1 }, output: { ok: true }, ok: true }],
      },
    );
    expect(distilled.enabled).toBe(true);
    expect(distilled.text).toContain('[unserializable]');
  });
});
