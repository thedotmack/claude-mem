import { afterEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { distillPinpointTraceDiff } from '../../src/services/integrations/pinpoint-bridge.js';
import {
  buildFixReceiptFromBridge,
  fixReceiptSchema,
  isFixReceiptPassStatus,
  type FixReceipt,
} from '../../src/shared/fix-receipt.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { saveMemory } from '../../src/services/memory/save-memory.js';
import { WorkViewRoutes } from '../../src/services/worker/http/routes/WorkViewRoutes.js';
import { toWorkModel } from '../../src/ui/my-work/src/live/to-work-model.ts';
import type { WorkViewSnapshot } from '../../src/ui/my-work/src/live/work-view-api-types.ts';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Work View FixReceipt schema, retry-hop preservation & live feed wiring', () => {
  it('validates FixReceipt payloads, preserves repeated retry hops in callPath, and deduplicates filesChanged only', () => {
    const valid: FixReceipt = {
      id: 'rcpt-1',
      project: 'mcphub',
      scenarioId: 'v3_02-mcphub-ssrf-redirect-oauth',
      beforeStatus: 'fail',
      afterStatus: 'pass',
      callPath: ['attempt', 'refreshToken', 'attempt', 'dispatch'],
      diffSummary: 'Status: fail -> pass',
      filesChanged: ['src/utils/ssrf.ts'],
      redactedCount: 2,
      createdAtEpoch: 1_798_044_000_000,
    };

    expect(fixReceiptSchema.parse(valid)).toEqual(valid);
    expect(() => fixReceiptSchema.parse({ ...valid, redactedCount: -1 })).toThrow();
    expect(() => fixReceiptSchema.parse({ ...valid, beforeStatus: '' })).toThrow();
    expect(() => fixReceiptSchema.parse({ ...valid, beforeStatus: '   ' })).toThrow();
    expect(() => fixReceiptSchema.parse({ ...valid, afterStatus: '' })).toThrow();
    expect(() => fixReceiptSchema.parse({ ...valid, afterStatus: '\t\n ' })).toThrow();

    const built = buildFixReceiptFromBridge(
      {
        beforeStatus: '500',
        afterStatus: '200',
        callPath: ['attempt', 'refreshToken', 'attempt', 'dispatch', '   '],
        diffSummary: 'Status: 500 -> 200',
        filesChanged: ['src/retry.ts', 'src/token.ts', 'src/retry.ts'],
        redactedCount: 1,
      },
      { id: 'rcpt-retry', project: 'auth' },
    );
    expect(built.callPath).toEqual(['attempt', 'refreshToken', 'attempt', 'dispatch']);
    expect(built.filesChanged).toEqual(['src/retry.ts', 'src/token.ts']);
  });

  it('builds a scrubbed, schema-valid FixReceipt directly from distilled Pinpoint bridge output', () => {
    const fakeWebhookSecret = ['whsec', 'secretvalue123456'].join('_');
    const distilled = distillPinpointTraceDiff(
      {
        endpoint: 'POST /webhook',
        status: 500,
        ok: false,
        error: `Failed with X-Webhook-Secret: ${fakeWebhookSecret}`,
        spans: [{ name: 'verifyWebhook', file: 'src/webhook.ts', ok: false }],
      },
      {
        endpoint: 'POST /webhook',
        status: 200,
        ok: true,
        spans: [
          { name: 'verifyWebhook', file: 'src/webhook.ts', ok: true },
          { name: 'dispatchEvent', file: 'src/dispatch.ts', ok: true },
        ],
      },
      { filesChanged: ['src/webhook.ts', 'src/dispatch.ts', 'src/webhook.ts'] },
    );

    const receipt = buildFixReceiptFromBridge(distilled, {
      id: 'rcpt-bridge-1',
      project: 'claude-mem',
      scenarioId: 'webhook-fix',
      createdAtEpoch: 1_798_044_500_000,
    });

    expect(receipt.id).toBe('rcpt-bridge-1');
    expect(receipt.beforeStatus).toBe('500');
    expect(receipt.afterStatus).toBe('200');
    expect(receipt.callPath).toEqual(['POST /webhook', 'verifyWebhook', 'dispatchEvent']);
    expect(receipt.filesChanged).toEqual(['src/webhook.ts', 'src/dispatch.ts']);
    expect(receipt.redactedCount).toBeGreaterThanOrEqual(1);
    expect(receipt.diffSummary).not.toContain(fakeWebhookSecret);
    expect(isFixReceiptPassStatus('200')).toBe(true);
    expect(isFixReceiptPassStatus('pass')).toBe(true);
    expect(isFixReceiptPassStatus('OK')).toBe(true);
    expect(isFixReceiptPassStatus('500')).toBe(false);
    expect(isFixReceiptPassStatus('fail')).toBe(false);
  });

  it('end-to-end: serves saved verified Pinpoint receipts in GET /api/work-view, maps into My Work WorkModel, and hides them when bridge is off', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cmem-workview-receipts-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'claude-mem.db');
    const store = new SessionStore(dbPath);
    const dbManager = {
      getConnection: () => store.db,
      getSessionStore: () => store,
      getChromaSync: () => null,
      getCloudSync: () => null,
    };

    const prevBridge = process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED;
    process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = 'true';

    // Save one verified receipt (with repeated retry hop) and one unverified attempt.
    saveMemory(dbManager as any, 'mcphub', {
      project: 'mcphub',
      title: 'Pinpoint [retry-fix]: 500 -> 200',
      text: 'Fixed token retry loop',
      metadata: {
        source: 'pinpoint-bridge',
        verified: true,
        pinpointBridge: {
          source: 'pinpoint-bridge',
          scenarioId: 'retry-fix',
          verified: true,
          beforeStatus: '500',
          afterStatus: '200',
          callPath: ['attempt', 'refreshToken', 'attempt', 'dispatch'],
          diffSummary: 'Status: 500 -> 200 | Token refresh retried cleanly',
          filesChanged: ['src/auth/retry.ts', 'src/auth/retry.ts'],
          redactedCount: 2,
        },
      },
    });
    saveMemory(dbManager as any, 'mcphub', {
      project: 'mcphub',
      title: 'Unverified failure',
      text: 'Still failing',
      metadata: {
        source: 'pinpoint-bridge',
        verified: false,
        pinpointBridge: {
          source: 'pinpoint-bridge',
          verified: false,
          beforeStatus: '500',
          afterStatus: '500',
          callPath: ['attempt'],
        },
      },
    });

    const workViewRoutes = new WorkViewRoutes({
      databasePath: dbPath,
      ledgerDir: join(dir, 'work-view'),
      reviewPath: join(dir, 'reviews.db'),
      settingsPath: join(dir, 'settings.json'),
      humanCopy: null,
      autoRefresh: null,
    });
    const app = express();
    app.use(express.json());
    workViewRoutes.setupRoutes(app);

    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Bridge enabled -> GET /api/work-view includes the verified receipt with repeated hop intact.
      const res = await fetch(`${baseUrl}/api/work-view`);
      expect(res.status).toBe(200);
      const snapshot = await res.json() as WorkViewSnapshot;
      expect(snapshot.fixReceipts).toHaveLength(1);
      expect(snapshot.fixReceipts?.[0]?.project).toBe('mcphub');
      expect(snapshot.fixReceipts?.[0]?.scenarioId).toBe('retry-fix');
      expect(snapshot.fixReceipts?.[0]?.beforeStatus).toBe('500');
      expect(snapshot.fixReceipts?.[0]?.afterStatus).toBe('200');
      expect(snapshot.fixReceipts?.[0]?.callPath).toEqual(['attempt', 'refreshToken', 'attempt', 'dispatch']);
      expect(snapshot.fixReceipts?.[0]?.filesChanged).toEqual(['src/auth/retry.ts']);
      expect(snapshot.fixReceipts?.[0]?.redactedCount).toBe(2);

      // 2. My Work's mapper carries fixReceipts straight into WorkModel for MyWork page rendering.
      const now = Date.now();
      const model = toWorkModel(snapshot, now);
      expect(model.fixReceipts).toHaveLength(1);
      expect(model.fixReceipts?.[0]?.callPath).toEqual(['attempt', 'refreshToken', 'attempt', 'dispatch']);

      // 3. Verified filtering happens in SQL BEFORE LIMIT 20: saving 25 newer unverified captures
      //    (including a nested pinpointBridge.verified=false with top-level verified=true) must NOT
      //    push the older verified receipt out of the result window!
      for (let i = 0; i < 25; i++) {
        saveMemory(dbManager as any, 'mcphub', {
          project: 'mcphub',
          title: `Unverified capture #${i}`,
          text: `Still failing attempt ${i}`,
          metadata: {
            source: 'pinpoint-bridge',
            verified: i === 0 ? true : false,
            pinpointBridge: {
              source: 'pinpoint-bridge',
              verified: false,
              beforeStatus: '500',
              afterStatus: '500',
              callPath: [`attempt_${i}`],
            },
          },
        });
      }

      const afterNoiseRes = await fetch(`${baseUrl}/api/work-view`);
      expect(afterNoiseRes.status).toBe(200);
      const afterNoise = await afterNoiseRes.json() as WorkViewSnapshot;
      expect(afterNoise.fixReceipts).toHaveLength(1);
      expect(afterNoise.fixReceipts?.[0]?.scenarioId).toBe('retry-fix');

      // 4. Overview endpoint also carries fixReceipts and cached reads refresh when a new verified receipt lands.
      const overviewRes = await fetch(`${baseUrl}/api/work-view/overview`);
      expect(overviewRes.status).toBe(200);
      const overviewJson = await overviewRes.json() as { model: { fixReceipts?: FixReceipt[] } };
      expect(overviewJson.model.fixReceipts).toHaveLength(1);
      expect(overviewJson.model.fixReceipts?.[0]?.scenarioId).toBe('retry-fix');

      saveMemory(dbManager as any, 'mcphub', {
        project: 'mcphub',
        title: 'Pinpoint [second-fix]: 403 -> 200',
        text: 'Fixed second endpoint',
        metadata: {
          source: 'pinpoint-bridge',
          verified: true,
          pinpointBridge: {
            source: 'pinpoint-bridge',
            scenarioId: 'second-fix',
            verified: true,
            beforeStatus: '403',
            afterStatus: '200',
            callPath: ['checkAuth', 'handleRequest'],
            diffSummary: 'Status: 403 -> 200',
            filesChanged: ['src/auth/check.ts'],
            redactedCount: 0,
          },
        },
      });
      const refreshedRes = await fetch(`${baseUrl}/api/work-view`);
      expect(refreshedRes.status).toBe(200);
      const refreshed = await refreshedRes.json() as WorkViewSnapshot;
      expect(refreshed.fixReceipts).toHaveLength(2);
      expect(refreshed.fixReceipts?.map(r => r.scenarioId)).toEqual(['second-fix', 'retry-fix']);

      // 5. Bridge disabled -> off means off; fixReceipts omitted from snapshot and WorkModel.
      process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = 'false';
      const offRes = await fetch(`${baseUrl}/api/work-view`);
      expect(offRes.status).toBe(200);
      const offSnapshot = await offRes.json() as WorkViewSnapshot;
      expect(offSnapshot.fixReceipts).toBeUndefined();
      expect(toWorkModel(offSnapshot, now).fixReceipts).toBeUndefined();
    } finally {
      workViewRoutes.close();
      await new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
      store.close();
      if (prevBridge === undefined) delete process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED;
      else process.env.CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED = prevBridge;
    }
  });
});
