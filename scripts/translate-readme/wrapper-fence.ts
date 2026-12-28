/**
 * Remove the ``` fence a model sometimes puts around the whole document. The
 * closing fence belongs to that wrapper only when there was an opening one;
 * otherwise it ends the document's own last code block.
 */
export function stripWrapperFence(text: string): string {
  const trimmed = text.trim();
  const opening = /^```(?:markdown|md)?[ \t]*\r?\n/.exec(trimmed);
  if (!opening) return trimmed;
  return trimmed.slice(opening[0].length).replace(/```$/, "").trim();
}
