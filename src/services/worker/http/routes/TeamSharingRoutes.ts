import { categoryFolderName, teamCategories, teamCategoryFolders } from '../../../../shared/team-categories.js';
import { recoverTeamDefault } from '../../../../shared/teambrain-default.js';
import express, { Request, Response } from 'express';
import { z } from 'zod';
import { logger } from '../../../../utils/logger.js';
import { starterFolders } from '../../../../shared/team-folder-catalog.js';
import {
  clearTeamApps, heldSince, isTeamProject, mergeTeamAppChoices, readTeamApps, sharedProjects, withMemberships, writeTeamApps, type TeamApps,
} from '../../../../shared/team-apps.js';
import {
  classifyTeamApp, isTempOrFixtureFolder,
  type FolderContextAnswer, type TeamSharing, type TeamSharingChange, type TeamSharingFolder,
} from '../../../../shared/team-sharing.js';
import { folderContextOf, saveFolderContext } from '../../../../shared/folder-context.js';
import type { SettingsDefaults } from '../../../../shared/SettingsDefaultsManager.js';
import {
  fetchTeamBrainStatus, singleSegmentProjects, teamBrainConnection, teamProjectFolderKey, teamProjectKey, updateTeamBrainMembership,
  type TeamBrainConnection, type TeamBrainFailure, type TeamBrainMembership, type TeamBrainSettings,
} from '../../../../shared/teambrain.js';
import { readGuardrails } from '../../../teambrain/guardrails.js';
import { connectedApps, type ConnectedApp, type LocalTeamWork } from '../../../teambrain/connected-apps.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { sameTeamViewer } from './teambrain-viewer.js';
import { requireTeamBrainOrigin, TEAMBRAIN_PROXY_TIMEOUT_MS } from './TeamBrainRoutes.js';
import { requireWorkViewOrigin, workViewLoopbackOnly } from './WorkViewRoutes.js';

const defaultsSchema = z.object({
  teamId: z.string().min(1),
  userId: z.string().min(1),
  origin: z.string().min(1),
  defaults: z.enum(['join', 'enable']),
}).strict();

const changeSchema = z.object({
  teamId: z.string().trim().min(1),
  projects: z.array(z.string().trim().min(1)).nullable(),
  apps: z.record(z.string(), z.boolean()).optional(),
  context: z.record(z.string().trim().min(1), z.object({ files: z.boolean(), brief: z.boolean() }).strict()).optional(),
}).strict();

const teamLabels = (teams: TeamBrainMembership[]) => teams.map(({ id, name }) => ({ id, name }));

const NOTHING_CHOSEN: TeamApps = { version: 1, teams: [], projects: [], checkedAt: 0, apps: {}, asks: {} };

/** The one place that decides which folders and apps a TeamBrain gets: the page and the CLI both use it. */
export class TeamSharingRoutes extends BaseRouteHandler {
  /** One save at a time, so this computer and cmem.ai end on the same one. */
  private saving: Promise<unknown> = Promise.resolve();

  constructor(
    private readSettings: () => Partial<TeamBrainSettings & SettingsDefaults>,
    private readLocalWork: () => LocalTeamWork,
    private timeoutMs: number = TEAMBRAIN_PROXY_TIMEOUT_MS,
    private saveContext: (answers: Record<string, FolderContextAnswer>) => { ok: true } | { ok: false; reason: string } = saveFolderContext,
  ) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/teambrain/sharing', requireTeamBrainOrigin, workViewLoopbackOnly, this.handleRead);
    app.post('/api/teambrain/sharing', workViewLoopbackOnly, requireWorkViewOrigin, validateBody(changeSchema.or(defaultsSchema)), this.handleSave);
  }

  private handleRead = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const connection = teamBrainConnection(this.readSettings());
    if (!connection) { res.json({ configured: false } satisfies TeamSharing); return; }
    const found = await this.findTeam(res, connection, BaseRouteHandler.firstString(req.query.team_id) || undefined);
    if (found) res.json(this.describe(found.team, found.teams, readTeamApps(), this.readLocalWork(), connection));
  });

  private handleSave = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const save = this.saving.then(() => this.save(req.body, res));
    this.saving = save.catch(() => { /* Answered by the request that failed; the next save still runs. */ });
    await save;
  });

  private async save(request: TeamSharingChange | z.infer<typeof defaultsSchema>, res: Response): Promise<void> {
    const connection = teamBrainConnection(this.readSettings());
    if (!connection) { res.status(409).json({ error: 'This computer is not in a TeamBrain team.' }); return; }
    const defaults = 'defaults' in request;
    if (defaults && (request.userId !== connection.syncUserId || request.origin !== connection.teambrainUrl
        || (request.defaults === 'join' && connection.teamId !== request.teamId))) {
      res.status(409).json({ error: 'The joined account or team changed. Check TeamBrain status.' });
      return;
    }
    const found = await this.findTeam(res, connection, request.teamId, defaults);
    if (!found) return;
    const work = this.readLocalWork();
    const before = readTeamApps();
    let change: TeamSharingChange;
    if (defaults) {
      const current = teamBrainConnection(this.readSettings());
      if (!sameTeamViewer(connection, current) || current?.teamId !== connection.teamId) {
        res.status(409).json({ error: 'The TeamBrain connection changed.' });
        return;
      }
      const { team, teams } = found;
      const answered = before?.teams.includes(team.id) || Object.hasOwn(before?.byTeam ?? {}, team.id);
      const projects = teamCategories(connection.teambrainUrl, team);
      const attach = team.broadcasting && team.projects?.some(key => projects.includes(key));
      if (attach && !before?.categoryEnrollment?.[team.id]) {
        // A second computer needs the local app hold too. Preserve the hosted subset
        // and keep prior choices/asks for stopped or unchanged teams intact.
        const next = withMemberships(before ?? NOTHING_CHOSEN, teams);
        next.teams = [...new Set([...(before?.teams ?? []), ...next.teams])];
        if (before) next.asks = { ...before.asks, ...next.asks };
        next.byTeam = { ...next.byTeam, [team.id]: next.byTeam?.[team.id] ?? {} };
        next.teamProjects = Object.fromEntries(teams.filter(t => t.broadcasting).map(t => [t.id, t.projects]));
        this.enroll(next, connection, team);
        writeTeamApps(next);
        res.json(this.describe(team, teams, next, work, connection));
        return;
      }
      const activelySharing = team.broadcasting && team.projects?.length !== 0;
      if (activelySharing || (request.defaults === 'join' && (team.broadcasting || team.projects?.length || answered))) {
        res.json(this.describe(team, teams, before, work, connection));
        return;
      }
      if (teams.some(other => other.broadcasting && projects.some(key => isTeamProject(other.projects, key)))) {
        res.status(409).json({ error: 'Another team would receive these folders. Review sharing first.' });
        return;
      }
      change = { teamId: team.id, projects, apps: {} };
    } else {
      change = request;
    }
    const labels = new Map(this.apps(before, work).map(app => [app.key, app.label]));
    const chosen: TeamApps['apps'] = {};
    for (const [key, included] of Object.entries(change.apps ?? {})) {
      const label = labels.get(key);
      if (label === undefined) { this.badRequest(res, 'The list of apps has changed. Reload it and choose again.'); return; }
      chosen[key] = { label, included };
    }

    const broadcasting = change.projects === null || change.projects.length > 0;
    const team = { ...found.team, broadcasting, projects: change.projects };
    const updatedTeams = found.teams.map(other => other.id === team.id ? team : other);
    const after = withMemberships(before ?? NOTHING_CHOSEN, updatedTeams);
    const existingByTeam: Record<string, TeamApps['apps']> = { ...(after.byTeam ?? {}) };
    const teamExisting = existingByTeam[team.id] ?? (before?.teams.includes(team.id) && !before.byTeam ? before.apps : {});
    const nextTeamChoices = defaults ? {} : { ...teamExisting, ...chosen };
    const nextByTeam = { ...existingByTeam, [team.id]: nextTeamChoices };
    const sharingIds = updatedTeams.filter(other => other.broadcasting).map(other => other.id);
    after.teams = [...new Set([...(before?.teams ?? []), ...after.teams, team.id])];
    after.byTeam = nextByTeam;
    after.teamProjects = Object.fromEntries(updatedTeams.filter(other => other.broadcasting).map(other => [other.id, other.projects]));
    after.apps = sharingIds.length > 0 ? mergeTeamAppChoices(sharingIds, nextByTeam) : nextTeamChoices;
    // An app already used in a shared folder and not answered about is held back only from this save on.
    const unanswered = (choices: TeamApps['apps']) => this.apps(before, work, team.id).some(app =>
      !Object.hasOwn(choices, app.key) && app.projects.some(project => isTeamProject(change.projects, project)));
    const cutoff = (next: TeamApps, choices: TeamApps['apps']) =>
      heldSince(before, next, after.checkedAt) ?? (unanswered(choices) ? after.checkedAt : undefined);
    after.heldSince = cutoff(after, nextTeamChoices);
    // Someone who shared with this team before app choices existed keeps what they have until they make one.
    const sharedBefore = found.team.broadcasting && found.team.projects?.length !== 0;
    const keep = before !== null || change.apps !== undefined || !sharedBefore;

    // Hold back first, then share: from here on a newly shared folder already
    // leaves out every app that was not included before this save as well.
    const duringTeamChoices = Object.fromEntries(
      Object.entries(nextTeamChoices).filter(([key, app]) => !app.included || teamExisting[key]?.included),
    );
    const duringByTeam = { ...existingByTeam, [team.id]: duringTeamChoices };
    const during: TeamApps = {
      ...after,
      projects: after.projects && union(after.projects, sharedProjects(found.teams)),
      byTeam: duringByTeam,
      apps: sharingIds.length > 0 ? mergeTeamAppChoices(sharingIds, duringByTeam) : duringTeamChoices,
    };
    during.heldSince = cutoff(during, duringTeamChoices);
    if (keep) writeTeamApps(during);
    const catalogKeys = found.team.folderCatalog ? teamCategories(connection.teambrainUrl, found.team) : [];
    const savedCategoryKeys = Array.isArray(change.projects)
      && catalogKeys.some(key => change.projects!.includes(key));
    const result = await updateTeamBrainMembership(connection, {
      teamId: team.id, broadcasting, projects: change.projects,
      // Folders an admin adds later are shared only for a member who asked for the team's defaults.
      // Saving the page shares the folders picked there and no others.
      followFolders: Boolean(found.team.folderCatalog) && defaults,
    }, this.timeoutMs);
    if (result.ok) {
      if (defaults || savedCategoryKeys) this.enroll(after, connection, team);
      if (!broadcasting && after.categoryEnrollment) delete after.categoryEnrollment[team.id];
      if (keep) writeTeamApps(withAsksSince(after));
      // Which folders get context is this computer's own choice, saved once the team has the folders.
      const context = change.context ? this.saveContext(change.context) : { ok: true as const };
      if (!context.ok) {
        res.status(500).json({ error: `The folders were shared, but which of them get context automatically was not saved: ${context.reason}` });
        return;
      }
      res.json(this.describe(team, updatedTeams, readTeamApps(), work, connection));
      return;
    }
    if (keep) {
      // No clear answer: cmem.ai may be sharing already, so stay held back and check again at the next use.
      if (['timeout', 'unreachable', 'bad_response'].includes(result.kind)) writeTeamApps(withAsksSince({ ...during, checkedAt: 0 }));
      else if (before) writeTeamApps(withAsksSince(before));
      else clearTeamApps();
    }
    this.refuse(res, result);
  }

  private enroll(apps: TeamApps, connection: TeamBrainConnection, team: TeamBrainMembership) {
    apps.categoryEnrollment = { ...apps.categoryEnrollment, [team.id]: {
      user: connection.syncUserId, origin: connection.teambrainUrl, name: team.name, since: Date.now(),
    } };
  }

  private async findTeam(res: Response, connection: TeamBrainConnection, requestedId?: string, bound = false) {
    const status = await fetchTeamBrainStatus(connection, this.timeoutMs, bound);
    if (!status.ok) { this.refuse(res, status); return null; }
    const teams = status.value;
    const teamId = requestedId ?? recoverTeamDefault(connection, teams);
    const team = teamId ? teams.find(candidate => candidate.id === teamId) : teams.length === 1 ? teams[0] : undefined;
    if (!team) {
      res.status(404).json({ error: 'This account is not in that TeamBrain team.', teams: teamLabels(teams) });
      return null;
    }
    return { team, teams };
  }

  private apps(saved: TeamApps | null, { projects, registered, used, connectorNames }: LocalTeamWork, teamId?: string): ConnectedApp[] {
    const apps = connectedApps(registered, used, connectorNames, projects);
    const knownSingleSegments = singleSegmentProjects([...projects, ...used.map(use => use.project)]);
    // An app held since its first use was never logged, so its folder is known only from the question about it.
    for (const [key, ask] of Object.entries(saved?.asks ?? {})) {
      const project = teamProjectFolderKey(ask.project, knownSingleSegments);
      const app = apps.find(candidate => candidate.key === key);
      if (!app) apps.unshift({ key, label: ask.label, projects: [project], accounts: [], local: false });
      else if (!app.projects.includes(project)) app.projects.push(project);
    }
    const savedChoices = (teamId && saved?.byTeam?.[teamId]) || saved?.apps || {};
    for (const [key, { label }] of Object.entries(savedChoices)) {
      if (!apps.some(app => app.key === key)) apps.push({ key, label, projects: [], accounts: [], local: false });
    }
    return apps;
  }

  private describe(
    team: TeamBrainMembership,
    teams: TeamBrainMembership[],
    saved: TeamApps | null,
    work: LocalTeamWork,
    connection: TeamBrainConnection,
  ): TeamSharing {
    const guardrails = readGuardrails(connection, team.id)?.rule;
    const shared = team.broadcasting ? team.projects : [];
    const catalogFolders = team.folderCatalog ? teamCategoryFolders(connection.teambrainUrl, team) : [];
    const catalogByKey = new Map(catalogFolders.map(folder => [folder.key, folder]));
    const allNames = [...work.projects, ...(shared ?? []), ...catalogFolders.map(folder => folder.key)];
    const knownSingleSegments = singleSegmentProjects(allNames);
    const folderKeyOf = (name: string): string => teamProjectFolderKey(name, knownSingleSegments);
    // Path-mode worktrees (<repo>/<worktree>) fold into <repo> when <repo> exists as a single-segment folder;
    // git-remote slugs (<owner>/<repo>) remain distinct unless they match the legacy claude-mem alias.
    const folders = new Map<string, { label: string; project?: string; observationCount: number; lastObservedAt: number | null; order: number }>();
    let order = 0;
    const seenNames = new Set<string>();
    for (const name of allNames) {
      if (seenNames.has(name)) continue;
      seenNames.add(name);
      const key = folderKeyOf(name);
      if (!key) continue;
      const catalogEntry = catalogByKey.get(key);
      const categoryLabel = catalogEntry?.name ?? categoryFolderName(key, team.folderCatalog);
      const displayLabel = categoryLabel ?? name;
      const existing = folders.get(key);
      const repository = name.split('/')[0].trim();
      const stat = work.projectStats?.[name];
      if (!existing) {
        folders.set(key, {
          label: displayLabel,
          ...(categoryLabel ? { project: key } : {}),
          observationCount: stat?.observationCount ?? 0,
          lastObservedAt: stat?.lastObservedAt ?? null,
          order: order++,
        });
      } else {
        if (!categoryLabel && existing.label !== name && (name.trim().toLowerCase() === key || teamProjectKey(repository) === key)) {
          existing.label = name.trim().toLowerCase() === key ? name : repository;
        }
        if (stat) {
          existing.observationCount += stat.observationCount;
          if (stat.lastObservedAt !== null && (existing.lastObservedAt === null || stat.lastObservedAt > existing.lastObservedAt)) {
            existing.lastObservedAt = stat.lastObservedAt;
          }
        }
      }
    }
    const retiredCategoryPattern = /^tb-[0-9a-f]{16}-([a-z0-9-]+)$/i;
    const starterIds = new Set(starterFolders.map(folder => folder.id));
    const sortedFolders: TeamSharingFolder[] = [...folders]
      .sort(([, a], [, b]) => {
        if (a.lastObservedAt !== null && b.lastObservedAt !== null && a.lastObservedAt !== b.lastObservedAt) {
          return b.lastObservedAt - a.lastObservedAt;
        }
        if (a.lastObservedAt !== null && b.lastObservedAt === null) return -1;
        if (a.lastObservedAt === null && b.lastObservedAt !== null) return 1;
        return a.order - b.order;
      })
      .map(([key, entry]) => {
        const catalogEntry = catalogByKey.get(key);
        const categoryMatch = retiredCategoryPattern.exec(key);
        const isCategoryKey = categoryMatch !== null;
        const isLegacyStarter = !team.folderCatalog && categoryMatch !== null && starterIds.has(categoryMatch[1].toLowerCase());
        const teamFolder = catalogEntry !== undefined || isCategoryKey;
        const label = catalogEntry?.name
          ?? (isLegacyStarter ? (categoryFolderName(key, team.folderCatalog) ?? entry.label)
            : (isCategoryKey ? 'Removed team folder' : entry.label));
        return {
          key,
          label,
          project: teamFolder ? key : entry.label,
          ...(teamFolder ? { teamFolder: true } : {}),
          ...(work.projectStats ? { observationCount: entry.observationCount, lastObservedAt: entry.lastObservedAt } : {}),
          ...(isTempOrFixtureFolder(entry.label) ? { isTempOrFixture: true } : {}),
        };
      });
    const answeredLocally = saved?.teams.includes(team.id) || Object.hasOwn(saved?.byTeam ?? {}, team.id);
    const suggestedProjects = catalogFolders.length > 0 && !team.broadcasting && !team.projects?.length && !answeredLocally
      ? catalogFolders.map(folder => folder.key)
      : undefined;
    const teamChoices = saved?.byTeam?.[team.id]
      ?? (saved?.teams.includes(team.id) && !saved.byTeam ? saved.apps : undefined);
    return {
      configured: true,
      ...(guardrails ? { guardrails } : {}),
      chosen: saved !== null,
      ...(team.folderCatalog ? {
        catalog: team.folderCatalog,
        canEditFolders: !team.folderCatalogReadOnly && (team.role === 'owner' || team.role === 'admin'),
      } : {}),
      team: { id: team.id, name: team.name },
      ...(teams.length > 1 ? { teams: teamLabels(teams) } : {}),
      projects: shared && [...new Set(shared.map(folderKeyOf))],
      ...(suggestedProjects ? { suggestedProjects } : {}),
      folders: sortedFolders,
      workspaceUrl: `${connection.teambrainUrl}/teambrain/app?team=${encodeURIComponent(team.id)}&view=projects`,
      apps: this.apps(saved, work, team.id).map(app => {
        // Choices made for other teams are not this team's: saving for a new team starts over (withMemberships).
        const choice = teamChoices?.[app.key];
        return { ...app, category: classifyTeamApp(app.key), choice: choice ? (choice.included ? 'included' : 'left_out') : null };
      }),
      context: folderContextOf(this.readSettings()),
    };
  }

  private refuse(res: Response, failure: TeamBrainFailure): void {
    logger.warn('HTTP', 'TeamBrain sharing failed', { kind: failure.kind, status: failure.status });
    const status = failure.kind === 'timeout' ? 504 : failure.kind === 'not_a_member' ? 404 : failure.kind === 'refused' ? 403 : 502;
    res.status(status).json({ error: `TeamBrain could not be reached or refused: ${failure.reason}` });
  }
}

/**
 * `apps` with the questions capture recorded while cmem.ai was answering
 * (recordTeamAppAsk writes the same file). A held app's folder is known only
 * from its question, so a save must not drop one. Apps this save decided need
 * no question.
 */
function withAsksSince(apps: TeamApps): TeamApps {
  const asks = { ...apps.asks };
  for (const [key, ask] of Object.entries(readTeamApps()?.asks ?? {})) {
    if (!Object.hasOwn(asks, key) && !Object.hasOwn(apps.apps, key)) asks[key] = ask;
  }
  return { ...apps, asks };
}

function union(a: string[], b: string[] | null): string[] | null {
  return b && [...new Set([...a, ...b])];
}
