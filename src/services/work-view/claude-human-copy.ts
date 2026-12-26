import { createHash } from 'node:crypto';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { buildHardenedSdkOptions, resolveObserverThinkingOption } from '../../sdk/hardened-options.js';
import { buildIsolatedEnvWithFreshOAuth } from '../../shared/EnvManager.js';
import { findClaudeExecutable } from '../../shared/find-claude-executable.js';
import { claudeCloudBackendOf } from '../../shared/observed-billing.js';
import { isQuotaCooldownHolding } from '../../shared/quota-cooldown.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import type { ClaudeEffort } from '../../ui/provider-options.js';
import { HUMAN_COPY_SYSTEM_PROMPT, parseHumanCopyAnswer } from './human-copy-worker.mjs';

// Keep only a digest in memory. Re-signing in can replace the keychain entry
// without changing the profile path or ever removing the credentials file.
function loginError(rejectedId?: string) {
  return Object.assign(new Error('My Work requires a Claude Code login.'), {
    status: 401,
    loginChanged: async () => {
      try { return (await subscriptionLogin()).loginId !== rejectedId; }
      catch { return false; }
    },
  });
}

/** Only the worker's Claude Code login may pay for this opt-in provider. */
async function subscriptionLogin(): Promise<{ env: NodeJS.ProcessEnv; loginId: string }> {
  let missingLogin = false;
  let cliRefreshExpiresAt: number | undefined;
  const env = await buildIsolatedEnvWithFreshOAuth(true, {
    standIn: 'subscription',
    onUnusableLogin: () => { missingLogin = true; },
    onCliRefresh: expiresAt => { cliRefreshExpiresAt = expiresAt; },
  });
  // The observer can keep an explicit key if OAuth is missing, or honor a gateway.
  // Neither is consent to send a card to that endpoint.
  if (missingLogin || env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_BASE_URL || claudeCloudBackendOf(env)) {
    throw loginError();
  }
  // With no injected token, Claude Code refreshes the stored login itself. Its
  // expiry changes on every sign-in and refresh, and normally not when the login lapses.
  const login = env.CLAUDE_CODE_OAUTH_TOKEN || `cli-refresh:${cliRefreshExpiresAt}`;
  return { env: sanitizeEnv(env), loginId: createHash('sha256').update(login).digest('hex') };
}

export function claudeHumanCopyProvider(model: string, configuredEffort?: ClaudeEffort) {
  // These releases reject disabled thinking. Without a configured effort, do not
  // send one to older models that reject it (#2357). See platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration.
  const adaptiveOnly = /^claude-(?:opus|sonnet)-5-[56](?:-\d{8})?(?:\[1m\])?$/i.test(model);
  const effort = configuredEffort ?? (adaptiveOnly ? 'low' : undefined);
  return async (input: unknown) => {
    if (isQuotaCooldownHolding('claude')) {
      throw Object.assign(new Error('Claude Code quota is on hold.'), { status: 429 });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
      const pathToClaudeCodeExecutable = await findClaudeExecutable('WORKER');
      const { env, loginId } = await subscriptionLogin();
      controller.signal.throwIfAborted();
      const stream = query({
        prompt: JSON.stringify(input),
        options: {
          ...buildHardenedSdkOptions({
            source: 'MyWork', model, env, pathToClaudeCodeExecutable, abortController: controller,
            systemPrompt: HUMAN_COPY_SYSTEM_PROMPT,
            thinking: resolveObserverThinkingOption(adaptiveOnly ? 'adaptive' : 'disabled'),
            effort,
          }),
          maxTurns: 1,
          persistSession: false,
        },
      });

      let servedModel = model;
      let status: number | undefined;
      for await (const message of stream) {
        controller.signal.throwIfAborted();
        if (message.type === 'assistant') {
          servedModel = message.message.model || model;
          // Match the worker's retry policy without passing through CLI diagnostics.
          if (message.error === 'authentication_failed') status = 401;
          if (message.error === 'model_not_found') status = 404;
          if (message.error === 'rate_limit') status = 429;
        }
        // Assistant text can precede an error. Only publish a successful terminal result.
        if (message.type !== 'result') continue;
        if (message.subtype !== 'success' || message.is_error) break;
        const fenced = message.result.match(/^\s*```(?:json)?\s*\n([\s\S]*?)\n```\s*$/i);
        const answer = parseHumanCopyAnswer(fenced?.[1] ?? message.result, message.stop_reason);
        return { ...answer, model: servedModel, usage: message.usage };
      }
      if (status === 401) throw loginError(loginId);
      throw Object.assign(new Error('Claude Code could not summarize this card.'), { status });
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  };
}
