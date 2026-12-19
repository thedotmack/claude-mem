/**
 * Reading Codex's config.toml by the same semantic table and key names Codex
 * uses, without changing how the user spelled them. Shared by the installer,
 * which also writes these keys, and by the hook, which only reads one.
 */

/** A header's trailing comment is not part of its name; quoted hashes are. */
export function stripTomlComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < line.length; index++) {
    const character = line[index];
    if (quote !== null) {
      if (quote === '"' && character === '\\') index++;
      else if (character === quote) quote = null;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '#') {
      return line.slice(0, index);
    }
  }
  return line;
}

/** Preserve line indices while excluding multiline string contents from table/key recognition. */
export function tomlStructuralLines(lines: string[]): string[] {
  let multiline: '"""' | "'''" | null = null;
  return lines.map((line) => {
    const structural = multiline === null ? stripTomlComment(line) : '';
    let quote: '"' | "'" | null = null;
    for (let index = 0; index < line.length; index++) {
      if (multiline !== null) {
        if (multiline === '"""' && line[index] === '\\') {
          index++;
        } else if (line.startsWith(multiline, index)) {
          // TOML permits one or two quote characters immediately before the closing delimiter.
          const character = multiline[0];
          let count = 3;
          while (count < 5 && line[index + count] === character) count++;
          index += count - 1;
          multiline = null;
        }
      } else if (quote !== null) {
        if (quote === '"' && line[index] === '\\') index++;
        else if (line[index] === quote) quote = null;
      } else if (line[index] === '#') {
        break;
      } else if (line.startsWith('"""', index) || line.startsWith("'''", index)) {
        multiline = line.slice(index, index + 3) as '"""' | "'''";
        index += 2;
      } else if (line[index] === '"' || line[index] === "'") {
        quote = line[index] as '"' | "'";
      }
    }
    return structural;
  });
}

/** Read semantic key names without changing their spelling in the user's document. */
export function tomlKeyPath(input: string): { keys: string[]; rest: string } | null {
  const keys: string[] = [];
  const escapes: Record<string, string> = { '"': '"', '\\': '\\', b: '\b', t: '\t', n: '\n', f: '\f', r: '\r' };
  while (true) {
    const part = /^[ \t]*(?:([A-Za-z0-9_-]+)|"((?:[^"\\\r\n]|\\(?:["\\btnfr]|u[\da-fA-F]{4}|U[\da-fA-F]{8}))*)"|'([^'\r\n]*)')[ \t]*/.exec(input);
    if (!part) return null;
    const name = part[1] ?? part[3] ?? part[2].replace(
      /\\(?:u([\da-fA-F]{4})|U([\da-fA-F]{8})|(["\\btnfr]))/g,
      (_escape, short: string | undefined, long: string | undefined, simple: string) =>
        short || long ? String.fromCodePoint(Number.parseInt(short ?? long!, 16)) : escapes[simple],
    );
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

/** Structural lines as absolute paths, including implicit tables in dotted assignments. */
function* tomlEntries(lines: string[]) {
  let tablePath: string[] | null = [];
  for (const [index, line] of lines.entries()) {
    if (/^\s*\[/.test(line)) {
      const currentTable = tomlTableKey(line);
      tablePath = currentTable === null ? null : JSON.parse(currentTable);
      if (tablePath) yield { path: tablePath, assignment: null };
      continue;
    }
    if (tablePath === null) continue;
    const parsed = tomlKeyPath(line);
    if (!parsed?.rest.startsWith('=')) continue;
    const assignment = { index, keyEnd: line.length - parsed.rest.length, value: parsed.rest.slice(1).trim() };
    yield { path: [...tablePath, ...parsed.keys], assignment };
  }
}

/** Read-only paths may extend into inline tables. Keep inline fields out of
 * the installer's line-based assignment offsets. Only split top-level commas:
 * quoted strings, arrays and nested tables can contain their own commas. */
function* inlineFields(value: string) {
  if (!value.startsWith('{') || !value.endsWith('}')) return;
  let start = 1;
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let index = start; index < value.length; index++) {
    const char = value[index];
    if (quote !== null) {
      if (quote === '"' && char === '\\') index++;
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '{' || char === '[') depth++;
    else if (depth && (char === '}' || char === ']')) depth--;
    else if (!depth && (char === ',' || char === '}')) {
      const field = tomlKeyPath(value.slice(start, index));
      if (field?.rest.startsWith('=')) yield { keys: field.keys, value: field.rest.slice(1).trim() };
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

/** Read the same semantic table/key names that the managed writer updates. */
export function readTomlBooleanInTable(content: string, header: string, key: string): boolean | undefined {
  const assignment = findTomlAssignmentInTable(tomlStructuralLines(content.split('\n')), header, key);
  return assignment?.value === 'true' ? true : assignment?.value === 'false' ? false : undefined;
}
