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

test('equations of one operator stay one function when they mix prefix and infix form', () => {
  const mixed = `module Mixed where

(<+>) [] ys = ys
(x:xs) <+> ys = x : (xs <+> ys)

xs <++> [] = xs
(<++>) xs ys = ys

( |> ) x f = f x
`;
  expect(parseFile(mixed, 'Mixed.hs').symbols.map(symbol => symbol.name)).toEqual(['(<+>)', '<++>', '( |> )']);
  for (const operator of ['<+>', '(<+>)']) {
    expect(unfoldSymbol(mixed, 'Mixed.hs', operator)).toContain('(x:xs) <+> ys = x : (xs <+> ys)');
  }
  expect(unfoldSymbol(mixed, 'Mixed.hs', '<++>')).toContain('(<++>) xs ys = ys');
  for (const operator of ['|>', '(|>)', '( |> )']) {
    expect(unfoldSymbol(mixed, 'Mixed.hs', operator)).toContain('( |> ) x f = f x');
  }
}, 120000);

test('a class operator signature keeps its default however it is spaced', () => {
  const spaced = 'class Join a where\n  ( <+> ) :: a -> a -> a\n  x <+> y = x\n';
  expect(parseFile(spaced, 'Join.hs').symbols[0].children).toHaveLength(1);
  expect(unfoldSymbol(spaced, 'Join.hs', '<+>')).toContain('x <+> y = x');
}, 120000);
