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
 * The reply without its leading reasoning. Reasoning models on an
 * OpenAI-compatible endpoint (MiniMax's M2 family, DeepSeek R1 or Qwen3 on
 * Ollama and vLLM) can put their thinking inline at the start of `content`.
 * It is not the answer: kept, it lands in the conversation and is re-sent with
 * every later request, and an observation drafted in it is stored as a real one.
 *
 * Chat templates that end the prompt with `<think>` (Qwen3.8, DeepSeek R1)
 * leave only the closing tag in the reply, on a line of its own. An inline
 * mention of that tag, or a block opened on an earlier line, is left alone;
 * reasoning that merely mentions `<think>` mid-line is still reasoning.
 */
export function stripLeadingThinkBlock(content: string): string {
  const closedBlock = /^\s*<think>[\s\S]*?<\/think>\s*/i.exec(content);
  if (closedBlock) return content.slice(closedBlock[0].length);

  const closingLine = /^[ \t]*<\/think>[ \t]*$/im.exec(content);
  if (!closingLine || /^[ \t]*<think>/im.test(content.slice(0, closingLine.index))) return content;
  return content.slice(closingLine.index + closingLine[0].length).trimStart();
}
