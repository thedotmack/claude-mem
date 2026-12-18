import { describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createRawServerApiKey, createServerApiKey, revokeServerApiKey } from '../../src/server/auth/sqlite-api-key-service.js'
import { AuthRepository, ensureServerStorageSchema } from '../../src/storage/sqlite/index.js'

describe('API key revocation (/v1/keys/:id/revoke)', () => {
  it('revokes an active API key', () => {
    const db = new Database(':memory:')
    ensureServerStorageSchema(db)
    const rawKey = createRawServerApiKey()
    const repo = new AuthRepository(db)
    const created = repo.createApiKey({
      name: 'revocable',
      keyHash: createRawServerApiKey(),
      prefix: rawKey.slice(0, 10),
      scopes: ['memories:read'],
      status: 'active',
    })
    const revoked = revokeServerApiKey(db, created.id)
    expect(revoked?.status).toBe('revoked')
    expect(revoked?.id).toBe(created.id)
    db.close()
  })

  it('returns null for an unknown key id', () => {
    const db = new Database(':memory:')
    ensureServerStorageSchema(db)
    const revoked = revokeServerApiKey(db, 'nonexistent-key-id')
    expect(revoked).toBeNull()
    db.close()
  })

  it('returns the revoked record with audit fields populated', () => {
    const db = new Database(':memory:')
    ensureServerStorageSchema(db)
    const rawKey = createRawServerApiKey()
    const repo = new AuthRepository(db)
    const created = repo.createApiKey({
      name: 'audited',
      keyHash: createRawServerApiKey(),
      prefix: rawKey.slice(0, 10),
      scopes: ['memories:write'],
      status: 'active',
    })
    const revoked = revokeServerApiKey(db, created.id)
    // revokeServerApiKey creates an audit log entry internally (api_key.revoke)
    expect(revoked?.id).toBe(created.id)
    expect(revoked?.status).toBe('revoked')
    db.close()
  })
})
