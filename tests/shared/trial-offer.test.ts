import { describe, expect, it } from 'bun:test'
import { fetchNoCardWording } from '../../src/shared/trial-offer'

const answers = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

describe('the no-card wording switch', () => {
  it('says no card is needed only on a clear answer from cmem.ai', async () => {
    expect(await fetchNoCardWording(answers({ version: 1, noCardWording: false }))).toBe(false)
    expect(await fetchNoCardWording(answers({ version: 1, noCardWording: true }))).toBe(true)
  })

  it('leaves it out for an unknown answer, an error, or no connection', async () => {
    expect(await fetchNoCardWording(answers({ version: 2, noCardWording: true }))).toBe(false)
    expect(await fetchNoCardWording(answers(null))).toBe(false)
    expect(await fetchNoCardWording(answers({ version: 1, noCardWording: true }, 500))).toBe(false)
    expect(await fetchNoCardWording((async () => { throw new Error('offline') }) as unknown as typeof fetch)).toBe(false)
  })

  it('sends nothing about the person', async () => {
    let asked: [unknown, RequestInit | undefined] | null = null
    await fetchNoCardWording((async (url: unknown, init?: RequestInit) => { asked = [url, init]; return new Response('{}') }) as unknown as typeof fetch)
    const [url, init] = asked!
    expect(url).toBe('https://cmem.ai/api/public/trial-offer')
    expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' })
    expect(init?.headers).toBeUndefined()
    expect(init?.body).toBeUndefined()
  })
})
