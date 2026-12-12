/** True when this invocation is asking for help and must not run the command. */
export function commandRequestsHelp(command: string, args: string[], helpAware: ReadonlySet<string>): boolean {
  if (command === 'help' || command === '--help' || command === '-h') return true;
  return helpAware.has(command) && args.slice(1).some(arg => arg === '--help' || arg === '-h');
}
