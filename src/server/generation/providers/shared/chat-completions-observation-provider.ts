// SPDX-License-Identifier: Apache-2.0

import { assistantText } from '../../../../shared/assistant-text.js';
import { readCappedErrorBody } from '../../../../shared/capped-error-body.js';
import { fetchWithOpenRouterTokenCompatibility } from '../../../../shared/openrouter-token-compatibility.js';
import { endpointRejectsTemperature, isTemperatureRejection, rememberEndpointRejectsTemperature } from '../../../../shared/temperature-compatibility.js';
import {
  billedTokensAcrossRetry,
  isLengthTruncatedEmptyReply,
  reasoningBudgetGiveUpMessage,
  reasoningBudgetRetryMessage,
  requestDisablesReasoning,
} from '../../../../services/worker/reasoning-budget.js';
import { logger } from '../../../../utils/logger.js';
import {
  ServerClassifiedProviderError,
  SERVER_MAX_PAID_SENDS_PER_JOB,
  classifyHttpProviderError,
  errorEnvelopeStatus,
} from './error-classification.js';
import { buildServerGenerationPrompt } from './prompt-builder.js';
import type {
  ServerGenerationContext,
  ServerGenerationProviderLabel,
  ServerGenerationResult,
} from './types.js';

export interface ChatCompletionsServerResponse {
  choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>;
  usage?: { total_tokens?: number; prompt_tokens?: number; completion_tokens?: number };
  error?: { code?: string | number; message?: string };
}

export interface PostAndReadChatCompletionOptions {
  fetchImpl: typeof fetch;
  apiUrl: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  maxOutputTokens: number;
  errorLabel: string;
  logProvider: string;
  signal?: AbortSignal;
  onErrorText?: (status: number, bodyText: string) => void;
}

function stripTemperature(body: Record<string, unknown>): Record<string, unknown> {
  const { temperature: _omitted, ...rest } = body;
  return rest;
}

export async function postAndReadChatCompletion(
  options: PostAndReadChatCompletionOptions,
): Promise<ChatCompletionsServerResponse> {
  const {
    fetchImpl,
    apiUrl,
    headers,
    body,
    maxOutputTokens,
    errorLabel,
    logProvider,
    signal,
    onErrorText,
  } = options;

  const model = typeof body.model === 'string' ? body.model : undefined;
  // A fixed-temperature endpoint already rejected this pair earlier in the
  // process: omit the field up front instead of paying an extra 400 round-trip.
  const effectiveBody = body.temperature !== undefined && model && endpointRejectsTemperature(apiUrl, model)
    ? stripTemperature(body)
    : body;

  let response: Response;
  try {
    response = await fetchWithOpenRouterTokenCompatibility(fetchImpl, apiUrl, {
      method: 'POST',
      headers,
      signal,
    }, effectiveBody, maxOutputTokens);
  } catch (networkError) {
    const err = networkError instanceof Error ? networkError : new Error(String(networkError));
    throw classifyHttpProviderError({
      cause: err,
      providerLabel: errorLabel,
    });
  }

  if (!response.ok) {
    const bodyText = await safeReadBody(response, errorLabel, logProvider);
    if (response.status === 400 && effectiveBody.temperature !== undefined && isTemperatureRejection(bodyText)) {
      if (model) {
        if (rememberEndpointRejectsTemperature(apiUrl, model)) {
          logger.warn('SDK', `${errorLabel} rejected temperature; resending without it`, { url: apiUrl, model });
        }
      } else {
        logger.warn('SDK', `${errorLabel} rejected temperature; resending without it`, { url: apiUrl });
      }
      return postAndReadChatCompletion({ ...options, body: stripTemperature(effectiveBody) });
    }
    onErrorText?.(response.status, bodyText);
    throw classifyHttpProviderError({
      status: response.status,
      bodyText,
      headers: response.headers,
      cause: new Error(`${errorLabel} API error: ${response.status} - ${bodyText}`),
      providerLabel: errorLabel,
    });
  }

  let data: ChatCompletionsServerResponse;
  try {
    data = (await response.json()) as ChatCompletionsServerResponse;
  } catch (parseError) {
    const err = parseError instanceof Error ? parseError : new Error(String(parseError));
    throw new ServerClassifiedProviderError(`${errorLabel} returned invalid JSON`, {
      kind: 'parse_error',
      cause: err,
    });
  }

  if (data.error) {
    const bodyText = `${data.error.code ?? ''} ${data.error.message ?? ''}`;
    onErrorText?.(response.status, bodyText);
    throw classifyHttpProviderError({
      status: errorEnvelopeStatus(response.status, data.error.code, bodyText),
      bodyText,
      headers: response.headers,
      cause: new Error(`${errorLabel} API error: ${data.error.code} - ${data.error.message}`),
      providerLabel: errorLabel,
    });
  }

  return data;
}

export interface RunChatCompletionsGenerationOptions {
  context: ServerGenerationContext;
  providerLabel: ServerGenerationProviderLabel;
  errorLabel: string;
  model: string;
  buildBody: (prompt: string, forceReasoningOff: boolean) => Record<string, unknown>;
  postAndRead: (
    prompt: string,
    forceReasoningOff: boolean,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<ChatCompletionsServerResponse>;
  canForceReasoningOff?: boolean;
  normalizeText?: (text: string) => string;
  signal?: AbortSignal;
}

export async function runChatCompletionsGeneration(
  options: RunChatCompletionsGenerationOptions,
): Promise<ServerGenerationResult> {
  const {
    context,
    providerLabel,
    errorLabel,
    model,
    buildBody,
    postAndRead,
    canForceReasoningOff = true,
    normalizeText,
    signal,
  } = options;

  const { prompt, skippedAll, noEvents } = buildServerGenerationPrompt(context);
  // Nothing was loaded, so there is nothing to summarise and no question to
  // ask a model. Answering it anyway bought `<skip_summary />` and recorded
  // the result as an ordinary completion; the reason below names it instead.
  if (noEvents) {
    return {
      rawText: '<skip_summary reason="no_events_loaded" />',
      providerLabel,
      modelId: model,
    };
  }
  if (skippedAll) {
    return {
      rawText: '<skip_summary reason="all_events_private" />',
      providerLabel,
      modelId: model,
    };
  }

  const extractText = (response: ChatCompletionsServerResponse): string => {
    const raw = assistantText(response.choices?.[0]?.message?.content, '').trim();
    return normalizeText ? normalizeText(raw).trim() : raw;
  };

  const firstBody = buildBody(prompt, false);
  const disabledOnSend = requestDisablesReasoning(firstBody);
  let data = await postAndRead(prompt, false, firstBody, signal);
  let rawText = extractText(data);
  let finishReason = typeof data.choices?.[0]?.finish_reason === 'string' ? data.choices[0].finish_reason : undefined;

  // An empty finish_reason=length reply spent the output budget on reasoning.
  // One retry with reasoning forced off when the endpoint allows it and the
  // job paid-send allowance has not been exhausted.
  if (isLengthTruncatedEmptyReply(rawText, finishReason)) {
    const allowRetry = !disabledOnSend && canForceReasoningOff;
    if (allowRetry && context.job.attempts >= SERVER_MAX_PAID_SENDS_PER_JOB) {
      logger.error('SDK', `${errorLabel} reply was empty; skipping the reasoning correction because the job paid-send allowance is exhausted`, {
        provider: providerLabel,
        model,
        attempt: context.job.attempts,
        maxPaidSends: SERVER_MAX_PAID_SENDS_PER_JOB,
      });
    } else if (allowRetry) {
      const firstUsage = data.usage;
      logger.error('SDK', reasoningBudgetRetryMessage(errorLabel), { provider: providerLabel, model, finishReason });
      try {
        data = await postAndRead(prompt, true, buildBody(prompt, true), signal);
        const billed = billedTokensAcrossRetry(firstUsage, data.usage);
        if (billed !== undefined) data = { ...data, usage: { ...data.usage, total_tokens: billed } };
        rawText = extractText(data);
        finishReason = typeof data.choices?.[0]?.finish_reason === 'string' ? data.choices[0].finish_reason : undefined;
        if (isLengthTruncatedEmptyReply(rawText, finishReason)) {
          logger.error('SDK', reasoningBudgetGiveUpMessage(errorLabel, finishReason), { provider: providerLabel, model });
        }
      } catch (error) {
        logger.error('SDK', reasoningBudgetGiveUpMessage(errorLabel, finishReason), {
          provider: providerLabel,
          model,
        }, error instanceof Error ? error : new Error(String(error)));
      }
    } else {
      logger.error('SDK', reasoningBudgetGiveUpMessage(errorLabel, finishReason), { provider: providerLabel, model });
    }
  }

  if (!rawText) {
    logger.warn('SDK', `${errorLabel} returned empty content`, {
      provider: providerLabel,
      model,
      finishReason,
    });
  }

  // Compatible endpoints can report only the prompt/completion split. Use
  // the same accounting as the correction path even when no retry occurred.
  const tokensUsed = billedTokensAcrossRetry(data.usage, undefined);

  return {
    rawText,
    ...(tokensUsed !== undefined ? { tokensUsed } : {}),
    providerLabel,
    modelId: model,
  };
}

async function safeReadBody(response: Response, errorLabel: string, logProvider: string): Promise<string> {
  try {
    return await readCappedErrorBody(response);
  } catch (readError) {
    const err = readError instanceof Error ? readError : new Error(String(readError));
    logger.warn('SDK', `Failed to read ${errorLabel} error response body`, { provider: logProvider }, err);
    return '';
  }
}
