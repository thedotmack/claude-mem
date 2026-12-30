import { expect, it } from 'bun:test'
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome,
  FIXTURE_PAGE_HTML, htmlResponse, launchChrome, scriptResponse,
} from '../../helpers/chrome-devtools'

failOnCiWithoutChrome('CI requires Chrome for connected agents.')

;(chromeExecutablePath ? it : it.skip)('active grants expand by app and a refresh clears revoked or unavailable authorizations', async () => {
  const bundle = compileBrowserFixture(`
    import React from './src/ui/my-work/node_modules/react'
    import { createRoot } from './src/ui/my-work/node_modules/react-dom/client'
    import { ConnectedAgents } from './src/ui/my-work/src/components/connected-agents'
    import { connectedAgentRows } from './src/shared/connected-agents'
    window.React = React
    const personal = { accountId: 'owner', teamId: null, platform: 'ChatGPT', verified: true, active: true }
    const connectedAgents = connectedAgentRows('owner', 'team', [
      { ...personal, deviceLabel: 'Home', captureVerified: false },
      { ...personal, deviceLabel: 'Office', lastUsedAt: '2026-12-19T11:00:00Z' },
      { ...personal, platform: 'Cursor', verified: false, teamId: 'team' },
      { ...personal, platform: 'Grok Bot', teamId: 'another' },
    ])
    createRoot(document.getElementById('root')).render(
      <ConnectedAgents sharing={{ team: {id: 'team', name: 'Test'}, connectedAgents }} />
    )
  `)
  let available = true
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req) {
      const { pathname, search } = new URL(req.url)
      if (pathname === '/fixture.js') return scriptResponse(bundle)
      if (pathname === '/api/teambrain/connections' && search === '?team_id=team') {
        return available ? Response.json({ teamId: 'team', connectedAgents: { personal: [], workspace: [] } })
          : new Response(null, { status: 503 })
      }
      return htmlResponse(FIXTURE_PAGE_HTML)
    },
  })
  const url = 'http://127.0.0.1:' + server.port + '/'
  const chrome = launchChrome(url, { remoteDebugging: true })
  try {
    const page = await connectToPage(chrome, url)
    try {
      const waitFor = async (expression: string) => {
        const deadline = Date.now() + 8000
        do {
          try { if (await page.evaluate(expression)) return }
          catch (error) {
            if (!(error instanceof Error && error.message.includes('Execution context was destroyed'))) throw error
          }
          await Bun.sleep(25)
        } while (Date.now() < deadline)
        throw new Error('Missing connected agent UI: ' + expression)
      }
      await waitFor("document.querySelectorAll('details').length === 2")
      expect(await page.evaluate("Array.from(document.querySelectorAll('summary bdi'), el => el.textContent)")).toEqual(['ChatGPT', 'Cursor'])
      expect(await page.evaluate("document.querySelectorAll('summary img').length")).toBe(1)
      expect(await page.evaluate("document.body.innerText")).toContain('Unverified identity')
      await page.evaluate("document.querySelector('summary').click()")
      await waitFor("document.body.innerText.includes('Automatic capture unverified')")
      expect(await page.evaluate("Array.from(document.querySelectorAll('details[open] div bdi'), el => el.textContent)")).toEqual(['Office', 'Home'])
      await page.evaluate("document.querySelector('button').click()")
      await waitFor("document.body.innerText.includes('No connected agents')")
      expect(await page.evaluate("document.querySelectorAll('details').length")).toBe(0)
      available = false
      await page.evaluate("window.dispatchEvent(new Event('focus'))")
      await waitFor("document.body.innerText.includes('Connections are unavailable')")
      expect(await page.evaluate("document.body.innerText")).not.toContain('No connected agents')
    } finally { page.close() }
  } finally {
    await chrome.close()
    server.stop(true)
  }
}, 40_000)
