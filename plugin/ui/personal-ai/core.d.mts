/** The section of me.md that holds people. */
export const PEOPLE: 'People across the years';
export const MARK: string;
export const UNMARK: string;

/** One line of me.md and the dated lines under it. `at` and `end` are row numbers in the text it was read from. */
export interface MeEntry {
  id: string;
  name: string;
  /** What it says today. */
  now: string;
  lines: string[];
  section: string;
  important: boolean;
  at: number;
  end: number;
}
export interface MeSection { title: string; entries: MeEntry[]; at: number; end: number }
/** `top` is the names in the top of mind block. */
export interface Me { top: string[]; sections: MeSection[] }

export function slug(text: string): string;
export function plain(text: unknown): string;
export function longDate(date?: Date): string;
export function shortDate(date?: Date): string;

export function readMe(text: string): Me;
export function addLine(text: string, id: string, words: string, date?: Date): string;
export function setNow(text: string, id: string, to?: { now?: string; name?: string }): string;
export function setImportant(text: string, id: string, on: boolean, date?: Date): string;
export function addEntry(text: string, title: string, entry: { name: string; now?: string }): { id: string; text: string };

export type Answer = 'yes' | 'not now' | 'never';
export interface MenuPart { name: string; short?: string; what?: string; words: string[] }
export interface MenuGroup { id: string; title: string; note?: string; bulk: boolean; parts: MenuPart[]; words: string[] }
export interface MenuPlace { name: string; what: string }
export interface MenuPicture { id: string; name: string; what: string }
/** menu.json: the one list of what may be looked at. */
export interface Menu { about?: string; groups: MenuGroup[]; places: MenuPlace[]; pictures: MenuPicture[] }

/** Answers by the names in menu.json. A name that isn't there was never answered, which counts as not now. */
export interface Choices {
  parts: Record<string, Answer>;
  places: Record<string, Answer>;
  /** The id of a picture source, or null. */
  pictures: string | null;
}

export function parts(menu: Menu): Array<MenuPart & { group: string }>;
export function readChoices(text: string | null | undefined, menu: Menu): Choices;
export function asked(text: string | null | undefined, menu: Menu): boolean;
export function writeChoices(text: string | null | undefined, menu: Menu, set: {
  parts?: Record<string, Answer>; places?: Record<string, Answer>; pictures?: string | null;
}, date?: Date): string;
/** What a reply to "What can I look at?" means. A private part is `yes` only when the reply names it and plainly says yes. */
export interface BulkReply {
  /** By the names in menu.json. A part that isn't there got no answer. */
  answers: Record<string, Answer>;
  /** Where to look, when the reply says: an exact place name, or a clause starting with "where:". */
  places: Record<string, 'yes' | 'not now'>;
  /** The id of the picture source it names, or null. */
  pictures: string | null;
  /** They opened everything or the private side as a whole, so show the private list once. */
  showPrivate: boolean;
  /** What it couldn't read, to ask about. */
  unknown: string[];
}
export function bulk(menu: Menu, reply: string): BulkReply;
export function receipt(menu: Menu, answers: Record<string, Answer>): string;
