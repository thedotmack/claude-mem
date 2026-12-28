
import { relative, isAbsolute, join, normalize, sep } from 'path';
import { isProjectExcluded } from '../utils/project-filter.js';
import { loadFromFileOnce } from './hook-settings.js';
import {
  CLAUDE_CONFIG_DIR,
  MARKETPLACE_ROOT,
  OBSERVER_SESSIONS_DIR,
} from './paths.js';
import { isHiddenDisplayProject } from './hidden-projects.js';

const PLUGINS_DIR_NAME = 'plugins';
const PLUGIN_CACHE_DIR_NAME = 'cache';
const CLAUDE_MEM_PLUGIN_OWNER = 'thedotmack';
const CLAUDE_MEM_PLUGIN_NAME = 'claude-mem';
const PLUGIN_RUNTIME_DIR_NAME = 'plugin';
const PLUGIN_CACHE_ROOT = join(
  CLAUDE_CONFIG_DIR,
  PLUGINS_DIR_NAME,
  PLUGIN_CACHE_DIR_NAME,
  CLAUDE_MEM_PLUGIN_OWNER,
  CLAUDE_MEM_PLUGIN_NAME,
);
const PLUGIN_MARKETPLACE_PLUGIN_ROOT = join(MARKETPLACE_ROOT, PLUGIN_RUNTIME_DIR_NAME);

function isWithin(child: string, parent: string): boolean {
  const rel = relative(normalize(parent), normalize(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export function shouldTrackProject(cwd: string): boolean {
  if (process.env.CLAUDE_MEM_INTERNAL === '1') return false;
  if (!cwd) return true;
  if (isWithin(cwd, OBSERVER_SESSIONS_DIR)) {
    return false;
  }
  if (isWithin(cwd, PLUGIN_CACHE_ROOT) || isWithin(cwd, PLUGIN_MARKETPLACE_PLUGIN_ROOT)) {
    return false;
  }
  const settings = loadFromFileOnce();
  return !isProjectExcluded(cwd, settings.CLAUDE_MEM_EXCLUDED_PROJECTS);
}

/** Live broadcast and the Notion, Hindsight and GBrain exports skip the hidden projects (hidden-projects.ts). */
export function shouldEmitProjectRow(project: string | null | undefined): boolean {
  if (!project) return true;
  return !isHiddenDisplayProject(project);
}
