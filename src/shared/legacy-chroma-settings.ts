import { loadDocument, settingsTarget } from './settings-document.js';

// Used by the old sidecar until it is removed. These settings are no longer
// part of the application's defaults or exposed through the settings API.
const defaults = {
  CLAUDE_MEM_CHROMA_ENABLED: 'true',
  CLAUDE_MEM_CHROMA_MODE: 'local',
  CLAUDE_MEM_CHROMA_HOST: '127.0.0.1',
  CLAUDE_MEM_CHROMA_PORT: '8000',
  CLAUDE_MEM_CHROMA_SSL: 'false',
  CLAUDE_MEM_CHROMA_API_KEY: '',
  CLAUDE_MEM_CHROMA_TENANT: 'default_tenant',
  CLAUDE_MEM_CHROMA_DATABASE: 'default_database',
  CLAUDE_MEM_CHROMA_PREWARM_TIMEOUT_MS: '120000',
  CLAUDE_MEM_CHROMA_MUTATION_TIMEOUT_MS: '600000',
  CLAUDE_MEM_CHROMA_MAX_PENDING_MUTATIONS: '5000',
  CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO: '1',
  CLAUDE_MEM_CHROMA_PROCESS_NICE: '10',
  CLAUDE_MEM_CHROMA_MAX_THREADS: '0',
  CLAUDE_MEM_CHROMA_EXCLUDE_NEWER: 'default',
  CLAUDE_MEM_CHROMA_EMBEDDING_FUNCTION: 'default',
  CLAUDE_MEM_CHROMA_UVX_PATH: '',
};

export function loadLegacyChromaSettings(settingsPath: string): typeof defaults {
  const { document } = loadDocument(settingsPath);
  const saved = document && settingsTarget(document);
  const settings = { ...defaults };
  for (const key of Object.keys(defaults) as Array<keyof typeof defaults>) {
    const value = process.env[key] ?? saved?.[key];
    if (typeof value === 'string' || typeof value === 'boolean') settings[key] = String(value);
  }
  return settings;
}
