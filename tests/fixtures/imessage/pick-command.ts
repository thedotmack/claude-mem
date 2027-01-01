import { runImessageMacCommand } from '../../../src/npx-cli/commands/imessage-mac.js';

process.exitCode = await runImessageMacCommand('pick', process.argv.slice(2));
