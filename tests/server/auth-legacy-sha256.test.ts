import { describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import {
  hashApiKey,
  hashApiKeyLegacySha256,
  isSaltedHash,
  verifyRawKeyAgainstStoredHash,
  verifyRawKeyAgainstStoredHashAsync,
} from '../../src/server/auth/api-key-hash.js'
import { AuthRepository } from '../../src/storage/sqlite/auth.js'
import { ensureServerStorageSchema } from '../../src/storage/sqlite/schema.js'
import {
  createRawServerApiKey,
  createServerApiKey,
  verifyServerApiKey,
} from '../../src/server/auth/sqlite-api-key-service.js'

describe('legacy SHA-256 API key path (#2541)', () => {
  it('new keys use the salted scrypt scheme and never write legacy SHA-256', () => {
    const raw = createRawServerApiKey()
    const hashed = hashApiKey(raw)
    expect(isSaltedHash(hashed)).toBe(true)
    expect(hashed.startsWith('scrypt$')).toBe(true)
    // Never a legacy plain SHA-256 write.
    expect(hashed).not.toBe(hashApiKeyLegacySha256(raw))
  })

  it('a legacy unsalted SHA-256 hash still verifies (backward compat)', () => {
    const raw = createRawServerApiKey()
    const legacyHash = hashApiKeyLegacySha256(raw)
    expect(isSaltedHash(legacyHash)).toBe(false)
    expect(verifyRawKeyAgainstStoredHash(raw, legacyHash)).toBe(true)
    expect(verifyRawKeyAgainstStoredHashAsync(raw, legacyHash)).resolves.toBe(true)
  })

  it('a wrong key does not verify against a legacy SHA-256 hash', () => {
    const raw = createRawServerApiKey()
    const legacyHash = hashApiKeyLegacySha256(raw)
    expect(verifyRawKeyAgainstStoredHash('cmem_wrong-key', legacyHash)).toBe(false)
  })

  it('verifying a legacy key through the repo upgrades it to salted scrypt', () => {
    const db = new Database(':memory:')
    ensureServerStorageSchema(db)
    const raw = createRawServerApiKey()
    const legacyHash = hashApiKeyLegacySha256(raw)
    const repo = new AuthRepository(db)
    repo.createApiKey({
      name: 'legacy',
      keyHash: legacyHash,
      prefix: raw.slice(0, 10),
      scopes: ['memories:read'],
      status: 'active',
    })
    // Legacy key still authenticates.
    const verified = verifyServerApiKey(db, raw, ['memories:read'])
    expect(verified?.record.id).not.toBeNull()
    // After verify, the stored hash is transparently upgraded to salted scrypt.
    const upgraded = repo.getApiKeyById(verified!.record.id)
    expect(upgraded?.keyHash).toStartWith('scrypt$')
    db.close()
  })
})
