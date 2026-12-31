// SPDX-License-Identifier: Apache-2.0
/**
 * Applying a history replay (reobserve_transcript with apply=true, or
 * `claude-mem observer dream --apply`) runs on the person's own Claude-Mem
 * observer: the provider and model chosen in settings, through the same
 * one-request path TITANS and top of mind's layer 3 use. Nothing here picks a
 * provider of its own. Ollama answers only when someone chose it as their
 * observer (the OpenAI-compatible presets).
 *
 * Every request is one paid send with no retry. The observer's off switch, an
 * unhealthy observer and a quota cooldown stop the run before the first
 * request and between requests. Archived event text is stored with memory tags
 * (<private> and the rest) already removed, so private blocks never reach it.
 */
import type { Database } from 'bun:sqlite';
import { DreamError } from './dynamic-observation.js';
import type { ChatObserver } from './replay.js';
import type { ConversationObserverCall } from '../worker/conversation-observation.js';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { isObserverCaptureEnabled } from '../../shared/observer-capture.js';
import { isObserverQuotaCooldownActive, isObserverUnhealthy, type ObserverHealthState } from '../../shared/observer-health.js';

/** The archived turn a replay page starts at. Its session picks the observer's account and records the usage. */
export interface ReplayAnchor {
  sessionDbId: number;
  promptNumber: number;
}

export interface ReplayObserverDeps {
  db: () => Database;
  /** The worker's configured observer (SessionManager.getConversationObserver), or null before routes exist. */
  configured: () => ConversationObserverCall | null | undefined;
  settings: () => SettingsDefaults;
  readHealth: () => ObserverHealthState | null;
  now?: () => number;
}

/** Shown before any model call: what stops a replay from being applied. */
export function replayUnavailable(deps: ReplayObserverDeps): string | null {
  if (!isObserverCaptureEnabled(deps.settings())) {
    return 'Your Claude-Mem observer is turned off. Turn it on to apply a replay.';
  }
  const health = deps.readHealth();
  if (isObserverUnhealthy(health)) {
    return 'Your Claude-Mem observer is not working right now. Applying the replay waits until it recovers.';
  }
  if (isObserverQuotaCooldownActive(health, (deps.now ?? Date.now)())) {
    return 'Your Claude-Mem observer is pausing for its provider quota. Apply the replay after the pause.';
  }
  return null;
}

/**
 * The JSON part of an observer reply. Hosted observers are not constrained to a
 * schema the way a local one was, so a reply can wrap the JSON in a fence or a
 * sentence. Anything else is left as is and fails the normal checks.
 */
export function replayJson(reply: string): string {
  const trimmed = reply.trim();
  const fenced = /```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```/i.exec(trimmed);
  if (fenced) return fenced[1].trim();
  // From the first opener to the last closer, so a sentence before or after the JSON is dropped.
  const starts = [trimmed.indexOf('{'), trimmed.indexOf('[')].filter(index => index >= 0);
  if (!starts.length) return trimmed;
  const start = Math.min(...starts);
  const end = Math.max(trimmed.lastIndexOf('}'), trimmed.lastIndexOf(']'));
  return end > start ? trimmed.slice(start, end + 1) : trimmed;
}

/**
 * Builds the ChatObserver a replay page uses: the configured observer, never a provider of its own.
 * A replay reads a JSON reply; `import chats` reads the observer's XML blocks as they are (reply: 'text').
 */
export function replayObserver(deps: ReplayObserverDeps, options: { reply?: 'json' | 'text' } = {}): (anchor: ReplayAnchor) => Promise<ChatObserver> {
  return async anchor => {
    const blocked = replayUnavailable(deps);
    if (blocked) throw new DreamError(blocked);
    const call = deps.configured();
    if (!call) throw new DreamError('Your Claude-Mem observer is not ready yet. Try again once the worker has started.');
    const session = deps.db().query<{ content_session_id: string; project: string; platform_source: string | null }, [number]>(
      'SELECT content_session_id, project, platform_source FROM sdk_sessions WHERE id = ?',
    ).get(anchor.sessionDbId);
    if (!session) throw new DreamError('The archived session for this replay no longer exists. Preview the range again.');
    const observer: ChatObserver = {
      model: 'configured-observer',
      async observe(system, evidence, format, onUsage) {
        // A run makes several requests. Stop between them as soon as the observer is turned off or pausing.
        const stopped = replayUnavailable(deps);
        if (stopped) throw new DreamError(stopped);
        const shape = format ? `\n\nReply with JSON only, matching this JSON Schema:\n${JSON.stringify(format)}` : '';
        const reply = await call({
          sessionDbId: anchor.sessionDbId,
          contentSessionId: session.content_session_id,
          project: session.project,
          platformSource: session.platform_source ?? 'claude',
          promptNumber: anchor.promptNumber,
          prompt: `${system}${shape}\n\n${evidence}`,
          purpose: 'history_replay',
        });
        // Never carry the preceding answer's identity onto this one.
        observer.model = reply.model ?? '';
        observer.provider = reply.provider;
        if (reply.usage) onUsage?.(reply.usage);
        return options.reply === 'text' ? reply.text : replayJson(reply.text);
      },
    };
    return observer;
  };
}
