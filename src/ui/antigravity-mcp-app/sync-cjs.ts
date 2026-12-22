/**
 * Sync generator: emits packages/antigravity-plugin/scripts/mcp-app-ui.cjs
 * directly from src/ui/antigravity-mcp-app/index.ts so both MCP servers serve
 * byte-for-byte identical UI HTML and metadata contracts.
 */
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ANTIGRAVITY_UI_RESOURCES,
  ANTIGRAVITY_UI_TOOL_DEFS,
  HUB_HTML,
  HUB_RESOURCE_URI,
  MCP_APP_MIME_TYPE,
  PANEL_HTML,
  PANEL_RESOURCE_URI,
} from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
const targetPath = resolve(here, '../../../packages/antigravity-plugin/scripts/mcp-app-ui.cjs');

const output = `'use strict';

/**
 * AUTO-GENERATED from src/ui/antigravity-mcp-app/ — do not hand-edit.
 * Run \`bun src/ui/antigravity-mcp-app/sync-cjs.ts\` after editing UI sources.
 * Pure Node 18+ stdlib only — zero runtime dependencies.
 */

const MCP_APP_MIME_TYPE = ${JSON.stringify(MCP_APP_MIME_TYPE)};
const PANEL_RESOURCE_URI = ${JSON.stringify(PANEL_RESOURCE_URI)};
const HUB_RESOURCE_URI = ${JSON.stringify(HUB_RESOURCE_URI)};

const PANEL_HTML = ${JSON.stringify(PANEL_HTML)};
const HUB_HTML = ${JSON.stringify(HUB_HTML)};

const ANTIGRAVITY_UI_RESOURCES = ${JSON.stringify(ANTIGRAVITY_UI_RESOURCES, null, 2)};

const ANTIGRAVITY_UI_TOOL_DEFS = ${JSON.stringify(ANTIGRAVITY_UI_TOOL_DEFS, null, 2)};

function getAntigravityUiHtml(uri) {
  if (uri === PANEL_RESOURCE_URI) return PANEL_HTML;
  if (uri === HUB_RESOURCE_URI) return HUB_HTML;
  return null;
}

function clientSupportsAntigravityUi(capabilities) {
  if (!capabilities || typeof capabilities !== 'object') return false;
  const ext = capabilities.extensions && typeof capabilities.extensions === 'object'
    ? capabilities.extensions['com.google.antigravity/ui']
    : undefined;
  const exp = capabilities.experimental && typeof capabilities.experimental === 'object'
    ? capabilities.experimental['com.google.antigravity/ui']
    : undefined;
  return Boolean(ext || exp);
}

module.exports = {
  MCP_APP_MIME_TYPE,
  PANEL_RESOURCE_URI,
  HUB_RESOURCE_URI,
  PANEL_HTML,
  HUB_HTML,
  ANTIGRAVITY_UI_RESOURCES,
  ANTIGRAVITY_UI_TOOL_DEFS,
  getAntigravityUiHtml,
  clientSupportsAntigravityUi,
};
`;

writeFileSync(targetPath, output, 'utf8');
console.log(`Synced ${targetPath} (panel=${Buffer.byteLength(PANEL_HTML)}B, hub=${Buffer.byteLength(HUB_HTML)}B)`);
