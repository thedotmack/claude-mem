#!/usr/bin/env bun

import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { exportMarkdownNotes, type MarkdownNoteExportOptions, type MarkdownNoteExportResult } from './lib/markdown-note-export.js';

/** An Obsidian vault: an existing directory with an `.obsidian/` folder. */
function resolveObsidianVault(vaultPath: string): string {
  if (!isAbsolute(vaultPath)) throw new Error('Choose an absolute Obsidian vault path.');
  const vault = realpathSync(vaultPath);
  try {
    if (!statSync(join(vault, '.obsidian')).isDirectory()) throw new Error('Not a vault');
  } catch {
    throw new Error('Choose an existing vault with an .obsidian directory.');
  }
  return vault;
}

export async function exportObsidianNotes(options: MarkdownNoteExportOptions): Promise<MarkdownNoteExportResult> {
  return exportMarkdownNotes(options, resolveObsidianVault);
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: {
      vault: { type: 'string' }, source: { type: 'string' }, project: { type: 'string' },
      ids: { type: 'string', multiple: true },
    } });
    if (!values.vault || !values.source || !values.project || !values.ids) {
      throw new Error('Usage: bun scripts/export-obsidian.ts --vault /absolute/vault --source laptop --project my-app --ids 12,34');
    }
    console.log(JSON.stringify(await exportObsidianNotes({
      vault: values.vault, source: values.source, project: values.project,
      ids: values.ids.flatMap(group => group.split(',')).map(Number),
    })));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'The selected notes could not be exported.');
    process.exitCode = 1;
  }
}
