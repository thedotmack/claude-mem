export type NodeEngineVerdict = 'supported' | 'unsupported' | 'unknown';

// Mirrors package.json engines.node; tests/shared/node-engine.test.ts pins the two together.
export const SUPPORTED_NODE_ENGINE_RANGE = '^20.19.0 || >=22.12.0';

// Exit 78 is EX_CONFIG from <sysexits.h>: the runtime cannot run the program and nothing was attempted.
export const NODE_ENGINE_REFUSED_EXIT_CODE = 78;

export function parseNodeVersion(output: string): string | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:\+[0-9A-Za-z.-]+)?$/.exec(output.trim());
  if (!match) return null;
  return `${match[1]}.${match[2]}.${match[3]}`;
}

// Numeric comparator tuned to SUPPORTED_NODE_ENGINE_RANGE, with no semver dependency.
export function nodeEngineVerdict(version: string): NodeEngineVerdict {
  const parsed = parseNodeVersion(version);
  if (parsed === null) return 'unknown';
  const [major, minor] = parsed.split('.').map(Number);
  if (major < 20) return 'unsupported';
  if (major === 20) return minor >= 19 ? 'supported' : 'unsupported';
  if (major === 21) return 'unsupported';
  return major > 22 || minor >= 12 ? 'supported' : 'unsupported';
}

export function describeUnsupportedNode(version: string): string {
  const shownVersion = parseNodeVersion(version) ?? version;
  return `claude-mem needs Node.js ${SUPPORTED_NODE_ENGINE_RANGE}, but the runtime found is v${shownVersion}. Put a supported Node.js first on the PATH of the environment that runs claude-mem, then try again.`;
}

export function describeMissingStyleText(version: string): string {
  const shownVersion = parseNodeVersion(version) ?? version;
  return `claude-mem needs Node.js ${SUPPORTED_NODE_ENGINE_RANGE}; this runtime (v${shownVersion}) does not provide util.styleText. Put a supported Node.js first on the PATH of the environment that runs claude-mem, then try again.`;
}
