// SPDX-License-Identifier: Apache-2.0
//
// Codex's code mode, where most of its models work now: the model writes a
// script and calls `exec` with it (and `wait` to go on with one that runs
// longer), and the script makes the tool calls. The request holds only the
// `exec` call. Codex's hooks report the calls the script made, each under an
// id of its own (`exec-<uuid>`), and nothing names the `exec` call they were
// made from. So with claude-mem's Codex hooks doing the capture, an
// observation is of calls the request does not show, and Endless Mode could
// never tell that the `exec` call's work is remembered.
//
// The time joins them: a script's calls run after the request before the one
// that first shows the `exec` call and its result, and before that one. This
// keeps that window per call, and the worker looks up what was captured in it
// (POST /api/wire/tool-observations, `scriptCalls`). In memory only: after a
// gateway restart the calls already in the conversation have no window, and
// fold with the next covered call, as calls the observer skipped do.

import type { WireRequest } from '../ir/types.js';

/** When a script call ran, in ms since the epoch. */
export interface ScriptCallWindow {
  fromEpochMs: number;
  untilEpochMs: number;
}

const CODEX_AGENT_ID = 'codex';
/** The calls that run a script in Codex's code mode. */
const SCRIPT_CALL_NAMES: ReadonlySet<string> = new Set(['exec', 'wait']);

/** Conversations whose windows are kept; the least recently used is let go past this. */
const CONVERSATIONS_MAX = 2_000;

interface ConversationWindows {
  lastRequestAtEpochMs: number | null;
  /** Null for a call the first request seen already held: when it ran is not known. */
  byCallId: Map<string, ScriptCallWindow | null>;
}

export class ScriptCallWindows {
  private readonly conversations = new Map<string, ConversationWindows>();

  /** Notes the script calls `request` shows for the first time, and gives every window known for its calls. */
  onRequest(conversationKey: string, agentId: string, request: WireRequest, nowEpochMs: number): ReadonlyMap<string, ScriptCallWindow> {
    const windows = new Map<string, ScriptCallWindow>();
    if (agentId !== CODEX_AGENT_ID) return windows;
    const conversation = this.conversations.get(conversationKey) ?? { lastRequestAtEpochMs: null, byCallId: new Map() };
    this.conversations.delete(conversationKey);
    if (this.conversations.size >= CONVERSATIONS_MAX) this.conversations.delete(this.conversations.keys().next().value as string);
    this.conversations.set(conversationKey, conversation);

    for (const message of request.messages) {
      for (const part of message.parts) {
        if (part.kind !== 'tool_call' || !part.callId || !SCRIPT_CALL_NAMES.has(part.name ?? '')) continue;
        if (!conversation.byCallId.has(part.callId)) {
          conversation.byCallId.set(part.callId, conversation.lastRequestAtEpochMs === null
            ? null
            : { fromEpochMs: conversation.lastRequestAtEpochMs, untilEpochMs: nowEpochMs });
        }
        const window = conversation.byCallId.get(part.callId);
        if (window) windows.set(part.callId, window);
      }
    }
    conversation.lastRequestAtEpochMs = nowEpochMs;
    return windows;
  }
}
