import { afterAll, expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeTest as test } from './native-prerequisite.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
const root=mkdtempSync(join(tmpdir(),'cm-go-method-search-'));
afterAll(()=>rmSync(root,{recursive:true,force:true}));
writeFileSync(join(root,'store.go'),`package owned
type Store struct {}
${Array.from({length:25},(_,i)=>`func (s Store) Method${i}() {}`).join('\n')}
func StoreCreate() {}
func StoreLoad() {}
func StoreUpdate() {}
func StoreRemove() {}`);
test('does not crowd a capped type search with receiver-owned methods', async()=>{
  const result=await searchCodebase(root,'Store',{maxResults:5});
  expect(result.matchingSymbols.map(s=>s.symbolName)).toEqual(['Store','StoreCreate','StoreLoad','StoreUpdate','StoreRemove']);
},120000);

test('retains a multiline pointer receiver identity through unfold', () => {
  const source = 'package owned\ntype Store struct {}\nfunc (r *\nStore) Reset() {}\n';
  const names = parseFile(source, 'multiline.go').symbols.map(symbol => symbol.name);
  expect(names).toContain('Store.Reset');
  expect(unfoldSymbol(source, 'multiline.go', 'Store.Reset')).toContain('Reset()');
},120000);

const qualifiedRoot=mkdtempSync(join(tmpdir(),'cm-go-qualified-ranking-'));
afterAll(()=>rmSync(qualifiedRoot,{recursive:true,force:true}));
writeFileSync(join(qualifiedRoot,'receivers.go'),`package owned
type Other struct {}
type Store struct {}
func (o Other) Res() {}
func (s Store) Reset() {}
func (s Store) ResetOther() {}`);
test('prioritizes the requested receiver for a capped partial qualified method query',async()=>{
  const result=await searchCodebase(qualifiedRoot,'Store.Res',{maxResults:1});
  expect(result.matchingSymbols.map(s=>s.symbolName)).toEqual(['Store.Reset']);
},120000);
test('prioritizes an exact qualified method over its longer prefix neighbors',async()=>{
  const result=await searchCodebase(qualifiedRoot,'Store.Reset',{maxResults:1});
  expect(result.matchingSymbols.map(s=>s.symbolName)).toEqual(['Store.Reset']);
},120000);

const leafRoot=mkdtempSync(join(tmpdir(),'cm-go-method-leaf-'));
afterAll(()=>rmSync(leafRoot,{recursive:true,force:true}));
writeFileSync(join(leafRoot,'leaf.go'),`package owned
type Store struct {}
type Other struct {}
func (s Store) Reset() {}
func (s Store) Fetch() {}
func (o Other) Reset() {}`);
test('matches a qualified method query on the method name, not on the receiver alone',async()=>{
  const exact=await searchCodebase(leafRoot,'Store.Reset');
  expect(exact.matchingSymbols[0].symbolName).toBe('Store.Reset');
  expect(exact.matchingSymbols.map(s=>s.symbolName)).not.toContain('Store.Fetch');
  // A call copied from code names a variable, not the receiver type.
  const copied=await searchCodebase(leafRoot,'srv.Reset');
  expect(copied.matchingSymbols.map(s=>s.symbolName).sort()).toEqual(['Other.Reset','Store.Reset']);
},120000);

const prefixRoot = mkdtempSync(join(tmpdir(), 'cm-go-receiver-prefix-'));
afterAll(() => rmSync(prefixRoot, { recursive: true, force: true }));
writeFileSync(join(prefixRoot, 'prefix.go'), `package owned
 type Store struct {}
 type Other struct {}
 func (s Store) Reset() {}
 func (s Store) Fetch() {}
 ${Array.from({ length: 12 }, (_, i) => `func (o Other) Distractor${i}() {}`).join('\n')}
 // LookupHint documents the Store. receiver prefix.
 func LookupHint() {}`);

test('keeps receiver-prefix methods ahead of text hints in capped results', async () => {
  const single = await searchCodebase(prefixRoot, 'Store.', { maxResults: 1 });
  expect(single.matchingSymbols).toHaveLength(1);
  expect(single.matchingSymbols[0].symbolName.startsWith('Store.')).toBe(true);
  const pair = await searchCodebase(prefixRoot, 'Store.', { maxResults: 2 });
  expect(pair.matchingSymbols.map(symbol => symbol.symbolName).sort()).toEqual(['Store.Fetch', 'Store.Reset']);
  const broad = await searchCodebase(prefixRoot, 'Store.', { maxResults: 8 });
  expect(broad.matchingSymbols.some(symbol => symbol.symbolName === 'LookupHint')).toBe(true);
  expect(broad.matchingSymbols.some(symbol => symbol.symbolName.startsWith('Other.'))).toBe(false);
}, 120000);

const genericRoot = mkdtempSync(join(tmpdir(), 'cm-go-generic-receiver-'));
afterAll(() => rmSync(genericRoot, { recursive: true, force: true }));
writeFileSync(join(genericRoot, 'types.go'), `package owned
type FileStore struct{}
type Store[T any] struct{}`);
writeFileSync(join(genericRoot, 'methods.go'), `package owned
func (FileStore) Reset() {}
func (s Store[T]) Reset() {}
func (s *Store[T]) Save() {}`);

test('finds generic Go methods by the plain receiver prefix', async () => {
  const result = await searchCodebase(genericRoot, 'Store.', { maxResults: 2 });
  expect(result.matchingSymbols.map(s => s.symbolName).sort()).toEqual(['Store[T].Reset', 'Store[T].Save']);
}, 120000);

test('ranks the requested generic Go receiver ahead of a similar name', async () => {
  for (const query of ['Store.Reset', 'store.res', 'Store[T].Reset']) {
    const result = await searchCodebase(genericRoot, query, { filePattern: 'methods.go', maxResults: 1 });
    expect(result.matchingSymbols[0]?.symbolName).toBe('Store[T].Reset');
  }
}, 120000);
