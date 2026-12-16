import * as nodeFs from 'node:fs';
import * as nodeUtil from 'node:util';
import { NODE_ENGINE_REFUSED_EXIT_CODE } from '../shared/node-engine.js';
import { nodeEngineRefusal } from './engine-guard.js';

// Namespace imports keep this entry loadable under old Node.js: named imports
// from util/node:util would fail the ESM link before the guard could run. The
// CLI bundle (with its Node 20 APIs and dependencies) loads only after the guard.
const refusal = nodeEngineRefusal(process.versions.node, typeof nodeUtil.styleText === 'function', process.versions.bun);
if (refusal !== null) {
  nodeFs.writeSync(2, `${refusal}\n`);
  process.exit(NODE_ENGINE_REFUSED_EXIT_CODE);
}
// A variable keeps tsc from resolving a module that only exists after the build.
const cliBundle = './cli.js';
await import(cliBundle);
