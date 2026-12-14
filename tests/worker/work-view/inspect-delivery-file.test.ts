import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { writeLibraryZip } from '../../../src/services/media/library-archive.js';
import { inspectDeliveryFile } from '../../../src/services/work-view/inspect-delivery-file.js';
import { requestedFiles, inspectCriteria } from '../../../src/services/work-view/delivery-criteria.js';

const digest = (bytes:Buffer) => createHash('sha256').update(bytes).digest('hex');

it('opens the delivered file by name and independently verifies its native bytes and contents',async()=>{
  const native=Buffer.from('The revised prototype was tested on 42 devices.\n');
  const archive=await writeLibraryZip(new Map([['notes.txt',native]]),4096);
  const ask=requestedFiles('Deliver "notes.txt" to My Work.\nInclude the exact text "42 devices".')[0];
  const inspect=(sha:string)=>inspectDeliveryFile(archive,'library-publication-v1',{title:'notes.txt',contentHash:sha},'notes.txt');
  expect(inspectCriteria(ask,undefined,await inspect(digest(native))).map(f=>f.result)).toEqual(['met','met']);
  expect(inspectCriteria(ask,undefined,await inspect(digest(archive))).map(f=>f.result)).toEqual(['inconclusive','inconclusive']);
  const privateFile=Buffer.from('Prefix <private>42 devices</private>');
  const hidden=await writeLibraryZip(new Map([['notes.txt',privateFile]]),4096);
  expect(await inspectDeliveryFile(hidden,'library-publication-v1',{title:'notes.txt',contentHash:digest(privateFile)},'text file')).toBeUndefined();
});

it('looks inside the exact workbook and verifies tabular data without executing formulas',async()=>{
  const sheet=readFileSync('tests/media/fixtures/library/sample.xlsx');
  const archive=await writeLibraryZip(new Map([['sales.xlsx',sheet]]),1048576);
  const file={title:'sales.xlsx',contentHash:digest(sheet)};
  expect((await inspectDeliveryFile(archive,'library-workbook-v1',file,'spreadsheet'))?.formatEvidence).toContain('worksheet');
  const fake=Buffer.from('Success, the workbook is ready.');
  const fakeArchive=await writeLibraryZip(new Map([['sales.xlsx',fake]]),1024);
  expect(await inspectDeliveryFile(fakeArchive,'library-workbook-v1',{...file,contentHash:digest(fake)},'spreadsheet')).toBeUndefined();
  const csv=Buffer.from('Item,Count\nOrange,9\n');
  const packed=await writeLibraryZip(new Map([['result.csv',csv]]),1024);
  const checked=await inspectDeliveryFile(packed,'library-workbook-v1',{title:'result.csv',contentHash:digest(csv)},'spreadsheet');
  expect(checked?.formatEvidence).toContain('2 rows with 2 columns');
});

it('keeps both criteria in a conversational request for delivery',()=>{
  const [request]=requestedFiles('Please deliver a PDF to my Work Library with two pages and a summary of the survey results.');
  expect(request.library).toBe(true);
  expect(inspectCriteria(request,['page one','page two']).map(f=>[f.criterion,f.result])).toEqual([
    ['Readable PDF','met'], ['Include 2 pages','met'], ['a summary of the survey results','inconclusive'],
  ]);
});

it('requires content evidence for a research report even when the PDF parses',()=>{
  const [request]=requestedFiles('Deliver a research PDF in My Work.');
  expect(inspectCriteria(request,['Bus timetable. Monday to Friday.']).map(f=>f.result)).toEqual(['met','inconclusive']);
});
