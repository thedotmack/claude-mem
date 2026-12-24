import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const source = `module Ops where

class Join a where
  (<+>) :: a -> a -> a
  x <+> y = x

a <-> b = a - b

(|>) x f = f x

(<.>) = flip (.)
`;

test('operators defined in prefix form are part of the outline', () => {
  expect(parseFile(source, 'Ops.hs').symbols.map(symbol => symbol.name)).toEqual(['Join', '<->', '(|>)', '(<.>)']);
}, 120000);

test('an operator unfolds with or without its parentheses, however it is defined', () => {
  for (const [operator, body] of [['<+>', 'x <+> y = x'], ['<->', 'a <-> b = a - b'], ['|>', '(|>) x f = f x'], ['<.>', '(<.>) = flip (.)']]) {
    expect(unfoldSymbol(source, 'Ops.hs', operator)).toContain(body);
    expect(unfoldSymbol(source, 'Ops.hs', `(${operator})`)).toContain(body);
  }
  expect(unfoldSymbol(source, 'Ops.hs', 'Join.<+>')).toContain('x <+> y = x');
  expect(unfoldSymbol(source, 'Ops.hs', '<*>')).toBeNull();
}, 120000);
