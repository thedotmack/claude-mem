// SPDX-License-Identifier: Apache-2.0
/**
 * One model call for the top-of-mind question, on the user's own provider and
 * model setting, bounded by the time the prompt hook has left. No pinned model
 * ids: the API providers use their configured model, and Claude uses the
 * CLAUDE_MEM_MODEL tier alias. A provider with no cheap one-shot path answers
 * null, so the prompt is never held for it.
 */
import { query } from '@anthropic-ai/claude-agent-sdk';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { buildIsolatedEnvWithFreshOAuth } from '../../shared/EnvManager.js';
import { findClaudeExecutable } from '../../shared/find-claude-executable.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { buildHardenedSdkOptions } from '../../sdk/hardened-options.js';
import { resolveTierAlias } from '../worker/model-aliases.js';
import { askApiTarget, resolveApiTarget } from '../agent-runner/api-agent.js';
import { logger } from '../../utils/logger.js';
import { TOP_OF_MIND_ANSWER_SCHEMA, TOP_OF_MIND_SYSTEM_PROMPT } from './ask.js';

/** The answer is a few ids and numbers; this leaves room for twenty. */
const MAX_OUTPUT_TOKENS = 600;

/** The providers that answer over chat completions with the user's own key and model. */
const API_PROVIDERS = new Set(['openrouter', 'cmem', 'openai-compatible']);

export type TopOfMindAsk = (question: string, budgetMs: number) => Promise<string | null>;

/**
 * The provider the settings name: 'api' (OpenRouter, the cmem.ai gateway or an
 * OpenAI-compatible endpoint), 'claude' (the Agent SDK), or null for a provider
 * with no one-shot path (Gemini, Codex), which then shows nothing.
 */
export function topOfMindProviderPath(provider: string | undefined): 'api' | 'claude' | null {
  const name = String(provider ?? '').trim() || 'claude';
  if (API_PROVIDERS.has(name)) return 'api';
  if (name === 'claude') return 'claude';
  return null;
}

/** Ask with the user's provider; null when it has no answer inside the budget or no one-shot path. */
export const askTopOfMindModel: TopOfMindAsk = async (question, budgetMs) => {
  if (budgetMs <= 0) return null;
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  const path = topOfMindProviderPath(settings.CLAUDE_MEM_PROVIDER);
  if (path === 'api') {
    const { target, reason } = resolveApiTarget(USER_SETTINGS_PATH);
    if (!target) {
      logger.debug('WORKER', 'top of mind: no API target', { reason });
      return null;
    }
    return askApiTarget(target, question, {
      systemPrompt: TOP_OF_MIND_SYSTEM_PROMPT,
      answerSchema: TOP_OF_MIND_ANSWER_SCHEMA,
      limits: { timeoutMs: budgetMs, maxOutputTokens: MAX_OUTPUT_TOKENS },
    });
  }
  if (path === 'claude') return askClaudeOneShot(question, budgetMs, resolveTierAlias(settings.CLAUDE_MEM_MODEL, settings));
  return null;
};

/**
 * One locked-down Agent SDK turn: no tools, no settings or MCP inheritance,
 * no saved session, the top-of-mind system text, and the user's model. The
 * child is stopped when the budget runs out, and the answer is then null.
 */
export async function askClaudeOneShot(question: string, budgetMs: number, model: string): Promise<string | null> {
  const deadlineAt = Date.now() + budgetMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  try {
    const claudePath = await findClaudeExecutable('WORKER');
    const env = sanitizeEnv(await buildIsolatedEnvWithFreshOAuth());
    if (controller.signal.aborted || Date.now() >= deadlineAt) return null;
    let answer = '';
    let succeeded = false;
    const stream = query({
      prompt: question,
      options: {
        ...buildHardenedSdkOptions({
          source: 'TopOfMind',
          model,
          env,
          pathToClaudeCodeExecutable: claudePath,
          abortController: controller,
          systemPrompt: TOP_OF_MIND_SYSTEM_PROMPT,
        }),
        maxTurns: 1,
        persistSession: false,
      },
    });
    for await (const message of stream) {
      if (message.type === 'assistant') {
        const content = (message as any).message?.content;
        answer += Array.isArray(content)
          ? content.filter((block: any) => block?.type === 'text').map((block: any) => block.text).join('')
          : typeof content === 'string' ? content : '';
      }
      if (message.type === 'result') {
        succeeded = message.is_error !== true && message.subtype === 'success';
        break;
      }
    }
    return succeeded && answer.trim() ? answer : null;
  } catch (error) {
    if (!controller.signal.aborted) {
      logger.debug('WORKER', 'top of mind: Claude one-shot failed', { error: error instanceof Error ? error.message : String(error) });
    }
    return null;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
