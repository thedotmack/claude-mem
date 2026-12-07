// SPDX-License-Identifier: Apache-2.0

import { stripLeadingThinkBlock } from '../../../shared/assistant-text.js';
import type { OpenAICompatReasoningOff } from '../../../shared/openai-compat-presets.js';
import { resolveOpenRouterChatCompletionsUrl } from '../../../shared/openrouter-base-url.js';
import { withOpenRouterExtraBody } from '../../../shared/openrouter-extra-body.js';
import {
  endpointRejectsReasoningField,
  isReasoningDisabledRejection,
  isUnknownReasoningParameter,
  openAICompatReasoningBody,
  rememberEndpointRejectsReasoningField,
  type CompatReasoningBody,
} from '../../../services/worker/reasoning-budget.js';
import type { OpenAICompatReasoningEffort } from '../../../ui/provider-options.js';
import { logger } from '../../../utils/logger.js';
import {
  postAndReadChatCompletion,
  runChatCompletionsGeneration,
  type ChatCompletionsServerResponse,
} from './shared/chat-completions-observation-provider.js';
import { ServerClassifiedProviderError } from './shared/error-classification.js';
import type {
  ServerGenerationContext,
  ServerGenerationProvider,
  ServerGenerationResult,
} from './shared/types.js';

export interface OpenAICompatObservationProviderOptions {
  apiKey?: string;
  baseUrl: string;
  model: string;
  maxOutputTokens?: number;
  extraBody?: Record<string, unknown>;
  sessionHeader?: string;
  reasoningOff?: OpenAICompatReasoningOff;
  reasoningMode?: 'off' | 'on';
  reasoningEffort?: OpenAICompatReasoningEffort;
  endpointLabel?: string;
  fetchImpl?: typeof fetch;
}

export class OpenAICompatObservationProvider implements ServerGenerationProvider {
  readonly providerLabel = 'openai-compatible' as const;
  private readonly apiKey: string | undefined;
  private readonly apiUrl: string;
  private readonly model: string;
  private readonly maxOutputTokens: number;
  private readonly extraBody: Record<string, unknown> | undefined;
  private readonly sessionHeader: string | undefined;
  private readonly reasoningOff: OpenAICompatReasoningOff | undefined;
  private readonly reasoningMode: 'off' | 'on';
  private readonly reasoningEffort: OpenAICompatReasoningEffort | undefined;
  private readonly endpointLabel: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAICompatObservationProviderOptions) {
    if (!options.baseUrl?.trim()) {
      throw new ServerClassifiedProviderError('OpenAI-compatible baseUrl not configured', {
        kind: 'auth_invalid',
        cause: new Error('baseUrl is required'),
      });
    }
    this.apiKey = options.apiKey?.trim() || undefined;
    this.apiUrl = resolveOpenRouterChatCompletionsUrl(options.baseUrl);
    this.model = options.model;
    this.maxOutputTokens = options.maxOutputTokens ?? 4096;
    this.extraBody = options.extraBody;
    this.sessionHeader = options.sessionHeader?.trim() || undefined;
    this.reasoningOff = options.reasoningOff;
    this.reasoningMode = options.reasoningMode ?? 'off';
    this.reasoningEffort = options.reasoningEffort;
    this.endpointLabel = options.endpointLabel?.trim() || 'OpenAI-compatible';
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generate(
    context: ServerGenerationContext,
    signal?: AbortSignal,
  ): Promise<ServerGenerationResult> {
    const sessionId = context.project.serverSessionId ?? context.job.id;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
      ...(this.sessionHeader && sessionId ? { [this.sessionHeader]: sessionId } : {}),
    };

    const reasoningOffBody = openAICompatReasoningBody(
      this.reasoningEffort ? 'effort-none' : this.reasoningOff,
    );

    return runChatCompletionsGeneration({
      context,
      providerLabel: this.providerLabel,
      errorLabel: this.endpointLabel,
      model: this.model,
      canForceReasoningOff: !endpointRejectsReasoningField(this.apiUrl, reasoningOffBody),
      normalizeText: stripLeadingThinkBlock,
      buildBody: (prompt, forceReasoningOff) => this.buildChatBody(prompt, forceReasoningOff, false),
      postAndRead: (prompt, forceReasoningOff, body, abortSignal) =>
        this.postWithReasoningCompatibility(headers, prompt, forceReasoningOff, body, abortSignal),
      signal,
    });
  }

  private resolveReasoningForSend(forceReasoningOff: boolean): CompatReasoningBody | undefined {
    if (forceReasoningOff) {
      return openAICompatReasoningBody(this.reasoningEffort ? 'effort-none' : this.reasoningOff);
    }
    if (this.reasoningEffort || this.reasoningMode === 'off') {
      const candidate = openAICompatReasoningBody(this.reasoningOff, this.reasoningEffort);
      return endpointRejectsReasoningField(this.apiUrl, candidate) ? undefined : candidate;
    }
    return undefined;
  }

  private buildChatBody(
    prompt: string,
    forceReasoningOff: boolean,
    omitReasoning: boolean,
  ): Record<string, unknown> {
    const reasoning = omitReasoning ? undefined : this.resolveReasoningForSend(forceReasoningOff);
    const stripExtraReasoning = Boolean(this.reasoningEffort) || forceReasoningOff || omitReasoning;
    const effectiveExtraBody = stripExtraReasoning && this.extraBody
      ? Object.fromEntries(
          Object.entries(this.extraBody).filter(([key]) => key !== 'reasoning' && key !== 'reasoning_effort'),
        )
      : this.extraBody;

    return withOpenRouterExtraBody({
      model: this.model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.3,
      stream: false,
      ...(reasoning ?? {}),
    }, effectiveExtraBody, this.apiUrl, false);
  }

  private async postWithReasoningCompatibility(
    headers: Record<string, string>,
    prompt: string,
    forceReasoningOff: boolean,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ChatCompletionsServerResponse> {
    const reasoning = this.resolveReasoningForSend(forceReasoningOff);
    let lastErrorStatus: number | undefined;
    let lastErrorBodyText = '';

    try {
      return await postAndReadChatCompletion({
        fetchImpl: this.fetchImpl,
        apiUrl: this.apiUrl,
        headers,
        body,
        maxOutputTokens: this.maxOutputTokens,
        errorLabel: this.endpointLabel,
        logProvider: this.providerLabel,
        signal,
        onErrorText: (status, bodyText) => {
          lastErrorStatus = status;
          lastErrorBodyText = bodyText;
        },
      });
    } catch (error) {
      if (
        !reasoning ||
        (lastErrorStatus !== 400 && lastErrorStatus !== 422) ||
        !(error instanceof ServerClassifiedProviderError) ||
        error.kind !== 'unrecoverable'
      ) {
        throw error;
      }

      if (isUnknownReasoningParameter(lastErrorBodyText)) {
        if (rememberEndpointRejectsReasoningField(this.apiUrl, reasoning)) {
          logger.warn('SDK', `${this.endpointLabel} rejected the reasoning field; resending without it`, {
            url: this.apiUrl,
          });
        }
        return postAndReadChatCompletion({
          fetchImpl: this.fetchImpl,
          apiUrl: this.apiUrl,
          headers,
          body: this.buildChatBody(prompt, forceReasoningOff, true),
          maxOutputTokens: this.maxOutputTokens,
          errorLabel: this.endpointLabel,
          logProvider: this.providerLabel,
          signal,
        });
      }

      // "Reasoning is mandatory for this endpoint and cannot be disabled":
      // resend without the field, and do not remember it against the URL (#5265).
      if (isReasoningDisabledRejection(lastErrorBodyText)) {
        return postAndReadChatCompletion({
          fetchImpl: this.fetchImpl,
          apiUrl: this.apiUrl,
          headers,
          body: this.buildChatBody(prompt, forceReasoningOff, true),
          maxOutputTokens: this.maxOutputTokens,
          errorLabel: this.endpointLabel,
          logProvider: this.providerLabel,
          signal,
        });
      }

      throw error;
    }
  }
}
