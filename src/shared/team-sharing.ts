/**
 * What the sharing page and `claude-mem teambrain` read and send
 * (GET and POST /api/teambrain/sharing). No Node imports: the page loads it.
 */
import { relayedLine } from './relayed-text.js';

/** What the person chose for an app. An app with no choice yet is null, and is held back like a left-out one. */
export const TEAM_APP_CHOICES = ['included', 'left_out'] as const;
export type TeamAppChoice = (typeof TEAM_APP_CHOICES)[number];

export interface TeamSharingApp {
  key: string;
  label: string;
  /** Keys of the folders it was used in, most recent first. */
  projects: string[];
  choice: TeamAppChoice | null;
}

export interface TeamSharingFolder {
  /** Matches TeamSharingApp.projects. */
  key: string;
  label: string;
}

export type TeamSharing =
  | { configured: false }
  | {
    configured: true;
    /** False until this install has saved a choice about apps. */
    chosen: boolean;
    team: { id: string; name: string };
    /** Keys of the folders this team gets; null is every folder, including new ones. */
    projects: string[] | null;
    folders: TeamSharingFolder[];
    apps: TeamSharingApp[];
  };

export interface TeamSharingChange {
  teamId: string;
  projects: string[] | null;
  /** App key to included. Left out: the app choices stay as they are. */
  apps?: Record<string, boolean>;
}

/** My Work's sharing page (WORK_VIEW_SECTIONS). */
export const TEAM_SHARING_VIEW = 'teambrain';

export function teamSharingUrl(workerPort: number | string): string {
  return `http://localhost:${workerPort}/?view=${TEAM_SHARING_VIEW}`;
}

/** The line that asks the person about apps first used in a shared folder. */
export function teamAppNotice(labels: readonly string[], project: string, workerPort: number): string {
  const apps = labels.map(label => relayedLine(label)).join(', ');
  return `TeamBrain: you used ${apps} in ${relayedLine(project)}, a folder your team can see. `
    + `Nothing from ${labels.length === 1 ? 'it' : 'them'} is saved or shared there until you choose: ${teamSharingUrl(workerPort)}`;
}
