import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile } from '../../../src/services/smart-file-read/parser.js';

test('braces in a PHP attribute do not cut the signature of the type below it', () => {
  const source = [
    '<?php',
    "#[Route('/users/{id}', name: 'user')]",
    'final class UserController extends Controller implements Api',
    '{',
    '    public function show(int $id) {}',
    '}',
    "#[Get('/orders/{id}')]",
    'interface Orders extends A, B {}',
    "#[Doc('{x}')]",
    'trait Logs {}',
    "#[Doc('{y}')]",
    'enum Suit: string { case Hearts = "H"; }',
  ].join('\n');
  expect(parseFile(source, 'UserController.php').symbols.map(symbol => symbol.signature)).toEqual([
    "#[Route('/users/{id}', name: 'user')] final class UserController extends Controller implements Api",
    "#[Get('/orders/{id}')] interface Orders extends A, B",
    "#[Doc('{x}')] trait Logs",
    "#[Doc('{y}')] enum Suit: string",
  ]);
}, 120000);
