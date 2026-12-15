const GEMINI_INJECTED_PREFIXES = ['<hook_context>', '<session_context>', 'System: Please continue.'];
const GEMINI_REFERENCED_FILES = '\n--- Content from referenced files ---';

function geminiText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(part => part && (part.type ?? 'text') === 'text').map(part => typeof part.text === 'string' ? part.text : '').join('\n');
}

export async function readGeminiMessageLog(lines: Iterable<string> | AsyncIterable<string>, options: {includeDiscardedMessages?: boolean} = {}) {
  let header: any = null;
  const byId = new Map<string, any>();
  const keep = (message: any) => {
    if (message && typeof message === 'object' && message.type) byId.set(String(message.id ?? byId.size), message);
  };
  const patchMessage = (patch: any) => {
    const message = byId.get(patch?.id);
    if (!message) return;
    if (patch.content !== undefined) message.content = patch.content;
  };
  for await (const line of lines) {
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (!record || typeof record !== 'object') continue;
    if (header === null) { header = record; continue; }
    // Native JSONL is an event log: a rewind removes its target and everything
    // after it, and a checkpoint replaces the live message collection. Usage
    // and provenance scans retain discarded messages: generated tokens were
    // spent and the model still authored that text before the rewind.
    if (typeof record.$rewindTo === 'string') {
      if (options.includeDiscardedMessages) continue;
      const ids = [...byId.keys()];
      const start = ids.indexOf(record.$rewindTo);
      if (start === -1) byId.clear();
      else for (const id of ids.slice(start)) byId.delete(id);
    } else if (record.$patch) {
      if (options.includeDiscardedMessages) continue;
      const patch = record.$patch;
      patchMessage(patch);
      for (const update of Array.isArray(patch.updates) ? patch.updates : []) patchMessage(update);
      for (const id of Array.isArray(patch.removeIds) ? patch.removeIds : []) byId.delete(id);
      const ordered = new Map<string, any>();
      for (const id of Array.isArray(patch.orderIds) ? patch.orderIds : []) if (byId.has(id)) ordered.set(id, byId.get(id));
      for (const id of ordered.keys()) byId.delete(id);
      for (const [id, message] of ordered) byId.set(id, message);
    } else if (record.$set) {
      if (Array.isArray(record.$set.messages)) {
        if (!options.includeDiscardedMessages) byId.clear();
        for (const message of record.$set.messages) keep(message);
      }
      header = { ...header, ...record.$set };
    } else keep(record);
  }
  return { header: header ?? {}, messages: [...byId.values()] };
}

export function geminiTypedText(message: any): string | null {
  const display = message.displayContent;
  let text: string;
  if (typeof display === 'string') {
    text = display;
  } else if (Array.isArray(display)) {
    if (!display.some((part: any) => typeof part?.text === 'string')) return null;
    text = geminiText(display);
  } else {
    text = geminiText(message.content);
  }
  const referenced = text.indexOf(GEMINI_REFERENCED_FILES);
  text = (referenced === -1 ? text : text.slice(0, referenced)).trim();
  if (!text || GEMINI_INJECTED_PREFIXES.some(prefix => text.startsWith(prefix))) return null;
  return text;
}

