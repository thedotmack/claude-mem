import { describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createServerApiKey } from '../../src/server/auth/sqlite-api-key-service.js'
import { AuthRepository, ensureServerStorageSchema } from '../../src/storage/sqlite/index.js'
import { requestIdMiddleware } from '../../src/server/middleware/request-id.js'

describe('request-ID correlation in audit log', () => {
  it('requestIdMiddleware sets req.requestId from inbound X-Request-Id header', () => {
    const req: any = {
      header: (name: string) => name === 'x-request-id' ? 'req-abc-123' : undefined,
    }
    const setHeaderCalls: Array<[string, string]> = []
    const res: any = { setHeader: (name: string, value: string) => setHeaderCalls.push([name, value]) }
    let nextCalled = false
    requestIdMiddleware()(req, res, () => { nextCalled = true })
    expect(nextCalled).toBe(true)
    expect(req.requestId).toBe('req-abc-123')
    expect(setHeaderCalls).toContainEqual(['X-Request-Id', 'req-abc-123'])
  })

  it('requestIdMiddleware mints a UUID when no acceptable inbound id', () => {
    const req: any = { header: () => undefined }
    const res: any = { setHeader: () => {} }
    requestIdMiddleware()(req, res, () => {})
    expect(typeof req.requestId).toBe('string')
    expect(req.requestId.length).toBe(36)
  })

  it('stores requestId in audit log metadata', () => {
    const db = new Database(':memory:')
    ensureServerStorageSchema(db)
    const key = createServerApiKey(db, {
      name: 'audit-key',
      scopes: ['memories:write'],
      projectId: 'proj-1',
    })
    const repo = new AuthRepository(db)

    // Simulate what ServerV1Routes.audit() should do: store requestId in metadata
    const requestId = 'req-correlation-999'
    repo.createAuditLog({
      teamId: key.record.teamId,
      projectId: key.record.projectId!,
      actorType: 'api_key',
      actorId: key.record.id,
      action: 'memory.write',
      targetType: 'memory',
      targetId: 'mem-123',
      metadata: { requestId },
    })

    const auditLog = repo.listAuditLogByProject('proj-1')
    console.log('auditLog entries:', auditLog.map(e => ({ action: e.action, projectId: e.projectId, targetId: e.targetId, metadata: e.metadata })))
    const entry = auditLog.find(e => e.action === 'memory.write')
    expect(entry).not.toBeUndefined()
    expect((entry as any).metadata?.requestId).toBe('req-correlation-999')
    db.close()
  })
})
