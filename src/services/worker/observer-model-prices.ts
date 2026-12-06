import type { ObserverCallUsage } from '../../shared/observer-usage-types.js';
import type { SelectableProvider } from '../../ui/provider-options.js';

export type ModelTokenPrice = {
  input: number;
  cacheCreation: number | null;
  cacheRead: number | null;
  output: number;
};

const HAIKU_45 = { input: 1, cacheCreation: 1.25, cacheRead: 0.10, output: 5 };

// Standard text prices in USD per million tokens. Anthropic cache creation
// assumes a 5-minute TTL. Keep exact model IDs so moving aliases stay unpriced.
// https://platform.claude.com/docs/en/about-claude/pricing
// https://ai.google.dev/gemini-api/docs/pricing
export const OBSERVER_MODEL_PRICES: Readonly<Partial<Record<SelectableProvider, Readonly<Record<string, ModelTokenPrice>>>>> = {
  claude: {
    'claude-haiku-4-5-20251001': HAIKU_45,
    'claude-haiku-4-5': HAIKU_45,
    'claude-sonnet-4-6': { input: 3, cacheCreation: 3.75, cacheRead: 0.30, output: 15 },
    'claude-opus-4-6': { input: 5, cacheCreation: 6.25, cacheRead: 0.50, output: 25 },
  },
  gemini: {
    'gemini-3-flash-preview': { input: 0.50, cacheCreation: null, cacheRead: 0.05, output: 3 },
    'gemini-3.1-flash-lite': { input: 0.25, cacheCreation: null, cacheRead: 0.025, output: 1.50 },
  },
};

function exactPrice(provider: SelectableProvider, model: string): ModelTokenPrice | undefined {
  const models = OBSERVER_MODEL_PRICES[provider];
  return models && Object.hasOwn(models, model) ? models[model] : undefined;
}

export function estimateObserverCallUsd(
  row: Pick<ObserverCallUsage, 'provider' | 'model' | 'billing' | 'hasReportedUsage' | 'tokens'>,
): number | null {
  if (!row.hasReportedUsage || !row.model || row.billing === 'unknown') return null;
  const price = exactPrice(row.provider, row.model);
  if (!price) return null;
  const { inputTokens, cacheCreationTokens, cacheReadTokens, outputTokens } = row.tokens;
  if ((cacheCreationTokens > 0 && price.cacheCreation === null) || (cacheReadTokens > 0 && price.cacheRead === null)) {
    return null;
  }
  return (
    price.input * inputTokens +
    (price.cacheCreation ?? 0) * cacheCreationTokens +
    (price.cacheRead ?? 0) * cacheReadTokens +
    price.output * outputTokens
  ) / 1_000_000;
}

export function estimateLegacyDiscoveryUsd(model: string, discoveryTokens: number): number | null {
  const price = exactPrice('claude', model) ?? exactPrice('gemini', model);
  return price ? discoveryTokens * (price.input * 0.7 + price.output * 0.3) / 1_000_000 : null;
}
