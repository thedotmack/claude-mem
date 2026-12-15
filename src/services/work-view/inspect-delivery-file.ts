import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import type { FeedAsset } from '../../shared/work-feed.js';
import { privateInspectionText } from './inspection-privacy.js';
import { readLibraryZip } from '../media/library-archive.js';

export interface FileContentCheck {
  formatEvidence?: string;
  text?: string;
}

const maxExpanded = 4 * 1024 * 1024;
let active = 0;

/** Read the delivered representation. Only inspect a native file preserved byte
 * for byte in its package. Never execute HTML, workbook formulas or macros. */
export async function inspectDeliveryFile(body:Buffer, recipe:string, asset:Pick<FeedAsset,'title'|'contentHash'>,
  requested:string):Promise<FileContentCheck|undefined> {
  if (!['library-publication-v1','library-workbook-v1'].includes(recipe) || !asset.contentHash ||
      body.length>maxExpanded || active>=2) return;
  active++;
  try {
    const archive=await readLibraryZip(body,maxExpanded);
    const native=archive.get(asset.title);
    if (!native || createHash('sha256').update(native).digest('hex')!==asset.contentHash) return;
    const ext=extname(asset.title).toLowerCase();
    const named=requested===asset.title.toLowerCase();
    if (recipe==='library-publication-v1' && (named || requested==='text file') && ['.txt','.md','.markdown','.log'].includes(ext)) {
      const text=new TextDecoder('utf-8',{fatal:true}).decode(native);
      if (!text.trim() || privateInspectionText([text]) || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(text)) return;
      return {formatEvidence:'Decoded the hash-matched text file as UTF-8.',text};
    }
    if (recipe!=='library-workbook-v1' || (!named && requested!=='spreadsheet')) return;
    if (ext==='.csv' || ext==='.tsv') {
      const text=new TextDecoder('utf-8',{fatal:true}).decode(native);
      // The simple dialect is independently checkable without interpreting formulas.
      if (privateInspectionText([text]) || /[\x00"\uFFFD]/u.test(text)) return;
      const separator=ext==='.csv'?',':'\t';
      const lines=text.trimEnd().split(/\r?\n/u);
      const width=lines[0].split(separator).length;
      if (width<2 || lines.length<2 || !lines.every(line=>line.split(separator).length===width)) return;
      return {formatEvidence:`Read ${lines.length} rows with ${width} columns in the delivered table.`,text};
    }
    if (!['.xlsx','.xlsm'].includes(ext)) return;
    const workbook=await readLibraryZip(native,maxExpanded);
    const rels=workbook.get('xl/_rels/workbook.xml.rels')?.toString('utf8');
    const info=workbook.get('xl/workbook.xml')?.toString('utf8');
    const types=workbook.get('[Content_Types].xml')?.toString('utf8');
    if (!rels || !info || !types || !/<sheet\s[^>]*r:id=/.test(info) || !types.includes('spreadsheetml.worksheet')) return;
    const sheet=[...workbook.keys()].find(key=>/^xl\/worksheets\/sheet\d+\.xml$/.test(key) &&
      rels.includes(key.slice(3)) && /<(?:\w+:)?sheetData\b/.test(workbook.get(key)!.toString('utf8')));
    if (sheet) return {formatEvidence:'Opened the hash-matched workbook and located a worksheet with a cell data section.'};
  } catch { /* Invalid, inaccessible or oversized content cannot verify a criterion. */ }
  finally { active--; }
}
