/**
 * The slice of Claude Code's mods API that the Endless Mode mod uses, typed by
 * hand. The full declarations ship with Claude Code (`/plugin-types`, or
 * mods/types/claude-code.d.ts in anthropics/claude-code); these match them.
 */

/** A tool_use block of an assistant message; Claude Code adds its outcome (`text`, `isError`) once it has one. */
export interface SessionToolUse {
  tool_use_id: string;
  tool: string;
  [field: string]: unknown;
}

/** One message of the conversation, as `$.session.messages()` and `session.compact` carry it. */
export interface SessionMessage {
  role: 'user' | 'assistant';
  /** Its text blocks joined; '' when it has none. */
  text: string;
  toolUses: readonly SessionToolUse[];
  toolResults?: ReadonlyArray<{ tool_use_id: string; /** What the tool printed. */ text?: unknown; [field: string]: unknown }>;
  /**
   * Claude Code's own token for the message, there on the messages a
   * `session.compact` hook gets. A message handed back with it stands as
   * Claude Code has it; one without is built from `role`, `text` and `toolUses`.
   */
  handle?: string;
}

/** One message as the Messages API spells it (`$.session.messages({ as: 'api' })`). */
export interface ApiMessage {
  role: string;
  content: string | ReadonlyArray<{ type: string; text?: unknown; [field: string]: unknown }>;
}

export interface CompactEvent {
  trigger: string;
  agentId?: string;
  /** The words after `/compact`. */
  instructions?: string;
  messages: readonly SessionMessage[];
}

export type CompactResult =
  | { messages: readonly SessionMessage[]; skip?: undefined }
  | { skip: string; messages?: undefined };

export interface HttpAnswer {
  status: number;
  ok: boolean;
  text: string;
}

export interface ModApi {
  env: { get(name: string): Promise<string | undefined> };
  fs: {
    read(path: string): Promise<string>;
    exists(path: string): Promise<boolean>;
  };
  session: {
    id(): Promise<string>;
    version(): Promise<{ version: string; base?: string }>;
    surfaces(): Promise<readonly string[]>;
    messages(): Promise<readonly SessionMessage[]>;
    messages(form: { as: 'api' }): Promise<readonly ApiMessage[]>;
    info(): Promise<{ state?: { status: string } }>;
    append(input: { message: { type: 'user'; content: Array<{ type: 'text'; text: string }> } }): Promise<unknown>;
  };
  command: {
    /** Runs `/command args` as if the person typed it, once the session is idle; resolves when it is done. */
    run(input: { command: string; args: string }): Promise<unknown>;
  };
  http: {
    fetch(url: string, init: { method: string; headers: Record<string, string>; body: string; timeoutMs: number }): Promise<HttpAnswer>;
  };
  clock: { after(ms: number, fn: () => void): unknown };
  ui: { log(text: string, options?: { to: 'transcript' | 'debug' }): void };
}

export interface TurnCompleteEvent {
  agentId?: string;
  isAborted: boolean;
  reason: string;
}

/** `classic.SessionStart`: what every plugin's SessionStart command hooks get. */
export interface ClassicSessionStartEvent {
  session_id: string;
  source: string;
  [key: string]: unknown;
}

type Hook<E, R> = ($: ModApi, e: E, next: (e: E) => Promise<R>) => Promise<R>;

/** What `on(...)` returns. `.catch(handler)` runs when the hook throws or overruns. */
export interface Registration<E, R> {
  catch(handler: Hook<E, R>): void;
}

export interface On {
  (event: 'turn.complete', matcher: { reason: readonly string[] }, hook: Hook<TurnCompleteEvent, unknown>): Registration<TurnCompleteEvent, unknown>;
  (event: 'session.compact', matcher: { trigger: 'manual' }, hook: Hook<CompactEvent, CompactResult>): Registration<CompactEvent, CompactResult>;
  (
    event: 'classic.SessionStart',
    matcher: { source: readonly string[] },
    hook: Hook<ClassicSessionStartEvent, unknown>,
  ): Registration<ClassicSessionStartEvent, unknown>;
}
