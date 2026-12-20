import {searchCodebase, formatSearchResults} from '../../src/services/smart-file-read/search';
import {treeSitterCliUnavailableMessage} from '../../src/services/smart-file-read/tree-sitter-bin-path';
import {SessionSearch} from '../../src/services/sqlite/SessionSearch';
import {Database} from 'bun:sqlite';
import {homedir} from 'node:os';
const payload = JSON.parse(await Bun.stdin.text());
const result = [];
if (payload.mode==='code' || payload.mode==='portfolio-code'){
  const unavailable=treeSitterCliUnavailableMessage();
  if(unavailable) throw Error(unavailable);
  for (const {dir,q} of payload.cases){
    const start=performance.now();
    const r=await searchCodebase(dir,q,{maxResults:20});
    const text=formatSearchResults(r,q);
    if(!r.totalSymbolsFound && payload.mode==='code') throw Error('No symbols extracted in '+dir);
    result.push({ms:performance.now()-start,text,paths:[...new Set([...r.matchingSymbols,...r.matchingFiles].map(f=>f.filePath))]});
  }
} else {
  const db=new Database(homedir()+'/.claude-mem/claude-mem.db',{readonly:true});
  const search=new SessionSearch(db,{readOnly:true});
  for(const {q,project,end} of payload.cases){
    const rows=search.searchObservations(q,{project,limit:10,dateRange:{end}});
    result.push(rows.map(r=>({id:r.id,title:r.title,epoch:r.created_at_epoch})));
  }
}
process.stdout.write(JSON.stringify(result));
