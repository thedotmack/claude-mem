/**
 * What the sharing page and `claude-mem teambrain` read and send
 * (GET and POST /api/teambrain/sharing). No Node imports: the page loads it.
 */
/** What the person chose for an app. An app with no choice yet is null, and is held back like a left-out one. */
export const TEAM_APP_CHOICES = ['included', 'left_out'] as const;
export type TeamAppChoice = (typeof TEAM_APP_CHOICES)[number];

export interface TeamSharingApp {
  key: string;
  label: string;
  /** Keys of the folders it was used in, most recent first. */
  projects: string[];
  /** Addresses of the Claude accounts it is connected through. Shown on this computer only; never sent to the team. */
  accounts: string[];
  /** Set up in a config file on this computer, with no Claude account. */
  local: boolean;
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
