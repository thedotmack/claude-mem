import { spawn } from 'node:child_process';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { privateInspectionText } from './inspection-privacy.js';
import { libraryNativeTool } from '../media/library-native-tools.js';

// Bound live parser work and output. No waiting queue, disk extracts, backend
// requests or recovery. A damaged PDF repaired by Poppler emits a diagnostic
// and cannot establish the absence of a required page.
let inspecting = 0;
export async function inspectDeliveryPdf(bytes:Buffer):Promise<string[]|undefined> {
  if (inspecting>=2 || bytes.length>32*1024*1024 || !bytes.subarray(0,5).equals(Buffer.from('%PDF-'))) return;
  inspecting++;
  let cwd:string|undefined;
  try {
    cwd=await mkdtemp(join(tmpdir(),'cmem-delivery-'));
    const file=join(cwd,'source.pdf');
    await writeFile(file,bytes,{mode:0o600});
    return await new Promise(resolve=>{
      const child=spawn(libraryNativeTool('pdftotext'),['-enc','UTF-8','-layout',file,'-'],{
        cwd,windowsHide:true,stdio:['ignore','pipe','pipe'],env:sanitizeEnv({
          PATH:process.env.PATH,LANG:'C.UTF-8',HOME:cwd,...(process.platform==='win32' && {SystemRoot:process.env.SystemRoot}),
        }),
      });
      const chunks:Buffer[]=[];
      let bytesRead=0, damaged=false;
      const stop=()=>{ damaged=true; child.kill('SIGKILL'); };
      const timeout=setTimeout(stop,5000);
      child.stdout.on('data',(chunk:Buffer)=>{
        bytesRead+=chunk.length;
        if (bytesRead>256*1024) stop();
        else chunks.push(chunk);
      });
      child.stderr.on('data',stop);
      child.once('error',()=>{damaged=true;});
      child.once('close',code=>{
        clearTimeout(timeout);
        if (code!==0 || damaged || !chunks.length) { resolve(undefined); return; }
        const text=Buffer.concat(chunks).toString('utf8');
        if (!text.endsWith('\f') || text.includes('\uFFFD')) { resolve(undefined); return; }
        const pages=text.slice(0,-1).split('\f');
        resolve(pages.length<=256 && !privateInspectionText(pages) ? pages : undefined);
      });
    });
  } catch { return; }
  finally { if (cwd) await rm(cwd,{recursive:true,force:true}).catch(()=>{}); inspecting--; }
}
