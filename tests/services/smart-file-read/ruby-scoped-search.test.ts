import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';

test('a Ruby class is found by the name its callers write', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ruby-scoped-search-'));
  try {
    writeFileSync(join(root, 'nested.rb'), [
      'module Billing', '  class Invoice', '    def total; end', '    def self.open; end', '  end', 'end',
    ].join('\n'));
    writeFileSync(join(root, 'joined.rb'), 'class Shipping::Parcel\n  def weigh; end\nend\n');
    const names = async (query: string) => (await searchCodebase(root, query)).matchingSymbols.map(symbol => symbol.symbolName);
    expect(await names('Billing::Invoice')).toEqual(['Billing.Invoice']);
    expect(await names('::Billing::Invoice')).toEqual(['Billing.Invoice']);
    expect(await names('Billing::Invoice#total')).toEqual(['Billing.Invoice#total']);
    expect(await names('Billing::Invoice.open')).toEqual(['Billing.Invoice.open']);
    expect(await names('Shipping::Parcel')).toEqual(['Shipping::Parcel']);
    expect(await names('Shipping::Parcel#weigh')).toEqual(['Shipping::Parcel#weigh']);
    expect(await names('Other::Invoice')).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
