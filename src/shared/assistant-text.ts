/**
 * The answer text of an OpenAI-shaped reply's `message.content`. Gateways may
 * send content blocks instead of a string; only text blocks count, and
 * reasoning or tool-call arguments are never substituted for the answer
 * (#4017). Anything else reads as no text.
 */
export function assistantText(content: unknown, separator = '\n'): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part): part is { type: 'text'; text: string } =>
      part !== null && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join(separator);
}

/**
 * The reply without a leading `<think>…</think>` block. Reasoning models on an
 * OpenAI-compatible endpoint (MiniMax's M2 family, DeepSeek R1 or Qwen3 on
 * Ollama and vLLM) can put their thinking inline at the start of `content`.
 * It is not the answer: kept, it lands in the conversation and is re-sent with
 * every later request. Only a closed block at the very start is removed, so an
 * answer that merely mentions the tag is left alone.
 */
export function stripLeadingThinkBlock(content: string): string {
  return content.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '');
}

