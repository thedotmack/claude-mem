#!/usr/bin/env bun

import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { parseArgs } from 'node:util';
import { exportMarkdownNotes, type MarkdownNoteExportOptions, type MarkdownNoteExportResult } from './lib/markdown-note-export.js';

/** An agrasandhany vault: the plain directory the agy daemon watches. */
function resolveAgrasandhanyVault(vaultPath: string): string {
  if (!isAbsolute(vaultPath)) throw new Error('Choose an absolute vault path.');
  try {
    const vault = realpathSync(vaultPath);
    if (!statSync(vault).isDirectory()) throw new Error('Not a vault');
    return vault;
  } catch {
    throw new Error('Choose an existing vault directory — the folder registered with `uv run agy vault add`.');
  }
}

export async function exportAgrasandhanyNotes(options: MarkdownNoteExportOptions): Promise<MarkdownNoteExportResult> {
  return exportMarkdownNotes(options, resolveAgrasandhanyVault);
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: {
      vault: { type: 'string' }, source: { type: 'string' }, project: { type: 'string' },
      ids: { type: 'string', multiple: true },
    } });
    if (!values.vault || !values.source || !values.project || !values.ids) {
      throw new Error('Usage: bun scripts/export-agrasandhany.ts --vault /absolute/vault --source laptop --project my-app --ids 12,34');
    }
    console.log(JSON.stringify(await exportAgrasandhanyNotes({
      vault: values.vault, source: values.source, project: values.project,
      ids: values.ids.flatMap(group => group.split(',')).map(Number),
    })));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'The selected notes could not be exported.');
    process.exitCode = 1;
  }
}
