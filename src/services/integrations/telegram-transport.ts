import { setTimeout as sleep } from 'node:timers/promises';

const MARKDOWN_V2_RESERVED = /[_*\[\]()~`>#+\-=|{}.!\\]/g;
// Bounds a stalled connection so it cannot block the alerts queued behind it
// (TelegramNotifier sends one at a time) or hold the wrap-up sent-claim open
// forever. Same budget as NOTION_REQUEST_TIMEOUT_MS (NotionExporter.ts) for
// outbound integration calls; a healthy Telegram sendMessage answers in well
// under a second.
const TELEGRAM_REQUEST_TIMEOUT_MS = 15_000;
const TELEGRAM_MAX_RATE_LIMIT_RETRIES = 2;

export function escapeMarkdownV2(value: string): string {
  return value.replace(MARKDOWN_V2_RESERVED, '\\$&');
}

// Per Telegram Bot API MarkdownV2 rules, only `\` and `` ` `` are escaped inside `code`/`pre` entities.
export function escapeMarkdownV2Code(value: string): string {
  return value.replace(/[\\`]/g, '\\$&');
}

export async function postTelegramMessage(
  botToken: string,
  chatId: string,
  text: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<void> {
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const body = JSON.stringify({ chat_id: chatId, text, parse_mode: 'MarkdownV2' });
  // Flood-control retries share the original send deadline, including their waits.
  const deadline = performance.now() + TELEGRAM_REQUEST_TIMEOUT_MS;
  const signal = AbortSignal.timeout(TELEGRAM_REQUEST_TIMEOUT_MS);
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      signal,
    });
    let retryAfterMs: number;
    try {
      if (response.ok) return;
      const failure = new Error(`Telegram API responded ${response.status} ${response.statusText}`);
      // Only an explicit refusal is safe to repeat; network errors may have sent the message.
      if (response.status !== 429 || attempt >= TELEGRAM_MAX_RATE_LIMIT_RETRIES
        || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw failure;
      const refusal = await response.json().catch(() => null) as { parameters?: { retry_after?: unknown } } | null;
      const seconds = refusal?.parameters?.retry_after;
      if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds < 0
        || seconds * 1_000 >= deadline - performance.now()) throw failure;
      retryAfterMs = seconds * 1_000;
    } finally {
      // Release every response before waiting or handing the failure to a caller.
      await response.body?.cancel().catch(() => {});
    }
    await sleep(retryAfterMs, undefined, { signal });
  }
}
