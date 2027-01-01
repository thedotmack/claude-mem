import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('PHP 8.4 properties with hooks are listed and can be unfolded', () => {
  const source = `<?php
class User {
    private string $first = '';
    /** First and last name. */
    public string $fullName {
        get => $this->first . ' ' . $this->last;
        set(string $value) { $this->first = $value; }
    }
    public function name(): string { return $this->fullName; }
}
interface Named {
    public string $label { get; }
}
`;
  const [user, named] = parseFile(source, 'User.php').symbols;
  // A plain property stays unlisted.
  expect(user.children?.map(symbol => [symbol.kind, symbol.name, symbol.signature])).toEqual([
    ['property', '$fullName', 'public string $fullName'],
    ['method', 'name', 'public function name(): string'],
  ]);
  expect(user.children?.[0].jsdoc).toBe('/** First and last name. */');
  expect(named.children?.map(symbol => symbol.signature)).toEqual(['public string $label']);
  expect(unfoldSymbol(source, 'User.php', '$fullName')).toContain('$this->first = $value;');
}, 120000);
