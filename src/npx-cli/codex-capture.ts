import { runConnectionCommand } from './commands/connection.js';

runConnectionCommand(['codex', ...process.argv.slice(2)]).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
