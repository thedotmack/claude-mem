/** What is wrong with a film's script, by line. `dir` is where its photos are. */
export function check(text: string, dir?: string): {
  ok: boolean;
  /** These stop it from playing. */
  problems: string[];
  /** These play, and are worth a look. */
  notes: string[];
  film?: { title: string; d: number; scenes: { d: number; say: { text: string; quote: boolean }[] }[] };
};
