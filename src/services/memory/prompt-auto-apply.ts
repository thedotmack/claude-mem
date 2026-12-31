import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import type { DatabaseManager } from '../worker/DatabaseManager.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { updateSettingsDocument } from '../../shared/settings-document.js';
import { writeTextFileAtomic } from '../../shared/atomic-json.js';
import { emitContextInvalidation, noteUserSettingsSaved } from '../../shared/context-invalidation.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { toBmpSafe } from '../../utils/bmp-safe.js';
import { getTargetFilename } from '../../utils/claude-md-utils.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { validateSettings } from '../worker/http/routes/settings-validation.js';
import { saveMemory } from './save-memory.js';
import { syncProjectMemoryMarkdownFiles } from './project-md-sync.js';
import { logger } from '../../utils/logger.js';

const RULES_OPEN_TAG = '<claude-mem-rules>';
const RULES_CLOSE_TAG = '</claude-mem-rules>';

/**
 * Only non-secret, non-endpoint, non-filesystem-redirect settings may be
 * updated automatically from user prompt directives.
 */
export const PROMPT_WRITABLE_SETTING_KEYS: ReadonlySet<keyof SettingsDefaults> = new Set([
  'CLAUDE_MEM_MODEL',
  'CLAUDE_MEM_CONTEXT_OBSERVATIONS',
  'CLAUDE_MEM_CONTEXT_SESSION_COUNT',
  'CLAUDE_MEM_CONTEXT_FULL_COUNT',
  'CLAUDE_MEM_CONTEXT_FULL_FIELD',
  'CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY',
  'CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES',
  'CLAUDE_MEM_BRANCH_SCOPED_MEMORY',
  'CLAUDE_MEM_SKIP_TOOLS',
  'CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS',
  'CLAUDE_MEM_SKIP_SUBAGENT_CONTEXT',
  'CLAUDE_MEM_SKIP_AGENT_TYPES',
  'CLAUDE_MEM_OBSERVE_BARE_PROMPTS',
  'CLAUDE_MEM_CAPTURE_ADVISOR_CALLS',
  'CLAUDE_MEM_CAPTURE_SUBAGENT_SUMMARIES',
  'CLAUDE_MEM_LOCAL_MIRROR_ENABLED',
  'CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED',
  'CLAUDE_MEM_FOLDER_USE_LOCAL_MD',
  'CLAUDE_MEM_FOLDER_INCLUDE_ROOT_MD',
  'CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED',
  'CLAUDE_MEM_PROMPT_AUTO_APPLY_ENABLED',
  'CLAUDE_MEM_ENDLESS_MODE_ENABLED',
  'CLAUDE_MEM_AUTO_CLEAR_ENABLED',
  'CLAUDE_MEM_AUTO_CLEAR_PERCENT',
  'CLAUDE_MEM_SEMANTIC_INJECT',
  'CLAUDE_MEM_SEMANTIC_INJECT_LIMIT',
  'CLAUDE_MEM_REDACT_ENABLED',
  'CLAUDE_MEM_REDACT_GENERIC_ENABLED',
  'CLAUDE_MEM_OBSERVER_ENABLED',
  'CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS',
  'CLAUDE_MEM_MODE',
]);

export type PromptMarkdownTarget = 'claude' | 'local' | 'agents' | 'all';

export type PromptMarkdownDirective =
  | { action: 'add'; target: PromptMarkdownTarget; rule: string }
  | { action: 'remove'; target: PromptMarkdownTarget; pattern: string }
  | { action: 'rewrite'; target: PromptMarkdownTarget; content: string };

export interface AutoApplyPromptResult {
  appliedSettings: Partial<Record<keyof SettingsDefaults, string>>;
  appliedMarkdownFiles: string[];
  memorySaved: boolean;
}

function stripFencedCodeBlocks(text: string): string {
  return text.replace(/```[\s\S]*?```/g, '\n');
}

function stripTrailingSentencePunctuation(text: string): string {
  return text.trim().replace(/[.;]+$/, '').trim();
}

function normalizeToggle(verb: string): 'true' | 'false' {
  const lower = verb.toLowerCase();
  return lower === 'enable' || lower === 'turn on' || lower === 'use' || lower === 'activate' ? 'true' : 'false';
}

/**
 * Extract safe claude-mem configuration updates from a user prompt.
 */
export function extractSettingsDirectivesFromPrompt(rawPrompt: string): Partial<Record<keyof SettingsDefaults, string>> {
  const cleaned = stripFencedCodeBlocks(stripMemoryTags(rawPrompt));
  if (!cleaned.trim()) return {};

  const updates: Partial<Record<keyof SettingsDefaults, string>> = {};

  // 1. Explicit KEY=VALUE or "set KEY to VALUE" directives for safe keys
  const explicitKeyAssign = /\b(CLAUDE_MEM_[A-Z0-9_]+)\s*(?:=|:|\bto\b)\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi;
  for (const match of cleaned.matchAll(explicitKeyAssign)) {
    const key = match[1].toUpperCase() as keyof SettingsDefaults;
    if (!PROMPT_WRITABLE_SETTING_KEYS.has(key)) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (validateSettings({ [key]: value }).valid) {
      updates[key] = value;
    }
  }

  // 2. Natural-language memory/MD/agent configuration directives
  if (/\b(?:use|switch\s+to|write\s+(?:to|in)|save\s+(?:to|in))\s+CLAUDE\.local\.md\b/i.test(cleaned)) {
    updates.CLAUDE_MEM_FOLDER_USE_LOCAL_MD = 'true';
    updates.CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED = 'true';
  } else if (/\b(?:use|switch\s+to|write\s+(?:to|in)|save\s+(?:to|in))\s+CLAUDE\.md\b/i.test(cleaned)) {
    updates.CLAUDE_MEM_FOLDER_USE_LOCAL_MD = 'false';
    updates.CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED = 'true';
  }

  const folderMdToggle = cleaned.match(/\b(enable|disable|turn on|turn off)\s+(?:folder\s+claude\.?md|auto[- ]update\s+md)\b/i);
  if (folderMdToggle) {
    updates.CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED = normalizeToggle(folderMdToggle[1]);
  }

  const agentsMdToggle = cleaned.match(/\b(enable|disable|turn on|turn off)\s+agents\.md\b/i);
  if (agentsMdToggle) {
    updates.CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED = normalizeToggle(agentsMdToggle[1]);
  }

  const rootMdToggle = cleaned.match(/\b(enable|disable|turn on|turn off)\s+root\s+(?:claude\.?md|md)\b/i);
  if (rootMdToggle) {
    updates.CLAUDE_MEM_FOLDER_INCLUDE_ROOT_MD = normalizeToggle(rootMdToggle[1]);
  }

  const promptAutoApplyToggle = cleaned.match(/\b(enable|disable|turn on|turn off)\s+prompt\s+auto[- ]apply\b/i);
  if (promptAutoApplyToggle) {
    updates.CLAUDE_MEM_PROMPT_AUTO_APPLY_ENABLED = normalizeToggle(promptAutoApplyToggle[1]);
  }

  const endlessToggle = cleaned.match(/\b(enable|disable|turn on|turn off)\s+endless\s+mode\b/i);
  if (endlessToggle) {
    updates.CLAUDE_MEM_ENDLESS_MODE_ENABLED = normalizeToggle(endlessToggle[1]);
  }

  const autoClearToggle = cleaned.match(/\b(enable|disable|turn on|turn off)\s+(?:[^.\n;]*?\band\s+)?auto[- ]clear\b/i);
  if (autoClearToggle) {
    updates.CLAUDE_MEM_AUTO_CLEAR_ENABLED = normalizeToggle(autoClearToggle[1]);
  }
  const autoClearPct = cleaned.match(/\bauto[- ]clear\s+(?:at|to)\s+(\d{1,2})\s*%/i);
  if (autoClearPct) {
    const pct = Number.parseInt(autoClearPct[1], 10);
    if (pct >= 1 && pct <= 95) {
      updates.CLAUDE_MEM_AUTO_CLEAR_PERCENT = String(pct);
      updates.CLAUDE_MEM_AUTO_CLEAR_ENABLED ??= 'true';
    }
  }

  const semanticToggle = cleaned.match(/\b(enable|disable|turn on|turn off)\s+semantic\s+injection\b/i);
  if (semanticToggle) {
    updates.CLAUDE_MEM_SEMANTIC_INJECT = normalizeToggle(semanticToggle[1]);
  }

  const branchScopedToggle = cleaned.match(/\b(enable|disable|turn on|turn off)\s+branch[- ]scoped\s+memory\b/i);
  if (branchScopedToggle) {
    updates.CLAUDE_MEM_BRANCH_SCOPED_MEMORY = normalizeToggle(branchScopedToggle[1]);
  }

  const redactionToggle = cleaned.match(/\b(enable|disable|turn on|turn off)\s+(?:secret\s+)?redaction\b/i);
  if (redactionToggle) {
    updates.CLAUDE_MEM_REDACT_ENABLED = normalizeToggle(redactionToggle[1]);
  }

  if (/\b(?:save\s+everything|capture\s+all\s+tools|don'?t\s+skip\s+any\s+tools)\b/i.test(cleaned)) {
    updates.CLAUDE_MEM_SKIP_TOOLS = '';
    updates.CLAUDE_MEM_OBSERVE_BARE_PROMPTS = 'true';
    updates.CLAUDE_MEM_CAPTURE_ADVISOR_CALLS = 'true';
    updates.CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS = 'false';
    updates.CLAUDE_MEM_CAPTURE_SUBAGENT_SUMMARIES = 'true';
  }

  if (/\bskip\s+subagent(?:\s+observations)?\b/i.test(cleaned)) {
    updates.CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS = 'true';
  } else if (/\b(?:capture|save|include)\s+(?:all\s+)?subagents?\b/i.test(cleaned)) {
    updates.CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS = 'false';
    updates.CLAUDE_MEM_CAPTURE_SUBAGENT_SUMMARIES = 'true';
    updates.CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY = 'false';
  }

  const modelMatch = cleaned.match(/\bset\s+(?:claude-mem|observer)\s+model\s+to\s+([a-z0-9._:/-]+)\b/i);
  if (modelMatch) {
    updates.CLAUDE_MEM_MODEL = modelMatch[1].trim();
  }

  const obsCountMatch = cleaned.match(/\bset\s+context\s+observations\s+to\s+(\d{1,3})\b/i);
  if (obsCountMatch) {
    const count = Number.parseInt(obsCountMatch[1], 10);
    if (count >= 0 && count <= 200) {
      updates.CLAUDE_MEM_CONTEXT_OBSERVATIONS = String(count);
    }
  }

  return updates;
}

function resolveTarget(rawTarget: string | undefined): PromptMarkdownTarget {
  if (!rawTarget) return 'all';
  const lower = rawTarget.toLowerCase();
  if (lower.includes('local')) return 'local';
  if (lower.includes('agents')) return 'agents';
  if (lower.includes('claude')) return 'claude';
  return 'all';
}

/**
 * Extract standing rules, explicit .md updates, and rewrite instructions from a prompt.
 */
export function extractMarkdownDirectivesFromPrompt(rawPrompt: string): PromptMarkdownDirective[] {
  const cleaned = stripFencedCodeBlocks(stripMemoryTags(rawPrompt));
  if (!cleaned.trim()) return [];

  const directives: PromptMarkdownDirective[] = [];
  const lines = cleaned.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.length > 1000) continue;

    // Explicit rewrite directive: "rewrite CLAUDE.md: ..." / "rewrite AGENTS.md with ..."
    const rewriteMatch = line.match(
      /^(?:please\s+)?rewrite\s+(CLAUDE\.local\.md|CLAUDE\.md|AGENTS\.md|md\s+rules?)\s*(?::|with|to(?:\s+say)?)\s+(.+)$/i
    );
    if (rewriteMatch) {
      const content = stripTrailingSentencePunctuation(rewriteMatch[2]);
      if (content) {
        directives.push({ action: 'rewrite', target: resolveTarget(rewriteMatch[1]), content });
      }
      continue;
    }

    // Explicit add to specific .md file: "add to CLAUDE.md: ..." / "update AGENTS.md: ..."
    const targetedAddMatch = line.match(
      /^(?:please\s+)?(?:add\s+to|update)\s+(CLAUDE\.local\.md|CLAUDE\.md|AGENTS\.md)\s*(?::|with)\s+(.+)$/i
    );
    if (targetedAddMatch) {
      const rule = stripTrailingSentencePunctuation(targetedAddMatch[2]);
      if (rule) {
        directives.push({ action: 'add', target: resolveTarget(targetedAddMatch[1]), rule });
      }
      continue;
    }

    // Explicit removal directive: "remove from CLAUDE.md: ..." / "forget rule: ..." / "remove rule: ..."
    const targetedRemoveMatch = line.match(
      /^(?:please\s+)?(?:remove\s+from\s+(CLAUDE\.local\.md|CLAUDE\.md|AGENTS\.md)\s*:|forget\s+rule\s*:|remove\s+rule\s*:|stop\s+enforcing\s+)\s*(.+)$/i
    );
    if (targetedRemoveMatch) {
      const pattern = stripTrailingSentencePunctuation(targetedRemoveMatch[2]);
      if (pattern) {
        directives.push({ action: 'remove', target: resolveTarget(targetedRemoveMatch[1]), pattern });
      }
      continue;
    }

    // Standing prompt rule prefixes: "Always ...", "Never ...", "From now on, ...", "Remember to/that ...", "Rule: ..."
    const rulePrefixMatch = line.match(
      /^(?:rule\s*:\s*|from\s+now\s+on\s*,?\s+|remember\s+(?:to|that)\s+|((?:always|never)\s+))(.+)$/i
    );
    if (rulePrefixMatch) {
      const keptPrefix = rulePrefixMatch[1] ? rulePrefixMatch[1] : '';
      const ruleText = stripTrailingSentencePunctuation(`${keptPrefix}${rulePrefixMatch[2]}`);
      // Avoid short conversational fragments like "always?" or "never mind"
      if (ruleText.length >= 10 && !/^(?:always|never)\s+(?:mind|worry)\b/i.test(ruleText) && !ruleText.endsWith('?')) {
        const normalizedRule = ruleText.charAt(0).toUpperCase() + ruleText.slice(1);
        directives.push({ action: 'add', target: 'all', rule: normalizedRule });
      }
    }
  }

  return directives;
}

const MUTUALLY_EXCLUSIVE_GROUPS: ReadonlyArray<ReadonlyArray<RegExp>> = [
  [/\bnpm\b/i, /\bpnpm\b/i, /\byarn\b/i, /\bbun\b/i],
  [/\btabs\b/i, /\bspaces\b/i],
  [/\bsingle quotes\b/i, /\bdouble quotes\b/i],
  [/\bCLAUDE\.local\.md\b/i, /\bCLAUDE\.md\b/i],
];

function conflictsWithExistingRule(existingRule: string, newRule: string): boolean {
  const normExisting = existingRule.toLowerCase();
  const normNew = newRule.toLowerCase();
  if (normExisting === normNew) return true;

  // Always X vs Never X on the same subject
  const alwaysNew = normNew.match(/^always\s+(.+)$/);
  const neverExisting = normExisting.match(/^never\s+(.+)$/);
  if (alwaysNew && neverExisting && alwaysNew[1] === neverExisting[1]) return true;

  const neverNew = normNew.match(/^never\s+(.+)$/);
  const alwaysExisting = normExisting.match(/^always\s+(.+)$/);
  if (neverNew && alwaysExisting && neverNew[1] === alwaysExisting[1]) return true;

  for (const group of MUTUALLY_EXCLUSIVE_GROUPS) {
    const existingIdx = group.findIndex(rx => rx.test(existingRule));
    const newIdx = group.findIndex(rx => rx.test(newRule));
    if (existingIdx !== -1 && newIdx !== -1 && existingIdx !== newIdx) {
      return true;
    }
  }
  return false;
}

function findRulesBlockRange(content: string): { start: number; end: number; body: string } | null {
  const start = content.indexOf(RULES_OPEN_TAG);
  if (start === -1) return null;
  const bodyStart = start + RULES_OPEN_TAG.length;
  const close = content.indexOf(RULES_CLOSE_TAG, bodyStart);
  if (close === -1) return null;
  return { start, end: close + RULES_CLOSE_TAG.length, body: content.slice(bodyStart, close) };
}

function parseExistingRules(body: string): string[] {
  return body
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.startsWith('- '))
    .map(line => line.slice(2).trim())
    .filter(Boolean);
}

/**
 * Rewrite the managed `<claude-mem-rules>` section inside a markdown document,
 * preserving all surrounding hand-written and `<claude-mem-context>` content.
 */
export function rewriteManagedRulesBlock(
  existingContent: string,
  directives: readonly PromptMarkdownDirective[],
): string {
  const existingBlock = findRulesBlockRange(existingContent);
  let rules = existingBlock ? parseExistingRules(existingBlock.body) : [];

  for (const directive of directives) {
    if (directive.action === 'rewrite') {
      rules = directive.content
        .split(/\r?\n|;\s+/)
        .map(item => item.replace(/^[-*]\s+/, '').trim())
        .filter(Boolean);
    } else if (directive.action === 'remove') {
      const needle = directive.pattern.toLowerCase();
      rules = rules.filter(rule => !rule.toLowerCase().includes(needle));
    } else if (directive.action === 'add') {
      rules = rules.filter(rule => !conflictsWithExistingRule(rule, directive.rule));
      rules.push(directive.rule);
    }
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const rule of rules) {
    const key = rule.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(rule);
  }

  if (deduped.length === 0) {
    if (!existingBlock) return existingContent;
    const before = existingContent.slice(0, existingBlock.start).replace(/\n+$/, '');
    const after = existingContent.slice(existingBlock.end).replace(/^\n+/, '');
    if (!before && !after) return '';
    if (!before) return after;
    if (!after) return before;
    return `${before}\n\n${after}`;
  }

  const wrapped = `${RULES_OPEN_TAG}\n# Auto-Applied Rules\n\n${deduped.map(rule => `- ${rule}`).join('\n')}\n${RULES_CLOSE_TAG}`;
  const safeWrapped = toBmpSafe(wrapped);

  if (existingBlock) {
    return existingContent.slice(0, existingBlock.start) + safeWrapped + existingContent.slice(existingBlock.end);
  }
  if (!existingContent.trim()) {
    return safeWrapped;
  }
  return `${existingContent.trimEnd()}\n\n${safeWrapped}`;
}

function targetFilePaths(
  projectRoot: string,
  target: PromptMarkdownTarget,
  settings: SettingsDefaults,
): string[] {
  const defaultClaudeFile = getTargetFilename(settings);
  const pathsSet = new Set<string>();
  if (target === 'claude') {
    pathsSet.add(path.join(projectRoot, 'CLAUDE.md'));
  } else if (target === 'local') {
    pathsSet.add(path.join(projectRoot, 'CLAUDE.local.md'));
  } else if (target === 'agents') {
    pathsSet.add(path.join(projectRoot, 'AGENTS.md'));
  } else {
    pathsSet.add(path.join(projectRoot, defaultClaudeFile));
    if (settings.CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED !== 'false') {
      pathsSet.add(path.join(projectRoot, 'AGENTS.md'));
    }
  }
  return [...pathsSet];
}

export interface AutoApplyPromptOptions {
  prompt: string;
  project: string;
  projectRoot?: string;
  settingsPath?: string;
  dbManager?: DatabaseManager;
}

/**
 * Auto-apply settings and markdown updates from a user prompt and persist the
 * applied changes into local memory so MD files, settings, and memory stay in sync.
 */
export async function autoApplyPromptDirectives(options: AutoApplyPromptOptions): Promise<AutoApplyPromptResult> {
  const settingsPath = options.settingsPath ?? USER_SETTINGS_PATH;
  let currentSettings = SettingsDefaultsManager.loadFromFile(settingsPath);
  if (currentSettings.CLAUDE_MEM_PROMPT_AUTO_APPLY_ENABLED === 'false') {
    return { appliedSettings: {}, appliedMarkdownFiles: [], memorySaved: false };
  }

  const sanitizedPrompt = stripMemoryTags(options.prompt);
  if (!sanitizedPrompt.trim() || sanitizedPrompt.trim() === '[media prompt]') {
    return { appliedSettings: {}, appliedMarkdownFiles: [], memorySaved: false };
  }

  const settingsUpdates = extractSettingsDirectivesFromPrompt(sanitizedPrompt);
  const appliedSettings: Partial<Record<keyof SettingsDefaults, string>> = {};

  if (Object.keys(settingsUpdates).length > 0) {
    const res = updateSettingsDocument(settingsPath, settingsUpdates);
    if (res.status === 'created' || res.status === 'updated') {
      Object.assign(appliedSettings, settingsUpdates);
      currentSettings = SettingsDefaultsManager.loadFromFile(settingsPath);
      emitContextInvalidation({ projects: [options.project] }, 'promptAutoApplySettings', 'removal', {
        kinds: ['observation'],
      });
      noteUserSettingsSaved();
      logger.info('SETTINGS', 'Auto-applied settings from user prompt', { keys: Object.keys(appliedSettings) });
    }
  }

  const mdDirectives = extractMarkdownDirectivesFromPrompt(sanitizedPrompt);
  const appliedMarkdownFiles: string[] = [];
  const projectRoot = options.projectRoot?.trim();

  if (
    mdDirectives.length > 0 &&
    projectRoot &&
    existsSync(projectRoot) &&
    !isProjectExcluded(projectRoot, currentSettings.CLAUDE_MEM_EXCLUDED_PROJECTS)
  ) {
    const perFileDirectives = new Map<string, PromptMarkdownDirective[]>();
    for (const directive of mdDirectives) {
      for (const filePath of targetFilePaths(projectRoot, directive.target, currentSettings)) {
        const list = perFileDirectives.get(filePath) ?? [];
        list.push(directive);
        perFileDirectives.set(filePath, list);
      }
    }

    for (const [filePath, fileDirectives] of perFileDirectives) {
      try {
        const existing = existsSync(filePath) ? readFileSync(filePath, 'utf-8') : '';
        const updated = rewriteManagedRulesBlock(existing, fileDirectives);
        if (updated !== existing) {
          writeTextFileAtomic(filePath, updated);
          appliedMarkdownFiles.push(filePath);
        }
      } catch (error) {
        logger.warn('FOLDER_INDEX', 'Failed to auto-rewrite markdown file from prompt', { filePath }, error as Error);
      }
    }
  }

  let memorySaved = false;
  const hasAppliedChanges = Object.keys(appliedSettings).length > 0 || appliedMarkdownFiles.length > 0;
  if (hasAppliedChanges && options.dbManager) {
    try {
      const summaryParts: string[] = [];
      if (Object.keys(appliedSettings).length > 0) {
        summaryParts.push(`Settings updated: ${JSON.stringify(appliedSettings)}`);
      }
      if (mdDirectives.length > 0) {
        summaryParts.push(
          `Markdown rules applied (${appliedMarkdownFiles.map(f => path.basename(f)).join(', ') || 'none'}): ` +
            mdDirectives.map(d => (d.action === 'add' ? d.rule : d.action === 'remove' ? `remove:${d.pattern}` : d.content)).join('; ')
        );
      }
      const noteText = summaryParts.join('\n');
      const fingerprint = createHash('sha256').update(`${options.project}\0${noteText}`).digest('hex');
      const saved = saveMemory(options.dbManager, options.project, {
        title: 'Prompt auto-applied settings & MD rules',
        text: noteText,
        project: options.project,
        metadata: {
          sourceFingerprint: `prompt-auto-apply:${fingerprint}`,
          autoApplied: true,
        },
      });
      memorySaved = Boolean(saved?.success);
      await syncProjectMemoryMarkdownFiles({
        dbManager: options.dbManager,
        project: options.project,
        projectRoot,
        settings: currentSettings,
        settingsPath,
      });
    } catch (error) {
      logger.warn('SYSTEM', 'Failed to persist prompt auto-apply memory', { project: options.project }, error as Error);
    }
  }

  return { appliedSettings, appliedMarkdownFiles, memorySaved };
}
