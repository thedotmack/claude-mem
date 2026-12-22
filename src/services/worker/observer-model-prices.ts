import type { ObserverCallUsage } from '../../shared/observer-usage-types.js';
import type { SelectableProvider } from '../../ui/provider-options.js';

type ModelTokenRates = {
  input: number;
  cacheCreation5m: number | null;
  cacheCreation1h: number | null;
  cacheRead: number | null;
  output: number;
};

export type ModelTokenPrice = ModelTokenRates & {
  longPrompt?: { thresholdTokens: number; rates: ModelTokenRates };
};

const HAIKU_45 = { input: 1, cacheCreation5m: 1.25, cacheCreation1h: 2, cacheRead: 0.10, output: 5 };
const GEMINI_FLASH_STANDARD = { input: 1.50, cacheCreation5m: null, cacheCreation1h: null, cacheRead: 0.15, output: 7.50 };
const GEMINI_FLASH_INTRO = { input: 0.75, cacheCreation5m: null, cacheCreation1h: null, cacheRead: 0.075, output: 3.75 };
const GEMINI_FLASH_STANDARD_RATE_START_MS = Date.UTC(2027, 0, 1);

// Standard text prices in USD per million tokens, checked 2026-12-06.
// Match served model IDs exactly. The Haiku 4.5 alias pins the same snapshot.
// https://platform.claude.com/docs/en/about-claude/pricing#model-pricing
// https://platform.claude.com/docs/en/about-claude/pricing#long-context-pricing
// https://ai.google.dev/gemini-api/docs/pricing
export const OBSERVER_MODEL_PRICES: Readonly<Partial<Record<SelectableProvider, Readonly<Record<string, ModelTokenPrice>>>>> = {
  claude: {
    'claude-haiku-5-5': {
      input: 0.10, cacheCreation5m: 0.125, cacheCreation1h: 0.20, cacheRead: 0.01, output: 0.50,
      longPrompt: {
        thresholdTokens: 100_000,
        rates: { input: 0.50, cacheCreation5m: 0.625, cacheCreation1h: 1, cacheRead: 0.05, output: 2.50 },
      },
    },
    'claude-haiku-4-5-20251001': HAIKU_45,
    'claude-haiku-4-5': HAIKU_45,
    'claude-sonnet-5-5': { input: 2, cacheCreation5m: 2.50, cacheCreation1h: 4, cacheRead: 0.10, output: 10 },
    'claude-sonnet-5': { input: 2, cacheCreation5m: 2.50, cacheCreation1h: 4, cacheRead: 0.20, output: 10 },
    'claude-sonnet-4-6': { input: 3, cacheCreation5m: 3.75, cacheCreation1h: 6, cacheRead: 0.30, output: 15 },
    'claude-opus-5-5': { input: 4, cacheCreation5m: 5, cacheCreation1h: 8, cacheRead: 0.20, output: 20 },
    'claude-opus-5': { input: 5, cacheCreation5m: 6.25, cacheCreation1h: 10, cacheRead: 0.50, output: 25 },
    'claude-opus-4-8': { input: 5, cacheCreation5m: 6.25, cacheCreation1h: 10, cacheRead: 0.50, output: 25 },
    'claude-opus-4-7': { input: 5, cacheCreation5m: 6.25, cacheCreation1h: 10, cacheRead: 0.50, output: 25 },
    'claude-opus-4-6': { input: 5, cacheCreation5m: 6.25, cacheCreation1h: 10, cacheRead: 0.50, output: 25 },
    'claude-opus-4-5-20251101': { input: 5, cacheCreation5m: 6.25, cacheCreation1h: 10, cacheRead: 0.50, output: 25 },
    'claude-fable-5-2': { input: 8, cacheCreation5m: 10, cacheCreation1h: 16, cacheRead: 0.20, output: 40 },
    'claude-fable-5-1': { input: 10, cacheCreation5m: 12.50, cacheCreation1h: 20, cacheRead: 0.25, output: 50 },
    'claude-fable-5': { input: 10, cacheCreation5m: 12.50, cacheCreation1h: 20, cacheRead: 1, output: 50 },
    'claude-mythos-5-2': { input: 8, cacheCreation5m: 10, cacheCreation1h: 16, cacheRead: 0.20, output: 40 },
    'claude-mythos-5-1': { input: 10, cacheCreation5m: 12.50, cacheCreation1h: 20, cacheRead: 0.25, output: 50 },
    'claude-mythos-5': { input: 10, cacheCreation5m: 12.50, cacheCreation1h: 20, cacheRead: 1, output: 50 },
  },
  gemini: {
    'gemini-3-flash-preview': { input: 0.50, cacheCreation5m: null, cacheCreation1h: null, cacheRead: 0.05, output: 3 },
    'gemini-3.1-flash-lite': { input: 0.25, cacheCreation5m: null, cacheCreation1h: null, cacheRead: 0.025, output: 1.50 },
    // Historical served ID. The Developer API now routes gemini-3.5-flash to 3.6.
    // https://ai.google.dev/gemini-api/docs/deprecations#gemini-3-models
    'gemini-3.5-flash-001': { input: 1.50, cacheCreation5m: null, cacheCreation1h: null, cacheRead: 0.15, output: 9 },
    'gemini-3.6-flash': GEMINI_FLASH_STANDARD,
    'gemini-3.8-flash': GEMINI_FLASH_STANDARD,
  },
};

function exactPrice(provider: SelectableProvider, model: string, endedAtMs: number): ModelTokenPrice | undefined {
  if (provider === 'gemini' && (model === 'gemini-3.6-flash' || model === 'gemini-3.8-flash') &&
      endedAtMs < GEMINI_FLASH_STANDARD_RATE_START_MS) {
    return GEMINI_FLASH_INTRO;
  }
  const models = OBSERVER_MODEL_PRICES[provider];
  return models && Object.hasOwn(models, model) ? models[model] : undefined;
}

export function estimateObserverCallUsd(
  row: Pick<ObserverCallUsage, 'provider' | 'model' | 'billing' | 'hasReportedUsage' | 'tokens' | 'callCount' | 'cacheCreation1hTokens' | 'endedAtMs'>,
): number | null {
  if (!row.hasReportedUsage || !row.model || row.billing === 'unknown') return null;
  const modelPrice = exactPrice(row.provider, row.model, row.endedAtMs);
  if (!modelPrice) return null;
  const { inputTokens, cacheCreationTokens, cacheReadTokens, outputTokens } = row.tokens;
  const promptTokens = inputTokens + cacheCreationTokens + cacheReadTokens;
  const longPrompt = modelPrice.longPrompt;
  let price: ModelTokenRates = modelPrice;
  if (longPrompt && promptTokens > longPrompt.thresholdTokens) {
    if ((row.callCount ?? 1) > 1) return null;
    price = longPrompt.rates;
  }

  if (cacheCreationTokens > 0 && row.cacheCreation1hTokens === undefined) return null;
  const cacheCreation1hTokens = row.cacheCreation1hTokens ?? 0;
  const cacheCreation5mTokens = cacheCreationTokens - cacheCreation1hTokens;
  if ((cacheCreation5mTokens > 0 && price.cacheCreation5m === null) ||
      (cacheCreation1hTokens > 0 && price.cacheCreation1h === null) ||
      (cacheReadTokens > 0 && price.cacheRead === null)) {
    return null;
  }
  return (
    price.input * inputTokens +
    (price.cacheCreation5m ?? 0) * cacheCreation5mTokens +
    (price.cacheCreation1h ?? 0) * cacheCreation1hTokens +
    (price.cacheRead ?? 0) * cacheReadTokens +
    price.output * outputTokens
  ) / 1_000_000;
}

export function estimateLegacyDiscoveryUsd(model: string, discoveryTokens: number, dayMs: number): number | null {
  const price = exactPrice('claude', model, dayMs) ?? exactPrice('gemini', model, dayMs);
  if (!price) return null;
  // Legacy daily totals lack request sizes, so approximate using base rates.
  return discoveryTokens * (price.input * 0.7 + price.output * 0.3) / 1_000_000;
}
