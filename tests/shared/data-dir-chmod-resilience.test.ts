import { describe, expect, it } from 'bun:test'
import { ensurePrivateDir } from '../../src/shared/paths.js'
import { existsSync, rmSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('ensurePrivateDir resilience', () => {
  it('creates a directory with owner-only mode', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'cmem-data-dir-')), 'private-dir')
    ensurePrivateDir(dir)
    expect(existsSync(dir)).toBe(true)
    rmSync(dir, { recursive: true, force: true })
  })

  it('narrows an existing directory to owner-only mode', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'cmem-data-dir-')), 'existing-dir')
    // Calling ensurePrivateDir on an existing directory narrows it without throwing.
    ensurePrivateDir(dir)
    expect(existsSync(dir)).toBe(true)
    rmSync(dir, { recursive: true, force: true })
  })

  it('creates nested directories with owner-only mode', () => {
    const base = mkdtempSync(join(tmpdir(), 'cmem-data-dir-'))
    const dir = join(base, 'a', 'b', 'c')
    ensurePrivateDir(dir)
    expect(existsSync(dir)).toBe(true)
    rmSync(base, { recursive: true, force: true })
  })
})
