import { execFile } from 'node:child_process';
import { lstatSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { z } from 'zod';
import { foldSqliteProjectKey } from '../../sqlite/project-read-keys.js';
import type { WorkStateEntry, WorkStateFields } from '../../sqlite/work-state.js';
import { isClosedWorkStateStatus } from '../../work-view/work-state-status.mjs';
import { foldWorkStateList } from '../../context/sections/WorkStateRenderer.js';

const configSchema = z.object({
  version: z.literal(1),
  scopes: z.array(z.object({
    project: z.string().min(1),
    list: z.string().min(1),
  }).strict()).min(1),
  command: z.array(z.string().min(1).refine(value => !value.includes('\0'))).min(1)
    .refine(command => isAbsolute(command[0])),
}).strict();

const answerSchema = z.object({
  allowed: z.boolean(),
  // The reason goes back to the calling agent in the 409, so it is bounded to keep a validator from flooding that agent's context.
  reason: z.string().trim().min(1).max(1_000).optional(),
}).strict().refine(answer => answer.allowed || answer.reason !== undefined);

export interface WorkStateWriteContext {
  project: string;
  projects: string[];
  list: string;
  fields: WorkStateFields;
  current: WorkStateFields;
  proposed: WorkStateFields;
  closing: boolean;
  currentClosing: boolean;
  history: { fields: WorkStateFields; closing: boolean }[];
}

export interface WorkStateWriteCheck {
  checked: boolean;
  refusal?: string;
}

export function buildWorkStateGuardContext(
  entries: WorkStateEntry[],
  scope: Pick<WorkStateWriteContext, 'project' | 'projects' | 'list'>,
  fields: WorkStateFields,
): WorkStateWriteContext {
  const scopedEntries = entries.filter(entry => foldSqliteProjectKey(entry.scope_project ?? entry.project) === foldSqliteProjectKey(scope.project));
  const task = fields.task == null ? '' : String(fields.task);
  const folded = foldWorkStateList(scopedEntries);
  const current: WorkStateFields = task ? folded.tasks.get(task)?.fields ?? {} : folded.state;
  let status: WorkStateFields[string] | undefined;
  const history = scopedEntries
    .filter(entry => (entry.fields.task == null ? '' : String(entry.fields.task)) === task)
    .map(entry => {
      if (Object.hasOwn(entry.fields, 'status')) status = entry.fields.status;
      return { fields: entry.fields, closing: isClosedWorkStateStatus(status) };
    });
  const proposed = { ...current, ...fields };
  return {
    ...scope,
    fields,
    current,
    proposed,
    history,
    closing: isClosedWorkStateStatus(proposed.status),
    currentClosing: isClosedWorkStateStatus(current.status),
  };
}

export async function checkWorkStateWrite(
  configPath: string,
  scope: Pick<WorkStateWriteContext, 'project' | 'projects' | 'list'>,
  readContext: () => WorkStateWriteContext,
): Promise<WorkStateWriteCheck> {
  let config: z.infer<typeof configSchema>;
  let configured = false;
  try {
    lstatSync(configPath);
    configured = true;
    const stat = statSync(configPath);
    // The configuration is a few lines read on every write; a file this large is a mistake, refused rather than parsed.
    if (!stat.isFile() || stat.size > 32_768) throw new Error('Invalid guard configuration');
    config = configSchema.parse(JSON.parse(readFileSync(configPath, 'utf8')));
  } catch (error) {
    if (!configured && (error as NodeJS.ErrnoException).code === 'ENOENT') return { checked: false };
    return { checked: true, refusal: 'Repair the local work-state write guard configuration before retrying.' };
  }
  const foldProject = (name: string) => name.replace(/[A-Z]/g, character => character.toLowerCase());
  const projects = new Set(scope.projects.map(foldProject));
  if (!config.scopes.some(entry => projects.has(foldProject(entry.project)) && entry.list === scope.list)) {
    return { checked: false };
  }

  return new Promise(resolve => {
    const failed = { checked: true, refusal: 'The work-state write check did not complete. Repair its local command before retrying.' };
    try {
      const input = JSON.stringify(readContext());
      let delivered = false;
      const child = execFile(config.command[0], config.command.slice(1), {
        cwd: dirname(configPath),
        // The caller's write waits on this command, so a hung or runaway command is killed and the write refused.
        // The answer is one small JSON object and output is never returned to the caller, so larger output is refused too.
        timeout: 2_000,
        maxBuffer: 16_384,
        killSignal: 'SIGKILL',
        windowsHide: true,
      }, (error, stdout) => {
        if (error || !delivered) { resolve(failed); return; }
        try {
          const answer = answerSchema.parse(JSON.parse(stdout));
          resolve({ checked: true, ...(answer.allowed ? {} : { refusal: answer.reason }) });
        } catch {
          resolve(failed);
        }
      });
      child.stdin?.on('error', () => resolve(failed));
      child.stdin?.end(input, () => { delivered = true; });
    } catch {
      resolve(failed);
    }
  });
}
