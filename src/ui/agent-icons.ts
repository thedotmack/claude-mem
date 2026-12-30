import type { AgentTool } from '../shared/agent-platform.ts'
import chatgpt from './my-work/src/setup/assets/agents/chatgpt.webp'
import grokBot from './my-work/src/setup/assets/agents/grok-bot.webp'

// Cursor's 2D cube from https://cursor.com/brand (General Logos/Cube/SVG/CUBE_2D_LIGHT.svg).
const CURSOR_D = 'M457.43,125.94L244.42,2.96c-6.84-3.95-15.28-3.95-22.12,0L9.3,125.94c-5.75,3.32-9.3,9.46-9.3,16.11v247.99c0,6.65,3.55,12.79,9.3,16.11l213.01,122.98c6.84,3.95,15.28,3.95,22.12,0l213.01-122.98c5.75-3.32,9.3-9.46,9.3-16.11v-247.99c0-6.65-3.55-12.79-9.3-16.11h-.01ZM444.05,151.99l-205.63,356.16c-1.39,2.4-5.06,1.42-5.06-1.36v-233.21c0-4.66-2.49-8.97-6.53-11.31L24.87,145.67c-2.4-1.39-1.42-5.06,1.36-5.06h411.26c5.84,0,9.49,6.33,6.57,11.39h-.01Z'

const cursor = 'data:image/svg+xml,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 466.73 532.09"><path d="${CURSOR_D}" fill="#26251e"/></svg>`,
)

// Embedded data-URI marks for platforms whose transparent assets need contrasting backgrounds in light and dark themes.
// Claude Code, Codex, and Gemini are intentionally rendered as inline SVGs by callers (e.g. AgentMark in brand.tsx).
export function agentIcon(tool: AgentTool) {
  switch (tool) {
    case 'cursor': return { src: cursor, background: '#fff' }
    case 'chatgpt': return { src: chatgpt, background: '#fff' }
    case 'grok-bot': return { src: grokBot, background: '#000' }
    default: return null
  }
}
