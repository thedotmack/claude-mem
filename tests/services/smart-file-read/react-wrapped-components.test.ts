import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const source = `export const Button = React.forwardRef((props, ref) => { button_body(); });
export const Memo = memo(function Inner() { memo_body(); });
const Both = React.memo(forwardRef((props, ref) => { both_body(); }));
export const debounced = debounce(() => {}, 10);
const cached = memo(Button);
const items = list.map((item) => item);
const total = store.memo((s) => s.total);
`;

describe('React forwardRef and memo component outlines', () => {
  for (const extension of ['js', 'ts', 'tsx']) {
    test(`lists and unfolds wrapped .${extension} components, but not other call results`, () => {
      const file = `button.${extension}`;
      expect(parseFile(source, file).symbols.map(symbol => symbol.name)).toEqual(['Button', 'Memo', 'Both']);
      expect(unfoldSymbol(source, file, 'Button')).toContain('button_body');
      expect(unfoldSymbol(source, file, 'Memo')).toContain('memo_body');
      expect(unfoldSymbol(source, file, 'Both')).toContain('both_body');
    }, 120000);
  }
});

test('lists a component with a comment before the function', () => {
  const tsx = `const A = memo(/* why */ () => { a_body(); });`;
  expect(parseFile(tsx, 'a.tsx').symbols.map(symbol => symbol.name)).toEqual(['A']);
}, 120000);

test('lists a shadcn-style typed forwardRef component', () => {
  const tsx = `const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, ...props }, ref) => <input className={className} ref={ref} {...props} />
);`;
  expect(parseFile(tsx, 'input.tsx').symbols.map(symbol => symbol.name)).toEqual(['Input']);
}, 120000);
