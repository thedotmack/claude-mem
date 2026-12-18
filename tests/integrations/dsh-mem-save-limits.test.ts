import { describe, expect, it } from 'bun:test'
import { applyMemoryTools } from '../../src/integrations/dsh-plugin/tools.js'
import type { MemSaveResult } from '../../src/integrations/dsh-plugin/types.js'

interface RegisteredTool {
  name: string
  execute: (args: Record<string, unknown>, exec: { signal?: AbortSignal }) => Promise<unknown>
}

function stubWorker() {
  return {
    save: async () => ({ success: true, id: 9, title: 'Saved', project: 'demo', message: 'saved' }),
  }
}

function registerTools(worker: unknown): Map<string, RegisteredTool> {
  const tools = new Map<string, RegisteredTool>()
  const ctx = {
    tools: {
      register: (definition: RegisteredTool) => {
        tools.set(definition.name, definition)
        return definition
      },
    },
  }
  const context = ctx as unknown as Parameters<typeof applyMemoryTools>[0]
  const client = worker as Parameters<typeof applyMemoryTools>[1]
  applyMemoryTools(context, client, { timeoutMs: 1_000 })
  return tools
}

describe('mem_save limits', () => {
  it('rejects oversized text without calling the worker', async () => {
    const saveCalls: number[] = []
    const worker = {
      save: async (_req: unknown) => {
        saveCalls.push(1)
        return { success: true, id: 9, title: 'Saved', project: 'demo', message: 'saved' }
      },
    }
    const tools = registerTools(worker)
    const save = tools.get('mem_save')!
    const bigText = 'x'.repeat(1_000_000)
    let error: unknown = null
    try {
      await save.execute({ text: bigText }, {})
    } catch (e) {
      error = e
    }
    expect(error).not.toBeNull()
    expect(saveCalls).toEqual([])
  })

  it('rejects oversized metadata without calling the worker', async () => {
    const saveCalls: number[] = []
    const worker = {
      save: async (_req: unknown) => {
        saveCalls.push(1)
        return { success: true, id: 9, title: 'Saved', project: 'demo', message: 'saved' }
      },
    }
    const tools = registerTools(worker)
    const save = tools.get('mem_save')!
    const bigMetadata = { notes: 'x'.repeat(1_000_000) }
    let error: unknown = null
    try {
      await save.execute({ text: 'small', metadata: bigMetadata }, {})
    } catch (e) {
      error = e
    }
    expect(error).not.toBeNull()
    expect(saveCalls).toEqual([])
  })

  it('accepts text and metadata within limits', async () => {
    const worker = stubWorker()
    const tools = registerTools(worker)
    const save = tools.get('mem_save')!
    const result = await save.execute(
      { text: 'a short memory', title: 't', project: 'p', metadata: { k: 'v' } },
      {},
    )
    expect(result).toMatchObject<Partial<MemSaveResult>>({
      success: true,
      id: 9,
      title: 'Saved',
      project: 'demo',
    })
  })
})
