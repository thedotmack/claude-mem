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
};
