import { describeMissingStyleText, describeUnsupportedNode, nodeEngineVerdict } from '../shared/node-engine.js';

// Pure decision so the minimal guard entry can import it under old Node.js runtimes.
// The guard refuses only a runtime that cannot load the CLI bundle: one without
// util.styleText, where the bundle's named import fails the ESM link with an opaque
// SyntaxError. A runtime that has styleText but sits outside the engines range
// (Node 20.12-20.18, 22.0-22.11, or Bun 1.2.16-1.2.17, which reports Node 22.6.0)
// runs the CLI today, so the guard does not start refusing it.
export function nodeEngineRefusal(version: string, hasStyleTextCapability: boolean): string | null {
  if (hasStyleTextCapability) return null;
  return nodeEngineVerdict(version) === 'unsupported'
    ? describeUnsupportedNode(version)
    : describeMissingStyleText(version);
}
