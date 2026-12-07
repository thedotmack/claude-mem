import type { SelectableProvider } from '../ui/provider-options.js';

export type ObserverTokenCounts = {
  inputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
};

export const OBSERVER_USAGE_BILLING = ['subscription', 'api', 'unknown'] as const;
export type ObserverUsageBilling = typeof OBSERVER_USAGE_BILLING[number];

export type ObserverCallUsage = {
  callId: string;
  sessionDbId: number;
  endedAtMs: number;
  provider: SelectableProvider;
  model: string | null;
  billing: ObserverUsageBilling;
  tokens: ObserverTokenCounts;
  hasReportedUsage: boolean;
  /** A turn total may cover several calls with no reliable per-call split. */
  callCount?: number;
  /** Unset when the provider did not establish a split for cache writes. */
  cacheCreation1hTokens?: number;
};

export const OBSERVER_USAGE_WINDOWS = [7, 30] as const;
export type ObserverUsageDays = typeof OBSERVER_USAGE_WINDOWS[number];

export type ObserverUsageWindow = {
  days: ObserverUsageDays;
  calls: number;
  tokens: ObserverTokenCounts;
  incompleteCalls: number;
  unpricedCalls: number;
  subscriptionCalls: number;
  estimatedUsd: number | null;
  legacy: {
    discoveryTokens: number;
    unpricedTokens: number;
    estimatedUsd: number | null;
  };
};

export type ObserverUsageSummary = {
  asOfMs: number;
  trackedSinceMs: number;
  currency: 'USD';
  windows: Record<ObserverUsageDays, ObserverUsageWindow>;
};
