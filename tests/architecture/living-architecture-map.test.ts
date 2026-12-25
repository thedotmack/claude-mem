import { afterEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  detectMapStaleness,
  formatLivingArchitectureMapJson,
  formatLivingArchitectureMapMarkdown,
  mergeRuntimeCallPaths,
} from '../../src/services/architecture/living-architecture-map.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { ContextCacheService } from '../../src/services/worker/ContextCacheService.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { MemoryRoutes } from '../../src/services/worker/http/routes/MemoryRoutes.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { contextCacheKeys, readContextCache } from '../../src/shared/context-cache.js';

const tempDirs: string[] = [];

function makeTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-arch-map-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'src', 'routes'), { recursive: true });
  mkdirSync(join(dir, 'src', 'auth'), { recursive: true });
  writeFileSync(join(dir, 'src', 'routes', 'oauth.ts'), 'export function handleOAuth() { return 1; }\n');
  writeFileSync(join(dir, 'src', 'auth', 'redirect.ts'), 'export function validateRedirect() { return true; }\n');

  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Living Architecture Maps', () => {
  it('keeps distinct call paths separate (never merges A->B->C and A->B->D into A->B->C->D)', () => {
    const repoDir = makeTempRepo();
    const map1 = mergeRuntimeCallPaths('mcphub', [
      {
        project: 'mcphub',
        endpoint: 'POST /oauth/callback',
        entryPoint: 'handleOAuth',
        hops: ['handleOAuth', 'validateRedirect', 'issueToken'],
        edges: [
          { from: 'handleOAuth', to: 'validateRedirect', file: 'src/routes/oauth.ts', line: 12 },
          { from: 'validateRedirect', to: 'issueToken', file: 'src/auth/redirect.ts', line: 4 },
        ],
        files: ['src/routes/oauth.ts'],
      },
      {
        project: 'mcphub',
        endpoint: 'POST /oauth/callback',
        entryPoint: 'handleOAuth',
        hops: ['handleOAuth', 'validateRedirect', 'auditLog'],
        edges: [
          { from: 'handleOAuth', to: 'validateRedirect', file: 'src/routes/oauth.ts', line: 12 },
          { from: 'validateRedirect', to: 'auditLog', file: 'src/auth/redirect.ts', line: 9 },
        ],
        files: ['src/auth/redirect.ts'],
      },
      // Duplicate path should not be duplicated
      {
        project: 'mcphub',
        endpoint: 'POST /oauth/callback',
        entryPoint: 'handleOAuth',
        hops: ['handleOAuth', 'validateRedirect', 'issueToken'],
        files: ['src/routes/oauth.ts'],
      },
    ], { repoDir, now: () => '2026-12-23T00:00:00Z' });

    expect(map1.entries).toHaveLength(1);
    const entry = map1.entries[0]!;
    expect(entry.observationCount).toBe(3);
    expect(entry.callPaths).toEqual([
      ['handleOAuth', 'validateRedirect', 'issueToken'],
      ['handleOAuth', 'validateRedirect', 'auditLog'],
    ]);
    expect(entry.files).toEqual(['src/routes/oauth.ts', 'src/auth/redirect.ts']);
    expect(entry.edges.find(e => e.from === 'handleOAuth' && e.to === 'validateRedirect')?.count).toBe(2);
    expect(Object.keys(entry.sourceHashes).sort()).toEqual(['src/auth/redirect.ts', 'src/routes/oauth.ts']);
    expect(entry.sourceHashes['src/routes/oauth.ts']).toMatch(/^[0-9a-f]{64}$/);
    expect(entry.commitSha).toMatch(/^[0-9a-f]{40}$/);

    const md = formatLivingArchitectureMapMarkdown(map1);
    expect(md).toContain('# Living Architecture Map: mcphub');
    expect(md).toContain('- path: handleOAuth -> validateRedirect -> issueToken');
    expect(md).toContain('- path: handleOAuth -> validateRedirect -> auditLog');
    expect(md).not.toContain('issueToken -> auditLog');

    const jsonParsed = JSON.parse(formatLivingArchitectureMapJson(map1));
    expect(jsonParsed.project).toBe('mcphub');
    expect(jsonParsed.entries).toHaveLength(1);
  });

  it('tracks staleness per entry so saving endpoint B never hides staleness on endpoint A, and blocks path traversal', () => {
    const repoDir = makeTempRepo();
    // 1. Save endpoint A touching src/routes/oauth.ts
    const mapAfterA = mergeRuntimeCallPaths('mcphub', [
      {
        project: 'mcphub',
        endpoint: 'POST /oauth/callback',
        entryPoint: 'handleOAuth',
        hops: ['handleOAuth'],
        files: ['src/routes/oauth.ts'],
      },
    ], { repoDir });

    expect(detectMapStaleness(mapAfterA, repoDir).stale).toBe(false);

    // 2. Edit src/routes/oauth.ts (endpoint A's file)
    writeFileSync(join(repoDir, 'src', 'routes', 'oauth.ts'), 'export function handleOAuth() { return 2; }\n');

    // 3. Save endpoint B touching src/auth/redirect.ts ONLY -> endpoint A MUST STILL BE STALE!
    const mapAfterB = mergeRuntimeCallPaths('mcphub', [
      {
        project: 'mcphub',
        endpoint: 'GET /redirect-check',
        entryPoint: 'validateRedirect',
        hops: ['validateRedirect'],
        files: ['src/auth/redirect.ts'],
      },
    ], { repoDir, existingMap: mapAfterA });

    const staleness = detectMapStaleness(mapAfterB, repoDir);
    expect(staleness.stale).toBe(true);
    expect(staleness.changedFiles).toEqual(['src/routes/oauth.ts']);
    expect(staleness.entryResults['mcphub::POST /oauth/callback']?.stale).toBe(true);
    expect(staleness.entryResults['mcphub::POST /oauth/callback']?.reason).toBe('source_hash_changed');
    expect(staleness.entryResults['mcphub::GET /redirect-check']?.stale).toBe(false);
    expect(staleness.entryResults['mcphub::GET /redirect-check']?.reason).toBe('fresh');

    // 4. Delete src/auth/redirect.ts -> endpoint B becomes source_file_missing
    unlinkSync(join(repoDir, 'src', 'auth', 'redirect.ts'));
    const afterDelete = detectMapStaleness(mapAfterB, repoDir);
    expect(afterDelete.entryResults['mcphub::GET /redirect-check']?.reason).toBe('source_file_missing');
    expect(afterDelete.entryResults['mcphub::GET /redirect-check']?.missingFiles).toEqual(['src/auth/redirect.ts']);

    // 5. Path traversal entries are ignored rather than reading outside repoDir
    const traversalMap = {
      ...mapAfterB,
      entries: mapAfterB.entries.map(e => ({
        ...e,
        sourceHashes: {
          ...e.sourceHashes,
          '../outside-secret.txt': 'deadbeef',
          '/etc/hosts': 'deadbeef',
        },
      })),
    };
    const traversalRes = detectMapStaleness(traversalMap, repoDir, { currentCommitSha: mapAfterB.commitSha });
    expect(traversalRes.changedFiles).not.toContain('../outside-secret.txt');
    expect(traversalRes.changedFiles).not.toContain('/etc/hosts');
  });

  it('preserves target case and detects stale retained paths after a newer path is saved post-edit', () => {
    const repoDir = makeTempRepo();
    const caseMap = mergeRuntimeCallPaths('case-proj', [
      {
        project: 'case-proj',
        endpoint: 'GET /Users',
        entryPoint: 'getUsersUpper',
        hops: ['getUsersUpper'],
        files: ['src/routes/oauth.ts'],
      },
      {
        project: 'case-proj',
        endpoint: 'GET /users',
        entryPoint: 'getUsersLower',
        hops: ['getUsersLower'],
        files: ['src/auth/redirect.ts'],
      },
    ], { repoDir });
    expect(caseMap.entries).toHaveLength(2);
    expect(caseMap.entries.map(e => e.key).sort()).toEqual(['case-proj::GET /Users', 'case-proj::GET /users']);

    // Save path 1 (A -> B -> C) touching src/routes/oauth.ts
    const map1 = mergeRuntimeCallPaths('path-proj', [
      {
        project: 'path-proj',
        endpoint: 'POST /checkout',
        entryPoint: 'handleCheckout',
        hops: ['handleCheckout', 'validateCart', 'chargeCard'],
        files: ['src/routes/oauth.ts'],
      },
    ], { repoDir, now: () => '2026-12-23T01:00:00Z' });
    expect(detectMapStaleness(map1, repoDir).stale).toBe(false);

    // Edit src/routes/oauth.ts, then save path 2 (A -> B -> D) on the SAME endpoint
    writeFileSync(join(repoDir, 'src', 'routes', 'oauth.ts'), 'export function handleOAuth() { return 777; }\n');
    const map2 = mergeRuntimeCallPaths('path-proj', [
      {
        project: 'path-proj',
        endpoint: 'POST /checkout',
        entryPoint: 'handleCheckout',
        hops: ['handleCheckout', 'validateCart', 'chargeWallet'],
        files: ['src/routes/oauth.ts'],
      },
    ], { repoDir, existingMap: map1, now: () => '2026-12-23T02:00:00Z' });

    // Both paths are retained, so path 1 (captured before edit) MUST still flag staleness!
    expect(map2.entries[0]?.callPaths).toHaveLength(2);
    const staleness = detectMapStaleness(map2, repoDir);
    expect(staleness.stale).toBe(true);
    expect(staleness.changedFiles).toEqual(['src/routes/oauth.ts']);
    expect(staleness.entryResults['path-proj::POST /checkout']?.stale).toBe(true);
    expect(staleness.entryResults['path-proj::POST /checkout']?.reason).toBe('source_hash_changed');
  });

  it('scrubs secrets BEFORE pruning/truncating markdown and preserves Verified Invariants + STALE banner', () => {
    const repoDir = makeTempRepo();
    const fakeTok = ['tok', 'secret_endpoint_111'].join('_');
    const fakeInvariantKey = ['sk', 'secret', 'invariant', '9999'].join('-');
    const fakeWhsecPrefix = ['whsec', 'secret_hop'].join('_');
    const map = mergeRuntimeCallPaths('sec-proj', [
      {
        project: 'sec-proj',
        endpoint: `POST /login?token=${fakeTok}`,
        entryPoint: 'loginHandler',
        hops: ['loginHandler', 'checkUser alice.secret@example.com'],
        files: ['src/routes/oauth.ts'],
        invariant: `Always validate redirect with Bearer ${fakeInvariantKey}`,
        updatedAt: '2026-12-23T01:00:00Z',
      },
      {
        project: 'sec-proj',
        endpoint: 'GET /items',
        entryPoint: 'listItems',
        hops: ['listItems', 'queryDb', 'serializeItems'],
        files: ['src/auth/redirect.ts'],
        invariant: 'Scope cache key by tenant id',
        updatedAt: '2026-12-23T02:00:00Z',
      },
      {
        project: 'sec-proj',
        endpoint: 'POST /webhook',
        entryPoint: 'handleWebhook',
        hops: Array.from({ length: 12 }, (_, i) => `step_${i}_${fakeWhsecPrefix}_${i}999`),
        files: ['src/routes/oauth.ts', 'src/auth/redirect.ts'],
        updatedAt: '2026-12-23T03:00:00Z',
      },
    ], {
      repoDir,
      invariants: Array.from({ length: 10 }, (_, i) => `Invariant #${i + 1}: enforce rule ${i + 1}`),
    });

    expect(map.verifiedInvariants).toHaveLength(8);
    expect(map.verifiedInvariants?.at(-1)).toBe('Invariant #10: enforce rule 10');

    writeFileSync(join(repoDir, 'src', 'routes', 'oauth.ts'), 'export function handleOAuth() { return 99; }\n');
    const staleness = detectMapStaleness(map, repoDir);

    const md = formatLivingArchitectureMapMarkdown(map, 750, staleness);
    expect(md.length).toBeLessThanOrEqual(750);
    expect(md).toContain('[STALE: source_hash_changed; changed: src/routes/oauth.ts]');
    expect(md).toContain('## Verified Invariants');
    expect(md).not.toContain(fakeTok);
    expect(md).not.toContain('alice.secret@example.com');
    expect(md).not.toContain(fakeInvariantKey);
    expect(md).not.toContain(fakeWhsecPrefix);
    expect(md).not.toMatch(/<redacted[^>]*$/);

    for (const cap of [140, 145, 150, 155, 160]) {
      const tiny = formatLivingArchitectureMapMarkdown(map, cap, staleness);
      expect(tiny.length).toBeLessThanOrEqual(cap);
      expect(tiny).not.toMatch(/<redacted[^>]*$/);
      expect(tiny).not.toContain(fakeTok);
      expect(tiny).not.toContain(fakeInvariantKey);
    }
  });

  it('enforces off-means-off, strict verified===true, live staleness, and deletes claims when source observation is deleted', async () => {
    expect(SettingsDefaultsManager.getAllDefaults().CLAUDE_MEM_LIVING_MAP_MAX_TOKENS).toBe('800');

    const repoDir = makeTempRepo();
    const dataDir = mkdtempSync(join(tmpdir(), 'cmem-arch-db-'));
    tempDirs.push(dataDir);

    const prevDataDir = process.env.CLAUDE_MEM_DATA_DIR;
    const prevBridge = process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED;
    const prevWelcome = process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED;
    const prevWorkState = process.env.CLAUDE_MEM_WORK_STATE_ENABLED;
    const prevShowLast = process.env.CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE;

    process.env.CLAUDE_MEM_DATA_DIR = dataDir;
    process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED = 'true';
    process.env.CLAUDE_MEM_WORK_STATE_ENABLED = 'false';
    process.env.CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE = 'false';

    ModeManager.getInstance().loadMode('code');
    const store = new SessionStore(join(dataDir, 'claude-mem.db'));
    const dbManager = {
      getConnection: () => store.db,
      getSessionStore: () => store,
      getChromaSync: () => null,
      getCloudSync: () => null,
    };
    const searchManager = new SearchManager(
      new SessionSearch(store.db),
      store,
      null,
      new FormattingService(),
      new TimelineService(),
    );
    let searchRoutes!: SearchRoutes;
    const contextCache = new ContextCacheService({
      debounceMs: 60_000,
      expandProjectReadKeys: projects => store.getProjectReadKeys(projects),
      listCatalogProjects: () => store.getProjectCatalog().projects,
      renderVariant: keys => searchRoutes.renderContextVariant(keys),
    });
    searchRoutes = new SearchRoutes(searchManager, contextCache);
    const memoryRoutes = new MemoryRoutes(dbManager as any, 'arch-e2e-proj');

    const app = express();
    app.use(express.json());
    searchRoutes.setupRoutes(app);
    memoryRoutes.setupRoutes(app);
    contextCache.start();

    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const project = 'arch-e2e-proj';
      const fakeSaveKey = ['sk', 'secret', '123456'].join('-');

      // 1. Off means off: when bridge is disabled, saveMemory does NOT record any living map.
      process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = 'false';
      const offSave = await fetch(`${baseUrl}/api/memory/save`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          project,
          cwd: repoDir,
          title: 'Off-mode save',
          text: 'Should not create map while bridge is off',
          metadata: {
            source: 'pinpoint-bridge',
            verified: true,
            pinpointBridge: {
              source: 'pinpoint-bridge',
              verified: true,
              entryPoint: 'handleOAuth',
              callPath: ['handleOAuth'],
              filesChanged: ['src/routes/oauth.ts'],
            },
          },
        }),
      });
      expect(offSave.status).toBe(200);
      expect(store.getLivingArchitectureMap(project)).toBeNull();

      // Enable bridge for remaining tests
      process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = 'true';

      // 2. Strict verified === true: omitted verified and verified: false MUST NOT create a map
      for (const verifiedMeta of [{}, { verified: false }]) {
        const res = await fetch(`${baseUrl}/api/memory/save`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            project,
            cwd: repoDir,
            title: 'Unverified attempt',
            text: `Attempt without strict verified:true (${JSON.stringify(verifiedMeta)})`,
            metadata: {
              source: 'pinpoint-bridge',
              ...verifiedMeta,
              pinpointBridge: {
                source: 'pinpoint-bridge',
                ...verifiedMeta,
                entryPoint: 'handleOAuth',
                callPath: ['handleOAuth'],
                filesChanged: ['src/routes/oauth.ts'],
                invariant: 'Must not be persisted',
              },
            },
          }),
        });
        expect(res.status).toBe(200);
      }
      expect(store.getLivingArchitectureMap(project)).toBeNull();

      // 3. Verified save (verified: true) persists map entry, scrubs secrets, and injects at SessionStart
      const verifiedRes = await fetch(`${baseUrl}/api/memory/save`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          project,
          cwd: repoDir,
          title: 'Pinpoint [s1]: handleOAuth fix',
          text: 'Fixed OAuth redirect validation',
          metadata: {
            source: 'pinpoint-bridge',
            verified: true,
            pinpointBridge: {
              source: 'pinpoint-bridge',
              scenarioId: 's1',
              verified: true,
              entryPoint: 'handleOAuth',
              endpoint: 'POST /oauth/callback',
              callPath: ['handleOAuth', 'validateRedirect'],
              edges: [{ from: 'handleOAuth', to: 'validateRedirect', file: 'src/auth/redirect.ts', line: 1 }],
              filesChanged: ['src/routes/oauth.ts', 'src/auth/redirect.ts'],
              invariant: `Reject unverified redirect host for Bearer ${fakeSaveKey}`,
            },
          },
        }),
      });
      expect(verifiedRes.status).toBe(200);
      const verifiedJson = await verifiedRes.json() as { id: number };

      const stored = store.getLivingArchitectureMap(project);
      expect(stored).not.toBeNull();
      expect(stored?.map.entries).toHaveLength(1);
      expect(stored?.map.verifiedInvariants?.[0]).not.toContain(fakeSaveKey);

      // Inject when enabled -> includes Living Architecture Map
      const injectBody = await (await fetch(`${baseUrl}/api/context/inject?projects=${encodeURIComponent(project)}&cwd=${encodeURIComponent(repoDir)}`)).text();
      expect(injectBody).toContain(`# Living Architecture Map: ${project}`);
      expect(injectBody).toContain('## Verified Invariants');
      expect(injectBody).toContain('POST /oauth/callback (handleOAuth)');
      expect(injectBody).not.toContain(fakeSaveKey);
      expect(injectBody).not.toContain('[STALE:');

      // 4. Turn bridge OFF -> stored map is NOT injected AND normal context cache works!
      process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = 'false';
      const offInjectBody = await (await fetch(`${baseUrl}/api/context/inject?projects=${encodeURIComponent(project)}&cwd=${encodeURIComponent(repoDir)}`)).text();
      expect(offInjectBody).not.toContain('# Living Architecture Map:');
      const offKeys = contextCacheKeys([project], undefined, false, repoDir);
      expect(readContextCache(offKeys, Date.now())).not.toBeNull();

      // Turn bridge back ON -> live staleness check works
      process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = 'true';
      writeFileSync(join(repoDir, 'src', 'routes', 'oauth.ts'), 'export function handleOAuth() { return 42; }\n');
      const staleInjectBody = await (await fetch(`${baseUrl}/api/context/inject?projects=${encodeURIComponent(project)}&cwd=${encodeURIComponent(repoDir)}`)).text();
      expect(staleInjectBody).toContain('[STALE: source_hash_changed; changed: src/routes/oauth.ts]');

      // Human preview (colors=true) omits Living Architecture Map
      const humanInject = await (await fetch(`${baseUrl}/api/context/inject?projects=${encodeURIComponent(project)}&cwd=${encodeURIComponent(repoDir)}&colors=true`)).text();
      expect(humanInject).not.toContain('# Living Architecture Map:');

      // 5. Follow deletes: deleting the source observation removes its claims from the map immediately!
      store.db.prepare('DELETE FROM observations WHERE id = ?').run(verifiedJson.id);
      expect(store.getLivingArchitectureMap(project)).toBeNull();
      const afterDeleteInject = await (await fetch(`${baseUrl}/api/context/inject?projects=${encodeURIComponent(project)}&cwd=${encodeURIComponent(repoDir)}`)).text();
      expect(afterDeleteInject).not.toContain('# Living Architecture Map:');
      expect(afterDeleteInject).not.toContain('Reject unverified redirect host');

      // 6. Subdirectory save resolves Git root so repo-relative files hash cleanly,
      //    enabling maps evicts stale map-free cache files, and huge MAX_TOKENS stays under 10,000 chars.
      const subDir = join(repoDir, 'src', 'routes');
      const prevMaxTokens = process.env.CLAUDE_MEM_LIVING_MAP_MAX_TOKENS;
      try {
        // First generate a map-free cache file while bridge is OFF
        process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = 'false';
        await fetch(`${baseUrl}/api/context/inject?projects=${encodeURIComponent(project)}&cwd=${encodeURIComponent(repoDir)}`);
        const cachedKeys = contextCacheKeys([project], undefined, false, repoDir);
        expect(readContextCache(cachedKeys, Date.now())).not.toBeNull();

        // Turn bridge ON, save from subdirectory, and set oversized MAX_TOKENS=4000
        process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = 'true';
        process.env.CLAUDE_MEM_LIVING_MAP_MAX_TOKENS = '4000';
        const subSave = await fetch(`${baseUrl}/api/memory/save`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            project,
            cwd: subDir,
            title: 'Subdir save',
            text: 'Saved from src/routes subdirectory',
            metadata: {
              source: 'pinpoint-bridge',
              verified: true,
              pinpointBridge: {
                source: 'pinpoint-bridge',
                verified: true,
                entryPoint: 'handleOAuth',
                endpoint: 'POST /oauth/subdir',
                callPath: Array.from({ length: 15 }, (_, i) => `hop_${i}_${'x'.repeat(40)}`),
                filesChanged: ['src/routes/oauth.ts'],
                invariant: 'Subdir save resolves repo root accurately',
              },
            },
          }),
        });
        expect(subSave.status).toBe(200);
        const subStored = store.getLivingArchitectureMap(project);
        expect(subStored?.repoDir).toBe(repoDir);
        expect(subStored?.map.entries[0]?.sourceHashes['src/routes/oauth.ts']).toMatch(/^[0-9a-f]{64}$/);

        // Live inject evicts the stale map-free cache file AND stays under 10,000-char hook budget
        const boundedInject = await (await fetch(`${baseUrl}/api/context/inject?projects=${encodeURIComponent(project)}&cwd=${encodeURIComponent(repoDir)}`)).text();
        expect(boundedInject).toContain('POST /oauth/subdir (handleOAuth)');
        expect(boundedInject.length).toBeLessThanOrEqual(10_000);
        expect(readContextCache(cachedKeys, Date.now())).toBeNull();

        // 7. Cross-repo fallback (e.g. CLAUDE_MEM_CONTEXT_PROJECTS=all) does NOT check repoA map against repoB cwd
        const otherRepoDir = makeTempRepo();
        const otherInject = await (await fetch(
          `${baseUrl}/api/context/inject?projects=${encodeURIComponent(`${project},other-proj`)}&cwd=${encodeURIComponent(otherRepoDir)}`,
        )).text();
        expect(otherInject).toContain('POST /oauth/subdir (handleOAuth)');
        expect(otherInject).not.toContain('source_file_missing');

        // 8. Platform and branchScope filtering on getLivingArchitectureMap
        const hiddenSha = 'deadbeef'.repeat(5);
        store.db.prepare('UPDATE observations SET commit_sha = ? WHERE project = ?').run(hiddenSha, project);
        store.db.prepare("UPDATE sdk_sessions SET platform_source = 'claude' WHERE project = ?").run(project);
        expect(store.getLivingArchitectureMap(project, { platformSource: 'codex' })).toBeNull();
        expect(store.getLivingArchitectureMap(project, { platformSource: 'claude' })).not.toBeNull();
        expect(
          store.getLivingArchitectureMap(project, {
            branchScope: { mode: 'current', hiddenCommitShas: [hiddenSha], currentBranch: 'main' },
          }),
        ).toBeNull();
      } finally {
        if (prevMaxTokens === undefined) delete process.env.CLAUDE_MEM_LIVING_MAP_MAX_TOKENS;
        else process.env.CLAUDE_MEM_LIVING_MAP_MAX_TOKENS = prevMaxTokens;
      }
    } finally {
      contextCache.stop();
      await new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
      store.close();
      if (prevDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
      else process.env.CLAUDE_MEM_DATA_DIR = prevDataDir;
      if (prevBridge === undefined) delete process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED;
      else process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = prevBridge;
      if (prevWelcome === undefined) delete process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED;
      else process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED = prevWelcome;
      if (prevWorkState === undefined) delete process.env.CLAUDE_MEM_WORK_STATE_ENABLED;
      else process.env.CLAUDE_MEM_WORK_STATE_ENABLED = prevWorkState;
      if (prevShowLast === undefined) delete process.env.CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE;
      else process.env.CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE = prevShowLast;
    }
  });
});
