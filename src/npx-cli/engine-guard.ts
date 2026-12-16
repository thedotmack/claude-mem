import { describeMissingStyleText, describeUnsupportedNode, nodeEngineVerdict } from '../shared/node-engine.js';

// Pure decision so the minimal guard entry can import it under old Node.js runtimes.
// Under Bun, process.versions.node is Bun's Node-compat level, not a Node install:
// Bun 1.2.16 and 1.2.17 report 22.6.0, outside the Node range, yet `engines.bun`
// supports them and the browser setup resume runs this CLI under Bun. So Bun skips
// the Node version check; the styleText capability check still applies.
export function nodeEngineRefusal(version: string, hasStyleTextCapability: boolean, bunVersion?: string): string | null {
  if (bunVersion === undefined && nodeEngineVerdict(version) === 'unsupported') return describeUnsupportedNode(version);
  if (!hasStyleTextCapability) return describeMissingStyleText(version);
  return null;
}
