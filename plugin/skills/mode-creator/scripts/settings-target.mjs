/**
 * The object inside settings.json that holds claude-mem's keys. Same rule as
 * settingsTarget in src/shared/settings-document-shape.ts, which a skill script
 * cannot import: `env` only when it has CLAUDE_MEM_* keys, the root otherwise.
 * Writers change this object and save the whole document, so root keys stay.
 */
export function settingsTarget(document) {
  const env = document.env;
  return env !== null && typeof env === 'object' && !Array.isArray(env)
    && Object.keys(env).some(key => key.startsWith('CLAUDE_MEM_')) ? env : document;
}
