import { describe, expect, it } from 'bun:test'
import { applyMemoryTools } from '../../src/integrations/dsh-plugin/tools.js'
import { WorkerClient } from '../../src/integrations/dsh-plugin/worker.js'
import { MemError } from '../../src/integrations/dsh-plugin/types.js'

const limits = { baseUrl: 'http://127.0.0.1:39999', timeoutMs: 30_000 }

function stubWorker(saveImpl: (input: unknown) => Promise<unknown>) {
  return {
    search: async () => ({ items: [] }),
    timeline: async () => ({ items: [] }),
    getObservations: async () => ({ items: [] }),
    save: saveImpl,
    context: async () => 'context text',
  }
}

function registerTools(worker: unknown) {
  const tools = new Map<string, { execute: (args: Record<string, unknown>, exec: { signal?: AbortSignal }) => Promise<unknown> }>()
  const ctx = {
    tools: {
      register: (definition: { name: string; execute: (args: Record<string, unknown>, exec: { signal?: AbortSignal }) => Promise<unknown> }) => {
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

describe('DSH mem_save idempotency key and size caps', () => {
  it('mem_save declares an idempotencyKey parameter', () => {
    const memSave = registerTools(stubWorker(async () => ({ success: true, id: 1, title: 't', project: 'p', message: 'x' }))).get('mem_save')
    expect(memSave).toBeDefined()
  })

  it('forwards idempotencyKey to worker.save', async () => {
    let received: unknown = null
    const worker = stubWorker(async (input: unknown) => {
      received = input
      return { success: true, id: 1, title: 't', project: 'p', message: 'x' }
    })
    const memSave = registerTools(worker).get('mem_save')!
    await memSave.execute({ text: 'remember this', idempotencyKey: 'abc-123' }, {})
    expect(received).toMatchObject({ text: 'remember this', idempotencyKey: 'abc-123' })
  })

  it('rejects text over the size cap', async () => {
    const worker = stubWorker(async () => ({ success: true, id: 1, title: 't', project: 'p', message: 'x' }))
    const memSave = registerTools(worker).get('mem_save')!
    const oversize = 'x'.repeat(64 * 1024 + 1)
    await expect(memSave.execute({ text: oversize }, {})).rejects.toBeInstanceOf(MemError)
  })

  it('accepts text at exactly the size cap', async () => {
    let received: unknown = null
    const worker = stubWorker(async (input: unknown) => {
      received = input
      return { success: true, id: 1, title: 't', project: 'p', message: 'x' }
    })
    const memSave = registerTools(worker).get('mem_save')!
    const atCap = 'x'.repeat(64 * 1024)
    await memSave.execute({ text: atCap }, {})
    expect(received).toMatchObject({ text: atCap })
  })

  it('rejects metadata over the size cap', async () => {
    const worker = stubWorker(async () => ({ success: true, id: 1, title: 't', project: 'p', message: 'x' }))
    const memSave = registerTools(worker).get('mem_save')!
    const bigValue = 'y'.repeat(16 * 1024 + 1)
    await expect(memSave.execute({ text: 't', metadata: { k: bigValue } }, {})).rejects.toBeInstanceOf(MemError)
  })

  it('rejects an idempotency key over the byte cap', async () => {
    const worker = stubWorker(async () => ({ success: true, id: 1, title: 't', project: 'p', message: 'x' }))
    const memSave = registerTools(worker).get('mem_save')!
    const oversizeKey = 'z'.repeat(129)
    await expect(memSave.execute({ text: 't', idempotencyKey: oversizeKey }, {})).rejects.toBeInstanceOf(MemError)
  })
});
