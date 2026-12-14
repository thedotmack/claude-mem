var __CM_FILENAME__ = typeof __filename !== "undefined" ? __filename : require("node:path").resolve(process.argv[1] || "");
var __CM_DIRNAME__ = typeof __dirname !== "undefined" ? __dirname : require("node:path").dirname(__CM_FILENAME__);
var __IMPORT_META_URL__ = require("node:url").pathToFileURL(__CM_FILENAME__).href;
"use strict";var It=Object.defineProperty;var Jn=Object.getOwnPropertyDescriptor;var zn=Object.getOwnPropertyNames;var Qn=Object.prototype.hasOwnProperty;var Zn=(s,e)=>{for(var t in e)It(s,t,{get:e[t],enumerable:!0})},eo=(s,e,t,r)=>{if(e&&typeof e=="object"||typeof e=="function")for(let n of zn(e))!Qn.call(s,n)&&n!==t&&It(s,n,{get:()=>e[n],enumerable:!(r=Jn(e,n))||r.enumerable});return s};var to=s=>eo(It({},"__esModule",{value:!0}),s);var ba={};Zn(ba,{SessionStore:()=>ps,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS:()=>qn,rollupObservationFileLists:()=>Vn,splitTurnDiscoveryTokens:()=>ls});module.exports=to(ba);var so=new Set,ro=0;function re(s,e,t="additive",r){ro++;for(let n of so)n({scope:s,reason:e,kind:t,...r?{changes:r}:{}})}var us=require("bun:sqlite"),be=require("crypto");var v=require("path"),Is=require("os"),ze=require("fs"),Ls=require("url");var fs=require("fs"),Os=require("os"),Dt=require("path");var C=require("fs"),Ts=require("crypto"),$=require("path");var no=null;function oo(s){return(no??process.stderr.write.bind(process.stderr))(s)}function pe(s){oo(s)}var Ma=Promise.resolve();var Lt=process.platform==="win32";function De(s){return s.replace(/^\uFEFF/,"")}function bt(s){return JSON.parse(De(s))}function Me(s){return bt((0,C.readFileSync)(s,"utf-8"))}function io(s){(0,C.existsSync)(s)||(0,C.mkdirSync)(s,{recursive:!0})}function Ss(s){try{return(0,C.realpathSync)(s)}catch(e){if(e.code!=="ENOENT")throw e;let t=(0,$.dirname)(s);return t===s?s:(0,$.join)(Ss(t),(0,$.basename)(s))}}function ao(s){let e=s,t=new Set;try{for(;(0,C.lstatSync)(e).isSymbolicLink();){let r=(0,$.resolve)(e);if(t.has(r))throw Object.assign(new Error(`Symlink loop at ${e}`),{code:"ELOOP"});t.add(r);try{return(0,C.realpathSync)(e)}catch(n){if(n.code!=="ENOENT")throw n;let o=n instanceof Error?n:new Error(String(n));pe(`claude-mem: realpathSync failed for ${e}, resolving symlink manually: ${o.message}
`);let i=(0,C.readlinkSync)(e);e=(0,$.resolve)(Ss((0,$.dirname)((0,$.resolve)(e))),i)}}}catch(r){if(r.code!=="ENOENT")throw r}return e}var _o=new Set(["EPERM","EBUSY","EACCES"]),ms=[10,20,40,80,160,320];function Eo(s){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,s)}function co(s,e,t=C.renameSync,r=Lt){if(!r)return t(s,e);for(let n=0;;n++)try{t(s,e);return}catch(o){let i=o.code??"";if(n>=ms.length||!_o.has(i))throw o;Eo(ms[n])}}function uo(s,e,t={}){let r=ao(s);io((0,$.dirname)(r));let n=(0,$.dirname)(r),o=(0,$.basename)(r),i=(0,$.join)(n,`.${o}.${process.pid}.${(0,Ts.randomBytes)(6).toString("hex")}.tmp`),a=t.mode;if(a===void 0)try{a=(0,C.statSync)(r).mode&511}catch{}let _;try{_=a!==void 0?(0,C.openSync)(i,"wx",a):(0,C.openSync)(i,"wx"),a!==void 0&&!Lt&&(0,C.fchmodSync)(_,a);let d=0;for(;d<e.length;){let E=(0,C.writeSync)(_,e,d,e.length-d);if(E===0)throw new Error(`writeSync stalled at ${d}/${e.length} bytes`);d+=E}if((0,C.fsyncSync)(_),(0,C.closeSync)(_),_=void 0,co(i,r),!Lt){let E;try{E=(0,C.openSync)(n,"r"),(0,C.fsyncSync)(E)}catch(c){let p=c instanceof Error?c:new Error(String(c));pe(`claude-mem: directory fsync failed for ${n}: ${p.message}
`)}finally{if(E!==void 0)try{(0,C.closeSync)(E)}catch{}}}}catch(d){if(_!==void 0)try{(0,C.closeSync)(_)}catch{}try{(0,C.unlinkSync)(i)}catch{}throw d}}function W(s,e,t={}){uo(s,Buffer.from(JSON.stringify(e,null,2)+`
`,"utf-8"),t)}var As=require("os"),Rs=require("path");function q(s,e=process.platform,t=(0,As.homedir)()){return typeof s!="string"||s.length===0?s:s==="~"?t:s.startsWith("~/")||e==="win32"&&s.startsWith("~\\")?(0,Rs.join)(t,s.slice(2)):s}var Ns=s=>s!==null&&typeof s=="object"&&!Array.isArray(s);function Ct(s){let e=s.env;return Ns(e)&&Object.keys(e).some(t=>t.startsWith("CLAUDE_MEM_"))?"nested":"flat"}function de(s){return Ct(s)==="nested"?s.env:s}function gs(s){return Ct(s)!=="nested"?s:Object.fromEntries(Object.entries(s).filter(([e])=>!e.startsWith("CLAUDE_MEM_")))}function Mt(){if(process.env.CLAUDE_MEM_DATA_DIR)return q(process.env.CLAUDE_MEM_DATA_DIR);let s=(0,Dt.join)((0,Os.homedir)(),".claude-mem"),e=(0,Dt.join)(s,"settings.json");try{if((0,fs.existsSync)(e)){let t=Me(e);if(t===null||typeof t!="object"||Array.isArray(t))return s;let r=de(t);if(typeof r.CLAUDE_MEM_DATA_DIR=="string"&&r.CLAUDE_MEM_DATA_DIR)return q(r.CLAUDE_MEM_DATA_DIR)}}catch{}return s}function lo(){return typeof __CM_DIRNAME__<"u"?__CM_DIRNAME__:(0,v.dirname)((0,Ls.fileURLToPath)(__IMPORT_META_URL__))}var Ka=lo(),U=Mt(),po=(0,v.join)((0,Is.homedir)(),".claude"),mo=process.env.CLAUDE_CONFIG_DIR||po,qa=(0,v.join)(mo,"plugins","marketplaces","thedotmack"),To=(0,v.join)(U,"logs"),Qe=(0,v.join)(U,"settings.json"),bs="claude-mem.db";var yt=(0,v.join)(U,bs),So=(0,v.join)(U,"observer-sessions"),ne=(0,v.basename)(So);var hs=448;function ye(s){if((0,ze.mkdirSync)(s,{recursive:!0,mode:hs}),process.platform!=="win32")try{(0,ze.chmodSync)(s,hs)}catch{}}var vt={dataDir:()=>U,workerPid:()=>(0,v.join)(U,"worker.pid"),workerHeartbeat:()=>(0,v.join)(U,"worker-heartbeat.json"),serverPid:()=>(0,v.join)(U,".server-beta.pid"),serverPort:()=>(0,v.join)(U,".server-beta.port"),serverRuntime:()=>(0,v.join)(U,".server-beta.runtime.json"),settings:()=>(0,v.join)(U,"settings.json"),database:()=>(0,v.join)(U,bs),backups:()=>(0,v.join)(U,"backups","auto"),pendingRestore:()=>(0,v.join)(U,"backups","restore-pending.json"),lastRestore:()=>(0,v.join)(U,"backups","last-restore.json"),combinedCerts:()=>(0,v.join)(U,"combined_certs.pem"),transcriptsConfig:()=>(0,v.join)(U,"transcript-watch.json"),transcriptsState:()=>(0,v.join)(U,"transcript-watch-state.json"),corpora:()=>(0,v.join)(U,"corpora"),supervisorRegistry:()=>(0,v.join)(U,"supervisor.json"),envFile:()=>(0,v.join)(U,".env"),logsDir:()=>To};var H=require("fs"),Ze=require("path");var kt=(o=>(o[o.DEBUG=0]="DEBUG",o[o.INFO=1]="INFO",o[o.WARN=2]="WARN",o[o.ERROR=3]="ERROR",o[o.SILENT=4]="SILENT",o))(kt||{});function Ao(s){let e=(s||"INFO").toString().toUpperCase(),t=kt[e];return typeof t=="number"?t:1}var Ut=null;function ee(s){return s.replace(/\r/g,"\\r").replace(/\n/g,"\\n")}function Ro(s){return"  "+s.replace(/\r/g,"\\r").replace(/\n(?![ \t]+at )/g,"\\n")}var wt=class{level=null;useColor;logFilePath=null;logFileInitialized=!1;logFileDate=null;logFd=null;constructor(){this.useColor=process.stdout.isTTY??!1}ensureLogFileInitialized(){let e=new Date().toISOString().split("T")[0];if(this.logFileInitialized&&this.logFileDate===e)return;let t=this.logFileDate!==e;this.closeLogFd(),this.logFileInitialized=!1,this.logFileDate=e;try{let r=vt.logsDir();(0,H.existsSync)(r)||ye(r),this.logFilePath=(0,Ze.join)(r,`claude-mem-${e}.log`),this.logFileInitialized=!0}catch(r){t&&console.error("[LOGGER] Failed to initialize log file:",r instanceof Error?r.message:String(r)),this.logFilePath=null}}closeLogFd(){if(this.logFd!==null){try{(0,H.closeSync)(this.logFd)}catch{}this.logFd=null}}appendLine(e,t){if(this.logFd!==null){let r=!1;try{let n=(0,H.fstatSync)(this.logFd),o=(0,H.statSync)(e);r=n.ino===o.ino&&n.dev===o.dev}catch{}r||this.closeLogFd()}this.logFd===null&&((0,H.mkdirSync)((0,Ze.dirname)(e),{recursive:!0}),this.logFd=(0,H.openSync)(e,"a"));try{let r=Buffer.from(t,"utf8");for(;r.length>0;){let n=(0,H.writeSync)(this.logFd,r);if(n<=0)throw new Error("log write accepted 0 bytes");r=r.subarray(n)}}catch(r){throw this.closeLogFd(),r}}getLevel(){if(this.level===null)try{let e=vt.settings();if((0,H.existsSync)(e)){let t=de(Me(e));this.level=Ao(t.CLAUDE_MEM_LOG_LEVEL)}else this.level=1}catch(e){console.error("[LOGGER] Failed to load log level from settings:",e instanceof Error?e.message:String(e)),this.level=1}return this.level}safeStringify(e,t,r=6){let n=new WeakSet,o=(i,a)=>{if(typeof i=="bigint")return`${i}n`;if(i===null||typeof i!="object")return i;let _=i.toJSON,d=typeof _=="function"?_.call(i):i;if(typeof d=="bigint")return`${d}n`;if(d===null||typeof d!="object")return d;if(n.has(d))return"[Circular]";if(a>=r)return Array.isArray(d)?"[Array]":"[Object]";n.add(d);try{if(Array.isArray(d))return d.map(c=>o(c,a+1));let E={};for(let c of Object.keys(d))try{E[c]=o(d[c],a+1)}catch{E[c]="[unreadable]"}return E}finally{n.delete(d)}};try{return JSON.stringify(o(e,0),null,t)??String(e)}catch{return Array.isArray(e)?`[${e.length} items]`:"[unserializable]"}}formatData(e){if(e==null)return"";if(typeof e=="string")return e;if(typeof e=="number"||typeof e=="boolean")return e.toString();if(typeof e=="object"){if(e instanceof Error)return this.getLevel()===0?`${e.message}
${e.stack}`:e.message;if(Array.isArray(e))return`[${e.length} items]`;let t=Object.keys(e);return t.length===0?"{}":t.length<=3?this.safeStringify(e):`{${t.length} keys: ${t.slice(0,3).join(", ")}...}`}return String(e)}formatTool(e,t){if(!t)return e;let r=t;if(typeof t=="string")try{r=JSON.parse(t)}catch{r=t}if(r===null)return e;if(e==="Bash"&&r.command)return`${e}(${r.command})`;if(r.file_path)return`${e}(${r.file_path})`;if(r.notebook_path)return`${e}(${r.notebook_path})`;if(e==="Glob"&&r.pattern)return`${e}(${r.pattern})`;if(e==="Grep"&&r.pattern)return`${e}(${r.pattern})`;if(r.url)return`${e}(${r.url})`;if(r.query)return`${e}(${r.query})`;if(e==="Task"){if(r.subagent_type)return`${e}(${r.subagent_type})`;if(r.description)return`${e}(${r.description})`}return e==="Skill"&&r.skill?`${e}(${r.skill})`:e==="LSP"&&r.operation?`${e}(${r.operation})`:e}formatTimestamp(e){let t=e.getFullYear(),r=String(e.getMonth()+1).padStart(2,"0"),n=String(e.getDate()).padStart(2,"0"),o=String(e.getHours()).padStart(2,"0"),i=String(e.getMinutes()).padStart(2,"0"),a=String(e.getSeconds()).padStart(2,"0"),_=String(e.getMilliseconds()).padStart(3,"0");return`${t}-${r}-${n} ${o}:${i}:${a}.${_}`}log(e,t,r,n,o){if(e<this.getLevel())return;this.ensureLogFileInitialized();let i=this.formatTimestamp(new Date),a=kt[e].padEnd(5),_=t.padEnd(6),d="";n?.correlationId?d=`[${ee(String(n.correlationId))}] `:n?.sessionId&&(d=`[session-${ee(String(n.sessionId))}] `);let E="";o!=null&&(o instanceof Error?(E=` ${ee(o.message)}`,this.getLevel()===0&&o.stack&&(E+=`
${Ro(o.stack)}`)):this.getLevel()===0&&typeof o=="object"?E=`
`+this.safeStringify(o,2):E=" "+ee(this.formatData(o)));let c="";if(n){let{sessionId:m,memorySessionId:f,correlationId:I,...h}=n;Object.keys(h).length>0&&(c=` {${Object.entries(h).map(([A,M])=>typeof M!="object"||M===null||M instanceof Error||M instanceof Date?`${ee(A)}=${ee(String(M))}`:`${ee(A)}=${ee(Array.isArray(M)?this.safeStringify(M):this.formatData(M))}`).join(", ")}}`)}let p=`[${i}] [${a}] [${_}] ${d}${ee(r)}${c}${E}`;if(this.logFilePath)try{this.appendLine(this.logFilePath,p+`
`)}catch(m){let f=m instanceof Error?m:new Error(String(m));pe(`[LOGGER] Failed to write to log file: ${f.message}
${f.stack??""}
`)}else pe(p+`
`)}debug(e,t,r,n){this.log(0,e,t,r,n)}info(e,t,r,n){this.log(1,e,t,r,n)}warn(e,t,r,n){this.log(2,e,t,r,n)}setErrorSink(e){Ut=e}error(e,t,r,n){this.log(3,e,t,r,n),this.routeErrorToSink(t,r,n)}routeErrorToSink(e,t,r){try{if(!Ut||!(r instanceof Error))return;Ut(r)}catch{}}dataIn(e,t,r,n){this.info(e,`\u2192 ${t}`,r,n)}dataOut(e,t,r,n){this.info(e,`\u2190 ${t}`,r,n)}success(e,t,r,n){this.info(e,`\u2713 ${t}`,r,n)}failure(e,t,r,n){this.error(e,`\u2717 ${t}`,r,n)}},u=new wt;var Cs=require("node:crypto");function Ds(s,e,t,r){return"history-"+(0,Cs.createHash)("sha256").update(JSON.stringify([s,e,t,r])).digest("hex")}function Ms(s,e){return e===s||e.startsWith(s+"-")}function Y(s){let e=s.projects?.length?s.projects:s.project?[s.project]:[];return[...new Set(e.filter(t=>t.trim().length>0))]}function J(s,e,t){let r=e.map(()=>"?").join(",");return t.includeMerged?{sql:`(${s}.project COLLATE NOCASE IN (${r}) OR ${s}.merged_into_project COLLATE NOCASE IN (${r}))`,params:[...e,...e]}:{sql:`${s}.project COLLATE NOCASE IN (${r})`,params:[...e]}}function ve(s){return s.replace(/[A-Z]/g,e=>e.toLowerCase())}function Ue(s,e,{includeStoredSpellings:t=!0}={}){let r=Y({projects:e});return r.length===0?[]:s.transaction(()=>{let n=new Set(r),o=new Set(r.map(ve));for(;;){let i=!1;for(let a of No(s,[...n],t)){let _=ve(a);(t||!o.has(_))&&n.add(a),o.has(_)||(o.add(_),i=!0)}if(!i)return[...n]}})()}function No(s,e,t){let r=e.map((i,a)=>`?${a+1}`).join(","),n=t?[`SELECT DISTINCT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT project FROM observations WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT project FROM session_summaries WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${r})`]:[];n.push(`SELECT candidates.key FROM (
        SELECT DISTINCT project AS key FROM observations WHERE merged_into_project COLLATE NOCASE IN (${r})
        UNION
        SELECT DISTINCT project AS key FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${r})
      ) candidates
      WHERE candidates.key COLLATE NOCASE NOT IN (${r})
        AND NOT EXISTS (
        SELECT 1 FROM observations
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM observations WHERE merged_into_project COLLATE NOCASE IN (${r})
        )
      ) AND NOT EXISTS (
        SELECT 1 FROM session_summaries
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${r})
        )
      )`);let o=s.prepare(n.join(" UNION "));try{return o.all(...e).map(a=>a.key)}finally{o.finalize()}}function we(s,e,t){let r=Y(e);if(r.length>0)return J(s,r,t);if(e.viewerSearch)return{sql:`${s}.project != ?`,params:[ne]}}function xt(s,e){let t=e.viewerSearch?Ue(s,Y(e)):e.projects;return we("s",{...e,projects:t},{includeMerged:!1})}var ke=1e12;function z(s){return`CASE WHEN ${s} < ${ke} THEN ${s} * 1000 ELSE ${s} END`}var Ft=z("up.created_at_epoch"),ys=`(${Ft} + ${1e4})`;function vs(s){let e=s==="seconds",t=e?`(${Ft} / 1000.0)`:Ft,r=e?`(${ys} / 1000.0)`:ys;return`
    SELECT 1
    FROM user_prompts duplicate
    WHERE duplicate.native_prompt_id IS NULL
      AND duplicate.session_db_id = up.session_db_id
      AND duplicate.prompt_text = up.prompt_text
      AND duplicate.created_at_epoch ${e?"<":">="} ${ke}
      AND duplicate.created_at_epoch BETWEEN ${t} AND ${r}
      AND (duplicate.created_at_epoch > ${t} OR duplicate.id > up.id)`}var xe=`
  (up.native_prompt_id IS NOT NULL OR NOT EXISTS (
    ${vs("milliseconds")}
    UNION ALL
    ${vs("seconds")}
  ))
`;var fo={hasToolError:!1,validationIssueCount:0};function Oo(s){let e=s;if(typeof e=="string"){if(!e.trim())return null;try{e=JSON.parse(e)}catch{return null}}return e===null||typeof e!="object"||Array.isArray(e)?null:e}function ho(s){return typeof s=="number"&&Number.isSafeInteger(s)&&s>0?s:0}function Pt(s){let e=`${s}.metadata`,t=`json_extract(${e}, '$.validationIssueCount')`;return`(CASE WHEN json_valid(${e}) THEN (
    CASE WHEN json_type(${e}) = 'object' THEN (
      (json_type(${e}, '$.is_error') = 'true' AND json_extract(${e}, '$.is_error') = 1)
      OR (json_type(${e}, '$.validationIssues') = 'array' AND json_array_length(${e}, '$.validationIssues') > 0)
      OR (
        json_type(${e}, '$.validationIssueCount') IN ('integer', 'real')
        AND ${t} > 0
        AND ${t} <= ${Number.MAX_SAFE_INTEGER}
        AND CAST(${t} AS INTEGER) = ${t}
      )
    ) ELSE 0 END
  ) ELSE 0 END)`}function $t(s){let e=Oo(s);if(!e)return{...fo};let t=Array.isArray(e.validationIssues)?e.validationIssues.length:0,r=t>0?t:ho(e.validationIssueCount);return{hasToolError:e.is_error===!0||r>0,validationIssueCount:r}}var et=require("crypto");function Ht(s){return typeof s=="string"&&s.trim()!==""}function ws(s,e,t){let r=[s||"",e||"",t||""];return r.some(n=>n.includes("\0"))?"tuple-"+(0,et.createHash)("sha256").update(JSON.stringify(r)).digest("hex"):Bt(s,e,t)}function Bt(s,e,t){return(0,et.createHash)("sha256").update([s||"",e||"",t||""].join("\0")).digest("hex").slice(0,16)}function Us(s){if(typeof s!="string")return s??[];try{return JSON.parse(s)}catch{return s}}function me(s,e){return"details-"+(0,et.createHash)("sha256").update(JSON.stringify([s,e.type,e.subtitle??null,Us(e.facts),Us(e.concepts)])).digest("hex")}function Wt(s){if(!s)return[];try{let e=JSON.parse(s);return Array.isArray(e)?e:[String(e)]}catch(e){return u.debug("DB","File list is not JSON; treating value as a single path",{value:s},e instanceof Error?e:new Error(String(e))),[s]}}function ks(s){if(!s)return[];try{let e=JSON.parse(s);return Array.isArray(e)?e.filter(t=>typeof t=="string"&&t.length>0):[]}catch{return[]}}function xs(s,e,t,r){s.prepare("DELETE FROM observation_files WHERE observation_id = ?").run(e);let n=new Set([...ks(t),...ks(r)]);if(n.size===0)return;let o=s.prepare("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of n)o.run(i,e)}function Fs(s){if(!s)return[];try{let e=JSON.parse(s);return Array.isArray(e)?e.filter(t=>typeof t=="string"&&t.length>0):[]}catch{return[]}}function Gt(s=new Date){return s.toISOString().slice(0,10)}function Ps(s,e=new Date,t=10){let r=Gt(e);if(s.includes(r))return s;let n=[...s,r];return n.length>t?n.slice(n.length-t):n}function $s(s){let e=Gt(new Date(s));return{dates:JSON.stringify([e]),lastReinforced:e}}function Te(s,e,t=new Date){let r=s.prepare("SELECT reinforcement_dates FROM observations WHERE id = ?").get(e);if(!r)return!1;let n=Fs(r.reinforcement_dates),o=Ps(n,t);return o===n?!1:(s.prepare("UPDATE observations SET reinforcement_dates = ?, last_reinforced = ? WHERE id = ?").run(JSON.stringify(o),o[o.length-1],e),!0)}var Ws=require("crypto");var N="claude";function Io(s){return s.trim().toLowerCase().replace(/\s+/g,"-")}function O(s){if(!s)return N;let e=Io(s);return e?e==="transcript"||e.includes("codex")?"codex":e.includes("cursor")?"cursor":e.includes("claude")?"claude":e.includes("kimi")?"kimi":e==="pi-mono"?"pi":e==="agy"||e==="antigravity"||e.startsWith("antigravity-")?"antigravity-cli":e:N}function Hs(s){let e=["claude","codex","antigravity-cli","cursor","kimi"];return[...s].sort((t,r)=>{let n=e.indexOf(t),o=e.indexOf(r);return n!==-1||o!==-1?n===-1?1:o===-1?-1:n-o:t.localeCompare(r)})}var Lo=new Set(["dumb_search","claude_mem_search","claude_mem_timeline","claude_mem_get_observations","mem_search","search","timeline","get_observations","get_summaries","get_tool_uses","session_start_context","observation_search","observation_context","memory_search","memory_context","get_review_stack","import_review_cards"]);function bo(s){if(!s.startsWith("mcp__"))return null;let e=s.split("__");if(e.length<3)return null;let t=e[1].toLowerCase();return!t.includes("claude-mem")&&!t.includes("claude_mem")&&!t.includes("mcp-search")&&!t.includes("mcp_search")&&!t.includes("cmem")?null:e.slice(2).join("__")}function Xt(s){if(!s)return!1;if(s.startsWith("memory_")||s==="claude_mem_search"||s==="claude_mem_timeline"||s==="claude_mem_get_observations"||s==="dumb_search"||s==="mem_search"||s==="get_summaries"||s==="get_review_stack"||s==="import_review_cards")return!0;let e=bo(s);return e!==null&&Lo.has(e)}var Co=64*1024;function Bs(s,e=Co){let t=Buffer.byteLength(s,"utf8");if(t<=e)return s;let r=Buffer.allocUnsafe(e),n=r.write(s,"utf8");return`${r.subarray(0,n).toString("utf8")}\u2026[truncated: ${t} bytes]`}function Do(s,e,t){return(0,Ws.createHash)("sha256").update(s||"").update("\0").update(e||"").update("\0").update(t||"").digest("hex").slice(0,16)}function Gs(s){s.run(`
    CREATE TABLE IF NOT EXISTS tool_uses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_use_id TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      memory_session_id TEXT,
      session_db_id INTEGER,
      project TEXT NOT NULL,
      platform_source TEXT NOT NULL DEFAULT '${N}',
      tool_name TEXT NOT NULL,
      tool_input TEXT,
      tool_response TEXT,
      cwd TEXT,
      prompt_number INTEGER,
      agent_type TEXT,
      agent_id TEXT,
      observation_id INTEGER,
      or_generation_id TEXT,
      or_session_id TEXT,
      content_hash TEXT,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL,
      UNIQUE(platform_source, content_session_id, tool_use_id)
    )
  `),s.transaction(()=>{let e=s.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_uses'").get(),t=/UNIQUE\s*\(\s*content_session_id\s*,\s*tool_use_id\s*\)/i;if(!t.test(e.sql))return;let r=s.query(`SELECT sql FROM sqlite_master
      WHERE tbl_name = 'tool_uses' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all(),n=s.query("SELECT seq FROM sqlite_sequence WHERE name = 'tool_uses'").get();s.run(e.sql.replace(/^CREATE TABLE\s+(?:"tool_uses"|tool_uses)\s*\(/i,"CREATE TABLE tool_uses_platform_new (").replace(t,"UNIQUE(platform_source, content_session_id, tool_use_id)")),s.run("INSERT INTO tool_uses_platform_new SELECT * FROM tool_uses"),s.run("DROP TABLE tool_uses"),s.run("ALTER TABLE tool_uses_platform_new RENAME TO tool_uses");for(let o of r)s.run(o.sql);n&&s.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tool_uses'",[n.seq])}).immediate(),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project ON tool_uses(project)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project_nocase_created ON tool_uses(project COLLATE NOCASE, created_at_epoch DESC, id DESC)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_memory_session ON tool_uses(memory_session_id)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_content_session ON tool_uses(content_session_id)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_session_db_id ON tool_uses(session_db_id)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_tool_name ON tool_uses(tool_name)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_created_at_epoch ON tool_uses(created_at_epoch)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_observation_id ON tool_uses(observation_id)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_or_generation_id ON tool_uses(or_generation_id)")}function Xs(s,e){if(!e.toolUseId||!e.contentSessionId||!e.toolName||Xt(e.toolName))return null;let t=e.createdAtEpoch??Date.now(),r=new Date(t).toISOString(),n=Do(e.toolName,e.toolInput,e.toolResponse),o=e.toolInput!=null?Bs(e.toolInput):null,i=e.toolResponse!=null?Bs(e.toolResponse):null,a=s.prepare(`
    INSERT INTO tool_uses (
      tool_use_id, content_session_id, memory_session_id, session_db_id, project,
      platform_source, tool_name, tool_input, tool_response, cwd, prompt_number,
      agent_type, agent_id, or_generation_id, or_session_id, content_hash,
      created_at, created_at_epoch
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(platform_source, content_session_id, tool_use_id) DO UPDATE SET
      memory_session_id = CASE WHEN tool_uses.observation_id IS NULL
        THEN COALESCE(excluded.memory_session_id, tool_uses.memory_session_id)
        ELSE tool_uses.memory_session_id END,
      session_db_id     = COALESCE(excluded.session_db_id, tool_uses.session_db_id),
      project           = CASE WHEN excluded.project != '' THEN excluded.project ELSE tool_uses.project END,
      platform_source   = excluded.platform_source,
      tool_input        = COALESCE(excluded.tool_input, tool_uses.tool_input),
      tool_response     = COALESCE(excluded.tool_response, tool_uses.tool_response),
      cwd               = COALESCE(excluded.cwd, tool_uses.cwd),
      prompt_number     = COALESCE(excluded.prompt_number, tool_uses.prompt_number),
      agent_type        = COALESCE(excluded.agent_type, tool_uses.agent_type),
      agent_id          = COALESCE(excluded.agent_id, tool_uses.agent_id),
      or_generation_id  = COALESCE(excluded.or_generation_id, tool_uses.or_generation_id),
      or_session_id     = COALESCE(excluded.or_session_id, tool_uses.or_session_id),
      content_hash      = excluded.content_hash
    RETURNING id
  `).all(e.toolUseId,e.contentSessionId,e.memorySessionId??null,e.sessionDbId??null,e.project??"",O(e.platformSource),e.toolName,o,i,e.cwd??null,e.promptNumber??null,e.agentType??null,e.agentId??null,e.orGenerationId??null,e.orSessionId??null,n,r,t)[0]??null;return a?a.id:null}function js(s,e){let t=e.toolUseIds.filter(o=>typeof o=="string"&&o.length>0);if(t.length===0)return 0;let r=t.map(()=>"?").join(","),n=s.prepare(`
    UPDATE tool_uses
    SET observation_id = COALESCE(observation_id, ?),
        memory_session_id = CASE WHEN observation_id IS NULL
          THEN COALESCE(?, memory_session_id)
          ELSE COALESCE(memory_session_id, ?)
        END
    WHERE content_session_id = ?
      AND platform_source = ?
      AND tool_use_id IN (${r})
      AND (observation_id IS NULL OR observation_id = ?)
  `).run(e.observationId,e.memorySessionId??null,e.memorySessionId??null,e.contentSessionId,O(e.platformSource),...t,e.observationId);return Number(n.changes??0)}function Ks(s){return s?{clause:`COALESCE(NULLIF(platform_source, ''), '${N}') = ?`,param:O(s)}:null}var Mo=100;function qs(s,e,t={}){let r=[],n=[];for(let c of e){if(typeof c=="number"&&Number.isInteger(c)){r.push(c);continue}if(typeof c=="string"&&c.trim().length>0){let p=Number(c);Number.isInteger(p)&&String(p)===c.trim()&&r.push(p),n.push(c.trim())}}if(r.length===0&&n.length===0)return[];let o=[],i=[];r.length>0&&(o.push(`id IN (${r.map(()=>"?").join(",")})`),i.push(...r)),n.length>0&&(o.push(`tool_use_id IN (${n.map(()=>"?").join(",")})`),i.push(...n));let a=[`(${o.join(" OR ")})`],_=Y(t);if(_.length){let c=J("tool_uses",_,{includeMerged:!1});a.push(c.sql),i.push(...c.params)}t.contentSessionId&&(a.push("content_session_id = ?"),i.push(t.contentSessionId));let d=Ks(t.platformSource);d&&(a.push(d.clause),i.push(d.param));let E=t.limit&&t.limit>0?Math.floor(t.limit):Mo;return s.prepare(`
    SELECT * FROM tool_uses
    WHERE ${a.join(" AND ")}
    ORDER BY created_at_epoch DESC
    LIMIT ${E}
  `).all(...i)}function Vs(s,e={}){return Js(s,e,"*")}function Ys(s,e={}){return Js(s,e,`
    id, tool_use_id, tool_name, project, content_session_id, memory_session_id,
    platform_source, agent_id, agent_type, observation_id, or_generation_id,
    or_session_id, prompt_number, created_at, created_at_epoch,
    COALESCE(length(CAST(tool_input AS BLOB)), 0) AS tool_input_bytes,
    COALESCE(length(CAST(tool_response AS BLOB)), 0) AS tool_response_bytes
  `)}function Js(s,e,t){let r=[],n=[];if(e.project&&(r.push("project COLLATE NOCASE = ?"),n.push(e.project)),e.contentSessionId&&(r.push("content_session_id = ?"),n.push(e.contentSessionId)),e.memorySessionId&&(r.push("memory_session_id = ?"),n.push(e.memorySessionId)),typeof e.sessionDbId=="number"&&(r.push("session_db_id = ?"),n.push(e.sessionDbId)),e.toolName){let E=Array.isArray(e.toolName)?e.toolName:[e.toolName];E.length>0&&(r.push(`tool_name IN (${E.map(()=>"?").join(",")})`),n.push(...E))}e.agentId&&(r.push("agent_id = ?"),n.push(e.agentId));let o=Ks(e.platformSource);o&&(r.push(o.clause),n.push(o.param)),typeof e.dateStart=="number"&&(r.push("created_at_epoch >= ?"),n.push(e.dateStart)),typeof e.dateEnd=="number"&&(r.push("created_at_epoch <= ?"),n.push(e.dateEnd));let i=r.length>0?`WHERE ${r.join(" AND ")}`:"",a=e.orderBy==="date_asc"?"ASC":"DESC",_=Math.min(Math.max(Math.floor(e.limit??50),1),500),d=Math.max(Math.floor(e.offset??0),0);return s.prepare(`
    SELECT ${t} FROM tool_uses
    ${i}
    ORDER BY created_at_epoch ${a}, id ${a}
    LIMIT ${_} OFFSET ${d}
  `).all(...n)}function zs(s,e={}){let t=[],r=[];e.project&&(t.push("project COLLATE NOCASE = ?"),r.push(e.project)),e.contentSessionId&&(t.push("content_session_id = ?"),r.push(e.contentSessionId)),e.agentId&&(t.push("agent_id = ?"),r.push(e.agentId)),typeof e.dateStart=="number"&&(t.push("created_at_epoch >= ?"),r.push(e.dateStart)),typeof e.dateEnd=="number"&&(t.push("created_at_epoch <= ?"),r.push(e.dateEnd));let n=t.length>0?`WHERE ${t.join(" AND ")}`:"";return s.prepare(`
    SELECT tool_name, COUNT(DISTINCT tool_use_id) AS uses
    FROM tool_uses
    ${n}
    GROUP BY tool_name
    ORDER BY uses DESC, tool_name ASC
  `).all(...r)}var Qs=`
    CREATE TABLE IF NOT EXISTS deliverables (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      platform_source TEXT NOT NULL,
      agent_id TEXT,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      source_path TEXT,
      bucket_path TEXT,
      bytes INTEGER,
      sha256 TEXT,
      declared INTEGER NOT NULL DEFAULT 0,
      list_name TEXT,
      field TEXT,
      tool_use_id TEXT,
      occurred_at_epoch INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL,
      source_event_id TEXT, output_slot TEXT, asset_version TEXT, unavailable_reason TEXT
    )
  `,jt=`CREATE TABLE IF NOT EXISTS deliverable_review_files (
    deliverable_id INTEGER PRIMARY KEY REFERENCES deliverables(id) ON DELETE CASCADE,
    card_key TEXT NOT NULL UNIQUE,
    preview_due INTEGER
  )`;function yo(s){if(!s.query("PRAGMA table_info(deliverables)").all().some(n=>n.name==="bucket_path"&&n.notnull))return;let t=s.query("SELECT seq FROM sqlite_sequence WHERE name='deliverables'").get();s.exec(jt),s.exec(`
    CREATE TEMP TABLE migrate_deliverable_reviews AS SELECT * FROM deliverable_review_files;
    DROP TABLE deliverable_review_files;
    ALTER TABLE deliverables RENAME TO migrate_deliverables;
  `),s.exec(Qs);let r="id, project, content_session_id, platform_source, agent_id, title, kind, source_path, bucket_path, bytes, sha256, declared, list_name, field, tool_use_id, occurred_at_epoch, created_at, created_at_epoch";s.exec(`INSERT INTO deliverables (${r}) SELECT ${r} FROM migrate_deliverables`),s.exec("DROP TABLE migrate_deliverables"),t&&s.query("UPDATE sqlite_sequence SET seq=max(seq,?) WHERE name='deliverables'").run(t.seq),s.exec(jt),s.exec("INSERT INTO deliverable_review_files SELECT * FROM temp.migrate_deliverable_reviews"),s.exec("DROP TABLE temp.migrate_deliverable_reviews")}function Zs(s){s.transaction(()=>vo(s)).immediate()}function vo(s){yo(s),s.run(`CREATE TABLE IF NOT EXISTS remote_deliverable_reviews (
    platform_source TEXT NOT NULL, content_session_id TEXT NOT NULL, card_key TEXT PRIMARY KEY
  )`),s.run("CREATE INDEX IF NOT EXISTS idx_remote_deliverable_reviews_session ON remote_deliverable_reviews(platform_source, content_session_id)"),s.exec(Qs),s.exec(`
    CREATE TABLE IF NOT EXISTS library_representations (
      sha256 TEXT PRIMARY KEY, content BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS library_output_details (
      deliverable_id INTEGER PRIMARY KEY REFERENCES deliverables(id) ON DELETE CASCADE,
      prompt_id INTEGER NOT NULL, producer TEXT NOT NULL, signal TEXT, published_url TEXT,
      failure_code TEXT, manifest TEXT,
      stored_hash TEXT REFERENCES library_representations(sha256)
    );
    CREATE INDEX IF NOT EXISTS library_output_blob ON library_output_details(stored_hash);
    CREATE INDEX IF NOT EXISTS library_output_prompt ON library_output_details(prompt_id);
    CREATE TRIGGER IF NOT EXISTS library_remove_derivative AFTER DELETE ON library_output_details
    WHEN OLD.stored_hash IS NOT NULL BEGIN
      DELETE FROM library_representations WHERE sha256=OLD.stored_hash
        AND NOT EXISTS (SELECT 1 FROM library_output_details WHERE stored_hash=OLD.stored_hash);
    END;
    CREATE TABLE IF NOT EXISTS library_local_identity (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), device_id TEXT NOT NULL
    );
    INSERT OR IGNORE INTO library_local_identity VALUES (1, 'local-' || lower(hex(randomblob(16))));
  `),s.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_deliverables_occurrence ON deliverables(platform_source, content_session_id, source_event_id, output_slot, asset_version) WHERE source_event_id IS NOT NULL"),s.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_deliverables_session_copy ON deliverables(platform_source, content_session_id, bucket_path)"),s.run("CREATE INDEX IF NOT EXISTS idx_deliverables_project ON deliverables(project COLLATE NOCASE, created_at_epoch)"),s.run("CREATE INDEX IF NOT EXISTS idx_deliverables_created ON deliverables(created_at_epoch DESC)"),s.exec(jt),s.run("CREATE INDEX IF NOT EXISTS idx_deliverable_review_previews ON deliverable_review_files(preview_due) WHERE preview_due IS NOT NULL"),s.run("CREATE TABLE IF NOT EXISTS deliverable_review_backfill (singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_id INTEGER NOT NULL)")}function er(s,e){let t=e.createdAtEpoch??Date.now(),r=s.prepare(`
    INSERT OR IGNORE INTO deliverables (
      project, content_session_id, platform_source, agent_id, title, kind, source_path, bucket_path, bytes, sha256,
      declared, list_name, field, tool_use_id, occurred_at_epoch, created_at, created_at_epoch
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(e.project,e.contentSessionId,e.platformSource,e.agentId??null,e.title,e.kind,e.sourcePath,e.bucketPath,e.bytes,e.sha256,e.declared?1:0,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,new Date(t).toISOString(),t);if(r.changes>0){let o=Number(r.lastInsertRowid);return u.debug("DB","Deliverable recorded",{id:o,project:e.project,bucketPath:e.bucketPath}),{id:o,inserted:!0}}return e.declared&&s.prepare(`
      UPDATE deliverables SET declared = 1, title = ?, kind = ?, agent_id = ?,
        source_path = ?, list_name = ?, field = ?, tool_use_id = ?, occurred_at_epoch = ?
      WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ? AND declared = 0
    `).run(e.title,e.kind,e.agentId??null,e.sourcePath,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,e.platformSource,e.contentSessionId,e.bucketPath),{id:s.prepare("SELECT id FROM deliverables WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ?").get(e.platformSource,e.contentSessionId,e.bucketPath)?.id??0,inserted:!1}}function tr(s,e){return!Number.isSafeInteger(e)||e<1?null:s.prepare("SELECT * FROM deliverables WHERE id = ? AND bucket_path IS NOT NULL AND source_path IS NOT NULL AND bytes IS NOT NULL AND sha256 IS NOT NULL").get(e)??null}var Kt=["feed-entry","feed-asset","feed-definition","feed-seen"],y_=new Set(Kt);var qt="list_name IN ('__my_work_v1:entry','__my_work_v1:manifest','__my_work_v1:commit')",P=(s,e="")=>`CASE WHEN json_valid(${e}fields) THEN json_extract(${e}fields,'$.${s}') END`,sr="("+[...Kt,"group","progress"].map(s=>"'"+s+"'").join(",")+")";function ir(s){s.query("SELECT count(*) FROM sqlite_master WHERE name IN ('work_feed_instruction_position','work_feed_group_members','work_feed_requests') HAVING count(*)=3").get()||s.transaction(()=>{if(s.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_dirty'").get()){rr(s),nr(s),or(s);return}s.exec(`
      CREATE INDEX IF NOT EXISTS work_feed_batch_rows ON work_state_entries(${P("writer")},${P("batch")})
        WHERE ${qt};
      CREATE TABLE IF NOT EXISTS work_feed_dirty(writer TEXT NOT NULL,batch TEXT NOT NULL,PRIMARY KEY(writer,batch)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS work_feed_candidates(
        kind TEXT NOT NULL,key TEXT NOT NULL,writer TEXT NOT NULL,batch TEXT NOT NULL,revision TEXT NOT NULL,source_id INTEGER NOT NULL,writer_order BLOB NOT NULL,batch_order BLOB NOT NULL,
        PRIMARY KEY(writer,batch,kind,key)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS work_feed_candidates_by_key ON work_feed_candidates(kind,key,length(revision) DESC,revision DESC,writer_order DESC,batch_order DESC);
      CREATE TABLE IF NOT EXISTS work_feed_heads(kind TEXT NOT NULL,key TEXT NOT NULL,writer TEXT NOT NULL,revision TEXT NOT NULL,
        source_id INTEGER NOT NULL,deleted INTEGER NOT NULL,event_at INTEGER NOT NULL,owner TEXT,asset_type TEXT, PRIMARY KEY(kind,key)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS work_feed_page ON work_feed_heads(kind,deleted,event_at DESC,key DESC);
      CREATE INDEX IF NOT EXISTS work_feed_owner_page ON work_feed_heads(kind,owner,deleted,event_at DESC,key DESC);
      CREATE TABLE IF NOT EXISTS work_feed_scopes(kind TEXT NOT NULL,key TEXT NOT NULL,dimension TEXT NOT NULL,scope TEXT NOT NULL,
        PRIMARY KEY(kind,key,dimension,scope)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS work_feed_by_scope ON work_feed_scopes(kind,dimension,scope,key);
    `);let e=t=>`INSERT OR IGNORE INTO work_feed_dirty(writer,batch)
      SELECT ${P("writer",t+".")},${P("batch",t+".")}
      WHERE ${t}.${qt} AND typeof(${P("writer",t+".")})='text' AND typeof(${P("batch",t+".")})='text'
      AND (EXISTS (SELECT 1 FROM work_state_entries WHERE ${qt}
          AND ${P("writer")}=${P("writer",t+".")} AND ${P("batch")}=${P("batch",t+".")}
          AND list_name='__my_work_v1:entry' AND json_extract(fields,'$.kind') IN ${sr})
        OR EXISTS (SELECT 1 FROM work_feed_candidates WHERE writer=${P("writer",t+".")} AND batch=${P("batch",t+".")}))
      ON CONFLICT DO NOTHING;`;s.exec(`CREATE TRIGGER IF NOT EXISTS work_feed_insert AFTER INSERT ON work_state_entries BEGIN ${e("NEW")} END;
      CREATE TRIGGER IF NOT EXISTS work_feed_delete AFTER DELETE ON work_state_entries BEGIN ${e("OLD")} END;
      CREATE TRIGGER IF NOT EXISTS work_feed_replace AFTER UPDATE OF fields,list_name,origin_device_id,origin_local_id,sync_rev ON work_state_entries BEGIN ${e("OLD")} ${e("NEW")} END;
      INSERT OR IGNORE INTO work_feed_dirty(writer,batch)
        SELECT ${P("writer")},${P("batch")} FROM work_state_entries
        WHERE list_name='__my_work_v1:entry' AND json_valid(fields)
        AND json_extract(fields,'$.kind') IN ${sr}
        AND typeof(${P("writer")})='text' AND typeof(${P("batch")})='text';`),rr(s),nr(s),or(s)}).immediate()}function rr(s){s.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_requests'").get()||s.exec(`
    CREATE TABLE work_feed_requests(key TEXT PRIMARY KEY, request TEXT NOT NULL, purpose TEXT NOT NULL,
      event_at INTEGER NOT NULL, attention INTEGER NOT NULL) WITHOUT ROWID;
    CREATE INDEX work_feed_last_update ON work_feed_requests(request,purpose,event_at DESC,key DESC);
    CREATE INDEX work_feed_open_action ON work_feed_requests(request,purpose,event_at DESC,key DESC) WHERE attention=1;
    INSERT INTO work_feed_requests SELECT key,
      CASE WHEN json_extract(v,'$.request.kind')='group' THEN json_object('key',json_extract(v,'$.request.key'),'kind','group')
      ELSE json_extract(v,'$.request') END, json_extract(v,'$.purpose'),event_at,json_type(v,'$.ownerAction') IS 'object'
      FROM (SELECT h.key,h.event_at,json_extract(e.fields,'$.payload') v FROM work_feed_heads h
        JOIN work_state_entries e ON e.id=h.source_id WHERE h.kind='feed-entry' AND h.deleted=0);
    CREATE TABLE work_feed_spent_causes(cause TEXT PRIMARY KEY) WITHOUT ROWID;
  `)}function nr(s){s.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_group_members'").get()||s.exec(`CREATE TABLE work_feed_group_members(key TEXT NOT NULL,conversation TEXT NOT NULL,
      PRIMARY KEY(key,conversation)) WITHOUT ROWID;
    CREATE INDEX work_feed_member_groups ON work_feed_group_members(conversation,key);
    INSERT INTO work_feed_group_members
      SELECT h.key,m.value FROM work_feed_heads h JOIN work_state_entries e ON h.source_id=e.id,
        json_each(json_extract(e.fields,'$.payload'),'$.members') m WHERE h.kind='group' AND h.deleted=0;`)}function or(s){s.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_instruction_position'").get()||s.exec(`ALTER TABLE work_feed_spent_causes ADD COLUMN scope_digest TEXT;
    ALTER TABLE work_feed_spent_causes ADD COLUMN last_definition TEXT;
    CREATE UNIQUE INDEX work_feed_instruction_position ON work_feed_spent_causes(scope_digest) WHERE scope_digest IS NOT NULL`)}var dt=require("fs");var G=require("fs"),X=require("path"),He=require("os");var tt={HEALTH_CHECK:3e3,API_REQUEST:3e4,SESSION_INIT_HOOK_CAP:15e3,SESSION_INIT_REQUEST:1e4,SESSION_INIT_REQUEST_MAX:14e3,HOOK_READINESS_WAIT:1e4,POST_SPAWN_WAIT:15e3,READINESS_WAIT:3e4,PORT_IN_USE_WAIT:3e3,POWERSHELL_COMMAND:1e4,WINDOWS_MULTIPLIER:1.5};function Uo(s=process.platform){return s==="win32"?8e3:5e3}function ar(s=process.platform){return tt.SESSION_INIT_HOOK_CAP-Uo(s)}function _r(s){return process.platform==="win32"?Math.round(s*tt.WINDOWS_MULTIPLIER):s}var Nr=require("util");var Vt={timeoutMs:6e5,maxOutputTokens:16e3};function dr(s){try{return new URL(s).hostname.toLowerCase()==="openrouter.ai"}catch{return!1}}var Er=require("crypto"),st=require("fs"),cr=require("os"),Ee=require("path");var wo=37700,ko=37877,xo="37777",Fo=77,ur=37954;function lr(){return process.env.CLAUDE_MEM_DATA_DIR||(0,Ee.join)((0,cr.homedir)(),".claude-mem")}function pr(s){let e=(0,Ee.join)(q(s),"settings.json");if(!(0,st.existsSync)(e))return null;try{let t=JSON.parse((0,st.readFileSync)(e,"utf8").replace(/^\uFEFF/,"")),r=t.env;return r&&typeof r=="object"&&!Array.isArray(r)&&Object.keys(r).some(n=>n.startsWith("CLAUDE_MEM_"))?r:t}catch{return null}}function Po(s){return String(pr(s)?.CLAUDE_MEM_WORKER_PORT??"").trim()===xo}function $o(s){let e=pr(s);return["CLAUDE_MEM_SERVER_URL","CLAUDE_MEM_SERVER_BETA_URL"].some(t=>{let r=e?.[t];if(typeof r!="string")return!1;try{return new URL(r).port===String(ur)}catch{return!1}})}function mr(s=lr(),e={}){let t=e.platform??process.platform,r=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;if(r!==null)return(r%100+100)%100;if(t==="win32"&&Po(s))return Fo;let n=q(s,t),o=t==="win32"?Ee.win32.resolve(n):(0,Ee.resolve)(n);return t==="win32"&&(o=o.toLowerCase()),(0,Er.createHash)("sha256").update(o,"utf8").digest().readUInt32BE(0)%100}function rt(s,e){return wo+mr(s,e)}function Tr(s){if(typeof s!="string"&&typeof s!="number")return null;let e=String(s).trim();if(!/^\d+$/.test(e))return null;let t=Number(e);return!Number.isInteger(t)||t<1||t>65535?null:t}function nt(s=lr(),e={}){let t=e.platform??process.platform,r=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;return t==="win32"&&r===null&&$o(s)?ur:ko+mr(s,e)}var Ho="security_alert",Bo="sync-hub.black-pond-afbb.workers.dev",Wo="ziczmqtpmaxbornfghye.supabase.co",Go="https://sync.cmem.ai",Xo=new Set(["xiaomi/mimo-v2-flash:free","cohere/north-mini-code:free"]);function Fe(s){return typeof s=="boolean"?String(s):s}var jo=new Set(["claude-haiku-4-5-20251001","claude-haiku-4-5"]),Ko=new Set(["claude-sonnet-4-5","claude-sonnet-4-6"]);function qo(s){let e=process.env.CLAUDE_MEM_ENV_FILE??(0,X.join)((0,X.dirname)(s),".env");try{return(0,G.existsSync)(e)?!!(0,Nr.parseEnv)(De((0,G.readFileSync)(e,"utf-8"))).ANTHROPIC_BASE_URL:!1}catch{return!0}}function Vo(s,e){let t=s.CLAUDE_MEM_MODEL;if(typeof t!="string")return null;let r=t.trim(),n=jo.has(r)?"haiku":Ko.has(r)?"sonnet":null;return n===null?null:(typeof s.CLAUDE_MEM_CLAUDE_AUTH_METHOD=="string"?s.CLAUDE_MEM_CLAUDE_AUTH_METHOD.trim():"")!=="gateway"&&!qo(e)?n:null}function Yo(s){let e=s.CLAUDE_MEM_OPENROUTER_MODEL;if(typeof e!="string"||!Xo.has(e.trim()))return!1;let t=typeof s.CLAUDE_MEM_OPENROUTER_BASE_URL=="string"?s.CLAUDE_MEM_OPENROUTER_BASE_URL.trim():"";return t===""||dr(t)}var Sr=18e4,Ar=[{key:"CLAUDE_MEM_LLM_TIMEOUT_MS",legacy:"30000",markerTag:"llm-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS",legacy:"30000",markerTag:"field-optimize-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_MEDIA_CAPTURE_ENABLED",legacy:"false",markerTag:"media-capture-default-on-v1",unit:"",applyOnlyWhenSaved:!0},{key:"CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS",legacy:"400000",markerTag:"observer-max-conversation-chars-v1",unit:" chars",applyOnlyWhenSaved:!1}];function $e(s,e){return(0,X.join)((0,X.dirname)(s),`.${(0,X.basename)(s)}.${e}`)}function Q(s,e){try{(0,G.writeFileSync)($e(s,e),new Date().toISOString(),{encoding:"utf-8",mode:384})}catch{}}var ot=new Set,Se="search-by-meaning-migrated-v1",Pe="search-cosine-distance-migrated-v1",Yt=new Set;function Rr(s,e=console.warn){Yt.has(s)||(Yt.add(s),e(`[SETTINGS] CLAUDE_MEM_CHROMA_MODE=remote is no longer supported; search by meaning is disabled (${s}). Set CLAUDE_MEM_SEARCH_BY_MEANING=true to use the local in-process index instead.`))}function Jo(s){if(typeof s!="string")return null;let e=s.trim();if(e.length===0)return null;try{let t=new URL(e).hostname;if(t===Bo||t===Wo)return Go}catch{return null}return null}var Ae=class{static DEFAULTS={CLAUDE_MEM_SKILLS_DISABLED:"",CLAUDE_MEM_HOOKS_MODULE_DISABLED:"false",CLAUDE_MEM_LAUNCHER:"auto",CLAUDE_MEM_MEMORY_SEARCH_HOOK_ENABLED:"true",CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED:"true",CLAUDE_MEM_MEMORY_WATCH_ROOTS:"",CLAUDE_MEM_MODEL:"haiku",CLAUDE_MEM_CONTEXT_OBSERVATIONS:"50",CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES:"false",CLAUDE_MEM_CONTEXT_PROJECTS:"current",CLAUDE_MEM_WORKER_PORT:String(rt()),CLAUDE_MEM_WORKER_HOST:"127.0.0.1",CLAUDE_MEM_WORKER_URL:"",CLAUDE_MEM_WORKER_INGEST_TOKEN:"",CLAUDE_MEM_WORKER_INGEST_MAX_BYTES:"5242880",CLAUDE_MEM_HOOK_SPOOL_TRANSPORT:"auto",CLAUDE_MEM_ALLOWED_ORIGINS:"",CLAUDE_MEM_PUBLIC_URL:"",CLAUDE_MEM_API_TIMEOUT_MS:String(_r(tt.API_REQUEST)),CLAUDE_MEM_SESSION_INIT_TIMEOUT_MS:String(ar()),CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS:"250",CLAUDE_MEM_IDLE_EXIT_SEC:"0",CLAUDE_MEM_SKIP_TOOLS:"ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion",CLAUDE_MEM_SKIP_BASH_PATTERNS:"",CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT:"false",CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS:"false",CLAUDE_MEM_SKIP_AGENT_TYPES:"",CLAUDE_MEM_CAPTURE_ADVISOR_CALLS:"false",CLAUDE_MEM_DELIVERABLES_ENABLED:"true",CLAUDE_MEM_PROVIDER:"claude",CLAUDE_MEM_PROVIDER_BY_SOURCE:"",CLAUDE_MEM_OBSERVER_ENABLED:"true",CLAUDE_MEM_OBSERVER_ACCOUNT:"",CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:"true",CLAUDE_MEM_LIBRARY_REMOTE_UPLOAD_ENABLED:"false",CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS:"false",CLAUDE_MEM_MEDIA_INFERENCE_ENABLED:"false",CLAUDE_MEM_CODEX_MODEL:"",CLAUDE_MEM_CODEX_PATH:"codex",CLAUDE_MEM_CODEX_REASONING_EFFORT:"low",CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_SIZE:"8",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS:"32000",CLAUDE_MEM_CLAUDE_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_CLAUDE_AUTH_METHOD:"subscription",CLAUDE_MEM_GEMINI_API_KEY:"",CLAUDE_MEM_GEMINI_API_KEYS:"",CLAUDE_MEM_GEMINI_MODEL:"gemini-flash-latest",CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED:"true",CLAUDE_MEM_OPENROUTER_API_KEY:"",CLAUDE_MEM_OPENROUTER_API_KEYS:"",CLAUDE_MEM_OPENROUTER_MODEL:"meta/muse-ember-1.1:free",CLAUDE_MEM_OPENROUTER_BASE_URL:"",CLAUDE_MEM_OPENROUTER_TEMPERATURE:"",CLAUDE_MEM_OPENROUTER_SITE_URL:"",CLAUDE_MEM_OPENROUTER_APP_NAME:"claude-mem",CLAUDE_MEM_OPENROUTER_EXTRA_BODY:"",CLAUDE_MEM_OPENROUTER_REASONING_EFFORT:"",CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION:"false",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST:"false",CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING:"",CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY:"",CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_PROFILES:"",CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE:"",CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER:"claude",CLAUDE_MEM_QUOTA_FALLBACK_MODEL:"",CLAUDE_MEM_QUOTA_FALLBACK_AUTH_METHOD:"",CLAUDE_MEM_QUOTA_ALLOW_EXTRA_USAGE:"false",CLAUDE_MEM_QUOTA_THRESHOLD_FIVE_HOUR:"0.95",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_OPUS:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_SONNET:"0.92",CLAUDE_MEM_QUOTA_THRESHOLD_OVERAGE:"0.95",CLAUDE_MEM_DATA_DIR:(0,X.join)((0,He.homedir)(),".claude-mem"),CLAUDE_MEM_LOG_LEVEL:"INFO",CLAUDE_CODE_PATH:"",CLAUDE_MEM_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_MODE:"code",CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS:"false",CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS:"false",CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES:"",CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_CONTEXT_FULL_COUNT:"0",CLAUDE_MEM_CONTEXT_FULL_FIELD:"narrative",CLAUDE_MEM_CONTEXT_SESSION_COUNT:"10",CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY:"true",CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE:"false",CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY:"true",CLAUDE_MEM_REINFORCE_ALPHA:"0",CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT:"true",CLAUDE_MEM_WELCOME_HINT_ENABLED:"true",CLAUDE_MEM_WORK_STATE_ENABLED:"true",CLAUDE_MEM_WORK_STATE_BATCH_ENABLED:"false",CLAUDE_MEM_COMPACTION_NOTE_ENABLED:"false",CLAUDE_MEM_ENRICH_ALL_TOOLS:"false",CLAUDE_MEM_AUTO_CLEAR_ENABLED:"false",CLAUDE_MEM_AUTO_CLEAR_PERCENT:"40",CLAUDE_MEM_FILE_READ_GATE_ENABLED:"true",CLAUDE_MEM_LINE_ANCHORS_ENABLED:"false",CLAUDE_MEM_PI_TOOL_HINT_ENABLED:"false",CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED:"false",CLAUDE_MEM_FOLDER_USE_LOCAL_MD:"false",CLAUDE_MEM_TRANSCRIPTS_ENABLED:"true",CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH:(0,X.join)((0,He.homedir)(),".claude-mem","transcript-watch.json"),CLAUDE_MEM_CODEX_TRANSCRIPT_INGESTION:"false",CLAUDE_MEM_CODEX_SUBAGENT_INGESTION:"false",CLAUDE_MEM_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS:"100000",CLAUDE_MEM_OBSERVER_THINKING:"disabled",CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW:"",CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS:"4096",CLAUDE_MEM_OBSERVE_BARE_PROMPTS:"false",CLAUDE_MEM_HOOK_FAIL_LOUD_THRESHOLD:"3",CLAUDE_MEM_REDACT_ENABLED:"false",CLAUDE_MEM_REDACT_DISABLED_BUILTINS:"",CLAUDE_MEM_REDACT_CUSTOM_PATTERNS:"[]",CLAUDE_MEM_REDACT_LOG_MATCHES:"false",CLAUDE_MEM_REDACT_GENERIC_ENABLED:"false",CLAUDE_MEM_EXCLUDED_PROJECTS:"",CLAUDE_MEM_PROJECT_ENVIRONMENTS:"[]",CLAUDE_MEM_FOLDER_MD_EXCLUDE:"[]",CLAUDE_MEM_FOLDER_MD_SKELETON_DENYLIST:"[]",CLAUDE_MEM_SEMANTIC_INJECT:"false",CLAUDE_MEM_SEMANTIC_INJECT_LIMIT:"5",CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION:"0",CLAUDE_MEM_SEMANTIC_INJECT_FORMAT:"narrative",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES:"",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_RULES_INJECT_MODE:"file",CLAUDE_MEM_RULES_STATIC_MAX_CHARS:"",CLAUDE_MEM_TIER_ROUTING_ENABLED:"true",CLAUDE_MEM_TIER_SIMPLE_MODEL:"haiku",CLAUDE_MEM_TIER_SUMMARY_MODEL:"",CLAUDE_MEM_TIER_FAST_MODEL:"haiku",CLAUDE_MEM_TIER_SMART_MODEL:"sonnet",CLAUDE_MEM_SERVER_VECTOR_SEARCH:"auto",CLAUDE_MEM_EMBEDDING_BACKFILL_THREADS:"",CLAUDE_MEM_EMBEDDING_PROCESS_NICE:"10",CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:"1",CLAUDE_MEM_EMBEDDING_MAX_THREADS:"",CLAUDE_MEM_EMBEDDING_MODEL:"all-MiniLM-L6-v2",CLAUDE_MEM_SEARCH_RECENCY_DAYS:"90",CLAUDE_MEM_SEARCH_MAX_DISTANCE:"",CLAUDE_MEM_SEARCH_BY_MEANING:"true",CLAUDE_MEM_CLOUD_SYNC_TOKEN:"",CLAUDE_MEM_CLOUD_SYNC_USER_ID:"",CLAUDE_MEM_CLOUD_SYNC_HUB_URL:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME:(0,He.hostname)(),CLAUDE_MEM_CLOUD_SYNC_WS:"true",CLAUDE_MEM_CLOUD_SYNC_KEEP_PULLING:"false",CLAUDE_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE:"40",CLAUDE_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS:"90000",CLAUDE_MEM_TEAMBRAIN_URL:"",CLAUDE_MEM_TEAMBRAIN_TEAM_ID:"",CLAUDE_MEM_LLM_TIMEOUT_MS:String(Sr),CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS:String(Sr),CLAUDE_MEM_FIELD_CONDENSE_ENABLED:"true",CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS:"",CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS:"",CLAUDE_MEM_LLM_STREAM_IDLE_TIMEOUT_MS:"90000",CLAUDE_MEM_WORKER_HEARTBEAT_STALE_MS:"120000",CLAUDE_MEM_LOCAL_API_TOKEN:"",CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST:"",CLAUDE_MEM_PRO_TRIAL_EMAIL:"",CLAUDE_MEM_PRO_TRIAL_AT:"",CLAUDE_MEM_PRO_TRIAL_STATE:"",CLAUDE_MEM_PRO_TRIAL_ENDS_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_EMAIL:"",CLAUDE_MEM_ONLINE_SIGNUP_NOTE:"",CLAUDE_MEM_ONLINE_SIGNUP_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_SENT:"",CLAUDE_MEM_CLAUDE_AUTO_MEMORY_DISABLED:"",CLAUDE_MEM_PRO_PLAN:"",CLAUDE_MEM_PRO_FALLBACK_AT:"",CLAUDE_MEM_PRO_FALLBACK_MESSAGE:"",CLAUDE_MEM_PRO_FALLBACK_ACTION:"",CLAUDE_MEM_PRO_FALLBACK_URL:"",CLAUDE_MEM_PRO_MEMORY_KEY:"",CLAUDE_MEM_PRO_MEMORY_BASE_URL:"",CLAUDE_MEM_PRO_MEMORY_MODEL:"",CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH:"true",CLAUDE_MEM_WORK_VIEW_REFRESH_INTERVAL_MIN:"10",CLAUDE_MEM_WORK_VIEW_SHARED_STATE:"",CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER:"",CLAUDE_MEM_WORK_VIEW_COPY_MODEL:"",CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER:"",CLAUDE_MEM_DREX_API_KEY:"",CLAUDE_MEM_DREX_MODEL:"drex-latest",CLAUDE_MEM_DREX_BASE_URL:"",CLAUDE_MEM_WORK_VIEW_AGENT:"",CLAUDE_MEM_WORK_VIEW_CLAUDE_MODEL:"",CLAUDE_MEM_WORK_VIEW_CODEX_MODEL:"",CLAUDE_MEM_WORK_VIEW_GEMINI_MODEL:"",CLAUDE_MEM_WORK_VIEW_OPENCODE_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_TIMEOUT_MS:String(Vt.timeoutMs),CLAUDE_MEM_WORK_VIEW_MAX_OUTPUT_TOKENS:String(Vt.maxOutputTokens),CLAUDE_MEM_WORK_VIEW_REVIEW_BATCH:"8",CLAUDE_MEM_CORPUS_AGENT:"",CLAUDE_MEM_API_AGENT_EXTRA_BODY:"",CLAUDE_MEM_WORK_VIEW_TEXT_LANGUAGE:"",CLAUDE_MEM_BACKUP_ENABLED:"false",CLAUDE_MEM_BACKUP_INTERVAL_HOURS:"24",CLAUDE_MEM_BACKUP_RETAIN_COUNT:"7",CLAUDE_MEM_TELEGRAM_ENABLED:"true",CLAUDE_MEM_TELEGRAM_BOT_TOKEN:"",CLAUDE_MEM_TELEGRAM_CHAT_ID:"",CLAUDE_MEM_TELEGRAM_WRAPUPS_ENABLED:"true",CLAUDE_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED:"false",CLAUDE_MEM_TELEGRAM_WRAPUP_ROUTES:"{}",CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:"security_alert,sensitive",CLAUDE_MEM_TELEGRAM_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_ENABLED:"false",CLAUDE_MEM_GROK_BOT_AWARENESS_AGENT_IDS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_URL:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_SECRET:"",CLAUDE_MEM_NOTION_ENABLED:"false",CLAUDE_MEM_NOTION_TOKEN:"",CLAUDE_MEM_NOTION_DATABASE_ID:"",CLAUDE_MEM_NOTION_AUTO_CREATE_PROPERTIES:"true",CLAUDE_MEM_HINDSIGHT_ENABLED:"false",CLAUDE_MEM_HINDSIGHT_URL:"http://localhost:8888",CLAUDE_MEM_HINDSIGHT_API_KEY:"",CLAUDE_MEM_HINDSIGHT_BANK_ID:"claude-mem",CLAUDE_MEM_GROK_BOT_INJECT_ENABLED:"true",CLAUDE_MEM_GROK_BOT_INJECT_AGENT_IDS:"*",CLAUDE_MEM_GROK_BOT_INJECT_TIER:"episode",CLAUDE_MEM_GROK_BOT_INJECT_WINDOW:"80",CLAUDE_MEM_GROK_BOT_INJECT_FALLBACK:"house",CLAUDE_MEM_GROK_BOT_INJECT_PLATFORM_SOURCE:"",CLAUDE_MEM_GROK_BOT_INJECT_PROJECTS_BY_AGENT:"",CLAUDE_MEM_GROK_BOT_INJECT_MAX_LINE_CHARS:"160",CLAUDE_MEM_GROK_BOT_INJECT_DEBOUNCE_MS:"1500",CLAUDE_MEM_GROK_BOT_INJECT_STANDING_LINE:"",CLAUDE_MEM_CCS_ALIGN_ENABLED:"true",CLAUDE_MEM_CCS_ALIGN_VIEWER_IDS:"ccs-align",CLAUDE_MEM_CCS_ALIGN_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_CCS_ALIGN_PATCH_SHADOWS:"false",CLAUDE_MEM_QUEUE_ENGINE:"sqlite",CLAUDE_MEM_REDIS_URL:"",CLAUDE_MEM_REDIS_HOST:"127.0.0.1",CLAUDE_MEM_REDIS_PORT:"6379",CLAUDE_MEM_REDIS_MODE:"external",CLAUDE_MEM_QUEUE_REDIS_PREFIX:`claude_mem_${process.env.CLAUDE_MEM_WORKER_PORT??String(rt())}`,CLAUDE_MEM_AUTH_MODE:"api-key",CLAUDE_MEM_RUNTIME:"worker",CLAUDE_MEM_SERVER_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(nt())}`,CLAUDE_MEM_SERVER_API_KEY:"",CLAUDE_MEM_SERVER_PROJECT_ID:"",CLAUDE_MEM_SERVER_BETA_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(nt())}`,CLAUDE_MEM_SERVER_BETA_API_KEY:"",CLAUDE_MEM_SERVER_BETA_PROJECT_ID:"",CLAUDE_MEM_DEDUP_ENABLED:"false",CLAUDE_MEM_DEDUP_COSINE_THRESHOLD:"0.80",CLAUDE_MEM_DEDUP_IDF_VETO_DF:"10",CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS:"2",CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS:"10",CLAUDE_MEM_DEDUP_MAX_SCAN:"2000",CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS:"50000",CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED:"false",CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED:"false",CLAUDE_MEM_TOOL_USES_RETENTION_DAYS:"0",CLAUDE_MEM_LOG_RETENTION_DAYS:"30",CLAUDE_MEM_WORKER_AUTOSTART:"true",CLAUDE_MEM_AUTO_UPDATE:"true",CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL:"",CLAUDE_MEM_PROJECT_NAME_SOURCE:"path"};static getAllDefaults(){return{...this.DEFAULTS}}static defaultsForSettingsPath(e){let t={...this.DEFAULTS},r=(0,X.dirname)(e),n=String(Tr(process.env.CLAUDE_MEM_WORKER_PORT)??rt(r)),o=process.env.CLAUDE_MEM_SERVER_PORT??String(nt(r));return t.CLAUDE_MEM_WORKER_PORT=n,t.CLAUDE_MEM_QUEUE_REDIS_PREFIX=`claude_mem_${n}`,t.CLAUDE_MEM_SERVER_URL=`http://127.0.0.1:${o}`,t.CLAUDE_MEM_SERVER_BETA_URL=`http://127.0.0.1:${o}`,t}static get(e){let t=process.env[e]??this.DEFAULTS[e];return e==="CLAUDE_MEM_WORKER_HOST"?this.normalizeWorkerHost(t):e==="CLAUDE_MEM_DATA_DIR"?q(t):t}static normalizeWorkerHost(e){return e==="localhost"?"127.0.0.1":e}static finalizeSettings(e,t,r=console.warn){let n=t?this.applyEnvOverrides(e,r):e;n.CLAUDE_MEM_WORKER_HOST=this.normalizeWorkerHost(n.CLAUDE_MEM_WORKER_HOST);let o=n.CLAUDE_MEM_DATA_DIR?.trim();return o&&n.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH===this.DEFAULTS.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH&&(n.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH=(0,X.join)(q(o),"transcript-watch.json")),n}static getInt(e){let t=this.get(e);return parseInt(t,10)}static environmentOverride(e,t=console.warn){if(process.env[e]!==void 0)return process.env[e];if(e==="CLAUDE_MEM_EMBEDDING_PROCESS_NICE")return process.env.CLAUDE_MEM_CHROMA_PROCESS_NICE;if(e==="CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO")return process.env.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO;if(e==="CLAUDE_MEM_EMBEDDING_MAX_THREADS"){let n=process.env.CLAUDE_MEM_CHROMA_MAX_THREADS?.trim();return n&&n!=="0"?n:void 0}if(e!=="CLAUDE_MEM_SEARCH_BY_MEANING")return;if(process.env.CLAUDE_MEM_DISABLE_VECTOR_SEARCH?.trim().toLowerCase()==="true")return"false";if(process.env.CLAUDE_MEM_CHROMA_MODE?.trim().toLowerCase()==="remote")return Rr("env",t),"false";let r=process.env.CLAUDE_MEM_CHROMA_ENABLED;return r==="true"||r==="false"?r:void 0}static resetRemoteChromaWarningsForTest(){Yt.clear()}static applyEnvOverrides(e,t=console.warn){let r={...e};for(let n of Object.keys(this.DEFAULTS)){let o=this.environmentOverride(n,t);o!==void 0&&(r[n]=o)}return r}static loadFromFile(e,t=!0,r={}){let n=r.warn??console.warn,o=i=>this.finalizeSettings(i,t,n);try{let i=this.defaultsForSettingsPath(e);if(!(0,G.existsSync)(e)){if(!r.readOnly)try{let l={...i};delete l.CLAUDE_MEM_SEARCH_BY_MEANING,W(e,l,{mode:384});for(let S of Ar)Q(e,S.markerTag);Q(e,Se),Q(e,Pe),n("[SETTINGS] Created settings file with defaults:",e)}catch(l){n("[SETTINGS] Failed to create settings file, using in-memory defaults:",e,l instanceof Error?l.message:String(l))}return o(i)}let a=(0,G.readFileSync)(e,"utf-8"),_=bt(a),d=de(_),E=d!==_,c=gs(_),p=E&&Object.keys(c).some(l=>l!=="env");if(E&&!p&&!r.readOnly)try{W(e,d,{mode:384}),n("[SETTINGS] Migrated settings file from nested to flat schema:",e)}catch(l){n("[SETTINGS] Failed to auto-migrate settings file:",e,l instanceof Error?l.message:String(l))}if(d.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES===Ho&&(d={...d,CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:this.DEFAULTS.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES},!r.readOnly))try{W(e,p?{...c,env:d}:d,{mode:384}),n("[SETTINGS] Migrated Telegram trigger types off the legacy default:",e)}catch(l){n("[SETTINGS] Failed to migrate Telegram trigger types:",e,l instanceof Error?l.message:String(l))}let m=Vo(d,e);if(m!==null){let l=String(d.CLAUDE_MEM_MODEL).trim();if(d={...d,CLAUDE_MEM_MODEL:m},!r.readOnly)try{W(e,p?{...c,env:d}:d,{mode:384}),n(`[SETTINGS] Migrated Claude model off the pinned ${l} to ${m}:`,e)}catch(S){n("[SETTINGS] Failed to migrate the pinned Claude model:",e,S instanceof Error?S.message:String(S))}}if(Yo(d)){let l=String(d.CLAUDE_MEM_OPENROUTER_MODEL).trim();if(d={...d,CLAUDE_MEM_OPENROUTER_MODEL:this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL},!r.readOnly)try{W(e,p?{...c,env:d}:d,{mode:384}),n(`[SETTINGS] Migrated OpenRouter model off the retired default ${l} to ${this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL}:`,e)}catch(S){n("[SETTINGS] Failed to migrate the retired OpenRouter model:",e,S instanceof Error?S.message:String(S))}}let f=Jo(d.CLAUDE_MEM_CLOUD_SYNC_HUB_URL);if(f!==null&&(d={...d,CLAUDE_MEM_CLOUD_SYNC_HUB_URL:f},!r.readOnly))try{W(e,p?{...c,env:d}:d,{mode:384}),n("[SETTINGS] Migrated cloud sync hub URL to",f,"from a retired hub host:",e)}catch(l){n("[SETTINGS] Failed to migrate cloud sync hub URL:",e,l instanceof Error?l.message:String(l))}for(let l of Ar){if((0,G.existsSync)($e(e,l.markerTag)))continue;if(d[l.key]!==l.legacy){r.readOnly||Q(e,l.markerTag);continue}if(r.readOnly&&l.applyOnlyWhenSaved)continue;let S=d;if(d={...d,[l.key]:this.DEFAULTS[l.key]},!r.readOnly)try{W(e,p?{...c,env:d}:d,{mode:384}),Q(e,l.markerTag),n(`[SETTINGS] Migrated ${l.key} off the old ${l.legacy}${l.unit} default to ${this.DEFAULTS[l.key]}${l.unit}:`,e)}catch(y){l.applyOnlyWhenSaved&&(d=S);let x=`${l.key}\0${e}`;ot.has(x)||(ot.add(x),n(l.applyOnlyWhenSaved?`[SETTINGS] Failed to migrate ${l.key}; keeping the saved ${l.legacy} (reported once per process):`:`[SETTINGS] Failed to migrate ${l.key}; using the new default in memory (reported once per process):`,e,y instanceof Error?y.message:String(y)))}}let I=Fe(d.CLAUDE_MEM_DISABLE_VECTOR_SEARCH),h=Fe(d.CLAUDE_MEM_CHROMA_MODE),b=typeof I=="string"&&I.trim().toLowerCase()==="true",A=typeof h=="string"&&h.trim().toLowerCase()==="remote",M=Fe(d.CLAUDE_MEM_CHROMA_ENABLED)==="false",T=d.CLAUDE_MEM_SEARCH_BY_MEANING!==void 0;!T&&A&&Rr(e,n),d.CLAUDE_MEM_EMBEDDING_PROCESS_NICE===void 0&&d.CLAUDE_MEM_CHROMA_PROCESS_NICE!==void 0&&(d={...d,CLAUDE_MEM_EMBEDDING_PROCESS_NICE:d.CLAUDE_MEM_CHROMA_PROCESS_NICE}),d.CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO===void 0&&d.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO!==void 0&&(d={...d,CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:d.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO});let L=Fe(d.CLAUDE_MEM_CHROMA_MAX_THREADS),g=typeof L=="number"&&Number.isFinite(L)?String(L):typeof L=="string"?L.trim():"";if(d.CLAUDE_MEM_EMBEDDING_MAX_THREADS===void 0&&g&&g!=="0"&&(d={...d,CLAUDE_MEM_EMBEDDING_MAX_THREADS:g}),!T&&(b||A)){if(d={...d,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!r.readOnly&&!(0,G.existsSync)($e(e,Se)))try{W(e,p?{...c,env:d}:d,{mode:384}),Q(e,Se)}catch(l){n("[SETTINGS] Failed to save the keyword-only search setting:",e,l instanceof Error?l.message:String(l))}}else if(!(0,G.existsSync)($e(e,Se)))if(!T&&M){if(d={...d,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!r.readOnly)try{W(e,p?{...c,env:d}:d,{mode:384}),Q(e,Se)}catch(l){n("[SETTINGS] Failed to save the keyword-only search setting:",e,l instanceof Error?l.message:String(l))}}else r.readOnly||Q(e,Se);if(!(0,G.existsSync)($e(e,Pe))){let l=d.CLAUDE_MEM_SEARCH_MAX_DISTANCE;if(typeof l=="number"||typeof l=="string"&&l.trim()!==""){if(d={...d,CLAUDE_MEM_SEARCH_MAX_DISTANCE:i.CLAUDE_MEM_SEARCH_MAX_DISTANCE},!r.readOnly)try{W(e,p?{...c,env:d}:d,{mode:384}),Q(e,Pe),n("[SETTINGS] Reset the Chroma CLAUDE_MEM_SEARCH_MAX_DISTANCE cutoff. Set it again using cosine distance:",e)}catch(y){let x=`${Pe}\0${e}`;ot.has(x)||(ot.add(x),n("[SETTINGS] Could not save the cosine-distance migration. The old Chroma cutoff is disabled in memory:",e,y instanceof Error?y.message:String(y)))}}else r.readOnly||Q(e,Pe)}let R={...i};for(let l of Object.keys(i))d[l]!==void 0&&(R[l]=Fe(d[l]));return o(R)}catch(i){n("[SETTINGS] Failed to load settings, using defaults:",e,i instanceof Error?i.message:String(i));let a=this.defaultsForSettingsPath(e);return o(a)}}};var Ge=String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`,oe=`(?=${Ge}{8})${Ge}*[A-Za-z]${Ge}*`,V=String.raw`(?:\\{0,3}["'])?`,F=String.raw`\s{0,8}`;function Jt(s){return new RegExp(`${s}${oe}`,"gi")}function gr(s){let e=s.replace(/\\.|[a-z]/g,t=>t.length===1?`[${t}${t.toUpperCase()}]`:t);return String.raw`(?:^|\/\/|@|[^\w.\/@%-])${e}`}function _t(s){return`(?<=${s}${V}${F}[=:]${F}${V})`}var it=String.raw`(?:token|secret|api_key)`,at=String.raw`\\{0,3}["']`,zt=String.raw`(?<!\\)"`,zo=String.raw`(?:^|[\s?&]|\\[nrt]|${zt})`,Qo=String.raw`(?:^|\n|\\n|${zt})[ \t]{0,8}(?:-[ \t]{1,8})?`,Zo=String.raw`(?:${at})?[ \t]{0,8}(?:$|\r?\n|\\{1,3}[rn]|#|${zt})`,ei=new RegExp([`${_t(String.raw`\b\w*_${it}`)}${oe}`,`(?<=${at}${it}${at}${F}:${F}${at})${oe}`,`(?<=${zo}${it}=${V})${oe}(?!\\(|${Ge})`,String.raw`(?<=--(?:[a-z0-9]+[-_])*(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${V})${oe}`,`(?<=${Qo}${it}:[ \\t]{1,8}${V})${oe}(?=${Zo})`].join("|"),"gi"),ti=String.raw`(?:(?<=\\[nrt])|\b)`;function si(s){let e=s.regex.source.replace(/(^|\||\(\?:)\\b/g,`$1${ti}`);return{...s,regex:new RegExp(e,s.regex.flags)}}var ri=String.raw`[^\\\n\r"'\`<]`,ni=[{name:"cookie_header",regex:new RegExp(`(?<=(?:\\b(?:set-)?cookie)${V}${F}[=:]${F}(?:\\[${F})?${V})(?![ \\t])${ri}{4,}`,"gi")},{name:"url_credentials",regex:/(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'"<>]*:)(?![${<])[^\s\/@'"<>]+(?=@)/gi},{name:"aws_access_key",regex:/(?:AKIA|ASIA)[0-9A-Z]{16}/g},{name:"aws_secret_key",regex:new RegExp(`${_t(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}`,"gi")},{name:"aws_session_token",regex:new RegExp(`${_t(String.raw`\b(?:aws_session_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}`,"gi")},{name:"github_pat",regex:/\bgh[oprsu]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{82}\b/g},{name:"openai_key",regex:/\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"anthropic_key",regex:/\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"slack_token",regex:/\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)/g},{name:"jwt",regex:/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g},{name:"private_key_pem",regex:/-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g},{name:"stripe_key",regex:/\b(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}|whsec_[A-Za-z0-9]{32,})\b/g},{name:"google_api_key",regex:/\bAIza[0-9A-Za-z_-]{35}(?!\w)/g},{name:"google_oauth_token",regex:/\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?!\w)/g},{name:"gitlab_token",regex:/\bgl(?:pat|dt|rt)-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*(?!\w)/g},{name:"huggingface_token",regex:/\bhf_[A-Za-z0-9]{30,}\b/g},{name:"npm_token",regex:/\bnpm_[A-Za-z0-9]{36}\b/g},{name:"docker_pat",regex:/\bdckr_pat_[A-Za-z0-9_-]{27,}(?!\w)/g},{name:"linear_key",regex:/\blin_api_[A-Za-z0-9]{40}(?!\w)/g},{name:"notion_token",regex:/\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g},{name:"sendgrid_key",regex:/\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"digitalocean_token",regex:/\bdo[opr]_v1_[a-f0-9]{64}\b/g},{name:"shopify_token",regex:/\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/g},{name:"pypi_token",regex:/\bpypi-AgE[A-Za-z0-9_-]{50,}(?!\w)/g},{name:"databricks_token",regex:/\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g},{name:"vault_token",regex:/\b(?:hvs\.[\w-]{90,120}|hvb\.[\w-]{138,300})(?![\w-])/g},{name:"nvidia_nim_key",regex:/\bnvapi-[A-Za-z0-9_-]{32,}(?!\w)/g},{name:"runcrate_key",regex:/\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g},{name:"groq_key",regex:/\bgsk_[A-Za-z0-9]{52}(?!\w)/g},{name:"xai_key",regex:/\bxai-[A-Za-z0-9_]{80}(?!\w)/g},{name:"perplexity_key",regex:/\bpplx-[A-Za-z0-9]{48}(?!\w)/g},{name:"supabase_token",regex:/\bsbp_[a-f0-9]{40}(?!\w)/g},{name:"sentry_token",regex:/\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+\/]{20,}={0,2}_[A-Za-z0-9+\/]{43}(?![\w+\/]))/g},{name:"grafana_token",regex:/\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+\/]{32,400}={0,2}(?![\w+\/=]))/g},{name:"postman_key",regex:/\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g},{name:"pulumi_token",regex:/\bpul-[a-f0-9]{40}(?!\w)/g},{name:"doppler_token",regex:/\bdp\.pt\.[A-Za-z0-9]{43}(?!\w)/g},{name:"heroku_key",regex:/\bHRKU-AA[0-9A-Za-z_-]{58}(?![\w-])/g},{name:"atlassian_token",regex:/\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g},{name:"slack_webhook",regex:new RegExp(String.raw`(?<=${gr(String.raw`hooks\.slack\.com`)}\/(?:services|workflows|triggers)\/T[A-Z0-9]+\/[A-Z0-9]+\/(?:[0-9]+\/)?)[A-Za-z0-9]{20,}(?!\w)`,"g")},{name:"discord_webhook",regex:new RegExp(String.raw`(?<=${gr(String.raw`(?:(?:ptb|canary)\.)?discord(?:app)?\.com`)}\/api\/(?:v\d+\/)?webhooks\/[0-9]{17,20}\/)[A-Za-z0-9_-]{60,}(?![\w-])`,"g")},{name:"claude_mem_key",regex:/\bcmem_[A-Za-z0-9_-]{32,}|\bcm_pro_[A-Za-z0-9_-]{8,}/g}].map(si),oi=[{name:"generic_password",regex:Jt(_t(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`))},{name:"generic_token",regex:ei},{name:"bearer_token",regex:Jt(`(?<=\\bAuthorization${V}${F}:${F}${V}Bearer${F})`)},{name:"basic_auth",regex:Jt(`(?<=\\bAuthorization${V}${F}:${F}${V}Basic${F})`)}],ii=1024*1024,ai="<redacted type='oversize'/>",fr=new Map,Or=new Set;function Lr(s,e){Or.has(s)||(Or.add(s),e())}function _i(s,e){let t=fr.get(e);if(t!==void 0)return t;let r=null;try{r=new RegExp(e,"g")}catch(n){Lr(`invalid\0${e}`,()=>u.warn("REDACT",`custom pattern "${s}" is not a valid regex, so nothing is being redacted for it`,{name:s},n instanceof Error?n:new Error(String(n))))}return fr.set(e,r),r}function Re(s,e){if(!e.enabled||s.length===0)return{redacted:s,counts:{},oversize:!1};if(s.length>ii)return u.warn("REDACT","field exceeds the 1M-char redaction cap; replaced by an oversize marker",void 0,{inputLength:s.length}),{redacted:ai,counts:{oversize:1},oversize:!0};let t=new Set(e.disabledBuiltinPatterns??[]),r={},n=s,o=[];for(let a of e.customPatterns??[]){if(!a.name||a.name.length===0){Lr(`nameless\0${a.regex}`,()=>u.warn("REDACT","custom pattern has no name, so nothing is being redacted for it",void 0,{pattern:a}));continue}let _=_i(a.name,a.regex);_&&o.push({name:a.name,regex:_})}let i=[...o,...ni,...e.genericEnabled?oi:[]];for(let a of i)t.has(a.name)||(a.regex.lastIndex=0,n=n.replace(a.regex,()=>(r[a.name]=(r[a.name]??0)+1,`<redacted type='${a.name}'/>`)));return e.logMatches&&Object.keys(r).length>0&&u.debug("REDACT","patterns matched",void 0,{counts:r}),{redacted:n,counts:r,oversize:!1}}function di(s){let e=s;if(typeof s=="string"){if(s.trim()==="")return[];try{e=JSON.parse(s)}catch(t){return u.warn("REDACT","failed to parse CLAUDE_MEM_REDACT_CUSTOM_PATTERNS as JSON",void 0,t instanceof Error?t:new Error(String(t))),[]}}return Array.isArray(e)?e.filter(t=>t&&typeof t.name=="string"&&typeof t.regex=="string"):(u.warn("REDACT","CLAUDE_MEM_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring"),[])}function Ei(s){return{enabled:s.CLAUDE_MEM_REDACT_ENABLED==="true",disabledBuiltinPatterns:(s.CLAUDE_MEM_REDACT_DISABLED_BUILTINS??"").split(",").map(e=>e.trim()).filter(Boolean),customPatterns:di(s.CLAUDE_MEM_REDACT_CUSTOM_PATTERNS??"[]"),logMatches:s.CLAUDE_MEM_REDACT_LOG_MATCHES==="true",genericEnabled:s.CLAUDE_MEM_REDACT_GENERIC_ENABLED==="true"}}var Be=null,hr=0,ci=5e3,We=null,Ir=!1,ui={enabled:!0,disabledBuiltinPatterns:[],customPatterns:[],logMatches:!1},li=/"CLAUDE_MEM_REDACT_ENABLED"\s*:\s*"true"/;function pi(s){if(!(0,dt.existsSync)(s))return null;try{return(0,dt.readFileSync)(s,"utf-8")}catch{return""}}function mi(s){if(s===null)return!1;try{let e=JSON.parse(De(s));return e===null||typeof e!="object"||Array.isArray(e)}catch{return!0}}function Ti(s,e,t){return process.env.CLAUDE_MEM_REDACT_ENABLED==="false"||!(We?.enabled===!0||li.test(e))?t:(Ir||(Ir=!0,u.warn("REDACT","settings.json could not be read; secret redaction stays on until it is repaired",{settingsPath:s,using:We?.enabled?"the last configuration that loaded":"the built-in patterns"})),We?.enabled?We:ui)}function Xe(s=Qe){let e=Date.now();if(Be&&e-hr<ci)return Be;let t=Ae.loadFromFile(s),r=Ei(t),n=r.enabled?null:pi(s);return mi(n)?Be=Ti(s,n,r):(Be=r,We=r),hr=e,Be}var Si=/(?:password|passwd)$|\w_pwd$/i,Ai=/(?:^|_)(?:secret|token|api_key)$/i,Ri=new RegExp(`^${Ge}{8,}$`);function Ni(s,e,t){if(!t.genericEnabled)return null;let r=Si.test(s)?"generic_password":Ai.test(s)?"generic_token":null;return!r||t.disabledBuiltinPatterns?.includes(r)||!Ri.test(e)||!/[A-Za-z]/.test(e)?null:`<redacted type='${r}'/>`}var br=/^(?:proxy-)?authorization$/i,gi=new RegExp(`^(${F}Bearer${F})${oe}`,"i");function fi(s,e,t){if(!t.genericEnabled||t.disabledBuiltinPatterns?.includes("bearer_token")||!br.test(s))return null;let r=gi.exec(e);return r?`${r[1]}<redacted type='bearer_token'/>${e.slice(r[0].length)}`:null}var Oi=new RegExp(`^(${F}Basic${F})${oe}`,"i");function hi(s,e,t){if(!t.genericEnabled||t.disabledBuiltinPatterns?.includes("basic_auth")||!br.test(s))return null;let r=Oi.exec(e);return r?`${r[1]}<redacted type='basic_auth'/>${e.slice(r[0].length)}`:null}var Ii=/^(?:aws_session_token|SessionToken)$/i,Li=/^[A-Za-z0-9/+=]{100,}$/;function bi(s,e,t){return t.disabledBuiltinPatterns?.includes("aws_session_token")||!Ii.test(s)||!Li.test(e)?null:"<redacted type='aws_session_token'/>"}var Ci=/^(?:aws_secret_access_key|SecretAccessKey)$/i,Di=/^[A-Za-z0-9/+=]{40}$/;function Mi(s,e,t){return t.disabledBuiltinPatterns?.includes("aws_secret_key")||!Ci.test(s)||!Di.test(e)?null:"<redacted type='aws_secret_key'/>"}var Cr=/^(?:set-)?cookie$/i;function yi(s,e,t){return t.disabledBuiltinPatterns?.includes("cookie_header")||!Cr.test(s)||e.trim().length<4?null:"<redacted type='cookie_header'/>"}function Dr(s,e=Xe()){if(!e.enabled)return s;let t=(r,n)=>{if(typeof r=="string"){let o=n===void 0?null:yi(n,r,e);if(o)return o;let i=Re(r,e);return n===void 0||Object.keys(i.counts).length>0?i.redacted:bi(n,r,e)??Mi(n,r,e)??fi(n,r,e)??hi(n,r,e)??Ni(n,r,e)??i.redacted}return Array.isArray(r)?r.map(o=>t(o,n!==void 0&&Cr.test(n)?n:void 0)):r!==null&&typeof r=="object"?Object.fromEntries(Object.entries(r).map(([o,i])=>[o,t(i,o)])):r};return t(s)}var vi=1024*1024,Qt="<redacted type='diagnostic_budget'/>";function Mr(s,e=Xe()){if(!e.enabled)return s;let t=5e4,r=(o,i=[])=>{if(!i.length)return Re(o,e).redacted;for(let a of i){let _=Dr({[a]:o},e)[a];if(_!==o)return _}return o},n=(o,i,a=[])=>{if(i>32||--t<0)return Qt;if(typeof o=="string"){if(o.length>vi)return Re(o,e).redacted;try{let _=JSON.parse(o);if(_!==null&&(typeof _=="object"||typeof _=="string")){let d=n(_,i+1,a),E=JSON.stringify(d);if(E!==JSON.stringify(_))return E}}catch{}return r(o,a)}if(Array.isArray(o))return o.length>t?Qt:o.map(_=>n(_,i+1,a));if(o&&typeof o=="object"){let _=Object.entries(o);return _.length>t?Qt:Object.fromEntries(_.map(([d,E])=>[r(d,a),n(E,i+1,[d,...a])]))}return o};return n(s,0)}var id=Object.freeze({maxImagesPerEvent:4,maxSourceBytes:3145728,maxCanonicalBytes:3145728,maxEncodedCanonicalBytes:1048576,maxPixels:24e6,maxDimension:8192,conversionTimeoutSeconds:5,maxConcurrentConversions:1,maxDerivativeBytes:262144,maxDerivativeDimension:1536,maxInlineEncodedBytes:4194304,maxObservationRefs:32,maxLabelChars:64,maxManifestBytes:8192,maxProvenanceBytes:8192,maxSourceLocatorChars:4096,maxGatewayImageBytes:1048576,maxUploadBodyBytes:3211264,ownerQuotaBytes:26843545600});var vr=4096;var Ui=new Set(["set_title","set_prompt_session","remap_project"]),wi=/^(?:0|[1-9][0-9]*)$/,Ur=18446744073709551615n;function k(s){let e=Mr(s);throw u.debug("CLOUD_SYNC","Rejected invalid canonical content",{reason:e}),new Error(`canonical content: ${e}`)}function wr(s){return JSON.stringify(Zt(s,new Set))}function Zt(s,e){if(s===null||typeof s=="string"||typeof s=="boolean")return s;if(typeof s=="number")return Number.isFinite(s)||k("numbers must be finite"),!Number.isSafeInteger(s)&&Number.isInteger(s)&&k("integers must be safe; use decimal strings for uint64 values"),Object.is(s,-0)?0:s;typeof s!="object"&&k(`unsupported JSON value ${typeof s}`),e.has(s)&&k("cycles are not allowed"),e.add(s);try{if(Array.isArray(s))return s.map(o=>Zt(o,e));let t=Object.getPrototypeOf(s);t!==Object.prototype&&t!==null&&k("objects must be plain objects");let r=s,n={};for(let o of Object.keys(r).sort()){let i=r[o];i===void 0&&k(`undefined is not allowed at ${o}`),n[o]=Zt(i,e)}return n}finally{e.delete(s)}}function Ke(s,e={}){return typeof s!="string"||!wi.test(s)?k("decimal values must be unsigned base-10 strings without leading zeroes"):(BigInt(s)>Ur&&k("decimal value exceeds uint64"),e.positive&&s==="0"&&k("decimal value must be positive"),s)}function ct(s){let e=Ke(s);return BigInt(e)===Ur&&k("uint64 sequence overflow"),(BigInt(e)+1n).toString(10)}function ki(s){(s===null||typeof s!="object"||Array.isArray(s))&&k("mutation must be an object");let e=s;if((typeof e.op!="string"||!Ui.has(e.op))&&k("unsupported mutation op"),e.op==="set_title"){let o=je(e,["fields","op","target"],"set_title"),i=Et(o.target,["content_session_id","memory_session_id","platform_source"],"set_title.target");i.memory_session_id===void 0&&i.content_session_id===void 0&&k("set_title target requires a session identifier");for(let _ of["memory_session_id","content_session_id","platform_source"])i[_]!==void 0&&ie(i[_],_);let a=je(o.fields,["custom_title"],"set_title.fields");ie(a.custom_title,"custom_title");return}if(e.op==="set_prompt_session"){let o=je(e,["fields","op","target"],"set_prompt_session"),i=je(o.target,["origin_device_id","origin_local_id"],"set_prompt_session.target");xi(i.origin_device_id),Ke(i.origin_local_id);let a=Et(o.fields,["content_session_id","memory_session_id","platform_source","project"],"set_prompt_session.fields");ie(a.memory_session_id,"memory_session_id");for(let _ of["content_session_id","platform_source","project"])a[_]!==void 0&&ie(a[_],_);return}let t=je(e,["fields","op","where"],"remap_project"),r=Et(t.where,["memory_session_id","merged_into_project_is_null","project"],"remap_project.where");r.project!==void 0&&ie(r.project,"project"),r.memory_session_id!==void 0&&ie(r.memory_session_id,"memory_session_id"),r.merged_into_project_is_null!==void 0&&r.merged_into_project_is_null!==!0&&k("merged_into_project_is_null may only be true"),Object.keys(r).length===0&&k("remap_project where is empty");let n=Et(t.fields,["merged_into_project","project"],"remap_project.fields");n.project!==void 0&&ie(n.project,"project"),n.merged_into_project!==void 0&&ie(n.merged_into_project,"merged_into_project"),Object.keys(n).length===0&&k("remap_project fields are empty")}function es(s){ki(s)}function xi(s){return typeof s!="string"||s.length===0||Buffer.byteLength(s,"utf8")>128?k(`origin_device_id must be a non-empty string of at most ${128} UTF-8 bytes`):s}function ie(s,e){return typeof s!="string"||s.length===0||s.trim().length===0||Buffer.byteLength(s,"utf8")>vr?k(`${e} must be a non-blank string of at most ${vr} UTF-8 bytes`):s}function je(s,e,t){if(s===null||typeof s!="object"||Array.isArray(s))return k(`${t} must be an object`);let r=s,n=Object.keys(r).sort(),o=[...e].sort();return(n.length!==o.length||n.some((i,a)=>i!==o[a]))&&k(`${t} must contain exactly: ${o.join(", ")}`),r}function Et(s,e,t){if(s===null||typeof s!="object"||Array.isArray(s))return k(`${t} must be an object`);let r=s,n=new Set(e),o=Object.keys(r).find(i=>!n.has(i));return o&&k(`${t} contains unknown field ${o}`),r}var kr=require("node:crypto"),xr=s=>(0,kr.createHash)("sha256").update(wr(s)).digest("hex"),Pi=(s,e)=>s+"_"+xr([s,e]).slice(0,32),$i=(s,e,t)=>Pi(s,e)+xr(t).slice(0,32);var Fr=(s,e,t,r)=>$i("asset",s,[e,t,r]);var Pr=s=>typeof s=="string"&&/^__my_work_v\d+:/.test(s),ts=s=>`(COALESCE(${s}, '') GLOB '__my_work_v[0-9]*:*'
  AND substr(${s}, 12, instr(substr(${s}, 12), ':') - 1) NOT GLOB '*[^0-9]*')`;function $r(s,e){let t=o=>o.replace(/[A-Z]/g,i=>i.toLowerCase()),r=new Set(e.map(t)),n=e.at(-1);return s.map(o=>n&&r.has(t(o.project))?{...o,scope_project:n}:o)}function Hr(s){s.run(`
    CREATE TABLE IF NOT EXISTS work_state_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      list_name TEXT NOT NULL,
      fields TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `),s.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_project ON work_state_entries(project COLLATE NOCASE, list_name, id)"),Hi(s),s.exec(`CREATE INDEX IF NOT EXISTS work_feed_decisions_recent ON work_state_entries(list_name,created_at_epoch DESC,id DESC)
    WHERE list_name IN ('my-focus','my-rules','owner-goals');
    CREATE INDEX IF NOT EXISTS work_feed_decisions_by_task ON work_state_entries(list_name,json_extract(fields,'$.task'),created_at_epoch DESC)
    WHERE list_name IN ('my-focus','my-rules','owner-goals') AND json_valid(fields);`),ir(s)}function Hi(s){let e=new Set(s.query("PRAGMA table_info(work_state_entries)").all().map(t=>t.name));e.has("synced_at")||s.run("ALTER TABLE work_state_entries ADD COLUMN synced_at INTEGER"),e.has("origin_device_id")||s.run("ALTER TABLE work_state_entries ADD COLUMN origin_device_id TEXT"),e.has("origin_local_id")||s.run("ALTER TABLE work_state_entries ADD COLUMN origin_local_id TEXT"),e.has("sync_rev")||s.run("ALTER TABLE work_state_entries ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'"),s.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_unsynced ON work_state_entries(id) WHERE synced_at IS NULL"),s.run(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_work_state_entries_origin
    ON work_state_entries(origin_device_id, origin_local_id)
    WHERE origin_device_id IS NOT NULL
  `)}function Br(s,e){let t=e.createdAtEpoch??Date.now(),r=s.prepare(`
    INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?)
  `).run(e.project,e.listName,JSON.stringify(e.fields),new Date(t).toISOString(),t),n=Number(r.lastInsertRowid);return u.debug("DB","Work state entry appended",{id:n,project:e.project,listName:e.listName}),n}function Wr(s,e,t,r=""){if(e.length===0||Pr(t))return[];let n=e.map(()=>"?").join(", "),o=t===void 0?"":" AND list_name = ?",i=s.prepare(`
    SELECT id, project, list_name, fields, created_at_epoch
    FROM work_state_entries
    WHERE project COLLATE NOCASE IN (${n})${o}
      AND NOT (
        list_name GLOB '__my_work_v[0-9]*:*'
        AND substr(list_name, 12, instr(substr(list_name, 12), ':') - 1) NOT GLOB '*[^0-9]*'
      )
    ORDER BY created_at_epoch, COALESCE(origin_device_id, ?), COALESCE(CAST(origin_local_id AS INTEGER), id)
  `);try{return i.all(...e,...t===void 0?[]:[t],r).map(_=>({..._,fields:JSON.parse(_.fields)}))}finally{i.finalize()}}var Vr=require("crypto");function ut(s){let e=(s??"").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s]/gu," ").replace(/\s+/g," ").trim();return/[\p{L}\p{N}]/u.test(e)?e:""}function lt(s,e){let t=ut(s);if(!t||t!==ut(e))return!1;let r=n=>((n??"").normalize("NFC").toLowerCase().trim().replace(/^__([\s\S]*\s[\s\S]*)__$/u,"$1").match(/!==?|[\p{L}\p{N}\p{M}._/\\:@#=<>+~-]+/gu)??[]).map(o=>/^(?:\.+)$|[/\\]\.+$/u.test(o)?o:o.replace(/\.+$/u,"")).filter(o=>/^(?:\.+|[<>=]+|!==?)$/u.test(o)||/[/\\]/.test(o)||/[\p{L}\p{N}]/u.test(o)&&(/[._@#=<>+~]/.test(o)||/[\p{L}\p{N}\p{M}]:+[\p{L}\p{N}\p{M}]/u.test(o)||/^[a-z]:$/u.test(o)));return JSON.stringify(r(s))===JSON.stringify(r(e))}function te(s){return(s??"").toLowerCase().trim().split(/\s+/).filter(Boolean)}var Gr=!1;function se(s,...e){return typeof s.iterate=="function"?s.iterate(...e):(Gr||(Gr=!0,u.warn("DB","bun:sqlite lacks Statement.iterate(); falling back to .all()",{bunVersion:typeof Bun<"u"?Bun.version:"unknown",requiredBunVersion:">=1.1.31",impact:"rows are materialized in memory; upgrade Bun to restore streaming"})),s.all(...e))}function qe(s){return s<1e12?s*1e3:s}function ss(s,e){return Math.log(1+e/(s+.5))}function Xr(s,e){return t=>ss(s(t),e)}function jr(s,e){let t=new Map;for(let r of new Set(s))t.set(r,e(r));return t}function Kr(s,e,t){let r=jr(s,t),n=jr(e,t),o=0,i=0,a=0;for(let[_,d]of r){i+=d*d;let E=n.get(_);E!==void 0&&(o+=d*E)}for(let[,_]of n)a+=_*_;return i===0||a===0?0:o/Math.sqrt(i*a)}function qr(s,e,t,r){let n=new Set(s),o=new Set(e);for(let i of n)if(!o.has(i)&&t(i)>r)return!0;for(let i of o)if(!n.has(i)&&t(i)>r)return!0;return!1}function rs(s,e,t,r){if(lt(s,e))return{tier:"exact",method:"exact",score:1};let n=te(s),o=te(e),i=r.minSharedTokens??2,a=new Set(o),_=0;for(let E of new Set(n))a.has(E)&&_++;if(_<i)return{tier:"none",method:"none",score:0};let d=Kr(n,o,t);return d>=r.cosineThreshold&&!qr(n,o,t,r.vetoThetaIdf)?{tier:"candidate",method:"idf_cosine",score:d}:{tier:"none",method:"none",score:d}}function Ne(s,e){return!!s&&!!e}function Ve(s,e,t,r=!1){let n=ut(t);if(n==="")return null;let o=O(e),i=r?"subagent":"main";return(0,Vr.createHash)("sha256").update(`${s}\0${o}\0${i}\0${n}`).digest("hex").slice(0,32)}function Yr(s,e,t,r){if(t===null)return null;let n=s.prepare(`SELECT id, title, occurrence_count, created_at_epoch FROM observations WHERE project = ? AND title_norm_key = ? ORDER BY ${z("created_at_epoch")} ASC, id ASC`);try{for(let o of se(n,e,t)){let i=o;if(lt(r,i.title))return{id:i.id,occurrence_count:i.occurrence_count,created_at_epoch:i.created_at_epoch}}return null}finally{n.finalize()}}function Jr(s,e,t){let r=[...new Set(te(t))],n=s.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, 1) ON CONFLICT(project, token) DO UPDATE SET df = df + 1");for(let o of r)n.run(e,o);s.prepare("INSERT INTO dedup_meta (project, doc_count) VALUES (?, 1) ON CONFLICT(project) DO UPDATE SET doc_count = doc_count + 1").run(e)}function zr(s,e){return ss(s+1,e)}function Qr(s,e){return s.prepare("SELECT doc_count FROM dedup_meta WHERE project = ?").get(e)?.doc_count??0}function Zr(s,e,t){let r=Qr(s,e),n=t===void 0?s.prepare("SELECT token, df FROM token_df WHERE project = ?").all(e):s.prepare("SELECT token, df FROM token_df WHERE project = ? AND token IN (SELECT value FROM json_each(?))").all(e,JSON.stringify([...new Set(t)])),o=new Map(n.map(i=>[i.token,i.df]));return{idfFn:Xr(i=>o.get(i)??0,r),docCount:r}}function en(s){return s.prepare("INSERT OR IGNORE INTO observation_dedup_candidates (observation_id, duplicate_of_id, project, method, score, status, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")}function tn(s,e,t){return Qr(s,e)>=t}function Bi(s,e,t=Number.POSITIVE_INFINITY){return s.transaction(()=>{let r=s.prepare("SELECT COUNT(*) c FROM observations WHERE project = ?").get(e).c;if(r>t)return u.warn("DEDUP",`Skipping dedup backfill for project ${e}: ${r} rows exceeds cap ${t} (CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS)`),0;let n=s.prepare("SELECT o.id, o.title, o.agent_id, o.agent_type, s.platform_source FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.project = ?").all(e),o=s.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?"),i=s.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, ?)"),a=new Map;for(let _ of n){o.run(Ve(e,_.platform_source,_.title,Ne(_.agent_id,_.agent_type)),_.id);for(let d of new Set(te(_.title)))a.set(d,(a.get(d)??0)+1)}s.prepare("DELETE FROM token_df WHERE project = ?").run(e);for(let[_,d]of a)i.run(e,_,d);return s.prepare("INSERT INTO dedup_meta (project, doc_count, last_rebuild_doc_count, deleted_since_rebuild) VALUES (?, ?, ?, 0) ON CONFLICT(project) DO UPDATE SET doc_count = excluded.doc_count, last_rebuild_doc_count = excluded.last_rebuild_doc_count, deleted_since_rebuild = 0").run(e,n.length,n.length),n.length}).immediate()}function Wi(s,e,t){let r=Math.trunc(t.maxBackfillRows),n=Number.isSafeInteger(r)&&r<Number.MAX_SAFE_INTEGER?Math.max(0,r)+1:-1,o=s.prepare("SELECT id, title FROM observations WHERE project = ? AND title IS NOT NULL ORDER BY id ASC LIMIT ?").all(e,n);if(o.length<2)return 0;if(o.length>t.maxBackfillRows)return u.warn("DEDUP",`Skipping dedup sweep for project ${e}: more than ${t.maxBackfillRows} rows`),0;let{idfFn:i,docCount:a}=Zr(s,e),_={cosineThreshold:t.cosineThreshold,vetoThetaIdf:zr(t.idfVetoDf,a),minSharedTokens:t.minSharedTokens},d=o.map(A=>new Set(te(A.title))),E=new Map;for(let A of d)for(let M of A)E.set(M,(E.get(M)??0)+1);let c=Math.max(2,Math.ceil(Math.sqrt(o.length))*4),p=new Map;d.forEach((A,M)=>{for(let T of A){let L=E.get(T);if(L<2||L>c)continue;let g=p.get(T);g||(g=[],p.set(T,g)),g.push(M)}});let m=en(s),f=new Date().toISOString(),I=Date.now(),h=0,b=new Map;for(let A=0;A<o.length;A++){b.clear();for(let M of d[A]){let T=p.get(M);if(T)for(let L of T)L>A&&b.set(L,(b.get(L)??0)+1)}for(let[M,T]of b){if(T<t.minSharedTokens)continue;let L=rs(o[A].title,o[M].title,i,_);L.tier==="candidate"&&(h+=m.run(o[M].id,o[A].id,e,L.method,L.score,"pending",f,I).changes)}}return h}function sn(s,e){return s.prepare("SELECT DISTINCT project FROM observations").all().map(r=>r.project).map(r=>{let n=Bi(s,r,e.maxBackfillRows),o=Wi(s,r,e);return{project:r,docs:n,candidates:o}})}function rn(s,e,t,r,n){if(!r)return 0;let o=b=>s.prepare(`SELECT id, title, created_at_epoch FROM observations WHERE project = ? AND id != ? AND title IS NOT NULL AND created_at_epoch ${b} ${ke} ORDER BY created_at_epoch DESC, id DESC LIMIT ?`).all(e,t,n.maxScan),i=o(">="),a=o("<"),_=[...i,...a].sort((b,A)=>qe(A.created_at_epoch)-qe(b.created_at_epoch)||A.id-b.id).slice(0,n.maxScan);if(_.length===0)return 0;let d=new Set(te(r));for(let b of _)for(let A of te(b.title))d.add(A);let{idfFn:E,docCount:c}=Zr(s,e,d),p={cosineThreshold:n.cosineThreshold,vetoThetaIdf:zr(n.idfVetoDf,c),minSharedTokens:n.minSharedTokens};_.length===n.maxScan&&u.debug("DEDUP",`Tier-1 scan hit MAX_SCAN=${n.maxScan} for project ${e}; older rows covered by dedup-scan`);let m=en(s),f=new Date().toISOString(),I=Date.now(),h=0;for(let b of _){let A=rs(r,b.title,E,p);A.tier==="candidate"&&(h+=m.run(t,b.id,e,A.method,A.score,"pending",f,I).changes)}return h}var pt=["private","claude-mem-context","system_instruction","system-instruction","persisted-output","system-reminder"],Gi=new Set(pt),nn=/<([A-Za-z_][A-Za-z0-9_-]*)/y,on=/<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y;function Xi(s){let e=Object.fromEntries(pt.map(E=>[E,0]));if(!s.includes("<"))return{text:s,counts:e,total:0};let t=s.length,r=-1,n=new Map,o=[],i=0,a=0;for(;a<t;){if(s.charCodeAt(a)!==60){a+=1;continue}on.lastIndex=a;let E=on.exec(s);if(E){let p=E[1],m=n.get(p),f=m&&m.head<m.items.length?m.items[m.head]:void 0;f&&a>=f.attrEnd&&(m.head+=1,o.push([f.start,a+E[0].length]),e[p]+=1,i+=1),a+=E[0].length;continue}nn.lastIndex=a;let c=nn.exec(s);if(c&&Gi.has(c[1])){let p=c[1],m=a+c[0].length;if(m>r){let h=s.indexOf(">",m);r=h===-1?t:h}let f={start:a,attrEnd:r},I=n.get(p);I?I.items.push(f):n.set(p,{items:[f],head:0}),a=m;continue}a+=1}o.sort((E,c)=>E[0]-c[0]);let _="",d=0;for(let[E,c]of o)E>d&&(_+=s.slice(d,E)),c>d&&(d=c);return _+=s.slice(d),{text:_,counts:e,total:i}}var an=100;function ji(s){return Ki(s,Xi(s))}function Ki(s,{text:e,counts:t,total:r}){return r>an&&u.warn("SYSTEM","tag count exceeds limit",void 0,{tagCount:r,maxAllowed:an,contentLength:s.length}),{stripped:Re(e.trim(),Xe()).redacted,counts:t}}function ge(s){return ji(s).stripped}var qi=["task-notification"],zd=new RegExp(`^\\s*<(${qi.join("|")})\\b[^>]*>(?:(?!<\\1\\b|</\\1\\b)[\\s\\S])*</\\1>\\s*$`),Qd=256*1024;function _n(s,e,t){let r=Math.min(s.length,Math.max(0,Math.floor(e))),n=Math.max(r,s.length-Math.max(0,Math.floor(t))),o=i=>{let a=s.charCodeAt(i-1),_=s.charCodeAt(i);return a>=55296&&a<=56319&&_>=56320&&_<=57343};return o(r)&&r--,o(n)&&n++,{head:s.slice(0,r),tail:s.slice(n)}}var ce=4e3,Ye="[media prompt]",dn="";function ue(s){let e=ge(s).trim();return e.length<=ce?e:(u.debug("DB","Truncated stored prompt text to the configured cap",{originalLength:e.length,storedLength:ce}),`${_n(e,ce-1,0).head}\u2026`)}function En(s){return s.length>=ce-1&&s.endsWith("\u2026")}function cn(s,e,t,r,n){let o=Date.now()-r,i=n!==void 0?"up.session_db_id = ?":"up.content_session_id = ?",a=n??e;return s.prepare(`
    SELECT
      up.*,
      s.memory_session_id,
      s.project,
      COALESCE(s.platform_source, '${N}') as platform_source
    FROM user_prompts up
    JOIN sdk_sessions s ON up.session_db_id = s.id
    WHERE ${i}
      AND up.prompt_text = ?
      AND up.created_at_epoch >= ?
    ORDER BY up.created_at_epoch DESC
    LIMIT 1
  `).get(a,t,o)??void 0}function un(s,e){let t=s.prepare(`
    SELECT up.prompt_number AS promptNumber, up.prompt_text AS text, up.submitted_by_agent_id AS agentId
    FROM user_prompts up
    WHERE up.session_db_id = ?
      AND (up.submitted_by_agent_id IS NULL OR up.submitted_by_agent_id = '${dn}')
      AND ${xe}
    ORDER BY up.prompt_number ASC, up.created_at_epoch ASC, up.id ASC
  `).all(e),r=t.flatMap((n,o)=>n.agentId===null?[]:[{promptNumber:n.promptNumber,text:n.text,isFirstOfSession:o===0,isStoredCopyCut:En(n.text)}]);return{prompts:r,unattributedPromptCount:t.length-r.length}}var ln=120,Vi=new RegExp(`<(?:${pt.join("|")})(?=[\\s>/])`,"i");function Yi(s){let e=ge(s.length>ce?s.slice(0,ce):s),t=e.search(Vi);return t<0?e:e.slice(0,t)}function pn(s){if(!s)return null;let e=Yi(s).trim();if(!e||e===Ye)return null;let t=Array.from(e);return t.length<=ln?e:`${t.slice(0,ln-1).join("").trimEnd()}\u2026`}var Ji=require("bun:sqlite");var mn=5e3,zi=4194304,Oe=80;function Tn(s){let e=s.prepare("PRAGMA user_version");try{return e.get().user_version}finally{e.finalize()}}var mt=class extends Error{reason="schema_newer_than_binary";constructor(e){super(e),this.name="SchemaNewerThanBinaryError"}};function Tt(s,e){s.run(`PRAGMA busy_timeout = ${mn}`);let t=Tn(s);if(!(t<=e))throw new mt(`SQLite database has schema v${t}; this claude-mem knows up to schema v${e}. Upgrade claude-mem before opening this database.`)}function St(s,e){Tt(s,e),Tn(s)<e&&s.run(`PRAGMA user_version = ${e}`)}function Sn(s,e){s.transaction(()=>St(s,e)).immediate()}function Qi(s){let e=s.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    LIMIT 1
  `);try{return e.get()!=null}finally{e.finalize()}}function fe(s,e,t){try{s.run(e)}catch(r){let n=r instanceof Error?r:new Error(String(r));throw u.warn("DB",`Failed to apply SQLite pragma ${t}`,{sql:e},n),r}}function ns(s,e={}){let{enableWal:t=!0,enableIncrementalAutoVacuum:r=!0}=e;fe(s,`PRAGMA busy_timeout = ${mn}`,"busy_timeout"),fe(s,"PRAGMA foreign_keys = ON","foreign_keys"),fe(s,"PRAGMA synchronous = NORMAL","synchronous"),fe(s,`PRAGMA journal_size_limit = ${zi}`,"journal_size_limit"),r&&!Qi(s)&&fe(s,"PRAGMA auto_vacuum = INCREMENTAL","auto_vacuum"),t&&fe(s,"PRAGMA journal_mode = WAL","journal_mode")}var mE=Date.UTC(2027,0,1);var Zi=80;function An(s,e){return s.query("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?").get("table",e)!==null}function Nn(s,e){s.transaction(()=>{An(s,"observer_usage_tracking")||(s.run(`CREATE TABLE IF NOT EXISTS observer_model_calls (
        call_id TEXT PRIMARY KEY,
        session_db_id INTEGER NOT NULL,
        ended_at_epoch INTEGER NOT NULL,
        provider TEXT NOT NULL,
        model TEXT,
        billing TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        cache_creation_tokens INTEGER NOT NULL,
        cache_read_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        has_reported_usage INTEGER NOT NULL,
        call_count INTEGER NOT NULL DEFAULT 1,
        cache_creation_1h_tokens INTEGER
      )`),s.run("CREATE INDEX IF NOT EXISTS idx_observer_model_calls_ended_at ON observer_model_calls(ended_at_epoch)"),An(s,"observer_usage_legacy_daily")||sa(s,e),s.run(`CREATE TABLE observer_usage_tracking (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        tracked_since_epoch INTEGER NOT NULL
      )`),s.query("INSERT INTO observer_usage_tracking (id, tracked_since_epoch) VALUES (1, ?)").run(e)),s.query("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Zi,new Date(e).toISOString())}).immediate()}var Rn=864e5,ea=1e12;function ta(s,e){return(Math.floor(s/Rn)-(e-1))*Rn}function sa(s,e){s.run(`CREATE TABLE observer_usage_legacy_daily (
    day_utc TEXT NOT NULL,
    model TEXT NOT NULL,
    discovery_tokens INTEGER NOT NULL,
    PRIMARY KEY (day_utc, model)
  ) WITHOUT ROWID`);let t=ta(e,30);s.query(`
    WITH old_observations AS (
      SELECT memory_session_id, prompt_number, generated_by_model AS model, discovery_tokens,
        CASE WHEN created_at_epoch < $millis THEN created_at_epoch * 1000 ELSE created_at_epoch END AS stamp
      FROM observations
      WHERE origin_device_id IS NULL AND (
        (created_at_epoch >= $start AND created_at_epoch < $cutover AND created_at_epoch >= $millis)
        OR (created_at_epoch >= $start / 1000.0 AND created_at_epoch < $cutover / 1000.0 AND created_at_epoch < $millis)
      )
    ),
    old_summaries AS (
      SELECT memory_session_id, prompt_number, discovery_tokens,
        CASE WHEN created_at_epoch < $millis THEN created_at_epoch * 1000 ELSE created_at_epoch END AS stamp
      FROM session_summaries
      WHERE origin_device_id IS NULL AND discovery_tokens > 0 AND (
        (created_at_epoch >= $start AND created_at_epoch < $cutover AND created_at_epoch >= $millis)
        OR (created_at_epoch >= $start / 1000.0 AND created_at_epoch < $cutover / 1000.0 AND created_at_epoch < $millis)
      )
    ),
    observation_turns AS (
      SELECT memory_session_id, stamp,
        CASE WHEN MIN(prompt_number) = MAX(prompt_number) THEN MIN(prompt_number) END AS prompt_number,
        SUM(DISTINCT CASE WHEN discovery_tokens > 0 THEN discovery_tokens END) AS tokens,
        CASE WHEN COUNT(DISTINCT COALESCE(model, '')) = 1 THEN COALESCE(MIN(model), '') ELSE '' END AS model
      FROM old_observations
      GROUP BY memory_session_id, stamp
    ),
    evidence AS (
      SELECT memory_session_id, stamp, tokens, model FROM observation_turns
      UNION ALL
      SELECT summary.memory_session_id, summary.stamp, MAX(summary.discovery_tokens), NULL
      FROM old_summaries summary
      -- Updating a summary can move its timestamp while keeping the original token count.
      -- Only an equal count for the same prompt suggests a shared legacy call.
      WHERE NOT EXISTS (
        SELECT 1 FROM observation_turns turn
        WHERE turn.memory_session_id = summary.memory_session_id
          AND turn.prompt_number = summary.prompt_number AND summary.prompt_number <> 0
          AND turn.stamp < summary.stamp AND turn.tokens = summary.discovery_tokens
      )
      GROUP BY memory_session_id, stamp
    ),
    turns AS (
      SELECT stamp, MAX(tokens) AS tokens, COALESCE(MAX(model), '') AS model
      FROM evidence
      GROUP BY memory_session_id, stamp
    )
    INSERT INTO observer_usage_legacy_daily (day_utc, model, discovery_tokens)
    SELECT strftime('%Y-%m-%d', stamp / 1000.0, 'unixepoch'), model, SUM(tokens)
    FROM turns
    WHERE tokens > 0
    GROUP BY 1, 2
  `).run({$start:t,$cutover:e,$millis:ea})}var gn=require("node:crypto");function fn(s){s.transaction(()=>{s.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_source_refs'").get()||s.exec(`
      CREATE TABLE library_source_refs (
        deliverable_id INTEGER UNIQUE REFERENCES deliverables(id) ON DELETE CASCADE,
        attachment_id TEXT UNIQUE REFERENCES media_attachments(id) ON DELETE CASCADE,
        asset_id TEXT UNIQUE, origin TEXT, source_event TEXT, output_slot TEXT, version TEXT, event_at INTEGER,
        CHECK ((deliverable_id IS NULL) <> (attachment_id IS NULL))
      );
      CREATE INDEX library_source_order ON library_source_refs(event_at DESC, asset_id DESC);
      CREATE INDEX library_source_unindexed ON library_source_refs(asset_id) WHERE asset_id IS NULL;
      INSERT INTO library_source_refs(deliverable_id) SELECT id FROM deliverables;
      INSERT INTO library_source_refs(attachment_id) SELECT DISTINCT attachment_id FROM observation_media_links;

      CREATE TRIGGER library_deliverable_insert AFTER INSERT ON deliverables BEGIN
        INSERT INTO library_source_refs(deliverable_id) VALUES(NEW.id);
      END;
      CREATE TRIGGER library_deliverable_update AFTER UPDATE OF occurred_at_epoch ON deliverables BEGIN
        UPDATE library_source_refs SET event_at=NEW.occurred_at_epoch WHERE deliverable_id=NEW.id;
      END;
      CREATE TRIGGER library_deliverable_delete AFTER DELETE ON deliverables BEGIN
        DELETE FROM library_source_refs WHERE deliverable_id=OLD.id;
      END;
      CREATE TRIGGER library_media_link_insert AFTER INSERT ON observation_media_links BEGIN
        INSERT INTO library_source_refs(attachment_id) VALUES(NEW.attachment_id)
          ON CONFLICT(attachment_id) DO UPDATE SET asset_id=NULL;
      END;
      CREATE TRIGGER library_media_link_delete AFTER DELETE ON observation_media_links BEGIN
        DELETE FROM library_source_refs WHERE attachment_id=OLD.attachment_id
          AND NOT EXISTS(SELECT 1 FROM observation_media_links WHERE attachment_id=OLD.attachment_id);
        UPDATE library_source_refs SET asset_id=NULL WHERE attachment_id=OLD.attachment_id;
      END;
    `);let e=`EXISTS(SELECT 1 FROM media_event_refs m JOIN media_events e ON e.event_key=m.event_key
      WHERE m.attachment_id=OLD.attachment_id AND e.state='retained' AND e.library_prompt_id IS NOT NULL)`;s.query("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='library_media_event_insert'").get()||s.exec(`
      DROP TRIGGER IF EXISTS library_media_link_delete;
      CREATE TRIGGER library_media_link_delete AFTER DELETE ON observation_media_links BEGIN
        DELETE FROM library_source_refs WHERE attachment_id=OLD.attachment_id AND NOT ${e}
          AND NOT EXISTS(SELECT 1 FROM observation_media_links WHERE attachment_id=OLD.attachment_id);
        UPDATE library_source_refs SET asset_id=NULL WHERE attachment_id=OLD.attachment_id;
      END;
      CREATE TRIGGER library_media_event_insert AFTER INSERT ON media_event_refs
      WHEN EXISTS(SELECT 1 FROM media_events WHERE event_key=NEW.event_key AND state='retained' AND library_prompt_id IS NOT NULL)
      BEGIN
        INSERT INTO library_source_refs(attachment_id) VALUES(NEW.attachment_id) ON CONFLICT DO NOTHING;
      END;
      CREATE TRIGGER library_media_event_delete AFTER DELETE ON media_event_refs BEGIN
        DELETE FROM library_source_refs WHERE attachment_id=OLD.attachment_id AND NOT ${e}
          AND NOT EXISTS(SELECT 1 FROM observation_media_links WHERE attachment_id=OLD.attachment_id);
      END;
    `)}).immediate()}var At=(...s)=>(0,gn.createHash)("sha256").update(JSON.stringify(s)).digest("hex");function On(s,e){!e||!s.query("SELECT 1 FROM library_source_refs WHERE asset_id IS NULL LIMIT 1").get()||s.transaction(()=>{let t=s.query(`
      SELECT r.rowid AS refId,r.deliverable_id,r.attachment_id,
        d.source_event_id,d.platform_source,d.content_session_id,d.output_slot,d.asset_version,d.sha256,d.occurred_at_epoch
      FROM library_source_refs r LEFT JOIN deliverables d ON d.id=r.deliverable_id
      WHERE r.asset_id IS NULL AND r.rowid>? ORDER BY r.rowid LIMIT 256`),r=s.query(`
      SELECT o.created_at_epoch AS at FROM observation_media_links l
      JOIN observations o ON o.id=l.observation_id WHERE l.attachment_id=?
      ORDER BY o.created_at_epoch, o.id LIMIT 1`),n=s.query(`SELECT e.created_at AS at FROM media_event_refs r
      JOIN media_events e ON e.event_key=r.event_key WHERE r.attachment_id=? AND e.state='retained'
      AND e.library_prompt_id IS NOT NULL ORDER BY e.created_at LIMIT 1`),o=s.query(`UPDATE library_source_refs SET
      asset_id=?, origin=?, source_event=?, output_slot=?, version=?, event_at=? WHERE rowid=?`),i=0;for(;;){let a=t.all(i);if(!a.length)break;for(let _ of a){i=_.refId;let d=e,E,c,p,m;if(_.attachment_id!==null){let f=r.get(_.attachment_id)??n.get(_.attachment_id);if(!f)continue;d="media-v1",E=_.attachment_id,c="image",p="1",m=f.at}else E=_.source_event_id===null?At("deliverable",_.deliverable_id):At(_.platform_source,_.content_session_id,_.source_event_id),c=_.output_slot===null?"file":At(_.output_slot),p=_.asset_version===null?_.sha256??"1":At(_.asset_version),m=_.occurred_at_epoch;o.run(Fr(d,E,c,p),d,E,c,p,m,_.refId)}}})()}function gt(s){let e=`a.id IN (${s.candidateAttachmentIdsSql})
      AND a.state!='deleted'
      AND NOT EXISTS (SELECT 1 FROM media_event_refs r
        WHERE r.attachment_id=a.id AND NOT (${s.eventRefsBeingRemovedSql}))
      AND NOT EXISTS (SELECT 1 FROM observation_media_links l
        WHERE l.attachment_id=a.id AND NOT (${s.observationLinksBeingRemovedSql}))`;return[`INSERT OR IGNORE INTO media_cleanup_jobs (attachment_id, directory, queued_at)
      SELECT a.id, a.id, CAST(strftime('%s','now') AS INTEGER)*1000 FROM media_attachments a
      WHERE ${e}`,`INSERT OR IGNORE INTO media_cloud_deletions (attachment_id, queued_at)
      SELECT a.id, CAST(strftime('%s','now') AS INTEGER)*1000 FROM media_attachments a
      WHERE ${e}
        AND a.origin='native' AND (a.upload_state='uploaded' OR a.upload_attempts>0)`,`UPDATE media_attachments SET state='deleted', upload_state='cancelled'
      WHERE id IN (SELECT a.id FROM media_attachments a WHERE ${e})`]}var Rt="SELECT event_key FROM media_events WHERE session_db_id=OLD.id",ra=gt({candidateAttachmentIdsSql:"SELECT attachment_id FROM observation_media_links WHERE observation_id=OLD.id",eventRefsBeingRemovedSql:"0",observationLinksBeingRemovedSql:"l.observation_id=OLD.id"}),na=gt({candidateAttachmentIdsSql:`SELECT attachment_id FROM media_event_refs WHERE event_key IN (${Rt})`,eventRefsBeingRemovedSql:`r.event_key IN (${Rt})`,observationLinksBeingRemovedSql:"0"}),Nt="SELECT event_key FROM media_events WHERE library_prompt_id=OLD.id",oa=gt({candidateAttachmentIdsSql:`SELECT attachment_id FROM media_event_refs WHERE event_key IN (${Nt})`,eventRefsBeingRemovedSql:`r.event_key IN (${Nt})`,observationLinksBeingRemovedSql:"0"}),LE=gt({candidateAttachmentIdsSql:"SELECT attachment_id FROM media_event_refs WHERE event_key=$eventKey",eventRefsBeingRemovedSql:"r.event_key=$eventKey",observationLinksBeingRemovedSql:"0"});function hn(s){s.transaction(()=>{s.exec(`
      CREATE TABLE IF NOT EXISTS media_events (
        event_key TEXT PRIMARY KEY, session_db_id INTEGER NOT NULL,
        platform TEXT NOT NULL, event_identity TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'retained' CHECK(state IN ('retained','deleted')),
        result_state TEXT NOT NULL DEFAULT 'unprocessed' CHECK(result_state IN ('unprocessed','stored','skipped')),
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_media_events_session ON media_events(session_db_id);
      CREATE TABLE IF NOT EXISTS media_attachments (
        id TEXT PRIMARY KEY, replay_key TEXT NOT NULL UNIQUE, provenance TEXT NOT NULL,
        recipe TEXT NOT NULL CHECK(recipe IN ('screenshot-v1','photo-v1')),
        state TEXT NOT NULL CHECK(state IN ('converting','ready','failed','deleted')),
        failure_code TEXT, encoder_version TEXT, variants TEXT,
        lease_until INTEGER NOT NULL DEFAULT 0,
        upload_state TEXT NOT NULL DEFAULT 'pending' CHECK(upload_state IN ('pending','uploaded','failed','cancelled')),
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS media_event_refs (
        event_key TEXT NOT NULL, attachment_id TEXT NOT NULL, label TEXT NOT NULL,
        PRIMARY KEY(event_key,attachment_id), UNIQUE(event_key,label),
        FOREIGN KEY(event_key) REFERENCES media_events(event_key),
        FOREIGN KEY(attachment_id) REFERENCES media_attachments(id)
      );
      CREATE TABLE IF NOT EXISTS observation_media_links (
        observation_id INTEGER NOT NULL, attachment_id TEXT NOT NULL, event_key TEXT NOT NULL,
        label TEXT NOT NULL, inspection TEXT NOT NULL DEFAULT 'uninspected'
          CHECK(inspection IN ('inspected','uninspected')),
        PRIMARY KEY(observation_id,attachment_id),
        FOREIGN KEY(attachment_id) REFERENCES media_attachments(id)
      );
      CREATE INDEX IF NOT EXISTS idx_media_links_attachment ON observation_media_links(attachment_id);
      CREATE TABLE IF NOT EXISTS media_cleanup_jobs (
        attachment_id TEXT PRIMARY KEY, directory TEXT NOT NULL,
        queued_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        retry_at INTEGER NOT NULL DEFAULT 0, last_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_media_event_refs_attachment ON media_event_refs(attachment_id);
      -- v70: durable source-event -> observation result mapping, written in the
      -- storeObservations transaction so a replayed event recovers its committed
      -- result without another model call.
      CREATE TABLE IF NOT EXISTS media_event_results (
        event_key TEXT NOT NULL, observation_id INTEGER NOT NULL,
        PRIMARY KEY(event_key, observation_id)
      );
      CREATE INDEX IF NOT EXISTS idx_media_event_results_observation ON media_event_results(observation_id);
      -- v71: durable cloud media deletions (offline-safe). Drained by
      -- MediaCloudSync; a row survives restarts and reconnects.
      CREATE TABLE IF NOT EXISTS media_cloud_deletions (
        attachment_id TEXT PRIMARY KEY, queued_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0, last_error TEXT
      );
    `),he(s,"media_attachments","origin","TEXT NOT NULL DEFAULT 'native'"),he(s,"media_attachments","upload_attempts","INTEGER NOT NULL DEFAULT 0"),he(s,"media_attachments","upload_retry_at","INTEGER NOT NULL DEFAULT 0"),he(s,"media_attachments","upload_error","TEXT"),s.exec("CREATE INDEX IF NOT EXISTS idx_media_attachments_upload ON media_attachments(upload_state, upload_retry_at)"),he(s,"media_events","carry_prompt_number","INTEGER"),he(s,"media_events","library_prompt_id","INTEGER"),s.exec("CREATE INDEX IF NOT EXISTS idx_media_library_prompt ON media_events(library_prompt_id) WHERE library_prompt_id IS NOT NULL"),s.exec(`CREATE INDEX IF NOT EXISTS idx_media_events_carry ON media_events(session_db_id, carry_prompt_number)
      WHERE carry_prompt_number IS NOT NULL`),s.exec(`
      -- Recreated every startup so an older trigger definition never lingers.
      DROP TRIGGER IF EXISTS media_observation_delete;
      CREATE TRIGGER media_observation_delete AFTER DELETE ON observations BEGIN
        ${ra.join(`;
        `)};
        DELETE FROM observation_media_links WHERE observation_id=OLD.id;
        DELETE FROM media_event_results WHERE observation_id=OLD.id;
      END;
      CREATE TRIGGER IF NOT EXISTS media_library_prompt_delete AFTER DELETE ON user_prompts BEGIN
        ${oa.join(`;
        `)};
        DELETE FROM media_event_refs WHERE event_key IN (${Nt});
        DELETE FROM media_event_results WHERE event_key IN (${Nt});
        UPDATE media_events SET state='deleted' WHERE library_prompt_id=OLD.id;
      END;
      DROP TRIGGER IF EXISTS media_session_delete;
      CREATE TRIGGER media_session_delete BEFORE DELETE ON sdk_sessions BEGIN
        ${na.join(`;
        `)};
        DELETE FROM media_event_refs WHERE event_key IN (${Rt});
        DELETE FROM media_event_results WHERE event_key IN (${Rt});
        UPDATE media_events SET state='deleted' WHERE session_db_id=OLD.id;
      END;
    `);let e=new Date().toISOString();s.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(69,e),s.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(70,e),s.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(71,e),s.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(72,e)})()}function he(s,e,t,r){s.prepare(`PRAGMA table_info(${e})`).all().some(o=>o.name===t)||s.exec(`ALTER TABLE ${e} ADD COLUMN ${t} ${r}`)}var os="\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Myanmar}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF",In=new RegExp(`[${os}]`,"u"),CE=new RegExp(`[${os}]+|[^\\s${os}]+`,"gu");var wE=1440*60*1e3;var ft=s=>`(SELECT state = 'ready' OR ${s}.id <= cursor FROM tool_uses_search_schema WHERE id = 1)`,BE=`
CREATE TRIGGER tool_uses_fts_ai AFTER INSERT ON tool_uses WHEN ${ft("new")} BEGIN
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response) VALUES(new.id, new.tool_input, new.tool_response);
END;
CREATE TRIGGER tool_uses_fts_ad AFTER DELETE ON tool_uses WHEN ${ft("old")} BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    VALUES('delete', old.id, old.tool_input, old.tool_response);
END;
CREATE TRIGGER tool_uses_fts_au AFTER UPDATE OF id, tool_input, tool_response ON tool_uses
WHEN old.id IS NOT new.id OR old.tool_input IS NOT new.tool_input OR old.tool_response IS NOT new.tool_response BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    SELECT 'delete', old.id, old.tool_input, old.tool_response WHERE ${ft("old")};
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response)
    SELECT new.id, new.tool_input, new.tool_response WHERE ${ft("new")};
END;`;var ca=require("bun:sqlite"),Mn=require("node:crypto");var yn=["title","subtitle","narrative","text"],vn=["facts","concepts"],Un=["files_read","files_modified"],wn=["project","type"],kn=["request","investigated","learned","completed","next_steps","notes"];var KE=1024n*1024n;function Cn(s){return`CASE WHEN json_valid(${s}) AND instr(${s}, char(0)) = 0 THEN
    CASE WHEN json_type(${s}) IN ('array', 'text') THEN coalesce((
      SELECT group_concat(value, ' ') FROM json_each(${s}) WHERE type = 'text'
    ), '') ELSE '' END
    ELSE ${s} END`}function ua(s,e){let t=yn.map(n=>`${s}.${n}`),r=vn.map(n=>`${s}.${n}`);return e?[...t,...r.map(Cn),...wn.map(n=>`${s}.${n}`),...Un.map(n=>Cn(`${s}.${n}`))]:[...t,...r]}function la(s,e){let t=kn.map(r=>`${s}.${r}`);return e?[...t,`${s}.project`]:t}function Dn(s,e,t){return{index:`${s}_substring_fts`,cursor:`${s}_substring_cursor`,bodyVersion:(0,Mn.createHash)("sha256").update(JSON.stringify([pa(t,"row"),e])).digest("hex"),triggers:[`${s}_substring_ai`,`${s}_substring_ad`,`${s}_substring_au`],indexedColumns:["id",...e],columns:t}}var qE={observations:Dn("observation",[...yn,...vn,...wn,...Un],ua),session_summaries:Dn("summary",[...kn,"project"],la)};function pa(s,e){return s(e,!0).map(t=>`coalesce(${t}, '')`).join(" || ' ' || ")}var VE=new RegExp("[ik]|(?=[^\\x00-\\x7f])\\p{Cased}","u");var Ta=require("bun:sqlite");var is=`
  CREATE TRIGGER IF NOT EXISTS observations_ai AFTER INSERT ON observations BEGIN
    INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES (new.id, new.title, new.subtitle, new.narrative, new.text, new.facts, new.concepts);
  END;

  CREATE TRIGGER IF NOT EXISTS observations_ad AFTER DELETE ON observations BEGIN
    INSERT INTO observations_fts(observations_fts, rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES('delete', old.id, old.title, old.subtitle, old.narrative, old.text, old.facts, old.concepts);
  END;

  CREATE TRIGGER IF NOT EXISTS observations_au
  AFTER UPDATE OF title, subtitle, narrative, text, facts, concepts ON observations BEGIN
    INSERT INTO observations_fts(observations_fts, rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES('delete', old.id, old.title, old.subtitle, old.narrative, old.text, old.facts, old.concepts);
    INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES (new.id, new.title, new.subtitle, new.narrative, new.text, new.facts, new.concepts);
  END;
`,as=`
  CREATE TRIGGER IF NOT EXISTS session_summaries_ai AFTER INSERT ON session_summaries BEGIN
    INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES (new.id, new.request, new.investigated, new.learned, new.completed, new.next_steps, new.notes);
  END;

  CREATE TRIGGER IF NOT EXISTS session_summaries_ad AFTER DELETE ON session_summaries BEGIN
    INSERT INTO session_summaries_fts(session_summaries_fts, rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES('delete', old.id, old.request, old.investigated, old.learned, old.completed, old.next_steps, old.notes);
  END;

  CREATE TRIGGER IF NOT EXISTS session_summaries_au
  AFTER UPDATE OF request, investigated, learned, completed, next_steps, notes ON session_summaries BEGIN
    INSERT INTO session_summaries_fts(session_summaries_fts, rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES('delete', old.id, old.request, old.investigated, old.learned, old.completed, old.next_steps, old.notes);
    INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES (new.id, new.request, new.investigated, new.learned, new.completed, new.next_steps, new.notes);
  END;
`;var xn=`(SELECT id, rev,
  CASE WHEN json_type(candidate, '$.fields') = 'object' AND CASE json_extract(candidate, '$.op')
    WHEN 'set_title' THEN json_type(candidate, '$.target') = 'object'
    WHEN 'set_prompt_session' THEN json_type(candidate, '$.target') = 'object'
    WHEN 'remap_project' THEN json_type(candidate, '$.where') = 'object'
    ELSE 0 END THEN candidate ELSE NULL END AS mutation
  FROM (SELECT id, CAST(rev AS TEXT) AS rev,
    CASE WHEN canonical_body IS NOT NULL THEN CASE WHEN json_valid(canonical_body) THEN
      CASE WHEN json_type(canonical_body, '$.mutation') = 'object'
        THEN json_extract(canonical_body, '$.mutation') END END
      ELSE CASE WHEN json_valid(body) THEN
        CASE WHEN json_type(body) = 'object' THEN body END END
      END AS candidate FROM sync_outbox))`,Sa=`(SELECT * FROM ${xn} ORDER BY id LIMIT 1)`;var Ot=s=>`CASE WHEN json_valid(o.body) THEN json_extract(o.body, '$.payload.${s}') END`,Aa={kind:"o.kind",localId:"o.origin_local_id",rev:"o.entity_rev",deleted:"o.deleted",project:Ot("project"),memory:Ot("memory_session_id"),content:Ot("content_session_id"),merged:Ot("merged_into_project")};var Wc=ts("list_name");function Fn(s){s.run(`CREATE TABLE IF NOT EXISTS sync_recovery_jobs (
    id TEXT PRIMARY KEY, preview_token TEXT NOT NULL UNIQUE, device_id TEXT NOT NULL,
    scope_json TEXT NOT NULL, epoch TEXT, status TEXT NOT NULL, pause_reason TEXT,
    created_at_epoch INTEGER NOT NULL, updated_at_epoch INTEGER NOT NULL)`),s.run(`CREATE TABLE IF NOT EXISTS sync_recovery_items (
    job_id TEXT NOT NULL, kind TEXT NOT NULL, origin_local_id TEXT NOT NULL, entity_id TEXT NOT NULL,
    selected_rev TEXT NOT NULL, selected_sha256 TEXT NOT NULL, estimated_bytes INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'selected', queued_rev TEXT, queued_sha256 TEXT, queued_epoch TEXT,
    acknowledged_epoch TEXT, detail TEXT, updated_at_epoch INTEGER NOT NULL,
    PRIMARY KEY(job_id, kind, origin_local_id))`),s.query("PRAGMA table_info(sync_recovery_items)").all().some(t=>t.name==="queued_epoch")||s.run("ALTER TABLE sync_recovery_items ADD COLUMN queued_epoch TEXT"),s.run("CREATE INDEX IF NOT EXISTS idx_sync_recovery_selection ON sync_recovery_items(job_id, status, kind, origin_local_id)"),s.run("CREATE INDEX IF NOT EXISTS idx_sync_recovery_entity_revision ON sync_recovery_items(entity_id, queued_rev, queued_sha256)"),s.run("CREATE INDEX IF NOT EXISTS idx_sync_recovery_jobs_active ON sync_recovery_jobs(device_id, status, created_at_epoch)"),s.run(`CREATE TABLE IF NOT EXISTS sync_recovery_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, entity_id TEXT NOT NULL,
    entity_rev TEXT NOT NULL, operation_sha256 TEXT NOT NULL, epoch TEXT, event TEXT NOT NULL,
    created_at_epoch INTEGER NOT NULL)`)}var Pn=`CASE WHEN json_valid(o.concepts) THEN CASE
    WHEN json_type(o.concepts) = 'array' THEN o.concepts
    WHEN json_type(o.concepts) = 'text' THEN json_array(json_extract(o.concepts, '$'))
    ELSE json_array(o.concepts) END ELSE json_array(o.concepts) END`;var Ie=["observation","summary","prompt"];var Je={observation:["title","subtitle","narrative","text","facts"],summary:["request","investigated","learned","completed","next_steps","notes"],prompt:["prompt_text"]};function $n(s){return s.map(e=>e?.trim()).filter(Boolean).join(`
`)}function ga(s){if(!s)return[];try{let e=JSON.parse(s);return Array.isArray(e)?e.filter(t=>typeof t=="string"):[typeof e=="string"?e:s]}catch{return[s]}}function Hn(s){return $n(Je.observation.flatMap(e=>e==="facts"?ga(s.facts):[s[e]]))}function Bn(s){return $n(Je.summary.map(e=>s[e]))}function Wn(s){return s.prompt_text?.trim()??""}var _s={observation:{table:"observations",render:Hn},summary:{table:"session_summaries",render:Bn},prompt:{table:"user_prompts",render:Wn}},Le=8,_u=1<<Le;function Gn(s){s.run(`
    CREATE TABLE IF NOT EXISTS search_vectors (
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${Ie.map(e=>`'${e}'`).join(", ")})),
      doc_id INTEGER NOT NULL,
      chunk INTEGER NOT NULL,
      model TEXT NOT NULL,
      dims INTEGER NOT NULL,
      scale REAL NOT NULL,
      vector BLOB NOT NULL,
      text_hash TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL,
      PRIMARY KEY (doc_kind, doc_id, chunk, model)
    ) WITHOUT ROWID
  `),s.run(`
    CREATE TABLE IF NOT EXISTS search_vector_failures (
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${Ie.map(e=>`'${e}'`).join(", ")})),
      doc_id INTEGER NOT NULL,
      model TEXT NOT NULL,
      text_hash TEXT NOT NULL,
      error TEXT NOT NULL,
      failed_at_epoch INTEGER NOT NULL,
      PRIMARY KEY (doc_kind, doc_id, model)
    ) WITHOUT ROWID
  `),s.run(`
    CREATE TABLE IF NOT EXISTS search_index_revisions (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      documents INTEGER NOT NULL,
      vectors INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO search_index_revisions VALUES (1, 0, 0);
  `);for(let e of["INSERT","UPDATE","DELETE"])s.run(`
      CREATE TRIGGER IF NOT EXISTS search_index_vectors_${e} AFTER ${e} ON search_vectors
      BEGIN UPDATE search_index_revisions SET vectors = vectors + 1 WHERE id = 1; END
    `),s.run(`
      CREATE TRIGGER IF NOT EXISTS search_index_failures_${e} AFTER ${e} ON search_vector_failures
      BEGIN UPDATE search_index_revisions SET vectors = vectors + 1 WHERE id = 1; END
    `);s.transaction(()=>{let e=s.query("SELECT 1 FROM sqlite_master WHERE name = 'search_index_pages'").get();if(s.run(`
      CREATE TABLE IF NOT EXISTS search_index_pages (
        kind TEXT NOT NULL, page INTEGER NOT NULL, documents INTEGER NOT NULL, vectors INTEGER NOT NULL,
        PRIMARY KEY (kind, page)
      ) WITHOUT ROWID
    `),!e){for(let r of Ie)s.run(`INSERT INTO search_index_pages SELECT ?, id >> ${Le}, 0, 0
          FROM ${_s[r].table} GROUP BY id >> ${Le}`,[r]);s.run(`INSERT OR IGNORE INTO search_index_pages SELECT doc_kind, doc_id >> ${Le}, 0, 0
        FROM search_vectors GROUP BY doc_kind, doc_id >> ${Le}`)}let t=(r,n,o)=>`
      INSERT INTO search_index_pages (kind, page, documents, vectors)
        VALUES (${r}, ${n} >> ${Le}, ${o==="documents"?1:0}, ${o==="vectors"?1:0})
      ON CONFLICT (kind, page) DO UPDATE SET ${o} = ${o} + 1;
    `;for(let r of["INSERT","UPDATE","DELETE"]){let n=r==="UPDATE"?["OLD","NEW"]:[r==="INSERT"?"NEW":"OLD"];s.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_vectors_${r} AFTER ${r} ON search_vectors
        BEGIN ${n.map(o=>t(`${o}.doc_kind`,`${o}.doc_id`,"vectors")).join(" ")} END`),s.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_failures_${r} AFTER ${r} ON search_vector_failures
        BEGIN ${n.map(o=>t(`${o}.doc_kind`,`${o}.doc_id`,"vectors")).join(" ")} END`);for(let o of Ie){let{table:i}=_s[o],a=["id",...Je[o]],_=r==="UPDATE"?` OF ${a.join(", ")} ON ${i} WHEN ${a.map(d=>`NEW.${d} IS NOT OLD.${d}`).join(" OR ")}`:` ON ${i}`;s.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_${o}_${r} AFTER ${r}${_}
          BEGIN ${n.map(d=>t(`'${o}'`,`${d}.id`,"documents")).join(" ")} END`)}}}).immediate();for(let e of Ie){let{table:t}=_s[e],r=["id",...Je[e]],n=`DELETE FROM search_vectors WHERE doc_kind = '${e}' AND doc_id = OLD.id; DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id;`,o="UPDATE search_index_revisions SET documents = documents + 1 WHERE id = 1;",i=r.map(a=>`NEW.${a} IS NOT OLD.${a}`).join(" OR ");s.run(`
      CREATE TRIGGER IF NOT EXISTS search_vectors_${e}_delete AFTER DELETE ON ${t}
      BEGIN ${n} END;
      CREATE TRIGGER IF NOT EXISTS search_vectors_${e}_update
      AFTER UPDATE OF ${r.join(", ")} ON ${t}
      WHEN ${i}
      BEGIN ${n} END;
      CREATE TRIGGER IF NOT EXISTS search_vector_failures_${e}_delete AFTER DELETE ON ${t}
      BEGIN DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS search_vector_failures_${e}_update
      AFTER UPDATE OF ${r.join(", ")} ON ${t}
      WHEN ${i}
      BEGIN DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_insert AFTER INSERT ON ${t}
      BEGIN ${o} END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_delete AFTER DELETE ON ${t}
      BEGIN ${o} END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_update
      AFTER UPDATE OF ${r.join(", ")} ON ${t}
      WHEN ${i}
      BEGIN ${o} END;
    `)}}var qn=5*6e4,Xn=`
  CREATE TABLE IF NOT EXISTS sync_entity_heads (
    entity_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_device_id TEXT NOT NULL,
    origin_local_id TEXT NOT NULL,
    entity_rev TEXT NOT NULL,
    operation_sha256 TEXT NOT NULL,
    deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
    updated_at_epoch INTEGER NOT NULL
  )`,jn=`
  CREATE TABLE IF NOT EXISTS sync_content_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_local_id TEXT NOT NULL,
    entity_rev TEXT NOT NULL,
    body TEXT NOT NULL,
    operation_sha256 TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
    created_at_epoch INTEGER NOT NULL,
    UNIQUE(entity_id, entity_rev)
  )`,Kn=`
  CREATE TABLE IF NOT EXISTS sync_launch_exclusions (
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_local_id TEXT NOT NULL,
    through_rev TEXT NOT NULL,
    PRIMARY KEY (kind, origin_local_id)
  )`,D=s=>typeof s=="object"&&s!==null?JSON.stringify(s):s??null;function Vn(s){let e=[],t=[],r=new Set,n=new Set;for(let o of s){for(let i of o.files_read??[])!i||r.has(i)||(r.add(i),e.push(i));for(let i of o.files_modified??[])!i||n.has(i)||(n.add(i),t.push(i))}return{files_read:e,files_edited:t}}var fa=200,Oa=1e3,ds=`char(${[9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279].join(", ")})`,ha=56,Ia=57;function La(s){return`session_summaries ss ${s?"JOIN":"LEFT JOIN"} sdk_sessions s ON s.memory_session_id = ss.memory_session_id`}function Es(s){let e=Number(s);return Number.isSafeInteger(e)&&e>0?e:void 0}function cs(s){return typeof s.merged_into_project=="string"&&s.merged_into_project?[s.project,s.merged_into_project]:[s.project]}function ls(s,e){return e<=0?[]:Array.from({length:e},(t,r)=>r===0?s:0)}var ps=class{db;syncOpsEnabled;onSearchDocumentSaved;statementCache=new Map;localSyncDeviceId="";constructor(e=yt,t={}){this.syncOpsEnabled=t.syncOpsEnabled??!0,this.onSearchDocumentSaved=t.onSearchDocumentSaved,e instanceof us.Database?this.db=e:(e!==":memory:"&&ye(U),this.db=new us.Database(e)),Tt(this.db,Oe),ns(this.db),Sn(this.db,Oe),this.initializeSchema(),this.ensureWorkerPortColumn(),this.ensurePromptTrackingColumns(),this.removeSessionSummariesUniqueConstraint(),this.addObservationHierarchicalFields(),this.makeObservationsTextNullable(),this.createUserPromptsTable(),this.ensureDiscoveryTokensColumn(),this.createPendingMessagesTable(),this.renameSessionIdColumns(),this.addFailedAtEpochColumn(),this.addOnUpdateCascadeToForeignKeys(),this.addObservationContentHashColumn(),this.addSessionCustomTitleColumn(),this.addSessionPlatformSourceColumn(),this.addObservationModelColumns(),this.ensureMergedIntoProjectColumns(),this.addObservationSubagentColumns(),this.addObservationsUniqueContentHashIndex(),this.addObservationsMetadataColumn(),this.dropDeadPendingMessagesColumns(),this.ensurePendingMessagesToolUseIdColumn(),this.dropWorkerPidColumn(),this.ensureSDKSessionsPlatformContentIdentity(),this.ensureUserPromptsSessionDbId(),this.ensurePendingMessagesSessionToolUniqueIndex(),this.ensureSyncedAtColumns(),this.ensureSyncOriginColumns(),this.ensureSyncOutbox(),this.ensureSyncEntityLedger(),this.ensureSyncRevisionTextAffinity(),this.initializeSyncHubLaunchBaseline(),this.normalizeConceptTags(),this.ensureSDKSessionsObservedColumns(),this.ensureToolUsesTable(),this.ensureCommittedToolUsesTable(),this.ensureDeletedSessionCutoffTriggers(),this.ensureTelegramWrapupsTable(),this.addDedupTables(),this.refreshUnicodeTitleNormKeys(),this.ensureReinforcementColumns(),this.ensureSessionCwdColumn(),this.dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(),this.ensureProjectNocaseIndexes(),this.ensureAdvisorCallsTable(),this.ensureSessionProjectKeySourceColumn(),this.requeuePromptsDeadLetteredForSize(),this.ensureWorkStateTable(),this.ensureDeliverablesTable(),this.ensureHookSpoolConsumedTable(),this.ensureProjectRecencyIndexes(),this.ensureViewerDateIndexes(),this.ensureSessionCatalogRecencyIndex(),this.ensureMergedIntoProjectCoveringIndexes(),this.ensureNativePromptIdentity(),this.ensureObservationFileIndex(),this.ensureHistoryReplayReceiptsTable(),this.ensurePrivatePromptTurnsTable(),this.ensureHistoryReplayProjects(),hn(this.db),fn(this.db),this.db.exec(`CREATE TABLE IF NOT EXISTS library_erased_turns (
      session_db_id INTEGER NOT NULL, created_at_epoch INTEGER NOT NULL,
      PRIMARY KEY(session_db_id,created_at_epoch));
    CREATE TABLE IF NOT EXISTS library_erased_events (event_digest TEXT PRIMARY KEY);
    CREATE TRIGGER IF NOT EXISTS remember_library_erasure BEFORE DELETE ON user_prompts BEGIN
      INSERT OR IGNORE INTO library_erased_turns VALUES(OLD.session_db_id,OLD.created_at_epoch);
      INSERT OR IGNORE INTO library_erased_events SELECT d.source_event_id FROM library_output_details o
        JOIN deliverables d ON d.id=o.deliverable_id WHERE o.prompt_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS forget_library_output_prompt AFTER DELETE ON user_prompts BEGIN
      DELETE FROM deliverables WHERE id IN (SELECT deliverable_id FROM library_output_details WHERE prompt_id=OLD.id);
    END;
    CREATE TRIGGER IF NOT EXISTS forget_library_output_session AFTER DELETE ON sdk_sessions BEGIN
      DELETE FROM deliverables WHERE platform_source=OLD.platform_source AND content_session_id=OLD.content_session_id
        AND id IN (SELECT deliverable_id FROM library_output_details);
    END;`),Nn(this.db,Date.now()),this.ensureSearchVectors()}ensureSearchVectors(){this.db.transaction(()=>{Gn(this.db)}).immediate()}ensureHistoryReplayReceiptsTable(){this.db.run(`CREATE TABLE IF NOT EXISTS history_replay_receipts (
      source_key TEXT PRIMARY KEY, source_digest TEXT NOT NULL, observation_ids TEXT NOT NULL
    )`),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(76,new Date().toISOString())}ensureHistoryReplayProjects(){this.db.query("SELECT 1 FROM schema_versions WHERE version = 78").get()||this.db.transaction(()=>{this.db.run(`CREATE TABLE IF NOT EXISTS history_replay_projects (
        provider TEXT NOT NULL, conversation_id TEXT NOT NULL, project_id TEXT NOT NULL, project TEXT NOT NULL,
        PRIMARY KEY (provider, conversation_id, project_id)
      ) WITHOUT ROWID`);let e=this.db.query(`SELECT o.metadata ->> '$.importSource.provider' AS provider,
               o.metadata ->> '$.importSource.conversationId' AS conversation_id,
               o.metadata ->> '$.importSource.projectId' AS project_id,
               o.project, o.memory_session_id
        FROM history_replay_receipts r
        JOIN json_each(r.observation_ids) ids
        JOIN observations o ON o.id = ids.value
        WHERE CASE WHEN json_valid(o.metadata) THEN o.metadata ->> '$.sourceFingerprint' END = 'history:' || r.source_key
          AND o.metadata ->> '$.importSource.provider' IN ('claude', 'chatgpt')
          AND o.metadata ->> '$.importSource.projectId' IS NOT NULL`).all(),t=new Map;for(let n of e){let o=[n.provider,n.conversation_id,n.project_id],i=JSON.stringify(o),a=t.get(i)??{key:o,names:new Set};t.set(i,a);let _=n.memory_session_id!==null&&Ms(Ds(n.provider,n.conversation_id,n.project_id,n.project),n.memory_session_id);a.names.add(_?n.project:null)}let r=this.db.prepare("INSERT OR IGNORE INTO history_replay_projects VALUES (?, ?, ?, ?)");for(let{key:n,names:o}of t.values()){let[i]=o;o.size===1&&i!==null&&r.run(...n,i)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(78,new Date().toISOString())}).immediate()}ensurePrivatePromptTurnsTable(){this.db.transaction(()=>{this.db.run(`CREATE TABLE IF NOT EXISTS private_prompt_turns (
        session_db_id INTEGER NOT NULL,
        prompt_number INTEGER NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        PRIMARY KEY (session_db_id, prompt_number)
      )`),this.db.run(`CREATE TRIGGER IF NOT EXISTS forget_private_prompt_turns AFTER DELETE ON sdk_sessions
        BEGIN
          DELETE FROM private_prompt_turns WHERE session_db_id = OLD.id;
        END`),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(77,new Date().toISOString())}).immediate()}ensureObservationFileIndex(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 68").get())return;this.db.run(`CREATE TABLE IF NOT EXISTS observation_files (
        path TEXT NOT NULL,
        observation_id INTEGER NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
        PRIMARY KEY (path, observation_id)
      )`),this.db.run("CREATE INDEX IF NOT EXISTS idx_observation_files_observation ON observation_files(observation_id)");let e=t=>`SELECT o.id, je.value FROM observations o, json_each(o.${t}) je
         WHERE json_valid(o.${t}) AND json_type(o.${t}) = 'array' AND je.type = 'text'`;this.db.run(`INSERT OR IGNORE INTO observation_files(observation_id, path)
        ${e("files_read")} UNION ${e("files_modified")}`),this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(68,new Date().toISOString())}).immediate()}indexObservationFiles(e,t,r){let n=new Set;for(let i of[...t,...r])typeof i=="string"&&i.length>0&&n.add(i);if(n.size===0)return;let o=this.cachedStatement("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of n)o.run(i,e)}ensureNativePromptIdentity(){this.db.transaction(()=>{let e=this.db.query("PRAGMA table_info(user_prompts)").all();for(let t of["native_prompt_id","native_prompt_hash","workspace_sync_account","submitted_by_agent_id"])e.some(r=>r.name===t)||this.db.run(`ALTER TABLE user_prompts ADD COLUMN ${t} TEXT`);e.some(t=>t.name==="live_owner_input")||this.db.run("ALTER TABLE user_prompts ADD COLUMN live_owner_input INTEGER NOT NULL DEFAULT 0"),this.db.run("CREATE INDEX IF NOT EXISTS idx_live_owner_prompt_time ON user_prompts(created_at_epoch DESC,id DESC) WHERE live_owner_input=1"),this.db.run("CREATE INDEX IF NOT EXISTS idx_live_owner_prompt_session ON user_prompts(session_db_id,created_at_epoch DESC,id DESC) WHERE live_owner_input=1"),this.db.run(`CREATE TABLE IF NOT EXISTS workspace_prompt_sources (
        platform_source TEXT NOT NULL, content_session_id TEXT NOT NULL, transcript_id TEXT NOT NULL,
        prompt_row_id INTEGER REFERENCES user_prompts(id) ON DELETE SET NULL,
        PRIMARY KEY(platform_source, content_session_id, transcript_id))`),this.db.run("CREATE INDEX IF NOT EXISTS idx_workspace_prompt_rows ON workspace_prompt_sources(prompt_row_id)"),this.db.run(`CREATE TRIGGER IF NOT EXISTS remember_deleted_transcript_prompt BEFORE DELETE ON user_prompts
        WHEN OLD.origin_device_id IS NULL AND OLD.native_prompt_id GLOB 'transcript:*'
        BEGIN
          INSERT OR IGNORE INTO workspace_prompt_sources(platform_source, content_session_id, transcript_id, prompt_row_id)
          SELECT COALESCE(NULLIF(s.platform_source,''), '${N}'), s.content_session_id,
            OLD.native_prompt_id, NULL FROM sdk_sessions s WHERE s.id = OLD.session_db_id;
        END`),this.db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_native_identity
        ON user_prompts(session_db_id, native_prompt_id) WHERE native_prompt_id IS NOT NULL`),this.db.run(`CREATE INDEX IF NOT EXISTS idx_user_prompts_legacy_window
        ON user_prompts(session_db_id, created_at_epoch) WHERE native_prompt_id IS NULL`)}).immediate()}refreshUnicodeTitleNormKeys(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 65").get())return;let e=this.db.prepare(`SELECT o.id, o.project, o.title, o.agent_id, o.agent_type,
        s.platform_source FROM observations o LEFT JOIN sdk_sessions s
        ON s.memory_session_id = o.memory_session_id ORDER BY o.id`),t=this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?");try{for(let r of se(e)){let n=r;t.run(Ve(n.project,n.platform_source,n.title,Ne(n.agent_id,n.agent_type)),n.id)}this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(65,new Date().toISOString())}finally{e.finalize(),t.finalize()}}).immediate()}getIndexColumns(e){return this.db.query(`PRAGMA index_info(${JSON.stringify(e)})`).all().map(t=>t.name)}hasUniqueIndexOnColumns(e,t){return this.db.query(`PRAGMA index_list(${e})`).all().some(n=>{if(n.unique!==1)return!1;let o=this.getIndexColumns(n.name);return o.length===t.length&&o.every((i,a)=>i===t[a])})}resolvePromptSessionDbId(e,t,r){if(t!==void 0)return t;let n=r?O(r):void 0;return n?this.db.prepare(`
        SELECT id
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
        LIMIT 1
      `).get(N,n,e)?.id??null:this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE content_session_id = ?
      ORDER BY CASE COALESCE(NULLIF(platform_source, ''), '${N}')
        WHEN '${N}' THEN 0
        ELSE 1
      END, id
      LIMIT 1
    `).get(e)?.id??null}addDedupTables(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(t=>t.name==="occurrence_count")||this.db.run("ALTER TABLE observations ADD COLUMN occurrence_count INTEGER NOT NULL DEFAULT 1"),e.some(t=>t.name==="title_norm_key")||this.db.run("ALTER TABLE observations ADD COLUMN title_norm_key TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_title_norm ON observations(project, title_norm_key)"),this.db.run(`
      CREATE TABLE IF NOT EXISTS token_df (
        project TEXT    NOT NULL,
        token   TEXT    NOT NULL,
        df      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (project, token)
      )
    `),this.db.run(`
      CREATE TABLE IF NOT EXISTS dedup_meta (
        project                TEXT    PRIMARY KEY,
        doc_count              INTEGER NOT NULL DEFAULT 0,
        last_rebuild_doc_count INTEGER NOT NULL DEFAULT 0,
        deleted_since_rebuild  INTEGER NOT NULL DEFAULT 0
      )
    `),this.db.run(`
      CREATE TABLE IF NOT EXISTS observation_dedup_candidates (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        observation_id   INTEGER NOT NULL,
        duplicate_of_id  INTEGER NOT NULL,
        project          TEXT    NOT NULL,
        method           TEXT    NOT NULL CHECK(method IN ('exact', 'idf_cosine')),
        score            REAL    NOT NULL,
        status           TEXT    NOT NULL DEFAULT 'pending'
                                 CHECK(status IN ('pending', 'merged', 'distinct', 'dismissed')),
        created_at       TEXT    NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        metadata         TEXT,
        FOREIGN KEY (observation_id)  REFERENCES observations(id) ON DELETE CASCADE,
        FOREIGN KEY (duplicate_of_id) REFERENCES observations(id) ON DELETE CASCADE,
        UNIQUE(observation_id, duplicate_of_id)
      )
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_token_df_project ON token_df(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_project ON observation_dedup_candidates(project, status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_obs ON observation_dedup_candidates(observation_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(ha,new Date().toISOString())}dropWorkerPidColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(32),r=this.db.query("PRAGMA table_info(pending_messages)").all().some(n=>n.name==="worker_pid");if(!(e&&!r)){if(r)try{this.db.run("DROP INDEX IF EXISTS idx_pending_messages_worker_pid"),this.db.run("ALTER TABLE pending_messages DROP COLUMN worker_pid"),u.debug("DB","Dropped worker_pid column and its index from pending_messages")}catch(n){u.warn("DB","Failed to drop worker_pid column from pending_messages",{},n instanceof Error?n:new Error(String(n)));return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(32,new Date().toISOString())}}ensureSDKSessionsPlatformContentIdentity(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(33),t=this.hasUniqueIndexOnColumns("sdk_sessions",["content_session_id"]),r=this.hasUniqueIndexOnColumns("sdk_sessions",["platform_source","content_session_id"]),o=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source");if(!(e&&!t&&r&&o)){if(o||this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${N}'`),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${N}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),t){this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildSdkSessionsWithCompositeIdentity(e),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK");let a=i instanceof Error?i:new Error(String(i));throw u.error("DB","Failed to rebuild sdk_sessions with composite identity, rolled back",{},a),i}finally{this.db.run("PRAGMA foreign_keys = ON")}return}this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}}rebuildSdkSessionsWithCompositeIdentity(e){this.db.run("DROP TABLE IF EXISTS sdk_sessions_new"),this.db.run(`
      CREATE TABLE sdk_sessions_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_session_id TEXT NOT NULL,
        memory_session_id TEXT UNIQUE,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL DEFAULT '${N}',
        user_prompt TEXT,
        started_at TEXT NOT NULL,
        started_at_epoch INTEGER NOT NULL,
        completed_at TEXT,
        completed_at_epoch INTEGER,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed', 'failed')),
        worker_port INTEGER,
        prompt_counter INTEGER DEFAULT 0,
        custom_title TEXT
      )
    `),this.db.run(`
      INSERT INTO sdk_sessions_new (
        id, content_session_id, memory_session_id, project, platform_source,
        user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch,
        status, worker_port, prompt_counter, custom_title
      )
      SELECT
        id, content_session_id, memory_session_id, project,
        COALESCE(NULLIF(platform_source, ''), '${N}'),
        user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch,
        status, worker_port, prompt_counter, custom_title
      FROM sdk_sessions
    `),this.db.run("DROP TABLE sdk_sessions"),this.db.run("ALTER TABLE sdk_sessions_new RENAME TO sdk_sessions"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}ensureUserPromptsSessionDbId(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(34);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='user_prompts'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString());return}let n=this.db.query("PRAGMA table_info(user_prompts)").all().some(_=>_.name==="session_db_id"),i=this.db.query("PRAGMA foreign_key_list(user_prompts)").all().some(_=>_.table==="sdk_sessions"&&_.from==="content_session_id");if(e&&n&&!i)return;let a=n?`COALESCE(up.session_db_id, (
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${N}')
            WHEN '${N}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        ))`:`(
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${N}')
            WHEN '${N}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        )`;this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildUserPromptsWithSessionDbId(e,a),this.db.run("COMMIT")}catch(_){this.db.run("ROLLBACK");let d=_ instanceof Error?_:new Error(String(_));throw u.error("DB","Failed to rebuild user_prompts with session_db_id, rolled back",{},d),_}finally{this.db.run("PRAGMA foreign_keys = ON")}}rebuildUserPromptsWithSessionDbId(e,t){this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_new"),this.db.run(`
      CREATE TABLE user_prompts_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_db_id INTEGER,
        content_session_id TEXT NOT NULL,
        prompt_number INTEGER NOT NULL,
        prompt_text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(session_db_id) REFERENCES sdk_sessions(id) ON DELETE CASCADE
      )
    `),this.db.run(`
      INSERT INTO user_prompts_new (
        id, session_db_id, content_session_id, prompt_number,
        prompt_text, created_at, created_at_epoch
      )
      SELECT
        up.id,
        ${t},
        up.content_session_id,
        up.prompt_number,
        up.prompt_text,
        up.created_at,
        up.created_at_epoch
      FROM user_prompts up
    `),this.db.run("DROP TABLE user_prompts"),this.db.run("ALTER TABLE user_prompts_new RENAME TO user_prompts"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_session ON user_prompts(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_claude_session ON user_prompts(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_created ON user_prompts(created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_prompt_number ON user_prompts(prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_lookup ON user_prompts(session_db_id, prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_content_lookup ON user_prompts(content_session_id, prompt_number)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString())}ensurePendingMessagesSessionToolUniqueIndex(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(35);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString());return}let r=this.hasUniqueIndexOnColumns("pending_messages",["session_db_id","tool_use_id"]);if(!(e&&r)){this.db.run("BEGIN TRANSACTION");try{this.recreatePendingSessionToolUniqueIndex(e),this.db.run("COMMIT")}catch(n){this.db.run("ROLLBACK");let o=n instanceof Error?n:new Error(String(n));throw u.error("DB","Failed to recreate ux_pending_session_tool index, rolled back",{},o),n}}}recreatePendingSessionToolUniqueIndex(e){this.db.run("DROP INDEX IF EXISTS ux_pending_session_tool"),this.db.run(`
      DELETE FROM pending_messages
       WHERE id IN (
         SELECT id
           FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY session_db_id, tool_use_id
                      ORDER BY CASE status
                        WHEN 'processing' THEN 0
                        WHEN 'pending' THEN 1
                        ELSE 2
                      END, id
                    ) AS duplicate_rank
               FROM pending_messages
              WHERE tool_use_id IS NOT NULL
           )
          WHERE duplicate_rank > 1
         )
    `),this.db.run(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_pending_session_tool
      ON pending_messages(session_db_id, tool_use_id)
      WHERE tool_use_id IS NOT NULL
    `),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString())}ensureSyncedAtColumns(){for(let e of["observations","session_summaries","user_prompts"])this.db.query(`PRAGMA table_info(${e})`).all().some(n=>n.name==="synced_at")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN synced_at INTEGER`),u.debug("DB",`Added synced_at column to ${e} table`)),this.db.run(`CREATE INDEX IF NOT EXISTS idx_${e}_unsynced ON ${e}(id) WHERE synced_at IS NULL`);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(39,new Date().toISOString())}ensureSyncOriginColumns(){for(let e of["observations","session_summaries","user_prompts"]){let t=this.db.query(`PRAGMA table_info(${e})`).all(),r=new Set(t.map(n=>n.name));r.has("origin_device_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_device_id TEXT`),u.debug("DB",`Added origin_device_id column to ${e} table`)),r.has("origin_local_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_local_id TEXT`),u.debug("DB",`Added origin_local_id column to ${e} table`)),r.has("sync_rev")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'`),u.debug("DB",`Added sync_rev column to ${e} table`)),this.db.run(`
        CREATE UNIQUE INDEX IF NOT EXISTS ux_${e}_origin
        ON ${e}(origin_device_id, origin_local_id)
        WHERE origin_device_id IS NOT NULL
      `)}this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_state (
        k TEXT PRIMARY KEY,
        v TEXT
      )
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(41,new Date().toISOString())}ensureSyncOutbox(){this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        op_uuid TEXT NOT NULL UNIQUE,
        rev TEXT NOT NULL DEFAULT '1',
        body TEXT NOT NULL,
        canonical_body TEXT,
        operation_sha256 TEXT,
        created_at_epoch INTEGER NOT NULL
      )
    `);let e=new Set(this.db.query("PRAGMA table_info(sync_outbox)").all().map(t=>t.name));e.has("canonical_body")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN canonical_body TEXT"),e.has("operation_sha256")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN operation_sha256 TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(42,new Date().toISOString())}ensureSyncRevisionTextAffinity(){let e=[{table:"observations",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"session_summaries",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"user_prompts",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"sync_outbox",column:"rev",temporary:"rev_text_v46"}],t=(i,a)=>this.db.query(`PRAGMA table_info(${i})`).all().find(_=>_.name===a),r=i=>i?.type.trim().toUpperCase()==="TEXT";if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(46)&&e.every(i=>r(t(i.table,i.column))))return;this.db.transaction(()=>{for(let i of e){let a=this.db.query(`PRAGMA table_info(${i.table})`).all(),_=a.find(E=>E.name===i.column);if(!_)throw new Error(`schema v46: missing ${i.table}.${i.column}`);for(let E of se(this.db.query(`
          SELECT CAST(id AS TEXT) AS row_id,
                 typeof(${i.column}) AS storage_type,
                 CAST(${i.column} AS TEXT) AS revision
          FROM ${i.table}
        `))){let c=E;if(c.storage_type==="real")throw new Error(`schema v46: ${i.table}.${i.column} row ${c.row_id} is REAL and unrecoverably rounded`);if(c.storage_type!=="integer"&&c.storage_type!=="text")throw new Error(`schema v46: ${i.table}.${i.column} row ${c.row_id} has unsupported ${c.storage_type} storage`);try{Ke(c.revision,{positive:!0})}catch{throw new Error(`schema v46: ${i.table}.${i.column} row ${c.row_id} is not a positive canonical uint64 revision`)}}if(r(_))continue;if(a.some(E=>E.name===i.temporary))throw new Error(`schema v46: unexpected temporary column ${i.table}.${i.temporary}`);this.db.run(`ALTER TABLE ${i.table} ADD COLUMN ${i.temporary} TEXT NOT NULL DEFAULT '1'`),this.db.run(`UPDATE ${i.table} SET ${i.temporary} = CAST(${i.column} AS TEXT)`);let d=this.db.prepare(`
          SELECT CAST(id AS TEXT) AS row_id
          FROM ${i.table}
          WHERE ${i.temporary} <> CAST(${i.column} AS TEXT)
          LIMIT 1
        `).get();if(d)throw new Error(`schema v46: failed to copy ${i.table}.${i.column} row ${d.row_id} exactly`);this.db.run(`ALTER TABLE ${i.table} DROP COLUMN ${i.column}`),this.db.run(`ALTER TABLE ${i.table} RENAME COLUMN ${i.temporary} TO ${i.column}`)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(46,new Date().toISOString())})()}ensureSyncEntityLedger(){Fn(this.db),this.db.run(Xn),this.widenSyncKindCheck("sync_entity_heads",Xn),this.db.run(jn),new Set(this.db.query("PRAGMA table_info(sync_content_outbox)").all().map(t=>t.name)).has("deleted")||(this.db.run("ALTER TABLE sync_content_outbox ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0"),this.db.run(`
        UPDATE sync_content_outbox
        SET deleted = CASE WHEN json_extract(body, '$.deleted') = 1 THEN 1 ELSE 0 END
      `)),this.widenSyncKindCheck("sync_content_outbox",jn),this.db.run("CREATE INDEX IF NOT EXISTS idx_sync_content_outbox_kind_pending ON sync_content_outbox(kind, deleted DESC, id)"),this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_dead_letter (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        lane TEXT NOT NULL CHECK (lane IN ('content', 'mutation')),
        queue_key TEXT NOT NULL,
        kind TEXT,
        origin_local_id TEXT,
        entity_rev TEXT,
        reason TEXT NOT NULL,
        raw_body TEXT,
        created_at_epoch INTEGER NOT NULL,
        UNIQUE(lane, queue_key, entity_rev, reason)
      )
    `),this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_pull_quarantine (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        epoch TEXT NOT NULL,
        seq TEXT NOT NULL,
        kind TEXT,
        entity_id TEXT,
        origin_device_id TEXT,
        origin_local_id TEXT,
        entity_rev TEXT,
        operation_sha256 TEXT,
        reason TEXT NOT NULL,
        raw_body TEXT NOT NULL,
        retryable INTEGER NOT NULL DEFAULT 0 CHECK (retryable IN (0, 1)),
        created_at_epoch INTEGER NOT NULL,
        UNIQUE(epoch, seq)
      )
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(44,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(45,new Date().toISOString())}widenSyncKindCheck(e,t){let r=this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(e);if(!r||r.sql.includes("'work_state'"))return;let n=this.db.query(`PRAGMA table_info(${e})`).all().map(i=>i.name).join(", "),o=`${e}_pre_work_state`;this.db.transaction(()=>{this.db.run(`DROP TABLE IF EXISTS ${o}`),this.db.run(`ALTER TABLE ${e} RENAME TO ${o}`),this.db.run(t),this.db.run(`INSERT INTO ${e} (${n}) SELECT ${n} FROM ${o}`),this.db.run(`DROP TABLE ${o}`)}).immediate(),u.info("DB",`Rebuilt ${e} to admit the work_state sync kind`)}initializeSyncHubLaunchBaseline(){let e=[{table:"observations",kind:"observation"},{table:"session_summaries",kind:"summary"},{table:"user_prompts",kind:"prompt"}],t=this.db.prepare(`
      SELECT 1 AS present FROM sqlite_master
      WHERE type = 'table' AND name = 'sync_launch_exclusions'
    `).get()!=null;this.db.run(Kn),this.widenSyncKindCheck("sync_launch_exclusions",Kn);let r=this.db.prepare("SELECT version, applied_at FROM schema_versions WHERE version = ?").get(47);if(!r){let a=Date.now();this.db.transaction(()=>{this.db.run("DELETE FROM sync_launch_exclusions");for(let{table:E,kind:c}of e)this.db.prepare(`
            INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
            SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
            FROM ${E}
            WHERE origin_device_id IS NULL
          `).run(c),this.db.prepare(`
            UPDATE ${E} SET synced_at = ?
            WHERE synced_at IS NULL AND origin_device_id IS NULL
          `).run(a);this.db.run("DELETE FROM sync_outbox"),this.db.run("DELETE FROM sync_content_outbox"),this.db.run("DELETE FROM sync_dead_letter"),this.db.run("DELETE FROM sync_state");let d=new Date(a).toISOString();this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(47,d),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,d)})();return}if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(48)&&t)return;let o=Date.parse(r.applied_at);if(!Number.isSafeInteger(o)||o<0)throw new Error(`schema v48: invalid v47 applied_at ${r.applied_at}`);this.db.transaction(()=>{for(let{table:a,kind:_}of e)this.db.prepare(`
          INSERT OR IGNORE INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
          SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
          FROM ${a}
          WHERE origin_device_id IS NULL
            AND synced_at > 0
            AND synced_at <= ?
        `).run(_,o);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,new Date().toISOString())})()}normalizeConceptTags(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(49))return;let t=0;this.db.transaction(()=>{let n=this.db.prepare(`
        SELECT CAST(id AS TEXT) AS id, origin_device_id, CAST(sync_rev AS TEXT) AS sync_rev
        FROM observations
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `).all();t=n.length,this.db.run(`
        UPDATE observations
        SET concepts = (
          SELECT json_group_array(
            CASE WHEN instr(value, ':') > 0
                 THEN trim(substr(value, 1, instr(value, ':') - 1))
                 ELSE value END)
          FROM json_each(observations.concepts))
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `);for(let o of n){if(o.origin_device_id!==null)continue;let i=ct(o.sync_rev);this.db.prepare(`
          UPDATE observations SET sync_rev = ?, synced_at = NULL
          WHERE id = ? AND origin_device_id IS NULL
        `).run(i,o.id)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(49,new Date().toISOString())})(),u.debug("DB",`Normalized prefixed concept tags in ${t} observations (v49)`)}dropDeadPendingMessagesColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(31),t=this.db.query("PRAGMA table_info(pending_messages)").all(),r=new Set(t.map(i=>i.name)),o=["retry_count","failed_at_epoch","completed_at_epoch"].filter(i=>r.has(i));if(!(e&&o.length===0)){if(o.length>0){this.db.run("BEGIN TRANSACTION");try{this.db.run("DELETE FROM pending_messages WHERE status NOT IN ('pending', 'processing')");for(let i of o)this.db.run(`ALTER TABLE pending_messages DROP COLUMN ${i}`),u.debug("DB",`Dropped dead column ${i} from pending_messages`);e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString()),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK"),u.warn("DB","Failed to drop dead columns from pending_messages",{},i instanceof Error?i:new Error(String(i)));return}return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString())}}initializeSchema(){this.db.run(`
      CREATE TABLE IF NOT EXISTS schema_versions (
        id INTEGER PRIMARY KEY,
        version INTEGER UNIQUE NOT NULL,
        applied_at TEXT NOT NULL
      )
    `),this.db.run(`
      CREATE TABLE IF NOT EXISTS sdk_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_session_id TEXT NOT NULL,
        memory_session_id TEXT UNIQUE,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL DEFAULT 'claude',
        user_prompt TEXT,
        started_at TEXT NOT NULL,
        started_at_epoch INTEGER NOT NULL,
        completed_at TEXT,
        completed_at_epoch INTEGER,
        status TEXT CHECK(status IN ('active', 'completed', 'failed')) NOT NULL DEFAULT 'active'
      );

      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id);
      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id);
      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project);
      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status);
      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC);

      CREATE TABLE IF NOT EXISTS observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        text TEXT NOT NULL,
        type TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_observations_sdk_session ON observations(memory_session_id);
      CREATE INDEX IF NOT EXISTS idx_observations_project ON observations(project);
      CREATE INDEX IF NOT EXISTS idx_observations_type ON observations(type);
      CREATE INDEX IF NOT EXISTS idx_observations_created ON observations(created_at_epoch DESC);

      CREATE TABLE IF NOT EXISTS session_summaries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT UNIQUE NOT NULL,
        project TEXT NOT NULL,
        request TEXT,
        investigated TEXT,
        learned TEXT,
        completed TEXT,
        next_steps TEXT,
        files_read TEXT,
        files_edited TEXT,
        notes TEXT,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX IF NOT EXISTS idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX IF NOT EXISTS idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(4,new Date().toISOString()),this.ensureObservationsTypeCheckRemoved()}ensureObservationsTypeCheckRemoved(){if(this.db.query("SELECT 1 FROM schema_versions WHERE version = 79").get())return;let e=this.db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'observations'").get(),t=/\s*CHECK\s*\(\s*type\s+IN\s*\([^)]*\)\s*\)/i;if(!e?.sql||!t.test(e.sql)){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString());return}let r=e.sql.replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?observations["`\]]?/i,"CREATE TABLE observations_new").replace(t,""),o=this.db.query("PRAGMA table_info(observations)").all().map(_=>`"${_.name.replace(/"/g,'""')}"`).join(", "),i=this.db.query("SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'observations' AND sql IS NOT NULL").all().map(_=>_.sql),a=this.db.query("PRAGMA foreign_keys").get();this.db.run("PRAGMA foreign_keys = OFF");try{this.db.transaction(()=>{this.db.run(r),this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run(`
          UPDATE sqlite_sequence AS replacement SET seq = previous.seq
          FROM sqlite_sequence AS previous
          WHERE replacement.name = 'observations_new' AND previous.name = 'observations'
            AND replacement.seq < previous.seq
        `),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations");for(let _ of i)this.db.run(_);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString())}).immediate()}finally{this.db.run(`PRAGMA foreign_keys = ${a.foreign_keys?"ON":"OFF"}`)}u.debug("DB","Removed legacy CHECK constraint from observations.type")}ensureWorkerPortColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(r=>r.name==="worker_port")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN worker_port INTEGER"),u.debug("DB","Added worker_port column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(5,new Date().toISOString())}ensurePromptTrackingColumns(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(a=>a.name==="prompt_counter")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN prompt_counter INTEGER DEFAULT 0"),u.debug("DB","Added prompt_counter column to sdk_sessions table")),this.db.query("PRAGMA table_info(observations)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE observations ADD COLUMN prompt_number INTEGER"),u.debug("DB","Added prompt_number column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN prompt_number INTEGER"),u.debug("DB","Added prompt_number column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(6,new Date().toISOString())}repairOrphanedSessionParents(e){let t=this.db.prepare(`
      SELECT COUNT(DISTINCT c.memory_session_id) AS n
      FROM ${e} c
      WHERE c.memory_session_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.memory_session_id = c.memory_session_id)
    `).get().n;t!==0&&(this.db.run(`
      INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, started_at, started_at_epoch, status)
      SELECT
        c.memory_session_id,
        c.memory_session_id,
        MIN(c.project),
        MIN(c.created_at),
        MIN(c.created_at_epoch),
        'completed'
      FROM ${e} c
      WHERE c.memory_session_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.memory_session_id = c.memory_session_id)
      GROUP BY c.memory_session_id
      ON CONFLICT DO NOTHING
    `),u.warn("DB",`Created ${t} stub sdk_sessions parent(s) for orphaned ${e} rows before rebuild (#3378)`))}hasMemorySessionIdOnUpdateCascade(e){return this.db.query(`PRAGMA foreign_key_list(${e})`).all().some(r=>r.table==="sdk_sessions"&&r.from==="memory_session_id"&&r.on_update==="CASCADE")}carryLiveColumnsOntoNewTable(e,t,r){let n=this.db.query(`PRAGMA table_info(${e})`).all(),o=n.filter(i=>!r.includes(i.name));for(let i of o){let a=i.type?` ${i.type}`:"",_=i.dflt_value===null||i.dflt_value===void 0?"":` DEFAULT ${i.dflt_value}`;this.db.run(`ALTER TABLE ${t} ADD COLUMN "${i.name}"${a}${_}`),u.debug("DB",`Carried ${i.name} over the ${e} rebuild (#3849)`)}return n.map(i=>i.name)}removeSessionSummariesUniqueConstraint(){if(!this.db.query("PRAGMA index_list(session_summaries)").all().some(a=>a.unique===1&&a.origin==="u")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString());return}u.debug("DB","Removing UNIQUE constraint from session_summaries.memory_session_id"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("session_summaries");let r=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","created_at","created_at_epoch"],o=this.db.query("PRAGMA table_info(session_summaries)").all().filter(a=>!r.includes(a.name));this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.db.run(`
      CREATE TABLE session_summaries_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        request TEXT,
        investigated TEXT,
        learned TEXT,
        completed TEXT,
        next_steps TEXT,
        files_read TEXT,
        files_edited TEXT,
        notes TEXT,
        prompt_number INTEGER,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      )
    `);for(let a of o){let _=a.type?` ${a.type}`:"",d=a.dflt_value===null||a.dflt_value===void 0?"":` DEFAULT ${a.dflt_value}`;this.db.run(`ALTER TABLE session_summaries_new ADD COLUMN "${a.name}"${_}${d}`),u.debug("DB",`Carried ${a.name} over the session_summaries UNIQUE-constraint rebuild (#3890)`)}let i=[...r,...o.map(a=>a.name)].map(a=>`"${a}"`).join(", ");this.db.run(`
      INSERT INTO session_summaries_new (${i})
      SELECT ${i}
      FROM session_summaries
    `),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `),this.recreateFtsTriggersIfIndexed("session_summaries"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString()),u.debug("DB","Successfully removed UNIQUE constraint from session_summaries.memory_session_id")}addObservationHierarchicalFields(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(8))return;if(this.db.query("PRAGMA table_info(observations)").all().some(n=>n.name==="title")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString());return}u.debug("DB","Adding hierarchical fields to observations table"),this.db.run(`
      ALTER TABLE observations ADD COLUMN title TEXT;
      ALTER TABLE observations ADD COLUMN subtitle TEXT;
      ALTER TABLE observations ADD COLUMN facts TEXT;
      ALTER TABLE observations ADD COLUMN narrative TEXT;
      ALTER TABLE observations ADD COLUMN concepts TEXT;
      ALTER TABLE observations ADD COLUMN files_read TEXT;
      ALTER TABLE observations ADD COLUMN files_modified TEXT;
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString()),u.debug("DB","Successfully added hierarchical fields to observations table")}makeObservationsTextNullable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(9))return;let r=this.db.query("PRAGMA table_info(observations)").all().find(n=>n.name==="text");if(!r||r.notnull===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString());return}u.debug("DB","Making observations.text nullable"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("observations"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.db.run(`
      CREATE TABLE observations_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        text TEXT,
        type TEXT NOT NULL,
        title TEXT,
        subtitle TEXT,
        facts TEXT,
        narrative TEXT,
        concepts TEXT,
        files_read TEXT,
        files_modified TEXT,
        prompt_number INTEGER,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      )
    `),this.db.run(`
      INSERT INTO observations_new
      SELECT id, memory_session_id, project, text, type, title, subtitle, facts,
             narrative, concepts, files_read, files_modified, prompt_number,
             created_at, created_at_epoch
      FROM observations
    `),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations"),this.db.run(`
      CREATE INDEX idx_observations_sdk_session ON observations(memory_session_id);
      CREATE INDEX idx_observations_project ON observations(project);
      CREATE INDEX idx_observations_type ON observations(type);
      CREATE INDEX idx_observations_created ON observations(created_at_epoch DESC);
    `),this.recreateFtsTriggersIfIndexed("observations"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString()),u.debug("DB","Successfully made observations.text nullable")}recreateFtsTriggersIfIndexed(e){let t=`${e}_fts`;this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").all(t).length>0&&(this.db.run(`INSERT INTO ${t}(${t}) VALUES('rebuild')`),this.db.run(e==="observations"?is:as))}createUserPromptsTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(10))return;if(this.db.query("PRAGMA table_info(user_prompts)").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString());return}u.debug("DB","Creating user_prompts table"),this.db.run("BEGIN TRANSACTION"),this.db.run(`
      CREATE TABLE user_prompts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_db_id INTEGER,
        content_session_id TEXT NOT NULL,
        prompt_number INTEGER NOT NULL,
        prompt_text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(session_db_id) REFERENCES sdk_sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_user_prompts_session ON user_prompts(session_db_id);
      CREATE INDEX idx_user_prompts_claude_session ON user_prompts(content_session_id);
      CREATE INDEX idx_user_prompts_created ON user_prompts(created_at_epoch DESC);
      CREATE INDEX idx_user_prompts_prompt_number ON user_prompts(prompt_number);
      CREATE INDEX idx_user_prompts_lookup ON user_prompts(session_db_id, prompt_number);
      CREATE INDEX idx_user_prompts_content_lookup ON user_prompts(content_session_id, prompt_number);
    `),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString()),u.debug("DB","Successfully created user_prompts table")}ensureDiscoveryTokensColumn(){this.db.query("PRAGMA table_info(observations)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE observations ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),u.debug("DB","Added discovery_tokens column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),u.debug("DB","Added discovery_tokens column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(11,new Date().toISOString())}createPendingMessagesTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(16))return;if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString());return}u.debug("DB","Creating pending_messages table"),this.db.run(`
      CREATE TABLE pending_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_db_id INTEGER NOT NULL,
        content_session_id TEXT NOT NULL,
        message_type TEXT NOT NULL CHECK(message_type IN ('observation', 'summarize')),
        tool_name TEXT,
        tool_input TEXT,
        tool_response TEXT,
        cwd TEXT,
        last_user_message TEXT,
        last_assistant_message TEXT,
        prompt_number INTEGER,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'processing')),
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY (session_db_id) REFERENCES sdk_sessions(id) ON DELETE CASCADE
      )
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_session ON pending_messages(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_status ON pending_messages(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_claude_session ON pending_messages(content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString()),u.debug("DB","pending_messages table created successfully")}renameSessionIdColumns(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(17))return;u.debug("DB","Checking session ID columns for semantic clarity rename");let t=0,r=(n,o,i)=>{let a=this.db.query(`PRAGMA table_info(${n})`).all(),_=a.some(E=>E.name===o);return a.some(E=>E.name===i)?!1:_?(this.db.run(`ALTER TABLE ${n} RENAME COLUMN ${o} TO ${i}`),u.debug("DB",`Renamed ${n}.${o} to ${i}`),!0):(u.warn("DB",`Column ${o} not found in ${n}, skipping rename`),!1)};r("sdk_sessions","claude_session_id","content_session_id")&&t++,r("sdk_sessions","sdk_session_id","memory_session_id")&&t++,r("pending_messages","claude_session_id","content_session_id")&&t++,r("observations","sdk_session_id","memory_session_id")&&t++,r("session_summaries","sdk_session_id","memory_session_id")&&t++,r("user_prompts","claude_session_id","content_session_id")&&t++,this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(17,new Date().toISOString()),t>0?u.debug("DB",`Successfully renamed ${t} session ID columns`):u.debug("DB","No session ID column renames needed (already up to date)")}addFailedAtEpochColumn(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(20))return;this.db.query("PRAGMA table_info(pending_messages)").all().some(n=>n.name==="failed_at_epoch")||(this.db.run("ALTER TABLE pending_messages ADD COLUMN failed_at_epoch INTEGER"),u.debug("DB","Added failed_at_epoch column to pending_messages table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(20,new Date().toISOString())}addOnUpdateCascadeToForeignKeys(){let e=!this.hasMemorySessionIdOnUpdateCascade("observations"),t=!this.hasMemorySessionIdOnUpdateCascade("session_summaries");if(!e&&!t){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString());return}u.debug("DB","Adding ON UPDATE CASCADE to FK constraints on observations and session_summaries"),this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");let r=["id","memory_session_id","project","text","type","title","subtitle","facts","narrative","concepts","files_read","files_modified","prompt_number","discovery_tokens","created_at","created_at_epoch"],n=`
      CREATE TABLE observations_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        text TEXT,
        type TEXT NOT NULL,
        title TEXT,
        subtitle TEXT,
        facts TEXT,
        narrative TEXT,
        concepts TEXT,
        files_read TEXT,
        files_modified TEXT,
        prompt_number INTEGER,
        discovery_tokens INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      )
    `,o=`
      CREATE INDEX idx_observations_sdk_session ON observations(memory_session_id);
      CREATE INDEX idx_observations_project ON observations(project);
      CREATE INDEX idx_observations_type ON observations(type);
      CREATE INDEX idx_observations_created ON observations(created_at_epoch DESC);
    `,i=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","discovery_tokens","created_at","created_at_epoch"],a=`
      CREATE TABLE session_summaries_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        request TEXT,
        investigated TEXT,
        learned TEXT,
        completed TEXT,
        next_steps TEXT,
        files_read TEXT,
        files_edited TEXT,
        notes TEXT,
        prompt_number INTEGER,
        discovery_tokens INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      )
    `,_=`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `;try{e&&(this.db.run("DROP TRIGGER IF EXISTS observations_ai"),this.db.run("DROP TRIGGER IF EXISTS observations_ad"),this.db.run("DROP TRIGGER IF EXISTS observations_au"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.recreateObservationsWithCascade(n,r,o)),t&&(this.db.run("DROP TRIGGER IF EXISTS session_summaries_ai"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_ad"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_au"),this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.recreateSessionSummariesWithCascade(a,i,_)),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString()),this.db.run("COMMIT"),this.db.run("PRAGMA foreign_keys = ON"),u.debug("DB","Successfully added ON UPDATE CASCADE to FK constraints")}catch(d){throw this.db.run("ROLLBACK"),this.db.run("PRAGMA foreign_keys = ON"),d instanceof Error?d:new Error(String(d))}}recreateObservationsWithCascade(e,t,r){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("observations","observations_new",t).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations"),this.db.run(r),this.recreateFtsTriggersIfIndexed("observations")}recreateSessionSummariesWithCascade(e,t,r){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("session_summaries","session_summaries_new",t).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO session_summaries_new (${o}) SELECT ${o} FROM session_summaries`),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(r),this.recreateFtsTriggersIfIndexed("session_summaries")}addObservationContentHashColumn(){if(this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="content_hash")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString());return}this.db.run("ALTER TABLE observations ADD COLUMN content_hash TEXT"),this.db.run("UPDATE observations SET content_hash = substr(hex(randomblob(8)), 1, 16) WHERE content_hash IS NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_content_hash ON observations(content_hash, created_at_epoch)"),u.debug("DB","Added content_hash column to observations table with backfill and index"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString())}addSessionCustomTitleColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(23),r=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(n=>n.name==="custom_title");e&&r||(r||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN custom_title TEXT"),u.debug("DB","Added custom_title column to sdk_sessions table")),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(23,new Date().toISOString()))}addSessionPlatformSourceColumn(){let t=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source"),n=this.db.query("PRAGMA index_list(sdk_sessions)").all().some(i=>i.name==="idx_sdk_sessions_platform_source");this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(24)&&t&&n||(t||(this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${N}'`),u.debug("DB","Added platform_source column to sdk_sessions table")),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${N}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),n||this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(24,new Date().toISOString()))}addObservationModelColumns(){let e=this.db.query("PRAGMA table_info(observations)").all(),t=e.some(n=>n.name==="generated_by_model"),r=e.some(n=>n.name==="relevance_count");t&&r||(t||this.db.run("ALTER TABLE observations ADD COLUMN generated_by_model TEXT"),r||this.db.run("ALTER TABLE observations ADD COLUMN relevance_count INTEGER DEFAULT 0"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(26,new Date().toISOString()))}ensureSDKSessionsObservedColumns(){let e=this.db.query("PRAGMA table_info(sdk_sessions)").all(),t=e.some(n=>n.name==="observed_model"),r=e.some(n=>n.name==="observed_billing");t&&r||(t||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_model TEXT"),r||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_billing TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(50,new Date().toISOString()))}ensureToolUsesTable(){Gs(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(51,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(75,new Date().toISOString())}ensureDeliverablesTable(){Zs(this.db)}recordDeliverable(e){return er(this.db,e)}getDeliverable(e){return tr(this.db,e)}ensureWorkStateTable(){Hr(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(61,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(66,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(67,new Date().toISOString())}ensureProjectRecencyIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase_recent ON observations(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_recent ON observations(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase_recent ON session_summaries(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_recent ON session_summaries(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(63,new Date().toISOString())}ensureViewerDateIndexes(){let e=z("created_at_epoch");for(let t of["observations","session_summaries","user_prompts"])this.db.run(`CREATE INDEX IF NOT EXISTS idx_${t}_created_ms ON ${t}(${e} DESC, id DESC)`)}ensureSessionCatalogRecencyIndex(){this.db.run(`CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase_recent
      ON sdk_sessions(project COLLATE NOCASE, started_at_epoch DESC, id DESC)`)}ensureMergedIntoProjectCoveringIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_project ON observations(merged_into_project COLLATE NOCASE, project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_project ON session_summaries(merged_into_project COLLATE NOCASE, project)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(64,new Date().toISOString())}ensureHookSpoolConsumedTable(){this.db.run(`
      CREATE TABLE IF NOT EXISTS hook_spool_consumed (
        entry_key TEXT PRIMARY KEY,
        consumed_at_epoch_ms INTEGER NOT NULL
      )
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(62,new Date().toISOString())}ensureCommittedToolUsesTable(){this.db.run(`
      CREATE TABLE IF NOT EXISTS committed_observation_tool_uses (
        platform_source TEXT NOT NULL,
        content_session_id TEXT NOT NULL,
        tool_use_id TEXT NOT NULL,
        committed_at_epoch_ms INTEGER NOT NULL,
        PRIMARY KEY (platform_source, content_session_id, tool_use_id)
      )
    `),this.db.run(`
      CREATE TABLE IF NOT EXISTS deleted_content_sessions (
        platform_source TEXT NOT NULL,
        content_session_id TEXT NOT NULL,
        deleted_at_epoch_ms INTEGER NOT NULL,
        PRIMARY KEY (platform_source, content_session_id)
      )
    `),this.db.run(`
      CREATE TABLE IF NOT EXISTS deleted_memory_sessions (
        memory_session_id TEXT PRIMARY KEY,
        deleted_at_epoch_ms INTEGER NOT NULL
      )
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(73,new Date().toISOString())}ensureDeletedSessionCutoffTriggers(){this.db.transaction(()=>{for(let e of["prevent_deleted_sdk_session_insert","prevent_deleted_sdk_session_update","prevent_deleted_tool_use_insert","prevent_deleted_tool_use_update"])this.db.run(`DROP TRIGGER IF EXISTS ${e}`);this.db.run(`
        CREATE TRIGGER IF NOT EXISTS block_pre_deletion_sdk_session_insert
        BEFORE INSERT ON sdk_sessions
        WHEN EXISTS (
          SELECT 1 FROM deleted_content_sessions
          WHERE platform_source = NEW.platform_source
            AND content_session_id = NEW.content_session_id
            AND NEW.started_at_epoch <= deleted_at_epoch_ms
        ) OR EXISTS (
          SELECT 1 FROM deleted_memory_sessions
          WHERE memory_session_id = NEW.memory_session_id
        )
        BEGIN SELECT RAISE(ABORT, 'session_deleted'); END
      `),this.db.run(`
        CREATE TRIGGER IF NOT EXISTS block_deleted_sdk_session_rekey
        BEFORE UPDATE OF memory_session_id, content_session_id, platform_source ON sdk_sessions
        WHEN EXISTS (
          SELECT 1 FROM deleted_memory_sessions
          WHERE memory_session_id = NEW.memory_session_id
        ) OR (
          (NEW.content_session_id IS NOT OLD.content_session_id OR NEW.platform_source IS NOT OLD.platform_source)
          AND EXISTS (
            SELECT 1 FROM deleted_content_sessions
            WHERE platform_source = NEW.platform_source
              AND content_session_id = NEW.content_session_id
          )
        )
        BEGIN SELECT RAISE(ABORT, 'session_deleted'); END
      `);for(let[e,t]of[["block_pre_deletion_tool_use_insert","INSERT"],["block_pre_deletion_tool_use_update","UPDATE"]])this.db.run(`
          CREATE TRIGGER IF NOT EXISTS ${e}
          BEFORE ${t} ON tool_uses
          WHEN EXISTS (
            SELECT 1 FROM deleted_content_sessions
            WHERE platform_source = NEW.platform_source
              AND content_session_id = NEW.content_session_id
          ) AND NOT EXISTS (
            SELECT 1 FROM sdk_sessions
            WHERE id = NEW.session_db_id
              AND platform_source = NEW.platform_source
              AND content_session_id = NEW.content_session_id
          )
          BEGIN SELECT RAISE(ABORT, 'session_deleted'); END
        `);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(74,new Date().toISOString())})()}hasCommittedToolUse(e,t,r){return!t||!r?!1:this.db.prepare(`
      SELECT 1 FROM committed_observation_tool_uses
      WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ?
    `).get(O(e),t,r)!=null}markSessionDeleted(e,t,r){let n=Date.now();this.db.prepare(`
      INSERT INTO deleted_content_sessions
        (platform_source, content_session_id, deleted_at_epoch_ms)
      VALUES (?, ?, ?)
      ON CONFLICT(platform_source, content_session_id)
      DO UPDATE SET deleted_at_epoch_ms = MAX(deleted_at_epoch_ms, excluded.deleted_at_epoch_ms)
    `).run(O(e),t,n),r&&this.db.prepare(`
        INSERT OR IGNORE INTO deleted_memory_sessions
          (memory_session_id, deleted_at_epoch_ms)
        VALUES (?, ?)
      `).run(r,n)}isSessionDeleted(e,t){return this.getSessionDeletedAtEpochMs(e,t)!==null}getSessionDeletedAtEpochMs(e,t){return this.db.prepare(`
      SELECT deleted_at_epoch_ms FROM deleted_content_sessions
      WHERE platform_source = ? AND content_session_id = ?
    `).get(O(e),t)?.deleted_at_epoch_ms??null}isBeforeSessionDeletion(e,t,r){let n=this.getSessionDeletedAtEpochMs(e,t);return n===null?!1:!(typeof r=="number"&&Number.isFinite(r)&&r>n)}markCommittedToolUses(e){if(!e.contentSessionId)throw new Error("Committed tool uses require a content session");let t=this.cachedStatement(`
      INSERT OR IGNORE INTO committed_observation_tool_uses
      (platform_source, content_session_id, tool_use_id, committed_at_epoch_ms)
      VALUES (?, ?, ?, ?)
    `),r=O(e.platformSource),n=Date.now();this.db.transaction(()=>{for(let o of new Set(e.toolUseIds))o&&t.run(r,e.contentSessionId,o,n)})()}isHookSpoolEntryConsumed(e){return this.db.prepare("SELECT 1 FROM hook_spool_consumed WHERE entry_key = ?").get(e)!=null}markHookSpoolEntryConsumed(e,t){this.db.prepare("INSERT INTO hook_spool_consumed (entry_key, consumed_at_epoch_ms) VALUES (?, ?) ON CONFLICT(entry_key) DO UPDATE SET consumed_at_epoch_ms = excluded.consumed_at_epoch_ms").run(e,t)}clearHookSpoolEntryConsumed(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE entry_key = ?").run(e)}pruneHookSpoolConsumedMarkersBefore(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE consumed_at_epoch_ms < ?").run(e)}ensureTelegramWrapupsTable(){this.db.run(`
      CREATE TABLE IF NOT EXISTS telegram_wrapups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform_source TEXT NOT NULL,
        content_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        route_key TEXT NOT NULL,
        summary_created_at_epoch INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('claimed', 'sent')),
        claimed_at_epoch INTEGER NOT NULL,
        sent_at_epoch INTEGER,
        UNIQUE(platform_source, content_session_id, project, route_key)
      )
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_telegram_wrapups_platform_content ON telegram_wrapups(platform_source, content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(52,new Date().toISOString())}ensureReinforcementColumns(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(t=>t.name==="reinforcement_dates")||this.db.run("ALTER TABLE observations ADD COLUMN reinforcement_dates TEXT"),e.some(t=>t.name==="last_reinforced")||this.db.run("ALTER TABLE observations ADD COLUMN last_reinforced TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Ia,new Date().toISOString())}dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(){let e=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'trigger'
        AND name IN ('observations_au', 'session_summaries_au')
        AND sql NOT LIKE '%UPDATE OF%'
    `).all().map(r=>r.name),t=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE name IN ('user_prompts_fts', 'user_prompts_ai', 'user_prompts_ad', 'user_prompts_au')
    `).all();if(e.length>0||t.length>0){this.db.run("BEGIN TRANSACTION");try{e.includes("observations_au")&&(this.db.run("DROP TRIGGER observations_au"),this.db.run(is)),e.includes("session_summaries_au")&&(this.db.run("DROP TRIGGER session_summaries_au"),this.db.run(as)),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_fts"),this.db.run("COMMIT")}catch(r){throw this.db.run("ROLLBACK"),u.error("DB","Failed to scope FTS update triggers / drop user_prompts_fts, rolled back",{},r instanceof Error?r:new Error(String(r))),r}u.info("DB","Scoped FTS update triggers to indexed columns and dropped the write-only user_prompts_fts",{rescopedTriggers:e,droppedUserPromptsFts:t.length>0})}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(54,new Date().toISOString())}ensureMergedIntoProjectColumns(){this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE observations ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into ON observations(merged_into_project)"),this.db.query("PRAGMA table_info(session_summaries)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE session_summaries ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into ON session_summaries(merged_into_project)")}requeuePromptsDeadLetteredForSize(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(60))return;let t="canonical content: body exceeds % UTF-8 bytes";this.db.transaction(()=>{let r=this.db.prepare(`
        UPDATE user_prompts SET synced_at = NULL
        WHERE synced_at = -1 AND origin_device_id IS NULL
          AND CAST(id AS TEXT) IN (
            SELECT origin_local_id FROM sync_dead_letter
            WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
          )
      `).run(t);this.db.prepare(`
        DELETE FROM sync_dead_letter WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
      `).run(t),r.changes>0&&u.info("DB","Re-queued prompts quarantined for size before the cloud-sync prompt clamp",{prompts:r.changes}),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(60,new Date().toISOString())})()}ensureSessionProjectKeySourceColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(t=>t.name==="project_key_source")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN project_key_source TEXT"),u.debug("DB","Added project_key_source column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(59,new Date().toISOString())}ensureSessionCwdColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(t=>t.name==="cwd")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN cwd TEXT"),u.debug("DB","Added cwd column to sdk_sessions table (#2864)")),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_cwd ON sdk_sessions(cwd)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(53,new Date().toISOString())}ensureProjectNocaseIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase ON observations(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase ON observations(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase ON session_summaries(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase ON session_summaries(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase ON sdk_sessions(project COLLATE NOCASE)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(55,new Date().toISOString())}ensureAdvisorCallsTable(){this.db.run(`
      CREATE TABLE IF NOT EXISTS advisor_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_db_id INTEGER NOT NULL,
        content_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL,
        tool_use_id TEXT NOT NULL,
        advisor_model TEXT,
        cwd TEXT,
        last_user_message TEXT,
        transcript_path TEXT,
        transcript_byte_offset INTEGER,
        advice TEXT NOT NULL,
        occurred_at_epoch INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY (session_db_id) REFERENCES sdk_sessions(id) ON DELETE CASCADE
      )
    `),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_advisor_calls_tool_use ON advisor_calls(tool_use_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_session ON advisor_calls(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project ON advisor_calls(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project_nocase ON advisor_calls(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_occurred ON advisor_calls(occurred_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(58,new Date().toISOString())}recordAdvisorCall(e){let t=new Date,r=this.db.prepare(`
      INSERT OR IGNORE INTO advisor_calls
      (session_db_id, content_session_id, project, platform_source, tool_use_id, advisor_model, cwd, last_user_message, transcript_path, transcript_byte_offset, advice, occurred_at_epoch, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.sessionDbId,e.contentSessionId,e.project,e.platformSource,e.toolUseId,e.advisorModel??null,e.cwd??null,e.lastUserMessage??null,e.transcriptPath??null,e.transcriptByteOffset??null,e.advice,e.occurredAtEpoch,t.toISOString(),t.getTime());return r.changes>0?{id:Number(r.lastInsertRowid),inserted:!0}:{id:this.db.prepare("SELECT id FROM advisor_calls WHERE tool_use_id = ?").get(e.toolUseId)?.id??0,inserted:!1}}getAdvisorCalls(e,t,r,n){let o="SELECT * FROM advisor_calls",i=[],a=[];r?(a.push("project COLLATE NOCASE = ?"),i.push(r)):(a.push("project != ?"),i.push(ne)),n&&(a.push("platform_source = ?"),i.push(n)),o+=` WHERE ${a.join(" AND ")}`,o+=" ORDER BY occurred_at_epoch DESC LIMIT ? OFFSET ?",i.push(t+1,e);let _=this.db.prepare(o).all(...i);return{items:_.slice(0,t),hasMore:_.length>t,offset:e,limit:t}}getAdvisorCallById(e){return this.db.prepare("SELECT * FROM advisor_calls WHERE id = ?").get(e)??null}addObservationSubagentColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(27),t=this.db.query("PRAGMA table_info(observations)").all(),r=t.some(i=>i.name==="agent_type"),n=t.some(i=>i.name==="agent_id");r||this.db.run("ALTER TABLE observations ADD COLUMN agent_type TEXT"),n||this.db.run("ALTER TABLE observations ADD COLUMN agent_id TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_type ON observations(agent_type)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_id ON observations(agent_id)");let o=this.db.query("PRAGMA table_info(pending_messages)").all();if(o.length>0){let i=o.some(_=>_.name==="agent_type"),a=o.some(_=>_.name==="agent_id");i||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_type TEXT"),a||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_id TEXT")}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(27,new Date().toISOString())}ensurePendingMessagesToolUseIdColumn(){if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString());return}this.db.query("PRAGMA table_info(pending_messages)").all().some(n=>n.name==="tool_use_id")||this.db.run("ALTER TABLE pending_messages ADD COLUMN tool_use_id TEXT"),this.db.run("BEGIN TRANSACTION");try{this.dedupePendingMessagesByToolUseId(),this.db.run("COMMIT")}catch(n){this.db.run("ROLLBACK");let o=n instanceof Error?n:new Error(String(n));throw u.error("DB","Failed to de-dupe pending_messages by tool_use_id, rolled back",{},o),n}}dedupePendingMessagesByToolUseId(){this.db.run(`
      DELETE FROM pending_messages
       WHERE id IN (
         SELECT id
           FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY session_db_id, tool_use_id
                      ORDER BY CASE status
                        WHEN 'processing' THEN 0
                        WHEN 'pending' THEN 1
                        ELSE 2
                      END, id
                    ) AS duplicate_rank
               FROM pending_messages
              WHERE tool_use_id IS NOT NULL
           )
          WHERE duplicate_rank > 1
         )
    `),this.db.run(`
      -- tool_use_id is optional for summaries and legacy rows; enforce de-dupe
      -- only for rows that came from a concrete tool-use event.
      CREATE UNIQUE INDEX IF NOT EXISTS ux_pending_session_tool
      ON pending_messages(session_db_id, tool_use_id)
      WHERE tool_use_id IS NOT NULL
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString())}addObservationsUniqueContentHashIndex(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(29))return;let t=this.db.query("PRAGMA table_info(observations)").all(),r=t.some(o=>o.name==="memory_session_id"),n=t.some(o=>o.name==="content_hash");if(!r||!n){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString());return}this.db.run("BEGIN TRANSACTION");try{this.dedupeObservationsByContentHash(),this.db.run("COMMIT")}catch(o){this.db.run("ROLLBACK");let i=o instanceof Error?o:new Error(String(o));throw u.error("DB","Failed to de-dupe observations by content_hash, rolled back",{},i),o}}dedupeObservationsByContentHash(){this.db.run(`
      UPDATE observations
         SET content_hash = '__null_migration_' || id || '__'
       WHERE content_hash IS NULL
    `),this.db.run(`
      DELETE FROM observations
       WHERE id IN (
         SELECT id
           FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY memory_session_id, content_hash
                      ORDER BY id
                    ) AS duplicate_rank
               FROM observations
           )
          WHERE duplicate_rank > 1
       )
    `),this.db.run(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_observations_session_hash
      ON observations(memory_session_id, content_hash)
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString())}addObservationsMetadataColumn(){this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="metadata")||(this.db.run("ALTER TABLE observations ADD COLUMN metadata TEXT"),u.debug("DB","Added metadata column to observations table (#2116)")),this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_observations_source_fingerprint ON observations(
        project,
        CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END,
        id DESC
      ) WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END IS NOT NULL
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(30,new Date().toISOString())}updateMemorySessionId(e,t){let r=this.db.prepare(`
      SELECT memory_session_id
      FROM sdk_sessions
      WHERE id = ?
    `).get(e);!r||r.memory_session_id===t||this.db.transaction(()=>{this.db.prepare(`
        UPDATE sdk_sessions
        SET memory_session_id = ?
        WHERE id = ?
      `).run(t,e),this.db.prepare(`
        UPDATE tool_uses
        SET memory_session_id = ?
        WHERE session_db_id = ?
      `).run(t,e),t&&this.requeuePromptSync(e)})()}enqueueMutationOp(e,t){if(!this.syncOpsEnabled)return;let r=JSON.parse(JSON.stringify(t));if(r.op==="set_prompt_session"){let n=r.target;n?.origin_device_id===null&&(n.origin_device_id="self")}es(r),t.op==="set_prompt_session"&&this.cachedStatement(`
        DELETE FROM sync_outbox
        WHERE json_valid(body)
          AND json_extract(body, '$.op') = 'set_prompt_session'
          AND json_extract(body, '$.target.origin_device_id') IS ?
          AND json_extract(body, '$.target.origin_local_id') = ?
      `).run(t.target?.origin_device_id??null,String(t.target?.origin_local_id??"")),this.cachedStatement(`
      INSERT INTO sync_outbox (op_uuid, rev, body, created_at_epoch)
      VALUES (?, ?, ?, ?)
    `).run((0,be.randomUUID)(),String(e),JSON.stringify(t),Date.now())}requeuePromptSync(e){if(!this.syncOpsEnabled)return;let t=this.cachedStatement(`
      SELECT memory_session_id, project, content_session_id, platform_source
      FROM sdk_sessions WHERE id = ?
    `).get(e);if(!t?.memory_session_id)return;this.db.transaction(()=>{let n=this.cachedStatement(`
        SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
      `).all(e);if(n.length===0)return;let o=this.cachedStatement(`
        UPDATE user_prompts SET sync_rev = ?, synced_at = NULL
        WHERE id = ? AND origin_device_id IS NULL
      `);for(let i of n){let a=ct(i.sync_rev);o.run(a,i.id),this.enqueueMutationOp(a,{op:"set_prompt_session",target:{origin_device_id:null,origin_local_id:i.id},fields:{memory_session_id:t.memory_session_id,project:t.project,content_session_id:t.content_session_id,platform_source:t.platform_source}})}})()}markSessionCompleted(e){let t=Date.now(),r=new Date(t).toISOString();this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'completed', completed_at = ?, completed_at_epoch = ?
      WHERE id = ?
    `).run(r,t,e)}reopenCompletedSession(e){this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'active', completed_at = NULL, completed_at_epoch = NULL
      WHERE id = ? AND status = 'completed'
    `).run(e)}ensureMemorySessionIdRegistered(e,t,r){let n=this.db.prepare(`
      SELECT id, memory_session_id, worker_port FROM sdk_sessions WHERE id = ?
    `).get(e);if(!n)throw new Error(`Session ${e} not found in sdk_sessions`);return n.memory_session_id===null?(this.db.transaction(()=>{this.db.prepare(`
          UPDATE sdk_sessions SET memory_session_id = ? WHERE id = ?
        `).run(t,e),this.requeuePromptSync(e)})(),u.info("DB","Registered memory_session_id before storage (FK fix)",{sessionDbId:e,newId:t})):n.memory_session_id!==t&&u.debug("DB","Keeping the registered memory_session_id",{sessionDbId:e,registered:n.memory_session_id,offered:t}),typeof r=="number"&&n.worker_port!==r&&this.db.prepare(`
        UPDATE sdk_sessions SET worker_port = ? WHERE id = ?
      `).run(r,e),n.memory_session_id??t}getProjectReadKeys(e){return Ue(this.db,e)}getAllProjects(e){let t=e?O(e):void 0,r=`
      SELECT DISTINCT project
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
    `,n=[ne];return t&&(r+=" AND COALESCE(platform_source, ?) = ?",n.push(N,t)),r+=" ORDER BY project ASC",this.db.prepare(r).all(...n).map(i=>i.project)}getProjectCatalog(e=!1){let t=this.db.prepare(`
      SELECT
        COALESCE(platform_source, '${N}') as platform_source,
        project,
        ${e?"cwd,":""}
        MAX(started_at_epoch) as latest_epoch
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
      GROUP BY COALESCE(platform_source, '${N}'), project${e?", cwd":""}
      ORDER BY latest_epoch DESC
    `).all(ne),r=[],n=new Set,o=new Map,i=new Map;for(let _ of t){let d=O(_.platform_source),E=o.get(d);if(E||o.set(d,E=new Set),E.add(_.project),_.cwd){let c=i.get(_.project);c||i.set(_.project,c=new Set),c.add(_.cwd)}n.has(_.project)||(n.add(_.project),r.push(_.project))}let a=Hs([...o.keys()]);return{projects:r,sources:a,...e&&{checkoutPathsByProject:Object.fromEntries([...i].map(([_,d])=>[_,[...d]])),projectMerges:this.db.query(`
          SELECT DISTINCT project AS source, merged_into_project AS target FROM observations
          WHERE merged_into_project COLLATE NOCASE IS NOT NULL
          UNION
          SELECT DISTINCT project, merged_into_project FROM session_summaries
          WHERE merged_into_project COLLATE NOCASE IS NOT NULL
        `).all()},projectsBySource:Object.fromEntries(a.map(_=>[_,[...o.get(_)??[]]]))}}getSessionCatalog(e={}){let t=Math.min(Math.max(Math.trunc(e.limit??fa),1),Oa),r=Math.max(Math.trunc(e.offset??0),0),n=`
      SELECT
        s.content_session_id,
        s.project,
        COALESCE(s.platform_source, '${N}') as platform_source,
        s.custom_title,
        -- Newest summary with words: its time is the MAX among them, and id breaks a tie in the
        -- index's own rowid order. Same result as ORDER BY created_at_epoch DESC, id DESC LIMIT 1,
        -- without a per-session sort (the plan stays free of temp B-trees, which
        -- tests/sqlite/session-catalog-recency.test.ts checks).
        (
          SELECT TRIM(ss.request, ${ds})
          FROM session_summaries ss
          WHERE ss.memory_session_id = s.memory_session_id
            AND TRIM(ss.request, ${ds}) != ''
            AND ss.created_at_epoch = (
              SELECT MAX(newest.created_at_epoch)
              FROM session_summaries newest
              WHERE newest.memory_session_id = s.memory_session_id
                AND TRIM(newest.request, ${ds}) != ''
            )
          ORDER BY ss.id DESC
          LIMIT 1
        ) as summary_title,
        -- The session row's own column: no lookup, so the plan is unchanged. Read whole (the store caps it at
        -- MAX_STORED_PROMPT_CHARS): today's writes strip its <private> blocks before storing, but older rows, imports
        -- and synced copies may hold them, and only the whole prompt can be stripped safely. sessionFirstPrompt strips
        -- and cuts it below; a row never carries more than its cut.
        s.user_prompt as first_prompt,
        s.started_at_epoch,
        (
          (SELECT COUNT(*) FROM observations o WHERE o.memory_session_id = s.memory_session_id)
          + (SELECT COUNT(*) FROM session_summaries ss WHERE ss.memory_session_id = s.memory_session_id)
          + (SELECT COUNT(*) FROM user_prompts up WHERE up.session_db_id = s.id)
        ) as item_count
      FROM sdk_sessions s
      WHERE s.project IS NOT NULL AND s.project != ''
        AND s.project != ?
    `,o=[ne],i="";e.platformSource&&(i=` AND COALESCE(s.platform_source, '${N}') = ?`,o.push(O(e.platformSource)));let a=e.project,_=()=>{let E=a?Ue(this.db,[a],{includeStoredSpellings:!1}):[],c=a?J("s",E.length?E:[a],{includeMerged:!1}):null,p=this.db.prepare(`${n}${i}${c?` AND ${c.sql}`:""}
        ORDER BY s.started_at_epoch DESC, s.id DESC LIMIT ? OFFSET ?
      `).all(...o,...c?.params??[],t+1,r);if(a&&E.length>1){let m=ve(a);for(let f of p)ve(f.project)!==m&&(f.merged_into_project=a)}return p},d=a?this.db.transaction(_)():_();return{sessions:d.slice(0,t).map(E=>({...E,first_prompt:pn(E.first_prompt)})),hasMore:d.length>t}}getUserPromptById(e){return this.db.prepare(`
      SELECT
        up.*,
        s.memory_session_id,
        s.project,
        COALESCE(s.platform_source, '${N}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ?
    `).get(e)}findRecentDuplicateUserPrompt(e,t,r,n){return cn(this.db,e,ue(t),r,this.resolvePromptSessionDbId(e,n)??void 0)}getRecentSessionsWithStatus(e,t=3,r){let n=this.getProjectReadKeys([e]),o=J("s",n.length?n:[e],{includeMerged:!1}),i=[...o.params],a="";return r&&(a=`AND COALESCE(NULLIF(s.platform_source, ''), '${N}') = ?`,i.push(O(r))),i.push(t),this.db.prepare(`
      SELECT * FROM (
        SELECT
          s.memory_session_id,
          s.status,
          s.started_at,
          s.started_at_epoch,
          s.user_prompt,
          EXISTS (SELECT 1 FROM session_summaries sum
            WHERE sum.memory_session_id = s.memory_session_id) as has_summary
        FROM sdk_sessions s
        WHERE ${o.sql} AND s.memory_session_id IS NOT NULL
        ${a}
        ORDER BY s.started_at_epoch DESC
        LIMIT ?
      )
      ORDER BY started_at_epoch ASC
    `).all(...i)}getObservationsForSession(e,t){let r=[e],n="";return t&&(n=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions s
          WHERE s.memory_session_id = observations.memory_session_id
            AND COALESCE(NULLIF(s.platform_source, ''), '${N}') = ?
        )
      `,r.push(O(t))),this.db.prepare(`
      SELECT title, subtitle, type, prompt_number
      FROM observations
      WHERE memory_session_id = ?
      ${n}
      ORDER BY created_at_epoch ASC
    `).all(...r)}getObservationById(e,t){return t?this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.id = ?
        AND COALESCE(NULLIF(s.platform_source, ''), '${N}') = ?
    `).get(e,O(t))||null:this.db.prepare(`
        SELECT *
        FROM observations
        WHERE id = ?
      `).get(e)||null}upsertToolUse(e){return Xs(this.db,e)}linkToolUsesToObservation(e){return js(this.db,e)}getToolUsesByIds(e,t={}){return qs(this.db,e,t)}queryToolUses(e={}){return Vs(this.db,e)}queryToolUseIndex(e={}){return Ys(this.db,e)}appendWorkStateEntry(e){let t=Br(this.db,e);return re({projects:[e.project]},"appendWorkStateEntry","additive",{kinds:["work_state"],workStateLists:[e.listName]}),t}setLocalSyncDeviceId(e){this.localSyncDeviceId=e,e&&this.db.query("UPDATE library_local_identity SET device_id=? WHERE singleton=1 AND device_id<>?").run(e,e),On(this.db,e)}getLocalSyncDeviceId(){return this.localSyncDeviceId}getWorkStateEntries(e,t){return $r(Wr(this.db,this.getProjectReadKeys(e),t,this.localSyncDeviceId),e)}countToolUses(e={}){return zs(this.db,e)}getObservationsByIds(e,t={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:n,type:o,concepts:i,files:a,hasToolError:_,omitMetadata:d}=t,E=Es(t.limit),c=r==="relevance",p=r==="date_asc"?"ASC":"DESC",m=c?"":`ORDER BY ${z("o.created_at_epoch")} ${p}, o.id ${p}`,f=E&&!c?"LIMIT ?":"",I=[JSON.stringify(e)],h=[],b=we("o",t,{includeMerged:!0});if(b&&(h.push(b.sql),I.push(...b.params)),n&&(h.push(`COALESCE(NULLIF(s.platform_source, ''), '${N}') = ?`),I.push(O(n))),o)if(Array.isArray(o)){let R=o.map(()=>"?").join(",");h.push(`o.type IN (${R})`),I.push(...o)}else h.push("o.type = ?"),I.push(o);if(i){let R=Array.isArray(i)?i:[i],l=R.map(()=>`EXISTS (SELECT 1 FROM json_each(${Pn}) WHERE type = 'text' AND value = ?)`);l.length>0&&(I.push(...R),h.push(`(${l.join(" OR ")})`))}if(a){let R=Array.isArray(a)?a:[a],l=y=>`CASE WHEN json_valid(${y}) THEN CASE WHEN json_type(${y}) = 'array' THEN ${y} ELSE '[]' END ELSE '[]' END`,S=R.map(()=>`(EXISTS (SELECT 1 FROM json_each(${l("o.files_read")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM json_each(${l("o.files_modified")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\'))`);S.length>0&&(R.forEach(y=>{let x=y.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");I.push(`%${x}%`,`%${x}%`)}),h.push(`(${S.join(" OR ")})`))}_===!0&&h.push(Pt("o"));let A=h.length>0?`WHERE o.id IN (SELECT value FROM json_each(?)) AND ${h.join(" AND ")}`:"WHERE o.id IN (SELECT value FROM json_each(?))";f&&I.push(E);let T=this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      ${A}
      ${m}
      ${f}
    `).all(...I).map(R=>{let l=$t(R.metadata);if(d){let{metadata:S,...y}=R;return{...y,...l}}return{...R,...l}});if(!c)return T;let L=new Map(T.map(R=>[R.id,R])),g=e.map(R=>L.get(R)).filter(R=>!!R);return E?g.slice(0,E):g}getSummaryForSession(e,t){let r=[e],n="";return t&&(n=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions sdk
          WHERE sdk.memory_session_id = session_summaries.memory_session_id
            AND COALESCE(NULLIF(sdk.platform_source, ''), '${N}') = ?
        )
      `,r.push(O(t))),this.db.prepare(`
      SELECT
        request, investigated, learned, completed, next_steps,
        files_read, files_edited, notes, prompt_number, created_at,
        created_at_epoch
      FROM session_summaries
      WHERE memory_session_id = ?
      ${n}
      ORDER BY created_at_epoch DESC, id DESC
      LIMIT 1
    `).get(...r)||null}getSessionById(e){return this.db.prepare(`
      SELECT id, content_session_id, memory_session_id, project,
             COALESCE(platform_source, '${N}') as platform_source,
             user_prompt, custom_title, status,
             observed_model, observed_billing
      FROM sdk_sessions
      WHERE id = ?
      LIMIT 1
    `).get(e)||null}findSessionDbIdByContentSessionId(e,t){return this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
        AND content_session_id = ?
      LIMIT 1
    `).get(N,O(t),e)?.id??null}claimTelegramWrapup({platformSource:e,contentSessionId:t,project:r,routeKey:n,summaryCreatedAtEpoch:o}){let i=Date.now();return this.db.prepare(`
      INSERT OR IGNORE INTO telegram_wrapups
      (platform_source, content_session_id, project, route_key, summary_created_at_epoch, status, claimed_at_epoch, sent_at_epoch)
      VALUES (?, ?, ?, ?, ?, 'claimed', ?, NULL)
    `).run(O(e),t,r,n,o,i).changes===1?!0:this.db.prepare(`
      UPDATE telegram_wrapups
      SET summary_created_at_epoch = ?, claimed_at_epoch = ?, sent_at_epoch = NULL
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
        AND claimed_at_epoch <= ?
    `).run(o,i,O(e),t,r,n,i-qn).changes===1}markTelegramWrapupSent({platformSource:e,contentSessionId:t,project:r,routeKey:n}){this.db.prepare(`
      UPDATE telegram_wrapups
      SET status = 'sent', sent_at_epoch = ?
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(Date.now(),O(e),t,r,n)}releaseTelegramWrapupClaim({platformSource:e,contentSessionId:t,project:r,routeKey:n}){this.db.prepare(`
      DELETE FROM telegram_wrapups
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(O(e),t,r,n)}setSessionObservedMetadata(e,t,r){this.db.prepare(`
      UPDATE sdk_sessions
      SET observed_model = COALESCE(?, observed_model),
          observed_billing = COALESCE(?, observed_billing)
      WHERE id = ?
    `).run(t||null,r||null,e)}getSdkSessionsBySessionIds(e,t=[]){if(e.length===0&&t.length===0)return[];let r=[...new Set(e),...new Set(t)],n=new Map;for(let o=0;o<r.length;o+=500){let i=r.slice(o,o+500),a=i.filter(c=>typeof c=="string"),_=i.filter(c=>typeof c=="number"),d=[];a.length&&d.push(`memory_session_id IN (${a.map(()=>"?").join(",")})`),_.length&&d.push(`id IN (SELECT session_db_id FROM user_prompts WHERE id IN (${_.map(()=>"?").join(",")}))`);let E=this.db.prepare(`
        SELECT id, content_session_id, memory_session_id, project,
               COALESCE(platform_source, '${N}') as platform_source,
               user_prompt, custom_title,
               started_at, started_at_epoch, completed_at, completed_at_epoch, status
        FROM sdk_sessions
        WHERE ${d.join(" OR ")}
        ORDER BY started_at_epoch DESC
      `);for(let c of E.all(...i))n.set(c.id,c)}return[...n.values()].sort((o,i)=>i.started_at_epoch-o.started_at_epoch)}getPromptNumberFromUserPrompts(e,t,r,n={}){let o=this.resolvePromptSessionDbId(e,t),i=o!==null?"session_db_id = ?":"content_session_id = ?",a=o!==null?o:e,_;if(r!==void 0?_=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i} AND created_at_epoch <= ?
      `).get(a,r).count:_=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i}
      `).get(a).count,o!==null&&n.includePrivateTurns!==!1){let d=r!==void 0?this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch <= ?").get(o,r):this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ?").get(o);_=Math.max(_,d.count)}return _}savePrivatePromptTurn(e,t,r){return this.db.transaction(()=>{let n=r!=null&&Number.isSafeInteger(r)&&r>0?r:Date.now(),o=this.db.prepare("SELECT prompt_number FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch = ?").get(t,n);if(o)return o.prompt_number;let i=this.getPromptNumberFromUserPrompts(e,t)+1;return this.db.prepare("INSERT OR IGNORE INTO private_prompt_turns(session_db_id, prompt_number, created_at_epoch) VALUES (?, ?, ?)").run(t,i,n),this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as n FROM private_prompt_turns WHERE session_db_id = ?").get(t).n}).immediate()}hasPrivatePromptTurnAfter(e,t){return this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number > ? LIMIT 1").get(e,t)!==null}latestPromptTurnBoundaryAt(e){return this.db.prepare(`
      SELECT MAX(at) AS at FROM (
        SELECT MAX(created_at_epoch) AS at FROM user_prompts WHERE session_db_id = ?
        UNION ALL
        SELECT MAX(created_at_epoch) AS at FROM private_prompt_turns WHERE session_db_id = ?
      )
    `).get(e,e)?.at??null}getMainThreadPrompts(e,t){let r=this.resolvePromptSessionDbId(e,void 0,t);return r===null?null:un(this.db,r)}getLatestPromptTextFromUserPrompts(e,t){let r=this.resolvePromptSessionDbId(e,t),n=r!==null?"session_db_id = ?":"content_session_id = ?",o=r!==null?r:e;return this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE ${n}
        AND prompt_text IS NOT NULL
        AND length(trim(prompt_text)) > 0
      ORDER BY prompt_number DESC, created_at_epoch DESC
      LIMIT 1
    `).get(o)?.prompt_text??null}getNewestCapturedActivityEpoch(){return this.db.prepare(`
      SELECT MAX(newest) AS newest FROM (
        SELECT MAX(created_at_epoch) AS newest FROM user_prompts WHERE origin_device_id IS NULL
        UNION ALL
        SELECT MAX(created_at_epoch) AS newest FROM tool_uses
      )
    `).get()?.newest??null}createSDKSession(e,t,r,n,o,i){let a=new Date,_=a.getTime(),d=o?O(o):N;if(this.isBeforeSessionDeletion(d,e,i))throw new Error("session_deleted");let E=ue(r);return n&&this.validateSetTitleMutation(e,d,n),this.db.transaction(()=>{let c=this.db.prepare(`
        SELECT id, platform_source
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
      `).get(N,d,e);if(c){if(t&&this.db.prepare(`
            UPDATE sdk_sessions SET project = ?
            WHERE id = ? AND (project IS NULL OR project = '' OR (project = 'unknown' AND cwd IS NULL))
          `).run(t,c.id),E&&E!==Ye&&this.db.prepare(`
            UPDATE sdk_sessions SET user_prompt = ?
            WHERE id = ? AND (user_prompt IS NULL OR user_prompt = '' OR user_prompt = ?)
          `).run(E,c.id,Ye),n){let m=this.db.prepare("SELECT custom_title FROM sdk_sessions WHERE id = ?").get(c.id);m&&m.custom_title===null&&(this.db.prepare(`
              UPDATE sdk_sessions SET custom_title = ?
              WHERE id = ? AND custom_title IS NULL
            `).run(n,c.id),this.enqueueSetTitleOp(e,d,n))}return c.id}let p=this.db.prepare(`
        INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title, started_at, started_at_epoch, status)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'active')
      `).run(e,t,d,E,n||null,a.toISOString(),_);return n&&this.enqueueSetTitleOp(e,d,n),Number(p.lastInsertRowid)}).immediate()}setSessionCwd(e,t,r){t.trim()&&this.db.prepare("UPDATE sdk_sessions SET cwd = ?, project_key_source = ? WHERE id = ? AND cwd IS NULL").run(t,r??null,e)}getSessionCwd(e){return this.db.prepare("SELECT cwd FROM sdk_sessions WHERE id = ?").get(e)?.cwd??null}getRecordedFolderForConversation(e,t){let r=this.db.prepare("SELECT cwd FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?").get(e,t);return r?{sessionIsRecorded:!0,recordedFolder:r.cwd??null}:{sessionIsRecorded:!1,recordedFolder:null}}enqueueSetTitleOp(e,t,r){let n=this.validateSetTitleMutation(e,t,r);this.enqueueMutationOp("1",n)}validateSetTitleMutation(e,t,r){let n={op:"set_title",target:{content_session_id:e,platform_source:t},fields:{custom_title:r}};return es(n),n}promptCommitted(e,t,r){if(this.db.inTransaction)return;this.notifySearchDocumentSaved("prompt",r);let n=t===null?null:this.db.prepare("SELECT project FROM sdk_sessions WHERE id = ?").get(t);re(n?{projects:[n.project]}:"all",e,"additive",{kinds:["prompt"]})}saveUserPrompt(e,t,r,n,o,i,a,_,d=!1){let E=new Date(a??Date.now()),c=E.getTime(),p=ue(r),m=this.resolvePromptSessionDbId(e,n),I=this.db.prepare(`
      INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, native_prompt_id, native_prompt_hash, submitted_by_agent_id, live_owner_input)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(m,e,t,p,E.toISOString(),c,o??null,i??null,_??null,Number(d)),h=Number(I.lastInsertRowid);return this.promptCommitted("saveUserPrompt",m,h),h}saveNativeUserPrompt(e,t,r,n,o=n,i={}){if(!r||r.length>256||/[\s\x00-\x1f\x7f]/.test(r))throw new Error("Invalid native prompt identity");let a=ue(n),_=(0,be.createHash)("sha256").update(ge(o).trim()).digest("hex"),d=this.db.transaction(()=>{let E=this.db.prepare(`SELECT id, prompt_number, native_prompt_hash FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id = ?`).get(t,r);if(E){if(E.native_prompt_hash!==_)throw new Error("Native prompt identity was reused with different text");return{id:E.id,promptNumber:E.prompt_number,duplicate:!0}}let c=this.getPromptNumberFromUserPrompts(e,t)+1;return i.reopenSession!==!1&&this.reopenCompletedSession(t),{id:this.saveUserPrompt(e,c,a,t,r,_,i.createdAtEpoch,i.liveOwnerInput?"":void 0,i.liveOwnerInput),promptNumber:c,duplicate:!1}}).immediate();return d.duplicate||this.promptCommitted("saveNativeUserPrompt",t,d.id),d}importTranscriptUserPrompt(e){let t=ue(e.promptText);if(!t)return{reason:"private"};let r=O(e.platformSource),n=`transcript:${e.nativePromptId}`;if(this.isBeforeSessionDeletion(r,e.contentSessionId,e.createdAtEpoch)||this.db.prepare(`SELECT 1 FROM workspace_prompt_sources WHERE platform_source = ? AND content_session_id = ?
        AND transcript_id = ? AND prompt_row_id IS NULL`).get(r,e.contentSessionId,n))return{reason:"deleted"};let i=this.db.prepare(`SELECT id FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ? AND content_session_id = ?`).get(N,r,e.contentSessionId)?.id,a=n,_=i!==void 0&&this.db.prepare(`SELECT 1 FROM user_prompts
      WHERE session_db_id = ? AND native_prompt_id = ?`).get(i,a);if(i!==void 0&&!_){let E=[t,...(e.hookTextVariants??[]).map(ue).filter(Boolean)];if(r==="claude"){let m=this.db.prepare(`SELECT id FROM user_prompts WHERE session_db_id=? AND native_prompt_id=?
          AND origin_device_id IS NULL AND prompt_text IN (${E.map(()=>"?").join(", ")})`).get(i,"live-claude:"+e.nativePromptId,...E);if(m)return e.claimedHookRowIds.add(m.id),{reason:"recorded-by-hook",hookRowId:m.id}}let p=this.db.prepare(`SELECT id, created_at_epoch FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id IS NULL AND origin_device_id IS NULL
          AND prompt_text IN (${E.map(()=>"?").join(", ")})
          AND ABS(created_at_epoch - ?) <= ?
        ORDER BY ABS(created_at_epoch - ?), id`).all(i,...E,e.createdAtEpoch,e.hookMatchWindowMs,e.createdAtEpoch).find(m=>!e.claimedHookRowIds.has(m.id));if(p)return e.claimedHookRowIds.add(p.id),{reason:"recorded-by-hook",hookRowId:p.id}}else if(i===void 0){let E=new Date(e.createdAtEpoch).toISOString(),c=this.db.prepare(`INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch, status)
        VALUES (?, NULL, ?, ?, NULL, ?, ?, ?, ?, 'completed')`).run(e.contentSessionId,e.project,r,E,e.createdAtEpoch,E,e.createdAtEpoch);i=Number(c.lastInsertRowid)}let d=this.saveNativeUserPrompt(e.contentSessionId,i,a,e.promptText,e.promptText,{createdAtEpoch:e.createdAtEpoch,reopenSession:!1});return{reason:d.duplicate?"already-imported":"new",promptRowId:d.id}}importWorkspaceSyncPrompt(e,t){if(!t.trim())throw new Error("A connected Cloud Sync account is required");let r=!1,n=this.db.transaction(()=>{let o=this.importTranscriptUserPrompt(e);r=o.reason==="new";let i=o.promptRowId??o.hookRowId;if(i===void 0)return null;let a=this.db.prepare(`SELECT workspace_sync_account, origin_device_id FROM user_prompts
        WHERE id = ?`).get(i);if(a.origin_device_id!==null)return null;if(this.db.prepare(`INSERT OR IGNORE INTO workspace_prompt_sources
        (platform_source, content_session_id, transcript_id, prompt_row_id) VALUES (?, ?, ?, ?)`).run(O(e.platformSource),e.contentSessionId,`transcript:${e.nativePromptId}`,i),a.workspace_sync_account===t)return i;if(a.workspace_sync_account!==null)throw new Error("This prompt was approved for a different Cloud Sync account");return this.db.prepare(`UPDATE user_prompts SET workspace_sync_account = ?,
        synced_at = CASE WHEN synced_at < 0 THEN synced_at ELSE NULL END WHERE id = ?`).run(t,i),this.db.prepare("DELETE FROM sync_launch_exclusions WHERE kind = 'prompt' AND origin_local_id = ?").run(String(i)),i}).immediate();return r&&n!==null&&this.notifySearchDocumentSaved("prompt",n),n}workspacePromptSyncCounts(e){let t=this.db.prepare(`SELECT count(*) FILTER (WHERE synced_at IS NULL) AS queued,
      count(*) FILTER (WHERE synced_at > 0) AS confirmed FROM user_prompts
      WHERE id IN (SELECT value FROM json_each(?)) AND origin_device_id IS NULL
        AND workspace_sync_account IS NOT NULL`).get(JSON.stringify([...e]));return{...t,failed:e.size-t.queued-t.confirmed}}listHookRecordedPrompts(e){return this.db.prepare(`SELECT up.id, COALESCE(NULLIF(s.platform_source, ''), ?) AS platformSource,
        s.content_session_id AS contentSessionId, s.project, s.cwd, up.prompt_text AS promptText, up.created_at_epoch AS createdAtEpoch
      FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id
      WHERE up.created_at_epoch >= ? AND s.project != ?
        AND (up.native_prompt_id IS NULL OR up.native_prompt_id NOT LIKE 'transcript:%')
      ORDER BY up.created_at_epoch, up.id`).all(N,e,ne)}streamObservationTokenFields(){return se(this.db.prepare("SELECT title, subtitle, narrative, facts, discovery_tokens FROM observations ORDER BY id"))}getUserPrompt(e,t,r){let n=this.resolvePromptSessionDbId(e,r);if(n!==null){let a=this.db.prepare(`
        SELECT prompt_text
        FROM user_prompts
        WHERE session_db_id = ? AND prompt_number = ?
        LIMIT 1
      `).get(n,t);return a?a.prompt_text:this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number = ?").get(n,t)?"":null}let i=this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE content_session_id = ? AND prompt_number = ?
      LIMIT 1
    `).get(e,t);return i?i.prompt_text:null}dedupConfig(){let e=Ae.loadFromFile(Qe),t=(n,o)=>{let i=Number(e[n]);return Number.isFinite(i)?i:o},r=(n,o)=>Math.trunc(t(n,o));return{enabled:e.CLAUDE_MEM_DEDUP_ENABLED==="true",cosineThreshold:t("CLAUDE_MEM_DEDUP_COSINE_THRESHOLD",.8),idfVetoDf:r("CLAUDE_MEM_DEDUP_IDF_VETO_DF",10),minSharedTokens:r("CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS",2),maxScan:r("CLAUDE_MEM_DEDUP_MAX_SCAN",2e3),maxBackfillRows:r("CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS",5e4),minProjectDocs:r("CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS",10)}}listDedupCandidates(e,t=100,r){let n="SELECT c.id, c.project, c.method, c.score, c.status, c.created_at_epoch, c.observation_id, o1.title AS observation_title, c.duplicate_of_id, o2.title AS duplicate_of_title FROM observation_dedup_candidates c JOIN observations o1 ON o1.id = c.observation_id JOIN observations o2 ON o2.id = c.duplicate_of_id ",o="(? IS NULL OR c.status = ?) ",i="ORDER BY c.score DESC, c.id DESC LIMIT ?",a=r??null,_=Number.isFinite(t)?Math.max(1,Math.trunc(t)):100;return e?this.db.prepare(`${n}WHERE c.project = ? AND ${o}${i}`).all(e,a,a,_):this.db.prepare(`${n}WHERE ${o}${i}`).all(a,a,_)}resolveDedupCandidate(e,t){return this.db.prepare("UPDATE observation_dedup_candidates SET status = ? WHERE id = ?").run(t,e).changes>0}isDedupEnabled(){return this.dedupConfig().enabled}runDedupScan(){return sn(this.db,this.dedupConfig())}maintainDedupOnInsert(e,t,r,n){Jr(this.db,e,r),tn(this.db,e,n.minProjectDocs)&&rn(this.db,e,t,r,n)}storeObservation(e,t,r,n,o=0,i,a,_={}){if(!Ht(r.title))throw new Error("storeObservation requires a non-empty title");let d=this.storeObservations(e,t,[r],null,n,o,i,a,_);return{id:d.observationIds[0],createdAtEpoch:d.createdAtEpoch,mergedIntoExisting:d.mergedIntoExisting[0]??!1}}storeSummary(e,t,r,n,o=0,i){let a=i??Date.now(),_=new Date(a).toISOString(),E=this.db.prepare(`
      INSERT INTO session_summaries
      (memory_session_id, project, request, investigated, learned, completed,
       next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e,t,r.request,r.investigated,r.learned,r.completed,r.next_steps,JSON.stringify(r.files_read??[]),JSON.stringify(r.files_edited??[]),r.notes,n||null,o,_,a),c=Number(E.lastInsertRowid);return this.notifySearchDocumentSaved("summary",c),re({projects:[t]},"storeSummary"),{id:c,createdAtEpoch:a}}storeObservations(e,t,r,n,o,i=0,a,_,d={}){let E=a??Date.now(),c=new Date(E).toISOString(),p=$s(E),m=new Date(E),f=this.dedupConfig(),I=O(this.cachedStatement("SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1").get(e)?.platform_source),b=this.db.transaction(()=>{let A=[],M=[],T=[],L=this.cachedStatement(`
        INSERT INTO observations
        (memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
         files_read, files_modified, prompt_number, discovery_tokens, agent_type, agent_id, content_hash, created_at, created_at_epoch,
         generated_by_model, metadata, title_norm_key, reinforcement_dates, last_reinforced)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(memory_session_id, content_hash) DO NOTHING
        RETURNING id
      `),g=this.cachedStatement("SELECT id, type, subtitle, facts, concepts FROM observations WHERE memory_session_id = ? AND content_hash = ?");for(let S of r){if(!Ht(S.title)){u.debug("DB","Skipping observation with empty title");continue}let y=d.sourceEventKey?"event-"+(0,be.createHash)("sha256").update(JSON.stringify([e,d.sourceEventKey,S.title,S.narrative])).digest("hex"):ws(e,S.title,S.narrative);if(y.startsWith("tuple-")){let B=Bt(e,S.title,S.narrative),K=me(B,S),le=this.cachedStatement(`SELECT id, type, subtitle, facts, concepts FROM observations
            WHERE memory_session_id = ? AND content_hash IN (?, ?)
              AND title IS ? AND COALESCE(narrative, '') = ?
            ORDER BY content_hash = ? DESC`).all(e,B,K,S.title,S.narrative??"",K).find(ht=>me(B,ht)===K);if(le){Te(this.db,le.id,m),A.push(le.id),M.push(!1);continue}}let x=me(y,S),w=y,ae=g.get(e,x);if(ae){Te(this.db,ae.id,m),A.push(ae.id),M.push(!1);continue}let _e=Ve(t,I,S.title,Ne(S.agent_id,S.agent_type));if(f.enabled){let B=g.get(e,w);if(B&&me(y,B)!==x&&(w=x,B=null),B){Te(this.db,B.id,m),A.push(B.id),M.push(!1);continue}let K=d.skipTitleDedup?null:Yr(this.db,t,_e,S.title);if(K){this.cachedStatement("UPDATE observations SET occurrence_count = occurrence_count + 1 WHERE id = ?").run(K.id),Te(this.db,K.id,m),A.push(K.id),M.push(!0);continue}}let Ce=()=>L.all(e,t,S.type,S.title,S.subtitle,JSON.stringify(S.facts),S.narrative,JSON.stringify(S.concepts),JSON.stringify(S.files_read),JSON.stringify(S.files_modified),o||null,i,S.agent_type??null,S.agent_id??null,w,c,E,_||null,S.metadata??null,_e,p.dates,p.lastReinforced)[0]??null,j=Ce(),Z=j?null:g.get(e,w);if(Z&&w===y&&me(y,Z)!==x&&(w=x,j=Ce(),Z=j?null:g.get(e,w)),j){f.enabled&&this.maintainDedupOnInsert(t,j.id,S.title,f),this.indexObservationFiles(j.id,S.files_read,S.files_modified),A.push(j.id),M.push(!1),T.push(j.id);continue}if(!Z)throw new Error(`storeObservations: ON CONFLICT without existing row for content_hash=${w}`);Te(this.db,Z.id,m),A.push(Z.id),M.push(!1)}if(T.length>1){let S=this.cachedStatement("UPDATE observations SET discovery_tokens = ? WHERE id = ?"),y=ls(i,T.length);T.forEach((x,w)=>S.run(y[w],x))}let R=null,l=!1;if(n){let S=Vn(r),y=n.files_read??S.files_read,x=n.files_edited??S.files_edited,w=o?this.cachedStatement(`SELECT id, request, investigated, learned, completed, next_steps,
                      files_read, files_edited, notes, discovery_tokens, sync_rev
               FROM session_summaries
               WHERE memory_session_id = ? AND prompt_number = ? AND origin_device_id IS NULL
               ORDER BY id DESC LIMIT 1`).get(e,o):void 0;if(w){let ae=n.request&&n.request.trim()?n.request:w.request??"",_e=n.investigated&&n.investigated.trim()?n.investigated:w.investigated??"",Ce=n.learned&&n.learned.trim()?n.learned:w.learned??"",j=n.completed&&n.completed.trim()?n.completed:w.completed??"",Z=n.next_steps??"",B=n.notes&&n.notes.trim()?n.notes:w.notes,K=[...new Set([...Wt(w.files_read),...y])],le=[...new Set([...Wt(w.files_edited),...x])],ht=Math.max(w.discovery_tokens??0,i),Yn=ct(w.sync_rev||"0");this.cachedStatement(`
            UPDATE session_summaries SET
              request = ?, investigated = ?, learned = ?, completed = ?, next_steps = ?,
              files_read = ?, files_edited = ?, notes = ?, discovery_tokens = ?,
              created_at = ?, created_at_epoch = ?,
              sync_rev = ?, synced_at = NULL
            WHERE id = ?
          `).run(ae,_e,Ce,j,Z,JSON.stringify(K),JSON.stringify(le),B,ht,c,E,Yn,w.id),n.request=ae,n.investigated=_e,n.learned=Ce,n.completed=j,n.next_steps=Z,n.notes=B,n.files_read=K,n.files_edited=le,R=w.id,l=!0}else{let _e=this.cachedStatement(`
            INSERT INTO session_summaries
            (memory_session_id, project, request, investigated, learned, completed,
             next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(e,t,n.request,n.investigated,n.learned,n.completed,n.next_steps,JSON.stringify(y),JSON.stringify(x),n.notes,o||null,i,c,E);R=Number(_e.lastInsertRowid)}}return d.committedToolUses?.toolUseIds.length&&this.markCommittedToolUses(d.committedToolUses),{observationIds:A,mergedIntoExisting:M,insertedObservationIds:T,summaryId:R,createdAtEpoch:E,summaryUpdated:l}}).immediate();return this.notifySearchDocumentsSaved(b.observationIds,b.summaryId),re({projects:[t]},"storeObservations",b.summaryUpdated?"removal":"additive"),b}notifySearchDocumentsSaved(e,t=null){for(let r of e)this.notifySearchDocumentSaved("observation",r);t!==null&&this.notifySearchDocumentSaved("summary",t)}notifySearchDocumentSaved(e,t){if(!this.db.inTransaction)try{this.onSearchDocumentSaved?.(e,t)}catch(r){u.warn("SEARCH","Could not notify the search index of a committed document",{kind:e,id:t},r instanceof Error?r:void 0)}}updateDiscoveryTokens(e,t,r){if(e.length===0&&t===null)return;let n=new Set;this.db.transaction(()=>{let o=this.cachedStatement(`UPDATE observations SET discovery_tokens = ?,
        synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END
        WHERE id = ? AND discovery_tokens IS NOT ? RETURNING project, merged_into_project`),i=this.cachedStatement("SELECT 1 FROM observations WHERE id = ?"),a=[...new Set(e)].filter(d=>i.get(d)!=null),_=ls(r,a.length);for(let[d,E]of a.entries()){let c=_[d],p=o.all(c,c,E,c);for(let m of p)for(let f of cs(m))n.add(f)}t!==null&&this.cachedStatement(`UPDATE session_summaries SET discovery_tokens = MAX(COALESCE(discovery_tokens, 0), ?),
          synced_at = CASE WHEN COALESCE(discovery_tokens, 0) < ? THEN NULL ELSE synced_at END WHERE id = ?`).run(r,r,t)})(),n.size>0&&re({projects:[...n]},"updateDiscoveryTokens")}getSessionSummariesByIds(e,t={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:n}=t,o=Es(t.limit),i=r==="relevance",a=r==="date_asc"?"ASC":"DESC",_=i?"":`ORDER BY ${z("ss.created_at_epoch")} ${a}, ss.id ${a}`,d=o&&!i?"LIMIT ?":"",E=[JSON.stringify(e)],c=[],p=we("ss",t,{includeMerged:!0});p&&(c.push(p.sql),E.push(...p.params)),n&&(c.push(`COALESCE(NULLIF(s.platform_source, ''), '${N}') = ?`),E.push(O(n)));let m=c.length>0?`AND ${c.join(" AND ")}`:"";d&&E.push(o);let I=this.db.prepare(`
      SELECT ss.*
      FROM ${La(t.viewerSearch)}
      WHERE ss.id IN (SELECT value FROM json_each(?)) ${m}
      ${_}
      ${d}
    `).all(...E);if(!i)return I;let h=new Map(I.map(A=>[A.id,A])),b=e.map(A=>h.get(A)).filter(A=>!!A);return o?b.slice(0,o):b}getUserPromptsByIds(e,t={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:n}=t,o=Es(t.limit),i=r==="relevance",a=r==="date_asc"?"ASC":"DESC",_=i?"":`ORDER BY ${z("up.created_at_epoch")} ${a}, up.id ${a}`,d=o&&!i?"LIMIT ?":"",E=[JSON.stringify(e)],c=[];t.viewerSearch&&c.push(xe);let p=xt(this.db,t);p&&(c.push(p.sql),E.push(...p.params)),n&&(c.push(`COALESCE(NULLIF(s.platform_source, ''), '${N}') = ?`),E.push(O(n)));let m=c.length>0?`AND ${c.join(" AND ")}`:"";d&&E.push(o);let I=this.db.prepare(`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${N}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id IN (SELECT value FROM json_each(?)) ${m}
      ${_}
      ${d}
    `).all(...E);if(!i)return I;let h=new Map(I.map(A=>[A.id,A])),b=e.map(A=>h.get(A)).filter(A=>!!A);return o?b.slice(0,o):b}getTimelineAroundTimestamp(e,t=10,r=10,n,o,i){return this.getTimelineAroundObservation(null,e,t,r,n,o,i)}getTimelineAroundObservation(e,t,r=10,n=10,o,i,a){let _=i?O(i):void 0,d=Y({project:o,projects:a}),E=(T,L,g=!1)=>{let R=[],l=[];if(d.length>0){let S=J(T,d,{includeMerged:g});R.push(S.sql),l.push(...S.params)}return _&&(R.push(`COALESCE(NULLIF(${L}.platform_source, ''), '${N}') = ?`),l.push(_)),{clause:R.length>0?`AND ${R.join(" AND ")}`:"",params:l}},c=E("o","src",!0),p=E("ss","src",!0),m=E("s","s"),f,I;if(e!==null){let T=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) <= (?, ?) ${c.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,L=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) >= (?, ?) ${c.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let g=this.db.prepare(T).all(t,e,...c.params,r+1),R=this.db.prepare(L).all(t,e,...c.params,n+1);if(g.length===0&&R.length===0)return{observations:[],sessions:[],prompts:[]};f=g.length>0?g[g.length-1].created_at_epoch:t,I=R.length>0?R[R.length-1].created_at_epoch:t}catch(g){return g instanceof Error?u.error("DB","Error getting boundary observations",{project:o},g):u.error("DB","Error getting boundary observations with non-Error",{},new Error(String(g))),{observations:[],sessions:[],prompts:[]}}}else{let T=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch < ? ${c.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,L=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch > ? ${c.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let g=this.db.prepare(T).all(t,...c.params,r),R=this.db.prepare(L).all(t,...c.params,n);f=g.length>0?g[g.length-1].created_at_epoch:t,I=R.length>0?R[R.length-1].created_at_epoch:t}catch(g){return g instanceof Error?u.error("DB","Error getting boundary timestamps",{project:o},g):u.error("DB","Error getting boundary timestamps with non-Error",{},new Error(String(g))),{observations:[],sessions:[],prompts:[]}}}for(let T of[{alias:"ss",from:"session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id",scope:p},{alias:"up",from:"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id",scope:m}])for(let L of[{comparison:"<",order:"DESC",depth:r},{comparison:">",order:"ASC",depth:n}]){if(L.depth===0)continue;let R=this.db.prepare(`
          SELECT ${T.alias}.created_at_epoch
          FROM ${T.from}
          WHERE ${T.alias}.created_at_epoch ${L.comparison} ? ${T.scope.clause}
          ORDER BY ${T.alias}.created_at_epoch ${L.order}
          LIMIT ?
        `).all(t,...T.scope.params,L.depth).at(-1)?.created_at_epoch??t;f=Math.min(f,R),I=Math.max(I,R)}let h=(T,L,g,R)=>this.db.prepare(`
      SELECT * FROM (
        SELECT ${T} FROM ${L}
        WHERE ${g}.created_at_epoch >= ? AND ${g}.created_at_epoch < ? ${R.clause}
        ORDER BY ${g}.created_at_epoch DESC, ${g}.id DESC LIMIT ?
      )
      UNION ALL
      SELECT ${T} FROM ${L}
      WHERE ${g}.created_at_epoch = ? ${R.clause}
      UNION ALL
      SELECT * FROM (
        SELECT ${T} FROM ${L}
        WHERE ${g}.created_at_epoch > ? AND ${g}.created_at_epoch <= ? ${R.clause}
        ORDER BY ${g}.created_at_epoch ASC, ${g}.id ASC LIMIT ?
      )
      ORDER BY created_at_epoch ASC, id ASC
    `).all(f,t,...R.params,r,t,...R.params,t,I,...R.params,n),b=h("o.*","observations o LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id","o",c),A=h("ss.*","session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id","ss",p),M=h(`up.*, s.project, s.memory_session_id, COALESCE(NULLIF(s.platform_source, ''), '${N}') as platform_source`,"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id","up",m);return{observations:b,sessions:A.map(T=>({id:T.id,memory_session_id:T.memory_session_id,project:T.project,request:T.request,completed:T.completed,next_steps:T.next_steps,created_at:T.created_at,created_at_epoch:T.created_at_epoch})),prompts:M.map(T=>({id:T.id,content_session_id:T.content_session_id,prompt_number:T.prompt_number,prompt_text:T.prompt_text,project:T.project,platform_source:T.platform_source,created_at:T.created_at,created_at_epoch:T.created_at_epoch}))}}getOrCreateManualSession(e,t=N){return this.db.transaction(()=>{let r=O(t),n=`manual-${e}-${r}`,o=`manual-content-${e}-${r}`,i=this.db.prepare(`
        SELECT memory_session_id FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?
      `).get(r,o);if(i)return i.memory_session_id;let a=this.db.prepare("SELECT memory_session_id, project, platform_source FROM sdk_sessions WHERE memory_session_id = ?").get(n);if(a?.project===e&&O(a.platform_source)===r)return a.memory_session_id;let d=this.db.prepare("SELECT 1 FROM deleted_memory_sessions WHERE memory_session_id = ?").get(n)||a?`${n}-${(0,be.randomUUID)()}`:n,E=this.getSessionDeletedAtEpochMs(r,o),c=new Date(Math.max(Date.now(),(E??-1)+1));return this.db.prepare(`
        INSERT INTO sdk_sessions (memory_session_id, content_session_id, project, platform_source, started_at, started_at_epoch, status)
        VALUES (?, ?, ?, ?, ?, ?, 'active')
      `).run(d,o,e,r,c.toISOString(),c.getTime()),u.info("SESSION","Created manual session",{memorySessionId:d,project:e,platformSource:r}),d}).immediate()}finalizeCachedStatements(){for(let e of this.statementCache.values())e.finalize();this.statementCache.clear()}close(){this.finalizeCachedStatements();try{this.db.close(!0)}catch(e){u.warn("DB","Strict close refused (statements outstanding on this Bun); falling back to lazy close",{},e),this.db.close(!1)}}cachedStatement(e){let t=this.statementCache.get(e);return t||(t=this.db.prepare(e),this.statementCache.set(e,t)),t}importSdkSession(e){let t=O(e.platform_source),r=this.db.prepare(`SELECT id FROM sdk_sessions
       WHERE platform_source = ? AND content_session_id = ?`).get(t,e.content_session_id);if(r)return{imported:!1,id:r.id};let n=e.custom_title??null;if(n!==null&&typeof n!="string")throw new TypeError("Imported custom_title must be a string or null");let o=this.db.prepare(`
      INSERT INTO sdk_sessions (
        content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title,
        started_at, started_at_epoch, completed_at, completed_at_epoch, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);return this.db.transaction(()=>({imported:!0,id:o.run(e.content_session_id,e.memory_session_id,e.project,t,e.user_prompt,n,e.started_at,e.started_at_epoch,e.completed_at,e.completed_at_epoch,e.status).lastInsertRowid}))()}importSessionSummary(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return u.warn("DB","Skipping imported session summary without memory_session_id",{project:typeof e?.project=="string"?e.project:null}),{imported:!1,id:0};let t=this.db.prepare(`SELECT id FROM session_summaries WHERE memory_session_id = ?
        AND request IS ? AND investigated IS ? AND learned IS ? AND completed IS ?
        AND next_steps IS ? AND files_read IS ? AND files_edited IS ? AND notes IS ?
        AND prompt_number IS ? AND created_at_epoch = ?`).get(e.memory_session_id,D(e.request),D(e.investigated),D(e.learned),D(e.completed),D(e.next_steps),D(e.files_read),D(e.files_edited),D(e.notes),e.prompt_number??null,e.created_at_epoch);if(t)return{imported:!1,id:t.id};let n=this.db.prepare(`
      INSERT INTO session_summaries (
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes,
        prompt_number, discovery_tokens, created_at, created_at_epoch, merged_into_project
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.memory_session_id,e.project,D(e.request),D(e.investigated),D(e.learned),D(e.completed),D(e.next_steps),D(e.files_read),D(e.files_edited),D(e.notes),e.prompt_number,e.discovery_tokens||0,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null),o=Number(n.lastInsertRowid);return this.notifySearchDocumentSaved("summary",o),re({projects:cs(e)},"importSessionSummary"),{imported:!0,id:o}}importObservation(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return u.warn("DB","Skipping imported observation without memory_session_id",{title:typeof e?.title=="string"?e.title:null,type:typeof e?.type=="string"?e.type:null}),{imported:!1,id:0};let t=this.db.prepare(`
      SELECT id FROM observations
      WHERE memory_session_id = ? AND text IS ? AND type = ?
        AND title IS ? AND subtitle IS ? AND facts IS ? AND narrative IS ?
        AND concepts IS ? AND files_read IS ? AND files_modified IS ?
        AND prompt_number IS ? AND agent_type IS ?
        AND agent_id IS ? AND created_at_epoch = ?
    `).get(e.memory_session_id,D(e.text),e.type,D(e.title),D(e.subtitle),D(e.facts),D(e.narrative),D(e.concepts),D(e.files_read),D(e.files_modified),e.prompt_number??null,e.agent_type??null,e.agent_id??null,e.created_at_epoch);if(t)return{imported:!1,id:t.id};for(let i of["metadata","generated_by_model","reinforcement_dates","last_reinforced"])if(e[i]!=null&&typeof e[i]!="string")throw new TypeError(`Imported ${i} must be a string or null`);let r=e.occurrence_count??1;if(!Number.isSafeInteger(r)||r<1)throw new TypeError("Imported occurrence_count must be a positive safe integer");let n=this.db.prepare(`
      INSERT INTO observations (
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, agent_type, agent_id,
        created_at, created_at_epoch, merged_into_project,
        metadata, generated_by_model, occurrence_count, reinforcement_dates, last_reinforced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),o=this.db.transaction(()=>{let a=n.run(e.memory_session_id,e.project,D(e.text),e.type,D(e.title),D(e.subtitle),D(e.facts),D(e.narrative),D(e.concepts),D(e.files_read),D(e.files_modified),e.prompt_number,e.discovery_tokens||0,e.agent_type??null,e.agent_id??null,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null,e.metadata??null,e.generated_by_model??null,r,e.reinforcement_dates??null,e.last_reinforced??null).lastInsertRowid;xs(this.db,a,e.files_read,e.files_modified);let _=this.db.prepare(`SELECT o.title, o.agent_id, o.agent_type, s.platform_source
        FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.id = ?`).get(a);this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?").run(Ve(e.project,_.platform_source,_.title,Ne(_.agent_id,_.agent_type)),a);let d=this.dedupConfig();return d.enabled&&this.maintainDedupOnInsert(e.project,a,_.title,d),a})();return this.notifySearchDocumentSaved("observation",o),re({projects:cs(e)},"importObservation"),{imported:!0,id:o}}rebuildObservationsFTSIndex(){this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='observations_fts'").all().length>0&&this.db.run("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')")}importUserPrompt(e){let t=null,r=e.platform_source?O(e.platform_source):void 0;if(typeof e.session_db_id=="number"){let p=this.db.prepare(`
        SELECT id, content_session_id, COALESCE(NULLIF(platform_source, ''), '${N}') as platform_source
        FROM sdk_sessions
        WHERE id = ?
        LIMIT 1
      `).get(e.session_db_id);p&&p.content_session_id===e.content_session_id&&(!r||O(p.platform_source)===r)&&(t=p.id)}t===null&&(t=this.resolvePromptSessionDbId(e.content_session_id,void 0,r));let n=t!==null?"session_db_id = ?":"content_session_id = ?",o=t??e.content_session_id,i=e.native_prompt_id??null,_=(i===null?void 0:this.db.prepare(`
      SELECT id FROM user_prompts WHERE ${n} AND native_prompt_id = ?
    `).get(o,i))??this.db.prepare(`
      SELECT id FROM user_prompts
      WHERE ${n} AND prompt_number = ? AND prompt_text IS ? AND created_at_epoch = ?
        ${i===null?"":"AND native_prompt_id IS NULL"}
    `).get(o,e.prompt_number,D(e.prompt_text),e.created_at_epoch);if(_)return{imported:!1,id:_.id};let E=this.db.prepare(`
      INSERT INTO user_prompts (
        session_db_id, content_session_id, prompt_number, prompt_text,
        created_at, created_at_epoch, native_prompt_id, native_prompt_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(t,e.content_session_id,e.prompt_number,D(e.prompt_text),e.created_at,e.created_at_epoch,e.native_prompt_id??null,e.native_prompt_hash??null),c=Number(E.lastInsertRowid);return this.promptCommitted("importUserPrompt",t,c),{imported:!0,id:c}}};0&&(module.exports={SessionStore,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS,rollupObservationFileLists,splitTurnDiscoveryTokens});
//# sourceMappingURL=SessionStore.js.map
