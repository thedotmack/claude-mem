// SPDX-License-Identifier: Apache-2.0

import { stripLeadingThinkBlock } from '../../../shared/assistant-text.js';
import { resolveOpenRouterChatCompletionsUrl, isOpenRouterApiUrl } from '../../../shared/openrouter-base-url.js';
import { openRouterAttributionHeaders, OPENROUTER_APP_URL, OPENROUTER_APP_TITLE } from '../../../shared/openrouter-attribution.js';
import { withOpenRouterExtraBody } from '../../../shared/openrouter-extra-body.js';
import { isCmemGatewayUrl } from '../../../shared/cmem-gateway.js';
import { SettingsDefaultsManager } from '../../../shared/SettingsDefaultsManager.js';
import {
  postAndReadChatCompletion,
  runChatCompletionsGeneration,
} from './shared/chat-completions-observation-provider.js';
import { ServerClassifiedProviderError } from './shared/error-classification.js';
import type {
  ServerGenerationContext,
  ServerGenerationProvider,
  ServerGenerationResult,
} from './shared/types.js';

export interface OpenRouterObservationProviderOptions {
  apiKey: string;
  model?: string;
  /**
   * Optional OpenAI-compatible base URL (#2382/#2590/#2622/#2393). When set,
   * requests POST to `<baseUrl>/chat/completions` (or verbatim if it already
   * ends in `/chat/completions`). When unset, the default OpenRouter endpoint
   * is used — behavior unchanged. Examples: https://api.deepseek.com (DeepSeek),
   * http://localhost:1234/v1 (LM Studio), a custom gateway base.
   */
  baseUrl?: string;
  maxOutputTokens?: number;
  siteUrl?: string;
  appName?: string;
  /**
   * CLAUDE_MEM_OPENROUTER_EXTRA_BODY, parsed: provider-specific request fields
   * merged into every request, under the worker's rules (protected fields
   * stay, never sent to the cmem gateway).
   */
  extraBody?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}

export class OpenRouterObservationProvider implements ServerGenerationProvider {
  readonly providerLabel = 'openrouter' as const;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly apiUrl: string;
  private readonly maxOutputTokens: number;
  private readonly siteUrl: string;
  private readonly appName: string;
  private readonly extraBody: Record<string, unknown> | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenRouterObservationProviderOptions) {
    if (!options.apiKey) {
      throw new ServerClassifiedProviderError('OpenRouter API key not configured', {
        kind: 'auth_invalid',
        cause: new Error('apiKey is required'),
      });
    }
    this.apiKey = options.apiKey;
    // Model is passed verbatim so arbitrary OpenAI-compatible ids work. #2393.
    // Without one, use the worker's OpenRouter default: the old hard-coded
    // 'anthropic/claude-3.5-sonnet' left OpenRouter's catalog, so every
    // unconfigured server-runtime request was rejected.
    this.model = options.model ?? SettingsDefaultsManager.getAllDefaults().CLAUDE_MEM_OPENROUTER_MODEL;
    this.apiUrl = resolveOpenRouterChatCompletionsUrl(options.baseUrl);
    this.maxOutputTokens = options.maxOutputTokens ?? 4096;
    this.siteUrl = options.siteUrl ?? OPENROUTER_APP_URL;
    this.appName = options.appName ?? OPENROUTER_APP_TITLE;
    this.extraBody = options.extraBody;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generate(
    context: ServerGenerationContext,
    signal?: AbortSignal,
  ): Promise<ServerGenerationResult> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      ...openRouterAttributionHeaders(this.siteUrl, this.appName),
      'Content-Type': 'application/json',
    };

    return runChatCompletionsGeneration({
      context,
      providerLabel: this.providerLabel,
      errorLabel: 'OpenRouter',
      model: this.model,
      normalizeText: stripLeadingThinkBlock,
      buildBody: (prompt, forceReasoningOff) => this.buildChatBody(prompt, forceReasoningOff),
      postAndRead: (_prompt, _forceReasoningOff, body, abortSignal) =>
        postAndReadChatCompletion({
          fetchImpl: this.fetchImpl,
          apiUrl: this.apiUrl,
          headers,
          body,
          maxOutputTokens: this.maxOutputTokens,
          errorLabel: 'OpenRouter',
          logProvider: this.providerLabel,
          signal: abortSignal,
        }),
      signal,
    });
  }

  private buildChatBody(prompt: string, forceReasoningOff: boolean): Record<string, unknown> {
    const reachesOpenRouter = isOpenRouterApiUrl(this.apiUrl) || isCmemGatewayUrl(this.apiUrl);
    return withOpenRouterExtraBody({
      model: this.model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.3,
      // Ask for one JSON body, as the worker does (#3668). A gateway that
      // streams by default answers with text/event-stream, which
      // response.json() cannot read, and `stream` is protected from the extra
      // body. The cmem gateway never streams unasked; its requests stay as
      // they are. Reasoning off wherever the body reaches OpenRouter, and on
      // the one-shot retry for a custom gateway.
      ...(reachesOpenRouter || forceReasoningOff ? { reasoning: { enabled: false } } : {}),
      ...(isCmemGatewayUrl(this.apiUrl) ? {} : { stream: false }),
    }, this.extraBody, this.apiUrl, forceReasoningOff);
  }
}
