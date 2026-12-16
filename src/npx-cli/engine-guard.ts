import { describeMissingStyleText, describeUnsupportedNode, nodeEngineVerdict } from '../shared/node-engine.js';

// Pure decision so the minimal guard entry can import it under old Node.js runtimes.
export function nodeEngineRefusal(version: string, hasStyleTextCapability: boolean): string | null {
  if (nodeEngineVerdict(version) === 'unsupported') return describeUnsupportedNode(version);
  if (!hasStyleTextCapability) return describeMissingStyleText(version);
  return null;
}
