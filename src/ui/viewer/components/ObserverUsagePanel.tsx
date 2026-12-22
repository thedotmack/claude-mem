import React, { useId } from 'react';
import { interpolate, useI18n } from '../../i18n';
import { OBSERVER_USAGE_MESSAGES, type ObserverUsageMessageKey, type ObserverUsageMessages } from '../../i18n/settings-usage.js';
import { OBSERVER_USAGE_WINDOWS, type ObserverTokenCounts, type ObserverUsageWindow } from '../../../shared/observer-usage-types.js';
import { SETTINGS_SCHEMA, type SettingKey } from '../../../shared/settings-schema.js';
import type { ObserverUsageView, useObserverUsage } from '../hooks/useObserverUsage.js';
import { replaceAddress } from '../hooks/useSettingsDraft.js';
import { isPlainClick } from '../utils/links.js';
import { settingsHash } from '../utils/memory-route.js';

const VIEW_WORDS: Record<ObserverUsageView, ObserverUsageMessageKey | null> = {
  loading: 'Loading observer usage…',
  ready: null,
  unavailable: 'Observer usage is unavailable.',
};

const TOKEN_WORDS: Record<keyof ObserverTokenCounts, ObserverUsageMessageKey> = {
  inputTokens: 'Input tokens',
  cacheCreationTokens: 'Cache creation tokens',
  cacheReadTokens: 'Cache read tokens',
  outputTokens: 'Output tokens',
};

const SAVINGS_SETTINGS = [
  {
    setting: 'CLAUDE_MEM_PROVIDER',
    label: 'AI provider and model',
    detail: 'A model you run locally through an OpenAI-compatible endpoint such as LM Studio or Ollama has no per-request charge, but uses your hardware.',
  },
  {
    setting: 'CLAUDE_MEM_FIELD_CONDENSE_ENABLED',
    label: 'Summarize long tool outputs',
    detail: 'For providers that summarize long tool outputs, turning this off skips the extra call and cuts those outputs, losing some details.',
  },
  {
    setting: 'CLAUDE_MEM_SKIP_TOOLS',
    label: 'Tools excluded from recording',
    detail: 'Skipping tools gives up observations from those tool calls.',
  },
  {
    setting: 'CLAUDE_MEM_EXCLUDED_PROJECTS',
    label: 'Projects excluded from recording',
    detail: 'Excluding projects gives up new observations and session summaries for those projects.',
  },
] as const satisfies readonly { setting: SettingKey; label: ObserverUsageMessageKey; detail: ObserverUsageMessageKey }[];

function WaysToLowerSpend({ words }: { words: ObserverUsageMessages }): React.JSX.Element {
  return (
    <div className="observer-usage-savings">
      <h4>{words['Ways to lower this']}</h4>
      <ul>
        {SAVINGS_SETTINGS.map(({ setting, label, detail }) => {
          const href = settingsHash(SETTINGS_SCHEMA[setting].group, setting);
          return (
            <li key={setting}>
              <a href={href} onClick={event => {
                if (!isPlainClick(event)) return;
                event.preventDefault();
                replaceAddress(href);
              }}>{words[label]}</a>
              <p>{words[detail]}</p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Cost({ amount, partial, includesSubscription, words, dollars }: {
  amount: number | null;
  partial: boolean;
  includesSubscription?: boolean;
  words: ObserverUsageMessages;
  dollars: Intl.NumberFormat;
}): React.JSX.Element {
  let value: string;
  if (amount === null) {
    value = words.Unknown;
  } else if (amount > 0 && amount < 0.01) {
    value = interpolate(words['Less than {amount}'], { amount: dollars.format(0.01) });
  } else {
    value = dollars.format(amount);
  }
  return (
    <div className="observer-usage-cost">
      <dt>{words[includesSubscription && amount !== null
        ? 'Estimated cost (API list-price equivalent)'
        : 'Estimated cost']}</dt>
      <dd>{value}{partial && amount !== null && <small>{words['Partial estimate']}</small>}</dd>
    </div>
  );
}

function UsageWindow({ window, compact, words, count, dollars }: {
  window: ObserverUsageWindow;
  compact: boolean;
  words: ObserverUsageMessages;
  count: Intl.NumberFormat;
  dollars: Intl.NumberFormat;
}): React.JSX.Element {
  const tokenCount = (tokens: number) => interpolate(words['{count} tokens'], { count: count.format(tokens) });
  const { tokens, calls, incompleteCalls, unpricedCalls, subscriptionCalls, estimatedUsd, legacy } = window;
  const total = tokens.inputTokens + tokens.cacheCreationTokens + tokens.cacheReadTokens + tokens.outputTokens;
  return (
    <div className="observer-usage-window">
      <h4>{interpolate(words['Last {days} days'], { days: count.format(window.days) })}</h4>
      <p className="observer-usage-total">{tokenCount(total)}</p>
      {calls > 0
        ? <dl>
            <Cost amount={estimatedUsd} partial={unpricedCalls > 0} includesSubscription={subscriptionCalls > 0}
              words={words} dollars={dollars} />
            {!compact && (Object.keys(TOKEN_WORDS) as Array<keyof ObserverTokenCounts>).map(bucket => (
              <div key={bucket}><dt>{words[TOKEN_WORDS[bucket]]}</dt><dd>{count.format(tokens[bucket])}</dd></div>
            ))}
            {unpricedCalls > 0 && <div><dt>{words['Calls without an estimate']}</dt><dd>{count.format(unpricedCalls)}</dd></div>}
          </dl>
        : <p>{words['No observer usage in this period.']}</p>}
      {subscriptionCalls > 0 && <p>{words['Some calls used subscription allowance.']}</p>}
      {incompleteCalls > 0 && <p>{words['Some calls have incomplete usage.']} ({count.format(incompleteCalls)})</p>}
      {legacy.discoveryTokens > 0 && (
        <div className="observer-usage-legacy">
          <h5>{words['Approximate usage before the upgrade']}</h5>
          <p>{tokenCount(legacy.discoveryTokens)}</p>
          <dl><Cost amount={legacy.estimatedUsd} partial={legacy.unpricedTokens > 0} words={words} dollars={dollars} /></dl>
        </div>
      )}
    </div>
  );
}

export function ObserverUsagePanel({ usage, compact }: {
  usage: ReturnType<typeof useObserverUsage>;
  compact: boolean;
}): React.JSX.Element {
  const { locale } = useI18n();
  const headingId = useId();
  const words = OBSERVER_USAGE_MESSAGES[locale];
  const status = VIEW_WORDS[usage.state];
  const { summary } = usage;
  const count = new Intl.NumberFormat(locale);
  const dollars = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' });
  const hasEstimate = summary && OBSERVER_USAGE_WINDOWS.some(days => {
    const { calls, estimatedUsd, legacy } = summary.windows[days];
    return (calls > 0 && estimatedUsd !== null) || (legacy.discoveryTokens > 0 && legacy.estimatedUsd !== null);
  });
  const usedAllowance = summary && OBSERVER_USAGE_WINDOWS.some(days => summary.windows[days].subscriptionCalls > 0);

  return (
    <section data-observer-usage={compact ? 'compact' : 'full'} aria-labelledby={headingId}>
      <h3 id={headingId}>{words['Observer usage']}</h3>
      {status && <p role="status">{words[status]}</p>}
      {usage.state === 'unavailable' && <button type="button" className="mem-btn" onClick={usage.reload}>{words.Retry}</button>}
      {summary && (
        <>
          {hasEstimate && <p>{words['Estimates use API list prices.']}</p>}
          <div className="observer-usage-windows">
            {OBSERVER_USAGE_WINDOWS.map(days => (
              <UsageWindow key={days} window={summary.windows[days]} compact={compact} words={words} count={count} dollars={dollars} />
            ))}
          </div>
          {(hasEstimate || usedAllowance) && <WaysToLowerSpend words={words} />}
        </>
      )}
    </section>
  );
}
