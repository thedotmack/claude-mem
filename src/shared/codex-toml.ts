/**
 * Reading Codex's config.toml by the same semantic table and key names Codex
 * uses, without changing how the user spelled them. Shared by the installer,
 * which also writes these keys, and by the hook, which only reads one.
 */

type TomlStringDelimiter = '"' | "'" | '"""' | "'''";

/** Advance past one character or delimiter inside TOML string scanning, or return null when `text[index]` is unquoted. */
function stepTomlString(
  text: string,
  index: number,
  delimiter: TomlStringDelimiter | null,
): { index: number; delimiter: TomlStringDelimiter | null } | null {
  if (delimiter !== null) {
    if ((delimiter === '"' || delimiter === '"""') && text[index] === '\\') {
      return { index: index + 1, delimiter };
    }
    if (delimiter.length === 3) {
      if (text.startsWith(delimiter, index)) {
        // TOML permits one or two quote characters immediately before the closing delimiter.
        const character = delimiter[0];
        let count = 3;
        while (count < 5 && text[index + count] === character) count++;
        return { index: index + count - 1, delimiter: null };
      }
      return { index, delimiter };
    }
    return { index, delimiter: text[index] === delimiter ? null : delimiter };
  }
  if (text.startsWith('"""', index) || text.startsWith("'''", index)) {
    return { index: index + 2, delimiter: text.slice(index, index + 3) as '"""' | "'''" };
  }
  if (text[index] === '"' || text[index] === "'") {
    return { index, delimiter: text[index] as '"' | "'" };
  }
  return null;
}

/** A header's trailing comment is not part of its name; quoted hashes are. */
export function stripTomlComment(line: string): string {
  let delimiter: TomlStringDelimiter | null = null;
  for (let index = 0; index < line.length; index++) {
    const stepped = stepTomlString(line, index, delimiter);
    if (stepped !== null) {
      index = stepped.index;
      delimiter = stepped.delimiter;
    } else if (line[index] === '#') {
      return line.slice(0, index);
    }
  }
  return line;
}

export interface ScannedTomlLine {
  uncommented: string;
  startedInMultiline: boolean;
  startedInContainer: boolean;
}

/** Scan lines once for multiline strings, multiline containers (`[`/`{`), and `#` comments. */
export function scanTomlLines(lines: string[]): { lines: ScannedTomlLine[]; unclosed: boolean } {
  let multiline: '"""' | "'''" | null = null;
  let arrayDepth = 0;
  let braceDepth = 0;
  const scanned = lines.map((line) => {
    const startedInMultiline = multiline !== null;
    const startedInContainer = arrayDepth > 0 || braceDepth > 0;
    const trackDelimiters = startedInContainer || !/^\s*\[/.test(line);
    let delimiter: TomlStringDelimiter | null = multiline;
    let commentStart = -1;
    for (let index = 0; index < line.length; index++) {
      const stepped = stepTomlString(line, index, delimiter);
      if (stepped !== null) {
        index = stepped.index;
        delimiter = stepped.delimiter;
        continue;
      }
      const char = line[index];
      if (char === '#') {
        commentStart = index;
        break;
      }
      if (trackDelimiters) {
        if (char === '[') arrayDepth++;
        else if (char === ']' && arrayDepth > 0) arrayDepth--;
        else if (char === '{') braceDepth++;
        else if (char === '}' && braceDepth > 0) braceDepth--;
      }
    }
    multiline = delimiter === '"""' || delimiter === "'''" ? delimiter : null;
    return {
      uncommented: commentStart === -1 ? line : line.slice(0, commentStart),
      startedInMultiline,
      startedInContainer,
    };
  });
  return { lines: scanned, unclosed: multiline !== null || arrayDepth > 0 || braceDepth > 0 };
}

/** Preserve line indices while excluding multiline string and container continuations from table/key recognition. */
export function tomlStructuralLines(lines: string[]): string[] {
  return scanTomlLines(lines).lines.map((entry) => (
    entry.startedInMultiline || entry.startedInContainer ? '' : entry.uncommented
  ));
}

/** Read semantic key names without changing their spelling in the user's document. */
export function tomlKeyPath(input: string): { keys: string[]; rest: string } | null {
  const keys: string[] = [];
  const escapes: Record<string, string> = { '"': '"', '\\': '\\', b: '\b', t: '\t', n: '\n', f: '\f', r: '\r' };
  while (true) {
    const part = /^[ \t]*(?:([A-Za-z0-9_-]+)|"((?:[^"\\\r\n]|\\(?:["\\btnfr]|u[\da-fA-F]{4}|U[\da-fA-F]{8}))*)"|'([^'\r\n]*)')[ \t]*/.exec(input);
    if (!part) return null;
    let invalidEscape = false;
    const name = part[1] ?? part[3] ?? part[2].replace(
      /\\(?:u([\da-fA-F]{4})|U([\da-fA-F]{8})|(["\\btnfr]))/g,
      (_escape, short: string | undefined, long: string | undefined, simple: string) => {
        if (!short && !long) return escapes[simple];
        const codePoint = Number.parseInt(short ?? long!, 16);
        // TOML escapes name Unicode scalar values only. A non-scalar escape
        // makes the key malformed like any other: return null below instead
        // of throwing RangeError out of the whole config scan.
        if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
          invalidEscape = true;
          return '';
        }
        return String.fromCodePoint(codePoint);
      },
    );
    if (invalidEscape) return null;
    keys.push(name);
    input = input.slice(part[0].length);
    if (!input.startsWith('.')) return { keys, rest: input };
    input = input.slice(1);
  }
}

export function tomlTableKey(line: string): string | null {
  const table = /^\s*\[(?!\[)(.*)\]\s*$/.exec(line);
  const parsed = table ? tomlKeyPath(table[1]) : null;
  return parsed && !parsed.rest ? JSON.stringify(parsed.keys) : null;
}

/** The key path of a `[table]` or `[[array table]]` header line, or null when the line is neither. */
export function tomlHeaderPath(line: string): string[] | null {
  const header = /^\s*(?:\[\[(.*)\]\]|\[(?!\[)(.*)\])\s*$/.exec(line);
  const parsed = header ? tomlKeyPath(header[1] ?? header[2]) : null;
  return parsed && !parsed.rest ? parsed.keys : null;
}

/** Structural lines as absolute paths, including implicit tables in dotted assignments. */
function* tomlEntries(lines: string[]) {
  let tablePath: string[] | null = [];
  for (const [index, line] of lines.entries()) {
    if (/^\s*\[/.test(line)) {
      const currentTable = tomlTableKey(line);
      tablePath = currentTable === null ? null : JSON.parse(currentTable);
      if (tablePath) yield { path: tablePath, tableDepth: tablePath.length, assignment: null };
      continue;
    }
    if (tablePath === null) continue;
    const parsed = tomlKeyPath(line);
    if (!parsed?.rest.startsWith('=')) continue;
    const assignment = { index, keyEnd: line.length - parsed.rest.length, value: parsed.rest.slice(1).trim() };
    yield { path: [...tablePath, ...parsed.keys], tableDepth: tablePath.length, assignment };
  }
}

/** Read-only paths may extend into inline tables. Keep inline fields out of
 * the installer's line-based assignment offsets. Only split top-level commas:
 * quoted strings, arrays and nested tables can contain their own commas. */
function* inlineFields(value: string) {
  if (!value.startsWith('{') || !value.endsWith('}')) return;
  let start = 1;
  let depth = 0;
  let delimiter: TomlStringDelimiter | null = null;
  for (let index = start; index < value.length; index++) {
    const stepped = stepTomlString(value, index, delimiter);
    if (stepped !== null) {
      index = stepped.index;
      delimiter = stepped.delimiter;
      continue;
    }
    const char = value[index];
    if (char === '{' || char === '[') depth++;
    else if (depth && (char === '}' || char === ']')) depth--;
    else if (!depth && (char === ',' || char === '}')) {
      const field = tomlKeyPath(value.slice(start, index));
      if (field?.rest.startsWith('=')) {
        const fieldValue = field.rest.slice(1);
        const valueStart = index - fieldValue.trimStart().length;
        yield { keys: field.keys, value: fieldValue.trim(), valueStart };
      }
      start = index + 1;
    }
  }
}

export function* tomlConfigPaths(content: string, maxDepth: number) {
  for (const { path, assignment } of tomlEntries(tomlStructuralLines(content.split('\n')))) {
    const pending = [{ path, value: assignment?.value }];
    while (pending.length) {
      const entry = pending.pop()!;
      yield entry;
      if (!entry.value || entry.path.length >= maxDepth) continue;
      for (const field of inlineFields(entry.value)) {
        pending.push({ path: [...entry.path, ...field.keys], value: field.value });
      }
    }
  }
}

/** Locate a key by its absolute path, including assignments in parent tables. */
export function findTomlAssignmentInTable(lines: string[], header: string, key: string): { index: number; keyEnd: number; value: string } | null {
  const tableKey = tomlTableKey(header);
  if (tableKey === null) return null;
  const wantedPath = JSON.stringify([...JSON.parse(tableKey), key]);
  for (const { path, assignment } of tomlEntries(lines)) {
    if (assignment && JSON.stringify(path) === wantedPath) return assignment;
  }
  return null;
}

/** Whether `path` starts with every key of `prefix`. */
function startsWithKeys(path: string[], prefix: string[]): boolean {
  return prefix.length <= path.length && prefix.every((key, index) => key === path[index]);
}

function spellTomlKeys(keys: string[]): string {
  return keys.map(key => (/^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key))).join('.');
}

/** Set `keys` inside an inline table such as `{ web = true }`, keeping its other fields as written. */
function setInlineTomlValue(table: string, keys: string[], literal: string): string {
  for (const field of inlineFields(table)) {
    if (!startsWithKeys(keys, field.keys)) continue;
    const rest = keys.slice(field.keys.length);
    if (rest.length > 0 && !field.value.startsWith('{')) continue;
    const next = rest.length > 0 ? setInlineTomlValue(field.value, rest, literal) : literal;
    return table.slice(0, field.valueStart) + next + table.slice(field.valueStart + field.value.length);
  }
  const separator = /^\{\s*\}$/.test(table) ? ' }' : `, ${table.slice(1).trimStart()}`;
  return `{ ${spellTomlKeys(keys)} = ${literal}${separator}`;
}

/**
 * Set a key of a table that has no `[header]` of its own because the document
 * spells it as dotted keys (`features.web = true`) or as an inline table
 * (`features = { web = true }`). TOML forbids adding a `[features]` header to
 * either, so the key has to go where the table already is. Returns null when
 * the document does not spell the table in one of these ways.
 */
export function setTomlValueInImplicitTable(content: string, header: string, key: string, literal: string): string | null {
  const tableKey = tomlTableKey(header);
  if (tableKey === null) return null;
  const table: string[] = JSON.parse(tableKey);
  const lines = content.split('\n');
  const structuralLines = tomlStructuralLines(lines);

  for (const { path, tableDepth, assignment } of tomlEntries(structuralLines)) {
    if (!assignment) continue;
    const { index, keyEnd, value } = assignment;
    if (value.startsWith('{') && value.endsWith('}') && startsWithKeys(table, path)) {
      const valueStart = structuralLines[index].indexOf('{', keyEnd);
      lines[index] = lines[index].slice(0, valueStart)
        + setInlineTomlValue(value, [...table.slice(path.length), key], literal)
        + lines[index].slice(valueStart + value.length);
      return lines.join('\n');
    }
    if (path.length > table.length && tableDepth < table.length && startsWithKeys(path, table)) {
      // Before the line, not after it: the value may continue on the next lines.
      const eol = lines[index].endsWith('\r') ? '\r' : '';
      lines.splice(index, 0, `${spellTomlKeys([...table.slice(tableDepth), key])} = ${literal}${eol}`);
      return lines.join('\n');
    }
  }
  return null;
}

/** Read the same semantic table/key names that the managed writer updates, inline tables included. */
export function readTomlBooleanInTable(content: string, header: string, key: string): boolean | undefined {
  const tableKey = tomlTableKey(header);
  if (tableKey === null) return undefined;
  const wanted: string[] = [...JSON.parse(tableKey), key];
  for (const { path, value } of tomlConfigPaths(content, wanted.length)) {
    if (value === undefined || path.length !== wanted.length || !startsWithKeys(path, wanted)) continue;
    return value === 'true' ? true : value === 'false' ? false : undefined;
  }
  return undefined;
}
