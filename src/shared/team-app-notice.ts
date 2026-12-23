import { relayedLine } from './relayed-text.js';
import { teamSharingUrl } from './team-sharing.js';

/** The line that asks the person about apps first used in a shared folder. */
export function teamAppNotice(labels: readonly string[], project: string, workerPort: number): string {
  const apps = labels.map(label => relayedLine(label)).join(', ');
  return `TeamBrain: you used ${apps} in ${relayedLine(project)}, a folder your team can see. `
    + `Nothing from ${labels.length === 1 ? 'it' : 'them'} is saved or shared there until you choose: ${teamSharingUrl(workerPort)}`;
}
