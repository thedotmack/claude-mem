/**
 * Text as the word matchers compare it: one spelling for canonically equivalent
 * characters, in lower case. Lower-casing the Turkish İ leaves a combining dot on
 * the i, so İstemci would not equal istemci; the dot is dropped. NFC comes first
 * so equivalent spellings lose the same dot, and last because some letters (Greek ΐ)
 * have a composed form only in lower case.
 */
export function foldCase(text: string): string {
  return text.normalize('NFC').toLowerCase().replaceAll('i\u0307', 'i').normalize('NFC');
}
