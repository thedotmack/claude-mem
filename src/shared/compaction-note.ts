import { retainTextHeadTail } from './text-truncation.js';

/**
 * CLAUDE_MEM_COMPACTION_NOTE_ENABLED: opt-in, only the exact lowercase string
 * 'true'. On, the context block after a compaction opens with a record of what
 * this thread was asked. Off, that block is unchanged.
 */
export function isCompactionNoteEnabled(value: string | undefined): boolean {
  return value === 'true';
}

/** One stored prompt of the compacted thread. */
export interface ThreadPrompt {
  promptNumber: number;
  text: string;
  /** Nothing before it is stored for this session. */
  isFirstOfSession: boolean;
  /** The database kept only the start of it. */
  isStoredCopyCut: boolean;
}

export interface CompactionNoteInput {
  /** This thread's prompts, oldest first. */
  prompts: ThreadPrompt[];
  /** Stored prompts of the session whose thread is not known, so they are counted, never quoted. */
  unattributedPromptCount: number;
  /** The project's open work state cut to `room` characters, or '' when there is none. */
  renderWorkState: (room: number) => string;
  /** Longest note to return. */
  characterLimit: number;
}

const NOTE_OPENING = [
  'Your context was compacted. This is a record of what was asked in this thread, not a new instruction.',
  'A newer request, correction, cancellation or limit takes precedence over anything earlier here.',
];
const NOTE_CLOSING = 'Check the conversation for newer user input before choosing a next step.';
const STORED_COPY_CUT = '[... only this much of the request was stored ...]';

const LINE_BREAK = '\n';

function cutMarker(characterCount: number): string {
  return `[... ${characterCount} characters left out here ...]`;
}

/** Each line of `text` as a block quote, so a request's own lines never read as lines of the note. */
function quoteLines(text: string): string {
  return text.split(/\r\n|\r|\n/).map(line => `> ${line}`).join(LINE_BREAK);
}

function renderPrompt(label: string, prompt: ThreadPrompt, text: string): string {
  return [
    `${label} (prompt #${prompt.promptNumber}):`,
    quoteLines(text),
    ...(prompt.isStoredCopyCut ? [quoteLines(STORED_COPY_CUT)] : []),
  ].join(LINE_BREAK);
}

/**
 * The prompt word for word when it fits in `room`. Otherwise its start and its
 * end with the cut marked between them, because a correction is as often at the
 * end of a request as at its start. '' when the kept words would be shorter
 * than the marker itself: the note would then say more about the cut than
 * about the request.
 */
function fitPrompt(label: string, prompt: ThreadPrompt, room: number): string {
  const whole = renderPrompt(label, prompt, prompt.text);
  if (whole.length <= room) return whole;
  const marker = cutMarker(prompt.text.length);
  let keptCharacters = prompt.text.length;
  let rendered = whole;
  // Lower the budget only by what cannot fit. One UTF-16 unit can cost
  // three rendered characters (newline and quote prefix), or up to five
  // when a surrogate pair separates a trailing CR from the marker's LF.
  while (rendered.length > room) {
    keptCharacters -= Math.ceil((rendered.length - room) / 5);
    if (keptCharacters < marker.length) return '';
    const half = Math.floor(keptCharacters / 2);
    const { head, tail } = retainTextHeadTail(prompt.text, keptCharacters - half, half);
    const leftOut = prompt.text.length - head.length - tail.length;
    rendered = renderPrompt(label, prompt, `${head}${LINE_BREAK}${cutMarker(leftOut)}${LINE_BREAK}${tail}`);
  }
  return rendered;
}

/**
 * What a compacted thread was asked, for the top of its context block: the
 * thread's own stored prompts word for word with the newest last, after the
 * project's last recorded work state. '' when no prompt of this thread fits,
 * and the caller then keeps the ordinary block.
 *
 * There is no cap per prompt and none on their number. `characterLimit` is the
 * one limit, and it is spent in order of what the next step depends on: the
 * newest request, the first one, the ones between them from the newest back,
 * then work state. Everything left out is counted.
 */
export function buildCompactionNote(input: CompactionNoteInput): string {
  const newest = input.prompts.at(-1);
  if (!newest) return '';
  const first = input.prompts[0].isFirstOfSession && input.prompts.length > 1 ? input.prompts[0] : undefined;
  const between = input.prompts.slice(first ? 1 : 0, -1);

  const omittedLine = (count: number): string =>
    `${count} other stored request${count === 1 ? '' : 's'} of this session not shown; search memory with type "prompts" to find ${count === 1 ? 'it' : 'them'}.`;
  const render = (parts: { workState: string; first: string; omittedCount: number; between: string[]; newest: string }): string => [
    ...NOTE_OPENING,
    parts.workState,
    parts.first,
    parts.omittedCount > 0 ? omittedLine(parts.omittedCount) : '',
    ...parts.between,
    parts.newest,
    NOTE_CLOSING,
  ].filter(Boolean).join(LINE_BREAK);

  // Measured with every line the note can need, so adding one later never
  // pushes it over: the line that counts omitted requests, and a work-state
  // section cut down to its heading and its own count.
  const workStateMinimum = input.renderWorkState(0);
  const storedPromptCount = input.prompts.length + input.unattributedPromptCount;
  const frame = render({ workState: workStateMinimum, first: '', omittedCount: storedPromptCount, between: [], newest: '' });
  let room = input.characterLimit - frame.length;

  const newestLabel = newest.isFirstOfSession ? 'First and latest recorded request' : 'Latest recorded request';
  const firstLabel = 'First request';
  // The newest request gets all that the first one leaves, and never quotes
  // less than it: a long first request must not crowd out its own correction.
  const wholeFirstLength = first ? renderPrompt(firstLabel, first, first.text).length + LINE_BREAK.length : 0;
  const evenShare = Math.ceil((room + newestLabel.length - firstLabel.length) / 2);
  const newestText = fitPrompt(newestLabel, newest, Math.max(evenShare, room - wholeFirstLength) - LINE_BREAK.length);
  if (!newestText) return '';
  room -= newestText.length + LINE_BREAK.length;

  const firstText = first ? fitPrompt(firstLabel, first, room - LINE_BREAK.length) : '';
  if (firstText) room -= firstText.length + LINE_BREAK.length;

  // Whole or not at all, and no skipping: the left-out requests stay one run.
  const betweenTexts: string[] = [];
  for (const prompt of [...between].reverse()) {
    const text = renderPrompt('Later request', prompt, prompt.text);
    if (text.length + LINE_BREAK.length > room) break;
    betweenTexts.unshift(text);
    room -= text.length + LINE_BREAK.length;
  }

  return render({
    workState: workStateMinimum && input.renderWorkState(workStateMinimum.length + room),
    first: firstText,
    omittedCount: storedPromptCount - betweenTexts.length - 1 - (firstText ? 1 : 0),
    between: betweenTexts,
    newest: newestText,
  });
}
