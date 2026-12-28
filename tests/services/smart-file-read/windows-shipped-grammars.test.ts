import { afterAll, beforeAll, describe, expect } from 'bun:test';
import { parseFile } from '../../../src/services/smart-file-read/parser.js';
import { nativeTest } from './native-prerequisite.js';

// On Windows the tree-sitter CLI compiles grammars with Visual Studio's compiler,
// which most machines don't have (#1247). CC names the compiler it runs, so a
// program that doesn't exist stands in for such a machine.
describe.skipIf(process.platform !== 'win32')('grammars on Windows without a C compiler', () => {
  const compiler = process.env.CC;
  beforeAll(() => {
    process.env.CC = 'no-such-compiler';
  });
  afterAll(() => {
    if (compiler === undefined) delete process.env.CC;
    else process.env.CC = compiler;
  });

  // Every language whose package ships a Windows build: all but Kotlin, SQL and Pascal.
  nativeTest.each([
    ['orders.js', 'export function total(orders) { return orders.length; }\n', 'total'],
    ['orders.ts', 'export interface Order { id: number }\n', 'Order'],
    ['orders.tsx', 'export function Orders() { return <ul />; }\n', 'Orders'],
    ['orders.py', 'class Orders:\n    pass\n', 'Orders'],
    ['orders.go', 'package orders\n\nfunc Total() int { return 0 }\n', 'Total'],
    ['orders.rs', 'pub struct Order { id: u32 }\n', 'Order'],
    ['orders.rb', 'class Orders\nend\n', 'Orders'],
    ['Orders.java', 'class Orders {}\n', 'Orders'],
    ['orders.c', 'int total(void) { return 0; }\n', 'total'],
    ['orders.cpp', 'class Orders {};\n', 'Orders'],
    ['Orders.swift', 'class Orders {}\n', 'Orders'],
    ['Orders.php', '<?php\nclass Orders {}\n', 'Orders'],
    ['orders.lua', 'function total() end\n', 'total'],
    ['Orders.scala', 'class Orders\n', 'Orders'],
    ['orders.sh', 'total() {\n  echo 0\n}\n', 'total'],
    ['Orders.hs', 'module Orders where\n\ndata Order = Order\n', 'Order'],
    ['orders.zig', 'pub fn total() u32 {\n    return 0;\n}\n', 'total'],
    ['orders.css', '.order { color: red; }\n', '.order'],
    ['orders.scss', '@mixin order { color: red; }\n', 'order'],
    ['orders.toml', '[orders]\ncount = 1\n', 'orders'],
    ['orders.yaml', 'orders: 1\n', 'orders'],
    ['orders.md', '# Orders\n', 'Orders'],
  ])('outlines %s', (file, source, name) => {
    expect(parseFile(source, file).symbols.map(symbol => symbol.name)).toEqual([name]);
  }, 60_000);
});
