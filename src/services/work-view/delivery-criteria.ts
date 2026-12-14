import type { FileContentCheck } from './inspect-delivery-file.js';
import { createHash } from 'node:crypto';
import type { CriterionFinding, DeliveryInspection } from '../../shared/delivery-inspection.js';
import { canonicalJson } from '../sync/CanonicalContent.js';
import { isFeedWording } from './work-feed-schema.js';

export const requestTextHash = (text:string) => createHash('sha256').update(text).digest('hex');
export const inspectionDigest = (fact:DeliveryInspection) => requestTextHash(canonicalJson(fact));
type Check = { label:string; section?:string; literal?:string; count?:number; format?:string };
export interface RequestedFile { name?:string; library:boolean; pdf:boolean; needsOwnerApproval?:true; checks:Check[] }

// Cover the whole ask. An unmatched instruction remains an explicit semantic criterion,
// even when every mechanically checkable item passes. Filenames select an item but
// never satisfy a content criterion. Bound both the grammar and the published findings.
export function requestedFiles(text:string): RequestedFile[] {
  const unknown = (line:string): Check => ({label:isFeedWording(line,240) ? line : 'Additional request requirement'});
  const fallback = (): RequestedFile[] => [{pdf:false,library:false,checks:[unknown('Full request and delivery target')]}];
  if (!text || text.length>8192) return fallback();
  const lines = text.split(/\r?\n/u).map(line=>line.trim()).filter(Boolean);
  const files: RequestedFile[] = [];
  let current: RequestedFile | undefined;
  for (const raw of lines) {
    let line = raw.replace(/^(?:[-*•]|\d+[.)])\s+/u,'').replace(/[“”]/gu,'"').trim();
    // A directly addressed approval instruction is a human decision. Preserve
    // any other wording as a content requirement, including a review assigned to the agent.
    const approval=/(?:^|[.!?]\s+|,?\s+and\s+)(?:please\s+)?(?:ask me to approve(?: (?:it|this|the (?:file|report|document|deliverable)))?|(?:ask|wait) for my approval|request my approval)[.!]?$/iu.exec(line);
    if (approval) {
      line=line.slice(0,approval.index).trimEnd();
      if (!line && current) { current.needsOwnerApproval=true; continue; }
    }
    const header = /^(?:please\s+)?(?:deliver|provide|create|prepare|write)\s+(?:(?:a|one)\s+(?:research\s+)?(PDF(?: report)?|document|spreadsheet|slide deck|video|image|audio file|text file|web page)|"([^"/\\]{1,120}\.[A-Za-z0-9]{1,12})")(?:(?:\s+in|\s+to)\s+(?:the\s+)?(My Work(?: Library)?|Library))?(?:\s+(?:with|that includes?|containing)\s+(.+))?[.:]?$/iu.exec(line);
    if (header) {
      const pdf=/^pdf/i.test(header[1] ?? '') || /\.pdf$/i.test(header[2] ?? '');
      current={pdf,name:header[2],library:!!header[3],checks:pdf?[]:[{label:'Verify the requested '+(header[1] ?? 'file format'),format:(header[1] ?? header[2]).toLowerCase()}]};
      if (/\bresearch\s+(?:PDF|document|spreadsheet|slide deck|video|image|audio file|text file|web page)\b/iu.test(line.split('"')[0])) {
        current.checks.push({label:'The deliverable presents research findings'});
      }
      if (approval) current.needsOwnerApproval=true;
      files.push(current);
      if (!header[4]) continue;
      line=header[4].replace(/[.!]$/u,'').trim();
      const counts: Record<string,number>={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};
      const length=/^(?:exactly )?(one|two|three|four|five|six|seven|eight|nine|ten|\d{1,3}) pages?(?: and (.+))?$/iu.exec(line);
      if (length) {
        const count=counts[length[1].toLowerCase()] ?? Number(length[1]);
        current.checks.push({label:`Include ${count} pages`,count});
        if (!length[2]) continue;
        line=length[2];
      }

    }
    if (!current) { current={pdf:false,library:false,checks:[]}; files.push(current); }
    if (approval) current.needsOwnerApproval=true;
    if (!line) continue;
    if (!isFeedWording(line,240)) { current.checks.push(unknown('Additional request requirement')); continue; }
    const section = /^(?:include|add) (?:a |the )?section (?:titled|named|headed) "([^"]+)"(?: (?:containing|with) (?:the )?exact text "([^"]+)")?[.!]?$/iu.exec(line);
    const literal = /^(?:include|contain|quote) (?:the )?exact (?:text|phrase|sentence) "([^"]+)"[.!]?$/iu.exec(line);
    const pages = /^(?:include|provide|use|contain|length\s*:)\s+(?:exactly )?(\d{1,3}) pages?[.!]?$/iu.exec(line);
    current.checks.push(section ? {label:line,section:section[1],literal:section[2]} :
      literal ? {label:line,literal:literal[1]} : pages ? {label:line,count:Number(pages[1])} : unknown(line));
  }
  if (!files.length || files.length>12 || files.some(f=>f.checks.length>14) ||
      (files.length>1 && (files.some(f=>!f.name) || new Set(files.map(f=>f.name)).size!==files.length))) return fallback();
  return files;
}

export function inspectCriteria(file:RequestedFile, pages:string[]|undefined, content?:FileContentCheck): CriterionFinding[] {
  const result: CriterionFinding[] = [];
  if (file.pdf) result.push({criterion:'Readable PDF', result:pages?'met':'inconclusive',
    evidence:pages ? `Parsed ${pages.length} ${pages.length===1?'page':'pages'}.` : 'A complete PDF could not be inspected.'});
  const flattened = pages?.map(page=>page.replace(/\s+/gu,' ').trim());
  for (const check of file.checks) {
    const finding:CriterionFinding={criterion:check.label,result:'inconclusive',evidence:'This requirement needs a semantic inspection.'};
    if (check.format && content?.formatEvidence) {
      finding.result='met';
      finding.evidence=content.formatEvidence;
    } else if (check.literal && !check.section && content?.text !== undefined) {
      const present=content.text.includes(check.literal);
      finding.result=present?'met':'unmet';
      finding.evidence=present?'Matched the exact text in the delivered file.':'The requested text was absent from the complete delivered file.';
    } else if (check.count!==undefined || check.literal || check.section) {
      if (!pages || !flattened) finding.evidence='The PDF text and page structure were unavailable.';
      else if (check.count!==undefined) {
        finding.result=check.count===pages.length?'met':'unmet';
        finding.evidence=`Parsed ${pages.length} pages. The request specifies ${check.count}.`;
      } else {
        const page=pages.findIndex((text,i)=>{
          if (!check.section) return flattened[i].includes(check.literal!);
          const lines=text.split(/\r?\n/u).map(line=>line.trim());
          const heading=lines.indexOf(check.section);
          if (heading<0) return false;
          // A running list of headings alone cannot establish section content.
          const body=lines.slice(heading+1).filter(Boolean);
          if (!body.length || file.checks.some(c=>c.section===body[0])) return false;
          return check.literal ? body[0].replace(/\s+/gu,' ').includes(check.literal)
            : /[.!?]$/.test(body[0]) && body[0].split(/\s+/u).length>=4;
        });
        if (page>=0) {
          finding.result='met';
          finding.evidence=`Matched the requested ${check.section?'heading and adjacent content':'text'} on page ${page+1}.`;
        } else if (flattened.every(Boolean) && !check.section) {
          finding.result='unmet';
          finding.evidence='The requested exact text was absent from the extracted pages.';
        } else if (flattened.every(Boolean) && !pages.some(p=>p.includes(check.section!))) {
          finding.result='unmet';
          finding.evidence='The requested heading was absent from every extracted page.';
        } else finding.evidence='The extracted pages do not establish this requirement.';
      }
    }
    result.push(finding);
  }
  return result;
}
