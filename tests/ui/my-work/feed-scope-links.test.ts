import { expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { collectionQuery, readFeedPlace, type WorkDestination } from '../../../src/ui/my-work/src/live/work-feed-view';

const app = resolve(import.meta.dir, '../../../src/ui/my-work');
const require = createRequire(import.meta.url);
const esbuild = require.resolve(`@esbuild/${process.platform}-${process.arch}/${process.platform === 'win32' ? 'esbuild.exe' : 'bin/esbuild'}`);
const compiled = execFileSync(esbuild, [
  '--bundle', '--platform=node', '--format=cjs', '--loader=tsx', '--jsx=automatic', '--tsconfig=tsconfig.app.json',
  '--define:process.env.NODE_ENV="production"',
], {cwd: app, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, input: `
    import { renderToStaticMarkup } from 'react-dom/server';
    import { ScopeDetails } from './src/components/feed-controls';
    const scopes = {projectIds:['sales'], personIds:[], agentIds:[], focusIds:[], instructionIds:[]};
    export const render = destination => renderToStaticMarkup(<ScopeDetails scopes={scopes} destination={destination}/>);
  `});

function followProjectLink(detail: URL, destination: WorkDestination) {
  const module = {exports: {} as {render: (destination: WorkDestination) => string}};
  new Function('window', 'module', 'exports', 'require', compiled)(
    {location: detail}, module, module.exports, require);
  const html = module.exports.render(destination);
  const link = html.match(/<a href="([^"]+)">sales<\/a>/);
  expect(link).toBeTruthy();
  return new URL(link![1].replaceAll('&amp;', '&'));
}

for (const destination of ['feed', 'library'] as const) {
  it(`the ${destination} detail's project link replaces only the selected project`, () => {
    const library = destination === 'library';
    const detail = new URL('https://example.org/work?wfProject=pricing&wfPerson=jules&wfAgent=codex&wfFocus=launch&wfSince=2026-04-01&wfUntil=2026-04-30#sources');
    detail.searchParams.set('view', destination);
    detail.searchParams.set(library ? 'asset' : 'entry', 'opened');
    if (library) detail.searchParams.set('wfType', 'spreadsheet');
    else {
      detail.searchParams.set('wfPerspective', 'custom');
      detail.searchParams.set('wfInstruction', 'price-changes');
    }
    const list = followProjectLink(detail, destination);
    const expected = new URL(detail);
    expected.hash = '';
    expected.searchParams.delete(library ? 'asset' : 'entry');
    expected.searchParams.set('wfProject', 'sales');
    expected.searchParams.sort();
    list.searchParams.sort();
    expect(list.href).toBe(expected.href);
    expect(Object.fromEntries(collectionQuery(readFeedPlace(list).filters, library))).toEqual({
      project:'sales', person:'jules', agent:'codex', focus:'launch',
      since:String(new Date(2026, 3, 1).getTime()), until:String(new Date(2026, 3, 30, 23, 59, 59, 999).getTime()),
      ...(library ? {type:'spreadsheet'} : {instruction:'price-changes'}),
    });
  });
}
