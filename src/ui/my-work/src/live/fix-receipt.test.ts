import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLocalSource } from './local-source.ts'
import { sampleSource } from './sample-source.ts'
import { toWorkModel } from './to-work-model.ts'
import type { WorkModel } from './work-data-source.ts'
import type { FixReceipt, WorkViewSnapshot } from './work-view-api-types.ts'
import type { WorkViewOverview } from './work-view-overview.ts'

function baseSnapshot(fixReceipts?: FixReceipt[]): WorkViewSnapshot {
  return {
    version: 1,
    generatedAt: '2026-12-24T00:00:00Z',
    agents: [],
    humanRequests: [],
    unlinkedWork: [],
    source: { kind: 'local', connected: true, error: null, lastCheckedAt: '2026-12-24T00:00:00Z' },
    revision: 'rev-1',
    ...(fixReceipts ? { fixReceipts } : {}),
  }
}

test('toWorkModel maps fixReceipts with repeated retry hops into WorkModel and omits when absent', () => {
  const receipt: FixReceipt = {
    id: 'fix-1',
    project: 'mcphub',
    scenarioId: 'v3_02-mcphub-ssrf-redirect-oauth',
    beforeStatus: '500',
    afterStatus: '200',
    callPath: ['attempt', 'refreshToken', 'attempt', 'dispatch'],
    diffSummary: 'Status: 500 -> 200 | Added spans: validateRedirectUri',
    filesChanged: ['src/utils/ssrf.ts'],
    redactedCount: 1,
    createdAtEpoch: 1_798_044_000_000,
  }

  const now = Date.parse('2026-12-24T00:00:00Z')
  const withReceipts = toWorkModel(baseSnapshot([receipt]), now)
  assert.equal(withReceipts.fixReceipts?.length, 1)
  assert.deepEqual(withReceipts.fixReceipts?.[0]?.callPath, ['attempt', 'refreshToken', 'attempt', 'dispatch'])
  assert.equal(withReceipts.fixReceipts?.[0]?.beforeStatus, '500')
  assert.equal(withReceipts.fixReceipts?.[0]?.afterStatus, '200')
  assert.equal(withReceipts.fixReceipts?.[0]?.redactedCount, 1)

  const withoutReceipts = toWorkModel(baseSnapshot(), now)
  assert.equal(withoutReceipts.fixReceipts, undefined)
})

test('localSource delivers a live update when only fixReceipts change', async () => {
  const sample = await sampleSource.loadWorkModel()
  const { connection: _connection, ...baseModel } = sample
  const fp = 'a'.repeat(64)
  const sourceMeta = {
    kind: 'claude-mem-recorded-agent-activity',
    mode: 'read-only-sqlite',
    connected: true,
    pollIntervalMs: 1000,
    lastCheckedAt: '2026-12-24T00:00:00Z',
    lastUpdatedAt: null,
    error: null,
    stale: false,
  }
  const makeOverview = (revision: string, fixReceipts?: FixReceipt[]): WorkViewOverview => ({
    version: 1,
    revision,
    generatedAt: '2026-12-24T00:00:00Z',
    source: sourceMeta,
    model: {
      ...baseModel,
      sourceKind: 'local',
      ...(fixReceipts ? { fixReceipts } : {}),
      requests: [{
        ...baseModel.requests[0],
        id: 'request-a',
        detailLoaded: false,
        detailRevision: fp,
        contentFingerprint: fp,
        granular: [],
        conversations: [],
        prompts: [],
        workstreams: [],
        story: [],
        evidence: [],
      }],
    },
  })

  class FakeStream {
    readyState = 1
    onopen: (() => void) | null = null
    onerror: (() => void) | null = null
    handlers = new Map<string, (event: { data: string }) => void>()
    addEventListener(type: string, listener: (event: { data: string }) => void) { this.handlers.set(type, listener) }
    emit(type: string, value: unknown) { this.handlers.get(type)?.({ data: JSON.stringify(value) }) }
    close() { this.readyState = 2 }
  }

  const streams: FakeStream[] = []
  const local = createLocalSource({
    hostname: 'localhost',
    bootstrapTimeoutMs: 100,
    fetchImpl: async () => new Response(JSON.stringify(makeOverview('rev-1')), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
    eventSourceFactory: () => {
      const stream = new FakeStream()
      streams.push(stream)
      return stream as unknown as EventSource
    },
  })

  const delivered: WorkModel[] = []
  const stop = local.subscribeToLiveUpdates((model) => delivered.push(model), () => {})
  try {
    assert.equal(streams.length, 1)
    streams[0].onopen?.()
    streams[0].emit('work-view-overview', makeOverview('rev-1'))
    assert.equal(delivered.length, 1)
    assert.equal(delivered[0].fixReceipts, undefined)

    // Emit an identical overview EXCEPT a new verified FixReceipt arrived
    const receipt: FixReceipt = {
      id: 'obs-42',
      project: 'mcphub',
      scenarioId: 'retry-fix',
      beforeStatus: '500',
      afterStatus: '200',
      callPath: ['attempt', 'refreshToken', 'attempt', 'dispatch'],
      diffSummary: 'Status: 500 -> 200',
      filesChanged: ['src/auth/retry.ts'],
      redactedCount: 1,
      createdAtEpoch: 1_798_044_000_000,
    }
    streams[0].emit('work-view-overview', makeOverview('rev-2', [receipt]))
    assert.equal(delivered.length, 2)
    assert.equal(delivered[1].fixReceipts?.length, 1)
    assert.equal(delivered[1].fixReceipts?.[0]?.id, 'obs-42')
  } finally {
    stop()
  }
})
