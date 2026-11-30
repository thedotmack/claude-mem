/**
 * Messages usage events for the CLI and the Mac app, which shells out to it.
 * Counts and closed enums only. Chat names, phone numbers and message text
 * never reach this file's callers as event properties.
 */
import { captureCliEvent } from '../../services/telemetry/cli-telemetry.js';
import {
  messageAccess,
  messagesSelectionCounts,
  messagesWindowProperties,
  type MessageSource,
} from '../../services/telemetry/usage.js';
import type { WindowUsage } from '../../integrations/imessage-observer/worker-sink.js';

export function recordMessages(event: string, properties: Record<string, unknown>): void {
  void captureCliEvent(event, properties);
}

export function recordMessageWindow(source: MessageSource): (usage: WindowUsage) => void {
  return usage => recordMessages('messages_window', messagesWindowProperties(usage, source));
}

export function recordMessagesChecked(source: MessageSource, accessOk: boolean, reason: string | undefined, workerReachable: boolean): void {
  recordMessages('messages_checked', {
    source,
    access: messageAccess(reason, accessOk),
    worker_reachable: workerReachable,
    outcome: accessOk ? 'ok' : 'error',
  });
}

/** Chat ids are counted here and then dropped. */
export function selectionProperties(
  guids: readonly string[],
  hasFocus: (guid: string) => boolean,
  hasDefaultFocus: boolean,
): Record<string, number | boolean> {
  return {
    ...messagesSelectionCounts(guids, hasFocus),
    has_default_focus: hasDefaultFocus,
  };
}
