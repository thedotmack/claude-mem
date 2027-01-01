import { renderPanelHtml } from './panel.js';
import { renderHubHtml } from './hub.js';

export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';
export const PANEL_RESOURCE_URI = 'ui://cmem/panel.html';
export const HUB_RESOURCE_URI = 'ui://cmem/hub.html';

export const PANEL_HTML = renderPanelHtml();
export const HUB_HTML = renderHubHtml();

export interface AntigravityUiResourceDescriptor {
  uri: string;
  name: string;
  title: string;
  description: string;
  mimeType: string;
}

export const ANTIGRAVITY_UI_RESOURCES: readonly AntigravityUiResourceDescriptor[] = [
  {
    uri: PANEL_RESOURCE_URI,
    name: 'cmem-memory-panel',
    title: 'CMEM Memory Panel',
    description: 'Live auxiliary memory panel for recalled session observations, file-context triggers, prompt attachment, and forgetting.',
    mimeType: MCP_APP_MIME_TYPE,
  },
  {
    uri: HUB_RESOURCE_URI,
    name: 'cmem-memory-hub',
    title: 'CMEM Memory Hub',
    description: 'Full-page cross-harness memory hub, timeline search, Work State, TeamBrain, and Worker/Cloud Sync diagnostics.',
    mimeType: MCP_APP_MIME_TYPE,
  },
];

export interface AntigravityUiToolMetadata {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
  _meta: Record<string, unknown>;
}

export const ANTIGRAVITY_UI_TOOL_DEFS: readonly AntigravityUiToolMetadata[] = [
  {
    name: 'memory_panel',
    description: 'Open the CMEM live memory side panel (aux_pane) showing recalled observations, file-context triggers, and worker/cloud health.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Optional project filter' },
        query: { type: 'string', description: 'Optional query filter' },
        limit: { type: 'number', description: 'Maximum observations to return' },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: {
      ui: { resourceUri: PANEL_RESOURCE_URI },
      'com.google.antigravity/ui': {
        entrypoints: [{ type: 'aux_pane', title: 'CMEM Memory Panel' }],
      },
    },
  },
  {
    name: 'memory_hub',
    description: 'Open the CMEM Memory Hub (global sidebar) for cross-harness search, chronological timelines, Work State, TeamBrain, and Sync status.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional initial search query' },
        project: { type: 'string', description: 'Optional project filter' },
        platformSource: { type: 'string', description: 'Optional platform source filter (antigravity-cli, claude, codex, cursor)' },
        limit: { type: 'number', description: 'Maximum results to return' },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: {
      ui: { resourceUri: HUB_RESOURCE_URI },
      'com.google.antigravity/ui': {
        entrypoints: [{ type: 'global', title: 'CMEM Memory Hub' }],
      },
    },
  },
  {
    name: 'cmem_ui_panel_state',
    description: 'App-only helper to fetch live observations, file-context triggers, stats, and worker/cloud health for memory_panel.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Optional project filter' },
        query: { type: 'string', description: 'Optional query filter' },
        limit: { type: 'number', description: 'Maximum observations to return' },
        offset: { type: 'number', description: 'Pagination offset' },
        filePath: { type: 'string', description: 'Optional active file path' },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  {
    name: 'cmem_ui_hub_search',
    description: 'App-only helper to run filtered cross-harness search, timeline, work-state, TeamBrain, and health lookups for memory_hub.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        project: { type: 'string', description: 'Optional project filter' },
        platformSource: { type: 'string', description: 'Optional platform source filter' },
        type: { type: 'string', description: 'Record category or observation type' },
        limit: { type: 'number', description: 'Maximum results' },
        offset: { type: 'number', description: 'Pagination offset' },
        anchor: { type: ['number', 'string'], description: 'Optional timeline anchor ID' },
        depth_before: { type: 'number', description: 'Timeline entries before anchor' },
        depth_after: { type: 'number', description: 'Timeline entries after anchor' },
        tab: { type: 'string', description: 'Active hub tab (overview | timeline | workstate | teambrain | health)' },
        includeClosed: { type: 'boolean', description: 'Include closed work-state lists on the workstate tab' },
        includePlaybook: { type: 'boolean', description: 'Include expanded decisions and verified bugfixes for generating a project rule' },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  {
    name: 'cmem_ui_forget_observation',
    description: 'App-only helper to delete a local observation by ID (honoring Cloud Sync replica safety checks).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: ['number', 'string'], description: 'Observation ID to delete' },
      },
      required: ['id'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
];

export function getAntigravityUiHtml(uri: string): string | null {
  if (uri === PANEL_RESOURCE_URI) return PANEL_HTML;
  if (uri === HUB_RESOURCE_URI) return HUB_HTML;
  return null;
}

export function clientSupportsAntigravityUi(capabilities: unknown): boolean {
  if (!capabilities || typeof capabilities !== 'object') return false;
  const caps = capabilities as Record<string, any>;
  const ext = caps.extensions && typeof caps.extensions === 'object' ? caps.extensions['com.google.antigravity/ui'] : undefined;
  const exp = caps.experimental && typeof caps.experimental === 'object' ? caps.experimental['com.google.antigravity/ui'] : undefined;
  return Boolean(ext || exp);
}
