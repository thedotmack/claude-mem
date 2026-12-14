var __CM_FILENAME__ = typeof __filename !== "undefined" ? __filename : require("node:path").resolve(process.argv[1] || "");
var __CM_DIRNAME__ = typeof __dirname !== "undefined" ? __dirname : require("node:path").dirname(__CM_FILENAME__);
var __IMPORT_META_URL__ = require("node:url").pathToFileURL(__CM_FILENAME__).href;
"use strict";var ft=Object.defineProperty;var Mn=Object.getOwnPropertyDescriptor;var yn=Object.getOwnPropertyNames;var vn=Object.prototype.hasOwnProperty;var Un=(s,e)=>{for(var t in e)ft(s,t,{get:e[t],enumerable:!0})},wn=(s,e,t,r)=>{if(e&&typeof e=="object"||typeof e=="function")for(let n of yn(e))!vn.call(s,n)&&n!==t&&ft(s,n,{get:()=>e[n],enumerable:!(r=Mn(e,n))||r.enumerable});return s};var kn=s=>wn(ft({},"__esModule",{value:!0}),s);var sa={};Un(sa,{SessionStore:()=>as,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS:()=>bn,rollupObservationFileLists:()=>Cn,splitTurnDiscoveryTokens:()=>is});module.exports=kn(sa);var xn=new Set,Fn=0;function se(s,e,t="additive",r){Fn++;for(let n of xn)n({scope:s,reason:e,kind:t,...r?{changes:r}:{}})}var os=require("bun:sqlite"),Ie=require("crypto");var v=require("path"),As=require("os"),Je=require("fs"),gs=require("url");var ms=require("fs"),Ts=require("os"),It=require("path");var b=require("fs"),ds=require("crypto"),P=require("path");var Pn=null;function $n(s){return(Pn??process.stderr.write.bind(process.stderr))(s)}function le(s){$n(s)}var oa=Promise.resolve();var Nt=process.platform==="win32";function be(s){return s.replace(/^\uFEFF/,"")}function ht(s){return JSON.parse(be(s))}function Ce(s){return ht((0,b.readFileSync)(s,"utf-8"))}function Hn(s){(0,b.existsSync)(s)||(0,b.mkdirSync)(s,{recursive:!0})}function cs(s){try{return(0,b.realpathSync)(s)}catch(e){if(e.code!=="ENOENT")throw e;let t=(0,P.dirname)(s);return t===s?s:(0,P.join)(cs(t),(0,P.basename)(s))}}function Bn(s){let e=s,t=new Set;try{for(;(0,b.lstatSync)(e).isSymbolicLink();){let r=(0,P.resolve)(e);if(t.has(r))throw Object.assign(new Error(`Symlink loop at ${e}`),{code:"ELOOP"});t.add(r);try{return(0,b.realpathSync)(e)}catch(n){if(n.code!=="ENOENT")throw n;let o=n instanceof Error?n:new Error(String(n));le(`claude-mem: realpathSync failed for ${e}, resolving symlink manually: ${o.message}
`);let i=(0,b.readlinkSync)(e);e=(0,P.resolve)(cs((0,P.dirname)((0,P.resolve)(e))),i)}}}catch(r){if(r.code!=="ENOENT")throw r}return e}var Wn=new Set(["EPERM","EBUSY","EACCES"]),_s=[10,20,40,80,160,320];function Gn(s){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,s)}function jn(s,e,t=b.renameSync,r=Nt){if(!r)return t(s,e);for(let n=0;;n++)try{t(s,e);return}catch(o){let i=o.code??"";if(n>=_s.length||!Wn.has(i))throw o;Gn(_s[n])}}function Xn(s,e,t={}){let r=Bn(s);Hn((0,P.dirname)(r));let n=(0,P.dirname)(r),o=(0,P.basename)(r),i=(0,P.join)(n,`.${o}.${process.pid}.${(0,ds.randomBytes)(6).toString("hex")}.tmp`),a=t.mode;if(a===void 0)try{a=(0,b.statSync)(r).mode&511}catch{}let d;try{d=a!==void 0?(0,b.openSync)(i,"wx",a):(0,b.openSync)(i,"wx"),a!==void 0&&!Nt&&(0,b.fchmodSync)(d,a);let _=0;for(;_<e.length;){let c=(0,b.writeSync)(d,e,_,e.length-_);if(c===0)throw new Error(`writeSync stalled at ${_}/${e.length} bytes`);_+=c}if((0,b.fsyncSync)(d),(0,b.closeSync)(d),d=void 0,jn(i,r),!Nt){let c;try{c=(0,b.openSync)(n,"r"),(0,b.fsyncSync)(c)}catch(E){let p=E instanceof Error?E:new Error(String(E));le(`claude-mem: directory fsync failed for ${n}: ${p.message}
`)}finally{if(c!==void 0)try{(0,b.closeSync)(c)}catch{}}}}catch(_){if(d!==void 0)try{(0,b.closeSync)(d)}catch{}try{(0,b.unlinkSync)(i)}catch{}throw _}}function B(s,e,t={}){Xn(s,Buffer.from(JSON.stringify(e,null,2)+`
`,"utf-8"),t)}var Es=require("os"),us=require("path");function K(s,e=process.platform,t=(0,Es.homedir)()){return typeof s!="string"||s.length===0?s:s==="~"?t:s.startsWith("~/")||e==="win32"&&s.startsWith("~\\")?(0,us.join)(t,s.slice(2)):s}var ls=s=>s!==null&&typeof s=="object"&&!Array.isArray(s);function Ot(s){let e=s.env;return ls(e)&&Object.keys(e).some(t=>t.startsWith("CLAUDE_MEM_"))?"nested":"flat"}function _e(s){return Ot(s)==="nested"?s.env:s}function ps(s){return Ot(s)!=="nested"?s:Object.fromEntries(Object.entries(s).filter(([e])=>!e.startsWith("CLAUDE_MEM_")))}function Lt(){if(process.env.CLAUDE_MEM_DATA_DIR)return K(process.env.CLAUDE_MEM_DATA_DIR);let s=(0,It.join)((0,Ts.homedir)(),".claude-mem"),e=(0,It.join)(s,"settings.json");try{if((0,ms.existsSync)(e)){let t=Ce(e);if(t===null||typeof t!="object"||Array.isArray(t))return s;let r=_e(t);if(typeof r.CLAUDE_MEM_DATA_DIR=="string"&&r.CLAUDE_MEM_DATA_DIR)return K(r.CLAUDE_MEM_DATA_DIR)}}catch{}return s}function Kn(){return typeof __CM_DIRNAME__<"u"?__CM_DIRNAME__:(0,v.dirname)((0,gs.fileURLToPath)(__IMPORT_META_URL__))}var fa=Kn(),U=Lt(),Vn=(0,v.join)((0,As.homedir)(),".claude"),qn=process.env.CLAUDE_CONFIG_DIR||Vn,Na=(0,v.join)(qn,"plugins","marketplaces","thedotmack"),Yn=(0,v.join)(U,"logs"),ze=(0,v.join)(U,"settings.json"),Rs="claude-mem.db";var bt=(0,v.join)(U,Rs),Jn=(0,v.join)(U,"observer-sessions"),re=(0,v.basename)(Jn);var Ss=448;function De(s){if((0,Je.mkdirSync)(s,{recursive:!0,mode:Ss}),process.platform!=="win32")try{(0,Je.chmodSync)(s,Ss)}catch{}}var Ct={dataDir:()=>U,workerPid:()=>(0,v.join)(U,"worker.pid"),workerHeartbeat:()=>(0,v.join)(U,"worker-heartbeat.json"),serverPid:()=>(0,v.join)(U,".server-beta.pid"),serverPort:()=>(0,v.join)(U,".server-beta.port"),serverRuntime:()=>(0,v.join)(U,".server-beta.runtime.json"),settings:()=>(0,v.join)(U,"settings.json"),database:()=>(0,v.join)(U,Rs),backups:()=>(0,v.join)(U,"backups","auto"),pendingRestore:()=>(0,v.join)(U,"backups","restore-pending.json"),lastRestore:()=>(0,v.join)(U,"backups","last-restore.json"),combinedCerts:()=>(0,v.join)(U,"combined_certs.pem"),transcriptsConfig:()=>(0,v.join)(U,"transcript-watch.json"),transcriptsState:()=>(0,v.join)(U,"transcript-watch-state.json"),corpora:()=>(0,v.join)(U,"corpora"),supervisorRegistry:()=>(0,v.join)(U,"supervisor.json"),envFile:()=>(0,v.join)(U,".env"),logsDir:()=>Yn};var $=require("fs"),Qe=require("path");var yt=(o=>(o[o.DEBUG=0]="DEBUG",o[o.INFO=1]="INFO",o[o.WARN=2]="WARN",o[o.ERROR=3]="ERROR",o[o.SILENT=4]="SILENT",o))(yt||{});function zn(s){let e=(s||"INFO").toString().toUpperCase(),t=yt[e];return typeof t=="number"?t:1}var Dt=null;function Z(s){return s.replace(/\r/g,"\\r").replace(/\n/g,"\\n")}function Qn(s){return"  "+s.replace(/\r/g,"\\r").replace(/\n(?![ \t]+at )/g,"\\n")}var Mt=class{level=null;useColor;logFilePath=null;logFileInitialized=!1;logFileDate=null;logFd=null;constructor(){this.useColor=process.stdout.isTTY??!1}ensureLogFileInitialized(){let e=new Date().toISOString().split("T")[0];if(this.logFileInitialized&&this.logFileDate===e)return;let t=this.logFileDate!==e;this.closeLogFd(),this.logFileInitialized=!1,this.logFileDate=e;try{let r=Ct.logsDir();(0,$.existsSync)(r)||De(r),this.logFilePath=(0,Qe.join)(r,`claude-mem-${e}.log`),this.logFileInitialized=!0}catch(r){t&&console.error("[LOGGER] Failed to initialize log file:",r instanceof Error?r.message:String(r)),this.logFilePath=null}}closeLogFd(){if(this.logFd!==null){try{(0,$.closeSync)(this.logFd)}catch{}this.logFd=null}}appendLine(e,t){if(this.logFd!==null){let r=!1;try{let n=(0,$.fstatSync)(this.logFd),o=(0,$.statSync)(e);r=n.ino===o.ino&&n.dev===o.dev}catch{}r||this.closeLogFd()}this.logFd===null&&((0,$.mkdirSync)((0,Qe.dirname)(e),{recursive:!0}),this.logFd=(0,$.openSync)(e,"a"));try{let r=Buffer.from(t,"utf8");for(;r.length>0;){let n=(0,$.writeSync)(this.logFd,r);if(n<=0)throw new Error("log write accepted 0 bytes");r=r.subarray(n)}}catch(r){throw this.closeLogFd(),r}}getLevel(){if(this.level===null)try{let e=Ct.settings();if((0,$.existsSync)(e)){let t=_e(Ce(e));this.level=zn(t.CLAUDE_MEM_LOG_LEVEL)}else this.level=1}catch(e){console.error("[LOGGER] Failed to load log level from settings:",e instanceof Error?e.message:String(e)),this.level=1}return this.level}safeStringify(e,t,r=6){let n=new WeakSet,o=(i,a)=>{if(typeof i=="bigint")return`${i}n`;if(i===null||typeof i!="object")return i;let d=i.toJSON,_=typeof d=="function"?d.call(i):i;if(typeof _=="bigint")return`${_}n`;if(_===null||typeof _!="object")return _;if(n.has(_))return"[Circular]";if(a>=r)return Array.isArray(_)?"[Array]":"[Object]";n.add(_);try{if(Array.isArray(_))return _.map(E=>o(E,a+1));let c={};for(let E of Object.keys(_))try{c[E]=o(_[E],a+1)}catch{c[E]="[unreadable]"}return c}finally{n.delete(_)}};try{return JSON.stringify(o(e,0),null,t)??String(e)}catch{return Array.isArray(e)?`[${e.length} items]`:"[unserializable]"}}formatData(e){if(e==null)return"";if(typeof e=="string")return e;if(typeof e=="number"||typeof e=="boolean")return e.toString();if(typeof e=="object"){if(e instanceof Error)return this.getLevel()===0?`${e.message}
${e.stack}`:e.message;if(Array.isArray(e))return`[${e.length} items]`;let t=Object.keys(e);return t.length===0?"{}":t.length<=3?this.safeStringify(e):`{${t.length} keys: ${t.slice(0,3).join(", ")}...}`}return String(e)}formatTool(e,t){if(!t)return e;let r=t;if(typeof t=="string")try{r=JSON.parse(t)}catch{r=t}if(r===null)return e;if(e==="Bash"&&r.command)return`${e}(${r.command})`;if(r.file_path)return`${e}(${r.file_path})`;if(r.notebook_path)return`${e}(${r.notebook_path})`;if(e==="Glob"&&r.pattern)return`${e}(${r.pattern})`;if(e==="Grep"&&r.pattern)return`${e}(${r.pattern})`;if(r.url)return`${e}(${r.url})`;if(r.query)return`${e}(${r.query})`;if(e==="Task"){if(r.subagent_type)return`${e}(${r.subagent_type})`;if(r.description)return`${e}(${r.description})`}return e==="Skill"&&r.skill?`${e}(${r.skill})`:e==="LSP"&&r.operation?`${e}(${r.operation})`:e}formatTimestamp(e){let t=e.getFullYear(),r=String(e.getMonth()+1).padStart(2,"0"),n=String(e.getDate()).padStart(2,"0"),o=String(e.getHours()).padStart(2,"0"),i=String(e.getMinutes()).padStart(2,"0"),a=String(e.getSeconds()).padStart(2,"0"),d=String(e.getMilliseconds()).padStart(3,"0");return`${t}-${r}-${n} ${o}:${i}:${a}.${d}`}log(e,t,r,n,o){if(e<this.getLevel())return;this.ensureLogFileInitialized();let i=this.formatTimestamp(new Date),a=yt[e].padEnd(5),d=t.padEnd(6),_="";n?.correlationId?_=`[${Z(String(n.correlationId))}] `:n?.sessionId&&(_=`[session-${Z(String(n.sessionId))}] `);let c="";o!=null&&(o instanceof Error?(c=` ${Z(o.message)}`,this.getLevel()===0&&o.stack&&(c+=`
${Qn(o.stack)}`)):this.getLevel()===0&&typeof o=="object"?c=`
`+this.safeStringify(o,2):c=" "+Z(this.formatData(o)));let E="";if(n){let{sessionId:g,memorySessionId:N,correlationId:O,...D}=n;Object.keys(D).length>0&&(E=` {${Object.entries(D).map(([S,M])=>typeof M!="object"||M===null||M instanceof Error||M instanceof Date?`${Z(S)}=${Z(String(M))}`:`${Z(S)}=${Z(Array.isArray(M)?this.safeStringify(M):this.formatData(M))}`).join(", ")}}`)}let p=`[${i}] [${a}] [${d}] ${_}${Z(r)}${E}${c}`;if(this.logFilePath)try{this.appendLine(this.logFilePath,p+`
`)}catch(g){let N=g instanceof Error?g:new Error(String(g));le(`[LOGGER] Failed to write to log file: ${N.message}
${N.stack??""}
`)}else le(p+`
`)}debug(e,t,r,n){this.log(0,e,t,r,n)}info(e,t,r,n){this.log(1,e,t,r,n)}warn(e,t,r,n){this.log(2,e,t,r,n)}setErrorSink(e){Dt=e}error(e,t,r,n){this.log(3,e,t,r,n),this.routeErrorToSink(t,r,n)}routeErrorToSink(e,t,r){try{if(!Dt||!(r instanceof Error))return;Dt(r)}catch{}}dataIn(e,t,r,n){this.info(e,`\u2192 ${t}`,r,n)}dataOut(e,t,r,n){this.info(e,`\u2190 ${t}`,r,n)}success(e,t,r,n){this.info(e,`\u2713 ${t}`,r,n)}failure(e,t,r,n){this.error(e,`\u2717 ${t}`,r,n)}},u=new Mt;var fs=require("node:crypto");function Ns(s,e,t,r){return"history-"+(0,fs.createHash)("sha256").update(JSON.stringify([s,e,t,r])).digest("hex")}function hs(s,e){return e===s||e.startsWith(s+"-")}function q(s){let e=s.projects?.length?s.projects:s.project?[s.project]:[];return[...new Set(e.filter(t=>t.trim().length>0))]}function Y(s,e,t){let r=e.map(()=>"?").join(",");return t.includeMerged?{sql:`(${s}.project COLLATE NOCASE IN (${r}) OR ${s}.merged_into_project COLLATE NOCASE IN (${r}))`,params:[...e,...e]}:{sql:`${s}.project COLLATE NOCASE IN (${r})`,params:[...e]}}function Me(s){return s.replace(/[A-Z]/g,e=>e.toLowerCase())}function ye(s,e,{includeStoredSpellings:t=!0}={}){let r=q({projects:e});return r.length===0?[]:s.transaction(()=>{let n=new Set(r),o=new Set(r.map(Me));for(;;){let i=!1;for(let a of Zn(s,[...n],t)){let d=Me(a);(t||!o.has(d))&&n.add(a),o.has(d)||(o.add(d),i=!0)}if(!i)return[...n]}})()}function Zn(s,e,t){let r=e.map((i,a)=>`?${a+1}`).join(","),n=t?[`SELECT DISTINCT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT project FROM observations WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT project FROM session_summaries WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${r})`]:[];n.push(`SELECT candidates.key FROM (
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
      )`);let o=s.prepare(n.join(" UNION "));try{return o.all(...e).map(a=>a.key)}finally{o.finalize()}}function ve(s,e,t){let r=q(e);if(r.length>0)return Y(s,r,t);if(e.viewerSearch)return{sql:`${s}.project != ?`,params:[re]}}function vt(s,e){let t=e.viewerSearch?ye(s,q(e)):e.projects;return ve("s",{...e,projects:t},{includeMerged:!1})}var Ue=1e12;function J(s){return`CASE WHEN ${s} < ${Ue} THEN ${s} * 1000 ELSE ${s} END`}var Ut=J("up.created_at_epoch"),Os=`(${Ut} + ${1e4})`;function Is(s){let e=s==="seconds",t=e?`(${Ut} / 1000.0)`:Ut,r=e?`(${Os} / 1000.0)`:Os;return`
    SELECT 1
    FROM user_prompts duplicate
    WHERE duplicate.native_prompt_id IS NULL
      AND duplicate.session_db_id = up.session_db_id
      AND duplicate.prompt_text = up.prompt_text
      AND duplicate.created_at_epoch ${e?"<":">="} ${Ue}
      AND duplicate.created_at_epoch BETWEEN ${t} AND ${r}
      AND (duplicate.created_at_epoch > ${t} OR duplicate.id > up.id)`}var we=`
  (up.native_prompt_id IS NOT NULL OR NOT EXISTS (
    ${Is("milliseconds")}
    UNION ALL
    ${Is("seconds")}
  ))
`;var to={hasToolError:!1,validationIssueCount:0};function so(s){let e=s;if(typeof e=="string"){if(!e.trim())return null;try{e=JSON.parse(e)}catch{return null}}return e===null||typeof e!="object"||Array.isArray(e)?null:e}function ro(s){return typeof s=="number"&&Number.isSafeInteger(s)&&s>0?s:0}function wt(s){let e=`${s}.metadata`,t=`json_extract(${e}, '$.validationIssueCount')`;return`(CASE WHEN json_valid(${e}) THEN (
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
  ) ELSE 0 END)`}function kt(s){let e=so(s);if(!e)return{...to};let t=Array.isArray(e.validationIssues)?e.validationIssues.length:0,r=t>0?t:ro(e.validationIssueCount);return{hasToolError:e.is_error===!0||r>0,validationIssueCount:r}}var Ze=require("crypto");function xt(s){return typeof s=="string"&&s.trim()!==""}function bs(s,e,t){let r=[s||"",e||"",t||""];return r.some(n=>n.includes("\0"))?"tuple-"+(0,Ze.createHash)("sha256").update(JSON.stringify(r)).digest("hex"):Ft(s,e,t)}function Ft(s,e,t){return(0,Ze.createHash)("sha256").update([s||"",e||"",t||""].join("\0")).digest("hex").slice(0,16)}function Ls(s){if(typeof s!="string")return s??[];try{return JSON.parse(s)}catch{return s}}function pe(s,e){return"details-"+(0,Ze.createHash)("sha256").update(JSON.stringify([s,e.type,e.subtitle??null,Ls(e.facts),Ls(e.concepts)])).digest("hex")}function Pt(s){if(!s)return[];try{let e=JSON.parse(s);return Array.isArray(e)?e:[String(e)]}catch(e){return u.debug("DB","File list is not JSON; treating value as a single path",{value:s},e instanceof Error?e:new Error(String(e))),[s]}}function Cs(s){if(!s)return[];try{let e=JSON.parse(s);return Array.isArray(e)?e.filter(t=>typeof t=="string"&&t.length>0):[]}catch{return[]}}function Ds(s,e,t,r){s.prepare("DELETE FROM observation_files WHERE observation_id = ?").run(e);let n=new Set([...Cs(t),...Cs(r)]);if(n.size===0)return;let o=s.prepare("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of n)o.run(i,e)}function Ms(s){if(!s)return[];try{let e=JSON.parse(s);return Array.isArray(e)?e.filter(t=>typeof t=="string"&&t.length>0):[]}catch{return[]}}function $t(s=new Date){return s.toISOString().slice(0,10)}function ys(s,e=new Date,t=10){let r=$t(e);if(s.includes(r))return s;let n=[...s,r];return n.length>t?n.slice(n.length-t):n}function vs(s){let e=$t(new Date(s));return{dates:JSON.stringify([e]),lastReinforced:e}}function me(s,e,t=new Date){let r=s.prepare("SELECT reinforcement_dates FROM observations WHERE id = ?").get(e);if(!r)return!1;let n=Ms(r.reinforcement_dates),o=ys(n,t);return o===n?!1:(s.prepare("UPDATE observations SET reinforcement_dates = ?, last_reinforced = ? WHERE id = ?").run(JSON.stringify(o),o[o.length-1],e),!0)}var ks=require("crypto");var R="claude";function no(s){return s.trim().toLowerCase().replace(/\s+/g,"-")}function h(s){if(!s)return R;let e=no(s);return e?e==="transcript"||e.includes("codex")?"codex":e.includes("cursor")?"cursor":e.includes("claude")?"claude":e.includes("kimi")?"kimi":e==="pi-mono"?"pi":e==="agy"||e==="antigravity"||e.startsWith("antigravity-")?"antigravity-cli":e:R}function Us(s){let e=["claude","codex","antigravity-cli","cursor","kimi"];return[...s].sort((t,r)=>{let n=e.indexOf(t),o=e.indexOf(r);return n!==-1||o!==-1?n===-1?1:o===-1?-1:n-o:t.localeCompare(r)})}var oo=new Set(["dumb_search","claude_mem_search","claude_mem_timeline","claude_mem_get_observations","mem_search","search","timeline","get_observations","get_summaries","get_tool_uses","session_start_context","observation_search","observation_context","memory_search","memory_context","get_review_stack","import_review_cards"]);function io(s){if(!s.startsWith("mcp__"))return null;let e=s.split("__");if(e.length<3)return null;let t=e[1].toLowerCase();return!t.includes("claude-mem")&&!t.includes("claude_mem")&&!t.includes("mcp-search")&&!t.includes("mcp_search")&&!t.includes("cmem")?null:e.slice(2).join("__")}function Ht(s){if(!s)return!1;if(s.startsWith("memory_")||s==="claude_mem_search"||s==="claude_mem_timeline"||s==="claude_mem_get_observations"||s==="dumb_search"||s==="mem_search"||s==="get_summaries"||s==="get_review_stack"||s==="import_review_cards")return!0;let e=io(s);return e!==null&&oo.has(e)}var ao=64*1024;function ws(s,e=ao){let t=Buffer.byteLength(s,"utf8");if(t<=e)return s;let r=Buffer.allocUnsafe(e),n=r.write(s,"utf8");return`${r.subarray(0,n).toString("utf8")}\u2026[truncated: ${t} bytes]`}function _o(s,e,t){return(0,ks.createHash)("sha256").update(s||"").update("\0").update(e||"").update("\0").update(t||"").digest("hex").slice(0,16)}function xs(s){s.run(`
    CREATE TABLE IF NOT EXISTS tool_uses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_use_id TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      memory_session_id TEXT,
      session_db_id INTEGER,
      project TEXT NOT NULL,
      platform_source TEXT NOT NULL DEFAULT '${R}',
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
      WHERE tbl_name = 'tool_uses' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all(),n=s.query("SELECT seq FROM sqlite_sequence WHERE name = 'tool_uses'").get();s.run(e.sql.replace(/^CREATE TABLE\s+(?:"tool_uses"|tool_uses)\s*\(/i,"CREATE TABLE tool_uses_platform_new (").replace(t,"UNIQUE(platform_source, content_session_id, tool_use_id)")),s.run("INSERT INTO tool_uses_platform_new SELECT * FROM tool_uses"),s.run("DROP TABLE tool_uses"),s.run("ALTER TABLE tool_uses_platform_new RENAME TO tool_uses");for(let o of r)s.run(o.sql);n&&s.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tool_uses'",[n.seq])}).immediate(),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project ON tool_uses(project)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project_nocase_created ON tool_uses(project COLLATE NOCASE, created_at_epoch DESC, id DESC)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_memory_session ON tool_uses(memory_session_id)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_content_session ON tool_uses(content_session_id)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_session_db_id ON tool_uses(session_db_id)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_tool_name ON tool_uses(tool_name)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_created_at_epoch ON tool_uses(created_at_epoch)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_observation_id ON tool_uses(observation_id)"),s.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_or_generation_id ON tool_uses(or_generation_id)")}function Fs(s,e){if(!e.toolUseId||!e.contentSessionId||!e.toolName||Ht(e.toolName))return null;let t=e.createdAtEpoch??Date.now(),r=new Date(t).toISOString(),n=_o(e.toolName,e.toolInput,e.toolResponse),o=e.toolInput!=null?ws(e.toolInput):null,i=e.toolResponse!=null?ws(e.toolResponse):null,a=s.prepare(`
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
  `).all(e.toolUseId,e.contentSessionId,e.memorySessionId??null,e.sessionDbId??null,e.project??"",h(e.platformSource),e.toolName,o,i,e.cwd??null,e.promptNumber??null,e.agentType??null,e.agentId??null,e.orGenerationId??null,e.orSessionId??null,n,r,t)[0]??null;return a?a.id:null}function Ps(s,e){let t=e.toolUseIds.filter(o=>typeof o=="string"&&o.length>0);if(t.length===0)return 0;let r=t.map(()=>"?").join(","),n=s.prepare(`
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
  `).run(e.observationId,e.memorySessionId??null,e.memorySessionId??null,e.contentSessionId,h(e.platformSource),...t,e.observationId);return Number(n.changes??0)}function $s(s){return s?{clause:`COALESCE(NULLIF(platform_source, ''), '${R}') = ?`,param:h(s)}:null}var co=100;function Hs(s,e,t={}){let r=[],n=[];for(let E of e){if(typeof E=="number"&&Number.isInteger(E)){r.push(E);continue}if(typeof E=="string"&&E.trim().length>0){let p=Number(E);Number.isInteger(p)&&String(p)===E.trim()&&r.push(p),n.push(E.trim())}}if(r.length===0&&n.length===0)return[];let o=[],i=[];r.length>0&&(o.push(`id IN (${r.map(()=>"?").join(",")})`),i.push(...r)),n.length>0&&(o.push(`tool_use_id IN (${n.map(()=>"?").join(",")})`),i.push(...n));let a=[`(${o.join(" OR ")})`],d=q(t);if(d.length){let E=Y("tool_uses",d,{includeMerged:!1});a.push(E.sql),i.push(...E.params)}t.contentSessionId&&(a.push("content_session_id = ?"),i.push(t.contentSessionId));let _=$s(t.platformSource);_&&(a.push(_.clause),i.push(_.param));let c=t.limit&&t.limit>0?Math.floor(t.limit):co;return s.prepare(`
    SELECT * FROM tool_uses
    WHERE ${a.join(" AND ")}
    ORDER BY created_at_epoch DESC
    LIMIT ${c}
  `).all(...i)}function Bs(s,e={}){return Gs(s,e,"*")}function Ws(s,e={}){return Gs(s,e,`
    id, tool_use_id, tool_name, project, content_session_id, memory_session_id,
    platform_source, agent_id, agent_type, observation_id, or_generation_id,
    or_session_id, prompt_number, created_at, created_at_epoch,
    COALESCE(length(CAST(tool_input AS BLOB)), 0) AS tool_input_bytes,
    COALESCE(length(CAST(tool_response AS BLOB)), 0) AS tool_response_bytes
  `)}function Gs(s,e,t){let r=[],n=[];if(e.project&&(r.push("project COLLATE NOCASE = ?"),n.push(e.project)),e.contentSessionId&&(r.push("content_session_id = ?"),n.push(e.contentSessionId)),e.memorySessionId&&(r.push("memory_session_id = ?"),n.push(e.memorySessionId)),typeof e.sessionDbId=="number"&&(r.push("session_db_id = ?"),n.push(e.sessionDbId)),e.toolName){let c=Array.isArray(e.toolName)?e.toolName:[e.toolName];c.length>0&&(r.push(`tool_name IN (${c.map(()=>"?").join(",")})`),n.push(...c))}e.agentId&&(r.push("agent_id = ?"),n.push(e.agentId));let o=$s(e.platformSource);o&&(r.push(o.clause),n.push(o.param)),typeof e.dateStart=="number"&&(r.push("created_at_epoch >= ?"),n.push(e.dateStart)),typeof e.dateEnd=="number"&&(r.push("created_at_epoch <= ?"),n.push(e.dateEnd));let i=r.length>0?`WHERE ${r.join(" AND ")}`:"",a=e.orderBy==="date_asc"?"ASC":"DESC",d=Math.min(Math.max(Math.floor(e.limit??50),1),500),_=Math.max(Math.floor(e.offset??0),0);return s.prepare(`
    SELECT ${t} FROM tool_uses
    ${i}
    ORDER BY created_at_epoch ${a}, id ${a}
    LIMIT ${d} OFFSET ${_}
  `).all(...n)}function js(s,e={}){let t=[],r=[];e.project&&(t.push("project COLLATE NOCASE = ?"),r.push(e.project)),e.contentSessionId&&(t.push("content_session_id = ?"),r.push(e.contentSessionId)),e.agentId&&(t.push("agent_id = ?"),r.push(e.agentId)),typeof e.dateStart=="number"&&(t.push("created_at_epoch >= ?"),r.push(e.dateStart)),typeof e.dateEnd=="number"&&(t.push("created_at_epoch <= ?"),r.push(e.dateEnd));let n=t.length>0?`WHERE ${t.join(" AND ")}`:"";return s.prepare(`
    SELECT tool_name, COUNT(DISTINCT tool_use_id) AS uses
    FROM tool_uses
    ${n}
    GROUP BY tool_name
    ORDER BY uses DESC, tool_name ASC
  `).all(...r)}function Xs(s){s.run(`CREATE TABLE IF NOT EXISTS remote_deliverable_reviews (
    platform_source TEXT NOT NULL, content_session_id TEXT NOT NULL, card_key TEXT PRIMARY KEY
  )`),s.run("CREATE INDEX IF NOT EXISTS idx_remote_deliverable_reviews_session ON remote_deliverable_reviews(platform_source, content_session_id)"),s.run(`
    CREATE TABLE IF NOT EXISTS deliverables (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      platform_source TEXT NOT NULL,
      agent_id TEXT,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      source_path TEXT NOT NULL,
      bucket_path TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      declared INTEGER NOT NULL DEFAULT 0,
      list_name TEXT,
      field TEXT,
      tool_use_id TEXT,
      occurred_at_epoch INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `),s.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_deliverables_session_copy ON deliverables(platform_source, content_session_id, bucket_path)"),s.run("CREATE INDEX IF NOT EXISTS idx_deliverables_project ON deliverables(project COLLATE NOCASE, created_at_epoch)"),s.run("CREATE INDEX IF NOT EXISTS idx_deliverables_created ON deliverables(created_at_epoch DESC)"),s.run(`CREATE TABLE IF NOT EXISTS deliverable_review_files (
    deliverable_id INTEGER PRIMARY KEY REFERENCES deliverables(id) ON DELETE CASCADE,
    card_key TEXT NOT NULL UNIQUE,
    preview_due INTEGER
  )`),s.run("CREATE INDEX IF NOT EXISTS idx_deliverable_review_previews ON deliverable_review_files(preview_due) WHERE preview_due IS NOT NULL"),s.run("CREATE TABLE IF NOT EXISTS deliverable_review_backfill (singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_id INTEGER NOT NULL)")}function Ks(s,e){let t=e.createdAtEpoch??Date.now(),r=s.prepare(`
    INSERT OR IGNORE INTO deliverables (
      project, content_session_id, platform_source, agent_id, title, kind, source_path, bucket_path, bytes, sha256,
      declared, list_name, field, tool_use_id, occurred_at_epoch, created_at, created_at_epoch
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(e.project,e.contentSessionId,e.platformSource,e.agentId??null,e.title,e.kind,e.sourcePath,e.bucketPath,e.bytes,e.sha256,e.declared?1:0,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,new Date(t).toISOString(),t);if(r.changes>0){let o=Number(r.lastInsertRowid);return u.debug("DB","Deliverable recorded",{id:o,project:e.project,bucketPath:e.bucketPath}),{id:o,inserted:!0}}return e.declared&&s.prepare(`
      UPDATE deliverables SET declared = 1, title = ?, kind = ?, agent_id = ?,
        source_path = ?, list_name = ?, field = ?, tool_use_id = ?, occurred_at_epoch = ?
      WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ? AND declared = 0
    `).run(e.title,e.kind,e.agentId??null,e.sourcePath,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,e.platformSource,e.contentSessionId,e.bucketPath),{id:s.prepare("SELECT id FROM deliverables WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ?").get(e.platformSource,e.contentSessionId,e.bucketPath)?.id??0,inserted:!1}}function Vs(s,e){return!Number.isSafeInteger(e)||e<1?null:s.prepare("SELECT * FROM deliverables WHERE id = ?").get(e)??null}var _t=require("fs");var W=require("fs"),G=require("path"),Pe=require("os");var et={HEALTH_CHECK:3e3,API_REQUEST:3e4,SESSION_INIT_HOOK_CAP:15e3,SESSION_INIT_REQUEST:1e4,SESSION_INIT_REQUEST_MAX:14e3,HOOK_READINESS_WAIT:1e4,POST_SPAWN_WAIT:15e3,READINESS_WAIT:3e4,PORT_IN_USE_WAIT:3e3,POWERSHELL_COMMAND:1e4,WINDOWS_MULTIPLIER:1.5};function Eo(s=process.platform){return s==="win32"?8e3:5e3}function qs(s=process.platform){return et.SESSION_INIT_HOOK_CAP-Eo(s)}function Ys(s){return process.platform==="win32"?Math.round(s*et.WINDOWS_MULTIPLIER):s}var ar=require("util");var Bt={timeoutMs:6e5,maxOutputTokens:16e3};function Js(s){try{return new URL(s).hostname.toLowerCase()==="openrouter.ai"}catch{return!1}}var zs=require("crypto"),tt=require("fs"),Qs=require("os"),de=require("path");var uo=37700,lo=37877,po="37777",mo=77,Zs=37954;function er(){return process.env.CLAUDE_MEM_DATA_DIR||(0,de.join)((0,Qs.homedir)(),".claude-mem")}function tr(s){let e=(0,de.join)(K(s),"settings.json");if(!(0,tt.existsSync)(e))return null;try{let t=JSON.parse((0,tt.readFileSync)(e,"utf8").replace(/^\uFEFF/,"")),r=t.env;return r&&typeof r=="object"&&!Array.isArray(r)&&Object.keys(r).some(n=>n.startsWith("CLAUDE_MEM_"))?r:t}catch{return null}}function To(s){return String(tr(s)?.CLAUDE_MEM_WORKER_PORT??"").trim()===po}function So(s){let e=tr(s);return["CLAUDE_MEM_SERVER_URL","CLAUDE_MEM_SERVER_BETA_URL"].some(t=>{let r=e?.[t];if(typeof r!="string")return!1;try{return new URL(r).port===String(Zs)}catch{return!1}})}function sr(s=er(),e={}){let t=e.platform??process.platform,r=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;if(r!==null)return(r%100+100)%100;if(t==="win32"&&To(s))return mo;let n=K(s,t),o=t==="win32"?de.win32.resolve(n):(0,de.resolve)(n);return t==="win32"&&(o=o.toLowerCase()),(0,zs.createHash)("sha256").update(o,"utf8").digest().readUInt32BE(0)%100}function st(s,e){return uo+sr(s,e)}function rr(s){if(typeof s!="string"&&typeof s!="number")return null;let e=String(s).trim();if(!/^\d+$/.test(e))return null;let t=Number(e);return!Number.isInteger(t)||t<1||t>65535?null:t}function rt(s=er(),e={}){let t=e.platform??process.platform,r=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;return t==="win32"&&r===null&&So(s)?Zs:lo+sr(s,e)}var Ao="security_alert",go="sync-hub.black-pond-afbb.workers.dev",Ro="ziczmqtpmaxbornfghye.supabase.co",fo="https://sync.cmem.ai",No=new Set(["xiaomi/mimo-v2-flash:free","cohere/north-mini-code:free"]);function ke(s){return typeof s=="boolean"?String(s):s}var ho=new Set(["claude-haiku-4-5-20251001","claude-haiku-4-5"]),Oo=new Set(["claude-sonnet-4-5","claude-sonnet-4-6"]);function Io(s){let e=process.env.CLAUDE_MEM_ENV_FILE??(0,G.join)((0,G.dirname)(s),".env");try{return(0,W.existsSync)(e)?!!(0,ar.parseEnv)(be((0,W.readFileSync)(e,"utf-8"))).ANTHROPIC_BASE_URL:!1}catch{return!0}}function Lo(s,e){let t=s.CLAUDE_MEM_MODEL;if(typeof t!="string")return null;let r=t.trim(),n=ho.has(r)?"haiku":Oo.has(r)?"sonnet":null;return n===null?null:(typeof s.CLAUDE_MEM_CLAUDE_AUTH_METHOD=="string"?s.CLAUDE_MEM_CLAUDE_AUTH_METHOD.trim():"")!=="gateway"&&!Io(e)?n:null}function bo(s){let e=s.CLAUDE_MEM_OPENROUTER_MODEL;if(typeof e!="string"||!No.has(e.trim()))return!1;let t=typeof s.CLAUDE_MEM_OPENROUTER_BASE_URL=="string"?s.CLAUDE_MEM_OPENROUTER_BASE_URL.trim():"";return t===""||Js(t)}var nr=18e4,or=[{key:"CLAUDE_MEM_LLM_TIMEOUT_MS",legacy:"30000",markerTag:"llm-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS",legacy:"30000",markerTag:"field-optimize-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_MEDIA_CAPTURE_ENABLED",legacy:"false",markerTag:"media-capture-default-on-v1",unit:"",applyOnlyWhenSaved:!0},{key:"CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS",legacy:"400000",markerTag:"observer-max-conversation-chars-v1",unit:" chars",applyOnlyWhenSaved:!1}];function Fe(s,e){return(0,G.join)((0,G.dirname)(s),`.${(0,G.basename)(s)}.${e}`)}function z(s,e){try{(0,W.writeFileSync)(Fe(s,e),new Date().toISOString(),{encoding:"utf-8",mode:384})}catch{}}var nt=new Set,Te="search-by-meaning-migrated-v1",xe="search-cosine-distance-migrated-v1",Wt=new Set;function ir(s,e=console.warn){Wt.has(s)||(Wt.add(s),e(`[SETTINGS] CLAUDE_MEM_CHROMA_MODE=remote is no longer supported; search by meaning is disabled (${s}). Set CLAUDE_MEM_SEARCH_BY_MEANING=true to use the local in-process index instead.`))}function Co(s){if(typeof s!="string")return null;let e=s.trim();if(e.length===0)return null;try{let t=new URL(e).hostname;if(t===go||t===Ro)return fo}catch{return null}return null}var Se=class{static DEFAULTS={CLAUDE_MEM_SKILLS_DISABLED:"",CLAUDE_MEM_HOOKS_MODULE_DISABLED:"false",CLAUDE_MEM_LAUNCHER:"auto",CLAUDE_MEM_MEMORY_SEARCH_HOOK_ENABLED:"true",CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED:"true",CLAUDE_MEM_MEMORY_WATCH_ROOTS:"",CLAUDE_MEM_MODEL:"haiku",CLAUDE_MEM_CONTEXT_OBSERVATIONS:"50",CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES:"false",CLAUDE_MEM_CONTEXT_PROJECTS:"current",CLAUDE_MEM_WORKER_PORT:String(st()),CLAUDE_MEM_WORKER_HOST:"127.0.0.1",CLAUDE_MEM_WORKER_URL:"",CLAUDE_MEM_WORKER_INGEST_TOKEN:"",CLAUDE_MEM_WORKER_INGEST_MAX_BYTES:"5242880",CLAUDE_MEM_HOOK_SPOOL_TRANSPORT:"auto",CLAUDE_MEM_ALLOWED_ORIGINS:"",CLAUDE_MEM_PUBLIC_URL:"",CLAUDE_MEM_API_TIMEOUT_MS:String(Ys(et.API_REQUEST)),CLAUDE_MEM_SESSION_INIT_TIMEOUT_MS:String(qs()),CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS:"250",CLAUDE_MEM_IDLE_EXIT_SEC:"0",CLAUDE_MEM_SKIP_TOOLS:"ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion",CLAUDE_MEM_SKIP_BASH_PATTERNS:"",CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT:"false",CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS:"false",CLAUDE_MEM_SKIP_AGENT_TYPES:"",CLAUDE_MEM_CAPTURE_ADVISOR_CALLS:"false",CLAUDE_MEM_DELIVERABLES_ENABLED:"true",CLAUDE_MEM_PROVIDER:"claude",CLAUDE_MEM_PROVIDER_BY_SOURCE:"",CLAUDE_MEM_OBSERVER_ENABLED:"true",CLAUDE_MEM_OBSERVER_ACCOUNT:"",CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:"true",CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS:"false",CLAUDE_MEM_MEDIA_INFERENCE_ENABLED:"false",CLAUDE_MEM_CODEX_MODEL:"",CLAUDE_MEM_CODEX_PATH:"codex",CLAUDE_MEM_CODEX_REASONING_EFFORT:"low",CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_SIZE:"8",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS:"32000",CLAUDE_MEM_CLAUDE_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_CLAUDE_AUTH_METHOD:"subscription",CLAUDE_MEM_GEMINI_API_KEY:"",CLAUDE_MEM_GEMINI_API_KEYS:"",CLAUDE_MEM_GEMINI_MODEL:"gemini-flash-latest",CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED:"true",CLAUDE_MEM_OPENROUTER_API_KEY:"",CLAUDE_MEM_OPENROUTER_API_KEYS:"",CLAUDE_MEM_OPENROUTER_MODEL:"meta/muse-ember-1.1:free",CLAUDE_MEM_OPENROUTER_BASE_URL:"",CLAUDE_MEM_OPENROUTER_TEMPERATURE:"",CLAUDE_MEM_OPENROUTER_SITE_URL:"",CLAUDE_MEM_OPENROUTER_APP_NAME:"claude-mem",CLAUDE_MEM_OPENROUTER_EXTRA_BODY:"",CLAUDE_MEM_OPENROUTER_REASONING_EFFORT:"",CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION:"false",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST:"false",CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING:"",CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY:"",CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_PROFILES:"",CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE:"",CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER:"claude",CLAUDE_MEM_QUOTA_FALLBACK_MODEL:"",CLAUDE_MEM_QUOTA_FALLBACK_AUTH_METHOD:"",CLAUDE_MEM_QUOTA_ALLOW_EXTRA_USAGE:"false",CLAUDE_MEM_QUOTA_THRESHOLD_FIVE_HOUR:"0.95",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_OPUS:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_SONNET:"0.92",CLAUDE_MEM_QUOTA_THRESHOLD_OVERAGE:"0.95",CLAUDE_MEM_DATA_DIR:(0,G.join)((0,Pe.homedir)(),".claude-mem"),CLAUDE_MEM_LOG_LEVEL:"INFO",CLAUDE_CODE_PATH:"",CLAUDE_MEM_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_MODE:"code",CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS:"false",CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS:"false",CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES:"",CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_CONTEXT_FULL_COUNT:"0",CLAUDE_MEM_CONTEXT_FULL_FIELD:"narrative",CLAUDE_MEM_CONTEXT_SESSION_COUNT:"10",CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY:"true",CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE:"false",CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY:"true",CLAUDE_MEM_REINFORCE_ALPHA:"0",CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT:"true",CLAUDE_MEM_WELCOME_HINT_ENABLED:"true",CLAUDE_MEM_WORK_STATE_ENABLED:"true",CLAUDE_MEM_WORK_STATE_BATCH_ENABLED:"false",CLAUDE_MEM_COMPACTION_NOTE_ENABLED:"false",CLAUDE_MEM_ENRICH_ALL_TOOLS:"false",CLAUDE_MEM_AUTO_CLEAR_ENABLED:"false",CLAUDE_MEM_AUTO_CLEAR_PERCENT:"40",CLAUDE_MEM_FILE_READ_GATE_ENABLED:"true",CLAUDE_MEM_LINE_ANCHORS_ENABLED:"false",CLAUDE_MEM_PI_TOOL_HINT_ENABLED:"false",CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED:"false",CLAUDE_MEM_FOLDER_USE_LOCAL_MD:"false",CLAUDE_MEM_TRANSCRIPTS_ENABLED:"true",CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH:(0,G.join)((0,Pe.homedir)(),".claude-mem","transcript-watch.json"),CLAUDE_MEM_CODEX_TRANSCRIPT_INGESTION:"false",CLAUDE_MEM_CODEX_SUBAGENT_INGESTION:"false",CLAUDE_MEM_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS:"100000",CLAUDE_MEM_OBSERVER_THINKING:"disabled",CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW:"",CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS:"4096",CLAUDE_MEM_OBSERVE_BARE_PROMPTS:"false",CLAUDE_MEM_HOOK_FAIL_LOUD_THRESHOLD:"3",CLAUDE_MEM_REDACT_ENABLED:"false",CLAUDE_MEM_REDACT_DISABLED_BUILTINS:"",CLAUDE_MEM_REDACT_CUSTOM_PATTERNS:"[]",CLAUDE_MEM_REDACT_LOG_MATCHES:"false",CLAUDE_MEM_REDACT_GENERIC_ENABLED:"false",CLAUDE_MEM_EXCLUDED_PROJECTS:"",CLAUDE_MEM_PROJECT_ENVIRONMENTS:"[]",CLAUDE_MEM_FOLDER_MD_EXCLUDE:"[]",CLAUDE_MEM_FOLDER_MD_SKELETON_DENYLIST:"[]",CLAUDE_MEM_SEMANTIC_INJECT:"false",CLAUDE_MEM_SEMANTIC_INJECT_LIMIT:"5",CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION:"0",CLAUDE_MEM_SEMANTIC_INJECT_FORMAT:"narrative",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES:"",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_RULES_INJECT_MODE:"file",CLAUDE_MEM_RULES_STATIC_MAX_CHARS:"",CLAUDE_MEM_TIER_ROUTING_ENABLED:"true",CLAUDE_MEM_TIER_SIMPLE_MODEL:"haiku",CLAUDE_MEM_TIER_SUMMARY_MODEL:"",CLAUDE_MEM_TIER_FAST_MODEL:"haiku",CLAUDE_MEM_TIER_SMART_MODEL:"sonnet",CLAUDE_MEM_SERVER_VECTOR_SEARCH:"auto",CLAUDE_MEM_EMBEDDING_BACKFILL_THREADS:"",CLAUDE_MEM_EMBEDDING_PROCESS_NICE:"10",CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:"1",CLAUDE_MEM_EMBEDDING_MAX_THREADS:"",CLAUDE_MEM_EMBEDDING_MODEL:"all-MiniLM-L6-v2",CLAUDE_MEM_SEARCH_RECENCY_DAYS:"90",CLAUDE_MEM_SEARCH_MAX_DISTANCE:"",CLAUDE_MEM_SEARCH_BY_MEANING:"true",CLAUDE_MEM_CLOUD_SYNC_TOKEN:"",CLAUDE_MEM_CLOUD_SYNC_USER_ID:"",CLAUDE_MEM_CLOUD_SYNC_HUB_URL:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME:(0,Pe.hostname)(),CLAUDE_MEM_CLOUD_SYNC_WS:"true",CLAUDE_MEM_CLOUD_SYNC_KEEP_PULLING:"false",CLAUDE_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE:"40",CLAUDE_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS:"90000",CLAUDE_MEM_TEAMBRAIN_URL:"",CLAUDE_MEM_TEAMBRAIN_TEAM_ID:"",CLAUDE_MEM_LLM_TIMEOUT_MS:String(nr),CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS:String(nr),CLAUDE_MEM_FIELD_CONDENSE_ENABLED:"true",CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS:"",CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS:"",CLAUDE_MEM_LLM_STREAM_IDLE_TIMEOUT_MS:"90000",CLAUDE_MEM_WORKER_HEARTBEAT_STALE_MS:"120000",CLAUDE_MEM_LOCAL_API_TOKEN:"",CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST:"",CLAUDE_MEM_PRO_TRIAL_EMAIL:"",CLAUDE_MEM_PRO_TRIAL_AT:"",CLAUDE_MEM_PRO_TRIAL_STATE:"",CLAUDE_MEM_PRO_TRIAL_ENDS_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_EMAIL:"",CLAUDE_MEM_ONLINE_SIGNUP_NOTE:"",CLAUDE_MEM_ONLINE_SIGNUP_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_SENT:"",CLAUDE_MEM_CLAUDE_AUTO_MEMORY_DISABLED:"",CLAUDE_MEM_PRO_PLAN:"",CLAUDE_MEM_PRO_FALLBACK_AT:"",CLAUDE_MEM_PRO_FALLBACK_MESSAGE:"",CLAUDE_MEM_PRO_FALLBACK_ACTION:"",CLAUDE_MEM_PRO_FALLBACK_URL:"",CLAUDE_MEM_PRO_MEMORY_KEY:"",CLAUDE_MEM_PRO_MEMORY_BASE_URL:"",CLAUDE_MEM_PRO_MEMORY_MODEL:"",CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH:"true",CLAUDE_MEM_WORK_VIEW_REFRESH_INTERVAL_MIN:"10",CLAUDE_MEM_WORK_VIEW_SHARED_STATE:"",CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER:"",CLAUDE_MEM_WORK_VIEW_COPY_MODEL:"",CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER:"",CLAUDE_MEM_DREX_API_KEY:"",CLAUDE_MEM_DREX_MODEL:"drex-latest",CLAUDE_MEM_DREX_BASE_URL:"",CLAUDE_MEM_WORK_VIEW_AGENT:"",CLAUDE_MEM_WORK_VIEW_CLAUDE_MODEL:"",CLAUDE_MEM_WORK_VIEW_CODEX_MODEL:"",CLAUDE_MEM_WORK_VIEW_GEMINI_MODEL:"",CLAUDE_MEM_WORK_VIEW_OPENCODE_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_TIMEOUT_MS:String(Bt.timeoutMs),CLAUDE_MEM_WORK_VIEW_MAX_OUTPUT_TOKENS:String(Bt.maxOutputTokens),CLAUDE_MEM_WORK_VIEW_REVIEW_BATCH:"8",CLAUDE_MEM_CORPUS_AGENT:"",CLAUDE_MEM_API_AGENT_EXTRA_BODY:"",CLAUDE_MEM_WORK_VIEW_TEXT_LANGUAGE:"",CLAUDE_MEM_BACKUP_ENABLED:"false",CLAUDE_MEM_BACKUP_INTERVAL_HOURS:"24",CLAUDE_MEM_BACKUP_RETAIN_COUNT:"7",CLAUDE_MEM_TELEGRAM_ENABLED:"true",CLAUDE_MEM_TELEGRAM_BOT_TOKEN:"",CLAUDE_MEM_TELEGRAM_CHAT_ID:"",CLAUDE_MEM_TELEGRAM_WRAPUPS_ENABLED:"true",CLAUDE_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED:"false",CLAUDE_MEM_TELEGRAM_WRAPUP_ROUTES:"{}",CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:"security_alert,sensitive",CLAUDE_MEM_TELEGRAM_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_ENABLED:"false",CLAUDE_MEM_GROK_BOT_AWARENESS_AGENT_IDS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_URL:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_SECRET:"",CLAUDE_MEM_NOTION_ENABLED:"false",CLAUDE_MEM_NOTION_TOKEN:"",CLAUDE_MEM_NOTION_DATABASE_ID:"",CLAUDE_MEM_NOTION_AUTO_CREATE_PROPERTIES:"true",CLAUDE_MEM_HINDSIGHT_ENABLED:"false",CLAUDE_MEM_HINDSIGHT_URL:"http://localhost:8888",CLAUDE_MEM_HINDSIGHT_API_KEY:"",CLAUDE_MEM_HINDSIGHT_BANK_ID:"claude-mem",CLAUDE_MEM_GBRAIN_ENABLED:"false",CLAUDE_MEM_GBRAIN_BIN:"gbrain",CLAUDE_MEM_GBRAIN_SLUG_PREFIX:"claude-mem",CLAUDE_MEM_GROK_BOT_INJECT_ENABLED:"true",CLAUDE_MEM_GROK_BOT_INJECT_AGENT_IDS:"*",CLAUDE_MEM_GROK_BOT_INJECT_TIER:"episode",CLAUDE_MEM_GROK_BOT_INJECT_WINDOW:"80",CLAUDE_MEM_GROK_BOT_INJECT_FALLBACK:"house",CLAUDE_MEM_GROK_BOT_INJECT_PLATFORM_SOURCE:"",CLAUDE_MEM_GROK_BOT_INJECT_PROJECTS_BY_AGENT:"",CLAUDE_MEM_GROK_BOT_INJECT_MAX_LINE_CHARS:"160",CLAUDE_MEM_GROK_BOT_INJECT_DEBOUNCE_MS:"1500",CLAUDE_MEM_GROK_BOT_INJECT_STANDING_LINE:"",CLAUDE_MEM_CCS_ALIGN_ENABLED:"true",CLAUDE_MEM_CCS_ALIGN_VIEWER_IDS:"ccs-align",CLAUDE_MEM_CCS_ALIGN_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_CCS_ALIGN_PATCH_SHADOWS:"false",CLAUDE_MEM_QUEUE_ENGINE:"sqlite",CLAUDE_MEM_REDIS_URL:"",CLAUDE_MEM_REDIS_HOST:"127.0.0.1",CLAUDE_MEM_REDIS_PORT:"6379",CLAUDE_MEM_REDIS_MODE:"external",CLAUDE_MEM_QUEUE_REDIS_PREFIX:`claude_mem_${process.env.CLAUDE_MEM_WORKER_PORT??String(st())}`,CLAUDE_MEM_AUTH_MODE:"api-key",CLAUDE_MEM_RUNTIME:"worker",CLAUDE_MEM_SERVER_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(rt())}`,CLAUDE_MEM_SERVER_API_KEY:"",CLAUDE_MEM_SERVER_PROJECT_ID:"",CLAUDE_MEM_SERVER_BETA_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(rt())}`,CLAUDE_MEM_SERVER_BETA_API_KEY:"",CLAUDE_MEM_SERVER_BETA_PROJECT_ID:"",CLAUDE_MEM_DEDUP_ENABLED:"false",CLAUDE_MEM_DEDUP_COSINE_THRESHOLD:"0.80",CLAUDE_MEM_DEDUP_IDF_VETO_DF:"10",CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS:"2",CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS:"10",CLAUDE_MEM_DEDUP_MAX_SCAN:"2000",CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS:"50000",CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED:"false",CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED:"false",CLAUDE_MEM_TOOL_USES_RETENTION_DAYS:"0",CLAUDE_MEM_LOG_RETENTION_DAYS:"30",CLAUDE_MEM_WORKER_AUTOSTART:"true",CLAUDE_MEM_AUTO_UPDATE:"true",CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL:"",CLAUDE_MEM_PROJECT_NAME_SOURCE:"path"};static getAllDefaults(){return{...this.DEFAULTS}}static defaultsForSettingsPath(e){let t={...this.DEFAULTS},r=(0,G.dirname)(e),n=String(rr(process.env.CLAUDE_MEM_WORKER_PORT)??st(r)),o=process.env.CLAUDE_MEM_SERVER_PORT??String(rt(r));return t.CLAUDE_MEM_WORKER_PORT=n,t.CLAUDE_MEM_QUEUE_REDIS_PREFIX=`claude_mem_${n}`,t.CLAUDE_MEM_SERVER_URL=`http://127.0.0.1:${o}`,t.CLAUDE_MEM_SERVER_BETA_URL=`http://127.0.0.1:${o}`,t}static get(e){let t=process.env[e]??this.DEFAULTS[e];return e==="CLAUDE_MEM_WORKER_HOST"?this.normalizeWorkerHost(t):e==="CLAUDE_MEM_DATA_DIR"?K(t):t}static normalizeWorkerHost(e){return e==="localhost"?"127.0.0.1":e}static finalizeSettings(e,t,r=console.warn){let n=t?this.applyEnvOverrides(e,r):e;n.CLAUDE_MEM_WORKER_HOST=this.normalizeWorkerHost(n.CLAUDE_MEM_WORKER_HOST);let o=n.CLAUDE_MEM_DATA_DIR?.trim();return o&&n.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH===this.DEFAULTS.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH&&(n.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH=(0,G.join)(K(o),"transcript-watch.json")),n}static getInt(e){let t=this.get(e);return parseInt(t,10)}static environmentOverride(e,t=console.warn){if(process.env[e]!==void 0)return process.env[e];if(e==="CLAUDE_MEM_EMBEDDING_PROCESS_NICE")return process.env.CLAUDE_MEM_CHROMA_PROCESS_NICE;if(e==="CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO")return process.env.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO;if(e==="CLAUDE_MEM_EMBEDDING_MAX_THREADS"){let n=process.env.CLAUDE_MEM_CHROMA_MAX_THREADS?.trim();return n&&n!=="0"?n:void 0}if(e!=="CLAUDE_MEM_SEARCH_BY_MEANING")return;if(process.env.CLAUDE_MEM_DISABLE_VECTOR_SEARCH?.trim().toLowerCase()==="true")return"false";if(process.env.CLAUDE_MEM_CHROMA_MODE?.trim().toLowerCase()==="remote")return ir("env",t),"false";let r=process.env.CLAUDE_MEM_CHROMA_ENABLED;return r==="true"||r==="false"?r:void 0}static resetRemoteChromaWarningsForTest(){Wt.clear()}static applyEnvOverrides(e,t=console.warn){let r={...e};for(let n of Object.keys(this.DEFAULTS)){let o=this.environmentOverride(n,t);o!==void 0&&(r[n]=o)}return r}static loadFromFile(e,t=!0,r={}){let n=r.warn??console.warn,o=i=>this.finalizeSettings(i,t,n);try{let i=this.defaultsForSettingsPath(e);if(!(0,W.existsSync)(e)){if(!r.readOnly)try{let l={...i};delete l.CLAUDE_MEM_SEARCH_BY_MEANING,B(e,l,{mode:384});for(let T of or)z(e,T.markerTag);z(e,Te),z(e,xe),n("[SETTINGS] Created settings file with defaults:",e)}catch(l){n("[SETTINGS] Failed to create settings file, using in-memory defaults:",e,l instanceof Error?l.message:String(l))}return o(i)}let a=(0,W.readFileSync)(e,"utf-8"),d=ht(a),_=_e(d),c=_!==d,E=ps(d),p=c&&Object.keys(E).some(l=>l!=="env");if(c&&!p&&!r.readOnly)try{B(e,_,{mode:384}),n("[SETTINGS] Migrated settings file from nested to flat schema:",e)}catch(l){n("[SETTINGS] Failed to auto-migrate settings file:",e,l instanceof Error?l.message:String(l))}if(_.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES===Ao&&(_={..._,CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:this.DEFAULTS.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES},!r.readOnly))try{B(e,p?{...E,env:_}:_,{mode:384}),n("[SETTINGS] Migrated Telegram trigger types off the legacy default:",e)}catch(l){n("[SETTINGS] Failed to migrate Telegram trigger types:",e,l instanceof Error?l.message:String(l))}let g=Lo(_,e);if(g!==null){let l=String(_.CLAUDE_MEM_MODEL).trim();if(_={..._,CLAUDE_MEM_MODEL:g},!r.readOnly)try{B(e,p?{...E,env:_}:_,{mode:384}),n(`[SETTINGS] Migrated Claude model off the pinned ${l} to ${g}:`,e)}catch(T){n("[SETTINGS] Failed to migrate the pinned Claude model:",e,T instanceof Error?T.message:String(T))}}if(bo(_)){let l=String(_.CLAUDE_MEM_OPENROUTER_MODEL).trim();if(_={..._,CLAUDE_MEM_OPENROUTER_MODEL:this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL},!r.readOnly)try{B(e,p?{...E,env:_}:_,{mode:384}),n(`[SETTINGS] Migrated OpenRouter model off the retired default ${l} to ${this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL}:`,e)}catch(T){n("[SETTINGS] Failed to migrate the retired OpenRouter model:",e,T instanceof Error?T.message:String(T))}}let N=Co(_.CLAUDE_MEM_CLOUD_SYNC_HUB_URL);if(N!==null&&(_={..._,CLAUDE_MEM_CLOUD_SYNC_HUB_URL:N},!r.readOnly))try{B(e,p?{...E,env:_}:_,{mode:384}),n("[SETTINGS] Migrated cloud sync hub URL to",N,"from a retired hub host:",e)}catch(l){n("[SETTINGS] Failed to migrate cloud sync hub URL:",e,l instanceof Error?l.message:String(l))}for(let l of or){if((0,W.existsSync)(Fe(e,l.markerTag)))continue;if(_[l.key]!==l.legacy){r.readOnly||z(e,l.markerTag);continue}if(r.readOnly&&l.applyOnlyWhenSaved)continue;let T=_;if(_={..._,[l.key]:this.DEFAULTS[l.key]},!r.readOnly)try{B(e,p?{...E,env:_}:_,{mode:384}),z(e,l.markerTag),n(`[SETTINGS] Migrated ${l.key} off the old ${l.legacy}${l.unit} default to ${this.DEFAULTS[l.key]}${l.unit}:`,e)}catch(y){l.applyOnlyWhenSaved&&(_=T);let k=`${l.key}\0${e}`;nt.has(k)||(nt.add(k),n(l.applyOnlyWhenSaved?`[SETTINGS] Failed to migrate ${l.key}; keeping the saved ${l.legacy} (reported once per process):`:`[SETTINGS] Failed to migrate ${l.key}; using the new default in memory (reported once per process):`,e,y instanceof Error?y.message:String(y)))}}let O=ke(_.CLAUDE_MEM_DISABLE_VECTOR_SEARCH),D=ke(_.CLAUDE_MEM_CHROMA_MODE),L=typeof O=="string"&&O.trim().toLowerCase()==="true",S=typeof D=="string"&&D.trim().toLowerCase()==="remote",M=ke(_.CLAUDE_MEM_CHROMA_ENABLED)==="false",m=_.CLAUDE_MEM_SEARCH_BY_MEANING!==void 0;!m&&S&&ir(e,n),_.CLAUDE_MEM_EMBEDDING_PROCESS_NICE===void 0&&_.CLAUDE_MEM_CHROMA_PROCESS_NICE!==void 0&&(_={..._,CLAUDE_MEM_EMBEDDING_PROCESS_NICE:_.CLAUDE_MEM_CHROMA_PROCESS_NICE}),_.CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO===void 0&&_.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO!==void 0&&(_={..._,CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:_.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO});let I=ke(_.CLAUDE_MEM_CHROMA_MAX_THREADS),f=typeof I=="number"&&Number.isFinite(I)?String(I):typeof I=="string"?I.trim():"";if(_.CLAUDE_MEM_EMBEDDING_MAX_THREADS===void 0&&f&&f!=="0"&&(_={..._,CLAUDE_MEM_EMBEDDING_MAX_THREADS:f}),!m&&(L||S)){if(_={..._,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!r.readOnly&&!(0,W.existsSync)(Fe(e,Te)))try{B(e,p?{...E,env:_}:_,{mode:384}),z(e,Te)}catch(l){n("[SETTINGS] Failed to save the keyword-only search setting:",e,l instanceof Error?l.message:String(l))}}else if(!(0,W.existsSync)(Fe(e,Te)))if(!m&&M){if(_={..._,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!r.readOnly)try{B(e,p?{...E,env:_}:_,{mode:384}),z(e,Te)}catch(l){n("[SETTINGS] Failed to save the keyword-only search setting:",e,l instanceof Error?l.message:String(l))}}else r.readOnly||z(e,Te);if(!(0,W.existsSync)(Fe(e,xe))){let l=_.CLAUDE_MEM_SEARCH_MAX_DISTANCE;if(typeof l=="number"||typeof l=="string"&&l.trim()!==""){if(_={..._,CLAUDE_MEM_SEARCH_MAX_DISTANCE:i.CLAUDE_MEM_SEARCH_MAX_DISTANCE},!r.readOnly)try{B(e,p?{...E,env:_}:_,{mode:384}),z(e,xe),n("[SETTINGS] Reset the Chroma CLAUDE_MEM_SEARCH_MAX_DISTANCE cutoff. Set it again using cosine distance:",e)}catch(y){let k=`${xe}\0${e}`;nt.has(k)||(nt.add(k),n("[SETTINGS] Could not save the cosine-distance migration. The old Chroma cutoff is disabled in memory:",e,y instanceof Error?y.message:String(y)))}}else r.readOnly||z(e,xe)}let A={...i};for(let l of Object.keys(i))_[l]!==void 0&&(A[l]=ke(_[l]));return o(A)}catch(i){n("[SETTINGS] Failed to load settings, using defaults:",e,i instanceof Error?i.message:String(i));let a=this.defaultsForSettingsPath(e);return o(a)}}};var Be=String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`,ne=`(?=${Be}{8})${Be}*[A-Za-z]${Be}*`,V=String.raw`(?:\\{0,3}["'])?`,x=String.raw`\s{0,8}`;function Gt(s){return new RegExp(`${s}${ne}`,"gi")}function _r(s){let e=s.replace(/\\.|[a-z]/g,t=>t.length===1?`[${t}${t.toUpperCase()}]`:t);return String.raw`(?:^|\/\/|@|[^\w.\/@%-])${e}`}function at(s){return`(?<=${s}${V}${x}[=:]${x}${V})`}var ot=String.raw`(?:token|secret|api_key)`,it=String.raw`\\{0,3}["']`,jt=String.raw`(?<!\\)"`,Do=String.raw`(?:^|[\s?&]|\\[nrt]|${jt})`,Mo=String.raw`(?:^|\n|\\n|${jt})[ \t]{0,8}(?:-[ \t]{1,8})?`,yo=String.raw`(?:${it})?[ \t]{0,8}(?:$|\r?\n|\\{1,3}[rn]|#|${jt})`,vo=new RegExp([`${at(String.raw`\b\w*_${ot}`)}${ne}`,`(?<=${it}${ot}${it}${x}:${x}${it})${ne}`,`(?<=${Do}${ot}=${V})${ne}(?!\\(|${Be})`,String.raw`(?<=--(?:[a-z0-9]+[-_])*(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${V})${ne}`,`(?<=${Mo}${ot}:[ \\t]{1,8}${V})${ne}(?=${yo})`].join("|"),"gi"),Uo=String.raw`(?:(?<=\\[nrt])|\b)`;function wo(s){let e=s.regex.source.replace(/(^|\||\(\?:)\\b/g,`$1${Uo}`);return{...s,regex:new RegExp(e,s.regex.flags)}}var ko=String.raw`[^\\\n\r"'\`<]`,xo=[{name:"cookie_header",regex:new RegExp(`(?<=(?:\\b(?:set-)?cookie)${V}${x}[=:]${x}(?:\\[${x})?${V})(?![ \\t])${ko}{4,}`,"gi")},{name:"url_credentials",regex:/(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'"<>]*:)(?![${<])[^\s\/@'"<>]+(?=@)/gi},{name:"aws_access_key",regex:/(?:AKIA|ASIA)[0-9A-Z]{16}/g},{name:"aws_secret_key",regex:new RegExp(`${at(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}`,"gi")},{name:"aws_session_token",regex:new RegExp(`${at(String.raw`\b(?:aws_session_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}`,"gi")},{name:"github_pat",regex:/\bgh[oprsu]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{82}\b/g},{name:"openai_key",regex:/\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"anthropic_key",regex:/\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"slack_token",regex:/\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)/g},{name:"jwt",regex:/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g},{name:"private_key_pem",regex:/-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g},{name:"stripe_key",regex:/\b(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}|whsec_[A-Za-z0-9]{32,})\b/g},{name:"google_api_key",regex:/\bAIza[0-9A-Za-z_-]{35}(?!\w)/g},{name:"google_oauth_token",regex:/\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?!\w)/g},{name:"gitlab_token",regex:/\bgl(?:pat|dt|rt)-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*(?!\w)/g},{name:"huggingface_token",regex:/\bhf_[A-Za-z0-9]{30,}\b/g},{name:"npm_token",regex:/\bnpm_[A-Za-z0-9]{36}\b/g},{name:"docker_pat",regex:/\bdckr_pat_[A-Za-z0-9_-]{27,}(?!\w)/g},{name:"linear_key",regex:/\blin_api_[A-Za-z0-9]{40}(?!\w)/g},{name:"notion_token",regex:/\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g},{name:"sendgrid_key",regex:/\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"digitalocean_token",regex:/\bdo[opr]_v1_[a-f0-9]{64}\b/g},{name:"shopify_token",regex:/\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/g},{name:"pypi_token",regex:/\bpypi-AgE[A-Za-z0-9_-]{50,}(?!\w)/g},{name:"databricks_token",regex:/\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g},{name:"vault_token",regex:/\b(?:hvs\.[\w-]{90,120}|hvb\.[\w-]{138,300})(?![\w-])/g},{name:"nvidia_nim_key",regex:/\bnvapi-[A-Za-z0-9_-]{32,}(?!\w)/g},{name:"runcrate_key",regex:/\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g},{name:"groq_key",regex:/\bgsk_[A-Za-z0-9]{52}(?!\w)/g},{name:"xai_key",regex:/\bxai-[A-Za-z0-9_]{80}(?!\w)/g},{name:"perplexity_key",regex:/\bpplx-[A-Za-z0-9]{48}(?!\w)/g},{name:"supabase_token",regex:/\bsbp_[a-f0-9]{40}(?!\w)/g},{name:"sentry_token",regex:/\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+\/]{20,}={0,2}_[A-Za-z0-9+\/]{43}(?![\w+\/]))/g},{name:"grafana_token",regex:/\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+\/]{32,400}={0,2}(?![\w+\/=]))/g},{name:"postman_key",regex:/\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g},{name:"pulumi_token",regex:/\bpul-[a-f0-9]{40}(?!\w)/g},{name:"doppler_token",regex:/\bdp\.pt\.[A-Za-z0-9]{43}(?!\w)/g},{name:"heroku_key",regex:/\bHRKU-AA[0-9A-Za-z_-]{58}(?![\w-])/g},{name:"atlassian_token",regex:/\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g},{name:"slack_webhook",regex:new RegExp(String.raw`(?<=${_r(String.raw`hooks\.slack\.com`)}\/(?:services|workflows|triggers)\/T[A-Z0-9]+\/[A-Z0-9]+\/(?:[0-9]+\/)?)[A-Za-z0-9]{20,}(?!\w)`,"g")},{name:"discord_webhook",regex:new RegExp(String.raw`(?<=${_r(String.raw`(?:(?:ptb|canary)\.)?discord(?:app)?\.com`)}\/api\/(?:v\d+\/)?webhooks\/[0-9]{17,20}\/)[A-Za-z0-9_-]{60,}(?![\w-])`,"g")},{name:"claude_mem_key",regex:/\bcmem_[A-Za-z0-9_-]{32,}|\bcm_pro_[A-Za-z0-9_-]{8,}/g}].map(wo),Fo=[{name:"generic_password",regex:Gt(at(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`))},{name:"generic_token",regex:vo},{name:"bearer_token",regex:Gt(`(?<=\\bAuthorization${V}${x}:${x}${V}Bearer${x})`)},{name:"basic_auth",regex:Gt(`(?<=\\bAuthorization${V}${x}:${x}${V}Basic${x})`)}],Po=1024*1024,$o="<redacted type='oversize'/>",dr=new Map,cr=new Set;function lr(s,e){cr.has(s)||(cr.add(s),e())}function Ho(s,e){let t=dr.get(e);if(t!==void 0)return t;let r=null;try{r=new RegExp(e,"g")}catch(n){lr(`invalid\0${e}`,()=>u.warn("REDACT",`custom pattern "${s}" is not a valid regex, so nothing is being redacted for it`,{name:s},n instanceof Error?n:new Error(String(n))))}return dr.set(e,r),r}function Ae(s,e){if(!e.enabled||s.length===0)return{redacted:s,counts:{},oversize:!1};if(s.length>Po)return u.warn("REDACT","field exceeds the 1M-char redaction cap; replaced by an oversize marker",void 0,{inputLength:s.length}),{redacted:$o,counts:{oversize:1},oversize:!0};let t=new Set(e.disabledBuiltinPatterns??[]),r={},n=s,o=[];for(let a of e.customPatterns??[]){if(!a.name||a.name.length===0){lr(`nameless\0${a.regex}`,()=>u.warn("REDACT","custom pattern has no name, so nothing is being redacted for it",void 0,{pattern:a}));continue}let d=Ho(a.name,a.regex);d&&o.push({name:a.name,regex:d})}let i=[...o,...xo,...e.genericEnabled?Fo:[]];for(let a of i)t.has(a.name)||(a.regex.lastIndex=0,n=n.replace(a.regex,()=>(r[a.name]=(r[a.name]??0)+1,`<redacted type='${a.name}'/>`)));return e.logMatches&&Object.keys(r).length>0&&u.debug("REDACT","patterns matched",void 0,{counts:r}),{redacted:n,counts:r,oversize:!1}}function Bo(s){let e=s;if(typeof s=="string"){if(s.trim()==="")return[];try{e=JSON.parse(s)}catch(t){return u.warn("REDACT","failed to parse CLAUDE_MEM_REDACT_CUSTOM_PATTERNS as JSON",void 0,t instanceof Error?t:new Error(String(t))),[]}}return Array.isArray(e)?e.filter(t=>t&&typeof t.name=="string"&&typeof t.regex=="string"):(u.warn("REDACT","CLAUDE_MEM_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring"),[])}function Wo(s){return{enabled:s.CLAUDE_MEM_REDACT_ENABLED==="true",disabledBuiltinPatterns:(s.CLAUDE_MEM_REDACT_DISABLED_BUILTINS??"").split(",").map(e=>e.trim()).filter(Boolean),customPatterns:Bo(s.CLAUDE_MEM_REDACT_CUSTOM_PATTERNS??"[]"),logMatches:s.CLAUDE_MEM_REDACT_LOG_MATCHES==="true",genericEnabled:s.CLAUDE_MEM_REDACT_GENERIC_ENABLED==="true"}}var $e=null,Er=0,Go=5e3,He=null,ur=!1,jo={enabled:!0,disabledBuiltinPatterns:[],customPatterns:[],logMatches:!1},Xo=/"CLAUDE_MEM_REDACT_ENABLED"\s*:\s*"true"/;function Ko(s){if(!(0,_t.existsSync)(s))return null;try{return(0,_t.readFileSync)(s,"utf-8")}catch{return""}}function Vo(s){if(s===null)return!1;try{let e=JSON.parse(be(s));return e===null||typeof e!="object"||Array.isArray(e)}catch{return!0}}function qo(s,e,t){return process.env.CLAUDE_MEM_REDACT_ENABLED==="false"||!(He?.enabled===!0||Xo.test(e))?t:(ur||(ur=!0,u.warn("REDACT","settings.json could not be read; secret redaction stays on until it is repaired",{settingsPath:s,using:He?.enabled?"the last configuration that loaded":"the built-in patterns"})),He?.enabled?He:jo)}function We(s=ze){let e=Date.now();if($e&&e-Er<Go)return $e;let t=Se.loadFromFile(s),r=Wo(t),n=r.enabled?null:Ko(s);return Vo(n)?$e=qo(s,n,r):($e=r,He=r),Er=e,$e}var Yo=/(?:password|passwd)$|\w_pwd$/i,Jo=/(?:^|_)(?:secret|token|api_key)$/i,zo=new RegExp(`^${Be}{8,}$`);function Qo(s,e,t){if(!t.genericEnabled)return null;let r=Yo.test(s)?"generic_password":Jo.test(s)?"generic_token":null;return!r||t.disabledBuiltinPatterns?.includes(r)||!zo.test(e)||!/[A-Za-z]/.test(e)?null:`<redacted type='${r}'/>`}var pr=/^(?:proxy-)?authorization$/i,Zo=new RegExp(`^(${x}Bearer${x})${ne}`,"i");function ei(s,e,t){if(!t.genericEnabled||t.disabledBuiltinPatterns?.includes("bearer_token")||!pr.test(s))return null;let r=Zo.exec(e);return r?`${r[1]}<redacted type='bearer_token'/>${e.slice(r[0].length)}`:null}var ti=new RegExp(`^(${x}Basic${x})${ne}`,"i");function si(s,e,t){if(!t.genericEnabled||t.disabledBuiltinPatterns?.includes("basic_auth")||!pr.test(s))return null;let r=ti.exec(e);return r?`${r[1]}<redacted type='basic_auth'/>${e.slice(r[0].length)}`:null}var ri=/^(?:aws_session_token|SessionToken)$/i,ni=/^[A-Za-z0-9/+=]{100,}$/;function oi(s,e,t){return t.disabledBuiltinPatterns?.includes("aws_session_token")||!ri.test(s)||!ni.test(e)?null:"<redacted type='aws_session_token'/>"}var ii=/^(?:aws_secret_access_key|SecretAccessKey)$/i,ai=/^[A-Za-z0-9/+=]{40}$/;function _i(s,e,t){return t.disabledBuiltinPatterns?.includes("aws_secret_key")||!ii.test(s)||!ai.test(e)?null:"<redacted type='aws_secret_key'/>"}var mr=/^(?:set-)?cookie$/i;function di(s,e,t){return t.disabledBuiltinPatterns?.includes("cookie_header")||!mr.test(s)||e.trim().length<4?null:"<redacted type='cookie_header'/>"}function Tr(s,e=We()){if(!e.enabled)return s;let t=(r,n)=>{if(typeof r=="string"){let o=n===void 0?null:di(n,r,e);if(o)return o;let i=Ae(r,e);return n===void 0||Object.keys(i.counts).length>0?i.redacted:oi(n,r,e)??_i(n,r,e)??ei(n,r,e)??si(n,r,e)??Qo(n,r,e)??i.redacted}return Array.isArray(r)?r.map(o=>t(o,n!==void 0&&mr.test(n)?n:void 0)):r!==null&&typeof r=="object"?Object.fromEntries(Object.entries(r).map(([o,i])=>[o,t(i,o)])):r};return t(s)}var ci=1024*1024,Xt="<redacted type='diagnostic_budget'/>";function Sr(s,e=We()){if(!e.enabled)return s;let t=5e4,r=(o,i=[])=>{if(!i.length)return Ae(o,e).redacted;for(let a of i){let d=Tr({[a]:o},e)[a];if(d!==o)return d}return o},n=(o,i,a=[])=>{if(i>32||--t<0)return Xt;if(typeof o=="string"){if(o.length>ci)return Ae(o,e).redacted;try{let d=JSON.parse(o);if(d!==null&&(typeof d=="object"||typeof d=="string")){let _=n(d,i+1,a),c=JSON.stringify(_);if(c!==JSON.stringify(d))return c}}catch{}return r(o,a)}if(Array.isArray(o))return o.length>t?Xt:o.map(d=>n(d,i+1,a));if(o&&typeof o=="object"){let d=Object.entries(o);return d.length>t?Xt:Object.fromEntries(d.map(([_,c])=>[r(_,a),n(c,i+1,[_,...a])]))}return o};return n(s,0)}var y_=Object.freeze({maxImagesPerEvent:4,maxSourceBytes:3145728,maxCanonicalBytes:3145728,maxEncodedCanonicalBytes:1048576,maxPixels:24e6,maxDimension:8192,conversionTimeoutSeconds:5,maxConcurrentConversions:1,maxDerivativeBytes:262144,maxDerivativeDimension:1536,maxInlineEncodedBytes:4194304,maxObservationRefs:32,maxLabelChars:64,maxManifestBytes:8192,maxProvenanceBytes:8192,maxSourceLocatorChars:4096,maxGatewayImageBytes:1048576,maxUploadBodyBytes:3211264,ownerQuotaBytes:26843545600});var gr=4096;var Ei=new Set(["set_title","set_prompt_session","remap_project"]),ui=/^(?:0|[1-9][0-9]*)$/,Rr=18446744073709551615n;function F(s){let e=Sr(s);throw u.debug("CLOUD_SYNC","Rejected invalid canonical content",{reason:e}),new Error(`canonical content: ${e}`)}function je(s,e={}){return typeof s!="string"||!ui.test(s)?F("decimal values must be unsigned base-10 strings without leading zeroes"):(BigInt(s)>Rr&&F("decimal value exceeds uint64"),e.positive&&s==="0"&&F("decimal value must be positive"),s)}function ct(s){let e=je(s);return BigInt(e)===Rr&&F("uint64 sequence overflow"),(BigInt(e)+1n).toString(10)}function li(s){(s===null||typeof s!="object"||Array.isArray(s))&&F("mutation must be an object");let e=s;if((typeof e.op!="string"||!Ei.has(e.op))&&F("unsupported mutation op"),e.op==="set_title"){let o=Ge(e,["fields","op","target"],"set_title"),i=dt(o.target,["content_session_id","memory_session_id","platform_source"],"set_title.target");i.memory_session_id===void 0&&i.content_session_id===void 0&&F("set_title target requires a session identifier");for(let d of["memory_session_id","content_session_id","platform_source"])i[d]!==void 0&&oe(i[d],d);let a=Ge(o.fields,["custom_title"],"set_title.fields");oe(a.custom_title,"custom_title");return}if(e.op==="set_prompt_session"){let o=Ge(e,["fields","op","target"],"set_prompt_session"),i=Ge(o.target,["origin_device_id","origin_local_id"],"set_prompt_session.target");pi(i.origin_device_id),je(i.origin_local_id);let a=dt(o.fields,["content_session_id","memory_session_id","platform_source","project"],"set_prompt_session.fields");oe(a.memory_session_id,"memory_session_id");for(let d of["content_session_id","platform_source","project"])a[d]!==void 0&&oe(a[d],d);return}let t=Ge(e,["fields","op","where"],"remap_project"),r=dt(t.where,["memory_session_id","merged_into_project_is_null","project"],"remap_project.where");r.project!==void 0&&oe(r.project,"project"),r.memory_session_id!==void 0&&oe(r.memory_session_id,"memory_session_id"),r.merged_into_project_is_null!==void 0&&r.merged_into_project_is_null!==!0&&F("merged_into_project_is_null may only be true"),Object.keys(r).length===0&&F("remap_project where is empty");let n=dt(t.fields,["merged_into_project","project"],"remap_project.fields");n.project!==void 0&&oe(n.project,"project"),n.merged_into_project!==void 0&&oe(n.merged_into_project,"merged_into_project"),Object.keys(n).length===0&&F("remap_project fields are empty")}function Kt(s){li(s)}function pi(s){return typeof s!="string"||s.length===0||Buffer.byteLength(s,"utf8")>128?F(`origin_device_id must be a non-empty string of at most ${128} UTF-8 bytes`):s}function oe(s,e){return typeof s!="string"||s.length===0||s.trim().length===0||Buffer.byteLength(s,"utf8")>gr?F(`${e} must be a non-blank string of at most ${gr} UTF-8 bytes`):s}function Ge(s,e,t){if(s===null||typeof s!="object"||Array.isArray(s))return F(`${t} must be an object`);let r=s,n=Object.keys(r).sort(),o=[...e].sort();return(n.length!==o.length||n.some((i,a)=>i!==o[a]))&&F(`${t} must contain exactly: ${o.join(", ")}`),r}function dt(s,e,t){if(s===null||typeof s!="object"||Array.isArray(s))return F(`${t} must be an object`);let r=s,n=new Set(e),o=Object.keys(r).find(i=>!n.has(i));return o&&F(`${t} contains unknown field ${o}`),r}var fr=s=>typeof s=="string"&&/^__my_work_v\d+:/.test(s),Vt=s=>`(COALESCE(${s}, '') GLOB '__my_work_v[0-9]*:*'
  AND substr(${s}, 12, instr(substr(${s}, 12), ':') - 1) NOT GLOB '*[^0-9]*')`;function Nr(s,e){let t=o=>o.replace(/[A-Z]/g,i=>i.toLowerCase()),r=new Set(e.map(t)),n=e.at(-1);return s.map(o=>n&&r.has(t(o.project))?{...o,scope_project:n}:o)}function hr(s){s.run(`
    CREATE TABLE IF NOT EXISTS work_state_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      list_name TEXT NOT NULL,
      fields TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `),s.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_project ON work_state_entries(project COLLATE NOCASE, list_name, id)"),Ti(s)}function Ti(s){let e=new Set(s.query("PRAGMA table_info(work_state_entries)").all().map(t=>t.name));e.has("synced_at")||s.run("ALTER TABLE work_state_entries ADD COLUMN synced_at INTEGER"),e.has("origin_device_id")||s.run("ALTER TABLE work_state_entries ADD COLUMN origin_device_id TEXT"),e.has("origin_local_id")||s.run("ALTER TABLE work_state_entries ADD COLUMN origin_local_id TEXT"),e.has("sync_rev")||s.run("ALTER TABLE work_state_entries ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'"),s.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_unsynced ON work_state_entries(id) WHERE synced_at IS NULL"),s.run(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_work_state_entries_origin
    ON work_state_entries(origin_device_id, origin_local_id)
    WHERE origin_device_id IS NOT NULL
  `)}function Or(s,e){let t=e.createdAtEpoch??Date.now(),r=s.prepare(`
    INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?)
  `).run(e.project,e.listName,JSON.stringify(e.fields),new Date(t).toISOString(),t),n=Number(r.lastInsertRowid);return u.debug("DB","Work state entry appended",{id:n,project:e.project,listName:e.listName}),n}function Ir(s,e,t,r=""){if(e.length===0||fr(t))return[];let n=e.map(()=>"?").join(", "),o=t===void 0?"":" AND list_name = ?",i=s.prepare(`
    SELECT id, project, list_name, fields, created_at_epoch
    FROM work_state_entries
    WHERE project COLLATE NOCASE IN (${n})${o}
      AND NOT (
        list_name GLOB '__my_work_v[0-9]*:*'
        AND substr(list_name, 12, instr(substr(list_name, 12), ':') - 1) NOT GLOB '*[^0-9]*'
      )
    ORDER BY created_at_epoch, COALESCE(origin_device_id, ?), COALESCE(CAST(origin_local_id AS INTEGER), id)
  `);try{return i.all(...e,...t===void 0?[]:[t],r).map(d=>({...d,fields:JSON.parse(d.fields)}))}finally{i.finalize()}}var yr=require("crypto");function Et(s){let e=(s??"").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s]/gu," ").replace(/\s+/g," ").trim();return/[\p{L}\p{N}]/u.test(e)?e:""}function ut(s,e){let t=Et(s);if(!t||t!==Et(e))return!1;let r=n=>((n??"").normalize("NFC").toLowerCase().trim().replace(/^__([\s\S]*\s[\s\S]*)__$/u,"$1").match(/!==?|[\p{L}\p{N}\p{M}._/\\:@#=<>+~-]+/gu)??[]).map(o=>/^(?:\.+)$|[/\\]\.+$/u.test(o)?o:o.replace(/\.+$/u,"")).filter(o=>/^(?:\.+|[<>=]+|!==?)$/u.test(o)||/[/\\]/.test(o)||/[\p{L}\p{N}]/u.test(o)&&(/[._@#=<>+~]/.test(o)||/[\p{L}\p{N}\p{M}]:+[\p{L}\p{N}\p{M}]/u.test(o)||/^[a-z]:$/u.test(o)));return JSON.stringify(r(s))===JSON.stringify(r(e))}function ee(s){return(s??"").toLowerCase().trim().split(/\s+/).filter(Boolean)}var Lr=!1;function te(s,...e){return typeof s.iterate=="function"?s.iterate(...e):(Lr||(Lr=!0,u.warn("DB","bun:sqlite lacks Statement.iterate(); falling back to .all()",{bunVersion:typeof Bun<"u"?Bun.version:"unknown",requiredBunVersion:">=1.1.31",impact:"rows are materialized in memory; upgrade Bun to restore streaming"})),s.all(...e))}function Xe(s){return s<1e12?s*1e3:s}function qt(s,e){return Math.log(1+e/(s+.5))}function br(s,e){return t=>qt(s(t),e)}function Cr(s,e){let t=new Map;for(let r of new Set(s))t.set(r,e(r));return t}function Dr(s,e,t){let r=Cr(s,t),n=Cr(e,t),o=0,i=0,a=0;for(let[d,_]of r){i+=_*_;let c=n.get(d);c!==void 0&&(o+=_*c)}for(let[,d]of n)a+=d*d;return i===0||a===0?0:o/Math.sqrt(i*a)}function Mr(s,e,t,r){let n=new Set(s),o=new Set(e);for(let i of n)if(!o.has(i)&&t(i)>r)return!0;for(let i of o)if(!n.has(i)&&t(i)>r)return!0;return!1}function Yt(s,e,t,r){if(ut(s,e))return{tier:"exact",method:"exact",score:1};let n=ee(s),o=ee(e),i=r.minSharedTokens??2,a=new Set(o),d=0;for(let c of new Set(n))a.has(c)&&d++;if(d<i)return{tier:"none",method:"none",score:0};let _=Dr(n,o,t);return _>=r.cosineThreshold&&!Mr(n,o,t,r.vetoThetaIdf)?{tier:"candidate",method:"idf_cosine",score:_}:{tier:"none",method:"none",score:_}}function ge(s,e){return!!s&&!!e}function Ke(s,e,t,r=!1){let n=Et(t);if(n==="")return null;let o=h(e),i=r?"subagent":"main";return(0,yr.createHash)("sha256").update(`${s}\0${o}\0${i}\0${n}`).digest("hex").slice(0,32)}function vr(s,e,t,r){if(t===null)return null;let n=s.prepare(`SELECT id, title, occurrence_count, created_at_epoch FROM observations WHERE project = ? AND title_norm_key = ? ORDER BY ${J("created_at_epoch")} ASC, id ASC`);try{for(let o of te(n,e,t)){let i=o;if(ut(r,i.title))return{id:i.id,occurrence_count:i.occurrence_count,created_at_epoch:i.created_at_epoch}}return null}finally{n.finalize()}}function Ur(s,e,t){let r=[...new Set(ee(t))],n=s.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, 1) ON CONFLICT(project, token) DO UPDATE SET df = df + 1");for(let o of r)n.run(e,o);s.prepare("INSERT INTO dedup_meta (project, doc_count) VALUES (?, 1) ON CONFLICT(project) DO UPDATE SET doc_count = doc_count + 1").run(e)}function wr(s,e){return qt(s+1,e)}function kr(s,e){return s.prepare("SELECT doc_count FROM dedup_meta WHERE project = ?").get(e)?.doc_count??0}function xr(s,e,t){let r=kr(s,e),n=t===void 0?s.prepare("SELECT token, df FROM token_df WHERE project = ?").all(e):s.prepare("SELECT token, df FROM token_df WHERE project = ? AND token IN (SELECT value FROM json_each(?))").all(e,JSON.stringify([...new Set(t)])),o=new Map(n.map(i=>[i.token,i.df]));return{idfFn:br(i=>o.get(i)??0,r),docCount:r}}function Fr(s){return s.prepare("INSERT OR IGNORE INTO observation_dedup_candidates (observation_id, duplicate_of_id, project, method, score, status, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")}function Pr(s,e,t){return kr(s,e)>=t}function Si(s,e,t=Number.POSITIVE_INFINITY){return s.transaction(()=>{let r=s.prepare("SELECT COUNT(*) c FROM observations WHERE project = ?").get(e).c;if(r>t)return u.warn("DEDUP",`Skipping dedup backfill for project ${e}: ${r} rows exceeds cap ${t} (CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS)`),0;let n=s.prepare("SELECT o.id, o.title, o.agent_id, o.agent_type, s.platform_source FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.project = ?").all(e),o=s.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?"),i=s.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, ?)"),a=new Map;for(let d of n){o.run(Ke(e,d.platform_source,d.title,ge(d.agent_id,d.agent_type)),d.id);for(let _ of new Set(ee(d.title)))a.set(_,(a.get(_)??0)+1)}s.prepare("DELETE FROM token_df WHERE project = ?").run(e);for(let[d,_]of a)i.run(e,d,_);return s.prepare("INSERT INTO dedup_meta (project, doc_count, last_rebuild_doc_count, deleted_since_rebuild) VALUES (?, ?, ?, 0) ON CONFLICT(project) DO UPDATE SET doc_count = excluded.doc_count, last_rebuild_doc_count = excluded.last_rebuild_doc_count, deleted_since_rebuild = 0").run(e,n.length,n.length),n.length}).immediate()}function Ai(s,e,t){let r=Math.trunc(t.maxBackfillRows),n=Number.isSafeInteger(r)&&r<Number.MAX_SAFE_INTEGER?Math.max(0,r)+1:-1,o=s.prepare("SELECT id, title FROM observations WHERE project = ? AND title IS NOT NULL ORDER BY id ASC LIMIT ?").all(e,n);if(o.length<2)return 0;if(o.length>t.maxBackfillRows)return u.warn("DEDUP",`Skipping dedup sweep for project ${e}: more than ${t.maxBackfillRows} rows`),0;let{idfFn:i,docCount:a}=xr(s,e),d={cosineThreshold:t.cosineThreshold,vetoThetaIdf:wr(t.idfVetoDf,a),minSharedTokens:t.minSharedTokens},_=o.map(S=>new Set(ee(S.title))),c=new Map;for(let S of _)for(let M of S)c.set(M,(c.get(M)??0)+1);let E=Math.max(2,Math.ceil(Math.sqrt(o.length))*4),p=new Map;_.forEach((S,M)=>{for(let m of S){let I=c.get(m);if(I<2||I>E)continue;let f=p.get(m);f||(f=[],p.set(m,f)),f.push(M)}});let g=Fr(s),N=new Date().toISOString(),O=Date.now(),D=0,L=new Map;for(let S=0;S<o.length;S++){L.clear();for(let M of _[S]){let m=p.get(M);if(m)for(let I of m)I>S&&L.set(I,(L.get(I)??0)+1)}for(let[M,m]of L){if(m<t.minSharedTokens)continue;let I=Yt(o[S].title,o[M].title,i,d);I.tier==="candidate"&&(D+=g.run(o[M].id,o[S].id,e,I.method,I.score,"pending",N,O).changes)}}return D}function $r(s,e){return s.prepare("SELECT DISTINCT project FROM observations").all().map(r=>r.project).map(r=>{let n=Si(s,r,e.maxBackfillRows),o=Ai(s,r,e);return{project:r,docs:n,candidates:o}})}function Hr(s,e,t,r,n){if(!r)return 0;let o=L=>s.prepare(`SELECT id, title, created_at_epoch FROM observations WHERE project = ? AND id != ? AND title IS NOT NULL AND created_at_epoch ${L} ${Ue} ORDER BY created_at_epoch DESC, id DESC LIMIT ?`).all(e,t,n.maxScan),i=o(">="),a=o("<"),d=[...i,...a].sort((L,S)=>Xe(S.created_at_epoch)-Xe(L.created_at_epoch)||S.id-L.id).slice(0,n.maxScan);if(d.length===0)return 0;let _=new Set(ee(r));for(let L of d)for(let S of ee(L.title))_.add(S);let{idfFn:c,docCount:E}=xr(s,e,_),p={cosineThreshold:n.cosineThreshold,vetoThetaIdf:wr(n.idfVetoDf,E),minSharedTokens:n.minSharedTokens};d.length===n.maxScan&&u.debug("DEDUP",`Tier-1 scan hit MAX_SCAN=${n.maxScan} for project ${e}; older rows covered by dedup-scan`);let g=Fr(s),N=new Date().toISOString(),O=Date.now(),D=0;for(let L of d){let S=Yt(r,L.title,c,p);S.tier==="candidate"&&(D+=g.run(t,L.id,e,S.method,S.score,"pending",N,O).changes)}return D}var lt=["private","claude-mem-context","system_instruction","system-instruction","persisted-output","system-reminder"],gi=new Set(lt),Br=/<([A-Za-z_][A-Za-z0-9_-]*)/y,Wr=/<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y;function Ri(s){let e=Object.fromEntries(lt.map(c=>[c,0]));if(!s.includes("<"))return{text:s,counts:e,total:0};let t=s.length,r=-1,n=new Map,o=[],i=0,a=0;for(;a<t;){if(s.charCodeAt(a)!==60){a+=1;continue}Wr.lastIndex=a;let c=Wr.exec(s);if(c){let p=c[1],g=n.get(p),N=g&&g.head<g.items.length?g.items[g.head]:void 0;N&&a>=N.attrEnd&&(g.head+=1,o.push([N.start,a+c[0].length]),e[p]+=1,i+=1),a+=c[0].length;continue}Br.lastIndex=a;let E=Br.exec(s);if(E&&gi.has(E[1])){let p=E[1],g=a+E[0].length;if(g>r){let D=s.indexOf(">",g);r=D===-1?t:D}let N={start:a,attrEnd:r},O=n.get(p);O?O.items.push(N):n.set(p,{items:[N],head:0}),a=g;continue}a+=1}o.sort((c,E)=>c[0]-E[0]);let d="",_=0;for(let[c,E]of o)c>_&&(d+=s.slice(_,c)),E>_&&(_=E);return d+=s.slice(_),{text:d,counts:e,total:i}}var Gr=100;function fi(s){return Ni(s,Ri(s))}function Ni(s,{text:e,counts:t,total:r}){return r>Gr&&u.warn("SYSTEM","tag count exceeds limit",void 0,{tagCount:r,maxAllowed:Gr,contentLength:s.length}),{stripped:Ae(e.trim(),We()).redacted,counts:t}}function Re(s){return fi(s).stripped}var hi=["task-notification"],Nd=new RegExp(`^\\s*<(${hi.join("|")})\\b[^>]*>(?:(?!<\\1\\b|</\\1\\b)[\\s\\S])*</\\1>\\s*$`),hd=256*1024;function jr(s,e,t){let r=Math.min(s.length,Math.max(0,Math.floor(e))),n=Math.max(r,s.length-Math.max(0,Math.floor(t))),o=i=>{let a=s.charCodeAt(i-1),d=s.charCodeAt(i);return a>=55296&&a<=56319&&d>=56320&&d<=57343};return o(r)&&r--,o(n)&&n++,{head:s.slice(0,r),tail:s.slice(n)}}var ce=4e3,Ve="[media prompt]",Xr="";function Ee(s){let e=Re(s).trim();return e.length<=ce?e:(u.debug("DB","Truncated stored prompt text to the configured cap",{originalLength:e.length,storedLength:ce}),`${jr(e,ce-1,0).head}\u2026`)}function Kr(s){return s.length>=ce-1&&s.endsWith("\u2026")}function Vr(s,e,t,r,n){let o=Date.now()-r,i=n!==void 0?"up.session_db_id = ?":"up.content_session_id = ?",a=n??e;return s.prepare(`
    SELECT
      up.*,
      s.memory_session_id,
      s.project,
      COALESCE(s.platform_source, '${R}') as platform_source
    FROM user_prompts up
    JOIN sdk_sessions s ON up.session_db_id = s.id
    WHERE ${i}
      AND up.prompt_text = ?
      AND up.created_at_epoch >= ?
    ORDER BY up.created_at_epoch DESC
    LIMIT 1
  `).get(a,t,o)??void 0}function qr(s,e){let t=s.prepare(`
    SELECT up.prompt_number AS promptNumber, up.prompt_text AS text, up.submitted_by_agent_id AS agentId
    FROM user_prompts up
    WHERE up.session_db_id = ?
      AND (up.submitted_by_agent_id IS NULL OR up.submitted_by_agent_id = '${Xr}')
      AND ${we}
    ORDER BY up.prompt_number ASC, up.created_at_epoch ASC, up.id ASC
  `).all(e),r=t.flatMap((n,o)=>n.agentId===null?[]:[{promptNumber:n.promptNumber,text:n.text,isFirstOfSession:o===0,isStoredCopyCut:Kr(n.text)}]);return{prompts:r,unattributedPromptCount:t.length-r.length}}var Yr=120,Oi=new RegExp(`<(?:${lt.join("|")})(?=[\\s>/])`,"i");function Ii(s){let e=Re(s.length>ce?s.slice(0,ce):s),t=e.search(Oi);return t<0?e:e.slice(0,t)}function Jr(s){if(!s)return null;let e=Ii(s).trim();if(!e||e===Ve)return null;let t=Array.from(e);return t.length<=Yr?e:`${t.slice(0,Yr-1).join("").trimEnd()}\u2026`}var Li=require("bun:sqlite");var zr=5e3,bi=4194304,Ne=80;function Qr(s){let e=s.prepare("PRAGMA user_version");try{return e.get().user_version}finally{e.finalize()}}var pt=class extends Error{reason="schema_newer_than_binary";constructor(e){super(e),this.name="SchemaNewerThanBinaryError"}};function mt(s,e){s.run(`PRAGMA busy_timeout = ${zr}`);let t=Qr(s);if(!(t<=e))throw new pt(`SQLite database has schema v${t}; this claude-mem knows up to schema v${e}. Upgrade claude-mem before opening this database.`)}function Tt(s,e){mt(s,e),Qr(s)<e&&s.run(`PRAGMA user_version = ${e}`)}function Zr(s,e){s.transaction(()=>Tt(s,e)).immediate()}function Ci(s){let e=s.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    LIMIT 1
  `);try{return e.get()!=null}finally{e.finalize()}}function fe(s,e,t){try{s.run(e)}catch(r){let n=r instanceof Error?r:new Error(String(r));throw u.warn("DB",`Failed to apply SQLite pragma ${t}`,{sql:e},n),r}}function Jt(s,e={}){let{enableWal:t=!0,enableIncrementalAutoVacuum:r=!0}=e;fe(s,`PRAGMA busy_timeout = ${zr}`,"busy_timeout"),fe(s,"PRAGMA foreign_keys = ON","foreign_keys"),fe(s,"PRAGMA synchronous = NORMAL","synchronous"),fe(s,`PRAGMA journal_size_limit = ${bi}`,"journal_size_limit"),r&&!Ci(s)&&fe(s,"PRAGMA auto_vacuum = INCREMENTAL","auto_vacuum"),t&&fe(s,"PRAGMA journal_mode = WAL","journal_mode")}var Hd=Date.UTC(2027,0,1);var Di=80;function en(s,e){return s.query("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?").get("table",e)!==null}function sn(s,e){s.transaction(()=>{en(s,"observer_usage_tracking")||(s.run(`CREATE TABLE IF NOT EXISTS observer_model_calls (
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
      )`),s.run("CREATE INDEX IF NOT EXISTS idx_observer_model_calls_ended_at ON observer_model_calls(ended_at_epoch)"),en(s,"observer_usage_legacy_daily")||vi(s,e),s.run(`CREATE TABLE observer_usage_tracking (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        tracked_since_epoch INTEGER NOT NULL
      )`),s.query("INSERT INTO observer_usage_tracking (id, tracked_since_epoch) VALUES (1, ?)").run(e)),s.query("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Di,new Date(e).toISOString())}).immediate()}var tn=864e5,Mi=1e12;function yi(s,e){return(Math.floor(s/tn)-(e-1))*tn}function vi(s,e){s.run(`CREATE TABLE observer_usage_legacy_daily (
    day_utc TEXT NOT NULL,
    model TEXT NOT NULL,
    discovery_tokens INTEGER NOT NULL,
    PRIMARY KEY (day_utc, model)
  ) WITHOUT ROWID`);let t=yi(e,30);s.query(`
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
  `).run({$start:t,$cutover:e,$millis:Mi})}function zt(s){let e=`a.id IN (${s.candidateAttachmentIdsSql})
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
      WHERE id IN (SELECT a.id FROM media_attachments a WHERE ${e})`]}var St="SELECT event_key FROM media_events WHERE session_db_id=OLD.id",Ui=zt({candidateAttachmentIdsSql:"SELECT attachment_id FROM observation_media_links WHERE observation_id=OLD.id",eventRefsBeingRemovedSql:"0",observationLinksBeingRemovedSql:"l.observation_id=OLD.id"}),wi=zt({candidateAttachmentIdsSql:`SELECT attachment_id FROM media_event_refs WHERE event_key IN (${St})`,eventRefsBeingRemovedSql:`r.event_key IN (${St})`,observationLinksBeingRemovedSql:"0"}),Yd=zt({candidateAttachmentIdsSql:"SELECT attachment_id FROM media_event_refs WHERE event_key=$eventKey",eventRefsBeingRemovedSql:"r.event_key=$eventKey",observationLinksBeingRemovedSql:"0"});function rn(s){s.transaction(()=>{s.exec(`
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
    `),qe(s,"media_attachments","origin","TEXT NOT NULL DEFAULT 'native'"),qe(s,"media_attachments","upload_attempts","INTEGER NOT NULL DEFAULT 0"),qe(s,"media_attachments","upload_retry_at","INTEGER NOT NULL DEFAULT 0"),qe(s,"media_attachments","upload_error","TEXT"),s.exec("CREATE INDEX IF NOT EXISTS idx_media_attachments_upload ON media_attachments(upload_state, upload_retry_at)"),qe(s,"media_events","carry_prompt_number","INTEGER"),s.exec(`CREATE INDEX IF NOT EXISTS idx_media_events_carry ON media_events(session_db_id, carry_prompt_number)
      WHERE carry_prompt_number IS NOT NULL`),s.exec(`
      -- Recreated every startup so an older trigger definition never lingers.
      DROP TRIGGER IF EXISTS media_observation_delete;
      CREATE TRIGGER media_observation_delete AFTER DELETE ON observations BEGIN
        ${Ui.join(`;
        `)};
        DELETE FROM observation_media_links WHERE observation_id=OLD.id;
        DELETE FROM media_event_results WHERE observation_id=OLD.id;
      END;
      DROP TRIGGER IF EXISTS media_session_delete;
      CREATE TRIGGER media_session_delete BEFORE DELETE ON sdk_sessions BEGIN
        ${wi.join(`;
        `)};
        DELETE FROM media_event_refs WHERE event_key IN (${St});
        DELETE FROM media_event_results WHERE event_key IN (${St});
        UPDATE media_events SET state='deleted' WHERE session_db_id=OLD.id;
      END;
    `);let e=new Date().toISOString();s.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(69,e),s.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(70,e),s.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(71,e),s.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(72,e)})()}function qe(s,e,t,r){s.prepare(`PRAGMA table_info(${e})`).all().some(o=>o.name===t)||s.exec(`ALTER TABLE ${e} ADD COLUMN ${t} ${r}`)}var Qt="\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Myanmar}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF",nn=new RegExp(`[${Qt}]`,"u"),zd=new RegExp(`[${Qt}]+|[^\\s${Qt}]+`,"gu");var rc=1440*60*1e3;var At=s=>`(SELECT state = 'ready' OR ${s}.id <= cursor FROM tool_uses_search_schema WHERE id = 1)`,cc=`
CREATE TRIGGER tool_uses_fts_ai AFTER INSERT ON tool_uses WHEN ${At("new")} BEGIN
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response) VALUES(new.id, new.tool_input, new.tool_response);
END;
CREATE TRIGGER tool_uses_fts_ad AFTER DELETE ON tool_uses WHEN ${At("old")} BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    VALUES('delete', old.id, old.tool_input, old.tool_response);
END;
CREATE TRIGGER tool_uses_fts_au AFTER UPDATE OF id, tool_input, tool_response ON tool_uses
WHEN old.id IS NOT new.id OR old.tool_input IS NOT new.tool_input OR old.tool_response IS NOT new.tool_response BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    SELECT 'delete', old.id, old.tool_input, old.tool_response WHERE ${At("old")};
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response)
    SELECT new.id, new.tool_input, new.tool_response WHERE ${At("new")};
END;`;var Hi=require("bun:sqlite"),cn=require("node:crypto");var En=["title","subtitle","narrative","text"],un=["facts","concepts"],ln=["files_read","files_modified"],pn=["project","type"],mn=["request","investigated","learned","completed","next_steps","notes"];var mc=1024n*1024n;function _n(s){return`CASE WHEN json_valid(${s}) AND instr(${s}, char(0)) = 0 THEN
    CASE WHEN json_type(${s}) IN ('array', 'text') THEN coalesce((
      SELECT group_concat(value, ' ') FROM json_each(${s}) WHERE type = 'text'
    ), '') ELSE '' END
    ELSE ${s} END`}function Bi(s,e){let t=En.map(n=>`${s}.${n}`),r=un.map(n=>`${s}.${n}`);return e?[...t,...r.map(_n),...pn.map(n=>`${s}.${n}`),...ln.map(n=>_n(`${s}.${n}`))]:[...t,...r]}function Wi(s,e){let t=mn.map(r=>`${s}.${r}`);return e?[...t,`${s}.project`]:t}function dn(s,e,t){return{index:`${s}_substring_fts`,cursor:`${s}_substring_cursor`,bodyVersion:(0,cn.createHash)("sha256").update(JSON.stringify([Gi(t,"row"),e])).digest("hex"),triggers:[`${s}_substring_ai`,`${s}_substring_ad`,`${s}_substring_au`],indexedColumns:["id",...e],columns:t}}var Tc={observations:dn("observation",[...En,...un,...pn,...ln],Bi),session_summaries:dn("summary",[...mn,"project"],Wi)};function Gi(s,e){return s(e,!0).map(t=>`coalesce(${t}, '')`).join(" || ' ' || ")}var Sc=new RegExp("[ik]|(?=[^\\x00-\\x7f])\\p{Cased}","u");var Xi=require("bun:sqlite");var Zt=`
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
`,es=`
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
`;var Tn=`(SELECT id, rev,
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
      END AS candidate FROM sync_outbox))`,Ki=`(SELECT * FROM ${Tn} ORDER BY id LIMIT 1)`;var gt=s=>`CASE WHEN json_valid(o.body) THEN json_extract(o.body, '$.payload.${s}') END`,Vi={kind:"o.kind",localId:"o.origin_local_id",rev:"o.entity_rev",deleted:"o.deleted",project:gt("project"),memory:gt("memory_session_id"),content:gt("content_session_id"),merged:gt("merged_into_project")};var EE=Vt("list_name");function Sn(s){s.run(`CREATE TABLE IF NOT EXISTS sync_recovery_jobs (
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
    created_at_epoch INTEGER NOT NULL)`)}var An=`CASE WHEN json_valid(o.concepts) THEN CASE
    WHEN json_type(o.concepts) = 'array' THEN o.concepts
    WHEN json_type(o.concepts) = 'text' THEN json_array(json_extract(o.concepts, '$'))
    ELSE json_array(o.concepts) END ELSE json_array(o.concepts) END`;var he=["observation","summary","prompt"];var Ye={observation:["title","subtitle","narrative","text","facts"],summary:["request","investigated","learned","completed","next_steps","notes"],prompt:["prompt_text"]};function gn(s){return s.map(e=>e?.trim()).filter(Boolean).join(`
`)}function Ji(s){if(!s)return[];try{let e=JSON.parse(s);return Array.isArray(e)?e.filter(t=>typeof t=="string"):[typeof e=="string"?e:s]}catch{return[s]}}function Rn(s){return gn(Ye.observation.flatMap(e=>e==="facts"?Ji(s.facts):[s[e]]))}function fn(s){return gn(Ye.summary.map(e=>s[e]))}function Nn(s){return s.prompt_text?.trim()??""}var ts={observation:{table:"observations",render:Rn},summary:{table:"session_summaries",render:fn},prompt:{table:"user_prompts",render:Nn}},Oe=8,yE=1<<Oe;function hn(s){s.run(`
    CREATE TABLE IF NOT EXISTS search_vectors (
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${he.map(e=>`'${e}'`).join(", ")})),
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
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${he.map(e=>`'${e}'`).join(", ")})),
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
    `),!e){for(let r of he)s.run(`INSERT INTO search_index_pages SELECT ?, id >> ${Oe}, 0, 0
          FROM ${ts[r].table} GROUP BY id >> ${Oe}`,[r]);s.run(`INSERT OR IGNORE INTO search_index_pages SELECT doc_kind, doc_id >> ${Oe}, 0, 0
        FROM search_vectors GROUP BY doc_kind, doc_id >> ${Oe}`)}let t=(r,n,o)=>`
      INSERT INTO search_index_pages (kind, page, documents, vectors)
        VALUES (${r}, ${n} >> ${Oe}, ${o==="documents"?1:0}, ${o==="vectors"?1:0})
      ON CONFLICT (kind, page) DO UPDATE SET ${o} = ${o} + 1;
    `;for(let r of["INSERT","UPDATE","DELETE"]){let n=r==="UPDATE"?["OLD","NEW"]:[r==="INSERT"?"NEW":"OLD"];s.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_vectors_${r} AFTER ${r} ON search_vectors
        BEGIN ${n.map(o=>t(`${o}.doc_kind`,`${o}.doc_id`,"vectors")).join(" ")} END`),s.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_failures_${r} AFTER ${r} ON search_vector_failures
        BEGIN ${n.map(o=>t(`${o}.doc_kind`,`${o}.doc_id`,"vectors")).join(" ")} END`);for(let o of he){let{table:i}=ts[o],a=["id",...Ye[o]],d=r==="UPDATE"?` OF ${a.join(", ")} ON ${i} WHEN ${a.map(_=>`NEW.${_} IS NOT OLD.${_}`).join(" OR ")}`:` ON ${i}`;s.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_${o}_${r} AFTER ${r}${d}
          BEGIN ${n.map(_=>t(`'${o}'`,`${_}.id`,"documents")).join(" ")} END`)}}}).immediate();for(let e of he){let{table:t}=ts[e],r=["id",...Ye[e]],n=`DELETE FROM search_vectors WHERE doc_kind = '${e}' AND doc_id = OLD.id; DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id;`,o="UPDATE search_index_revisions SET documents = documents + 1 WHERE id = 1;",i=r.map(a=>`NEW.${a} IS NOT OLD.${a}`).join(" OR ");s.run(`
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
    `)}}var bn=5*6e4,On=`
  CREATE TABLE IF NOT EXISTS sync_entity_heads (
    entity_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_device_id TEXT NOT NULL,
    origin_local_id TEXT NOT NULL,
    entity_rev TEXT NOT NULL,
    operation_sha256 TEXT NOT NULL,
    deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
    updated_at_epoch INTEGER NOT NULL
  )`,In=`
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
  )`,Ln=`
  CREATE TABLE IF NOT EXISTS sync_launch_exclusions (
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_local_id TEXT NOT NULL,
    through_rev TEXT NOT NULL,
    PRIMARY KEY (kind, origin_local_id)
  )`,C=s=>typeof s=="object"&&s!==null?JSON.stringify(s):s??null;function Cn(s){let e=[],t=[],r=new Set,n=new Set;for(let o of s){for(let i of o.files_read??[])!i||r.has(i)||(r.add(i),e.push(i));for(let i of o.files_modified??[])!i||n.has(i)||(n.add(i),t.push(i))}return{files_read:e,files_edited:t}}var zi=200,Qi=1e3,ss=`char(${[9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279].join(", ")})`,Zi=56,ea=57;function ta(s){return`session_summaries ss ${s?"JOIN":"LEFT JOIN"} sdk_sessions s ON s.memory_session_id = ss.memory_session_id`}function rs(s){let e=Number(s);return Number.isSafeInteger(e)&&e>0?e:void 0}function ns(s){return typeof s.merged_into_project=="string"&&s.merged_into_project?[s.project,s.merged_into_project]:[s.project]}function is(s,e){return e<=0?[]:Array.from({length:e},(t,r)=>r===0?s:0)}var as=class{db;syncOpsEnabled;onSearchDocumentSaved;statementCache=new Map;localSyncDeviceId="";constructor(e=bt,t={}){this.syncOpsEnabled=t.syncOpsEnabled??!0,this.onSearchDocumentSaved=t.onSearchDocumentSaved,e instanceof os.Database?this.db=e:(e!==":memory:"&&De(U),this.db=new os.Database(e)),mt(this.db,Ne),Jt(this.db),Zr(this.db,Ne),this.initializeSchema(),this.ensureWorkerPortColumn(),this.ensurePromptTrackingColumns(),this.removeSessionSummariesUniqueConstraint(),this.addObservationHierarchicalFields(),this.makeObservationsTextNullable(),this.createUserPromptsTable(),this.ensureDiscoveryTokensColumn(),this.createPendingMessagesTable(),this.renameSessionIdColumns(),this.addFailedAtEpochColumn(),this.addOnUpdateCascadeToForeignKeys(),this.addObservationContentHashColumn(),this.addSessionCustomTitleColumn(),this.addSessionPlatformSourceColumn(),this.addObservationModelColumns(),this.ensureMergedIntoProjectColumns(),this.addObservationSubagentColumns(),this.addObservationsUniqueContentHashIndex(),this.addObservationsMetadataColumn(),this.dropDeadPendingMessagesColumns(),this.ensurePendingMessagesToolUseIdColumn(),this.dropWorkerPidColumn(),this.ensureSDKSessionsPlatformContentIdentity(),this.ensureUserPromptsSessionDbId(),this.ensurePendingMessagesSessionToolUniqueIndex(),this.ensureSyncedAtColumns(),this.ensureSyncOriginColumns(),this.ensureSyncOutbox(),this.ensureSyncEntityLedger(),this.ensureSyncRevisionTextAffinity(),this.initializeSyncHubLaunchBaseline(),this.normalizeConceptTags(),this.ensureSDKSessionsObservedColumns(),this.ensureToolUsesTable(),this.ensureCommittedToolUsesTable(),this.ensureDeletedSessionCutoffTriggers(),this.ensureTelegramWrapupsTable(),this.addDedupTables(),this.refreshUnicodeTitleNormKeys(),this.ensureReinforcementColumns(),this.ensureSessionCwdColumn(),this.dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(),this.ensureProjectNocaseIndexes(),this.ensureAdvisorCallsTable(),this.ensureSessionProjectKeySourceColumn(),this.requeuePromptsDeadLetteredForSize(),this.ensureWorkStateTable(),this.ensureDeliverablesTable(),this.ensureHookSpoolConsumedTable(),this.ensureProjectRecencyIndexes(),this.ensureViewerDateIndexes(),this.ensureSessionCatalogRecencyIndex(),this.ensureMergedIntoProjectCoveringIndexes(),this.ensureNativePromptIdentity(),this.ensureObservationFileIndex(),this.ensureHistoryReplayReceiptsTable(),this.ensurePrivatePromptTurnsTable(),this.ensureHistoryReplayProjects(),rn(this.db),sn(this.db,Date.now()),this.ensureSearchVectors()}ensureSearchVectors(){this.db.transaction(()=>{hn(this.db)}).immediate()}ensureHistoryReplayReceiptsTable(){this.db.run(`CREATE TABLE IF NOT EXISTS history_replay_receipts (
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
          AND o.metadata ->> '$.importSource.projectId' IS NOT NULL`).all(),t=new Map;for(let n of e){let o=[n.provider,n.conversation_id,n.project_id],i=JSON.stringify(o),a=t.get(i)??{key:o,names:new Set};t.set(i,a);let d=n.memory_session_id!==null&&hs(Ns(n.provider,n.conversation_id,n.project_id,n.project),n.memory_session_id);a.names.add(d?n.project:null)}let r=this.db.prepare("INSERT OR IGNORE INTO history_replay_projects VALUES (?, ?, ?, ?)");for(let{key:n,names:o}of t.values()){let[i]=o;o.size===1&&i!==null&&r.run(...n,i)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(78,new Date().toISOString())}).immediate()}ensurePrivatePromptTurnsTable(){this.db.transaction(()=>{this.db.run(`CREATE TABLE IF NOT EXISTS private_prompt_turns (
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
        ${e("files_read")} UNION ${e("files_modified")}`),this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(68,new Date().toISOString())}).immediate()}indexObservationFiles(e,t,r){let n=new Set;for(let i of[...t,...r])typeof i=="string"&&i.length>0&&n.add(i);if(n.size===0)return;let o=this.cachedStatement("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of n)o.run(i,e)}ensureNativePromptIdentity(){this.db.transaction(()=>{let e=this.db.query("PRAGMA table_info(user_prompts)").all();for(let t of["native_prompt_id","native_prompt_hash","workspace_sync_account","submitted_by_agent_id"])e.some(r=>r.name===t)||this.db.run(`ALTER TABLE user_prompts ADD COLUMN ${t} TEXT`);this.db.run(`CREATE TABLE IF NOT EXISTS workspace_prompt_sources (
        platform_source TEXT NOT NULL, content_session_id TEXT NOT NULL, transcript_id TEXT NOT NULL,
        prompt_row_id INTEGER REFERENCES user_prompts(id) ON DELETE SET NULL,
        PRIMARY KEY(platform_source, content_session_id, transcript_id))`),this.db.run("CREATE INDEX IF NOT EXISTS idx_workspace_prompt_rows ON workspace_prompt_sources(prompt_row_id)"),this.db.run(`CREATE TRIGGER IF NOT EXISTS remember_deleted_transcript_prompt BEFORE DELETE ON user_prompts
        WHEN OLD.origin_device_id IS NULL AND OLD.native_prompt_id GLOB 'transcript:*'
        BEGIN
          INSERT OR IGNORE INTO workspace_prompt_sources(platform_source, content_session_id, transcript_id, prompt_row_id)
          SELECT COALESCE(NULLIF(s.platform_source,''), '${R}'), s.content_session_id,
            OLD.native_prompt_id, NULL FROM sdk_sessions s WHERE s.id = OLD.session_db_id;
        END`),this.db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_native_identity
        ON user_prompts(session_db_id, native_prompt_id) WHERE native_prompt_id IS NOT NULL`),this.db.run(`CREATE INDEX IF NOT EXISTS idx_user_prompts_legacy_window
        ON user_prompts(session_db_id, created_at_epoch) WHERE native_prompt_id IS NULL`)}).immediate()}refreshUnicodeTitleNormKeys(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 65").get())return;let e=this.db.prepare(`SELECT o.id, o.project, o.title, o.agent_id, o.agent_type,
        s.platform_source FROM observations o LEFT JOIN sdk_sessions s
        ON s.memory_session_id = o.memory_session_id ORDER BY o.id`),t=this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?");try{for(let r of te(e)){let n=r;t.run(Ke(n.project,n.platform_source,n.title,ge(n.agent_id,n.agent_type)),n.id)}this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(65,new Date().toISOString())}finally{e.finalize(),t.finalize()}}).immediate()}getIndexColumns(e){return this.db.query(`PRAGMA index_info(${JSON.stringify(e)})`).all().map(t=>t.name)}hasUniqueIndexOnColumns(e,t){return this.db.query(`PRAGMA index_list(${e})`).all().some(n=>{if(n.unique!==1)return!1;let o=this.getIndexColumns(n.name);return o.length===t.length&&o.every((i,a)=>i===t[a])})}resolvePromptSessionDbId(e,t,r){if(t!==void 0)return t;let n=r?h(r):void 0;return n?this.db.prepare(`
        SELECT id
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
        LIMIT 1
      `).get(R,n,e)?.id??null:this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE content_session_id = ?
      ORDER BY CASE COALESCE(NULLIF(platform_source, ''), '${R}')
        WHEN '${R}' THEN 0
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_token_df_project ON token_df(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_project ON observation_dedup_candidates(project, status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_obs ON observation_dedup_candidates(observation_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Zi,new Date().toISOString())}dropWorkerPidColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(32),r=this.db.query("PRAGMA table_info(pending_messages)").all().some(n=>n.name==="worker_pid");if(!(e&&!r)){if(r)try{this.db.run("DROP INDEX IF EXISTS idx_pending_messages_worker_pid"),this.db.run("ALTER TABLE pending_messages DROP COLUMN worker_pid"),u.debug("DB","Dropped worker_pid column and its index from pending_messages")}catch(n){u.warn("DB","Failed to drop worker_pid column from pending_messages",{},n instanceof Error?n:new Error(String(n)));return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(32,new Date().toISOString())}}ensureSDKSessionsPlatformContentIdentity(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(33),t=this.hasUniqueIndexOnColumns("sdk_sessions",["content_session_id"]),r=this.hasUniqueIndexOnColumns("sdk_sessions",["platform_source","content_session_id"]),o=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source");if(!(e&&!t&&r&&o)){if(o||this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${R}'`),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${R}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),t){this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildSdkSessionsWithCompositeIdentity(e),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK");let a=i instanceof Error?i:new Error(String(i));throw u.error("DB","Failed to rebuild sdk_sessions with composite identity, rolled back",{},a),i}finally{this.db.run("PRAGMA foreign_keys = ON")}return}this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}}rebuildSdkSessionsWithCompositeIdentity(e){this.db.run("DROP TABLE IF EXISTS sdk_sessions_new"),this.db.run(`
      CREATE TABLE sdk_sessions_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_session_id TEXT NOT NULL,
        memory_session_id TEXT UNIQUE,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL DEFAULT '${R}',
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
        COALESCE(NULLIF(platform_source, ''), '${R}'),
        user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch,
        status, worker_port, prompt_counter, custom_title
      FROM sdk_sessions
    `),this.db.run("DROP TABLE sdk_sessions"),this.db.run("ALTER TABLE sdk_sessions_new RENAME TO sdk_sessions"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}ensureUserPromptsSessionDbId(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(34);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='user_prompts'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString());return}let n=this.db.query("PRAGMA table_info(user_prompts)").all().some(d=>d.name==="session_db_id"),i=this.db.query("PRAGMA foreign_key_list(user_prompts)").all().some(d=>d.table==="sdk_sessions"&&d.from==="content_session_id");if(e&&n&&!i)return;let a=n?`COALESCE(up.session_db_id, (
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${R}')
            WHEN '${R}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        ))`:`(
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${R}')
            WHEN '${R}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        )`;this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildUserPromptsWithSessionDbId(e,a),this.db.run("COMMIT")}catch(d){this.db.run("ROLLBACK");let _=d instanceof Error?d:new Error(String(d));throw u.error("DB","Failed to rebuild user_prompts with session_db_id, rolled back",{},_),d}finally{this.db.run("PRAGMA foreign_keys = ON")}}rebuildUserPromptsWithSessionDbId(e,t){this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_new"),this.db.run(`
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
    `);let e=new Set(this.db.query("PRAGMA table_info(sync_outbox)").all().map(t=>t.name));e.has("canonical_body")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN canonical_body TEXT"),e.has("operation_sha256")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN operation_sha256 TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(42,new Date().toISOString())}ensureSyncRevisionTextAffinity(){let e=[{table:"observations",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"session_summaries",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"user_prompts",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"sync_outbox",column:"rev",temporary:"rev_text_v46"}],t=(i,a)=>this.db.query(`PRAGMA table_info(${i})`).all().find(d=>d.name===a),r=i=>i?.type.trim().toUpperCase()==="TEXT";if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(46)&&e.every(i=>r(t(i.table,i.column))))return;this.db.transaction(()=>{for(let i of e){let a=this.db.query(`PRAGMA table_info(${i.table})`).all(),d=a.find(c=>c.name===i.column);if(!d)throw new Error(`schema v46: missing ${i.table}.${i.column}`);for(let c of te(this.db.query(`
          SELECT CAST(id AS TEXT) AS row_id,
                 typeof(${i.column}) AS storage_type,
                 CAST(${i.column} AS TEXT) AS revision
          FROM ${i.table}
        `))){let E=c;if(E.storage_type==="real")throw new Error(`schema v46: ${i.table}.${i.column} row ${E.row_id} is REAL and unrecoverably rounded`);if(E.storage_type!=="integer"&&E.storage_type!=="text")throw new Error(`schema v46: ${i.table}.${i.column} row ${E.row_id} has unsupported ${E.storage_type} storage`);try{je(E.revision,{positive:!0})}catch{throw new Error(`schema v46: ${i.table}.${i.column} row ${E.row_id} is not a positive canonical uint64 revision`)}}if(r(d))continue;if(a.some(c=>c.name===i.temporary))throw new Error(`schema v46: unexpected temporary column ${i.table}.${i.temporary}`);this.db.run(`ALTER TABLE ${i.table} ADD COLUMN ${i.temporary} TEXT NOT NULL DEFAULT '1'`),this.db.run(`UPDATE ${i.table} SET ${i.temporary} = CAST(${i.column} AS TEXT)`);let _=this.db.prepare(`
          SELECT CAST(id AS TEXT) AS row_id
          FROM ${i.table}
          WHERE ${i.temporary} <> CAST(${i.column} AS TEXT)
          LIMIT 1
        `).get();if(_)throw new Error(`schema v46: failed to copy ${i.table}.${i.column} row ${_.row_id} exactly`);this.db.run(`ALTER TABLE ${i.table} DROP COLUMN ${i.column}`),this.db.run(`ALTER TABLE ${i.table} RENAME COLUMN ${i.temporary} TO ${i.column}`)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(46,new Date().toISOString())})()}ensureSyncEntityLedger(){Sn(this.db),this.db.run(On),this.widenSyncKindCheck("sync_entity_heads",On),this.db.run(In),new Set(this.db.query("PRAGMA table_info(sync_content_outbox)").all().map(t=>t.name)).has("deleted")||(this.db.run("ALTER TABLE sync_content_outbox ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0"),this.db.run(`
        UPDATE sync_content_outbox
        SET deleted = CASE WHEN json_extract(body, '$.deleted') = 1 THEN 1 ELSE 0 END
      `)),this.widenSyncKindCheck("sync_content_outbox",In),this.db.run("CREATE INDEX IF NOT EXISTS idx_sync_content_outbox_kind_pending ON sync_content_outbox(kind, deleted DESC, id)"),this.db.run(`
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
    `).get()!=null;this.db.run(Ln),this.widenSyncKindCheck("sync_launch_exclusions",Ln);let r=this.db.prepare("SELECT version, applied_at FROM schema_versions WHERE version = ?").get(47);if(!r){let a=Date.now();this.db.transaction(()=>{this.db.run("DELETE FROM sync_launch_exclusions");for(let{table:c,kind:E}of e)this.db.prepare(`
            INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
            SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
            FROM ${c}
            WHERE origin_device_id IS NULL
          `).run(E),this.db.prepare(`
            UPDATE ${c} SET synced_at = ?
            WHERE synced_at IS NULL AND origin_device_id IS NULL
          `).run(a);this.db.run("DELETE FROM sync_outbox"),this.db.run("DELETE FROM sync_content_outbox"),this.db.run("DELETE FROM sync_dead_letter"),this.db.run("DELETE FROM sync_state");let _=new Date(a).toISOString();this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(47,_),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,_)})();return}if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(48)&&t)return;let o=Date.parse(r.applied_at);if(!Number.isSafeInteger(o)||o<0)throw new Error(`schema v48: invalid v47 applied_at ${r.applied_at}`);this.db.transaction(()=>{for(let{table:a,kind:d}of e)this.db.prepare(`
          INSERT OR IGNORE INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
          SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
          FROM ${a}
          WHERE origin_device_id IS NULL
            AND synced_at > 0
            AND synced_at <= ?
        `).run(d,o);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,new Date().toISOString())})()}normalizeConceptTags(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(49))return;let t=0;this.db.transaction(()=>{let n=this.db.prepare(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(4,new Date().toISOString()),this.ensureObservationsTypeCheckRemoved()}ensureObservationsTypeCheckRemoved(){if(this.db.query("SELECT 1 FROM schema_versions WHERE version = 79").get())return;let e=this.db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'observations'").get(),t=/\s*CHECK\s*\(\s*type\s+IN\s*\([^)]*\)\s*\)/i;if(!e?.sql||!t.test(e.sql)){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString());return}let r=e.sql.replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?observations["`\]]?/i,"CREATE TABLE observations_new").replace(t,""),o=this.db.query("PRAGMA table_info(observations)").all().map(d=>`"${d.name.replace(/"/g,'""')}"`).join(", "),i=this.db.query("SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'observations' AND sql IS NOT NULL").all().map(d=>d.sql),a=this.db.query("PRAGMA foreign_keys").get();this.db.run("PRAGMA foreign_keys = OFF");try{this.db.transaction(()=>{this.db.run(r),this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run(`
          UPDATE sqlite_sequence AS replacement SET seq = previous.seq
          FROM sqlite_sequence AS previous
          WHERE replacement.name = 'observations_new' AND previous.name = 'observations'
            AND replacement.seq < previous.seq
        `),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations");for(let d of i)this.db.run(d);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString())}).immediate()}finally{this.db.run(`PRAGMA foreign_keys = ${a.foreign_keys?"ON":"OFF"}`)}u.debug("DB","Removed legacy CHECK constraint from observations.type")}ensureWorkerPortColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(r=>r.name==="worker_port")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN worker_port INTEGER"),u.debug("DB","Added worker_port column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(5,new Date().toISOString())}ensurePromptTrackingColumns(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(a=>a.name==="prompt_counter")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN prompt_counter INTEGER DEFAULT 0"),u.debug("DB","Added prompt_counter column to sdk_sessions table")),this.db.query("PRAGMA table_info(observations)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE observations ADD COLUMN prompt_number INTEGER"),u.debug("DB","Added prompt_number column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN prompt_number INTEGER"),u.debug("DB","Added prompt_number column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(6,new Date().toISOString())}repairOrphanedSessionParents(e){let t=this.db.prepare(`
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
    `),u.warn("DB",`Created ${t} stub sdk_sessions parent(s) for orphaned ${e} rows before rebuild (#3378)`))}hasMemorySessionIdOnUpdateCascade(e){return this.db.query(`PRAGMA foreign_key_list(${e})`).all().some(r=>r.table==="sdk_sessions"&&r.from==="memory_session_id"&&r.on_update==="CASCADE")}carryLiveColumnsOntoNewTable(e,t,r){let n=this.db.query(`PRAGMA table_info(${e})`).all(),o=n.filter(i=>!r.includes(i.name));for(let i of o){let a=i.type?` ${i.type}`:"",d=i.dflt_value===null||i.dflt_value===void 0?"":` DEFAULT ${i.dflt_value}`;this.db.run(`ALTER TABLE ${t} ADD COLUMN "${i.name}"${a}${d}`),u.debug("DB",`Carried ${i.name} over the ${e} rebuild (#3849)`)}return n.map(i=>i.name)}removeSessionSummariesUniqueConstraint(){if(!this.db.query("PRAGMA index_list(session_summaries)").all().some(a=>a.unique===1&&a.origin==="u")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString());return}u.debug("DB","Removing UNIQUE constraint from session_summaries.memory_session_id"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("session_summaries");let r=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","created_at","created_at_epoch"],o=this.db.query("PRAGMA table_info(session_summaries)").all().filter(a=>!r.includes(a.name));this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.db.run(`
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
    `);for(let a of o){let d=a.type?` ${a.type}`:"",_=a.dflt_value===null||a.dflt_value===void 0?"":` DEFAULT ${a.dflt_value}`;this.db.run(`ALTER TABLE session_summaries_new ADD COLUMN "${a.name}"${d}${_}`),u.debug("DB",`Carried ${a.name} over the session_summaries UNIQUE-constraint rebuild (#3890)`)}let i=[...r,...o.map(a=>a.name)].map(a=>`"${a}"`).join(", ");this.db.run(`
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
    `),this.recreateFtsTriggersIfIndexed("observations"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString()),u.debug("DB","Successfully made observations.text nullable")}recreateFtsTriggersIfIndexed(e){let t=`${e}_fts`;this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").all(t).length>0&&(this.db.run(`INSERT INTO ${t}(${t}) VALUES('rebuild')`),this.db.run(e==="observations"?Zt:es))}createUserPromptsTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(10))return;if(this.db.query("PRAGMA table_info(user_prompts)").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString());return}u.debug("DB","Creating user_prompts table"),this.db.run("BEGIN TRANSACTION"),this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_session ON pending_messages(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_status ON pending_messages(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_claude_session ON pending_messages(content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString()),u.debug("DB","pending_messages table created successfully")}renameSessionIdColumns(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(17))return;u.debug("DB","Checking session ID columns for semantic clarity rename");let t=0,r=(n,o,i)=>{let a=this.db.query(`PRAGMA table_info(${n})`).all(),d=a.some(c=>c.name===o);return a.some(c=>c.name===i)?!1:d?(this.db.run(`ALTER TABLE ${n} RENAME COLUMN ${o} TO ${i}`),u.debug("DB",`Renamed ${n}.${o} to ${i}`),!0):(u.warn("DB",`Column ${o} not found in ${n}, skipping rename`),!1)};r("sdk_sessions","claude_session_id","content_session_id")&&t++,r("sdk_sessions","sdk_session_id","memory_session_id")&&t++,r("pending_messages","claude_session_id","content_session_id")&&t++,r("observations","sdk_session_id","memory_session_id")&&t++,r("session_summaries","sdk_session_id","memory_session_id")&&t++,r("user_prompts","claude_session_id","content_session_id")&&t++,this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(17,new Date().toISOString()),t>0?u.debug("DB",`Successfully renamed ${t} session ID columns`):u.debug("DB","No session ID column renames needed (already up to date)")}addFailedAtEpochColumn(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(20))return;this.db.query("PRAGMA table_info(pending_messages)").all().some(n=>n.name==="failed_at_epoch")||(this.db.run("ALTER TABLE pending_messages ADD COLUMN failed_at_epoch INTEGER"),u.debug("DB","Added failed_at_epoch column to pending_messages table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(20,new Date().toISOString())}addOnUpdateCascadeToForeignKeys(){let e=!this.hasMemorySessionIdOnUpdateCascade("observations"),t=!this.hasMemorySessionIdOnUpdateCascade("session_summaries");if(!e&&!t){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString());return}u.debug("DB","Adding ON UPDATE CASCADE to FK constraints on observations and session_summaries"),this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");let r=["id","memory_session_id","project","text","type","title","subtitle","facts","narrative","concepts","files_read","files_modified","prompt_number","discovery_tokens","created_at","created_at_epoch"],n=`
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
    `,d=`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `;try{e&&(this.db.run("DROP TRIGGER IF EXISTS observations_ai"),this.db.run("DROP TRIGGER IF EXISTS observations_ad"),this.db.run("DROP TRIGGER IF EXISTS observations_au"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.recreateObservationsWithCascade(n,r,o)),t&&(this.db.run("DROP TRIGGER IF EXISTS session_summaries_ai"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_ad"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_au"),this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.recreateSessionSummariesWithCascade(a,i,d)),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString()),this.db.run("COMMIT"),this.db.run("PRAGMA foreign_keys = ON"),u.debug("DB","Successfully added ON UPDATE CASCADE to FK constraints")}catch(_){throw this.db.run("ROLLBACK"),this.db.run("PRAGMA foreign_keys = ON"),_ instanceof Error?_:new Error(String(_))}}recreateObservationsWithCascade(e,t,r){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("observations","observations_new",t).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations"),this.db.run(r),this.recreateFtsTriggersIfIndexed("observations")}recreateSessionSummariesWithCascade(e,t,r){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("session_summaries","session_summaries_new",t).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO session_summaries_new (${o}) SELECT ${o} FROM session_summaries`),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(r),this.recreateFtsTriggersIfIndexed("session_summaries")}addObservationContentHashColumn(){if(this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="content_hash")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString());return}this.db.run("ALTER TABLE observations ADD COLUMN content_hash TEXT"),this.db.run("UPDATE observations SET content_hash = substr(hex(randomblob(8)), 1, 16) WHERE content_hash IS NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_content_hash ON observations(content_hash, created_at_epoch)"),u.debug("DB","Added content_hash column to observations table with backfill and index"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString())}addSessionCustomTitleColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(23),r=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(n=>n.name==="custom_title");e&&r||(r||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN custom_title TEXT"),u.debug("DB","Added custom_title column to sdk_sessions table")),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(23,new Date().toISOString()))}addSessionPlatformSourceColumn(){let t=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source"),n=this.db.query("PRAGMA index_list(sdk_sessions)").all().some(i=>i.name==="idx_sdk_sessions_platform_source");this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(24)&&t&&n||(t||(this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${R}'`),u.debug("DB","Added platform_source column to sdk_sessions table")),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${R}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),n||this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(24,new Date().toISOString()))}addObservationModelColumns(){let e=this.db.query("PRAGMA table_info(observations)").all(),t=e.some(n=>n.name==="generated_by_model"),r=e.some(n=>n.name==="relevance_count");t&&r||(t||this.db.run("ALTER TABLE observations ADD COLUMN generated_by_model TEXT"),r||this.db.run("ALTER TABLE observations ADD COLUMN relevance_count INTEGER DEFAULT 0"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(26,new Date().toISOString()))}ensureSDKSessionsObservedColumns(){let e=this.db.query("PRAGMA table_info(sdk_sessions)").all(),t=e.some(n=>n.name==="observed_model"),r=e.some(n=>n.name==="observed_billing");t&&r||(t||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_model TEXT"),r||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_billing TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(50,new Date().toISOString()))}ensureToolUsesTable(){xs(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(51,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(75,new Date().toISOString())}ensureDeliverablesTable(){Xs(this.db)}recordDeliverable(e){return Ks(this.db,e)}getDeliverable(e){return Vs(this.db,e)}ensureWorkStateTable(){hr(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(61,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(66,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(67,new Date().toISOString())}ensureProjectRecencyIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase_recent ON observations(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_recent ON observations(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase_recent ON session_summaries(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_recent ON session_summaries(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(63,new Date().toISOString())}ensureViewerDateIndexes(){let e=J("created_at_epoch");for(let t of["observations","session_summaries","user_prompts"])this.db.run(`CREATE INDEX IF NOT EXISTS idx_${t}_created_ms ON ${t}(${e} DESC, id DESC)`)}ensureSessionCatalogRecencyIndex(){this.db.run(`CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase_recent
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
    `).get(h(e),t,r)!=null}markSessionDeleted(e,t,r){let n=Date.now();this.db.prepare(`
      INSERT INTO deleted_content_sessions
        (platform_source, content_session_id, deleted_at_epoch_ms)
      VALUES (?, ?, ?)
      ON CONFLICT(platform_source, content_session_id)
      DO UPDATE SET deleted_at_epoch_ms = MAX(deleted_at_epoch_ms, excluded.deleted_at_epoch_ms)
    `).run(h(e),t,n),r&&this.db.prepare(`
        INSERT OR IGNORE INTO deleted_memory_sessions
          (memory_session_id, deleted_at_epoch_ms)
        VALUES (?, ?)
      `).run(r,n)}isSessionDeleted(e,t){return this.getSessionDeletedAtEpochMs(e,t)!==null}getSessionDeletedAtEpochMs(e,t){return this.db.prepare(`
      SELECT deleted_at_epoch_ms FROM deleted_content_sessions
      WHERE platform_source = ? AND content_session_id = ?
    `).get(h(e),t)?.deleted_at_epoch_ms??null}isBeforeSessionDeletion(e,t,r){let n=this.getSessionDeletedAtEpochMs(e,t);return n===null?!1:!(typeof r=="number"&&Number.isFinite(r)&&r>n)}markCommittedToolUses(e){if(!e.contentSessionId)throw new Error("Committed tool uses require a content session");let t=this.cachedStatement(`
      INSERT OR IGNORE INTO committed_observation_tool_uses
      (platform_source, content_session_id, tool_use_id, committed_at_epoch_ms)
      VALUES (?, ?, ?, ?)
    `),r=h(e.platformSource),n=Date.now();this.db.transaction(()=>{for(let o of new Set(e.toolUseIds))o&&t.run(r,e.contentSessionId,o,n)})()}isHookSpoolEntryConsumed(e){return this.db.prepare("SELECT 1 FROM hook_spool_consumed WHERE entry_key = ?").get(e)!=null}markHookSpoolEntryConsumed(e,t){this.db.prepare("INSERT INTO hook_spool_consumed (entry_key, consumed_at_epoch_ms) VALUES (?, ?) ON CONFLICT(entry_key) DO UPDATE SET consumed_at_epoch_ms = excluded.consumed_at_epoch_ms").run(e,t)}clearHookSpoolEntryConsumed(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE entry_key = ?").run(e)}pruneHookSpoolConsumedMarkersBefore(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE consumed_at_epoch_ms < ?").run(e)}ensureTelegramWrapupsTable(){this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_telegram_wrapups_platform_content ON telegram_wrapups(platform_source, content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(52,new Date().toISOString())}ensureReinforcementColumns(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(t=>t.name==="reinforcement_dates")||this.db.run("ALTER TABLE observations ADD COLUMN reinforcement_dates TEXT"),e.some(t=>t.name==="last_reinforced")||this.db.run("ALTER TABLE observations ADD COLUMN last_reinforced TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(ea,new Date().toISOString())}dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(){let e=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'trigger'
        AND name IN ('observations_au', 'session_summaries_au')
        AND sql NOT LIKE '%UPDATE OF%'
    `).all().map(r=>r.name),t=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE name IN ('user_prompts_fts', 'user_prompts_ai', 'user_prompts_ad', 'user_prompts_au')
    `).all();if(e.length>0||t.length>0){this.db.run("BEGIN TRANSACTION");try{e.includes("observations_au")&&(this.db.run("DROP TRIGGER observations_au"),this.db.run(Zt)),e.includes("session_summaries_au")&&(this.db.run("DROP TRIGGER session_summaries_au"),this.db.run(es)),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_fts"),this.db.run("COMMIT")}catch(r){throw this.db.run("ROLLBACK"),u.error("DB","Failed to scope FTS update triggers / drop user_prompts_fts, rolled back",{},r instanceof Error?r:new Error(String(r))),r}u.info("DB","Scoped FTS update triggers to indexed columns and dropped the write-only user_prompts_fts",{rescopedTriggers:e,droppedUserPromptsFts:t.length>0})}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(54,new Date().toISOString())}ensureMergedIntoProjectColumns(){this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE observations ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into ON observations(merged_into_project)"),this.db.query("PRAGMA table_info(session_summaries)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE session_summaries ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into ON session_summaries(merged_into_project)")}requeuePromptsDeadLetteredForSize(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(60))return;let t="canonical content: body exceeds % UTF-8 bytes";this.db.transaction(()=>{let r=this.db.prepare(`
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
    `).run(e.sessionDbId,e.contentSessionId,e.project,e.platformSource,e.toolUseId,e.advisorModel??null,e.cwd??null,e.lastUserMessage??null,e.transcriptPath??null,e.transcriptByteOffset??null,e.advice,e.occurredAtEpoch,t.toISOString(),t.getTime());return r.changes>0?{id:Number(r.lastInsertRowid),inserted:!0}:{id:this.db.prepare("SELECT id FROM advisor_calls WHERE tool_use_id = ?").get(e.toolUseId)?.id??0,inserted:!1}}getAdvisorCalls(e,t,r,n){let o="SELECT * FROM advisor_calls",i=[],a=[];r?(a.push("project COLLATE NOCASE = ?"),i.push(r)):(a.push("project != ?"),i.push(re)),n&&(a.push("platform_source = ?"),i.push(n)),o+=` WHERE ${a.join(" AND ")}`,o+=" ORDER BY occurred_at_epoch DESC LIMIT ? OFFSET ?",i.push(t+1,e);let d=this.db.prepare(o).all(...i);return{items:d.slice(0,t),hasMore:d.length>t,offset:e,limit:t}}getAdvisorCallById(e){return this.db.prepare("SELECT * FROM advisor_calls WHERE id = ?").get(e)??null}addObservationSubagentColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(27),t=this.db.query("PRAGMA table_info(observations)").all(),r=t.some(i=>i.name==="agent_type"),n=t.some(i=>i.name==="agent_id");r||this.db.run("ALTER TABLE observations ADD COLUMN agent_type TEXT"),n||this.db.run("ALTER TABLE observations ADD COLUMN agent_id TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_type ON observations(agent_type)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_id ON observations(agent_id)");let o=this.db.query("PRAGMA table_info(pending_messages)").all();if(o.length>0){let i=o.some(d=>d.name==="agent_type"),a=o.some(d=>d.name==="agent_id");i||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_type TEXT"),a||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_id TEXT")}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(27,new Date().toISOString())}ensurePendingMessagesToolUseIdColumn(){if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString());return}this.db.query("PRAGMA table_info(pending_messages)").all().some(n=>n.name==="tool_use_id")||this.db.run("ALTER TABLE pending_messages ADD COLUMN tool_use_id TEXT"),this.db.run("BEGIN TRANSACTION");try{this.dedupePendingMessagesByToolUseId(),this.db.run("COMMIT")}catch(n){this.db.run("ROLLBACK");let o=n instanceof Error?n:new Error(String(n));throw u.error("DB","Failed to de-dupe pending_messages by tool_use_id, rolled back",{},o),n}}dedupePendingMessagesByToolUseId(){this.db.run(`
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
      `).run(t,e),t&&this.requeuePromptSync(e)})()}enqueueMutationOp(e,t){if(!this.syncOpsEnabled)return;let r=JSON.parse(JSON.stringify(t));if(r.op==="set_prompt_session"){let n=r.target;n?.origin_device_id===null&&(n.origin_device_id="self")}Kt(r),t.op==="set_prompt_session"&&this.cachedStatement(`
        DELETE FROM sync_outbox
        WHERE json_valid(body)
          AND json_extract(body, '$.op') = 'set_prompt_session'
          AND json_extract(body, '$.target.origin_device_id') IS ?
          AND json_extract(body, '$.target.origin_local_id') = ?
      `).run(t.target?.origin_device_id??null,String(t.target?.origin_local_id??"")),this.cachedStatement(`
      INSERT INTO sync_outbox (op_uuid, rev, body, created_at_epoch)
      VALUES (?, ?, ?, ?)
    `).run((0,Ie.randomUUID)(),String(e),JSON.stringify(t),Date.now())}requeuePromptSync(e){if(!this.syncOpsEnabled)return;let t=this.cachedStatement(`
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
      `).run(r,e),n.memory_session_id??t}getProjectReadKeys(e){return ye(this.db,e)}getAllProjects(e){let t=e?h(e):void 0,r=`
      SELECT DISTINCT project
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
    `,n=[re];return t&&(r+=" AND COALESCE(platform_source, ?) = ?",n.push(R,t)),r+=" ORDER BY project ASC",this.db.prepare(r).all(...n).map(i=>i.project)}getProjectCatalog(e=!1){let t=this.db.prepare(`
      SELECT
        COALESCE(platform_source, '${R}') as platform_source,
        project,
        ${e?"cwd,":""}
        MAX(started_at_epoch) as latest_epoch
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
      GROUP BY COALESCE(platform_source, '${R}'), project${e?", cwd":""}
      ORDER BY latest_epoch DESC
    `).all(re),r=[],n=new Set,o=new Map,i=new Map;for(let d of t){let _=h(d.platform_source),c=o.get(_);if(c||o.set(_,c=new Set),c.add(d.project),d.cwd){let E=i.get(d.project);E||i.set(d.project,E=new Set),E.add(d.cwd)}n.has(d.project)||(n.add(d.project),r.push(d.project))}let a=Us([...o.keys()]);return{projects:r,sources:a,...e&&{checkoutPathsByProject:Object.fromEntries([...i].map(([d,_])=>[d,[..._]])),projectMerges:this.db.query(`
          SELECT DISTINCT project AS source, merged_into_project AS target FROM observations
          WHERE merged_into_project COLLATE NOCASE IS NOT NULL
          UNION
          SELECT DISTINCT project, merged_into_project FROM session_summaries
          WHERE merged_into_project COLLATE NOCASE IS NOT NULL
        `).all()},projectsBySource:Object.fromEntries(a.map(d=>[d,[...o.get(d)??[]]]))}}getSessionCatalog(e={}){let t=Math.min(Math.max(Math.trunc(e.limit??zi),1),Qi),r=Math.max(Math.trunc(e.offset??0),0),n=`
      SELECT
        s.content_session_id,
        s.project,
        COALESCE(s.platform_source, '${R}') as platform_source,
        s.custom_title,
        -- Newest summary with words: its time is the MAX among them, and id breaks a tie in the
        -- index's own rowid order. Same result as ORDER BY created_at_epoch DESC, id DESC LIMIT 1,
        -- without a per-session sort (the plan stays free of temp B-trees, which
        -- tests/sqlite/session-catalog-recency.test.ts checks).
        (
          SELECT TRIM(ss.request, ${ss})
          FROM session_summaries ss
          WHERE ss.memory_session_id = s.memory_session_id
            AND TRIM(ss.request, ${ss}) != ''
            AND ss.created_at_epoch = (
              SELECT MAX(newest.created_at_epoch)
              FROM session_summaries newest
              WHERE newest.memory_session_id = s.memory_session_id
                AND TRIM(newest.request, ${ss}) != ''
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
    `,o=[re],i="";e.platformSource&&(i=` AND COALESCE(s.platform_source, '${R}') = ?`,o.push(h(e.platformSource)));let a=e.project,d=()=>{let c=a?ye(this.db,[a],{includeStoredSpellings:!1}):[],E=a?Y("s",c.length?c:[a],{includeMerged:!1}):null,p=this.db.prepare(`${n}${i}${E?` AND ${E.sql}`:""}
        ORDER BY s.started_at_epoch DESC, s.id DESC LIMIT ? OFFSET ?
      `).all(...o,...E?.params??[],t+1,r);if(a&&c.length>1){let g=Me(a);for(let N of p)Me(N.project)!==g&&(N.merged_into_project=a)}return p},_=a?this.db.transaction(d)():d();return{sessions:_.slice(0,t).map(c=>({...c,first_prompt:Jr(c.first_prompt)})),hasMore:_.length>t}}getUserPromptById(e){return this.db.prepare(`
      SELECT
        up.*,
        s.memory_session_id,
        s.project,
        COALESCE(s.platform_source, '${R}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ?
    `).get(e)}findRecentDuplicateUserPrompt(e,t,r,n){return Vr(this.db,e,Ee(t),r,this.resolvePromptSessionDbId(e,n)??void 0)}getRecentSessionsWithStatus(e,t=3,r){let n=this.getProjectReadKeys([e]),o=Y("s",n.length?n:[e],{includeMerged:!1}),i=[...o.params],a="";return r&&(a=`AND COALESCE(NULLIF(s.platform_source, ''), '${R}') = ?`,i.push(h(r))),i.push(t),this.db.prepare(`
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
            AND COALESCE(NULLIF(s.platform_source, ''), '${R}') = ?
        )
      `,r.push(h(t))),this.db.prepare(`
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
        AND COALESCE(NULLIF(s.platform_source, ''), '${R}') = ?
    `).get(e,h(t))||null:this.db.prepare(`
        SELECT *
        FROM observations
        WHERE id = ?
      `).get(e)||null}upsertToolUse(e){return Fs(this.db,e)}linkToolUsesToObservation(e){return Ps(this.db,e)}getToolUsesByIds(e,t={}){return Hs(this.db,e,t)}queryToolUses(e={}){return Bs(this.db,e)}queryToolUseIndex(e={}){return Ws(this.db,e)}appendWorkStateEntry(e){let t=Or(this.db,e);return se({projects:[e.project]},"appendWorkStateEntry","additive",{kinds:["work_state"],workStateLists:[e.listName]}),t}setLocalSyncDeviceId(e){this.localSyncDeviceId=e}getLocalSyncDeviceId(){return this.localSyncDeviceId}getWorkStateEntries(e,t){return Nr(Ir(this.db,this.getProjectReadKeys(e),t,this.localSyncDeviceId),e)}countToolUses(e={}){return js(this.db,e)}getObservationsByIds(e,t={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:n,type:o,concepts:i,files:a,hasToolError:d,omitMetadata:_}=t,c=rs(t.limit),E=r==="relevance",p=r==="date_asc"?"ASC":"DESC",g=E?"":`ORDER BY ${J("o.created_at_epoch")} ${p}, o.id ${p}`,N=c&&!E?"LIMIT ?":"",O=[JSON.stringify(e)],D=[],L=ve("o",t,{includeMerged:!0});if(L&&(D.push(L.sql),O.push(...L.params)),n&&(D.push(`COALESCE(NULLIF(s.platform_source, ''), '${R}') = ?`),O.push(h(n))),o)if(Array.isArray(o)){let A=o.map(()=>"?").join(",");D.push(`o.type IN (${A})`),O.push(...o)}else D.push("o.type = ?"),O.push(o);if(i){let A=Array.isArray(i)?i:[i],l=A.map(()=>`EXISTS (SELECT 1 FROM json_each(${An}) WHERE type = 'text' AND value = ?)`);l.length>0&&(O.push(...A),D.push(`(${l.join(" OR ")})`))}if(a){let A=Array.isArray(a)?a:[a],l=y=>`CASE WHEN json_valid(${y}) THEN CASE WHEN json_type(${y}) = 'array' THEN ${y} ELSE '[]' END ELSE '[]' END`,T=A.map(()=>`(EXISTS (SELECT 1 FROM json_each(${l("o.files_read")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM json_each(${l("o.files_modified")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\'))`);T.length>0&&(A.forEach(y=>{let k=y.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");O.push(`%${k}%`,`%${k}%`)}),D.push(`(${T.join(" OR ")})`))}d===!0&&D.push(wt("o"));let S=D.length>0?`WHERE o.id IN (SELECT value FROM json_each(?)) AND ${D.join(" AND ")}`:"WHERE o.id IN (SELECT value FROM json_each(?))";N&&O.push(c);let m=this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      ${S}
      ${g}
      ${N}
    `).all(...O).map(A=>{let l=kt(A.metadata);if(_){let{metadata:T,...y}=A;return{...y,...l}}return{...A,...l}});if(!E)return m;let I=new Map(m.map(A=>[A.id,A])),f=e.map(A=>I.get(A)).filter(A=>!!A);return c?f.slice(0,c):f}getSummaryForSession(e,t){let r=[e],n="";return t&&(n=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions sdk
          WHERE sdk.memory_session_id = session_summaries.memory_session_id
            AND COALESCE(NULLIF(sdk.platform_source, ''), '${R}') = ?
        )
      `,r.push(h(t))),this.db.prepare(`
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
             COALESCE(platform_source, '${R}') as platform_source,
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
    `).get(R,h(t),e)?.id??null}claimTelegramWrapup({platformSource:e,contentSessionId:t,project:r,routeKey:n,summaryCreatedAtEpoch:o}){let i=Date.now();return this.db.prepare(`
      INSERT OR IGNORE INTO telegram_wrapups
      (platform_source, content_session_id, project, route_key, summary_created_at_epoch, status, claimed_at_epoch, sent_at_epoch)
      VALUES (?, ?, ?, ?, ?, 'claimed', ?, NULL)
    `).run(h(e),t,r,n,o,i).changes===1?!0:this.db.prepare(`
      UPDATE telegram_wrapups
      SET summary_created_at_epoch = ?, claimed_at_epoch = ?, sent_at_epoch = NULL
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
        AND claimed_at_epoch <= ?
    `).run(o,i,h(e),t,r,n,i-bn).changes===1}markTelegramWrapupSent({platformSource:e,contentSessionId:t,project:r,routeKey:n}){this.db.prepare(`
      UPDATE telegram_wrapups
      SET status = 'sent', sent_at_epoch = ?
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(Date.now(),h(e),t,r,n)}releaseTelegramWrapupClaim({platformSource:e,contentSessionId:t,project:r,routeKey:n}){this.db.prepare(`
      DELETE FROM telegram_wrapups
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(h(e),t,r,n)}setSessionObservedMetadata(e,t,r){this.db.prepare(`
      UPDATE sdk_sessions
      SET observed_model = COALESCE(?, observed_model),
          observed_billing = COALESCE(?, observed_billing)
      WHERE id = ?
    `).run(t||null,r||null,e)}getSdkSessionsBySessionIds(e,t=[]){if(e.length===0&&t.length===0)return[];let r=[...new Set(e),...new Set(t)],n=new Map;for(let o=0;o<r.length;o+=500){let i=r.slice(o,o+500),a=i.filter(E=>typeof E=="string"),d=i.filter(E=>typeof E=="number"),_=[];a.length&&_.push(`memory_session_id IN (${a.map(()=>"?").join(",")})`),d.length&&_.push(`id IN (SELECT session_db_id FROM user_prompts WHERE id IN (${d.map(()=>"?").join(",")}))`);let c=this.db.prepare(`
        SELECT id, content_session_id, memory_session_id, project,
               COALESCE(platform_source, '${R}') as platform_source,
               user_prompt, custom_title,
               started_at, started_at_epoch, completed_at, completed_at_epoch, status
        FROM sdk_sessions
        WHERE ${_.join(" OR ")}
        ORDER BY started_at_epoch DESC
      `);for(let E of c.all(...i))n.set(E.id,E)}return[...n.values()].sort((o,i)=>i.started_at_epoch-o.started_at_epoch)}getPromptNumberFromUserPrompts(e,t,r,n={}){let o=this.resolvePromptSessionDbId(e,t),i=o!==null?"session_db_id = ?":"content_session_id = ?",a=o!==null?o:e,d;if(r!==void 0?d=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i} AND created_at_epoch <= ?
      `).get(a,r).count:d=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i}
      `).get(a).count,o!==null&&n.includePrivateTurns!==!1){let _=r!==void 0?this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch <= ?").get(o,r):this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ?").get(o);d=Math.max(d,_.count)}return d}savePrivatePromptTurn(e,t,r){return this.db.transaction(()=>{let n=r!=null&&Number.isSafeInteger(r)&&r>0?r:Date.now(),o=this.db.prepare("SELECT prompt_number FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch = ?").get(t,n);if(o)return o.prompt_number;let i=this.getPromptNumberFromUserPrompts(e,t)+1;return this.db.prepare("INSERT OR IGNORE INTO private_prompt_turns(session_db_id, prompt_number, created_at_epoch) VALUES (?, ?, ?)").run(t,i,n),this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as n FROM private_prompt_turns WHERE session_db_id = ?").get(t).n}).immediate()}hasPrivatePromptTurnAfter(e,t){return this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number > ? LIMIT 1").get(e,t)!==null}latestPromptTurnBoundaryAt(e){return this.db.prepare(`
      SELECT MAX(at) AS at FROM (
        SELECT MAX(created_at_epoch) AS at FROM user_prompts WHERE session_db_id = ?
        UNION ALL
        SELECT MAX(created_at_epoch) AS at FROM private_prompt_turns WHERE session_db_id = ?
      )
    `).get(e,e)?.at??null}getMainThreadPrompts(e,t){let r=this.resolvePromptSessionDbId(e,void 0,t);return r===null?null:qr(this.db,r)}getLatestPromptTextFromUserPrompts(e,t){let r=this.resolvePromptSessionDbId(e,t),n=r!==null?"session_db_id = ?":"content_session_id = ?",o=r!==null?r:e;return this.db.prepare(`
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
    `).get()?.newest??null}createSDKSession(e,t,r,n,o,i){let a=new Date,d=a.getTime(),_=o?h(o):R;if(this.isBeforeSessionDeletion(_,e,i))throw new Error("session_deleted");let c=Ee(r);return n&&this.validateSetTitleMutation(e,_,n),this.db.transaction(()=>{let E=this.db.prepare(`
        SELECT id, platform_source
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
      `).get(R,_,e);if(E){if(t&&this.db.prepare(`
            UPDATE sdk_sessions SET project = ?
            WHERE id = ? AND (project IS NULL OR project = '' OR (project = 'unknown' AND cwd IS NULL))
          `).run(t,E.id),c&&c!==Ve&&this.db.prepare(`
            UPDATE sdk_sessions SET user_prompt = ?
            WHERE id = ? AND (user_prompt IS NULL OR user_prompt = '' OR user_prompt = ?)
          `).run(c,E.id,Ve),n){let g=this.db.prepare("SELECT custom_title FROM sdk_sessions WHERE id = ?").get(E.id);g&&g.custom_title===null&&(this.db.prepare(`
              UPDATE sdk_sessions SET custom_title = ?
              WHERE id = ? AND custom_title IS NULL
            `).run(n,E.id),this.enqueueSetTitleOp(e,_,n))}return E.id}let p=this.db.prepare(`
        INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title, started_at, started_at_epoch, status)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'active')
      `).run(e,t,_,c,n||null,a.toISOString(),d);return n&&this.enqueueSetTitleOp(e,_,n),Number(p.lastInsertRowid)}).immediate()}setSessionCwd(e,t,r){t.trim()&&this.db.prepare("UPDATE sdk_sessions SET cwd = ?, project_key_source = ? WHERE id = ? AND cwd IS NULL").run(t,r??null,e)}getSessionCwd(e){return this.db.prepare("SELECT cwd FROM sdk_sessions WHERE id = ?").get(e)?.cwd??null}getRecordedFolderForConversation(e,t){let r=this.db.prepare("SELECT cwd FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?").get(e,t);return r?{sessionIsRecorded:!0,recordedFolder:r.cwd??null}:{sessionIsRecorded:!1,recordedFolder:null}}enqueueSetTitleOp(e,t,r){let n=this.validateSetTitleMutation(e,t,r);this.enqueueMutationOp("1",n)}validateSetTitleMutation(e,t,r){let n={op:"set_title",target:{content_session_id:e,platform_source:t},fields:{custom_title:r}};return Kt(n),n}promptCommitted(e,t,r){if(this.db.inTransaction)return;this.notifySearchDocumentSaved("prompt",r);let n=t===null?null:this.db.prepare("SELECT project FROM sdk_sessions WHERE id = ?").get(t);se(n?{projects:[n.project]}:"all",e,"additive",{kinds:["prompt"]})}saveUserPrompt(e,t,r,n,o,i,a,d){let _=new Date(a??Date.now()),c=_.getTime(),E=Ee(r),p=this.resolvePromptSessionDbId(e,n),N=this.db.prepare(`
      INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, native_prompt_id, native_prompt_hash, submitted_by_agent_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(p,e,t,E,_.toISOString(),c,o??null,i??null,d??null),O=Number(N.lastInsertRowid);return this.promptCommitted("saveUserPrompt",p,O),O}saveNativeUserPrompt(e,t,r,n,o=n,i={}){if(!r||r.length>256||/[\s\x00-\x1f\x7f]/.test(r))throw new Error("Invalid native prompt identity");let a=Ee(n),d=(0,Ie.createHash)("sha256").update(Re(o).trim()).digest("hex"),_=this.db.transaction(()=>{let c=this.db.prepare(`SELECT id, prompt_number, native_prompt_hash FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id = ?`).get(t,r);if(c){if(c.native_prompt_hash!==d)throw new Error("Native prompt identity was reused with different text");return{id:c.id,promptNumber:c.prompt_number,duplicate:!0}}let E=this.getPromptNumberFromUserPrompts(e,t)+1;return i.reopenSession!==!1&&this.reopenCompletedSession(t),{id:this.saveUserPrompt(e,E,a,t,r,d,i.createdAtEpoch),promptNumber:E,duplicate:!1}}).immediate();return _.duplicate||this.promptCommitted("saveNativeUserPrompt",t,_.id),_}importTranscriptUserPrompt(e){let t=Ee(e.promptText);if(!t)return{reason:"private"};let r=h(e.platformSource),n=`transcript:${e.nativePromptId}`;if(this.isBeforeSessionDeletion(r,e.contentSessionId,e.createdAtEpoch)||this.db.prepare(`SELECT 1 FROM workspace_prompt_sources WHERE platform_source = ? AND content_session_id = ?
        AND transcript_id = ? AND prompt_row_id IS NULL`).get(r,e.contentSessionId,n))return{reason:"deleted"};let i=this.db.prepare(`SELECT id FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ? AND content_session_id = ?`).get(R,r,e.contentSessionId)?.id,a=n,d=i!==void 0&&this.db.prepare(`SELECT 1 FROM user_prompts
      WHERE session_db_id = ? AND native_prompt_id = ?`).get(i,a);if(i!==void 0&&!d){let c=[t,...(e.hookTextVariants??[]).map(Ee).filter(Boolean)],p=this.db.prepare(`SELECT id, created_at_epoch FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id IS NULL AND origin_device_id IS NULL
          AND prompt_text IN (${c.map(()=>"?").join(", ")})
          AND ABS(created_at_epoch - ?) <= ?
        ORDER BY ABS(created_at_epoch - ?), id`).all(i,...c,e.createdAtEpoch,e.hookMatchWindowMs,e.createdAtEpoch).find(g=>!e.claimedHookRowIds.has(g.id));if(p)return e.claimedHookRowIds.add(p.id),{reason:"recorded-by-hook",hookRowId:p.id}}else if(i===void 0){let c=new Date(e.createdAtEpoch).toISOString(),E=this.db.prepare(`INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch, status)
        VALUES (?, NULL, ?, ?, NULL, ?, ?, ?, ?, 'completed')`).run(e.contentSessionId,e.project,r,c,e.createdAtEpoch,c,e.createdAtEpoch);i=Number(E.lastInsertRowid)}let _=this.saveNativeUserPrompt(e.contentSessionId,i,a,e.promptText,e.promptText,{createdAtEpoch:e.createdAtEpoch,reopenSession:!1});return{reason:_.duplicate?"already-imported":"new",promptRowId:_.id}}importWorkspaceSyncPrompt(e,t){if(!t.trim())throw new Error("A connected Cloud Sync account is required");let r=!1,n=this.db.transaction(()=>{let o=this.importTranscriptUserPrompt(e);r=o.reason==="new";let i=o.promptRowId??o.hookRowId;if(i===void 0)return null;let a=this.db.prepare(`SELECT workspace_sync_account, origin_device_id FROM user_prompts
        WHERE id = ?`).get(i);if(a.origin_device_id!==null)return null;if(this.db.prepare(`INSERT OR IGNORE INTO workspace_prompt_sources
        (platform_source, content_session_id, transcript_id, prompt_row_id) VALUES (?, ?, ?, ?)`).run(h(e.platformSource),e.contentSessionId,`transcript:${e.nativePromptId}`,i),a.workspace_sync_account===t)return i;if(a.workspace_sync_account!==null)throw new Error("This prompt was approved for a different Cloud Sync account");return this.db.prepare(`UPDATE user_prompts SET workspace_sync_account = ?,
        synced_at = CASE WHEN synced_at < 0 THEN synced_at ELSE NULL END WHERE id = ?`).run(t,i),this.db.prepare("DELETE FROM sync_launch_exclusions WHERE kind = 'prompt' AND origin_local_id = ?").run(String(i)),i}).immediate();return r&&n!==null&&this.notifySearchDocumentSaved("prompt",n),n}workspacePromptSyncCounts(e){let t=this.db.prepare(`SELECT count(*) FILTER (WHERE synced_at IS NULL) AS queued,
      count(*) FILTER (WHERE synced_at > 0) AS confirmed FROM user_prompts
      WHERE id IN (SELECT value FROM json_each(?)) AND origin_device_id IS NULL
        AND workspace_sync_account IS NOT NULL`).get(JSON.stringify([...e]));return{...t,failed:e.size-t.queued-t.confirmed}}listHookRecordedPrompts(e){return this.db.prepare(`SELECT up.id, COALESCE(NULLIF(s.platform_source, ''), ?) AS platformSource,
        s.content_session_id AS contentSessionId, s.project, s.cwd, up.prompt_text AS promptText, up.created_at_epoch AS createdAtEpoch
      FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id
      WHERE up.created_at_epoch >= ? AND s.project != ?
        AND (up.native_prompt_id IS NULL OR up.native_prompt_id NOT LIKE 'transcript:%')
      ORDER BY up.created_at_epoch, up.id`).all(R,e,re)}streamObservationTokenFields(){return te(this.db.prepare("SELECT title, subtitle, narrative, facts, discovery_tokens FROM observations ORDER BY id"))}getUserPrompt(e,t,r){let n=this.resolvePromptSessionDbId(e,r);if(n!==null){let a=this.db.prepare(`
        SELECT prompt_text
        FROM user_prompts
        WHERE session_db_id = ? AND prompt_number = ?
        LIMIT 1
      `).get(n,t);return a?a.prompt_text:this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number = ?").get(n,t)?"":null}let i=this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE content_session_id = ? AND prompt_number = ?
      LIMIT 1
    `).get(e,t);return i?i.prompt_text:null}dedupConfig(){let e=Se.loadFromFile(ze),t=(n,o)=>{let i=Number(e[n]);return Number.isFinite(i)?i:o},r=(n,o)=>Math.trunc(t(n,o));return{enabled:e.CLAUDE_MEM_DEDUP_ENABLED==="true",cosineThreshold:t("CLAUDE_MEM_DEDUP_COSINE_THRESHOLD",.8),idfVetoDf:r("CLAUDE_MEM_DEDUP_IDF_VETO_DF",10),minSharedTokens:r("CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS",2),maxScan:r("CLAUDE_MEM_DEDUP_MAX_SCAN",2e3),maxBackfillRows:r("CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS",5e4),minProjectDocs:r("CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS",10)}}listDedupCandidates(e,t=100,r){let n="SELECT c.id, c.project, c.method, c.score, c.status, c.created_at_epoch, c.observation_id, o1.title AS observation_title, c.duplicate_of_id, o2.title AS duplicate_of_title FROM observation_dedup_candidates c JOIN observations o1 ON o1.id = c.observation_id JOIN observations o2 ON o2.id = c.duplicate_of_id ",o="(? IS NULL OR c.status = ?) ",i="ORDER BY c.score DESC, c.id DESC LIMIT ?",a=r??null,d=Number.isFinite(t)?Math.max(1,Math.trunc(t)):100;return e?this.db.prepare(`${n}WHERE c.project = ? AND ${o}${i}`).all(e,a,a,d):this.db.prepare(`${n}WHERE ${o}${i}`).all(a,a,d)}resolveDedupCandidate(e,t){return this.db.prepare("UPDATE observation_dedup_candidates SET status = ? WHERE id = ?").run(t,e).changes>0}isDedupEnabled(){return this.dedupConfig().enabled}runDedupScan(){return $r(this.db,this.dedupConfig())}maintainDedupOnInsert(e,t,r,n){Ur(this.db,e,r),Pr(this.db,e,n.minProjectDocs)&&Hr(this.db,e,t,r,n)}storeObservation(e,t,r,n,o=0,i,a,d={}){if(!xt(r.title))throw new Error("storeObservation requires a non-empty title");let _=this.storeObservations(e,t,[r],null,n,o,i,a,d),c=_.observationIds[0];return{id:c,createdAtEpoch:_.createdAtEpoch,mergedIntoExisting:_.mergedIntoExisting[0]??!1,inserted:_.insertedObservationIds.includes(c)}}storeSummary(e,t,r,n,o=0,i){let a=i??Date.now(),d=new Date(a).toISOString(),c=this.db.prepare(`
      INSERT INTO session_summaries
      (memory_session_id, project, request, investigated, learned, completed,
       next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e,t,r.request,r.investigated,r.learned,r.completed,r.next_steps,JSON.stringify(r.files_read??[]),JSON.stringify(r.files_edited??[]),r.notes,n||null,o,d,a),E=Number(c.lastInsertRowid);return this.notifySearchDocumentSaved("summary",E),se({projects:[t]},"storeSummary"),{id:E,createdAtEpoch:a}}storeObservations(e,t,r,n,o,i=0,a,d,_={}){let c=a??Date.now(),E=new Date(c).toISOString(),p=vs(c),g=new Date(c),N=this.dedupConfig(),O=h(this.cachedStatement("SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1").get(e)?.platform_source),L=this.db.transaction(()=>{let S=[],M=[],m=[],I=this.cachedStatement(`
        INSERT INTO observations
        (memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
         files_read, files_modified, prompt_number, discovery_tokens, agent_type, agent_id, content_hash, created_at, created_at_epoch,
         generated_by_model, metadata, title_norm_key, reinforcement_dates, last_reinforced)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(memory_session_id, content_hash) DO NOTHING
        RETURNING id
      `),f=this.cachedStatement("SELECT id, type, subtitle, facts, concepts FROM observations WHERE memory_session_id = ? AND content_hash = ?");for(let T of r){if(!xt(T.title)){u.debug("DB","Skipping observation with empty title");continue}let y=_.sourceEventKey?"event-"+(0,Ie.createHash)("sha256").update(JSON.stringify([e,_.sourceEventKey,T.title,T.narrative])).digest("hex"):bs(e,T.title,T.narrative);if(y.startsWith("tuple-")){let H=Ft(e,T.title,T.narrative),X=pe(H,T),ue=this.cachedStatement(`SELECT id, type, subtitle, facts, concepts FROM observations
            WHERE memory_session_id = ? AND content_hash IN (?, ?)
              AND title IS ? AND COALESCE(narrative, '') = ?
            ORDER BY content_hash = ? DESC`).all(e,H,X,T.title,T.narrative??"",X).find(Rt=>pe(H,Rt)===X);if(ue){me(this.db,ue.id,g),S.push(ue.id),M.push(!1);continue}}let k=pe(y,T),w=y,ie=f.get(e,k);if(ie){me(this.db,ie.id,g),S.push(ie.id),M.push(!1);continue}let ae=Ke(t,O,T.title,ge(T.agent_id,T.agent_type));if(N.enabled){let H=f.get(e,w);if(H&&pe(y,H)!==k&&(w=k,H=null),H){me(this.db,H.id,g),S.push(H.id),M.push(!1);continue}let X=_.skipTitleDedup?null:vr(this.db,t,ae,T.title);if(X){this.cachedStatement("UPDATE observations SET occurrence_count = occurrence_count + 1 WHERE id = ?").run(X.id),me(this.db,X.id,g),S.push(X.id),M.push(!0);continue}}let Le=()=>I.all(e,t,T.type,T.title,T.subtitle,JSON.stringify(T.facts),T.narrative,JSON.stringify(T.concepts),JSON.stringify(T.files_read),JSON.stringify(T.files_modified),o||null,i,T.agent_type??null,T.agent_id??null,w,E,c,d||null,T.metadata??null,ae,p.dates,p.lastReinforced)[0]??null,j=Le(),Q=j?null:f.get(e,w);if(Q&&w===y&&pe(y,Q)!==k&&(w=k,j=Le(),Q=j?null:f.get(e,w)),j){N.enabled&&this.maintainDedupOnInsert(t,j.id,T.title,N),this.indexObservationFiles(j.id,T.files_read,T.files_modified),S.push(j.id),M.push(!1),m.push(j.id);continue}if(!Q)throw new Error(`storeObservations: ON CONFLICT without existing row for content_hash=${w}`);me(this.db,Q.id,g),S.push(Q.id),M.push(!1)}if(m.length>1){let T=this.cachedStatement("UPDATE observations SET discovery_tokens = ? WHERE id = ?"),y=is(i,m.length);m.forEach((k,w)=>T.run(y[w],k))}let A=null,l=!1;if(n){let T=Cn(r),y=n.files_read??T.files_read,k=n.files_edited??T.files_edited,w=o?this.cachedStatement(`SELECT id, request, investigated, learned, completed, next_steps,
                      files_read, files_edited, notes, discovery_tokens, sync_rev
               FROM session_summaries
               WHERE memory_session_id = ? AND prompt_number = ? AND origin_device_id IS NULL
               ORDER BY id DESC LIMIT 1`).get(e,o):void 0;if(w){let ie=n.request&&n.request.trim()?n.request:w.request??"",ae=n.investigated&&n.investigated.trim()?n.investigated:w.investigated??"",Le=n.learned&&n.learned.trim()?n.learned:w.learned??"",j=n.completed&&n.completed.trim()?n.completed:w.completed??"",Q=n.next_steps??"",H=n.notes&&n.notes.trim()?n.notes:w.notes,X=[...new Set([...Pt(w.files_read),...y])],ue=[...new Set([...Pt(w.files_edited),...k])],Rt=Math.max(w.discovery_tokens??0,i),Dn=ct(w.sync_rev||"0");this.cachedStatement(`
            UPDATE session_summaries SET
              request = ?, investigated = ?, learned = ?, completed = ?, next_steps = ?,
              files_read = ?, files_edited = ?, notes = ?, discovery_tokens = ?,
              created_at = ?, created_at_epoch = ?,
              sync_rev = ?, synced_at = NULL
            WHERE id = ?
          `).run(ie,ae,Le,j,Q,JSON.stringify(X),JSON.stringify(ue),H,Rt,E,c,Dn,w.id),n.request=ie,n.investigated=ae,n.learned=Le,n.completed=j,n.next_steps=Q,n.notes=H,n.files_read=X,n.files_edited=ue,A=w.id,l=!0}else{let ae=this.cachedStatement(`
            INSERT INTO session_summaries
            (memory_session_id, project, request, investigated, learned, completed,
             next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(e,t,n.request,n.investigated,n.learned,n.completed,n.next_steps,JSON.stringify(y),JSON.stringify(k),n.notes,o||null,i,E,c);A=Number(ae.lastInsertRowid)}}return _.committedToolUses?.toolUseIds.length&&this.markCommittedToolUses(_.committedToolUses),{observationIds:S,mergedIntoExisting:M,insertedObservationIds:m,summaryId:A,createdAtEpoch:c,summaryUpdated:l}}).immediate();return this.notifySearchDocumentsSaved(L.observationIds,L.summaryId),se({projects:[t]},"storeObservations",L.summaryUpdated?"removal":"additive"),L}notifySearchDocumentsSaved(e,t=null){for(let r of e)this.notifySearchDocumentSaved("observation",r);t!==null&&this.notifySearchDocumentSaved("summary",t)}notifySearchDocumentSaved(e,t){if(!this.db.inTransaction)try{this.onSearchDocumentSaved?.(e,t)}catch(r){u.warn("SEARCH","Could not notify the search index of a committed document",{kind:e,id:t},r instanceof Error?r:void 0)}}updateDiscoveryTokens(e,t,r){if(e.length===0&&t===null)return;let n=new Set;this.db.transaction(()=>{let o=this.cachedStatement(`UPDATE observations SET discovery_tokens = ?,
        synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END
        WHERE id = ? AND discovery_tokens IS NOT ? RETURNING project, merged_into_project`),i=this.cachedStatement("SELECT 1 FROM observations WHERE id = ?"),a=[...new Set(e)].filter(_=>i.get(_)!=null),d=is(r,a.length);for(let[_,c]of a.entries()){let E=d[_],p=o.all(E,E,c,E);for(let g of p)for(let N of ns(g))n.add(N)}t!==null&&this.cachedStatement(`UPDATE session_summaries SET discovery_tokens = MAX(COALESCE(discovery_tokens, 0), ?),
          synced_at = CASE WHEN COALESCE(discovery_tokens, 0) < ? THEN NULL ELSE synced_at END WHERE id = ?`).run(r,r,t)})(),n.size>0&&se({projects:[...n]},"updateDiscoveryTokens")}getSessionSummariesByIds(e,t={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:n}=t,o=rs(t.limit),i=r==="relevance",a=r==="date_asc"?"ASC":"DESC",d=i?"":`ORDER BY ${J("ss.created_at_epoch")} ${a}, ss.id ${a}`,_=o&&!i?"LIMIT ?":"",c=[JSON.stringify(e)],E=[],p=ve("ss",t,{includeMerged:!0});p&&(E.push(p.sql),c.push(...p.params)),n&&(E.push(`COALESCE(NULLIF(s.platform_source, ''), '${R}') = ?`),c.push(h(n)));let g=E.length>0?`AND ${E.join(" AND ")}`:"";_&&c.push(o);let O=this.db.prepare(`
      SELECT ss.*
      FROM ${ta(t.viewerSearch)}
      WHERE ss.id IN (SELECT value FROM json_each(?)) ${g}
      ${d}
      ${_}
    `).all(...c);if(!i)return O;let D=new Map(O.map(S=>[S.id,S])),L=e.map(S=>D.get(S)).filter(S=>!!S);return o?L.slice(0,o):L}getUserPromptsByIds(e,t={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:n}=t,o=rs(t.limit),i=r==="relevance",a=r==="date_asc"?"ASC":"DESC",d=i?"":`ORDER BY ${J("up.created_at_epoch")} ${a}, up.id ${a}`,_=o&&!i?"LIMIT ?":"",c=[JSON.stringify(e)],E=[];t.viewerSearch&&E.push(we);let p=vt(this.db,t);p&&(E.push(p.sql),c.push(...p.params)),n&&(E.push(`COALESCE(NULLIF(s.platform_source, ''), '${R}') = ?`),c.push(h(n)));let g=E.length>0?`AND ${E.join(" AND ")}`:"";_&&c.push(o);let O=this.db.prepare(`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${R}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id IN (SELECT value FROM json_each(?)) ${g}
      ${d}
      ${_}
    `).all(...c);if(!i)return O;let D=new Map(O.map(S=>[S.id,S])),L=e.map(S=>D.get(S)).filter(S=>!!S);return o?L.slice(0,o):L}getTimelineAroundTimestamp(e,t=10,r=10,n,o,i){return this.getTimelineAroundObservation(null,e,t,r,n,o,i)}getTimelineAroundObservation(e,t,r=10,n=10,o,i,a){let d=i?h(i):void 0,_=q({project:o,projects:a}),c=(m,I,f=!1)=>{let A=[],l=[];if(_.length>0){let T=Y(m,_,{includeMerged:f});A.push(T.sql),l.push(...T.params)}return d&&(A.push(`COALESCE(NULLIF(${I}.platform_source, ''), '${R}') = ?`),l.push(d)),{clause:A.length>0?`AND ${A.join(" AND ")}`:"",params:l}},E=c("o","src",!0),p=c("ss","src",!0),g=c("s","s"),N,O;if(e!==null){let m=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) <= (?, ?) ${E.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,I=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) >= (?, ?) ${E.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let f=this.db.prepare(m).all(t,e,...E.params,r+1),A=this.db.prepare(I).all(t,e,...E.params,n+1);if(f.length===0&&A.length===0)return{observations:[],sessions:[],prompts:[]};N=f.length>0?f[f.length-1].created_at_epoch:t,O=A.length>0?A[A.length-1].created_at_epoch:t}catch(f){return f instanceof Error?u.error("DB","Error getting boundary observations",{project:o},f):u.error("DB","Error getting boundary observations with non-Error",{},new Error(String(f))),{observations:[],sessions:[],prompts:[]}}}else{let m=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch < ? ${E.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,I=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch > ? ${E.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let f=this.db.prepare(m).all(t,...E.params,r),A=this.db.prepare(I).all(t,...E.params,n);N=f.length>0?f[f.length-1].created_at_epoch:t,O=A.length>0?A[A.length-1].created_at_epoch:t}catch(f){return f instanceof Error?u.error("DB","Error getting boundary timestamps",{project:o},f):u.error("DB","Error getting boundary timestamps with non-Error",{},new Error(String(f))),{observations:[],sessions:[],prompts:[]}}}for(let m of[{alias:"ss",from:"session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id",scope:p},{alias:"up",from:"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id",scope:g}])for(let I of[{comparison:"<",order:"DESC",depth:r},{comparison:">",order:"ASC",depth:n}]){if(I.depth===0)continue;let A=this.db.prepare(`
          SELECT ${m.alias}.created_at_epoch
          FROM ${m.from}
          WHERE ${m.alias}.created_at_epoch ${I.comparison} ? ${m.scope.clause}
          ORDER BY ${m.alias}.created_at_epoch ${I.order}
          LIMIT ?
        `).all(t,...m.scope.params,I.depth).at(-1)?.created_at_epoch??t;N=Math.min(N,A),O=Math.max(O,A)}let D=(m,I,f,A)=>this.db.prepare(`
      SELECT * FROM (
        SELECT ${m} FROM ${I}
        WHERE ${f}.created_at_epoch >= ? AND ${f}.created_at_epoch < ? ${A.clause}
        ORDER BY ${f}.created_at_epoch DESC, ${f}.id DESC LIMIT ?
      )
      UNION ALL
      SELECT ${m} FROM ${I}
      WHERE ${f}.created_at_epoch = ? ${A.clause}
      UNION ALL
      SELECT * FROM (
        SELECT ${m} FROM ${I}
        WHERE ${f}.created_at_epoch > ? AND ${f}.created_at_epoch <= ? ${A.clause}
        ORDER BY ${f}.created_at_epoch ASC, ${f}.id ASC LIMIT ?
      )
      ORDER BY created_at_epoch ASC, id ASC
    `).all(N,t,...A.params,r,t,...A.params,t,O,...A.params,n),L=D("o.*","observations o LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id","o",E),S=D("ss.*","session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id","ss",p),M=D(`up.*, s.project, s.memory_session_id, COALESCE(NULLIF(s.platform_source, ''), '${R}') as platform_source`,"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id","up",g);return{observations:L,sessions:S.map(m=>({id:m.id,memory_session_id:m.memory_session_id,project:m.project,request:m.request,completed:m.completed,next_steps:m.next_steps,created_at:m.created_at,created_at_epoch:m.created_at_epoch})),prompts:M.map(m=>({id:m.id,content_session_id:m.content_session_id,prompt_number:m.prompt_number,prompt_text:m.prompt_text,project:m.project,platform_source:m.platform_source,created_at:m.created_at,created_at_epoch:m.created_at_epoch}))}}getOrCreateManualSession(e,t=R){return this.db.transaction(()=>{let r=h(t),n=`manual-${e}-${r}`,o=`manual-content-${e}-${r}`,i=this.db.prepare(`
        SELECT memory_session_id FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?
      `).get(r,o);if(i)return i.memory_session_id;let a=this.db.prepare("SELECT memory_session_id, project, platform_source FROM sdk_sessions WHERE memory_session_id = ?").get(n);if(a?.project===e&&h(a.platform_source)===r)return a.memory_session_id;let _=this.db.prepare("SELECT 1 FROM deleted_memory_sessions WHERE memory_session_id = ?").get(n)||a?`${n}-${(0,Ie.randomUUID)()}`:n,c=this.getSessionDeletedAtEpochMs(r,o),E=new Date(Math.max(Date.now(),(c??-1)+1));return this.db.prepare(`
        INSERT INTO sdk_sessions (memory_session_id, content_session_id, project, platform_source, started_at, started_at_epoch, status)
        VALUES (?, ?, ?, ?, ?, ?, 'active')
      `).run(_,o,e,r,E.toISOString(),E.getTime()),u.info("SESSION","Created manual session",{memorySessionId:_,project:e,platformSource:r}),_}).immediate()}finalizeCachedStatements(){for(let e of this.statementCache.values())e.finalize();this.statementCache.clear()}close(){this.finalizeCachedStatements();try{this.db.close(!0)}catch(e){u.warn("DB","Strict close refused (statements outstanding on this Bun); falling back to lazy close",{},e),this.db.close(!1)}}cachedStatement(e){let t=this.statementCache.get(e);return t||(t=this.db.prepare(e),this.statementCache.set(e,t)),t}importSdkSession(e){let t=h(e.platform_source),r=this.db.prepare(`SELECT id FROM sdk_sessions
       WHERE platform_source = ? AND content_session_id = ?`).get(t,e.content_session_id);if(r)return{imported:!1,id:r.id};let n=e.custom_title??null;if(n!==null&&typeof n!="string")throw new TypeError("Imported custom_title must be a string or null");let o=this.db.prepare(`
      INSERT INTO sdk_sessions (
        content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title,
        started_at, started_at_epoch, completed_at, completed_at_epoch, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);return this.db.transaction(()=>({imported:!0,id:o.run(e.content_session_id,e.memory_session_id,e.project,t,e.user_prompt,n,e.started_at,e.started_at_epoch,e.completed_at,e.completed_at_epoch,e.status).lastInsertRowid}))()}importSessionSummary(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return u.warn("DB","Skipping imported session summary without memory_session_id",{project:typeof e?.project=="string"?e.project:null}),{imported:!1,id:0};let t=this.db.prepare(`SELECT id FROM session_summaries WHERE memory_session_id = ?
        AND request IS ? AND investigated IS ? AND learned IS ? AND completed IS ?
        AND next_steps IS ? AND files_read IS ? AND files_edited IS ? AND notes IS ?
        AND prompt_number IS ? AND created_at_epoch = ?`).get(e.memory_session_id,C(e.request),C(e.investigated),C(e.learned),C(e.completed),C(e.next_steps),C(e.files_read),C(e.files_edited),C(e.notes),e.prompt_number??null,e.created_at_epoch);if(t)return{imported:!1,id:t.id};let n=this.db.prepare(`
      INSERT INTO session_summaries (
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes,
        prompt_number, discovery_tokens, created_at, created_at_epoch, merged_into_project
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.memory_session_id,e.project,C(e.request),C(e.investigated),C(e.learned),C(e.completed),C(e.next_steps),C(e.files_read),C(e.files_edited),C(e.notes),e.prompt_number,e.discovery_tokens||0,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null),o=Number(n.lastInsertRowid);return this.notifySearchDocumentSaved("summary",o),se({projects:ns(e)},"importSessionSummary"),{imported:!0,id:o}}importObservation(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return u.warn("DB","Skipping imported observation without memory_session_id",{title:typeof e?.title=="string"?e.title:null,type:typeof e?.type=="string"?e.type:null}),{imported:!1,id:0};let t=this.db.prepare(`
      SELECT id FROM observations
      WHERE memory_session_id = ? AND text IS ? AND type = ?
        AND title IS ? AND subtitle IS ? AND facts IS ? AND narrative IS ?
        AND concepts IS ? AND files_read IS ? AND files_modified IS ?
        AND prompt_number IS ? AND agent_type IS ?
        AND agent_id IS ? AND created_at_epoch = ?
    `).get(e.memory_session_id,C(e.text),e.type,C(e.title),C(e.subtitle),C(e.facts),C(e.narrative),C(e.concepts),C(e.files_read),C(e.files_modified),e.prompt_number??null,e.agent_type??null,e.agent_id??null,e.created_at_epoch);if(t)return{imported:!1,id:t.id};for(let i of["metadata","generated_by_model","reinforcement_dates","last_reinforced"])if(e[i]!=null&&typeof e[i]!="string")throw new TypeError(`Imported ${i} must be a string or null`);let r=e.occurrence_count??1;if(!Number.isSafeInteger(r)||r<1)throw new TypeError("Imported occurrence_count must be a positive safe integer");let n=this.db.prepare(`
      INSERT INTO observations (
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, agent_type, agent_id,
        created_at, created_at_epoch, merged_into_project,
        metadata, generated_by_model, occurrence_count, reinforcement_dates, last_reinforced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),o=this.db.transaction(()=>{let a=n.run(e.memory_session_id,e.project,C(e.text),e.type,C(e.title),C(e.subtitle),C(e.facts),C(e.narrative),C(e.concepts),C(e.files_read),C(e.files_modified),e.prompt_number,e.discovery_tokens||0,e.agent_type??null,e.agent_id??null,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null,e.metadata??null,e.generated_by_model??null,r,e.reinforcement_dates??null,e.last_reinforced??null).lastInsertRowid;Ds(this.db,a,e.files_read,e.files_modified);let d=this.db.prepare(`SELECT o.title, o.agent_id, o.agent_type, s.platform_source
        FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.id = ?`).get(a);this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?").run(Ke(e.project,d.platform_source,d.title,ge(d.agent_id,d.agent_type)),a);let _=this.dedupConfig();return _.enabled&&this.maintainDedupOnInsert(e.project,a,d.title,_),a})();return this.notifySearchDocumentSaved("observation",o),se({projects:ns(e)},"importObservation"),{imported:!0,id:o}}rebuildObservationsFTSIndex(){this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='observations_fts'").all().length>0&&this.db.run("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')")}importUserPrompt(e){let t=null,r=e.platform_source?h(e.platform_source):void 0;if(typeof e.session_db_id=="number"){let p=this.db.prepare(`
        SELECT id, content_session_id, COALESCE(NULLIF(platform_source, ''), '${R}') as platform_source
        FROM sdk_sessions
        WHERE id = ?
        LIMIT 1
      `).get(e.session_db_id);p&&p.content_session_id===e.content_session_id&&(!r||h(p.platform_source)===r)&&(t=p.id)}t===null&&(t=this.resolvePromptSessionDbId(e.content_session_id,void 0,r));let n=t!==null?"session_db_id = ?":"content_session_id = ?",o=t??e.content_session_id,i=e.native_prompt_id??null,d=(i===null?void 0:this.db.prepare(`
      SELECT id FROM user_prompts WHERE ${n} AND native_prompt_id = ?
    `).get(o,i))??this.db.prepare(`
      SELECT id FROM user_prompts
      WHERE ${n} AND prompt_number = ? AND prompt_text IS ? AND created_at_epoch = ?
        ${i===null?"":"AND native_prompt_id IS NULL"}
    `).get(o,e.prompt_number,C(e.prompt_text),e.created_at_epoch);if(d)return{imported:!1,id:d.id};let c=this.db.prepare(`
      INSERT INTO user_prompts (
        session_db_id, content_session_id, prompt_number, prompt_text,
        created_at, created_at_epoch, native_prompt_id, native_prompt_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(t,e.content_session_id,e.prompt_number,C(e.prompt_text),e.created_at,e.created_at_epoch,e.native_prompt_id??null,e.native_prompt_hash??null),E=Number(c.lastInsertRowid);return this.promptCommitted("importUserPrompt",t,E),{imported:!0,id:E}}};0&&(module.exports={SessionStore,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS,rollupObservationFileLists,splitTurnDiscoveryTokens});
//# sourceMappingURL=SessionStore.js.map
