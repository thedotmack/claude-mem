/**
 * What the sharing page and `claude-mem teambrain` read and send
 * (GET and POST /api/teambrain/sharing). No Node imports: the page loads it.
 */
/** What the person chose for an app. An app with no choice yet is null, and is held back like a left-out one. */
export const TEAM_APP_CHOICES = ['included', 'left_out'] as const;
export type TeamAppChoice = (typeof TEAM_APP_CHOICES)[number];

export type TeamAppCategory = 'dev' | 'personal' | 'other';

const DEV_APP_KEYS = new Set([
  'github', 'linear', 'posthog', 'gitlab', 'jira', 'sentry', 'datadog',
  'vercel', 'supabase', 'cloudflare', 'stripe', 'figma', 'playwright',
  'chrome-devtools', 'shortcut', 'asana', 'context7',
]);

const PERSONAL_APP_KEYS = new Set([
  'gmail', 'calendar', 'google-calendar', 'gcal', 'google-mail', 'apple-mail',
  'mail', 'messages', 'imessage', 'contacts', 'google-contacts', 'reminders',
  'apple-notes', 'notes', 'whatsapp', 'telegram', 'photos', 'outlook',
  'microsoft-outlook', 'protonmail', 'icloud',
]);

const PERSONAL_APP_RE = /(?:^|-)(?:gmail|calendar|gcal|mail|imessage|messages|contacts|reminders|whatsapp|telegram|photos|icloud)(?:$|-)/;
const DEV_APP_RE = /(?:^|-)(?:github|linear|posthog|gitlab|jira|sentry|datadog|vercel|supabase|cloudflare|stripe|figma|playwright)(?:$|-)/;

export function classifyTeamApp(key: string): TeamAppCategory {
  const normalized = key.trim().toLowerCase();
  if (PERSONAL_APP_KEYS.has(normalized) || PERSONAL_APP_RE.test(normalized)) return 'personal';
  if (DEV_APP_KEYS.has(normalized) || DEV_APP_RE.test(normalized)) return 'dev';
  return 'other';
}

/**
 * A folder name that is exactly a scratch name, or a scratch name with a generated suffix (`tmp-fixture-123`,
 * `tmp.Xy12abQz`). A real project such as `temp-monitor` or `acme/tmp-login` is not one.
 */
const TEMP_OR_FIXTURE_FOLDER_RE =
  /(?:^|\/)(?:tmp|temp|fixtures?|e2e-fixtures?|\.?worktrees?|__my_work__)(?:$|\/)|(?:^|\/)(?:tmp|temp)[-_.](?:[^/]*[-_.])?\d{3,}(?:$|\/)|(?:^|\/)tmp\.(?=[a-z]*\d)[a-z0-9]{8,}(?:$|\/)|mac-copy-onboarding|onboarding-e2e|\/var\/folders\//i;

export function isTempOrFixtureFolder(name: string): boolean {
  return TEMP_OR_FIXTURE_FOLDER_RE.test(name);
}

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
  /** Developer tool, personal app, or general tool. */
  category?: TeamAppCategory;
}

export interface TeamSharingFolder {
  /** Matches TeamSharingApp.projects. */
  key: string;
  /** Display-only label shown in the UI. Never submitted as the shared project identifier. */
  label: string;
  /** Canonical project identifier submitted to POST /api/teambrain/sharing (e.g. `tb-...` key or local project name). */
  project?: string;
  /** True for shared team catalog folders (`tb-...` keys) so members can tell them apart from local repos with the same name. */
  teamFolder?: boolean;
  observationCount?: number;
  lastObservedAt?: number | null;
  isTempOrFixture?: boolean;
}

/** Whether claude-mem adds context by itself in one folder (shared/folder-context.ts). */
export interface FolderContextAnswer {
  /** Keep CLAUDE.md files of recent work in its subfolders. */
  files: boolean;
  /** Start its sessions with the team brief. */
  brief: boolean;
}

/** The context answers so far, by folder key. Folders not listed have the defaults: brief on, files off. */
export interface TeamSharingContext {
  /** CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: every folder keeps CLAUDE.md files, whatever is answered here. */
  folderFilesEverywhere: boolean;
  folderFiles: string[];
  briefLeftOut: string[];
}

export type SharingTeam = { id: string; name: string };

export type TeamSharing =
  | { configured: false }
  | {
    configured: true;
    /** False until this install has saved a choice about apps. */
    chosen: boolean;
    team: SharingTeam;
    /** Membership labels for the workspace picker, without other teams' sharing preferences. */
    teams?: SharingTeam[];
    /** Keys of the folders this team gets; null is every folder, including new ones. */
    projects: string[] | null;
    /** Starter folder keys pre-selected in the form draft until the member saves. */
    suggestedProjects?: string[];
    folders: TeamSharingFolder[];
    apps: TeamSharingApp[];
    /** Absent from a worker that predates the context questions. */
    context?: TeamSharingContext;
    /** Direct link to this team's workspace sharing screen on cmem.ai / teambrain.dev. */
    workspaceUrl?: string;
    catalog?: import('./team-folder-catalog.js').FolderCatalog;
    canEditFolders?: boolean;
    guardrails?: { projects: string[]; repositories: string[] };
  };

export interface TeamSharingChange {
  teamId: string;
  projects: string[] | null;
  /** App key to included. Left out: the app choices stay as they are. */
  apps?: Record<string, boolean>;
  /** Folder key to its context answer. Left out, or a folder not listed: its context stays as it is. */
  context?: Record<string, FolderContextAnswer>;
}

/** My Work's sharing page (WORK_VIEW_SECTIONS). */
export const TEAM_SHARING_VIEW = 'teambrain';

export function teamSharingUrl(workerPort: number | string, teamId?: string): string {
  const page = `http://localhost:${workerPort}/?view=${TEAM_SHARING_VIEW}`;
  const trimmed = teamId?.trim();
  return trimmed ? `${page}&team_id=${encodeURIComponent(trimmed)}` : page;
}
