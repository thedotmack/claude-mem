import { findClaudeExecutable as defaultFindClaudeExecutable } from '../../shared/find-claude-executable.js';
import { providersMappedBySource } from '../../shared/provider-by-source.js';
import { logger } from '../../utils/logger.js';
import {
  clearDependencyStatus,
  recordClaudeCliSetupRequired,
  snapshotDependencyHealth,
  type DependencyHealthSnapshot,
} from '../../shared/dependency-health.js';
import { clearClaudeCliSelfHealAttempts } from './stale-spawn-recovery.js';

interface DependencyPreflightSettings {
  CLAUDE_MEM_PROVIDER?: string;
  CLAUDE_MEM_PROVIDER_BY_SOURCE?: unknown;
}

interface ClassifiedClaudeSetupError {
  kind: string;
  message: string;
}

export interface WorkerDependencyPreflightOptions {
  settings: DependencyPreflightSettings;
  classifyClaudeError: (error: unknown) => ClassifiedClaudeSetupError;
  findClaudeExecutable?: () => string | Promise<string>;
}

export async function runWorkerDependencyPreflight(options: WorkerDependencyPreflightOptions): Promise<DependencyHealthSnapshot> {
  const provider = options.settings.CLAUDE_MEM_PROVIDER || 'claude';

  // A provider mapped per source can need the Claude CLI even when the global one does not.
  const needsClaudeCli = provider === 'claude' || providersMappedBySource(options.settings.CLAUDE_MEM_PROVIDER_BY_SOURCE).includes('claude');

  if (needsClaudeCli) {
    const findClaudeExecutable = options.findClaudeExecutable ?? (() => defaultFindClaudeExecutable('WORKER'));
    try {
      await findClaudeExecutable();
      clearDependencyStatus('claude_cli');
      clearClaudeCliSelfHealAttempts();
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      const classified = options.classifyClaudeError(error);
      const message = classified.kind === 'setup_required'
        ? classified.message
        : `Claude CLI preflight failed: ${err.message}`;
      logger.warn('WORKER', 'Claude CLI dependency preflight failed', {
        kind: classified.kind,
      }, err);
      recordClaudeCliSetupRequired(message);
    }
  } else {
    clearDependencyStatus('claude_cli');
  }

  return snapshotDependencyHealth();
}
