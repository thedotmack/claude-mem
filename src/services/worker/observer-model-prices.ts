import type { ObserverCallUsage } from '../../shared/observer-usage-types.js';
import type { SelectableProvider } from '../../ui/provider-options.js';

export type ModelTokenPrice = {
  input: number;
  cacheCreation: number | null;
  cacheRead: number | null;
  output: number;
};

const HAIKU_45 = { input: 1, cacheCreation: 1.25, cacheRead: 0.10, output: 5 };
const GEMINI_36_FLASH_INTRO = { input: 0.75, cacheCreation: null, cacheRead: 0.075, output: 3.75 };
export const GEMINI_36_STANDARD_RATE_START_MS = Date.UTC(2027, 0, 1);

// Standard text prices in USD per million tokens. Cache creation lists the
// 5-minute rate. Keep exact model IDs so moving aliases stay unpriced.
// https://platform.claude.com/docs/en/about-claude/pricing
// https://ai.google.dev/gemini-api/docs/pricing
export const OBSERVER_MODEL_PRICES: Readonly<Partial<Record<SelectableProvider, Readonly<Record<string, ModelTokenPrice>>>>> = {
  claude: {
    'claude-haiku-4-5-20251001': HAIKU_45,
    'claude-haiku-4-5': HAIKU_45,
    'claude-sonnet-4-6': { input: 3, cacheCreation: 3.75, cacheRead: 0.30, output: 15 },
    'claude-sonnet-5': { input: 2, cacheCreation: 2.50, cacheRead: 0.20, output: 10 },
    'claude-opus-4-6': { input: 5, cacheCreation: 6.25, cacheRead: 0.50, output: 25 },
  },
  gemini: {
    'gemini-3-flash-preview': { input: 0.50, cacheCreation: null, cacheRead: 0.05, output: 3 },
    'gemini-3.1-flash-lite': { input: 0.25, cacheCreation: null, cacheRead: 0.025, output: 1.50 },
    'gemini-3.5-flash-001': { input: 1.50, cacheCreation: null, cacheRead: 0.15, output: 9 },
    'gemini-3.6-flash': { input: 1.50, cacheCreation: null, cacheRead: 0.15, output: 7.50 },
  },
};

function exactPrice(provider: SelectableProvider, model: string, endedAtMs: number): ModelTokenPrice | undefined {
  if (provider === 'gemini' && model === 'gemini-3.6-flash' && endedAtMs < GEMINI_36_STANDARD_RATE_START_MS) {
    return GEMINI_36_FLASH_INTRO;
  }
  const models = OBSERVER_MODEL_PRICES[provider];
  return models && Object.hasOwn(models, model) ? models[model] : undefined;
}

export function estimateObserverCallUsd(
  row: Pick<ObserverCallUsage, 'provider' | 'model' | 'billing' | 'hasReportedUsage' | 'tokens' | 'cacheCreation1hTokens' | 'endedAtMs'>,
): number | null {
  if (!row.hasReportedUsage || !row.model || row.billing === 'unknown') return null;
  const price = exactPrice(row.provider, row.model, row.endedAtMs);
  if (!price) return null;
  const { inputTokens, cacheCreationTokens, cacheReadTokens, outputTokens } = row.tokens;
  if ((cacheCreationTokens > 0 && (price.cacheCreation === null || row.cacheCreation1hTokens === undefined)) ||
      (cacheReadTokens > 0 && price.cacheRead === null)) {
    return null;
  }
  const cacheCreation1hTokens = row.cacheCreation1hTokens ?? 0;
  return (
    price.input * inputTokens +
    (price.cacheCreation ?? 0) * (cacheCreationTokens - cacheCreation1hTokens) +
    2 * price.input * cacheCreation1hTokens +
    (price.cacheRead ?? 0) * cacheReadTokens +
    price.output * outputTokens
  ) / 1_000_000;
}

export function estimateLegacyDiscoveryUsd(model: string, discoveryTokens: number, dayMs: number): number | null {
  const price = exactPrice('claude', model, dayMs) ?? exactPrice('gemini', model, dayMs);
  return price ? discoveryTokens * (price.input * 0.7 + price.output * 0.3) / 1_000_000 : null;
}
