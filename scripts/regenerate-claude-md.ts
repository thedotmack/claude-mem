#!/usr/bin/env bun

import { Database } from 'bun:sqlite';
import path from 'path';
import { existsSync, mkdirSync, writeFileSync, readFileSync, renameSync, unlinkSync, readdirSync } from 'fs';
import { execSync } from 'child_process';
import { SettingsDefaultsManager } from '../src/shared/SettingsDefaultsManager.js';
import { parseContextCountValue } from '../src/shared/context-count.js';
import { epochMs } from '../src/shared/epoch-ms.js';
import { asMs } from '../src/services/telemetry/common.js';
import { DB_PATH, USER_SETTINGS_PATH } from '../src/shared/paths.js';

const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
const OBSERVATION_LIMIT = parseContextCountValue(settings.CLAUDE_MEM_CONTEXT_OBSERVATIONS) ?? 50;

interface ObservationRow {
  id: number;
  title: string | null;
  subtitle: string | null;
  narrative: string | null;
  facts: string | null;
  type: string;
  created_at: string;
  created_at_epoch: number;
  files_modified: string | null;
  files_read: string | null;
  project: string;
  discovery_tokens: number | null;
}

import { pageMatchingRows } from '../src/services/sqlite/stream-rows.js';
import { projectReadKeys, projectScopeSql } from '../src/services/sqlite/project-read-keys.js';
import { formatTime, groupByDate } from '../src/shared/timeline-formatting.js';
import { isDirectChild, normalizePath } from '../src/shared/path-utils.js';
import { getTargetFilename, replaceTaggedContent } from '../src/utils/claude-md-utils.js';
import { toBmpSafe } from '../src/utils/bmp-safe.js';
import { tableCellText } from '../src/services/worker/FormattingService.js';

const TYPE_ICONS: Record<string, string> = {
  'bugfix': '🔴',
  'feature': '🟣',
  'refactor': '🔄',
  'change': '✅',
  'discovery': '🔵',
  'decision': '⚖️',
  'session': '🎯',
  'prompt': '💬'
};

function getTypeIcon(type: string): string {
  return TYPE_ICONS[type] || '📝';
}

function estimateTokens(obs: ObservationRow): number {
  const size = (obs.title?.length || 0) +
    (obs.subtitle?.length || 0) +
    (obs.narrative?.length || 0) +
    (obs.facts?.length || 0);
  return Math.ceil(size / 4);
}

function getTrackedFolders(workingDir: string): Set<string> {
  const folders = new Set<string>();
  // Always include the project root — the git-ls-files walker only adds
  // ancestors of files, and the fallback walker only adds child directories,
  // so neither path is guaranteed to add `workingDir` itself.
  folders.add(workingDir);

  try {
    const output = execSync('git ls-files -z', {
      cwd: workingDir,
      encoding: 'utf-8',
      maxBuffer: 50 * 1024 * 1024 
    });

    const files = output.split('\0').filter(f => f);

    for (const file of files) {
      const absPath = path.join(workingDir, file);
      let dir = path.dirname(absPath);

      while (dir.length >= workingDir.length && dir.startsWith(workingDir)) {
        folders.add(dir);
        if (dir === workingDir) break;
        dir = path.dirname(dir);
      }
    }
  } catch (error) {
    console.error('Warning: git ls-files failed, falling back to directory walk');
    walkDirectoriesWithIgnore(workingDir, folders);
  }

  return folders;
}

function walkDirectoriesWithIgnore(dir: string, folders: Set<string>, depth: number = 0): void {
  if (depth > 10) return;
  folders.add(dir);

  const ignorePatterns = [
    'node_modules', '.git', '.next', 'dist', 'build', '.cache',
    '__pycache__', '.venv', 'venv', '.idea', '.vscode', 'coverage',
    '.claude-mem', '.open-next', '.turbo'
  ];

  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (ignorePatterns.includes(entry.name)) continue;
      if (entry.name.startsWith('.') && entry.name !== '.claude') continue;

      const fullPath = path.join(dir, entry.name);
      folders.add(fullPath);
      walkDirectoriesWithIgnore(fullPath, folders, depth + 1);
    }
  } catch {
    // Ignore permission errors
  }
}

function hasDirectChildFile(obs: ObservationRow, folderPath: string): boolean {
  const checkFiles = (filesJson: string | null): boolean => {
    if (!filesJson) return false;
    try {
      const files = JSON.parse(filesJson);
      if (Array.isArray(files)) {
        return files.some(f => isDirectChild(f, folderPath));
      }
    } catch {}
    return false;
  };

  return checkFiles(obs.files_modified) || checkFiles(obs.files_read);
}

type ProjectScope = ReturnType<typeof projectScopeSql>;

function observationScope(db: Database, project: string): ProjectScope {
  // This standalone reader opens existing databases without running migrations.
  const hasMergeColumn = (table: string) => db.query(
    "SELECT 1 FROM pragma_table_info(?) WHERE name = 'merged_into_project'"
  ).get(table);
  const includeMerged = Boolean(hasMergeColumn('observations'));
  const keys = includeMerged && hasMergeColumn('session_summaries')
    ? projectReadKeys(db, [project], { includeStoredSpellings: false })
    : [project];
  return projectScopeSql('o', keys, { includeMerged });
}

function findObservationsByFolder(db: Database, relativeFolderPath: string, scope: ProjectScope, limit: number): ObservationRow[] {
  const params = [...scope.params];
  let fileFilter = '(o.files_modified IS NOT NULL OR o.files_read IS NOT NULL)';
  if (relativeFolderPath !== '' && relativeFolderPath !== '.') {
    // On Windows the folder, and some recorded paths (escaped in the JSON), use backslashes.
    const likePattern = `%"${normalizePath(relativeFolderPath)}/%`;
    fileFilter = `(replace(o.files_modified, '\\\\', '/') LIKE ? OR replace(o.files_read, '\\\\', '/') LIKE ?)`;
    params.push(likePattern, likePattern);
  }

  // Descendants match the SQL prefilter but must not use up the folder's page.
  return pageMatchingRows<ObservationRow>(db.prepare(`
    SELECT o.* FROM observations o
    WHERE ${scope.sql} AND ${fileFilter}
    ORDER BY ${asMs('o.created_at_epoch')} DESC, o.id DESC
  `), params, obs => hasDirectChildFile(obs, relativeFolderPath), { limit });
}

function extractRelevantFile(obs: ObservationRow, relativeFolder: string): string {
  if (obs.files_modified) {
    try {
      const modified = JSON.parse(obs.files_modified);
      if (Array.isArray(modified) && modified.length > 0) {
        for (const file of modified) {
          if (isDirectChild(file, relativeFolder)) {
            return path.basename(file);
          }
        }
      }
    } catch {}
  }

  if (obs.files_read) {
    try {
      const read = JSON.parse(obs.files_read);
      if (Array.isArray(read) && read.length > 0) {
        for (const file of read) {
          if (isDirectChild(file, relativeFolder)) {
            return path.basename(file);
          }
        }
      }
    } catch {}
  }

  return 'General';
}

function formatObservationsForClaudeMd(observations: ObservationRow[], folderPath: string): string {
  const lines: string[] = [];
  lines.push('# Recent Activity');
  lines.push('');

  if (observations.length === 0) {
    return '';
  }

  // Rows arrive newest-first across epoch units. Keep days in the same order.
  const byDate = groupByDate(observations, obs => obs.created_at, { order: 'desc' });

  for (const [day, dayObs] of byDate) {
    lines.push(`### ${day}`);
    lines.push('');

    const byFile = new Map<string, ObservationRow[]>();
    for (const obs of dayObs) {
      const file = extractRelevantFile(obs, folderPath);
      if (!byFile.has(file)) byFile.set(file, []);
      byFile.get(file)!.push(obs);
    }

    for (const [file, fileObs] of byFile) {
      lines.push(`**${file}**`);
      lines.push('| ID | Time | T | Title | Read |');
      lines.push('|----|------|---|-------|------|');

      let lastTime = '';
      for (const obs of fileObs) {
        const time = formatTime(epochMs(obs.created_at_epoch));
        const timeDisplay = time === lastTime ? '"' : time;
        lastTime = time;

        const icon = getTypeIcon(obs.type);
        const title = tableCellText(obs.title || 'Untitled');
        const tokens = estimateTokens(obs);

        lines.push(`| #${obs.id} | ${timeDisplay} | ${icon} | ${title} | ~${tokens} |`);
      }

      lines.push('');
    }
  }

  return lines.join('\n').trim();
}

function writeClaudeMdToFolderForRegenerate(folderPath: string, newContent: string): void {
  const resolvedPath = path.resolve(folderPath);

  if (resolvedPath.includes('/.git/') || resolvedPath.includes('\\.git\\') || resolvedPath.endsWith('/.git') || resolvedPath.endsWith('\\.git')) return;

  const claudeMdPath = path.join(folderPath, getTargetFilename(settings));
  const tempFile = `${claudeMdPath}.tmp`;

  mkdirSync(folderPath, { recursive: true });

  let existingContent = '';
  if (existsSync(claudeMdPath)) {
    existingContent = readFileSync(claudeMdPath, 'utf-8');
  }

  // #2787: the type markers and titles above can be astral emoji, and the
  // block must stay BMP-only, as the worker's folder writer keeps it.
  const finalContent = replaceTaggedContent(existingContent, toBmpSafe(newContent));

  writeFileSync(tempFile, finalContent);
  renameSync(tempFile, claudeMdPath);
}

function cleanupAutoGeneratedFiles(workingDir: string, dryRun: boolean): void {
  console.log('=== CLAUDE.md Cleanup Mode ===\n');
  console.log(`Scanning ${workingDir} for CLAUDE.md and CLAUDE.local.md files with auto-generated content...\n`);

  const filesToProcess: string[] = [];

  function walkForClaudeMd(dir: string): void {
    const ignorePatterns = ['node_modules', '.git', '.next', 'dist', 'build'];

    try {
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);

        if (entry.isDirectory()) {
          if (!ignorePatterns.includes(entry.name)) {
            walkForClaudeMd(fullPath);
          }
        } else if (entry.name === 'CLAUDE.md' || entry.name === 'CLAUDE.local.md') {
          try {
            const content = readFileSync(fullPath, 'utf-8');
            if (content.includes('<claude-mem-context>')) {
              filesToProcess.push(fullPath);
            }
          } catch {
            // Skip files we can't read
          }
        }
      }
    } catch {
      // Ignore permission errors
    }
  }

  walkForClaudeMd(workingDir);

  if (filesToProcess.length === 0) {
    console.log('No files with auto-generated content found.');
    return;
  }

  console.log(`Found ${filesToProcess.length} files with auto-generated content:\n`);

  let deletedCount = 0;
  let cleanedCount = 0;
  let errorCount = 0;

  for (const file of filesToProcess) {
    const relativePath = path.relative(workingDir, file);

    try {
      const content = readFileSync(file, 'utf-8');

      const stripped = content.replace(/<claude-mem-context>[\s\S]*?<\/claude-mem-context>/g, '').trim();

      if (stripped === '') {
        if (dryRun) {
          console.log(`  [DRY-RUN] Would delete (empty): ${relativePath}`);
        } else {
          unlinkSync(file);
          console.log(`  Deleted (empty): ${relativePath}`);
        }
        deletedCount++;
      } else {
        if (dryRun) {
          console.log(`  [DRY-RUN] Would clean: ${relativePath}`);
        } else {
          writeFileSync(file, stripped);
          console.log(`  Cleaned: ${relativePath}`);
        }
        cleanedCount++;
      }
    } catch (error) {
      console.error(`  Error processing ${relativePath}: ${error}`);
      errorCount++;
    }
  }

  console.log('\n=== Summary ===');
  console.log(`Deleted (empty): ${deletedCount}`);
  console.log(`Cleaned:         ${cleanedCount}`);
  console.log(`Errors:          ${errorCount}`);

  if (dryRun) {
    console.log('\nRun without --dry-run to actually process files.');
  }
}

function regenerateFolder(
  db: Database,
  absoluteFolder: string,
  relativeFolder: string,
  scope: ProjectScope,
  dryRun: boolean
): { success: boolean; observationCount: number; error?: string } {
  try {
    const observations = findObservationsByFolder(db, relativeFolder, scope, OBSERVATION_LIMIT);

    if (observations.length === 0) {
      return { success: false, observationCount: 0, error: 'No observations for folder' };
    }

    if (dryRun) {
      return { success: true, observationCount: observations.length };
    }

    const formatted = formatObservationsForClaudeMd(observations, relativeFolder);
    writeClaudeMdToFolderForRegenerate(absoluteFolder, formatted);

    return { success: true, observationCount: observations.length };
  } catch (error) {
    return { success: false, observationCount: 0, error: String(error) };
  }
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const cleanMode = args.includes('--clean');

  const workingDir = process.cwd();

  if (cleanMode) {
    cleanupAutoGeneratedFiles(workingDir, dryRun);
    return;
  }

  if (OBSERVATION_LIMIT === 0) {
    console.log('Skipping regeneration because CLAUDE_MEM_CONTEXT_OBSERVATIONS is 0.');
    return;
  }

  console.log('=== CLAUDE.md Regeneration Script ===\n');
  console.log(`Working directory: ${workingDir}`);

  const project = path.basename(workingDir);
  console.log(`Project: ${project}\n`);

  console.log('Discovering folders (using git ls-files to respect .gitignore)...');
  const trackedFolders = getTrackedFolders(workingDir);

  if (trackedFolders.size === 0) {
    console.log('No folders found in project.');
    process.exit(0);
  }

  console.log(`Found ${trackedFolders.size} folders in project.\n`);

  if (!existsSync(DB_PATH)) {
    console.log('Database not found. No observations to process.');
    process.exit(0);
  }

  console.log('Opening database...');
  const db = new Database(DB_PATH, { readonly: true, create: false });
  const scope = observationScope(db, project);

  if (dryRun) {
    console.log('[DRY RUN] Would regenerate the following folders:\n');
  }

  let successCount = 0;
  let skipCount = 0;
  let errorCount = 0;

  const foldersArray = Array.from(trackedFolders).sort();

  for (let i = 0; i < foldersArray.length; i++) {
    const absoluteFolder = foldersArray[i];
    const progress = `[${i + 1}/${foldersArray.length}]`;
    const relativeFolder = path.relative(workingDir, absoluteFolder);

    if (dryRun) {
      const observations = findObservationsByFolder(db, relativeFolder, scope, OBSERVATION_LIMIT);
      if (observations.length > 0) {
        console.log(`${progress} ${relativeFolder} (${observations.length} obs)`);
        successCount++;
      } else {
        skipCount++;
      }
      continue;
    }

    const result = regenerateFolder(db, absoluteFolder, relativeFolder, scope, dryRun);

    if (result.success) {
      console.log(`${progress} ${relativeFolder} - ${result.observationCount} obs`);
      successCount++;
    } else if (result.error?.includes('No observations')) {
      skipCount++;
    } else {
      console.log(`${progress} ${relativeFolder} - ERROR: ${result.error}`);
      errorCount++;
    }
  }

  db.close();

  console.log('\n=== Summary ===');
  console.log(`Total folders scanned: ${foldersArray.length}`);
  console.log(`With observations:     ${successCount}`);
  console.log(`No observations:       ${skipCount}`);
  console.log(`Errors:                ${errorCount}`);

  if (dryRun) {
    console.log('\nRun without --dry-run to actually regenerate files.');
  }
}

main().catch(error => {
  console.error('Fatal error:', error);
  process.exit(1);
});
