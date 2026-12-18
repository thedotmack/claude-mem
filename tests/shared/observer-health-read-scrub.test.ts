import { describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readObserverHealth } from '../../src/shared/observer-health.js'

describe('observer-health read re-scrubs legacy secrets', () => {
  it('redacts raw sk- keys from a legacy ledger', () => {
    const dir = mkdtempSync(join(tmpdir(), 'observer-health-'))
    const file = join(dir, 'observer-health.json')
    try {
      writeFileSync(
        file,
        JSON.stringify({
          consecutiveFailures: 3,
          lastErrorMessage: 'Key sk-abcdef1234567890 invalid for provider openrouter',
          lastErrorProvider: 'openrouter',
        }),
      )
      const state = readObserverHealth(file)
      expect(state?.lastErrorMessage).not.toContain('sk-abcdef1234567890')
      expect(state?.lastErrorMessage).toContain('sk-…')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('redacts raw Bearer tokens from a legacy ledger', () => {
    const dir = mkdtempSync(join(tmpdir(), 'observer-health-'))
    const file = join(dir, 'observer-health.json')
    try {
      writeFileSync(
        file,
        JSON.stringify({
          consecutiveFailures: 1,
          lastErrorMessage: 'Bearer cm_pro_supersecret_token_12345 refused',
          lastErrorProvider: 'claude',
        }),
      )
      const state = readObserverHealth(file)
      expect(state?.lastErrorMessage).not.toContain('cm_pro_supersecret_token_12345')
      expect(state?.lastErrorMessage).toContain('Bearer …')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('redacts quota cooldown messages on read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'observer-health-'))
    const file = join(dir, 'observer-health.json')
    try {
      writeFileSync(
        file,
        JSON.stringify({
          consecutiveFailures: 2,
          lastErrorMessage: 'allowance exhausted',
          quotaCooldown: {
            active: true,
            provider: 'claude',
            message: 'cm_pro_legacy_cooldown_secret invalid',
            armedAt: Date.now(),
            until: Date.now() + 1000,
          },
        }),
      )
      const state = readObserverHealth(file)
      expect(state?.quotaCooldown?.message).not.toContain('cm_pro_legacy_cooldown_secret')
      expect(state?.quotaCooldown?.message).toContain('cm_pro_…')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('leaves a clean ledger untouched', () => {
    const dir = mkdtempSync(join(tmpdir(), 'observer-health-'))
    const file = join(dir, 'observer-health.json')
    try {
      writeFileSync(
        file,
        JSON.stringify({
          consecutiveFailures: 0,
          lastErrorMessage: 'normal rate limit message',
          lastErrorProvider: 'gemini',
        }),
      )
      const state = readObserverHealth(file)
      expect(state?.lastErrorMessage).toBe('normal rate limit message')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
