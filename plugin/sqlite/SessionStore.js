var __CM_FILENAME__ = typeof __filename !== "undefined" ? __filename : require("node:path").resolve(process.argv[1] || "");
var __CM_DIRNAME__ = typeof __dirname !== "undefined" ? __dirname : require("node:path").dirname(__CM_FILENAME__);
var __IMPORT_META_URL__ = require("node:url").pathToFileURL(__CM_FILENAME__).href;
"use strict";var Ot=Object.defineProperty;var Fs=Object.getOwnPropertyDescriptor;var $s=Object.getOwnPropertyNames;var Hs=Object.prototype.hasOwnProperty;var Bs=(t,e)=>{for(var n in e)Ot(t,n,{get:e[n],enumerable:!0})},Ws=(t,e,n,r)=>{if(e&&typeof e=="object"||typeof e=="function")for(let s of $s(e))!Hs.call(t,s)&&s!==n&&Ot(t,s,{get:()=>e[s],enumerable:!(r=Fs(e,s))||r.enumerable});return t};var Gs=t=>Ws(Ot({},"__esModule",{value:!0}),t);var Ma={};Bs(Ma,{SessionStore:()=>un,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS:()=>ks,rollupObservationFileLists:()=>xs,splitTurnDiscoveryTokens:()=>En});module.exports=Gs(Ma);var Xs=new Set,js=0;function se(t,e,n="additive",r){js++;for(let s of Xs)s({scope:t,reason:e,kind:n,...r?{changes:r}:{}})}var dn=require("bun:sqlite"),Ce=require("crypto");var U=require("path"),Nn=require("os"),Ze=require("fs"),On=require("url");var An=require("fs"),Rn=require("os"),Ct=require("path");var b=require("fs"),pn=require("crypto"),H=require("path");var Ks=null;function Vs(t){return(Ks??process.stderr.write.bind(process.stderr))(t)}function me(t){Vs(t)}var Ua=Promise.resolve(!1);var It=process.platform==="win32";function Me(t){return t.replace(/^\uFEFF/,"")}function Lt(t){return JSON.parse(Me(t))}function ye(t){return Lt((0,b.readFileSync)(t,"utf-8"))}function qs(t){(0,b.existsSync)(t)||(0,b.mkdirSync)(t,{recursive:!0})}function mn(t){try{return(0,b.realpathSync)(t)}catch(e){if(e.code!=="ENOENT")throw e;let n=(0,H.dirname)(t);return n===t?t:(0,H.join)(mn(n),(0,H.basename)(t))}}function Ys(t){let e=t,n=new Set;try{for(;(0,b.lstatSync)(e).isSymbolicLink();){let r=(0,H.resolve)(e);if(n.has(r))throw Object.assign(new Error(`Symlink loop at ${e}`),{code:"ELOOP"});n.add(r);try{return(0,b.realpathSync)(e)}catch(s){if(s.code!=="ENOENT")throw s;let o=s instanceof Error?s:new Error(String(s));me(`claude-mem: realpathSync failed for ${e}, resolving symlink manually: ${o.message}
`);let i=(0,b.readlinkSync)(e);e=(0,H.resolve)(mn((0,H.dirname)((0,H.resolve)(e))),i)}}}catch(r){if(r.code!=="ENOENT")throw r}return e}var Js=new Set(["EPERM","EBUSY","EACCES"]),ln=[10,20,40,80,160,320];function zs(t){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,t)}function Qs(t,e,n=b.renameSync,r=It){if(!r)return n(t,e);for(let s=0;;s++)try{n(t,e);return}catch(o){let i=o.code??"";if(s>=ln.length||!Js.has(i))throw o;zs(ln[s])}}function Zs(t,e,n={}){let r=Ys(t);qs((0,H.dirname)(r));let s=(0,H.dirname)(r),o=(0,H.basename)(r),i=(0,H.join)(s,`.${o}.${process.pid}.${(0,pn.randomBytes)(6).toString("hex")}.tmp`),a=n.mode;if(a===void 0)try{a=(0,b.statSync)(r).mode&511}catch{}let _;try{_=a!==void 0?(0,b.openSync)(i,"wx",a):(0,b.openSync)(i,"wx"),a!==void 0&&!It&&(0,b.fchmodSync)(_,a);let c=0;for(;c<e.length;){let d=(0,b.writeSync)(_,e,c,e.length-c);if(d===0)throw new Error(`writeSync stalled at ${c}/${e.length} bytes`);c+=d}if((0,b.fsyncSync)(_),(0,b.closeSync)(_),_=void 0,Qs(i,r),!It){let d;try{d=(0,b.openSync)(s,"r"),(0,b.fsyncSync)(d)}catch(E){let m=E instanceof Error?E:new Error(String(E));me(`claude-mem: directory fsync failed for ${s}: ${m.message}
`)}finally{if(d!==void 0)try{(0,b.closeSync)(d)}catch{}}}}catch(c){if(_!==void 0)try{(0,b.closeSync)(_)}catch{}try{(0,b.unlinkSync)(i)}catch{}throw c}}function j(t,e,n={}){Zs(t,Buffer.from(JSON.stringify(e,null,2)+`
`,"utf-8"),n)}var Tn=require("os"),Sn=require("path");function Y(t,e=process.platform,n=(0,Tn.homedir)()){return typeof t!="string"||t.length===0?t:t==="~"?n:t.startsWith("~/")||e==="win32"&&t.startsWith("~\\")?(0,Sn.join)(n,t.slice(2)):t}var fn=t=>t!==null&&typeof t=="object"&&!Array.isArray(t);function bt(t){let e=t.env;return fn(e)&&Object.keys(e).some(n=>n.startsWith("CLAUDE_MEM_"))?"nested":"flat"}function Ee(t){return bt(t)==="nested"?t.env:t}function gn(t){return bt(t)!=="nested"?t:Object.fromEntries(Object.entries(t).filter(([e])=>!e.startsWith("CLAUDE_MEM_")))}function Dt(){if(process.env.CLAUDE_MEM_DATA_DIR)return Y(process.env.CLAUDE_MEM_DATA_DIR);let t=(0,Ct.join)((0,Rn.homedir)(),".claude-mem"),e=(0,Ct.join)(t,"settings.json");try{if((0,An.existsSync)(e)){let n=ye(e);if(n===null||typeof n!="object"||Array.isArray(n))return t;let r=Ee(n);if(typeof r.CLAUDE_MEM_DATA_DIR=="string"&&r.CLAUDE_MEM_DATA_DIR)return Y(r.CLAUDE_MEM_DATA_DIR)}}catch{}return t}function eo(){return typeof __CM_DIRNAME__<"u"?__CM_DIRNAME__:(0,U.dirname)((0,On.fileURLToPath)(__IMPORT_META_URL__))}var Ya=eo(),x=Dt(),to=(0,U.join)((0,Nn.homedir)(),".claude"),no=process.env.CLAUDE_CONFIG_DIR||to,Ja=(0,U.join)(no,"plugins","marketplaces","thedotmack"),ro=(0,U.join)(x,"logs"),et=(0,U.join)(x,"settings.json"),In="claude-mem.db";var Mt=(0,U.join)(x,In),so=(0,U.join)(x,"observer-sessions"),oe=(0,U.basename)(so);var hn=448;function ve(t){if((0,Ze.mkdirSync)(t,{recursive:!0,mode:hn}),process.platform!=="win32")try{(0,Ze.chmodSync)(t,hn)}catch{}}var yt={dataDir:()=>x,workerPid:()=>(0,U.join)(x,"worker.pid"),workerHeartbeat:()=>(0,U.join)(x,"worker-heartbeat.json"),serverPid:()=>(0,U.join)(x,".server-beta.pid"),serverPort:()=>(0,U.join)(x,".server-beta.port"),serverRuntime:()=>(0,U.join)(x,".server-beta.runtime.json"),settings:()=>(0,U.join)(x,"settings.json"),teamApps:()=>(0,U.join)(x,"teambrain-apps.json"),database:()=>(0,U.join)(x,In),backups:()=>(0,U.join)(x,"backups","auto"),pendingRestore:()=>(0,U.join)(x,"backups","restore-pending.json"),lastRestore:()=>(0,U.join)(x,"backups","last-restore.json"),combinedCerts:()=>(0,U.join)(x,"combined_certs.pem"),transcriptsConfig:()=>(0,U.join)(x,"transcript-watch.json"),transcriptsState:()=>(0,U.join)(x,"transcript-watch-state.json"),corpora:()=>(0,U.join)(x,"corpora"),supervisorRegistry:()=>(0,U.join)(x,"supervisor.json"),envFile:()=>(0,U.join)(x,".env"),logsDir:()=>ro};var B=require("fs"),tt=require("path");var wt=(o=>(o[o.DEBUG=0]="DEBUG",o[o.INFO=1]="INFO",o[o.WARN=2]="WARN",o[o.ERROR=3]="ERROR",o[o.SILENT=4]="SILENT",o))(wt||{});function oo(t){let e=(t||"INFO").toString().toUpperCase(),n=wt[e];return typeof n=="number"?n:1}var vt=null;function ne(t){return t.replace(/\r/g,"\\r").replace(/\n/g,"\\n")}function io(t){return"  "+t.replace(/\r/g,"\\r").replace(/\n(?![ \t]+at )/g,"\\n")}var Ut=class{level=null;useColor;logFilePath=null;logFileInitialized=!1;logFileDate=null;logFd=null;constructor(){this.useColor=process.stdout.isTTY??!1}ensureLogFileInitialized(){let e=new Date().toISOString().split("T")[0];if(this.logFileInitialized&&this.logFileDate===e)return;let n=this.logFileDate!==e;this.closeLogFd(),this.logFileInitialized=!1,this.logFileDate=e;try{let r=yt.logsDir();(0,B.existsSync)(r)||ve(r),this.logFilePath=(0,tt.join)(r,`claude-mem-${e}.log`),this.logFileInitialized=!0}catch(r){n&&console.error("[LOGGER] Failed to initialize log file:",r instanceof Error?r.message:String(r)),this.logFilePath=null}}closeLogFd(){if(this.logFd!==null){try{(0,B.closeSync)(this.logFd)}catch{}this.logFd=null}}appendLine(e,n){if(this.logFd!==null){let r=!1;try{let s=(0,B.fstatSync)(this.logFd),o=(0,B.statSync)(e);r=s.ino===o.ino&&s.dev===o.dev}catch{}r||this.closeLogFd()}this.logFd===null&&((0,B.mkdirSync)((0,tt.dirname)(e),{recursive:!0}),this.logFd=(0,B.openSync)(e,"a"));try{let r=Buffer.from(n,"utf8");for(;r.length>0;){let s=(0,B.writeSync)(this.logFd,r);if(s<=0)throw new Error("log write accepted 0 bytes");r=r.subarray(s)}}catch(r){throw this.closeLogFd(),r}}getLevel(){if(this.level===null)try{let e=yt.settings();if((0,B.existsSync)(e)){let n=Ee(ye(e));this.level=oo(n.CLAUDE_MEM_LOG_LEVEL)}else this.level=1}catch(e){console.error("[LOGGER] Failed to load log level from settings:",e instanceof Error?e.message:String(e)),this.level=1}return this.level}safeStringify(e,n,r=6){let s=new WeakSet,o=(i,a)=>{if(typeof i=="bigint")return`${i}n`;if(i===null||typeof i!="object")return i;let _=i.toJSON,c=typeof _=="function"?_.call(i):i;if(typeof c=="bigint")return`${c}n`;if(c===null||typeof c!="object")return c;if(s.has(c))return"[Circular]";if(a>=r)return Array.isArray(c)?"[Array]":"[Object]";s.add(c);try{if(Array.isArray(c))return c.map(E=>o(E,a+1));let d={};for(let E of Object.keys(c))try{d[E]=o(c[E],a+1)}catch{d[E]="[unreadable]"}return d}finally{s.delete(c)}};try{return JSON.stringify(o(e,0),null,n)??String(e)}catch{return Array.isArray(e)?`[${e.length} items]`:"[unserializable]"}}formatData(e){if(e==null)return"";if(typeof e=="string")return e;if(typeof e=="number"||typeof e=="boolean")return e.toString();if(typeof e=="object"){if(e instanceof Error)return this.getLevel()===0?`${e.message}
${e.stack}`:e.message;if(Array.isArray(e))return`[${e.length} items]`;let n=Object.keys(e);return n.length===0?"{}":n.length<=3?this.safeStringify(e):`{${n.length} keys: ${n.slice(0,3).join(", ")}...}`}return String(e)}formatTool(e,n){if(!n)return e;let r=n;if(typeof n=="string")try{r=JSON.parse(n)}catch{r=n}if(r===null)return e;if(e==="Bash"&&r.command)return`${e}(${r.command})`;if(r.file_path)return`${e}(${r.file_path})`;if(r.notebook_path)return`${e}(${r.notebook_path})`;if(e==="Glob"&&r.pattern)return`${e}(${r.pattern})`;if(e==="Grep"&&r.pattern)return`${e}(${r.pattern})`;if(r.url)return`${e}(${r.url})`;if(r.query)return`${e}(${r.query})`;if(e==="Task"){if(r.subagent_type)return`${e}(${r.subagent_type})`;if(r.description)return`${e}(${r.description})`}return e==="Skill"&&r.skill?`${e}(${r.skill})`:e==="LSP"&&r.operation?`${e}(${r.operation})`:e}formatTimestamp(e){let n=e.getFullYear(),r=String(e.getMonth()+1).padStart(2,"0"),s=String(e.getDate()).padStart(2,"0"),o=String(e.getHours()).padStart(2,"0"),i=String(e.getMinutes()).padStart(2,"0"),a=String(e.getSeconds()).padStart(2,"0"),_=String(e.getMilliseconds()).padStart(3,"0");return`${n}-${r}-${s} ${o}:${i}:${a}.${_}`}log(e,n,r,s,o){if(e<this.getLevel())return;this.ensureLogFileInitialized();let i=this.formatTimestamp(new Date),a=wt[e].padEnd(5),_=n.padEnd(6),c="";s?.correlationId?c=`[${ne(String(s.correlationId))}] `:s?.sessionId&&(c=`[session-${ne(String(s.sessionId))}] `);let d="";o!=null&&(o instanceof Error?(d=` ${ne(o.message)}`,this.getLevel()===0&&o.stack&&(d+=`
${io(o.stack)}`)):this.getLevel()===0&&typeof o=="object"?d=`
`+this.safeStringify(o,2):d=" "+ne(this.formatData(o)));let E="";if(s){let{sessionId:T,memorySessionId:R,correlationId:N,...O}=s;Object.keys(O).length>0&&(E=` {${Object.entries(O).map(([g,D])=>typeof D!="object"||D===null||D instanceof Error||D instanceof Date?`${ne(g)}=${ne(String(D))}`:`${ne(g)}=${ne(Array.isArray(D)?this.safeStringify(D):this.formatData(D))}`).join(", ")}}`)}let m=`[${i}] [${a}] [${_}] ${c}${ne(r)}${E}${d}`;if(this.logFilePath)try{this.appendLine(this.logFilePath,m+`
`)}catch(T){let R=T instanceof Error?T:new Error(String(T));me(`[LOGGER] Failed to write to log file: ${R.message}
${R.stack??""}
`)}else me(m+`
`)}debug(e,n,r,s){this.log(0,e,n,r,s)}info(e,n,r,s){this.log(1,e,n,r,s)}warn(e,n,r,s){this.log(2,e,n,r,s)}setErrorSink(e){vt=e}error(e,n,r,s){this.log(3,e,n,r,s),this.routeErrorToSink(n,r,s)}routeErrorToSink(e,n,r){try{if(!vt||!(r instanceof Error))return;vt(r)}catch{}}dataIn(e,n,r,s){this.info(e,`\u2192 ${n}`,r,s)}dataOut(e,n,r,s){this.info(e,`\u2190 ${n}`,r,s)}success(e,n,r,s){this.info(e,`\u2713 ${n}`,r,s)}failure(e,n,r,s){this.error(e,`\u2717 ${n}`,r,s)}},l=new Ut;var Ln=require("node:crypto");function bn(t,e,n,r){return"history-"+(0,Ln.createHash)("sha256").update(JSON.stringify([t,e,n,r])).digest("hex")}function Cn(t,e){return e===t||e.startsWith(t+"-")}function Z(t){let e=t.projects?.length?t.projects:t.project?[t.project]:[];return[...new Set(e.filter(n=>n.trim().length>0))]}function ee(t,e,n){let r=e.map(()=>"?").join(",");return n.includeMerged?{sql:`(${t}.project COLLATE NOCASE IN (${r}) OR ${t}.merged_into_project COLLATE NOCASE IN (${r}))`,params:[...e,...e]}:{sql:`${t}.project COLLATE NOCASE IN (${r})`,params:[...e]}}function Ue(t){return t.replace(/[A-Z]/g,e=>e.toLowerCase())}function we(t,e,{includeStoredSpellings:n=!0}={}){let r=Z({projects:e});return r.length===0?[]:t.transaction(()=>{let s=new Set(r),o=new Set(r.map(Ue));for(;;){let i=!1;for(let a of ao(t,[...s],n)){let _=Ue(a);(n||!o.has(_))&&s.add(a),o.has(_)||(o.add(_),i=!0)}if(!i)return[...s]}})()}function ao(t,e,n){let r=e.map((i,a)=>`?${a+1}`).join(","),s=n?[`SELECT DISTINCT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT project FROM observations WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT project FROM session_summaries WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${r})`]:[];s.push(`SELECT candidates.key FROM (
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
      )`);let o=t.prepare(s.join(" UNION "));try{return o.all(...e).map(a=>a.key)}finally{o.finalize()}}function ke(t,e,n){let r=Z(e);if(r.length>0)return ee(t,r,n);if(e.viewerSearch)return{sql:`${t}.project != ?`,params:[oe]}}function kt(t,e){let n=e.viewerSearch?we(t,Z(e)):e.projects;return ke("s",{...e,projects:n},{includeMerged:!1})}var ie=1e12;function P(t){return`CASE WHEN ${t} < ${ie} THEN ${t} * 1000 ELSE ${t} END`}var xt=P("up.created_at_epoch"),Dn=`(${xt} + ${1e4})`;function Mn(t){let e=t==="seconds",n=e?`(${xt} / 1000.0)`:xt,r=e?`(${Dn} / 1000.0)`:Dn;return`
    SELECT 1
    FROM user_prompts duplicate
    WHERE duplicate.native_prompt_id IS NULL
      AND duplicate.session_db_id = up.session_db_id
      AND duplicate.prompt_text = up.prompt_text
      AND duplicate.created_at_epoch ${e?"<":">="} ${ie}
      AND duplicate.created_at_epoch BETWEEN ${n} AND ${r}
      AND (duplicate.created_at_epoch > ${n} OR duplicate.id > up.id)`}var xe=`
  (up.native_prompt_id IS NOT NULL OR NOT EXISTS (
    ${Mn("milliseconds")}
    UNION ALL
    ${Mn("seconds")}
  ))
`;var _o={hasToolError:!1,validationIssueCount:0};function Eo(t){let e=t;if(typeof e=="string"){if(!e.trim())return null;try{e=JSON.parse(e)}catch{return null}}return e===null||typeof e!="object"||Array.isArray(e)?null:e}function uo(t){return typeof t=="number"&&Number.isSafeInteger(t)&&t>0?t:0}function Pt(t){let e=`${t}.metadata`,n=`json_extract(${e}, '$.validationIssueCount')`;return`(CASE WHEN json_valid(${e}) THEN (
    CASE WHEN json_type(${e}) = 'object' THEN (
      (json_type(${e}, '$.is_error') = 'true' AND json_extract(${e}, '$.is_error') = 1)
      OR (json_type(${e}, '$.validationIssues') = 'array' AND json_array_length(${e}, '$.validationIssues') > 0)
      OR (
        json_type(${e}, '$.validationIssueCount') IN ('integer', 'real')
        AND ${n} > 0
        AND ${n} <= ${Number.MAX_SAFE_INTEGER}
        AND CAST(${n} AS INTEGER) = ${n}
      )
    ) ELSE 0 END
  ) ELSE 0 END)`}function Ft(t){let e=Eo(t);if(!e)return{..._o};let n=Array.isArray(e.validationIssues)?e.validationIssues.length:0,r=n>0?n:uo(e.validationIssueCount);return{hasToolError:e.is_error===!0||r>0,validationIssueCount:r}}var nt=require("crypto");function $t(t){return typeof t=="string"&&t.trim()!==""}function vn(t,e,n){let r=[t||"",e||"",n||""];return r.some(s=>s.includes("\0"))?"tuple-"+(0,nt.createHash)("sha256").update(JSON.stringify(r)).digest("hex"):Ht(t,e,n)}function Ht(t,e,n){return(0,nt.createHash)("sha256").update([t||"",e||"",n||""].join("\0")).digest("hex").slice(0,16)}function yn(t){if(typeof t!="string")return t??[];try{return JSON.parse(t)}catch{return t}}function Te(t,e){return"details-"+(0,nt.createHash)("sha256").update(JSON.stringify([t,e.type,e.subtitle??null,yn(e.facts),yn(e.concepts)])).digest("hex")}function Bt(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e:[String(e)]}catch(e){return l.debug("DB","File list is not JSON; treating value as a single path",{value:t},e instanceof Error?e:new Error(String(e))),[t]}}function Un(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(n=>typeof n=="string"&&n.length>0):[]}catch{return[]}}function wn(t,e,n,r){t.prepare("DELETE FROM observation_files WHERE observation_id = ?").run(e);let s=new Set([...Un(n),...Un(r)]);if(s.size===0)return;let o=t.prepare("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of s)o.run(i,e)}function kn(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(n=>typeof n=="string"&&n.length>0):[]}catch{return[]}}function Wt(t=new Date){return t.toISOString().slice(0,10)}function xn(t,e=new Date,n=10){let r=Wt(e);if(t.includes(r))return t;let s=[...t,r];return s.length>n?s.slice(s.length-n):s}function Pn(t){let e=Wt(new Date(t));return{dates:JSON.stringify([e]),lastReinforced:e}}function Se(t,e,n=new Date){let r=t.prepare("SELECT reinforcement_dates FROM observations WHERE id = ?").get(e);if(!r)return!1;let s=kn(r.reinforcement_dates),o=xn(s,n);return o===s?!1:(t.prepare("UPDATE observations SET reinforcement_dates = ?, last_reinforced = ? WHERE id = ?").run(JSON.stringify(o),o[o.length-1],e),!0)}var Hn=require("crypto");var f="claude";function lo(t){return["antigravity-cli","antigravity","antigravity-ide","agy"].includes(t)}function po(t){return t.trim().toLowerCase().replace(/\s+/g,"-")}function I(t){if(!t)return f;let e=po(t);return e?e==="transcript"||e.includes("codex")?"codex":e.includes("cursor")?"cursor":e.includes("claude")?"claude":e.includes("kimi")?"kimi":e==="pi-mono"?"pi":lo(e)||e.startsWith("antigravity-")?"antigravity-cli":e:f}function Fn(t){let e=["claude","codex","antigravity-cli","cursor","kimi"];return[...t].sort((n,r)=>{let s=e.indexOf(n),o=e.indexOf(r);return s!==-1||o!==-1?s===-1?1:o===-1?-1:s-o:n.localeCompare(r)})}var mo=new Set(["dumb_search","claude_mem_search","claude_mem_timeline","claude_mem_get_observations","mem_search","search","timeline","get_observations","get_summaries","get_tool_uses","get_transcript_segment","reobserve_transcript","save_meta_observation","session_start_context","observation_search","observation_context","memory_search","memory_context","get_review_stack","import_review_cards"]),To=/(?:^|[-_:./])(?:claude[-_]mem|mcp[-_]search|cmem)(?:$|[-_:./])/i;function So(t){return To.test(t)}function fo(t){if(!t.startsWith("mcp__"))return null;let e=t.split("__");return e.length<3||!So(e[1])?null:e.slice(2).join("__")}function Gt(t){if(!t)return!1;if(t.startsWith("memory_")||t==="claude_mem_search"||t==="claude_mem_timeline"||t==="claude_mem_get_observations"||t==="dumb_search"||t==="mem_search"||t==="get_summaries"||t==="get_transcript_segment"||t==="reobserve_transcript"||t==="save_meta_observation"||t==="get_review_stack"||t==="import_review_cards")return!0;let e=fo(t);return e!==null&&mo.has(e)}var go=64*1024;function $n(t,e=go){let n=Buffer.byteLength(t,"utf8");if(n<=e)return t;let r=Buffer.allocUnsafe(e),s=r.write(t,"utf8");return`${r.subarray(0,s).toString("utf8")}\u2026[truncated: ${n} bytes]`}function Ao(t,e,n){return(0,Hn.createHash)("sha256").update(t||"").update("\0").update(e||"").update("\0").update(n||"").digest("hex").slice(0,16)}function Bn(t){t.run(`
    CREATE TABLE IF NOT EXISTS tool_uses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_use_id TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      memory_session_id TEXT,
      session_db_id INTEGER,
      project TEXT NOT NULL,
      platform_source TEXT NOT NULL DEFAULT '${f}',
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
  `),t.transaction(()=>{let n=t.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_uses'").get(),r=/UNIQUE\s*\(\s*content_session_id\s*,\s*tool_use_id\s*\)/i;if(!r.test(n.sql))return;let s=t.query(`SELECT sql FROM sqlite_master
      WHERE tbl_name = 'tool_uses' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all(),o=t.query("SELECT seq FROM sqlite_sequence WHERE name = 'tool_uses'").get();t.run(n.sql.replace(/^CREATE TABLE\s+(?:"tool_uses"|tool_uses)\s*\(/i,"CREATE TABLE tool_uses_platform_new (").replace(r,"UNIQUE(platform_source, content_session_id, tool_use_id)")),t.run("INSERT INTO tool_uses_platform_new SELECT * FROM tool_uses"),t.run("DROP TABLE tool_uses"),t.run("ALTER TABLE tool_uses_platform_new RENAME TO tool_uses");for(let i of s)t.run(i.sql);o&&t.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tool_uses'",[o.seq])}).immediate(),t.query("PRAGMA table_info(tool_uses)").all().some(n=>n.name==="mcp_tool_name")||t.run("ALTER TABLE tool_uses ADD COLUMN mcp_tool_name TEXT"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project ON tool_uses(project)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project_nocase_created ON tool_uses(project COLLATE NOCASE, created_at_epoch DESC, id DESC)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_memory_session ON tool_uses(memory_session_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_content_session ON tool_uses(content_session_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_session_db_id ON tool_uses(session_db_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_tool_name ON tool_uses(tool_name)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_created_at_epoch ON tool_uses(created_at_epoch)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_observation_id ON tool_uses(observation_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_or_generation_id ON tool_uses(or_generation_id)")}function Wn(t,e){if(!e.toolUseId||!e.contentSessionId||!e.toolName||Gt(e.toolName))return null;let n=e.createdAtEpoch??Date.now(),r=new Date(n).toISOString(),s=Ao(e.toolName,e.toolInput,e.toolResponse),o=e.toolInput!=null?$n(e.toolInput):null,i=e.toolResponse!=null?$n(e.toolResponse):null,a=t.prepare(`
    INSERT INTO tool_uses (
      tool_use_id, content_session_id, memory_session_id, session_db_id, project,
      platform_source, tool_name, tool_input, tool_response, cwd, prompt_number,
      agent_type, agent_id, or_generation_id, or_session_id, content_hash,
      mcp_tool_name, created_at, created_at_epoch
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      mcp_tool_name     = COALESCE(excluded.mcp_tool_name, tool_uses.mcp_tool_name),
      content_hash      = excluded.content_hash
    RETURNING id
  `).all(e.toolUseId,e.contentSessionId,e.memorySessionId??null,e.sessionDbId??null,e.project??"",I(e.platformSource),e.toolName,o,i,e.cwd??null,e.promptNumber??null,e.agentType??null,e.agentId??null,e.orGenerationId??null,e.orSessionId??null,s,e.mcpToolName??null,r,n)[0]??null;return a?a.id:null}function Gn(t,e){let n=e.toolUseIds.filter(o=>typeof o=="string"&&o.length>0);if(n.length===0)return 0;let r=n.map(()=>"?").join(","),s=t.prepare(`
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
  `).run(e.observationId,e.memorySessionId??null,e.memorySessionId??null,e.contentSessionId,I(e.platformSource),...n,e.observationId);return Number(s.changes??0)}function Xn(t){return t?{clause:`COALESCE(NULLIF(platform_source, ''), '${f}') = ?`,param:I(t)}:null}var Ro=100;function jn(t,e,n={}){let r=[],s=[];for(let E of e){if(typeof E=="number"&&Number.isInteger(E)){r.push(E);continue}if(typeof E=="string"&&E.trim().length>0){let m=Number(E);Number.isInteger(m)&&String(m)===E.trim()&&r.push(m),s.push(E.trim())}}if(r.length===0&&s.length===0)return[];let o=[],i=[];r.length>0&&(o.push(`id IN (${r.map(()=>"?").join(",")})`),i.push(...r)),s.length>0&&(o.push(`tool_use_id IN (${s.map(()=>"?").join(",")})`),i.push(...s));let a=[`(${o.join(" OR ")})`],_=Z(n);if(_.length){let E=ee("tool_uses",_,{includeMerged:!1});a.push(E.sql),i.push(...E.params)}n.contentSessionId&&(a.push("content_session_id = ?"),i.push(n.contentSessionId));let c=Xn(n.platformSource);c&&(a.push(c.clause),i.push(c.param));let d=n.limit&&n.limit>0?Math.floor(n.limit):Ro;return t.prepare(`
    SELECT * FROM tool_uses
    WHERE ${a.join(" AND ")}
    ORDER BY created_at_epoch DESC
    LIMIT ${d}
  `).all(...i)}function Kn(t,e={}){return qn(t,e,"*")}function Vn(t,e={}){return qn(t,e,`
    id, tool_use_id, tool_name, project, content_session_id, memory_session_id,
    platform_source, agent_id, agent_type, observation_id, or_generation_id,
    or_session_id, prompt_number, created_at, created_at_epoch,
    COALESCE(length(CAST(tool_input AS BLOB)), 0) AS tool_input_bytes,
    COALESCE(length(CAST(tool_response AS BLOB)), 0) AS tool_response_bytes
  `)}function qn(t,e,n){let r=[],s=[];if(e.project&&(r.push("project COLLATE NOCASE = ?"),s.push(e.project)),e.contentSessionId&&(r.push("content_session_id = ?"),s.push(e.contentSessionId)),e.memorySessionId&&(r.push("memory_session_id = ?"),s.push(e.memorySessionId)),typeof e.sessionDbId=="number"&&(r.push("session_db_id = ?"),s.push(e.sessionDbId)),e.toolName){let d=Array.isArray(e.toolName)?e.toolName:[e.toolName];d.length>0&&(r.push(`tool_name IN (${d.map(()=>"?").join(",")})`),s.push(...d))}e.agentId&&(r.push("agent_id = ?"),s.push(e.agentId));let o=Xn(e.platformSource);o&&(r.push(o.clause),s.push(o.param)),typeof e.dateStart=="number"&&(r.push("created_at_epoch >= ?"),s.push(e.dateStart)),typeof e.dateEnd=="number"&&(r.push("created_at_epoch <= ?"),s.push(e.dateEnd));let i=r.length>0?`WHERE ${r.join(" AND ")}`:"",a=e.orderBy==="date_asc"?"ASC":"DESC",_=Math.min(Math.max(Math.floor(e.limit??50),1),500),c=Math.max(Math.floor(e.offset??0),0);return t.prepare(`
    SELECT ${n} FROM tool_uses
    ${i}
    ORDER BY created_at_epoch ${a}, id ${a}
    LIMIT ${_} OFFSET ${c}
  `).all(...s)}function Yn(t,e={}){let n=[],r=[];e.project&&(n.push("project COLLATE NOCASE = ?"),r.push(e.project)),e.contentSessionId&&(n.push("content_session_id = ?"),r.push(e.contentSessionId)),e.agentId&&(n.push("agent_id = ?"),r.push(e.agentId)),typeof e.dateStart=="number"&&(n.push("created_at_epoch >= ?"),r.push(e.dateStart)),typeof e.dateEnd=="number"&&(n.push("created_at_epoch <= ?"),r.push(e.dateEnd));let s=n.length>0?`WHERE ${n.join(" AND ")}`:"";return t.prepare(`
    SELECT tool_name, COUNT(DISTINCT tool_use_id) AS uses
    FROM tool_uses
    ${s}
    GROUP BY tool_name
    ORDER BY uses DESC, tool_name ASC
  `).all(...r)}function Jn(t){t.run(`CREATE TABLE IF NOT EXISTS remote_deliverable_reviews (
    platform_source TEXT NOT NULL, content_session_id TEXT NOT NULL, card_key TEXT PRIMARY KEY
  )`),t.run("CREATE INDEX IF NOT EXISTS idx_remote_deliverable_reviews_session ON remote_deliverable_reviews(platform_source, content_session_id)"),t.run(`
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
  `),t.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_deliverables_session_copy ON deliverables(platform_source, content_session_id, bucket_path)"),t.run("CREATE INDEX IF NOT EXISTS idx_deliverables_project ON deliverables(project COLLATE NOCASE, created_at_epoch)"),t.run("CREATE INDEX IF NOT EXISTS idx_deliverables_created ON deliverables(created_at_epoch DESC)"),t.run(`CREATE TABLE IF NOT EXISTS deliverable_review_files (
    deliverable_id INTEGER PRIMARY KEY REFERENCES deliverables(id) ON DELETE CASCADE,
    card_key TEXT NOT NULL UNIQUE,
    preview_due INTEGER
  )`),t.run("CREATE INDEX IF NOT EXISTS idx_deliverable_review_previews ON deliverable_review_files(preview_due) WHERE preview_due IS NOT NULL"),t.run("CREATE TABLE IF NOT EXISTS deliverable_review_backfill (singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_id INTEGER NOT NULL)")}function zn(t,e){let n=e.createdAtEpoch??Date.now(),r=t.prepare(`
    INSERT OR IGNORE INTO deliverables (
      project, content_session_id, platform_source, agent_id, title, kind, source_path, bucket_path, bytes, sha256,
      declared, list_name, field, tool_use_id, occurred_at_epoch, created_at, created_at_epoch
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(e.project,e.contentSessionId,e.platformSource,e.agentId??null,e.title,e.kind,e.sourcePath,e.bucketPath,e.bytes,e.sha256,e.declared?1:0,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,new Date(n).toISOString(),n);if(r.changes>0){let o=Number(r.lastInsertRowid);return l.debug("DB","Deliverable recorded",{id:o,project:e.project,bucketPath:e.bucketPath}),{id:o,inserted:!0}}return e.declared&&t.prepare(`
      UPDATE deliverables SET declared = 1, title = ?, kind = ?, agent_id = ?,
        source_path = ?, list_name = ?, field = ?, tool_use_id = ?, occurred_at_epoch = ?
      WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ? AND declared = 0
    `).run(e.title,e.kind,e.agentId??null,e.sourcePath,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,e.platformSource,e.contentSessionId,e.bucketPath),{id:t.prepare("SELECT id FROM deliverables WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ?").get(e.platformSource,e.contentSessionId,e.bucketPath)?.id??0,inserted:!1}}function Qn(t,e){return!Number.isSafeInteger(e)||e<1?null:t.prepare("SELECT * FROM deliverables WHERE id = ?").get(e)??null}var Et=require("fs");var K=require("fs"),V=require("path"),He=require("os");var rt={HEALTH_CHECK:3e3,API_REQUEST:3e4,SESSION_INIT_HOOK_CAP:15e3,SESSION_INIT_REQUEST:1e4,SESSION_INIT_REQUEST_MAX:14e3,HOOK_READINESS_WAIT:1e4,POST_SPAWN_WAIT:15e3,READINESS_WAIT:3e4,PORT_IN_USE_WAIT:3e3,POWERSHELL_COMMAND:1e4,WINDOWS_MULTIPLIER:1.5};function ho(t=process.platform){return t==="win32"?8e3:5e3}function Zn(t=process.platform){return rt.SESSION_INIT_HOOK_CAP-ho(t)}function er(t){return process.platform==="win32"?Math.round(t*rt.WINDOWS_MULTIPLIER):t}var ur=require("util");var Xt={timeoutMs:6e5,maxOutputTokens:16e3};function tr(t){try{return new URL(t).hostname.toLowerCase()==="openrouter.ai"}catch{return!1}}var nr=require("crypto"),st=require("fs"),rr=require("os"),ue=require("path");var No=37700,Oo=37877,Io="37777",Lo=77,sr=37954;function or(){return process.env.CLAUDE_MEM_DATA_DIR||(0,ue.join)((0,rr.homedir)(),".claude-mem")}function ir(t){let e=(0,ue.join)(Y(t),"settings.json");if(!(0,st.existsSync)(e))return null;try{let n=JSON.parse((0,st.readFileSync)(e,"utf8").replace(/^\uFEFF/,"")),r=n.env;return r&&typeof r=="object"&&!Array.isArray(r)&&Object.keys(r).some(s=>s.startsWith("CLAUDE_MEM_"))?r:n}catch{return null}}function bo(t){return String(ir(t)?.CLAUDE_MEM_WORKER_PORT??"").trim()===Io}function Co(t){let e=ir(t);return["CLAUDE_MEM_SERVER_URL","CLAUDE_MEM_SERVER_BETA_URL"].some(n=>{let r=e?.[n];if(typeof r!="string")return!1;try{return new URL(r).port===String(sr)}catch{return!1}})}function ar(t=or(),e={}){let n=e.platform??process.platform,r=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;if(r!==null)return(r%100+100)%100;if(n==="win32"&&bo(t))return Lo;let s=Y(t,n),o=n==="win32"?ue.win32.resolve(s):(0,ue.resolve)(s);return n==="win32"&&(o=o.toLowerCase()),(0,nr.createHash)("sha256").update(o,"utf8").digest().readUInt32BE(0)%100}function ot(t,e){return No+ar(t,e)}function cr(t){if(typeof t!="string"&&typeof t!="number")return null;let e=String(t).trim();if(!/^\d+$/.test(e))return null;let n=Number(e);return!Number.isInteger(n)||n<1||n>65535?null:n}function it(t=or(),e={}){let n=e.platform??process.platform,r=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;return n==="win32"&&r===null&&Co(t)?sr:Oo+ar(t,e)}var Do="security_alert",Mo="sync-hub.black-pond-afbb.workers.dev",yo="ziczmqtpmaxbornfghye.supabase.co",vo="https://sync.cmem.ai",Uo=new Set(["xiaomi/mimo-v2-flash:free","cohere/north-mini-code:free","meta/muse-ember-1.1:free"]);function Pe(t){return typeof t=="boolean"?String(t):t}var wo=new Set(["claude-haiku-4-5-20251001","claude-haiku-4-5"]),ko=new Set(["claude-sonnet-4-5","claude-sonnet-4-6"]);function xo(t){let e=process.env.CLAUDE_MEM_ENV_FILE??(0,V.join)((0,V.dirname)(t),".env");try{return(0,K.existsSync)(e)?!!(0,ur.parseEnv)(Me((0,K.readFileSync)(e,"utf-8"))).ANTHROPIC_BASE_URL:!1}catch{return!0}}function Po(t,e){let n=t.CLAUDE_MEM_MODEL;if(typeof n!="string")return null;let r=n.trim(),s=wo.has(r)?"haiku":ko.has(r)?"sonnet":null;return s===null?null:(typeof t.CLAUDE_MEM_CLAUDE_AUTH_METHOD=="string"?t.CLAUDE_MEM_CLAUDE_AUTH_METHOD.trim():"")!=="gateway"&&!xo(e)?s:null}function Fo(t){let e=t.CLAUDE_MEM_OPENROUTER_MODEL;if(typeof e!="string"||!Uo.has(e.trim()))return!1;let n=typeof t.CLAUDE_MEM_OPENROUTER_BASE_URL=="string"?t.CLAUDE_MEM_OPENROUTER_BASE_URL.trim():"";return n===""||tr(n)}var _r=18e4,dr=[{key:"CLAUDE_MEM_LLM_TIMEOUT_MS",legacy:"30000",markerTag:"llm-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS",legacy:"30000",markerTag:"field-optimize-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_MEDIA_CAPTURE_ENABLED",legacy:"false",markerTag:"media-capture-default-on-v1",unit:"",applyOnlyWhenSaved:!0},{key:"CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS",legacy:"400000",markerTag:"observer-max-conversation-chars-v1",unit:" chars",applyOnlyWhenSaved:!1}];function $e(t,e){return(0,V.join)((0,V.dirname)(t),`.${(0,V.basename)(t)}.${e}`)}function te(t,e){try{(0,K.writeFileSync)($e(t,e),new Date().toISOString(),{encoding:"utf-8",mode:384})}catch{}}var at=new Set,fe="search-by-meaning-migrated-v1",Fe="search-cosine-distance-migrated-v1",jt=new Set;function Er(t,e=console.warn){jt.has(t)||(jt.add(t),e(`[SETTINGS] CLAUDE_MEM_CHROMA_MODE=remote is no longer supported; search by meaning is disabled (${t}). Set CLAUDE_MEM_SEARCH_BY_MEANING=true to use the local in-process index instead.`))}function $o(t){if(typeof t!="string")return null;let e=t.trim();if(e.length===0)return null;try{let n=new URL(e).hostname;if(n===Mo||n===yo)return vo}catch{return null}return null}var ge=class{static DEFAULTS={CLAUDE_MEM_SKILLS_DISABLED:"",CLAUDE_MEM_HOOKS_MODULE_DISABLED:"false",CLAUDE_MEM_LAUNCHER:"auto",CLAUDE_MEM_MEMORY_SEARCH_HOOK_ENABLED:"true",CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED:"true",CLAUDE_MEM_MEMORY_WATCH_ROOTS:"",CLAUDE_MEM_MODEL:"haiku",CLAUDE_MEM_CONTEXT_OBSERVATIONS:"50",CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES:"false",CLAUDE_MEM_CONTEXT_PROJECTS:"current",CLAUDE_MEM_WORKER_PORT:String(ot()),CLAUDE_MEM_WORKER_HOST:"127.0.0.1",CLAUDE_MEM_WORKER_URL:"",CLAUDE_MEM_WORKER_INGEST_TOKEN:"",CLAUDE_MEM_WORKER_INGEST_MAX_BYTES:"5242880",CLAUDE_MEM_HOOK_SPOOL_TRANSPORT:"auto",CLAUDE_MEM_ALLOWED_ORIGINS:"",CLAUDE_MEM_PUBLIC_URL:"",CLAUDE_MEM_API_TIMEOUT_MS:String(er(rt.API_REQUEST)),CLAUDE_MEM_SESSION_INIT_TIMEOUT_MS:String(Zn()),CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS:"250",CLAUDE_MEM_IDLE_EXIT_SEC:"0",CLAUDE_MEM_SKIP_TOOLS:"ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion",CLAUDE_MEM_SKIP_BASH_PATTERNS:"",CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT:"false",CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS:"false",CLAUDE_MEM_SKIP_SUBAGENT_CONTEXT:"false",CLAUDE_MEM_SKIP_AGENT_TYPES:"",CLAUDE_MEM_CAPTURE_ADVISOR_CALLS:"false",CLAUDE_MEM_DELIVERABLES_ENABLED:"true",CLAUDE_MEM_PROVIDER:"claude",CLAUDE_MEM_PROVIDER_BY_SOURCE:"",CLAUDE_MEM_OBSERVER_ENABLED:"true",CLAUDE_MEM_OBSERVER_ACCOUNT:"",CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:"true",CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS:"false",CLAUDE_MEM_MEDIA_INFERENCE_ENABLED:"false",CLAUDE_MEM_CODEX_MODEL:"",CLAUDE_MEM_CODEX_PATH:"codex",CLAUDE_MEM_CODEX_REASONING_EFFORT:"low",CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_SIZE:"8",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS:"32000",CLAUDE_MEM_CLAUDE_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_CLAUDE_AUTH_METHOD:"subscription",CLAUDE_MEM_GEMINI_API_KEY:"",CLAUDE_MEM_GEMINI_API_KEYS:"",CLAUDE_MEM_GEMINI_MODEL:"gemini-flash-latest",CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED:"true",CLAUDE_MEM_OPENROUTER_API_KEY:"",CLAUDE_MEM_OPENROUTER_API_KEYS:"",CLAUDE_MEM_OPENROUTER_MODEL:"nvidia/nemotron-3.5-super-vl:free",CLAUDE_MEM_OPENROUTER_BASE_URL:"",CLAUDE_MEM_OPENROUTER_TEMPERATURE:"",CLAUDE_MEM_OPENROUTER_SITE_URL:"",CLAUDE_MEM_OPENROUTER_APP_NAME:"claude-mem",CLAUDE_MEM_OPENROUTER_EXTRA_BODY:"",CLAUDE_MEM_OPENROUTER_REASONING_EFFORT:"",CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION:"false",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST:"false",CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING:"",CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY:"",CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_PROFILES:"",CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE:"",CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER:"claude",CLAUDE_MEM_QUOTA_FALLBACK_MODEL:"",CLAUDE_MEM_QUOTA_FALLBACK_AUTH_METHOD:"",CLAUDE_MEM_QUOTA_ALLOW_EXTRA_USAGE:"false",CLAUDE_MEM_QUOTA_THRESHOLD_FIVE_HOUR:"0.95",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_OPUS:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_SONNET:"0.92",CLAUDE_MEM_QUOTA_THRESHOLD_OVERAGE:"0.95",CLAUDE_MEM_DATA_DIR:(0,V.join)((0,He.homedir)(),".claude-mem"),CLAUDE_MEM_LOG_LEVEL:"INFO",CLAUDE_CODE_PATH:"",CLAUDE_MEM_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_MODE:"code",CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS:"false",CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS:"false",CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES:"",CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_CONTEXT_FULL_COUNT:"0",CLAUDE_MEM_CONTEXT_FULL_FIELD:"narrative",CLAUDE_MEM_CONTEXT_SESSION_COUNT:"10",CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY:"true",CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE:"false",CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY:"true",CLAUDE_MEM_BRANCH_SCOPED_MEMORY:"true",CLAUDE_MEM_REINFORCE_ALPHA:"0",CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT:"true",CLAUDE_MEM_WELCOME_HINT_ENABLED:"true",CLAUDE_MEM_WORK_STATE_ENABLED:"true",CLAUDE_MEM_WORK_STATE_BATCH_ENABLED:"false",CLAUDE_MEM_COMPACTION_NOTE_ENABLED:"false",CLAUDE_MEM_ENRICH_ALL_TOOLS:"false",CLAUDE_MEM_AUTO_CLEAR_ENABLED:"false",CLAUDE_MEM_AUTO_CLEAR_PERCENT:"40",CLAUDE_MEM_FILE_READ_GATE_ENABLED:"true",CLAUDE_MEM_LINE_ANCHORS_ENABLED:"false",CLAUDE_MEM_PI_TOOL_HINT_ENABLED:"false",CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED:"false",CLAUDE_MEM_FOLDER_USE_LOCAL_MD:"false",CLAUDE_MEM_TRANSCRIPTS_ENABLED:"true",CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH:(0,V.join)((0,He.homedir)(),".claude-mem","transcript-watch.json"),CLAUDE_MEM_CODEX_TRANSCRIPT_INGESTION:"false",CLAUDE_MEM_CODEX_SUBAGENT_INGESTION:"false",CLAUDE_MEM_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS:"100000",CLAUDE_MEM_OBSERVER_THINKING:"disabled",CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW:"",CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS:"4096",CLAUDE_MEM_OBSERVE_BARE_PROMPTS:"false",CLAUDE_MEM_HOOK_FAIL_LOUD_THRESHOLD:"3",CLAUDE_MEM_REDACT_ENABLED:"false",CLAUDE_MEM_REDACT_DISABLED_BUILTINS:"",CLAUDE_MEM_REDACT_CUSTOM_PATTERNS:"[]",CLAUDE_MEM_REDACT_LOG_MATCHES:"false",CLAUDE_MEM_REDACT_GENERIC_ENABLED:"false",CLAUDE_MEM_EXCLUDED_PROJECTS:"",CLAUDE_MEM_PROJECT_ENVIRONMENTS:"[]",CLAUDE_MEM_FOLDER_MD_EXCLUDE:"[]",CLAUDE_MEM_FOLDER_MD_SKELETON_DENYLIST:"[]",CLAUDE_MEM_SEMANTIC_INJECT:"false",CLAUDE_MEM_SEMANTIC_INJECT_LIMIT:"5",CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION:"0",CLAUDE_MEM_SEMANTIC_INJECT_FORMAT:"narrative",CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL:"",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES:"",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_RULES_INJECT_MODE:"file",CLAUDE_MEM_RULES_STATIC_MAX_CHARS:"",CLAUDE_MEM_TIER_ROUTING_ENABLED:"true",CLAUDE_MEM_TIER_SIMPLE_MODEL:"haiku",CLAUDE_MEM_TIER_SUMMARY_MODEL:"",CLAUDE_MEM_TIER_FAST_MODEL:"haiku",CLAUDE_MEM_TIER_SMART_MODEL:"sonnet",CLAUDE_MEM_SERVER_VECTOR_SEARCH:"auto",CLAUDE_MEM_EMBEDDING_BACKFILL_THREADS:"",CLAUDE_MEM_EMBEDDING_PROCESS_NICE:"10",CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:"1",CLAUDE_MEM_EMBEDDING_MAX_THREADS:"",CLAUDE_MEM_EMBEDDING_MODEL:"all-MiniLM-L6-v2",CLAUDE_MEM_SEARCH_RECENCY_DAYS:"90",CLAUDE_MEM_SEARCH_MAX_DISTANCE:"",CLAUDE_MEM_SEARCH_BY_MEANING:"true",CLAUDE_MEM_SEARCH_HYBRID_FUSION:"true",CLAUDE_MEM_CLOUD_SYNC_TOKEN:"",CLAUDE_MEM_CLOUD_SYNC_USER_ID:"",CLAUDE_MEM_CLOUD_SYNC_HUB_URL:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME:(0,He.hostname)(),CLAUDE_MEM_CLOUD_SYNC_WS:"true",CLAUDE_MEM_CLOUD_SYNC_KEEP_PULLING:"false",CLAUDE_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE:"40",CLAUDE_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS:"90000",CLAUDE_MEM_TEAMBRAIN_URL:"",CLAUDE_MEM_TEAMBRAIN_TEAM_ID:"",CLAUDE_MEM_LLM_TIMEOUT_MS:String(_r),CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS:String(_r),CLAUDE_MEM_FIELD_CONDENSE_ENABLED:"true",CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED:"true",CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED:"true",CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED:"true",CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS:"",CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS:"",CLAUDE_MEM_LLM_STREAM_IDLE_TIMEOUT_MS:"90000",CLAUDE_MEM_WORKER_HEARTBEAT_STALE_MS:"120000",CLAUDE_MEM_LOCAL_API_TOKEN:"",CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST:"",CLAUDE_MEM_PRO_TRIAL_EMAIL:"",CLAUDE_MEM_PRO_TRIAL_AT:"",CLAUDE_MEM_PRO_TRIAL_STATE:"",CLAUDE_MEM_PRO_TRIAL_ENDS_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_EMAIL:"",CLAUDE_MEM_ONLINE_SIGNUP_NOTE:"",CLAUDE_MEM_ONLINE_SIGNUP_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_SENT:"",CLAUDE_MEM_CLAUDE_AUTO_MEMORY_DISABLED:"",CLAUDE_MEM_PRO_PLAN:"",CLAUDE_MEM_PRO_FALLBACK_AT:"",CLAUDE_MEM_PRO_FALLBACK_MESSAGE:"",CLAUDE_MEM_PRO_FALLBACK_ACTION:"",CLAUDE_MEM_PRO_FALLBACK_URL:"",CLAUDE_MEM_PRO_MEMORY_KEY:"",CLAUDE_MEM_PRO_MEMORY_BASE_URL:"",CLAUDE_MEM_PRO_MEMORY_MODEL:"",CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH:"true",CLAUDE_MEM_WORK_VIEW_REFRESH_INTERVAL_MIN:"10",CLAUDE_MEM_WORK_VIEW_SHARED_STATE:"",CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER:"",CLAUDE_MEM_WORK_VIEW_COPY_MODEL:"",CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER:"",CLAUDE_MEM_DREX_API_KEY:"",CLAUDE_MEM_DREX_MODEL:"drex-latest",CLAUDE_MEM_DREX_BASE_URL:"",CLAUDE_MEM_WORK_VIEW_AGENT:"",CLAUDE_MEM_WORK_VIEW_CLAUDE_MODEL:"",CLAUDE_MEM_WORK_VIEW_CODEX_MODEL:"",CLAUDE_MEM_WORK_VIEW_GEMINI_MODEL:"",CLAUDE_MEM_WORK_VIEW_OPENCODE_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_TIMEOUT_MS:String(Xt.timeoutMs),CLAUDE_MEM_WORK_VIEW_MAX_OUTPUT_TOKENS:String(Xt.maxOutputTokens),CLAUDE_MEM_WORK_VIEW_REVIEW_BATCH:"8",CLAUDE_MEM_CORPUS_AGENT:"",CLAUDE_MEM_API_AGENT_EXTRA_BODY:"",CLAUDE_MEM_WORK_VIEW_TEXT_LANGUAGE:"",CLAUDE_MEM_BACKUP_ENABLED:"false",CLAUDE_MEM_BACKUP_INTERVAL_HOURS:"24",CLAUDE_MEM_BACKUP_RETAIN_COUNT:"7",CLAUDE_MEM_TELEGRAM_ENABLED:"true",CLAUDE_MEM_TELEGRAM_BOT_TOKEN:"",CLAUDE_MEM_TELEGRAM_CHAT_ID:"",CLAUDE_MEM_TELEGRAM_WRAPUPS_ENABLED:"true",CLAUDE_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED:"false",CLAUDE_MEM_TELEGRAM_WRAPUP_ROUTES:"{}",CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:"security_alert,sensitive",CLAUDE_MEM_TELEGRAM_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_ENABLED:"false",CLAUDE_MEM_GROK_BOT_AWARENESS_AGENT_IDS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_URL:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_SECRET:"",CLAUDE_MEM_NOTION_ENABLED:"false",CLAUDE_MEM_NOTION_TOKEN:"",CLAUDE_MEM_NOTION_DATABASE_ID:"",CLAUDE_MEM_NOTION_AUTO_CREATE_PROPERTIES:"true",CLAUDE_MEM_HINDSIGHT_ENABLED:"false",CLAUDE_MEM_HINDSIGHT_URL:"http://localhost:8888",CLAUDE_MEM_HINDSIGHT_API_KEY:"",CLAUDE_MEM_HINDSIGHT_BANK_ID:"claude-mem",CLAUDE_MEM_GBRAIN_ENABLED:"false",CLAUDE_MEM_GBRAIN_BIN:"gbrain",CLAUDE_MEM_GBRAIN_SLUG_PREFIX:"claude-mem",CLAUDE_MEM_GROK_BOT_INJECT_ENABLED:"true",CLAUDE_MEM_GROK_BOT_INJECT_AGENT_IDS:"*",CLAUDE_MEM_GROK_BOT_INJECT_TIER:"episode",CLAUDE_MEM_GROK_BOT_INJECT_WINDOW:"80",CLAUDE_MEM_GROK_BOT_INJECT_FALLBACK:"house",CLAUDE_MEM_GROK_BOT_INJECT_PLATFORM_SOURCE:"",CLAUDE_MEM_GROK_BOT_INJECT_PROJECTS_BY_AGENT:"",CLAUDE_MEM_GROK_BOT_INJECT_MAX_LINE_CHARS:"160",CLAUDE_MEM_GROK_BOT_INJECT_DEBOUNCE_MS:"1500",CLAUDE_MEM_GROK_BOT_INJECT_STANDING_LINE:"",CLAUDE_MEM_CCS_ALIGN_ENABLED:"true",CLAUDE_MEM_CCS_ALIGN_VIEWER_IDS:"ccs-align",CLAUDE_MEM_CCS_ALIGN_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_CCS_ALIGN_PATCH_SHADOWS:"false",CLAUDE_MEM_QUEUE_ENGINE:"sqlite",CLAUDE_MEM_REDIS_URL:"",CLAUDE_MEM_REDIS_HOST:"127.0.0.1",CLAUDE_MEM_REDIS_PORT:"6379",CLAUDE_MEM_REDIS_MODE:"external",CLAUDE_MEM_QUEUE_REDIS_PREFIX:`claude_mem_${process.env.CLAUDE_MEM_WORKER_PORT??String(ot())}`,CLAUDE_MEM_AUTH_MODE:"api-key",CLAUDE_MEM_RUNTIME:"worker",CLAUDE_MEM_SERVER_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(it())}`,CLAUDE_MEM_SERVER_API_KEY:"",CLAUDE_MEM_SERVER_PROJECT_ID:"",CLAUDE_MEM_SERVER_BETA_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(it())}`,CLAUDE_MEM_SERVER_BETA_API_KEY:"",CLAUDE_MEM_SERVER_BETA_PROJECT_ID:"",CLAUDE_MEM_DEDUP_ENABLED:"false",CLAUDE_MEM_DEDUP_COSINE_THRESHOLD:"0.80",CLAUDE_MEM_DEDUP_IDF_VETO_DF:"10",CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS:"2",CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS:"10",CLAUDE_MEM_DEDUP_MAX_SCAN:"2000",CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS:"50000",CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED:"false",CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED:"false",CLAUDE_MEM_TOOL_USES_RETENTION_DAYS:"0",CLAUDE_MEM_LOG_RETENTION_DAYS:"30",CLAUDE_MEM_WORKER_AUTOSTART:"true",CLAUDE_MEM_AUTO_UPDATE:"true",CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL:"",CLAUDE_MEM_PROJECT_NAME_SOURCE:"path"};static getAllDefaults(){return{...this.DEFAULTS}}static defaultsForSettingsPath(e){let n={...this.DEFAULTS},r=(0,V.dirname)(e),s=String(cr(process.env.CLAUDE_MEM_WORKER_PORT)??ot(r)),o=process.env.CLAUDE_MEM_SERVER_PORT??String(it(r));return n.CLAUDE_MEM_WORKER_PORT=s,n.CLAUDE_MEM_QUEUE_REDIS_PREFIX=`claude_mem_${s}`,n.CLAUDE_MEM_SERVER_URL=`http://127.0.0.1:${o}`,n.CLAUDE_MEM_SERVER_BETA_URL=`http://127.0.0.1:${o}`,n}static get(e){let n=process.env[e]??this.DEFAULTS[e];return e==="CLAUDE_MEM_WORKER_HOST"?this.normalizeWorkerHost(n):e==="CLAUDE_MEM_DATA_DIR"?Y(n):n}static normalizeWorkerHost(e){return e==="localhost"?"127.0.0.1":e}static finalizeSettings(e,n,r=console.warn){let s=n?this.applyEnvOverrides(e,r):e;s.CLAUDE_MEM_WORKER_HOST=this.normalizeWorkerHost(s.CLAUDE_MEM_WORKER_HOST);let o=s.CLAUDE_MEM_DATA_DIR?.trim();return o&&s.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH===this.DEFAULTS.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH&&(s.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH=(0,V.join)(Y(o),"transcript-watch.json")),s}static getInt(e){let n=this.get(e);return parseInt(n,10)}static environmentOverride(e,n=console.warn){if(process.env[e]!==void 0)return process.env[e];if(e==="CLAUDE_MEM_EMBEDDING_PROCESS_NICE")return process.env.CLAUDE_MEM_CHROMA_PROCESS_NICE;if(e==="CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO")return process.env.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO;if(e==="CLAUDE_MEM_EMBEDDING_MAX_THREADS"){let s=process.env.CLAUDE_MEM_CHROMA_MAX_THREADS?.trim();return s&&s!=="0"?s:void 0}if(e!=="CLAUDE_MEM_SEARCH_BY_MEANING")return;if(process.env.CLAUDE_MEM_DISABLE_VECTOR_SEARCH?.trim().toLowerCase()==="true")return"false";if(process.env.CLAUDE_MEM_CHROMA_MODE?.trim().toLowerCase()==="remote")return Er("env",n),"false";let r=process.env.CLAUDE_MEM_CHROMA_ENABLED;return r==="true"||r==="false"?r:void 0}static resetRemoteChromaWarningsForTest(){jt.clear()}static applyEnvOverrides(e,n=console.warn){let r={...e};for(let s of Object.keys(this.DEFAULTS)){let o=this.environmentOverride(s,n);o!==void 0&&(r[s]=o)}return r}static loadFromFile(e,n=!0,r={}){let s=r.warn??console.warn,o=i=>this.finalizeSettings(i,n,s);try{let i=this.defaultsForSettingsPath(e);if(!(0,K.existsSync)(e)){if(!r.readOnly)try{let u={...i};delete u.CLAUDE_MEM_SEARCH_BY_MEANING,j(e,u,{mode:384});for(let L of dr)te(e,L.markerTag);te(e,fe),te(e,Fe),s("[SETTINGS] Created settings file with defaults:",e)}catch(u){s("[SETTINGS] Failed to create settings file, using in-memory defaults:",e,u instanceof Error?u.message:String(u))}return o(i)}let a=(0,K.readFileSync)(e,"utf-8"),_=Lt(a),c=Ee(_),d=c!==_,E=gn(_),m=d&&Object.keys(E).some(u=>u!=="env");if(d&&!m&&!r.readOnly)try{j(e,c,{mode:384}),s("[SETTINGS] Migrated settings file from nested to flat schema:",e)}catch(u){s("[SETTINGS] Failed to auto-migrate settings file:",e,u instanceof Error?u.message:String(u))}if(c.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES===Do&&(c={...c,CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:this.DEFAULTS.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES},!r.readOnly))try{j(e,m?{...E,env:c}:c,{mode:384}),s("[SETTINGS] Migrated Telegram trigger types off the legacy default:",e)}catch(u){s("[SETTINGS] Failed to migrate Telegram trigger types:",e,u instanceof Error?u.message:String(u))}let T=Po(c,e);if(T!==null){let u=String(c.CLAUDE_MEM_MODEL).trim();if(c={...c,CLAUDE_MEM_MODEL:T},!r.readOnly)try{j(e,m?{...E,env:c}:c,{mode:384}),s(`[SETTINGS] Migrated Claude model off the pinned ${u} to ${T}:`,e)}catch(L){s("[SETTINGS] Failed to migrate the pinned Claude model:",e,L instanceof Error?L.message:String(L))}}if(Fo(c)){let u=String(c.CLAUDE_MEM_OPENROUTER_MODEL).trim();if(c={...c,CLAUDE_MEM_OPENROUTER_MODEL:this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL},!r.readOnly)try{j(e,m?{...E,env:c}:c,{mode:384}),s(`[SETTINGS] Migrated OpenRouter model off the retired default ${u} to ${this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL}:`,e)}catch(L){s("[SETTINGS] Failed to migrate the retired OpenRouter model:",e,L instanceof Error?L.message:String(L))}}let R=$o(c.CLAUDE_MEM_CLOUD_SYNC_HUB_URL);if(R!==null&&(c={...c,CLAUDE_MEM_CLOUD_SYNC_HUB_URL:R},!r.readOnly))try{j(e,m?{...E,env:c}:c,{mode:384}),s("[SETTINGS] Migrated cloud sync hub URL to",R,"from a retired hub host:",e)}catch(u){s("[SETTINGS] Failed to migrate cloud sync hub URL:",e,u instanceof Error?u.message:String(u))}for(let u of dr){if((0,K.existsSync)($e(e,u.markerTag)))continue;if(c[u.key]!==u.legacy){r.readOnly||te(e,u.markerTag);continue}if(r.readOnly&&u.applyOnlyWhenSaved)continue;let L=c;if(c={...c,[u.key]:this.DEFAULTS[u.key]},!r.readOnly)try{j(e,m?{...E,env:c}:c,{mode:384}),te(e,u.markerTag),s(`[SETTINGS] Migrated ${u.key} off the old ${u.legacy}${u.unit} default to ${this.DEFAULTS[u.key]}${u.unit}:`,e)}catch(p){u.applyOnlyWhenSaved&&(c=L);let h=`${u.key}\0${e}`;at.has(h)||(at.add(h),s(u.applyOnlyWhenSaved?`[SETTINGS] Failed to migrate ${u.key}; keeping the saved ${u.legacy} (reported once per process):`:`[SETTINGS] Failed to migrate ${u.key}; using the new default in memory (reported once per process):`,e,p instanceof Error?p.message:String(p)))}}let N=Pe(c.CLAUDE_MEM_DISABLE_VECTOR_SEARCH),O=Pe(c.CLAUDE_MEM_CHROMA_MODE),M=typeof N=="string"&&N.trim().toLowerCase()==="true",g=typeof O=="string"&&O.trim().toLowerCase()==="remote",D=Pe(c.CLAUDE_MEM_CHROMA_ENABLED)==="false",A=c.CLAUDE_MEM_SEARCH_BY_MEANING!==void 0;!A&&g&&Er(e,s),c.CLAUDE_MEM_EMBEDDING_PROCESS_NICE===void 0&&c.CLAUDE_MEM_CHROMA_PROCESS_NICE!==void 0&&(c={...c,CLAUDE_MEM_EMBEDDING_PROCESS_NICE:c.CLAUDE_MEM_CHROMA_PROCESS_NICE}),c.CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO===void 0&&c.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO!==void 0&&(c={...c,CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:c.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO});let y=Pe(c.CLAUDE_MEM_CHROMA_MAX_THREADS),w=typeof y=="number"&&Number.isFinite(y)?String(y):typeof y=="string"?y.trim():"";if(c.CLAUDE_MEM_EMBEDDING_MAX_THREADS===void 0&&w&&w!=="0"&&(c={...c,CLAUDE_MEM_EMBEDDING_MAX_THREADS:w}),!A&&(M||g)){if(c={...c,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!r.readOnly&&!(0,K.existsSync)($e(e,fe)))try{j(e,m?{...E,env:c}:c,{mode:384}),te(e,fe)}catch(u){s("[SETTINGS] Failed to save the keyword-only search setting:",e,u instanceof Error?u.message:String(u))}}else if(!(0,K.existsSync)($e(e,fe)))if(!A&&D){if(c={...c,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!r.readOnly)try{j(e,m?{...E,env:c}:c,{mode:384}),te(e,fe)}catch(u){s("[SETTINGS] Failed to save the keyword-only search setting:",e,u instanceof Error?u.message:String(u))}}else r.readOnly||te(e,fe);if(!(0,K.existsSync)($e(e,Fe))){let u=c.CLAUDE_MEM_SEARCH_MAX_DISTANCE;if(typeof u=="number"||typeof u=="string"&&u.trim()!==""){if(c={...c,CLAUDE_MEM_SEARCH_MAX_DISTANCE:i.CLAUDE_MEM_SEARCH_MAX_DISTANCE},!r.readOnly)try{j(e,m?{...E,env:c}:c,{mode:384}),te(e,Fe),s("[SETTINGS] Reset the Chroma CLAUDE_MEM_SEARCH_MAX_DISTANCE cutoff. Set it again using cosine distance:",e)}catch(p){let h=`${Fe}\0${e}`;at.has(h)||(at.add(h),s("[SETTINGS] Could not save the cosine-distance migration. The old Chroma cutoff is disabled in memory:",e,p instanceof Error?p.message:String(p)))}}else r.readOnly||te(e,Fe)}let S={...i};for(let u of Object.keys(i))c[u]!==void 0&&(S[u]=Pe(c[u]));return o(S)}catch(i){s("[SETTINGS] Failed to load settings, using defaults:",e,i instanceof Error?i.message:String(i));let a=this.defaultsForSettingsPath(e);return o(a)}}};var Ge=String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`,ae=`(?=${Ge}{8})${Ge}*[A-Za-z]${Ge}*`,J=String.raw`(?:\\{0,3}["'])?`,F=String.raw`\s{0,8}`;function Kt(t){return new RegExp(`${t}${ae}`,"gi")}function lr(t){let e=t.replace(/\\.|[a-z]/g,n=>n.length===1?`[${n}${n.toUpperCase()}]`:n);return String.raw`(?:^|\/\/|@|[^\w.\/@%-])${e}`}function dt(t){return`(?<=${t}${J}${F}[=:]${F}${J})`}var ct=String.raw`(?:token|secret|api_key)`,_t=String.raw`\\{0,3}["']`,Vt=String.raw`(?<!\\)"`,Ho=String.raw`(?:^|[\s?&]|\\[nrt]|${Vt})`,Bo=String.raw`(?:^|\n|\\n|${Vt})[ \t]{0,8}(?:-[ \t]{1,8})?`,Wo=String.raw`(?:${_t})?[ \t]{0,8}(?:$|\r?\n|\\{1,3}[rn]|#|${Vt})`,Go=new RegExp([`${dt(String.raw`\b\w*_${ct}`)}${ae}`,`(?<=${_t}${ct}${_t}${F}:${F}${_t})${ae}`,`(?<=${Ho}${ct}=${J})${ae}(?!\\(|${Ge})`,String.raw`(?<=--(?:[a-z0-9]+[-_])*(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${J})${ae}`,`(?<=${Bo}${ct}:[ \\t]{1,8}${J})${ae}(?=${Wo})`].join("|"),"gi"),Xo=String.raw`(?:(?<=\\[nrt])|\b)`;function jo(t){let e=t.regex.source.replace(/(^|\||\(\?:)\\b/g,`$1${Xo}`);return{...t,regex:new RegExp(e,t.regex.flags)}}var Ko=String.raw`[^\\\n\r"'\`<]`,Vo=/cookie/i,qo=/aws_secret_access_key|secretaccesskey/i,Yo=/aws_session_token|sessiontoken/i,Jo=/gh[oprsu]_|github_pat_/,zo=/hooks\.slack\.com/i,Qo=/discord(?:app)?\.com/i,Zo=/passw|_pwd/i,ei=/token|secret|api[_-]key/i,pr=/authorization/i,ti=/bearer/i,ni=/basic/i,gr={cookie_header:t=>Vo.test(t),url_credentials:t=>t.includes("://")&&t.includes("@"),aws_access_key:t=>t.includes("AKIA")||t.includes("ASIA"),aws_secret_key:t=>qo.test(t),aws_session_token:t=>Yo.test(t),github_pat:t=>t.includes("_")&&Jo.test(t),openai_key:t=>t.includes("sk-"),anthropic_key:t=>t.includes("sk-ant-"),slack_token:t=>t.includes("xox")||t.includes("xapp-"),jwt:t=>t.includes("eyJ"),private_key_pem:t=>t.includes("PRIVATE KEY"),stripe_key:t=>t.includes("_live_")||t.includes("_test_")||t.includes("whsec_"),google_api_key:t=>t.includes("AIza"),google_oauth_token:t=>t.includes("ya29."),gitlab_token:t=>t.includes("glpat-")||t.includes("gldt-")||t.includes("glrt-"),huggingface_token:t=>t.includes("hf_"),npm_token:t=>t.includes("npm_"),docker_pat:t=>t.includes("dckr_pat_"),linear_key:t=>t.includes("lin_api_"),notion_token:t=>t.includes("ntn_")||t.includes("secret_"),sendgrid_key:t=>t.includes("SG."),digitalocean_token:t=>t.includes("_v1_"),shopify_token:t=>t.includes("shp")&&t.includes("_"),pypi_token:t=>t.includes("pypi-AgE"),databricks_token:t=>t.includes("dapi"),vault_token:t=>t.includes("hvs.")||t.includes("hvb."),nvidia_nim_key:t=>t.includes("nvapi-"),runcrate_key:t=>t.includes("rc_live_"),groq_key:t=>t.includes("gsk_"),xai_key:t=>t.includes("xai-"),perplexity_key:t=>t.includes("pplx-"),supabase_token:t=>t.includes("sbp_"),sentry_token:t=>t.includes("sntry"),grafana_token:t=>t.includes("glsa_")||t.includes("glc_"),postman_key:t=>t.includes("PMAK-"),pulumi_token:t=>t.includes("pul-"),doppler_token:t=>t.includes("dp.pt."),heroku_key:t=>t.includes("HRKU-AA"),atlassian_token:t=>t.includes("ATATT3"),slack_webhook:t=>zo.test(t),discord_webhook:t=>Qo.test(t),claude_mem_key:t=>t.includes("cmem_")||t.includes("cm_pro_"),generic_password:t=>Zo.test(t),generic_token:t=>ei.test(t),bearer_token:t=>pr.test(t)&&ti.test(t),basic_auth:t=>pr.test(t)&&ni.test(t)},ri=[{name:"cookie_header",regex:new RegExp(`(?<=(?:\\b(?:set-)?cookie)${J}${F}[=:]${F}(?:\\[${F})?${J})(?![ \\t])${Ko}{4,}`,"gi")},{name:"url_credentials",regex:/(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'"<>]*:)(?![${<])[^\s\/@'"<>]+(?=@)/gi},{name:"aws_access_key",regex:/(?:AKIA|ASIA)[0-9A-Z]{16}/g},{name:"aws_secret_key",regex:new RegExp(`${dt(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}`,"gi")},{name:"aws_session_token",regex:new RegExp(`${dt(String.raw`\b(?:aws_session_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}`,"gi")},{name:"github_pat",regex:/\bgh[oprsu]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{82}\b/g},{name:"openai_key",regex:/\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"anthropic_key",regex:/\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"slack_token",regex:/\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)/g},{name:"jwt",regex:/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g},{name:"private_key_pem",regex:/-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g},{name:"stripe_key",regex:/\b(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}|whsec_[A-Za-z0-9]{32,})\b/g},{name:"google_api_key",regex:/\bAIza[0-9A-Za-z_-]{35}(?!\w)/g},{name:"google_oauth_token",regex:/\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?!\w)/g},{name:"gitlab_token",regex:/\bgl(?:pat|dt|rt)-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*(?!\w)/g},{name:"huggingface_token",regex:/\bhf_[A-Za-z0-9]{30,}\b/g},{name:"npm_token",regex:/\bnpm_[A-Za-z0-9]{36}\b/g},{name:"docker_pat",regex:/\bdckr_pat_[A-Za-z0-9_-]{27,}(?!\w)/g},{name:"linear_key",regex:/\blin_api_[A-Za-z0-9]{40}(?!\w)/g},{name:"notion_token",regex:/\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g},{name:"sendgrid_key",regex:/\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"digitalocean_token",regex:/\bdo[opr]_v1_[a-f0-9]{64}\b/g},{name:"shopify_token",regex:/\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/g},{name:"pypi_token",regex:/\bpypi-AgE[A-Za-z0-9_-]{50,}(?!\w)/g},{name:"databricks_token",regex:/\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g},{name:"vault_token",regex:/\b(?:hvs\.[\w-]{90,120}|hvb\.[\w-]{138,300})(?![\w-])/g},{name:"nvidia_nim_key",regex:/\bnvapi-[A-Za-z0-9_-]{32,}(?!\w)/g},{name:"runcrate_key",regex:/\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g},{name:"groq_key",regex:/\bgsk_[A-Za-z0-9]{52}(?!\w)/g},{name:"xai_key",regex:/\bxai-[A-Za-z0-9_]{80}(?!\w)/g},{name:"perplexity_key",regex:/\bpplx-[A-Za-z0-9]{48}(?!\w)/g},{name:"supabase_token",regex:/\bsbp_[a-f0-9]{40}(?!\w)/g},{name:"sentry_token",regex:/\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+\/]{20,}={0,2}_[A-Za-z0-9+\/]{43}(?![\w+\/]))/g},{name:"grafana_token",regex:/\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+\/]{32,400}={0,2}(?![\w+\/=]))/g},{name:"postman_key",regex:/\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g},{name:"pulumi_token",regex:/\bpul-[a-f0-9]{40}(?!\w)/g},{name:"doppler_token",regex:/\bdp\.pt\.[A-Za-z0-9]{43}(?!\w)/g},{name:"heroku_key",regex:/\bHRKU-AA[0-9A-Za-z_-]{58}(?![\w-])/g},{name:"atlassian_token",regex:/\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g},{name:"slack_webhook",regex:new RegExp(String.raw`(?<=${lr(String.raw`hooks\.slack\.com`)}\/(?:services|workflows|triggers)\/T[A-Z0-9]+\/[A-Z0-9]+\/(?:[0-9]+\/)?)[A-Za-z0-9]{20,}(?!\w)`,"g")},{name:"discord_webhook",regex:new RegExp(String.raw`(?<=${lr(String.raw`(?:(?:ptb|canary)\.)?discord(?:app)?\.com`)}\/api\/(?:v\d+\/)?webhooks\/[0-9]{17,20}\/)[A-Za-z0-9_-]{60,}(?![\w-])`,"g")},{name:"claude_mem_key",regex:/\bcmem_[A-Za-z0-9_-]{32,}|\bcm_pro_[A-Za-z0-9_-]{8,}/g}].map(jo),si=[{name:"generic_password",regex:Kt(dt(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`))},{name:"generic_token",regex:Go},{name:"bearer_token",regex:Kt(`(?<=\\bAuthorization${J}${F}:${F}${J}Bearer${F})`)},{name:"basic_auth",regex:Kt(`(?<=\\bAuthorization${J}${F}:${F}${J}Basic${F})`)}],oi=ri.map(t=>({...t,prefilter:gr[t.name]})),ii=si.map(t=>({...t,prefilter:gr[t.name]})),ai=1024*1024,ci="<redacted type='oversize'/>",mr=new Map,Tr=new Set;function Ar(t,e){Tr.has(t)||(Tr.add(t),e())}function _i(t,e){let n=mr.get(e);if(n!==void 0)return n;let r=null;try{r=new RegExp(e,"g")}catch(s){Ar(`invalid\0${e}`,()=>l.warn("REDACT",`custom pattern "${t}" is not a valid regex, so nothing is being redacted for it`,{name:t},s instanceof Error?s:new Error(String(s))))}return mr.set(e,r),r}function Ae(t,e){if(!e.enabled||t.length===0)return{redacted:t,counts:{},oversize:!1};if(t.length>ai)return l.warn("REDACT","field exceeds the 1M-char redaction cap; replaced by an oversize marker",void 0,{inputLength:t.length}),{redacted:ci,counts:{oversize:1},oversize:!0};let n=e.disabledBuiltinPatterns&&e.disabledBuiltinPatterns.length>0?new Set(e.disabledBuiltinPatterns):null,r={},s=t,o=i=>{for(let a=0;a<i.length;a++){let _=i[a];n?.has(_.name)||_.prefilter&&!_.prefilter(s)||(_.regex.lastIndex=0,s=s.replace(_.regex,()=>(r[_.name]=(r[_.name]??0)+1,`<redacted type='${_.name}'/>`)))}};if(e.customPatterns&&e.customPatterns.length>0)for(let i of e.customPatterns){if(!i.name||i.name.length===0){Ar(`nameless\0${i.regex}`,()=>l.warn("REDACT","custom pattern has no name, so nothing is being redacted for it",void 0,{pattern:i}));continue}let a=_i(i.name,i.regex);!a||n?.has(i.name)||(a.lastIndex=0,s=s.replace(a,()=>(r[i.name]=(r[i.name]??0)+1,`<redacted type='${i.name}'/>`)))}return o(oi),e.genericEnabled&&o(ii),e.logMatches&&Object.keys(r).length>0&&l.debug("REDACT","patterns matched",void 0,{counts:r}),{redacted:s,counts:r,oversize:!1}}function di(t){let e=t;if(typeof t=="string"){if(t.trim()==="")return[];try{e=JSON.parse(t)}catch(n){return l.warn("REDACT","failed to parse CLAUDE_MEM_REDACT_CUSTOM_PATTERNS as JSON",void 0,n instanceof Error?n:new Error(String(n))),[]}}return Array.isArray(e)?e.filter(n=>n&&typeof n.name=="string"&&typeof n.regex=="string"):(l.warn("REDACT","CLAUDE_MEM_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring"),[])}function Ei(t){return{enabled:t.CLAUDE_MEM_REDACT_ENABLED==="true",disabledBuiltinPatterns:(t.CLAUDE_MEM_REDACT_DISABLED_BUILTINS??"").split(",").map(e=>e.trim()).filter(Boolean),customPatterns:di(t.CLAUDE_MEM_REDACT_CUSTOM_PATTERNS??"[]"),logMatches:t.CLAUDE_MEM_REDACT_LOG_MATCHES==="true",genericEnabled:t.CLAUDE_MEM_REDACT_GENERIC_ENABLED==="true"}}var Be=null,Sr=0,ui=5e3,We=null,fr=!1,li={enabled:!0,disabledBuiltinPatterns:[],customPatterns:[],logMatches:!1},pi=/"CLAUDE_MEM_REDACT_ENABLED"\s*:\s*"true"/;function mi(t){if(!(0,Et.existsSync)(t))return null;try{return(0,Et.readFileSync)(t,"utf-8")}catch{return""}}function Ti(t){if(t===null)return!1;try{let e=JSON.parse(Me(t));return e===null||typeof e!="object"||Array.isArray(e)}catch{return!0}}function Si(t,e,n){return process.env.CLAUDE_MEM_REDACT_ENABLED==="false"||!(We?.enabled===!0||pi.test(e))?n:(fr||(fr=!0,l.warn("REDACT","settings.json could not be read; secret redaction stays on until it is repaired",{settingsPath:t,using:We?.enabled?"the last configuration that loaded":"the built-in patterns"})),We?.enabled?We:li)}function Xe(t=et){let e=Date.now();if(Be&&e-Sr<ui)return Be;let n=ge.loadFromFile(t),r=Ei(n),s=r.enabled?null:mi(t);return Ti(s)?Be=Si(t,s,r):(Be=r,We=r),Sr=e,Be}var fi=/(?:password|passwd)$|\w_pwd$/i,gi=/(?:^|_)(?:secret|token|api_key)$/i,Ai=new RegExp(`^${Ge}{8,}$`);function Ri(t,e,n){if(!n.genericEnabled)return null;let r=fi.test(t)?"generic_password":gi.test(t)?"generic_token":null;return!r||n.disabledBuiltinPatterns?.includes(r)||!Ai.test(e)||!/[A-Za-z]/.test(e)?null:`<redacted type='${r}'/>`}var Rr=/^(?:proxy-)?authorization$/i,hi=new RegExp(`^(${F}Bearer${F})${ae}`,"i");function Ni(t,e,n){if(!n.genericEnabled||n.disabledBuiltinPatterns?.includes("bearer_token")||!Rr.test(t))return null;let r=hi.exec(e);return r?`${r[1]}<redacted type='bearer_token'/>${e.slice(r[0].length)}`:null}var Oi=new RegExp(`^(${F}Basic${F})${ae}`,"i");function Ii(t,e,n){if(!n.genericEnabled||n.disabledBuiltinPatterns?.includes("basic_auth")||!Rr.test(t))return null;let r=Oi.exec(e);return r?`${r[1]}<redacted type='basic_auth'/>${e.slice(r[0].length)}`:null}var Li=/^(?:aws_session_token|SessionToken)$/i,bi=/^[A-Za-z0-9/+=]{100,}$/;function Ci(t,e,n){return n.disabledBuiltinPatterns?.includes("aws_session_token")||!Li.test(t)||!bi.test(e)?null:"<redacted type='aws_session_token'/>"}var Di=/^(?:aws_secret_access_key|SecretAccessKey)$/i,Mi=/^[A-Za-z0-9/+=]{40}$/;function yi(t,e,n){return n.disabledBuiltinPatterns?.includes("aws_secret_key")||!Di.test(t)||!Mi.test(e)?null:"<redacted type='aws_secret_key'/>"}var hr=/^(?:set-)?cookie$/i;function vi(t,e,n){return n.disabledBuiltinPatterns?.includes("cookie_header")||!hr.test(t)||e.trim().length<4?null:"<redacted type='cookie_header'/>"}function Nr(t,e=Xe()){if(!e.enabled)return t;let n=(r,s)=>{if(typeof r=="string"){let o=s===void 0?null:vi(s,r,e);if(o)return o;let i=Ae(r,e);return s===void 0||Object.keys(i.counts).length>0?i.redacted:Ci(s,r,e)??yi(s,r,e)??Ni(s,r,e)??Ii(s,r,e)??Ri(s,r,e)??i.redacted}return Array.isArray(r)?r.map(o=>n(o,s!==void 0&&hr.test(s)?s:void 0)):r!==null&&typeof r=="object"?Object.fromEntries(Object.entries(r).map(([o,i])=>[o,n(i,o)])):r};return n(t)}var Ui=1024*1024,qt="<redacted type='diagnostic_budget'/>";function Or(t,e=Xe()){if(!e.enabled)return t;let n=5e4,r=(o,i=[])=>{if(!i.length)return Ae(o,e).redacted;for(let a of i){let _=Nr({[a]:o},e)[a];if(_!==o)return _}return o},s=(o,i,a=[])=>{if(i>32||--n<0)return qt;if(typeof o=="string"){if(o.length>Ui)return Ae(o,e).redacted;try{let _=JSON.parse(o);if(_!==null&&(typeof _=="object"||typeof _=="string")){let c=s(_,i+1,a),d=JSON.stringify(c);if(d!==JSON.stringify(_))return d}}catch{}return r(o,a)}if(Array.isArray(o))return o.length>n?qt:o.map(_=>s(_,i+1,a));if(o&&typeof o=="object"){let _=Object.entries(o);return _.length>n?qt:Object.fromEntries(_.map(([c,d])=>[r(c,a),s(d,i+1,[c,...a])]))}return o};return s(t,0)}var E_=Object.freeze({maxImagesPerEvent:4,maxSourceBytes:3145728,maxCanonicalBytes:3145728,maxEncodedCanonicalBytes:1048576,maxPixels:24e6,maxDimension:8192,conversionTimeoutSeconds:5,maxConcurrentConversions:1,maxDerivativeBytes:262144,maxDerivativeDimension:1536,maxInlineEncodedBytes:4194304,maxObservationRefs:32,maxLabelChars:64,maxManifestBytes:8192,maxProvenanceBytes:8192,maxSourceLocatorChars:4096,maxGatewayImageBytes:1048576,maxUploadBodyBytes:3211264,ownerQuotaBytes:26843545600});var Lr=4096;var wi=new Set(["set_title","set_prompt_session","remap_project"]),ki=/^(?:0|[1-9][0-9]*)$/,br=18446744073709551615n;function $(t){let e=Or(t);throw l.debug("CLOUD_SYNC","Rejected invalid canonical content",{reason:e}),new Error(`canonical content: ${e}`)}function Ke(t,e={}){return typeof t!="string"||!ki.test(t)?$("decimal values must be unsigned base-10 strings without leading zeroes"):(BigInt(t)>br&&$("decimal value exceeds uint64"),e.positive&&t==="0"&&$("decimal value must be positive"),t)}function lt(t){let e=Ke(t);return BigInt(e)===br&&$("uint64 sequence overflow"),(BigInt(e)+1n).toString(10)}function xi(t){(t===null||typeof t!="object"||Array.isArray(t))&&$("mutation must be an object");let e=t;if((typeof e.op!="string"||!wi.has(e.op))&&$("unsupported mutation op"),e.op==="set_title"){let o=je(e,["fields","op","target"],"set_title"),i=ut(o.target,["content_session_id","memory_session_id","platform_source"],"set_title.target");i.memory_session_id===void 0&&i.content_session_id===void 0&&$("set_title target requires a session identifier");for(let _ of["memory_session_id","content_session_id","platform_source"])i[_]!==void 0&&ce(i[_],_);let a=je(o.fields,["custom_title"],"set_title.fields");ce(a.custom_title,"custom_title");return}if(e.op==="set_prompt_session"){let o=je(e,["fields","op","target"],"set_prompt_session"),i=je(o.target,["origin_device_id","origin_local_id"],"set_prompt_session.target");Pi(i.origin_device_id),Ke(i.origin_local_id);let a=ut(o.fields,["content_session_id","memory_session_id","platform_source","project"],"set_prompt_session.fields");ce(a.memory_session_id,"memory_session_id");for(let _ of["content_session_id","platform_source","project"])a[_]!==void 0&&ce(a[_],_);return}let n=je(e,["fields","op","where"],"remap_project"),r=ut(n.where,["memory_session_id","merged_into_project_is_null","project"],"remap_project.where");r.project!==void 0&&ce(r.project,"project"),r.memory_session_id!==void 0&&ce(r.memory_session_id,"memory_session_id"),r.merged_into_project_is_null!==void 0&&r.merged_into_project_is_null!==!0&&$("merged_into_project_is_null may only be true"),Object.keys(r).length===0&&$("remap_project where is empty");let s=ut(n.fields,["merged_into_project","project"],"remap_project.fields");s.project!==void 0&&ce(s.project,"project"),s.merged_into_project!==void 0&&ce(s.merged_into_project,"merged_into_project"),Object.keys(s).length===0&&$("remap_project fields are empty")}function Yt(t){xi(t)}function Pi(t){return typeof t!="string"||t.length===0||Buffer.byteLength(t,"utf8")>128?$(`origin_device_id must be a non-empty string of at most ${128} UTF-8 bytes`):t}function ce(t,e){return typeof t!="string"||t.length===0||t.trim().length===0||Buffer.byteLength(t,"utf8")>Lr?$(`${e} must be a non-blank string of at most ${Lr} UTF-8 bytes`):t}function je(t,e,n){if(t===null||typeof t!="object"||Array.isArray(t))return $(`${n} must be an object`);let r=t,s=Object.keys(r).sort(),o=[...e].sort();return(s.length!==o.length||s.some((i,a)=>i!==o[a]))&&$(`${n} must contain exactly: ${o.join(", ")}`),r}function ut(t,e,n){if(t===null||typeof t!="object"||Array.isArray(t))return $(`${n} must be an object`);let r=t,s=new Set(e),o=Object.keys(r).find(i=>!s.has(i));return o&&$(`${n} contains unknown field ${o}`),r}var Cr=t=>typeof t=="string"&&/^__my_work_v\d+:/.test(t),Jt=t=>`(COALESCE(${t}, '') GLOB '__my_work_v[0-9]*:*'
  AND substr(${t}, 12, instr(substr(${t}, 12), ':') - 1) NOT GLOB '*[^0-9]*')`;function Dr(t,e){let n=o=>o.replace(/[A-Z]/g,i=>i.toLowerCase()),r=new Set(e.map(n)),s=e.at(-1);return t.map(o=>s&&r.has(n(o.project))?{...o,scope_project:s}:o)}function Mr(t){t.run(`
    CREATE TABLE IF NOT EXISTS work_state_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      list_name TEXT NOT NULL,
      fields TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `),t.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_project ON work_state_entries(project COLLATE NOCASE, list_name, id)"),$i(t)}function $i(t){let e=new Set(t.query("PRAGMA table_info(work_state_entries)").all().map(n=>n.name));e.has("synced_at")||t.run("ALTER TABLE work_state_entries ADD COLUMN synced_at INTEGER"),e.has("origin_device_id")||t.run("ALTER TABLE work_state_entries ADD COLUMN origin_device_id TEXT"),e.has("origin_local_id")||t.run("ALTER TABLE work_state_entries ADD COLUMN origin_local_id TEXT"),e.has("sync_rev")||t.run("ALTER TABLE work_state_entries ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'"),t.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_unsynced ON work_state_entries(id) WHERE synced_at IS NULL"),t.run(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_work_state_entries_origin
    ON work_state_entries(origin_device_id, origin_local_id)
    WHERE origin_device_id IS NOT NULL
  `)}function yr(t,e){let n=e.createdAtEpoch??Date.now(),r=t.prepare(`
    INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?)
  `).run(e.project,e.listName,JSON.stringify(e.fields),new Date(n).toISOString(),n),s=Number(r.lastInsertRowid);return l.debug("DB","Work state entry appended",{id:s,project:e.project,listName:e.listName}),s}function vr(t,e,n,r=""){if(e.length===0||Cr(n))return[];let s=e.map(()=>"?").join(", "),o=n===void 0?"":" AND list_name = ?",i=t.prepare(`
    SELECT id, project, list_name, fields, created_at_epoch
    FROM work_state_entries
    WHERE project COLLATE NOCASE IN (${s})${o}
      AND NOT (
        list_name GLOB '__my_work_v[0-9]*:*'
        AND substr(list_name, 12, instr(substr(list_name, 12), ':') - 1) NOT GLOB '*[^0-9]*'
      )
    ORDER BY created_at_epoch, COALESCE(origin_device_id, ?), COALESCE(CAST(origin_local_id AS INTEGER), id)
  `);try{return i.all(...e,...n===void 0?[]:[n],r).map(_=>({..._,fields:JSON.parse(_.fields)}))}finally{i.finalize()}}var kr=require("crypto");function Ve(t){let e=(t??"").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s]/gu," ").replace(/\s+/g," ").trim();return/[\p{L}\p{N}]/u.test(e)?e:""}function zt(t,e){let n=Ve(t);if(!n||n!==Ve(e))return!1;let r=s=>((s??"").normalize("NFC").toLowerCase().trim().replace(/^__([\s\S]*\s[\s\S]*)__$/u,"$1").match(/!==?|[\p{L}\p{N}\p{M}._/\\:@#=<>+~-]+/gu)??[]).map(o=>/^(?:\.+)$|[/\\]\.+$/u.test(o)?o:o.replace(/\.+$/u,"")).filter(o=>/^(?:\.+|[<>=]+|!==?)$/u.test(o)||/[/\\]/.test(o)||/[\p{L}\p{N}]/u.test(o)&&(/[._@#=<>+~]/.test(o)||/[\p{L}\p{N}\p{M}]:+[\p{L}\p{N}\p{M}]/u.test(o)||/^[a-z]:$/u.test(o)));return JSON.stringify(r(t))===JSON.stringify(r(e))}function Re(t){return(t??"").toLowerCase().trim().split(/\s+/).filter(Boolean)}var Ur=!1;function re(t,...e){return typeof t.iterate=="function"?t.iterate(...e):(Ur||(Ur=!0,l.warn("DB","bun:sqlite lacks Statement.iterate(); falling back to .all()",{bunVersion:typeof Bun<"u"?Bun.version:"unknown",requiredBunVersion:">=1.1.31",impact:"rows are materialized in memory; upgrade Bun to restore streaming"})),t.all(...e))}function _e(t){return t<1e12?t*1e3:t}function Qt(t,e){return Math.log(1+e/(t+.5))}function wr(t,e){return n=>Qt(t(n),e)}function he(t,e){return!!t&&!!e}function qe(t,e,n,r=!1){let s=Ve(n);if(s==="")return null;let o=I(e),i=r?"subagent":"main";return(0,kr.createHash)("sha256").update(`${t}\0${o}\0${i}\0${s}`).digest("hex").slice(0,32)}function xr(t,e,n,r){if(n===null)return null;let s=t.prepare(`SELECT id, title, occurrence_count, created_at_epoch FROM observations WHERE project = ? AND title_norm_key = ? ORDER BY ${P("created_at_epoch")} ASC, id ASC`);try{for(let o of re(s,e,n)){let i=o;if(zt(r,i.title))return{id:i.id,occurrence_count:i.occurrence_count,created_at_epoch:i.created_at_epoch}}return null}finally{s.finalize()}}function Pr(t,e,n){let r=[...new Set(Re(n))],s=t.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, 1) ON CONFLICT(project, token) DO UPDATE SET df = df + 1");for(let o of r)s.run(e,o);t.prepare("INSERT INTO dedup_meta (project, doc_count) VALUES (?, 1) ON CONFLICT(project) DO UPDATE SET doc_count = doc_count + 1").run(e)}function Fr(t,e){return Qt(t+1,e)}function pt(t,e,n,r){let s=Ve(t),o=new Map,i=[];for(let d of r){if(o.has(d))continue;let E=e(d);o.set(d,E),i.push(d)}let a=new Float64Array(i.length),_=0,c=[];for(let d=0;d<i.length;d++){let E=i[d],m=o.get(E);a[d]=m,_+=m*m,m>n&&c.push(E)}return{raw:t,norm:s,tokens:i,weights:a,tokenMap:o,normSq:_,vetoTokens:c}}function $r(t,e,n){if(t.norm!==""&&t.norm===e.norm&&zt(t.raw,e.raw))return{tier:"exact",method:"exact",score:1};let r=n.minSharedTokens??2,s=t.tokens,o=e.tokenMap;if(s.length<r||o.size<r)return{tier:"none",method:"none",score:0};let i=t.vetoTokens;for(let T=0;T<i.length;T++)if(!o.has(i[T]))return{tier:"none",method:"none",score:0};let a=t.tokenMap,_=e.vetoTokens;for(let T=0;T<_.length;T++)if(!a.has(_[T]))return{tier:"none",method:"none",score:0};let c=t.weights,d=0,E=0;for(let T=0;T<s.length;T++){let R=o.get(s[T]);R!==void 0&&(d++,E+=c[T]*R)}if(d<r)return{tier:"none",method:"none",score:0};let m=t.normSq===0||e.normSq===0?0:E/Math.sqrt(t.normSq*e.normSq);return m>=n.cosineThreshold?{tier:"candidate",method:"idf_cosine",score:m}:{tier:"none",method:"none",score:0}}function Hr(t,e){return t.prepare("SELECT doc_count FROM dedup_meta WHERE project = ?").get(e)?.doc_count??0}function Br(t,e,n){let r=Hr(t,e),s=n===void 0?t.prepare("SELECT token, df FROM token_df WHERE project = ?").all(e):t.prepare("SELECT token, df FROM token_df WHERE project = ? AND token IN (SELECT value FROM json_each(?))").all(e,JSON.stringify([...new Set(n)])),o=new Map(s.map(i=>[i.token,i.df]));return{idfFn:wr(i=>o.get(i)??0,r),docCount:r}}function Wr(t){return t.prepare("INSERT OR IGNORE INTO observation_dedup_candidates (observation_id, duplicate_of_id, project, method, score, status, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")}function Gr(t,e,n){return Hr(t,e)>=n}function Hi(t,e,n=Number.POSITIVE_INFINITY){return t.transaction(()=>{let r=t.prepare("SELECT COUNT(*) c FROM observations WHERE project = ?").get(e).c;if(r>n)return l.warn("DEDUP",`Skipping dedup backfill for project ${e}: ${r} rows exceeds cap ${n} (CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS)`),0;let s=t.prepare("SELECT o.id, o.title, o.agent_id, o.agent_type, s.platform_source FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.project = ?").all(e),o=t.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?"),i=t.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, ?)"),a=new Map;for(let _ of s){o.run(qe(e,_.platform_source,_.title,he(_.agent_id,_.agent_type)),_.id);for(let c of new Set(Re(_.title)))a.set(c,(a.get(c)??0)+1)}t.prepare("DELETE FROM token_df WHERE project = ?").run(e);for(let[_,c]of a)i.run(e,_,c);return t.prepare("INSERT INTO dedup_meta (project, doc_count, last_rebuild_doc_count, deleted_since_rebuild) VALUES (?, ?, ?, 0) ON CONFLICT(project) DO UPDATE SET doc_count = excluded.doc_count, last_rebuild_doc_count = excluded.last_rebuild_doc_count, deleted_since_rebuild = 0").run(e,s.length,s.length),s.length}).immediate()}function Bi(t,e,n){let r=Math.trunc(n.maxBackfillRows),s=Number.isSafeInteger(r)&&r<Number.MAX_SAFE_INTEGER?Math.max(0,r)+1:-1,o=t.prepare("SELECT id, title FROM observations WHERE project = ? AND title IS NOT NULL ORDER BY id ASC LIMIT ?").all(e,s);if(o.length<2)return 0;if(o.length>n.maxBackfillRows)return l.warn("DEDUP",`Skipping dedup sweep for project ${e}: more than ${n.maxBackfillRows} rows`),0;let{idfFn:i,docCount:a}=Br(t,e),_={cosineThreshold:n.cosineThreshold,vetoThetaIdf:Fr(n.idfVetoDf,a),minSharedTokens:n.minSharedTokens},c=o.map(A=>new Set(Re(A.title))),d=new Map;for(let A of c)for(let y of A)d.set(y,(d.get(y)??0)+1);let E=Math.max(2,Math.ceil(Math.sqrt(o.length))*4),m=new Map;c.forEach((A,y)=>{for(let w of A){let S=d.get(w);if(S<2||S>E)continue;let u=m.get(w);u||(u={ids:[],cursor:0},m.set(w,u)),u.ids.push(y)}});let T=Wr(t),R=new Date().toISOString(),N=Date.now(),O=0,M=new Uint32Array(o.length),g=[],D=new Array(o.length);for(let A=0;A<o.length;A++){for(let w of c[A]){let S=m.get(w);if(!S)continue;let{ids:u}=S;for(;S.cursor<u.length&&u[S.cursor]<=A;)S.cursor++;for(let L=S.cursor;L<u.length;L++){let p=u[L],h=M[p];h===0&&g.push(p),M[p]=h+1}}if(g.length===0)continue;let y;for(let w=0;w<g.length;w++){let S=g[w],u=M[S];if(M[S]=0,u<n.minSharedTokens)continue;y??=D[A]??=pt(o[A].title,i,_.vetoThetaIdf,c[A]);let L=D[S]??=pt(o[S].title,i,_.vetoThetaIdf,c[S]),p=$r(y,L,_);p.tier==="candidate"&&(O+=T.run(o[S].id,o[A].id,e,p.method,p.score,"pending",R,N).changes)}g.length=0}return O}function Xr(t,e){return t.prepare("SELECT DISTINCT project FROM observations").all().map(r=>r.project).map(r=>{let s=Hi(t,r,e.maxBackfillRows),o=Bi(t,r,e);return{project:r,docs:s,candidates:o}})}function jr(t,e,n,r,s){if(!r)return 0;let o=A=>t.prepare(`SELECT id, title, created_at_epoch FROM observations WHERE project = ? AND id != ? AND title IS NOT NULL AND created_at_epoch ${A} ${ie} ORDER BY created_at_epoch DESC, id DESC LIMIT ?`).all(e,n,s.maxScan),i=o(">="),a=o("<"),_=[...i,...a].sort((A,y)=>_e(y.created_at_epoch)-_e(A.created_at_epoch)||y.id-A.id).slice(0,s.maxScan);if(_.length===0)return 0;let c=Re(r),d=new Set(c),E=_.map(A=>{let y=Re(A.title);for(let w of y)d.add(w);return y}),{idfFn:m,docCount:T}=Br(t,e,d),R={cosineThreshold:s.cosineThreshold,vetoThetaIdf:Fr(s.idfVetoDf,T),minSharedTokens:s.minSharedTokens};_.length===s.maxScan&&l.debug("DEDUP",`Tier-1 scan hit MAX_SCAN=${s.maxScan} for project ${e}; older rows covered by dedup-scan`);let N=Wr(t),O=new Date().toISOString(),M=Date.now(),g=pt(r,m,R.vetoThetaIdf,c),D=0;for(let A=0;A<_.length;A++){let y=_[A],w=pt(y.title,m,R.vetoThetaIdf,E[A]),S=$r(g,w,R);S.tier==="candidate"&&(D+=N.run(n,y.id,e,S.method,S.score,"pending",O,M).changes)}return D}var mt=["private","claude-mem-context","system_instruction","system-instruction","persisted-output","system-reminder"],Wi=new Set(mt),Kr=/<([A-Za-z_][A-Za-z0-9_-]*)/y,Vr=/<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y;function Gi(t){let e=Object.fromEntries(mt.map(d=>[d,0]));if(!t.includes("<"))return{text:t,counts:e,total:0};let n=t.length,r=-1,s=new Map,o=[],i=0,a=0;for(;a<n;){if(t.charCodeAt(a)!==60){a+=1;continue}Vr.lastIndex=a;let d=Vr.exec(t);if(d){let m=d[1],T=s.get(m),R=T&&T.head<T.items.length?T.items[T.head]:void 0;R&&a>=R.attrEnd&&(T.head+=1,o.push([R.start,a+d[0].length]),e[m]+=1,i+=1),a+=d[0].length;continue}Kr.lastIndex=a;let E=Kr.exec(t);if(E&&Wi.has(E[1])){let m=E[1],T=a+E[0].length;if(T>r){let O=t.indexOf(">",T);r=O===-1?n:O}let R={start:a,attrEnd:r},N=s.get(m);N?N.items.push(R):s.set(m,{items:[R],head:0}),a=T;continue}a+=1}o.sort((d,E)=>d[0]-E[0]);let _="",c=0;for(let[d,E]of o)d>c&&(_+=t.slice(c,d)),E>c&&(c=E);return _+=t.slice(c),{text:_,counts:e,total:i}}var qr=100;function Xi(t){return ji(t,Gi(t))}function ji(t,{text:e,counts:n,total:r}){return r>qr&&l.warn("SYSTEM","tag count exceeds limit",void 0,{tagCount:r,maxAllowed:qr,contentLength:t.length}),{stripped:Ae(e.trim(),Xe()).redacted,counts:n}}function Ne(t){return Xi(t).stripped}var Ki=["task-notification"],Y_=new RegExp(`^\\s*<(${Ki.join("|")})\\b[^>]*>(?:(?!<\\1\\b|</\\1\\b)[\\s\\S])*</\\1>\\s*$`),J_=256*1024;function Yr(t,e,n){let r=Math.min(t.length,Math.max(0,Math.floor(e))),s=Math.max(r,t.length-Math.max(0,Math.floor(n))),o=i=>{let a=t.charCodeAt(i-1),_=t.charCodeAt(i);return a>=55296&&a<=56319&&_>=56320&&_<=57343};return o(r)&&r--,o(s)&&s++,{head:t.slice(0,r),tail:t.slice(s)}}var le=4e3,Ye="[media prompt]",Jr="";function pe(t){let e=Ne(t).trim();return e.length<=le?e:(l.debug("DB","Truncated stored prompt text to the configured cap",{originalLength:e.length,storedLength:le}),`${Yr(e,le-1,0).head}\u2026`)}function zr(t){return t.length>=le-1&&t.endsWith("\u2026")}function Qr(t,e,n,r,s){let o=Date.now()-r,i=s!==void 0?"up.session_db_id = ?":"up.content_session_id = ?",a=s??e;return t.prepare(`
    SELECT
      up.*,
      s.memory_session_id,
      s.project,
      COALESCE(s.platform_source, '${f}') as platform_source
    FROM user_prompts up
    JOIN sdk_sessions s ON up.session_db_id = s.id
    WHERE ${i}
      AND up.prompt_text = ?
      AND up.created_at_epoch >= ?
    ORDER BY up.created_at_epoch DESC
    LIMIT 1
  `).get(a,n,o)??void 0}function Zr(t,e){let n=t.prepare(`
    SELECT up.prompt_number AS promptNumber, up.prompt_text AS text, up.submitted_by_agent_id AS agentId
    FROM user_prompts up
    WHERE up.session_db_id = ?
      AND (up.submitted_by_agent_id IS NULL OR up.submitted_by_agent_id = '${Jr}')
      AND ${xe}
    ORDER BY up.prompt_number ASC, up.created_at_epoch ASC, up.id ASC
  `).all(e),r=n.flatMap((s,o)=>s.agentId===null?[]:[{promptNumber:s.promptNumber,text:s.text,isFirstOfSession:o===0,isStoredCopyCut:zr(s.text)}]);return{prompts:r,unattributedPromptCount:n.length-r.length}}var es=120,Vi=new RegExp(`<(?:${mt.join("|")})(?=[\\s>/])`,"i");function qi(t){let e=Ne(t.length>le?t.slice(0,le):t),n=e.search(Vi);return n<0?e:e.slice(0,n)}function ts(t){if(!t)return null;let e=qi(t).trim();if(!e||e===Ye)return null;let n=Array.from(e);return n.length<=es?e:`${n.slice(0,es-1).join("").trimEnd()}\u2026`}var Yi=require("bun:sqlite");var ns=5e3,Ji=4194304,Ie=81;function rs(t){let e=t.prepare("PRAGMA user_version");try{return e.get().user_version}finally{e.finalize()}}var Tt=class extends Error{reason="schema_newer_than_binary";constructor(e){super(e),this.name="SchemaNewerThanBinaryError"}};function St(t,e){t.run(`PRAGMA busy_timeout = ${ns}`);let n=rs(t);if(!(n<=e))throw new Tt(`SQLite database has schema v${n}; this claude-mem knows up to schema v${e}. Upgrade claude-mem before opening this database.`)}function ft(t,e){St(t,e),rs(t)<e&&t.run(`PRAGMA user_version = ${e}`)}function ss(t,e){t.transaction(()=>ft(t,e)).immediate()}function zi(t){let e=t.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    LIMIT 1
  `);try{return e.get()!=null}finally{e.finalize()}}function Oe(t,e,n){try{t.run(e)}catch(r){let s=r instanceof Error?r:new Error(String(r));throw l.warn("DB",`Failed to apply SQLite pragma ${n}`,{sql:e},s),r}}function Zt(t,e={}){let{enableWal:n=!0,enableIncrementalAutoVacuum:r=!0}=e;Oe(t,`PRAGMA busy_timeout = ${ns}`,"busy_timeout"),Oe(t,"PRAGMA foreign_keys = ON","foreign_keys"),Oe(t,"PRAGMA synchronous = NORMAL","synchronous"),Oe(t,`PRAGMA journal_size_limit = ${Ji}`,"journal_size_limit"),r&&!zi(t)&&Oe(t,"PRAGMA auto_vacuum = INCREMENTAL","auto_vacuum"),n&&Oe(t,"PRAGMA journal_mode = WAL","journal_mode")}var ld=Date.UTC(2027,0,1);var Qi=80;function os(t,e){return t.query("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?").get("table",e)!==null}function as(t,e){t.transaction(()=>{os(t,"observer_usage_tracking")||(t.run(`CREATE TABLE IF NOT EXISTS observer_model_calls (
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
      )`),t.run("CREATE INDEX IF NOT EXISTS idx_observer_model_calls_ended_at ON observer_model_calls(ended_at_epoch)"),os(t,"observer_usage_legacy_daily")||ta(t,e),t.run(`CREATE TABLE observer_usage_tracking (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        tracked_since_epoch INTEGER NOT NULL
      )`),t.query("INSERT INTO observer_usage_tracking (id, tracked_since_epoch) VALUES (1, ?)").run(e)),t.query("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Qi,new Date(e).toISOString())}).immediate()}var is=864e5,Zi=1e12;function ea(t,e){return(Math.floor(t/is)-(e-1))*is}function ta(t,e){t.run(`CREATE TABLE observer_usage_legacy_daily (
    day_utc TEXT NOT NULL,
    model TEXT NOT NULL,
    discovery_tokens INTEGER NOT NULL,
    PRIMARY KEY (day_utc, model)
  ) WITHOUT ROWID`);let n=ea(e,30);t.query(`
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
  `).run({$start:n,$cutover:e,$millis:Zi})}function en(t){let e=`a.id IN (${t.candidateAttachmentIdsSql})
      AND a.state!='deleted'
      AND NOT EXISTS (SELECT 1 FROM media_event_refs r
        WHERE r.attachment_id=a.id AND NOT (${t.eventRefsBeingRemovedSql}))
      AND NOT EXISTS (SELECT 1 FROM observation_media_links l
        WHERE l.attachment_id=a.id AND NOT (${t.observationLinksBeingRemovedSql}))`;return[`INSERT OR IGNORE INTO media_cleanup_jobs (attachment_id, directory, queued_at)
      SELECT a.id, a.id, CAST(strftime('%s','now') AS INTEGER)*1000 FROM media_attachments a
      WHERE ${e}`,`INSERT OR IGNORE INTO media_cloud_deletions (attachment_id, queued_at)
      SELECT a.id, CAST(strftime('%s','now') AS INTEGER)*1000 FROM media_attachments a
      WHERE ${e}
        AND a.origin='native' AND (a.upload_state='uploaded' OR a.upload_attempts>0)`,`UPDATE media_attachments SET state='deleted', upload_state='cancelled'
      WHERE id IN (SELECT a.id FROM media_attachments a WHERE ${e})`]}var gt="SELECT event_key FROM media_events WHERE session_db_id=OLD.id",na=en({candidateAttachmentIdsSql:"SELECT attachment_id FROM observation_media_links WHERE observation_id=OLD.id",eventRefsBeingRemovedSql:"0",observationLinksBeingRemovedSql:"l.observation_id=OLD.id"}),ra=en({candidateAttachmentIdsSql:`SELECT attachment_id FROM media_event_refs WHERE event_key IN (${gt})`,eventRefsBeingRemovedSql:`r.event_key IN (${gt})`,observationLinksBeingRemovedSql:"0"}),hd=en({candidateAttachmentIdsSql:"SELECT attachment_id FROM media_event_refs WHERE event_key=$eventKey",eventRefsBeingRemovedSql:"r.event_key=$eventKey",observationLinksBeingRemovedSql:"0"});function cs(t){t.transaction(()=>{t.exec(`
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
    `),Je(t,"media_attachments","origin","TEXT NOT NULL DEFAULT 'native'"),Je(t,"media_attachments","upload_attempts","INTEGER NOT NULL DEFAULT 0"),Je(t,"media_attachments","upload_retry_at","INTEGER NOT NULL DEFAULT 0"),Je(t,"media_attachments","upload_error","TEXT"),t.exec("CREATE INDEX IF NOT EXISTS idx_media_attachments_upload ON media_attachments(upload_state, upload_retry_at)"),Je(t,"media_events","carry_prompt_number","INTEGER"),t.exec(`CREATE INDEX IF NOT EXISTS idx_media_events_carry ON media_events(session_db_id, carry_prompt_number)
      WHERE carry_prompt_number IS NOT NULL`),t.exec(`
      -- Recreated every startup so an older trigger definition never lingers.
      DROP TRIGGER IF EXISTS media_observation_delete;
      CREATE TRIGGER media_observation_delete AFTER DELETE ON observations BEGIN
        ${na.join(`;
        `)};
        DELETE FROM observation_media_links WHERE observation_id=OLD.id;
        DELETE FROM media_event_results WHERE observation_id=OLD.id;
      END;
      DROP TRIGGER IF EXISTS media_session_delete;
      CREATE TRIGGER media_session_delete BEFORE DELETE ON sdk_sessions BEGIN
        ${ra.join(`;
        `)};
        DELETE FROM media_event_refs WHERE event_key IN (${gt});
        DELETE FROM media_event_results WHERE event_key IN (${gt});
        UPDATE media_events SET state='deleted' WHERE session_db_id=OLD.id;
      END;
    `);let e=new Date().toISOString();t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(69,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(70,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(71,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(72,e)})()}function Je(t,e,n,r){t.prepare(`PRAGMA table_info(${e})`).all().some(o=>o.name===n)||t.exec(`ALTER TABLE ${e} ADD COLUMN ${n} ${r}`)}var ze="\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Myanmar}\\p{Script=Bopomofo}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF",tn=new RegExp(`[${ze}]`,"u"),Od=new RegExp(`[${ze}]+|[^\\s${ze}]+`,"gu");var Id=new RegExp(`(?<=[${ze}])\\+(?=[${ze}])`,"gu");var Fd=1440*60*1e3;var Rt=t=>`(SELECT state = 'ready' OR ${t}.id <= cursor FROM tool_uses_search_schema WHERE id = 1)`,jd=`
CREATE TRIGGER tool_uses_fts_ai AFTER INSERT ON tool_uses WHEN ${Rt("new")} BEGIN
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response) VALUES(new.id, new.tool_input, new.tool_response);
END;
CREATE TRIGGER tool_uses_fts_ad AFTER DELETE ON tool_uses WHEN ${Rt("old")} BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    VALUES('delete', old.id, old.tool_input, old.tool_response);
END;
CREATE TRIGGER tool_uses_fts_au AFTER UPDATE OF id, tool_input, tool_response ON tool_uses
WHEN old.id IS NOT new.id OR old.tool_input IS NOT new.tool_input OR old.tool_response IS NOT new.tool_response BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    SELECT 'delete', old.id, old.tool_input, old.tool_response WHERE ${Rt("old")};
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response)
    SELECT new.id, new.tool_input, new.tool_response WHERE ${Rt("new")};
END;`;var ca=require("bun:sqlite"),ls=require("node:crypto");var ps=["title","subtitle","narrative","text"],ms=["facts","concepts"],Ts=["files_read","files_modified"],Ss=["project","type"],fs=["request","investigated","learned","completed","next_steps","notes"];var Jd=1024n*1024n;function Es(t){return`CASE WHEN json_valid(${t}) AND instr(${t}, char(0)) = 0 THEN
    CASE WHEN json_type(${t}) IN ('array', 'text') THEN coalesce((
      SELECT group_concat(value, ' ') FROM json_each(${t}) WHERE type = 'text'
    ), '') ELSE '' END
    ELSE ${t} END`}function _a(t,e){let n=ps.map(s=>`${t}.${s}`),r=ms.map(s=>`${t}.${s}`);return e?[...n,...r.map(Es),...Ss.map(s=>`${t}.${s}`),...Ts.map(s=>Es(`${t}.${s}`))]:[...n,...r]}function da(t,e){let n=fs.map(r=>`${t}.${r}`);return e?[...n,`${t}.project`]:n}function us(t,e,n){return{index:`${t}_substring_fts`,cursor:`${t}_substring_cursor`,bodyVersion:(0,ls.createHash)("sha256").update(JSON.stringify([Ea(n,"row"),e])).digest("hex"),triggers:[`${t}_substring_ai`,`${t}_substring_ad`,`${t}_substring_au`],indexedColumns:["id",...e],columns:n}}var zd={observations:us("observation",[...ps,...ms,...Ss,...Ts],_a),session_summaries:us("summary",[...fs,"project"],da)};function Ea(t,e){let n=t(e,!0).map(r=>`coalesce(${r}, '')`).join(" || ' ' || ");return String.raw`(SELECT CASE WHEN instr(value, char(0)) THEN
    json_extract(replace(replace(json_quote(value), '\\', '\u005c'), '\u0000', ' '), '$')
    ELSE value END FROM (SELECT ${n} AS value))`}var Qd=new RegExp("[ik]|(?=[^\\x00-\\x7f])\\p{Cased}","u");var ga=require("bun:sqlite");var nE=512*1024;var gs=require("child_process");var As=require("util");var ua=new Set(["HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","NO_PROXY","http_proxy","https_proxy","all_proxy","no_proxy","npm_config_proxy","npm_config_https_proxy","npm_config_noproxy","NODE_USE_ENV_PROXY","node_use_env_proxy","NODE_EXTRA_CA_CERTS"]),sE=new Set(["CLAUDE_CODE_OAUTH_TOKEN","CLAUDE_CODE_GIT_BASH_PATH","CLAUDE_CODE_TMPDIR","CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS","CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC","CLAUDE_CODE_PATH","CLAUDE_CODE_USE_BEDROCK","CLAUDE_CODE_USE_VERTEX","CLAUDE_CODE_USE_FOUNDRY","CLAUDE_CODE_SKIP_BEDROCK_AUTH","CLAUDE_CODE_SKIP_VERTEX_AUTH","CLAUDE_CODE_SKIP_FOUNDRY_AUTH","ANTHROPIC_BEDROCK_BASE_URL","AWS_REGION","AWS_PROFILE","AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_SESSION_TOKEN","ANTHROPIC_VERTEX_PROJECT_ID","CLOUD_ML_REGION","GOOGLE_APPLICATION_CREDENTIALS",...ua]);var cE=15*6e4,_E=840*6e4;var fE=(0,As.promisify)(gs.execFile);var pa=5e3;var ma=16,Ta=2e4,LE=(Ta+2)*65*3+1024*64;var Sa=32;var bE=Sa*ma;var CE=60*6e4;var DE=3*pa;function nn(t,e){return!e||e.hiddenCommitShas.length===0?null:{sql:`(${t} IS NULL OR ${t} NOT IN (SELECT value FROM json_each(?)))`,params:[JSON.stringify(e.hiddenCommitShas)]}}var rn=`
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
`,sn=`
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
`;var Rs=`(SELECT id, rev,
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
      END AS candidate FROM sync_outbox))`,Aa=`(SELECT * FROM ${Rs} ORDER BY id LIMIT 1)`;var ht=t=>`CASE WHEN json_valid(o.body) THEN json_extract(o.body, '$.payload.${t}') END`,Ra={kind:"o.kind",localId:"o.origin_local_id",rev:"o.entity_rev",deleted:"o.deleted",project:ht("project"),memory:ht("memory_session_id"),content:ht("content_session_id"),merged:ht("merged_into_project")};var hu=Jt("list_name");function hs(t){t.run(`CREATE TABLE IF NOT EXISTS sync_recovery_jobs (
    id TEXT PRIMARY KEY, preview_token TEXT NOT NULL UNIQUE, device_id TEXT NOT NULL,
    scope_json TEXT NOT NULL, epoch TEXT, status TEXT NOT NULL, pause_reason TEXT,
    created_at_epoch INTEGER NOT NULL, updated_at_epoch INTEGER NOT NULL)`),t.run(`CREATE TABLE IF NOT EXISTS sync_recovery_items (
    job_id TEXT NOT NULL, kind TEXT NOT NULL, origin_local_id TEXT NOT NULL, entity_id TEXT NOT NULL,
    selected_rev TEXT NOT NULL, selected_sha256 TEXT NOT NULL, estimated_bytes INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'selected', queued_rev TEXT, queued_sha256 TEXT, queued_epoch TEXT,
    acknowledged_epoch TEXT, detail TEXT, updated_at_epoch INTEGER NOT NULL,
    PRIMARY KEY(job_id, kind, origin_local_id))`),t.query("PRAGMA table_info(sync_recovery_items)").all().some(n=>n.name==="queued_epoch")||t.run("ALTER TABLE sync_recovery_items ADD COLUMN queued_epoch TEXT"),t.run("CREATE INDEX IF NOT EXISTS idx_sync_recovery_selection ON sync_recovery_items(job_id, status, kind, origin_local_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_sync_recovery_entity_revision ON sync_recovery_items(entity_id, queued_rev, queued_sha256)"),t.run("CREATE INDEX IF NOT EXISTS idx_sync_recovery_jobs_active ON sync_recovery_jobs(device_id, status, created_at_epoch)"),t.run(`CREATE TABLE IF NOT EXISTS sync_recovery_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, entity_id TEXT NOT NULL,
    entity_rev TEXT NOT NULL, operation_sha256 TEXT NOT NULL, epoch TEXT, event TEXT NOT NULL,
    created_at_epoch INTEGER NOT NULL)`)}var Ns=`CASE WHEN json_valid(o.concepts) THEN CASE
    WHEN json_type(o.concepts) = 'array' THEN o.concepts
    WHEN json_type(o.concepts) = 'text' THEN json_array(json_extract(o.concepts, '$'))
    ELSE json_array(o.concepts) END ELSE json_array(o.concepts) END`;var Le=["observation","summary","prompt"];var Qe={observation:["title","subtitle","narrative","text","facts"],summary:["request","investigated","learned","completed","next_steps","notes"],prompt:["prompt_text"]};function Os(t){return t.map(e=>e?.trim()).filter(Boolean).join(`
`)}function Oa(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(n=>typeof n=="string"):[typeof e=="string"?e:t]}catch{return[t]}}function Is(t){return Os(Qe.observation.flatMap(e=>e==="facts"?Oa(t.facts):[t[e]]))}function Ls(t){return Os(Qe.summary.map(e=>t[e]))}function bs(t){return t.prompt_text?.trim()??""}var on={observation:{table:"observations",render:Is},summary:{table:"session_summaries",render:Ls},prompt:{table:"user_prompts",render:bs}},be=8,Gu=1<<be;function Cs(t){t.run(`
    CREATE TABLE IF NOT EXISTS search_vectors (
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${Le.map(e=>`'${e}'`).join(", ")})),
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
  `),t.run(`
    CREATE TABLE IF NOT EXISTS search_vector_failures (
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${Le.map(e=>`'${e}'`).join(", ")})),
      doc_id INTEGER NOT NULL,
      model TEXT NOT NULL,
      text_hash TEXT NOT NULL,
      error TEXT NOT NULL,
      failed_at_epoch INTEGER NOT NULL,
      PRIMARY KEY (doc_kind, doc_id, model)
    ) WITHOUT ROWID
  `),t.run(`
    CREATE TABLE IF NOT EXISTS search_index_revisions (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      documents INTEGER NOT NULL,
      vectors INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO search_index_revisions VALUES (1, 0, 0);
  `);for(let e of["INSERT","UPDATE","DELETE"])t.run(`
      CREATE TRIGGER IF NOT EXISTS search_index_vectors_${e} AFTER ${e} ON search_vectors
      BEGIN UPDATE search_index_revisions SET vectors = vectors + 1 WHERE id = 1; END
    `),t.run(`
      CREATE TRIGGER IF NOT EXISTS search_index_failures_${e} AFTER ${e} ON search_vector_failures
      BEGIN UPDATE search_index_revisions SET vectors = vectors + 1 WHERE id = 1; END
    `);t.transaction(()=>{let e=t.query("SELECT 1 FROM sqlite_master WHERE name = 'search_index_pages'").get();if(t.run(`
      CREATE TABLE IF NOT EXISTS search_index_pages (
        kind TEXT NOT NULL, page INTEGER NOT NULL, documents INTEGER NOT NULL, vectors INTEGER NOT NULL,
        PRIMARY KEY (kind, page)
      ) WITHOUT ROWID
    `),!e){for(let r of Le)t.run(`INSERT INTO search_index_pages SELECT ?, id >> ${be}, 0, 0
          FROM ${on[r].table} GROUP BY id >> ${be}`,[r]);t.run(`INSERT OR IGNORE INTO search_index_pages SELECT doc_kind, doc_id >> ${be}, 0, 0
        FROM search_vectors GROUP BY doc_kind, doc_id >> ${be}`)}let n=(r,s,o)=>`
      INSERT INTO search_index_pages (kind, page, documents, vectors)
        VALUES (${r}, ${s} >> ${be}, ${o==="documents"?1:0}, ${o==="vectors"?1:0})
      ON CONFLICT (kind, page) DO UPDATE SET ${o} = ${o} + 1;
    `;for(let r of["INSERT","UPDATE","DELETE"]){let s=r==="UPDATE"?["OLD","NEW"]:[r==="INSERT"?"NEW":"OLD"];t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_vectors_${r} AFTER ${r} ON search_vectors
        BEGIN ${s.map(o=>n(`${o}.doc_kind`,`${o}.doc_id`,"vectors")).join(" ")} END`),t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_failures_${r} AFTER ${r} ON search_vector_failures
        BEGIN ${s.map(o=>n(`${o}.doc_kind`,`${o}.doc_id`,"vectors")).join(" ")} END`);for(let o of Le){let{table:i}=on[o],a=["id",...Qe[o]],_=r==="UPDATE"?` OF ${a.join(", ")} ON ${i} WHEN ${a.map(c=>`NEW.${c} IS NOT OLD.${c}`).join(" OR ")}`:` ON ${i}`;t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_${o}_${r} AFTER ${r}${_}
          BEGIN ${s.map(c=>n(`'${o}'`,`${c}.id`,"documents")).join(" ")} END`)}}}).immediate();for(let e of Le){let{table:n}=on[e],r=["id",...Qe[e]],s=`DELETE FROM search_vectors WHERE doc_kind = '${e}' AND doc_id = OLD.id; DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id;`,o="UPDATE search_index_revisions SET documents = documents + 1 WHERE id = 1;",i=r.map(a=>`NEW.${a} IS NOT OLD.${a}`).join(" OR ");t.run(`
      CREATE TRIGGER IF NOT EXISTS search_vectors_${e}_delete AFTER DELETE ON ${n}
      BEGIN ${s} END;
      CREATE TRIGGER IF NOT EXISTS search_vectors_${e}_update
      AFTER UPDATE OF ${r.join(", ")} ON ${n}
      WHEN ${i}
      BEGIN ${s} END;
      CREATE TRIGGER IF NOT EXISTS search_vector_failures_${e}_delete AFTER DELETE ON ${n}
      BEGIN DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS search_vector_failures_${e}_update
      AFTER UPDATE OF ${r.join(", ")} ON ${n}
      WHEN ${i}
      BEGIN DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_insert AFTER INSERT ON ${n}
      BEGIN ${o} END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_delete AFTER DELETE ON ${n}
      BEGIN ${o} END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_update
      AFTER UPDATE OF ${r.join(", ")} ON ${n}
      WHEN ${i}
      BEGIN ${o} END;
    `)}}var Ds=require("zod"),Ms=["user","assistant"],ju=Ds.z.enum(Ms);function ys(t){t.run(`
    CREATE TABLE IF NOT EXISTS transcript_segments (
      session_db_id INTEGER NOT NULL,
      prompt_number INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN (${Ms.map(e=>`'${e}'`).join(", ")})),
      chunk_index INTEGER NOT NULL,
      text TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL,
      PRIMARY KEY (session_db_id, prompt_number, role, chunk_index)
    ) WITHOUT ROWID
  `),t.run(`
    CREATE TRIGGER IF NOT EXISTS forget_transcript_segments AFTER DELETE ON sdk_sessions
    BEGIN
      DELETE FROM transcript_segments WHERE session_db_id = OLD.id;
    END
  `),t.run(`
    CREATE TRIGGER IF NOT EXISTS forget_transcript_prompt AFTER DELETE ON user_prompts
    BEGIN
      DELETE FROM transcript_segments
      WHERE session_db_id = OLD.session_db_id AND prompt_number = OLD.prompt_number;
    END
  `),t.run(`
    CREATE TRIGGER IF NOT EXISTS forget_transcript_summary AFTER DELETE ON session_summaries
    WHEN OLD.prompt_number IS NOT NULL
    BEGIN
      DELETE FROM transcript_segments
      WHERE role = 'assistant'
        AND prompt_number = OLD.prompt_number
        AND session_db_id IN (SELECT id FROM sdk_sessions WHERE memory_session_id = OLD.memory_session_id);
    END
  `)}var ks=5*6e4,vs=`
  CREATE TABLE IF NOT EXISTS sync_entity_heads (
    entity_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_device_id TEXT NOT NULL,
    origin_local_id TEXT NOT NULL,
    entity_rev TEXT NOT NULL,
    operation_sha256 TEXT NOT NULL,
    deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
    updated_at_epoch INTEGER NOT NULL
  )`,Us=`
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
  )`,ws=`
  CREATE TABLE IF NOT EXISTS sync_launch_exclusions (
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_local_id TEXT NOT NULL,
    through_rev TEXT NOT NULL,
    PRIMARY KEY (kind, origin_local_id)
  )`,C=t=>typeof t=="object"&&t!==null?JSON.stringify(t):t??null;function xs(t){let e=[],n=[],r=new Set,s=new Set;for(let o of t){for(let i of o.files_read??[])!i||r.has(i)||(r.add(i),e.push(i));for(let i of o.files_modified??[])!i||s.has(i)||(s.add(i),n.push(i))}return{files_read:e,files_edited:n}}var Ia=200,La=1e3,an=`char(${[9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279].join(", ")})`,ba=56,Ca=57;function Da(t){return`session_summaries ss ${t?"JOIN":"LEFT JOIN"} sdk_sessions s ON s.memory_session_id = ss.memory_session_id`}function cn(t){let e=Number(t);return Number.isSafeInteger(e)&&e>0?e:void 0}function _n(t){return typeof t.merged_into_project=="string"&&t.merged_into_project?[t.project,t.merged_into_project]:[t.project]}function En(t,e){return e<=0?[]:Array.from({length:e},(n,r)=>r===0?t:0)}var un=class{db;syncOpsEnabled;onSearchDocumentSaved;statementCache=new Map;localSyncDeviceId="";constructor(e=Mt,n={}){this.syncOpsEnabled=n.syncOpsEnabled??!0,this.onSearchDocumentSaved=n.onSearchDocumentSaved,e instanceof dn.Database?this.db=e:(e!==":memory:"&&ve(x),this.db=new dn.Database(e)),St(this.db,Ie),Zt(this.db),ss(this.db,Ie),this.initializeSchema(),this.ensureWorkerPortColumn(),this.ensurePromptTrackingColumns(),this.removeSessionSummariesUniqueConstraint(),this.addObservationHierarchicalFields(),this.makeObservationsTextNullable(),this.createUserPromptsTable(),this.ensureDiscoveryTokensColumn(),this.createPendingMessagesTable(),this.renameSessionIdColumns(),this.addFailedAtEpochColumn(),this.addOnUpdateCascadeToForeignKeys(),this.addObservationContentHashColumn(),this.addSessionCustomTitleColumn(),this.addSessionPlatformSourceColumn(),this.addObservationModelColumns(),this.ensureMergedIntoProjectColumns(),this.addObservationSubagentColumns(),this.addObservationsUniqueContentHashIndex(),this.addObservationsMetadataColumn(),this.dropDeadPendingMessagesColumns(),this.ensurePendingMessagesToolUseIdColumn(),this.dropWorkerPidColumn(),this.ensureSDKSessionsPlatformContentIdentity(),this.ensureUserPromptsSessionDbId(),this.ensurePendingMessagesSessionToolUniqueIndex(),this.ensureSyncedAtColumns(),this.ensureSyncOriginColumns(),this.ensureSyncOutbox(),this.ensureSyncEntityLedger(),this.ensureSyncRevisionTextAffinity(),this.initializeSyncHubLaunchBaseline(),this.normalizeConceptTags(),this.ensureSDKSessionsObservedColumns(),this.ensureToolUsesTable(),this.ensureCommittedToolUsesTable(),this.ensureDeletedSessionCutoffTriggers(),this.ensureTelegramWrapupsTable(),this.addDedupTables(),this.refreshUnicodeTitleNormKeys(),this.ensureReinforcementColumns(),this.ensureSessionCwdColumn(),this.dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(),this.ensureProjectNocaseIndexes(),this.ensureAdvisorCallsTable(),this.ensureSessionProjectKeySourceColumn(),this.requeuePromptsDeadLetteredForSize(),this.ensureWorkStateTable(),this.ensureDeliverablesTable(),this.ensureHookSpoolConsumedTable(),this.ensureProjectRecencyIndexes(),this.ensureViewerDateIndexes(),this.ensureSessionCatalogRecencyIndex(),this.ensureMergedIntoProjectCoveringIndexes(),this.ensureNativePromptIdentity(),this.ensureObservationFileIndex(),this.ensureHistoryReplayReceiptsTable(),this.ensurePrivatePromptTurnsTable(),this.ensureHistoryReplayProjects(),this.ensureBranchScopeColumns(),cs(this.db),as(this.db,Date.now()),this.ensureSearchVectors(),this.ensureTranscriptSegments()}ensureTranscriptSegments(){this.db.transaction(()=>{ys(this.db)}).immediate()}ensureSearchVectors(){this.db.transaction(()=>{Cs(this.db)}).immediate()}ensureHistoryReplayReceiptsTable(){this.db.run(`CREATE TABLE IF NOT EXISTS history_replay_receipts (
      source_key TEXT PRIMARY KEY, source_digest TEXT NOT NULL, observation_ids TEXT NOT NULL
    )`),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(76,new Date().toISOString())}ensureHistoryReplayProjects(){this.db.query("SELECT 1 FROM schema_versions WHERE version = 78").get()||this.db.transaction(()=>{this.db.run(`CREATE TABLE IF NOT EXISTS history_replay_projects (
        provider TEXT NOT NULL, conversation_id TEXT NOT NULL, project_id TEXT NOT NULL, project TEXT NOT NULL,
        PRIMARY KEY (provider, conversation_id, project_id)
      ) WITHOUT ROWID`);let e=this.db.query(`SELECT json_extract(o.metadata, '$.importSource.provider') AS provider,
               json_extract(o.metadata, '$.importSource.conversationId') AS conversation_id,
               json_extract(o.metadata, '$.importSource.projectId') AS project_id,
               o.project, o.memory_session_id
        FROM history_replay_receipts r
        JOIN json_each(r.observation_ids) ids
        JOIN observations o ON o.id = ids.value
        WHERE CASE WHEN json_valid(o.metadata) THEN json_extract(o.metadata, '$.sourceFingerprint') END = 'history:' || r.source_key
          AND json_extract(o.metadata, '$.importSource.provider') IN ('claude', 'chatgpt')
          AND json_extract(o.metadata, '$.importSource.projectId') IS NOT NULL`).all(),n=new Map;for(let s of e){let o=[s.provider,s.conversation_id,s.project_id],i=JSON.stringify(o),a=n.get(i)??{key:o,names:new Set};n.set(i,a);let _=s.memory_session_id!==null&&Cn(bn(s.provider,s.conversation_id,s.project_id,s.project),s.memory_session_id);a.names.add(_?s.project:null)}let r=this.db.prepare("INSERT OR IGNORE INTO history_replay_projects VALUES (?, ?, ?, ?)");for(let{key:s,names:o}of n.values()){let[i]=o;o.size===1&&i!==null&&r.run(...s,i)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(78,new Date().toISOString())}).immediate()}ensurePrivatePromptTurnsTable(){this.db.transaction(()=>{this.db.run(`CREATE TABLE IF NOT EXISTS private_prompt_turns (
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
      )`),this.db.run("CREATE INDEX IF NOT EXISTS idx_observation_files_observation ON observation_files(observation_id)");let e=n=>`SELECT o.id, je.value FROM observations o, json_each(o.${n}) je
         WHERE json_valid(o.${n}) AND json_type(o.${n}) = 'array' AND je.type = 'text'`;this.db.run(`INSERT OR IGNORE INTO observation_files(observation_id, path)
        ${e("files_read")} UNION ${e("files_modified")}`),this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(68,new Date().toISOString())}).immediate()}indexObservationFiles(e,n,r){let s=new Set;for(let i of[...n,...r])typeof i=="string"&&i.length>0&&s.add(i);if(s.size===0)return;let o=this.cachedStatement("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of s)o.run(i,e)}ensureNativePromptIdentity(){this.db.transaction(()=>{let e=this.db.query("PRAGMA table_info(user_prompts)").all();for(let n of["native_prompt_id","native_prompt_hash","workspace_sync_account","submitted_by_agent_id"])e.some(r=>r.name===n)||this.db.run(`ALTER TABLE user_prompts ADD COLUMN ${n} TEXT`);this.db.run(`CREATE TABLE IF NOT EXISTS workspace_prompt_sources (
        platform_source TEXT NOT NULL, content_session_id TEXT NOT NULL, transcript_id TEXT NOT NULL,
        prompt_row_id INTEGER REFERENCES user_prompts(id) ON DELETE SET NULL,
        PRIMARY KEY(platform_source, content_session_id, transcript_id))`),this.db.run("CREATE INDEX IF NOT EXISTS idx_workspace_prompt_rows ON workspace_prompt_sources(prompt_row_id)"),this.db.run(`CREATE TRIGGER IF NOT EXISTS remember_deleted_transcript_prompt BEFORE DELETE ON user_prompts
        WHEN OLD.origin_device_id IS NULL AND OLD.native_prompt_id GLOB 'transcript:*'
        BEGIN
          INSERT OR IGNORE INTO workspace_prompt_sources(platform_source, content_session_id, transcript_id, prompt_row_id)
          SELECT COALESCE(NULLIF(s.platform_source,''), '${f}'), s.content_session_id,
            OLD.native_prompt_id, NULL FROM sdk_sessions s WHERE s.id = OLD.session_db_id;
        END`),this.db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_native_identity
        ON user_prompts(session_db_id, native_prompt_id) WHERE native_prompt_id IS NOT NULL`),this.db.run(`CREATE INDEX IF NOT EXISTS idx_user_prompts_legacy_window
        ON user_prompts(session_db_id, created_at_epoch) WHERE native_prompt_id IS NULL`)}).immediate()}refreshUnicodeTitleNormKeys(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 65").get())return;let e=this.db.prepare(`SELECT o.id, o.project, o.title, o.agent_id, o.agent_type,
        s.platform_source FROM observations o LEFT JOIN sdk_sessions s
        ON s.memory_session_id = o.memory_session_id ORDER BY o.id`),n=this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?");try{for(let r of re(e)){let s=r;n.run(qe(s.project,s.platform_source,s.title,he(s.agent_id,s.agent_type)),s.id)}this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(65,new Date().toISOString())}finally{e.finalize(),n.finalize()}}).immediate()}getIndexColumns(e){return this.db.query(`PRAGMA index_info(${JSON.stringify(e)})`).all().map(n=>n.name)}hasUniqueIndexOnColumns(e,n){return this.db.query(`PRAGMA index_list(${e})`).all().some(s=>{if(s.unique!==1)return!1;let o=this.getIndexColumns(s.name);return o.length===n.length&&o.every((i,a)=>i===n[a])})}resolvePromptSessionDbId(e,n,r){if(n!==void 0)return n;let s=r?I(r):void 0;return s?this.db.prepare(`
        SELECT id
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
        LIMIT 1
      `).get(f,s,e)?.id??null:this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE content_session_id = ?
      ORDER BY CASE COALESCE(NULLIF(platform_source, ''), '${f}')
        WHEN '${f}' THEN 0
        ELSE 1
      END, id
      LIMIT 1
    `).get(e)?.id??null}addDedupTables(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(n=>n.name==="occurrence_count")||this.db.run("ALTER TABLE observations ADD COLUMN occurrence_count INTEGER NOT NULL DEFAULT 1"),e.some(n=>n.name==="title_norm_key")||this.db.run("ALTER TABLE observations ADD COLUMN title_norm_key TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_title_norm ON observations(project, title_norm_key)"),this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_token_df_project ON token_df(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_project ON observation_dedup_candidates(project, status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_obs ON observation_dedup_candidates(observation_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(ba,new Date().toISOString())}dropWorkerPidColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(32),r=this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="worker_pid");if(!(e&&!r)){if(r)try{this.db.run("DROP INDEX IF EXISTS idx_pending_messages_worker_pid"),this.db.run("ALTER TABLE pending_messages DROP COLUMN worker_pid"),l.debug("DB","Dropped worker_pid column and its index from pending_messages")}catch(s){l.warn("DB","Failed to drop worker_pid column from pending_messages",{},s instanceof Error?s:new Error(String(s)));return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(32,new Date().toISOString())}}ensureSDKSessionsPlatformContentIdentity(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(33),n=this.hasUniqueIndexOnColumns("sdk_sessions",["content_session_id"]),r=this.hasUniqueIndexOnColumns("sdk_sessions",["platform_source","content_session_id"]),o=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source");if(!(e&&!n&&r&&o)){if(o||this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${f}'`),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${f}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),n){this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildSdkSessionsWithCompositeIdentity(e),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK");let a=i instanceof Error?i:new Error(String(i));throw l.error("DB","Failed to rebuild sdk_sessions with composite identity, rolled back",{},a),i}finally{this.db.run("PRAGMA foreign_keys = ON")}return}this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}}rebuildSdkSessionsWithCompositeIdentity(e){this.db.run("DROP TABLE IF EXISTS sdk_sessions_new"),this.db.run(`
      CREATE TABLE sdk_sessions_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_session_id TEXT NOT NULL,
        memory_session_id TEXT UNIQUE,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL DEFAULT '${f}',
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
        COALESCE(NULLIF(platform_source, ''), '${f}'),
        user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch,
        status, worker_port, prompt_counter, custom_title
      FROM sdk_sessions
    `),this.db.run("DROP TABLE sdk_sessions"),this.db.run("ALTER TABLE sdk_sessions_new RENAME TO sdk_sessions"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}ensureUserPromptsSessionDbId(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(34);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='user_prompts'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString());return}let s=this.db.query("PRAGMA table_info(user_prompts)").all().some(_=>_.name==="session_db_id"),i=this.db.query("PRAGMA foreign_key_list(user_prompts)").all().some(_=>_.table==="sdk_sessions"&&_.from==="content_session_id");if(e&&s&&!i)return;let a=s?`COALESCE(up.session_db_id, (
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${f}')
            WHEN '${f}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        ))`:`(
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${f}')
            WHEN '${f}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        )`;this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildUserPromptsWithSessionDbId(e,a),this.db.run("COMMIT")}catch(_){this.db.run("ROLLBACK");let c=_ instanceof Error?_:new Error(String(_));throw l.error("DB","Failed to rebuild user_prompts with session_db_id, rolled back",{},c),_}finally{this.db.run("PRAGMA foreign_keys = ON")}}rebuildUserPromptsWithSessionDbId(e,n){this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_new"),this.db.run(`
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
        ${n},
        up.content_session_id,
        up.prompt_number,
        up.prompt_text,
        up.created_at,
        up.created_at_epoch
      FROM user_prompts up
    `),this.db.run("DROP TABLE user_prompts"),this.db.run("ALTER TABLE user_prompts_new RENAME TO user_prompts"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_session ON user_prompts(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_claude_session ON user_prompts(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_created ON user_prompts(created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_prompt_number ON user_prompts(prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_lookup ON user_prompts(session_db_id, prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_content_lookup ON user_prompts(content_session_id, prompt_number)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString())}ensurePendingMessagesSessionToolUniqueIndex(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(35);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString());return}let r=this.hasUniqueIndexOnColumns("pending_messages",["session_db_id","tool_use_id"]);if(!(e&&r)){this.db.run("BEGIN TRANSACTION");try{this.recreatePendingSessionToolUniqueIndex(e),this.db.run("COMMIT")}catch(s){this.db.run("ROLLBACK");let o=s instanceof Error?s:new Error(String(s));throw l.error("DB","Failed to recreate ux_pending_session_tool index, rolled back",{},o),s}}}recreatePendingSessionToolUniqueIndex(e){this.db.run("DROP INDEX IF EXISTS ux_pending_session_tool"),this.db.run(`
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
    `),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString())}ensureSyncedAtColumns(){for(let e of["observations","session_summaries","user_prompts"])this.db.query(`PRAGMA table_info(${e})`).all().some(s=>s.name==="synced_at")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN synced_at INTEGER`),l.debug("DB",`Added synced_at column to ${e} table`)),this.db.run(`CREATE INDEX IF NOT EXISTS idx_${e}_unsynced ON ${e}(id) WHERE synced_at IS NULL`);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(39,new Date().toISOString())}ensureSyncOriginColumns(){for(let e of["observations","session_summaries","user_prompts"]){let n=this.db.query(`PRAGMA table_info(${e})`).all(),r=new Set(n.map(s=>s.name));r.has("origin_device_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_device_id TEXT`),l.debug("DB",`Added origin_device_id column to ${e} table`)),r.has("origin_local_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_local_id TEXT`),l.debug("DB",`Added origin_local_id column to ${e} table`)),r.has("sync_rev")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'`),l.debug("DB",`Added sync_rev column to ${e} table`)),this.db.run(`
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
    `);let e=new Set(this.db.query("PRAGMA table_info(sync_outbox)").all().map(n=>n.name));e.has("canonical_body")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN canonical_body TEXT"),e.has("operation_sha256")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN operation_sha256 TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(42,new Date().toISOString())}ensureSyncRevisionTextAffinity(){let e=[{table:"observations",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"session_summaries",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"user_prompts",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"sync_outbox",column:"rev",temporary:"rev_text_v46"}],n=(i,a)=>this.db.query(`PRAGMA table_info(${i})`).all().find(_=>_.name===a),r=i=>i?.type.trim().toUpperCase()==="TEXT";if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(46)&&e.every(i=>r(n(i.table,i.column))))return;this.db.transaction(()=>{for(let i of e){let a=this.db.query(`PRAGMA table_info(${i.table})`).all(),_=a.find(d=>d.name===i.column);if(!_)throw new Error(`schema v46: missing ${i.table}.${i.column}`);for(let d of re(this.db.query(`
          SELECT CAST(id AS TEXT) AS row_id,
                 typeof(${i.column}) AS storage_type,
                 CAST(${i.column} AS TEXT) AS revision
          FROM ${i.table}
        `))){let E=d;if(E.storage_type==="real")throw new Error(`schema v46: ${i.table}.${i.column} row ${E.row_id} is REAL and unrecoverably rounded`);if(E.storage_type!=="integer"&&E.storage_type!=="text")throw new Error(`schema v46: ${i.table}.${i.column} row ${E.row_id} has unsupported ${E.storage_type} storage`);try{Ke(E.revision,{positive:!0})}catch{throw new Error(`schema v46: ${i.table}.${i.column} row ${E.row_id} is not a positive canonical uint64 revision`)}}if(r(_))continue;if(a.some(d=>d.name===i.temporary))throw new Error(`schema v46: unexpected temporary column ${i.table}.${i.temporary}`);this.db.run(`ALTER TABLE ${i.table} ADD COLUMN ${i.temporary} TEXT NOT NULL DEFAULT '1'`),this.db.run(`UPDATE ${i.table} SET ${i.temporary} = CAST(${i.column} AS TEXT)`);let c=this.db.prepare(`
          SELECT CAST(id AS TEXT) AS row_id
          FROM ${i.table}
          WHERE ${i.temporary} <> CAST(${i.column} AS TEXT)
          LIMIT 1
        `).get();if(c)throw new Error(`schema v46: failed to copy ${i.table}.${i.column} row ${c.row_id} exactly`);this.db.run(`ALTER TABLE ${i.table} DROP COLUMN ${i.column}`),this.db.run(`ALTER TABLE ${i.table} RENAME COLUMN ${i.temporary} TO ${i.column}`)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(46,new Date().toISOString())})()}ensureSyncEntityLedger(){hs(this.db),this.db.run(vs),this.widenSyncKindCheck("sync_entity_heads",vs),this.db.run(Us),new Set(this.db.query("PRAGMA table_info(sync_content_outbox)").all().map(n=>n.name)).has("deleted")||(this.db.run("ALTER TABLE sync_content_outbox ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0"),this.db.run(`
        UPDATE sync_content_outbox
        SET deleted = CASE WHEN json_extract(body, '$.deleted') = 1 THEN 1 ELSE 0 END
      `)),this.widenSyncKindCheck("sync_content_outbox",Us),this.db.run("CREATE INDEX IF NOT EXISTS idx_sync_content_outbox_kind_pending ON sync_content_outbox(kind, deleted DESC, id)"),this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(44,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(45,new Date().toISOString())}widenSyncKindCheck(e,n){let r=this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(e);if(!r||r.sql.includes("'work_state'"))return;let s=this.db.query(`PRAGMA table_info(${e})`).all().map(i=>i.name).join(", "),o=`${e}_pre_work_state`;this.db.transaction(()=>{this.db.run(`DROP TABLE IF EXISTS ${o}`),this.db.run(`ALTER TABLE ${e} RENAME TO ${o}`),this.db.run(n),this.db.run(`INSERT INTO ${e} (${s}) SELECT ${s} FROM ${o}`),this.db.run(`DROP TABLE ${o}`)}).immediate(),l.info("DB",`Rebuilt ${e} to admit the work_state sync kind`)}initializeSyncHubLaunchBaseline(){let e=[{table:"observations",kind:"observation"},{table:"session_summaries",kind:"summary"},{table:"user_prompts",kind:"prompt"}],n=this.db.prepare(`
      SELECT 1 AS present FROM sqlite_master
      WHERE type = 'table' AND name = 'sync_launch_exclusions'
    `).get()!=null;this.db.run(ws),this.widenSyncKindCheck("sync_launch_exclusions",ws);let r=this.db.prepare("SELECT version, applied_at FROM schema_versions WHERE version = ?").get(47);if(!r){let a=Date.now();this.db.transaction(()=>{this.db.run("DELETE FROM sync_launch_exclusions");for(let{table:d,kind:E}of e)this.db.prepare(`
            INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
            SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
            FROM ${d}
            WHERE origin_device_id IS NULL
          `).run(E),this.db.prepare(`
            UPDATE ${d} SET synced_at = ?
            WHERE synced_at IS NULL AND origin_device_id IS NULL
          `).run(a);this.db.run("DELETE FROM sync_outbox"),this.db.run("DELETE FROM sync_content_outbox"),this.db.run("DELETE FROM sync_dead_letter"),this.db.run("DELETE FROM sync_state");let c=new Date(a).toISOString();this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(47,c),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,c)})();return}if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(48)&&n)return;let o=Date.parse(r.applied_at);if(!Number.isSafeInteger(o)||o<0)throw new Error(`schema v48: invalid v47 applied_at ${r.applied_at}`);this.db.transaction(()=>{for(let{table:a,kind:_}of e)this.db.prepare(`
          INSERT OR IGNORE INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
          SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
          FROM ${a}
          WHERE origin_device_id IS NULL
            AND synced_at > 0
            AND synced_at <= ?
        `).run(_,o);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,new Date().toISOString())})()}normalizeConceptTags(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(49))return;let n=0;this.db.transaction(()=>{let s=this.db.prepare(`
        SELECT CAST(id AS TEXT) AS id, origin_device_id, CAST(sync_rev AS TEXT) AS sync_rev
        FROM observations
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `).all();n=s.length,this.db.run(`
        UPDATE observations
        SET concepts = (
          SELECT json_group_array(
            CASE WHEN instr(value, ':') > 0
                 THEN trim(substr(value, 1, instr(value, ':') - 1))
                 ELSE value END)
          FROM json_each(observations.concepts))
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `);for(let o of s){if(o.origin_device_id!==null)continue;let i=lt(o.sync_rev);this.db.prepare(`
          UPDATE observations SET sync_rev = ?, synced_at = NULL
          WHERE id = ? AND origin_device_id IS NULL
        `).run(i,o.id)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(49,new Date().toISOString())})(),l.debug("DB",`Normalized prefixed concept tags in ${n} observations (v49)`)}dropDeadPendingMessagesColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(31),n=this.db.query("PRAGMA table_info(pending_messages)").all(),r=new Set(n.map(i=>i.name)),o=["retry_count","failed_at_epoch","completed_at_epoch"].filter(i=>r.has(i));if(!(e&&o.length===0)){if(o.length>0){this.db.run("BEGIN TRANSACTION");try{this.db.run("DELETE FROM pending_messages WHERE status NOT IN ('pending', 'processing')");for(let i of o)this.db.run(`ALTER TABLE pending_messages DROP COLUMN ${i}`),l.debug("DB",`Dropped dead column ${i} from pending_messages`);e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString()),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK"),l.warn("DB","Failed to drop dead columns from pending_messages",{},i instanceof Error?i:new Error(String(i)));return}return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString())}}initializeSchema(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(4,new Date().toISOString()),this.ensureObservationsTypeCheckRemoved()}ensureObservationsTypeCheckRemoved(){if(this.db.query("SELECT 1 FROM schema_versions WHERE version = 79").get())return;let e=this.db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'observations'").get(),n=/\s*CHECK\s*\(\s*type\s+IN\s*\([^)]*\)\s*\)/i;if(!e?.sql||!n.test(e.sql)){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString());return}let r=e.sql.replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?observations["`\]]?/i,"CREATE TABLE observations_new").replace(n,""),o=this.db.query("PRAGMA table_info(observations)").all().map(_=>`"${_.name.replace(/"/g,'""')}"`).join(", "),i=this.db.query("SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'observations' AND sql IS NOT NULL").all().map(_=>_.sql),a=this.db.query("PRAGMA foreign_keys").get();this.db.run("PRAGMA foreign_keys = OFF");try{this.db.transaction(()=>{this.db.run(r),this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run(`
          UPDATE sqlite_sequence AS replacement SET seq = previous.seq
          FROM sqlite_sequence AS previous
          WHERE replacement.name = 'observations_new' AND previous.name = 'observations'
            AND replacement.seq < previous.seq
        `),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations");for(let _ of i)this.db.run(_);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString())}).immediate()}finally{this.db.run(`PRAGMA foreign_keys = ${a.foreign_keys?"ON":"OFF"}`)}l.debug("DB","Removed legacy CHECK constraint from observations.type")}ensureWorkerPortColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(r=>r.name==="worker_port")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN worker_port INTEGER"),l.debug("DB","Added worker_port column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(5,new Date().toISOString())}ensurePromptTrackingColumns(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(a=>a.name==="prompt_counter")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN prompt_counter INTEGER DEFAULT 0"),l.debug("DB","Added prompt_counter column to sdk_sessions table")),this.db.query("PRAGMA table_info(observations)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE observations ADD COLUMN prompt_number INTEGER"),l.debug("DB","Added prompt_number column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN prompt_number INTEGER"),l.debug("DB","Added prompt_number column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(6,new Date().toISOString())}repairOrphanedSessionParents(e){let n=this.db.prepare(`
      SELECT COUNT(DISTINCT c.memory_session_id) AS n
      FROM ${e} c
      WHERE c.memory_session_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.memory_session_id = c.memory_session_id)
    `).get().n;n!==0&&(this.db.run(`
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
    `),l.warn("DB",`Created ${n} stub sdk_sessions parent(s) for orphaned ${e} rows before rebuild (#3378)`))}hasMemorySessionIdOnUpdateCascade(e){return this.db.query(`PRAGMA foreign_key_list(${e})`).all().some(r=>r.table==="sdk_sessions"&&r.from==="memory_session_id"&&r.on_update==="CASCADE")}carryLiveColumnsOntoNewTable(e,n,r){let s=this.db.query(`PRAGMA table_info(${e})`).all(),o=s.filter(i=>!r.includes(i.name));for(let i of o){let a=i.type?` ${i.type}`:"",_=i.dflt_value===null||i.dflt_value===void 0?"":` DEFAULT ${i.dflt_value}`;this.db.run(`ALTER TABLE ${n} ADD COLUMN "${i.name}"${a}${_}`),l.debug("DB",`Carried ${i.name} over the ${e} rebuild (#3849)`)}return s.map(i=>i.name)}removeSessionSummariesUniqueConstraint(){if(!this.db.query("PRAGMA index_list(session_summaries)").all().some(a=>a.unique===1&&a.origin==="u")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString());return}l.debug("DB","Removing UNIQUE constraint from session_summaries.memory_session_id"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("session_summaries");let r=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","created_at","created_at_epoch"],o=this.db.query("PRAGMA table_info(session_summaries)").all().filter(a=>!r.includes(a.name));this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.db.run(`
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
    `);for(let a of o){let _=a.type?` ${a.type}`:"",c=a.dflt_value===null||a.dflt_value===void 0?"":` DEFAULT ${a.dflt_value}`;this.db.run(`ALTER TABLE session_summaries_new ADD COLUMN "${a.name}"${_}${c}`),l.debug("DB",`Carried ${a.name} over the session_summaries UNIQUE-constraint rebuild (#3890)`)}let i=[...r,...o.map(a=>a.name)].map(a=>`"${a}"`).join(", ");this.db.run(`
      INSERT INTO session_summaries_new (${i})
      SELECT ${i}
      FROM session_summaries
    `),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `),this.recreateFtsTriggersIfIndexed("session_summaries"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString()),l.debug("DB","Successfully removed UNIQUE constraint from session_summaries.memory_session_id")}addObservationHierarchicalFields(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(8))return;if(this.db.query("PRAGMA table_info(observations)").all().some(s=>s.name==="title")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString());return}l.debug("DB","Adding hierarchical fields to observations table"),this.db.run(`
      ALTER TABLE observations ADD COLUMN title TEXT;
      ALTER TABLE observations ADD COLUMN subtitle TEXT;
      ALTER TABLE observations ADD COLUMN facts TEXT;
      ALTER TABLE observations ADD COLUMN narrative TEXT;
      ALTER TABLE observations ADD COLUMN concepts TEXT;
      ALTER TABLE observations ADD COLUMN files_read TEXT;
      ALTER TABLE observations ADD COLUMN files_modified TEXT;
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString()),l.debug("DB","Successfully added hierarchical fields to observations table")}makeObservationsTextNullable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(9))return;let r=this.db.query("PRAGMA table_info(observations)").all().find(s=>s.name==="text");if(!r||r.notnull===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString());return}l.debug("DB","Making observations.text nullable"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("observations"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.db.run(`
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
    `),this.recreateFtsTriggersIfIndexed("observations"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString()),l.debug("DB","Successfully made observations.text nullable")}recreateFtsTriggersIfIndexed(e){let n=`${e}_fts`;this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").all(n).length>0&&(this.db.run(`INSERT INTO ${n}(${n}) VALUES('rebuild')`),this.db.run(e==="observations"?rn:sn))}createUserPromptsTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(10))return;if(this.db.query("PRAGMA table_info(user_prompts)").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString());return}l.debug("DB","Creating user_prompts table"),this.db.run("BEGIN TRANSACTION"),this.db.run(`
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
    `),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString()),l.debug("DB","Successfully created user_prompts table")}ensureDiscoveryTokensColumn(){this.db.query("PRAGMA table_info(observations)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE observations ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),l.debug("DB","Added discovery_tokens column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),l.debug("DB","Added discovery_tokens column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(11,new Date().toISOString())}createPendingMessagesTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(16))return;if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString());return}l.debug("DB","Creating pending_messages table"),this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_session ON pending_messages(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_status ON pending_messages(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_claude_session ON pending_messages(content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString()),l.debug("DB","pending_messages table created successfully")}renameSessionIdColumns(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(17))return;l.debug("DB","Checking session ID columns for semantic clarity rename");let n=0,r=(s,o,i)=>{let a=this.db.query(`PRAGMA table_info(${s})`).all(),_=a.some(d=>d.name===o);return a.some(d=>d.name===i)?!1:_?(this.db.run(`ALTER TABLE ${s} RENAME COLUMN ${o} TO ${i}`),l.debug("DB",`Renamed ${s}.${o} to ${i}`),!0):(l.warn("DB",`Column ${o} not found in ${s}, skipping rename`),!1)};r("sdk_sessions","claude_session_id","content_session_id")&&n++,r("sdk_sessions","sdk_session_id","memory_session_id")&&n++,r("pending_messages","claude_session_id","content_session_id")&&n++,r("observations","sdk_session_id","memory_session_id")&&n++,r("session_summaries","sdk_session_id","memory_session_id")&&n++,r("user_prompts","claude_session_id","content_session_id")&&n++,this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(17,new Date().toISOString()),n>0?l.debug("DB",`Successfully renamed ${n} session ID columns`):l.debug("DB","No session ID column renames needed (already up to date)")}addFailedAtEpochColumn(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(20))return;this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="failed_at_epoch")||(this.db.run("ALTER TABLE pending_messages ADD COLUMN failed_at_epoch INTEGER"),l.debug("DB","Added failed_at_epoch column to pending_messages table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(20,new Date().toISOString())}addOnUpdateCascadeToForeignKeys(){let e=!this.hasMemorySessionIdOnUpdateCascade("observations"),n=!this.hasMemorySessionIdOnUpdateCascade("session_summaries");if(!e&&!n){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString());return}l.debug("DB","Adding ON UPDATE CASCADE to FK constraints on observations and session_summaries"),this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");let r=["id","memory_session_id","project","text","type","title","subtitle","facts","narrative","concepts","files_read","files_modified","prompt_number","discovery_tokens","created_at","created_at_epoch"],s=`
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
    `;try{e&&(this.db.run("DROP TRIGGER IF EXISTS observations_ai"),this.db.run("DROP TRIGGER IF EXISTS observations_ad"),this.db.run("DROP TRIGGER IF EXISTS observations_au"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.recreateObservationsWithCascade(s,r,o)),n&&(this.db.run("DROP TRIGGER IF EXISTS session_summaries_ai"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_ad"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_au"),this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.recreateSessionSummariesWithCascade(a,i,_)),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString()),this.db.run("COMMIT"),this.db.run("PRAGMA foreign_keys = ON"),l.debug("DB","Successfully added ON UPDATE CASCADE to FK constraints")}catch(c){throw this.db.run("ROLLBACK"),this.db.run("PRAGMA foreign_keys = ON"),c instanceof Error?c:new Error(String(c))}}recreateObservationsWithCascade(e,n,r){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("observations","observations_new",n).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations"),this.db.run(r),this.recreateFtsTriggersIfIndexed("observations")}recreateSessionSummariesWithCascade(e,n,r){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("session_summaries","session_summaries_new",n).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO session_summaries_new (${o}) SELECT ${o} FROM session_summaries`),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(r),this.recreateFtsTriggersIfIndexed("session_summaries")}addObservationContentHashColumn(){if(this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="content_hash")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString());return}this.db.run("ALTER TABLE observations ADD COLUMN content_hash TEXT"),this.db.run("UPDATE observations SET content_hash = substr(hex(randomblob(8)), 1, 16) WHERE content_hash IS NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_content_hash ON observations(content_hash, created_at_epoch)"),l.debug("DB","Added content_hash column to observations table with backfill and index"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString())}addSessionCustomTitleColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(23),r=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(s=>s.name==="custom_title");e&&r||(r||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN custom_title TEXT"),l.debug("DB","Added custom_title column to sdk_sessions table")),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(23,new Date().toISOString()))}addSessionPlatformSourceColumn(){let n=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source"),s=this.db.query("PRAGMA index_list(sdk_sessions)").all().some(i=>i.name==="idx_sdk_sessions_platform_source");this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(24)&&n&&s||(n||(this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${f}'`),l.debug("DB","Added platform_source column to sdk_sessions table")),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${f}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),s||this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(24,new Date().toISOString()))}addObservationModelColumns(){let e=this.db.query("PRAGMA table_info(observations)").all(),n=e.some(s=>s.name==="generated_by_model"),r=e.some(s=>s.name==="relevance_count");n&&r||(n||this.db.run("ALTER TABLE observations ADD COLUMN generated_by_model TEXT"),r||this.db.run("ALTER TABLE observations ADD COLUMN relevance_count INTEGER DEFAULT 0"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(26,new Date().toISOString()))}ensureSDKSessionsObservedColumns(){let e=this.db.query("PRAGMA table_info(sdk_sessions)").all(),n=e.some(s=>s.name==="observed_model"),r=e.some(s=>s.name==="observed_billing");n&&r||(n||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_model TEXT"),r||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_billing TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(50,new Date().toISOString()))}ensureToolUsesTable(){Bn(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(51,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(75,new Date().toISOString())}ensureDeliverablesTable(){Jn(this.db)}recordDeliverable(e){return zn(this.db,e)}getDeliverable(e){return Qn(this.db,e)}ensureWorkStateTable(){Mr(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(61,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(66,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(67,new Date().toISOString())}ensureProjectRecencyIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase_recent ON observations(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_recent ON observations(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase_recent ON session_summaries(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_recent ON session_summaries(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(63,new Date().toISOString())}ensureViewerDateIndexes(){let e=P("created_at_epoch");for(let n of["observations","session_summaries","user_prompts"])this.db.run(`CREATE INDEX IF NOT EXISTS idx_${n}_created_ms ON ${n}(${e} DESC, id DESC)`)}ensureSessionCatalogRecencyIndex(){this.db.run(`CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase_recent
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
      `);for(let[e,n]of[["block_pre_deletion_tool_use_insert","INSERT"],["block_pre_deletion_tool_use_update","UPDATE"]])this.db.run(`
          CREATE TRIGGER IF NOT EXISTS ${e}
          BEFORE ${n} ON tool_uses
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
        `);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(74,new Date().toISOString())})()}hasCommittedToolUse(e,n,r){return!n||!r?!1:this.db.prepare(`
      SELECT 1 FROM committed_observation_tool_uses
      WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ?
    `).get(I(e),n,r)!=null}markSessionDeleted(e,n,r){let s=Date.now();this.db.prepare(`
      INSERT INTO deleted_content_sessions
        (platform_source, content_session_id, deleted_at_epoch_ms)
      VALUES (?, ?, ?)
      ON CONFLICT(platform_source, content_session_id)
      DO UPDATE SET deleted_at_epoch_ms = MAX(deleted_at_epoch_ms, excluded.deleted_at_epoch_ms)
    `).run(I(e),n,s),r&&this.db.prepare(`
        INSERT OR IGNORE INTO deleted_memory_sessions
          (memory_session_id, deleted_at_epoch_ms)
        VALUES (?, ?)
      `).run(r,s)}isSessionDeleted(e,n){return this.getSessionDeletedAtEpochMs(e,n)!==null}getSessionDeletedAtEpochMs(e,n){return this.db.prepare(`
      SELECT deleted_at_epoch_ms FROM deleted_content_sessions
      WHERE platform_source = ? AND content_session_id = ?
    `).get(I(e),n)?.deleted_at_epoch_ms??null}isBeforeSessionDeletion(e,n,r){let s=this.getSessionDeletedAtEpochMs(e,n);return s===null?!1:!(typeof r=="number"&&Number.isFinite(r)&&r>s)}markCommittedToolUses(e){if(!e.contentSessionId)throw new Error("Committed tool uses require a content session");let n=this.cachedStatement(`
      INSERT OR IGNORE INTO committed_observation_tool_uses
      (platform_source, content_session_id, tool_use_id, committed_at_epoch_ms)
      VALUES (?, ?, ?, ?)
    `),r=I(e.platformSource),s=Date.now();this.db.transaction(()=>{for(let o of new Set(e.toolUseIds))o&&n.run(r,e.contentSessionId,o,s)})()}isHookSpoolEntryConsumed(e){return this.db.prepare("SELECT 1 FROM hook_spool_consumed WHERE entry_key = ?").get(e)!=null}markHookSpoolEntryConsumed(e,n){this.db.prepare("INSERT INTO hook_spool_consumed (entry_key, consumed_at_epoch_ms) VALUES (?, ?) ON CONFLICT(entry_key) DO UPDATE SET consumed_at_epoch_ms = excluded.consumed_at_epoch_ms").run(e,n)}clearHookSpoolEntryConsumed(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE entry_key = ?").run(e)}pruneHookSpoolConsumedMarkersBefore(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE consumed_at_epoch_ms < ?").run(e)}ensureTelegramWrapupsTable(){this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_telegram_wrapups_platform_content ON telegram_wrapups(platform_source, content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(52,new Date().toISOString())}ensureReinforcementColumns(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(n=>n.name==="reinforcement_dates")||this.db.run("ALTER TABLE observations ADD COLUMN reinforcement_dates TEXT"),e.some(n=>n.name==="last_reinforced")||this.db.run("ALTER TABLE observations ADD COLUMN last_reinforced TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Ca,new Date().toISOString())}dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(){let e=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'trigger'
        AND name IN ('observations_au', 'session_summaries_au')
        AND sql NOT LIKE '%UPDATE OF%'
    `).all().map(r=>r.name),n=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE name IN ('user_prompts_fts', 'user_prompts_ai', 'user_prompts_ad', 'user_prompts_au')
    `).all();if(e.length>0||n.length>0){this.db.run("BEGIN TRANSACTION");try{e.includes("observations_au")&&(this.db.run("DROP TRIGGER observations_au"),this.db.run(rn)),e.includes("session_summaries_au")&&(this.db.run("DROP TRIGGER session_summaries_au"),this.db.run(sn)),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_fts"),this.db.run("COMMIT")}catch(r){throw this.db.run("ROLLBACK"),l.error("DB","Failed to scope FTS update triggers / drop user_prompts_fts, rolled back",{},r instanceof Error?r:new Error(String(r))),r}l.info("DB","Scoped FTS update triggers to indexed columns and dropped the write-only user_prompts_fts",{rescopedTriggers:e,droppedUserPromptsFts:n.length>0})}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(54,new Date().toISOString())}ensureMergedIntoProjectColumns(){this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE observations ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into ON observations(merged_into_project)"),this.db.query("PRAGMA table_info(session_summaries)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE session_summaries ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into ON session_summaries(merged_into_project)")}requeuePromptsDeadLetteredForSize(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(60))return;let n="canonical content: body exceeds % UTF-8 bytes";this.db.transaction(()=>{let r=this.db.prepare(`
        UPDATE user_prompts SET synced_at = NULL
        WHERE synced_at = -1 AND origin_device_id IS NULL
          AND CAST(id AS TEXT) IN (
            SELECT origin_local_id FROM sync_dead_letter
            WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
          )
      `).run(n);this.db.prepare(`
        DELETE FROM sync_dead_letter WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
      `).run(n),r.changes>0&&l.info("DB","Re-queued prompts quarantined for size before the cloud-sync prompt clamp",{prompts:r.changes}),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(60,new Date().toISOString())})()}ensureSessionProjectKeySourceColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(n=>n.name==="project_key_source")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN project_key_source TEXT"),l.debug("DB","Added project_key_source column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(59,new Date().toISOString())}ensureBranchScopeColumns(){for(let e of["observations","session_summaries"]){let n=this.db.query(`PRAGMA table_info(${e})`).all();n.some(r=>r.name==="branch")||this.db.run(`ALTER TABLE ${e} ADD COLUMN branch TEXT`),n.some(r=>r.name==="commit_sha")||this.db.run(`ALTER TABLE ${e} ADD COLUMN commit_sha TEXT`)}this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_commit ON observations(project, commit_sha) WHERE commit_sha IS NOT NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_session_summaries_project_commit ON session_summaries(project, commit_sha) WHERE commit_sha IS NOT NULL"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(81,new Date().toISOString())}ensureSessionCwdColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(n=>n.name==="cwd")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN cwd TEXT"),l.debug("DB","Added cwd column to sdk_sessions table (#2864)")),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_cwd ON sdk_sessions(cwd)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(53,new Date().toISOString())}ensureProjectNocaseIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase ON observations(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase ON observations(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase ON session_summaries(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase ON session_summaries(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase ON sdk_sessions(project COLLATE NOCASE)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(55,new Date().toISOString())}ensureAdvisorCallsTable(){this.db.run(`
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
    `),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_advisor_calls_tool_use ON advisor_calls(tool_use_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_session ON advisor_calls(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project ON advisor_calls(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project_nocase ON advisor_calls(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_occurred ON advisor_calls(occurred_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(58,new Date().toISOString())}recordAdvisorCall(e){let n=new Date,r=this.db.prepare(`
      INSERT OR IGNORE INTO advisor_calls
      (session_db_id, content_session_id, project, platform_source, tool_use_id, advisor_model, cwd, last_user_message, transcript_path, transcript_byte_offset, advice, occurred_at_epoch, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.sessionDbId,e.contentSessionId,e.project,e.platformSource,e.toolUseId,e.advisorModel??null,e.cwd??null,e.lastUserMessage??null,e.transcriptPath??null,e.transcriptByteOffset??null,e.advice,e.occurredAtEpoch,n.toISOString(),n.getTime());return r.changes>0?{id:Number(r.lastInsertRowid),inserted:!0}:{id:this.db.prepare("SELECT id FROM advisor_calls WHERE tool_use_id = ?").get(e.toolUseId)?.id??0,inserted:!1}}getAdvisorCalls(e,n,r,s){let o="SELECT * FROM advisor_calls",i=[],a=[];r?(a.push("project COLLATE NOCASE = ?"),i.push(r)):(a.push("project != ?"),i.push(oe)),s&&(a.push("platform_source = ?"),i.push(s)),o+=` WHERE ${a.join(" AND ")}`,o+=" ORDER BY occurred_at_epoch DESC LIMIT ? OFFSET ?",i.push(n+1,e);let _=this.db.prepare(o).all(...i);return{items:_.slice(0,n),hasMore:_.length>n,offset:e,limit:n}}getAdvisorCallById(e){return this.db.prepare("SELECT * FROM advisor_calls WHERE id = ?").get(e)??null}addObservationSubagentColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(27),n=this.db.query("PRAGMA table_info(observations)").all(),r=n.some(i=>i.name==="agent_type"),s=n.some(i=>i.name==="agent_id");r||this.db.run("ALTER TABLE observations ADD COLUMN agent_type TEXT"),s||this.db.run("ALTER TABLE observations ADD COLUMN agent_id TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_type ON observations(agent_type)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_id ON observations(agent_id)");let o=this.db.query("PRAGMA table_info(pending_messages)").all();if(o.length>0){let i=o.some(_=>_.name==="agent_type"),a=o.some(_=>_.name==="agent_id");i||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_type TEXT"),a||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_id TEXT")}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(27,new Date().toISOString())}ensurePendingMessagesToolUseIdColumn(){if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString());return}this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="tool_use_id")||this.db.run("ALTER TABLE pending_messages ADD COLUMN tool_use_id TEXT"),this.db.run("BEGIN TRANSACTION");try{this.dedupePendingMessagesByToolUseId(),this.db.run("COMMIT")}catch(s){this.db.run("ROLLBACK");let o=s instanceof Error?s:new Error(String(s));throw l.error("DB","Failed to de-dupe pending_messages by tool_use_id, rolled back",{},o),s}}dedupePendingMessagesByToolUseId(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString())}addObservationsUniqueContentHashIndex(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(29))return;let n=this.db.query("PRAGMA table_info(observations)").all(),r=n.some(o=>o.name==="memory_session_id"),s=n.some(o=>o.name==="content_hash");if(!r||!s){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString());return}this.db.run("BEGIN TRANSACTION");try{this.dedupeObservationsByContentHash(),this.db.run("COMMIT")}catch(o){this.db.run("ROLLBACK");let i=o instanceof Error?o:new Error(String(o));throw l.error("DB","Failed to de-dupe observations by content_hash, rolled back",{},i),o}}dedupeObservationsByContentHash(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString())}addObservationsMetadataColumn(){this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="metadata")||(this.db.run("ALTER TABLE observations ADD COLUMN metadata TEXT"),l.debug("DB","Added metadata column to observations table (#2116)")),this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_observations_source_fingerprint ON observations(
        project,
        CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END,
        id DESC
      ) WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END IS NOT NULL
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(30,new Date().toISOString())}updateMemorySessionId(e,n){let r=this.db.prepare(`
      SELECT memory_session_id
      FROM sdk_sessions
      WHERE id = ?
    `).get(e);!r||r.memory_session_id===n||this.db.transaction(()=>{this.db.prepare(`
        UPDATE sdk_sessions
        SET memory_session_id = ?
        WHERE id = ?
      `).run(n,e),this.db.prepare(`
        UPDATE tool_uses
        SET memory_session_id = ?
        WHERE session_db_id = ?
      `).run(n,e),n&&this.requeuePromptSync(e)})()}enqueueMutationOp(e,n){if(!this.syncOpsEnabled)return;let r=JSON.parse(JSON.stringify(n));if(r.op==="set_prompt_session"){let s=r.target;s?.origin_device_id===null&&(s.origin_device_id="self")}Yt(r),n.op==="set_prompt_session"&&this.cachedStatement(`
        DELETE FROM sync_outbox
        WHERE json_valid(body)
          AND json_extract(body, '$.op') = 'set_prompt_session'
          AND json_extract(body, '$.target.origin_device_id') IS ?
          AND json_extract(body, '$.target.origin_local_id') = ?
      `).run(n.target?.origin_device_id??null,String(n.target?.origin_local_id??"")),this.cachedStatement(`
      INSERT INTO sync_outbox (op_uuid, rev, body, created_at_epoch)
      VALUES (?, ?, ?, ?)
    `).run((0,Ce.randomUUID)(),String(e),JSON.stringify(n),Date.now())}requeuePromptSync(e){if(!this.syncOpsEnabled)return;let n=this.cachedStatement(`
      SELECT memory_session_id, project, content_session_id, platform_source
      FROM sdk_sessions WHERE id = ?
    `).get(e);if(!n?.memory_session_id)return;this.db.transaction(()=>{let s=this.cachedStatement(`
        SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
      `).all(e);if(s.length===0)return;let o=this.cachedStatement(`
        UPDATE user_prompts SET sync_rev = ?, synced_at = NULL
        WHERE id = ? AND origin_device_id IS NULL
      `);for(let i of s){let a=lt(i.sync_rev);o.run(a,i.id),this.enqueueMutationOp(a,{op:"set_prompt_session",target:{origin_device_id:null,origin_local_id:i.id},fields:{memory_session_id:n.memory_session_id,project:n.project,content_session_id:n.content_session_id,platform_source:n.platform_source}})}})()}markSessionCompleted(e){let n=Date.now(),r=new Date(n).toISOString();this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'completed', completed_at = ?, completed_at_epoch = ?
      WHERE id = ?
    `).run(r,n,e)}reopenCompletedSession(e){this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'active', completed_at = NULL, completed_at_epoch = NULL
      WHERE id = ? AND status = 'completed'
    `).run(e)}ensureMemorySessionIdRegistered(e,n,r){let s=this.db.prepare(`
      SELECT id, memory_session_id, worker_port FROM sdk_sessions WHERE id = ?
    `).get(e);if(!s)throw new Error(`Session ${e} not found in sdk_sessions`);return s.memory_session_id===null?(this.db.transaction(()=>{this.db.prepare(`
          UPDATE sdk_sessions SET memory_session_id = ? WHERE id = ?
        `).run(n,e),this.requeuePromptSync(e)})(),l.info("DB","Registered memory_session_id before storage (FK fix)",{sessionDbId:e,newId:n})):s.memory_session_id!==n&&l.debug("DB","Keeping the registered memory_session_id",{sessionDbId:e,registered:s.memory_session_id,offered:n}),typeof r=="number"&&s.worker_port!==r&&this.db.prepare(`
        UPDATE sdk_sessions SET worker_port = ? WHERE id = ?
      `).run(r,e),s.memory_session_id??n}getProjectReadKeys(e){return we(this.db,e)}getAllProjects(e){let n=e?I(e):void 0,r=`
      SELECT DISTINCT project
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
    `,s=[oe];return n&&(r+=" AND COALESCE(platform_source, ?) = ?",s.push(f,n)),r+=" ORDER BY project ASC",this.db.prepare(r).all(...s).map(i=>i.project)}getProjectCatalog(e=!1){let n=this.db.prepare(`
      SELECT
        COALESCE(platform_source, '${f}') as platform_source,
        project,
        ${e?"cwd,":""}
        MAX(started_at_epoch) as latest_epoch
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
      GROUP BY COALESCE(platform_source, '${f}'), project${e?", cwd":""}
      ORDER BY latest_epoch DESC
    `).all(oe),r=[],s=new Set,o=new Map,i=new Map;for(let _ of n){let c=I(_.platform_source),d=o.get(c);if(d||o.set(c,d=new Set),d.add(_.project),_.cwd){let E=i.get(_.project);E||i.set(_.project,E=new Set),E.add(_.cwd)}s.has(_.project)||(s.add(_.project),r.push(_.project))}let a=Fn([...o.keys()]);return{projects:r,sources:a,...e&&{checkoutPathsByProject:Object.fromEntries([...i].map(([_,c])=>[_,[...c]])),projectMerges:this.db.query(`
          SELECT DISTINCT project AS source, merged_into_project AS target FROM observations
          WHERE merged_into_project COLLATE NOCASE IS NOT NULL
          UNION
          SELECT DISTINCT project, merged_into_project FROM session_summaries
          WHERE merged_into_project COLLATE NOCASE IS NOT NULL
        `).all()},projectsBySource:Object.fromEntries(a.map(_=>[_,[...o.get(_)??[]]]))}}getSessionCatalog(e={}){let n=Math.min(Math.max(Math.trunc(e.limit??Ia),1),La),r=Math.max(Math.trunc(e.offset??0),0),s=`
      SELECT
        s.content_session_id,
        s.project,
        COALESCE(s.platform_source, '${f}') as platform_source,
        s.custom_title,
        -- Compare in milliseconds because imported summaries can use seconds.
        -- The index's rowid order breaks ties without a per-session sort.
        (
          SELECT TRIM(ss.request, ${an})
          FROM session_summaries ss
          WHERE ss.memory_session_id = s.memory_session_id
            AND TRIM(ss.request, ${an}) != ''
            AND ${P("ss.created_at_epoch")} = (
              SELECT MAX(${P("newest.created_at_epoch")})
              FROM session_summaries newest
              WHERE newest.memory_session_id = s.memory_session_id
                AND TRIM(newest.request, ${an}) != ''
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
    `,o=[oe],i="";e.platformSource&&(i=` AND COALESCE(s.platform_source, '${f}') = ?`,o.push(I(e.platformSource)));let a=e.project,_=()=>{let d=a?we(this.db,[a],{includeStoredSpellings:!1}):[],E=a?ee("s",d.length?d:[a],{includeMerged:!1}):null,m=this.db.prepare(`${s}${i}${E?` AND ${E.sql}`:""}
        ORDER BY s.started_at_epoch DESC, s.id DESC LIMIT ? OFFSET ?
      `).all(...o,...E?.params??[],n+1,r);if(a&&d.length>1){let T=Ue(a);for(let R of m)Ue(R.project)!==T&&(R.merged_into_project=a)}return m},c=a?this.db.transaction(_)():_();return{sessions:c.slice(0,n).map(d=>({...d,first_prompt:ts(d.first_prompt)})),hasMore:c.length>n}}getUserPromptById(e){return this.db.prepare(`
      SELECT
        up.*,
        s.memory_session_id,
        s.project,
        COALESCE(s.platform_source, '${f}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ?
    `).get(e)}findRecentDuplicateUserPrompt(e,n,r,s){return Qr(this.db,e,pe(n),r,this.resolvePromptSessionDbId(e,s)??void 0)}getRecentSessionsWithStatus(e,n=3,r){let s=this.getProjectReadKeys([e]),o=ee("s",s.length?s:[e],{includeMerged:!1}),i=[...o.params],a="";r&&(a=`AND COALESCE(NULLIF(s.platform_source, ''), '${f}') = ?`,i.push(I(r))),i.push(n);let _=`?${i.length}`;return this.db.prepare(`
      WITH scoped AS NOT MATERIALIZED (
        SELECT s.id, s.started_at_epoch
        FROM sdk_sessions s
        WHERE ${o.sql} AND s.memory_session_id IS NOT NULL
        ${a}
      )
      SELECT
        s.memory_session_id,
        s.status,
        s.started_at,
        s.started_at_epoch,
        s.user_prompt,
        EXISTS (SELECT 1 FROM session_summaries sum
          WHERE sum.memory_session_id = s.memory_session_id) as has_summary
      FROM sdk_sessions s
      WHERE s.id IN (
        SELECT id FROM (SELECT id FROM scoped WHERE started_at_epoch >= ${ie}
          ORDER BY started_at_epoch DESC, id DESC LIMIT ${_})
        UNION ALL
        SELECT id FROM (SELECT id FROM scoped WHERE started_at_epoch < ${ie}
          ORDER BY started_at_epoch DESC, id DESC LIMIT ${_})
      )
      ORDER BY ${P("s.started_at_epoch")} DESC, s.id DESC
      LIMIT ${_}
    `).all(...i).reverse()}getObservationsForSession(e,n){let r=[e],s="";return n&&(s=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions s
          WHERE s.memory_session_id = observations.memory_session_id
            AND COALESCE(NULLIF(s.platform_source, ''), '${f}') = ?
        )
      `,r.push(I(n))),this.db.prepare(`
      SELECT title, subtitle, type, prompt_number
      FROM observations
      WHERE memory_session_id = ?
      ${s}
      ORDER BY ${P("created_at_epoch")} ASC, id ASC
    `).all(...r)}getObservationById(e,n){return n?this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.id = ?
        AND COALESCE(NULLIF(s.platform_source, ''), '${f}') = ?
    `).get(e,I(n))||null:this.db.prepare(`
        SELECT *
        FROM observations
        WHERE id = ?
      `).get(e)||null}upsertToolUse(e){return Wn(this.db,e)}linkToolUsesToObservation(e){return Gn(this.db,e)}getToolUsesByIds(e,n={}){return jn(this.db,e,n)}queryToolUses(e={}){return Kn(this.db,e)}queryToolUseIndex(e={}){return Vn(this.db,e)}appendWorkStateEntry(e){let n=yr(this.db,e);return se({projects:[e.project]},"appendWorkStateEntry","additive",{kinds:["work_state"],workStateLists:[e.listName]}),n}setLocalSyncDeviceId(e){this.localSyncDeviceId=e}getLocalSyncDeviceId(){return this.localSyncDeviceId}getWorkStateEntries(e,n){return Dr(vr(this.db,this.getProjectReadKeys(e),n,this.localSyncDeviceId),e)}countToolUses(e={}){return Yn(this.db,e)}getObservationsByIds(e,n={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s,type:o,concepts:i,files:a,hasToolError:_,omitMetadata:c}=n,d=cn(n.limit),E=r==="relevance",m=r==="date_asc"?"ASC":"DESC",T=E?"":`ORDER BY ${P("o.created_at_epoch")} ${m}, o.id ${m}`,R=d&&!E?"LIMIT ?":"",N=[JSON.stringify(e)],O=[],M=ke("o",n,{includeMerged:!0});if(M&&(O.push(M.sql),N.push(...M.params)),s&&(O.push(`COALESCE(NULLIF(s.platform_source, ''), '${f}') = ?`),N.push(I(s))),o)if(Array.isArray(o)){let S=o.map(()=>"?").join(",");O.push(`o.type IN (${S})`),N.push(...o)}else O.push("o.type = ?"),N.push(o);if(i){let S=Array.isArray(i)?i:[i],u=S.map(()=>`EXISTS (SELECT 1 FROM json_each(${Ns}) WHERE type = 'text' AND value = ?)`);u.length>0&&(N.push(...S),O.push(`(${u.join(" OR ")})`))}if(a){let S=Array.isArray(a)?a:[a],u=p=>`CASE WHEN json_valid(${p}) THEN CASE WHEN json_type(${p}) = 'array' THEN ${p} ELSE '[]' END ELSE '[]' END`,L=S.map(()=>`(EXISTS (SELECT 1 FROM json_each(${u("o.files_read")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM json_each(${u("o.files_modified")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\'))`);L.length>0&&(S.forEach(p=>{let h=p.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");N.push(`%${h}%`,`%${h}%`)}),O.push(`(${L.join(" OR ")})`))}_===!0&&O.push(Pt("o"));let g=O.length>0?`WHERE o.id IN (SELECT value FROM json_each(?)) AND ${O.join(" AND ")}`:"WHERE o.id IN (SELECT value FROM json_each(?))";R&&N.push(d);let A=this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      ${g}
      ${T}
      ${R}
    `).all(...N).map(S=>{let u=Ft(S.metadata);if(c){let{metadata:L,...p}=S;return{...p,...u}}return{...S,...u}});if(!E)return A;let y=new Map(A.map(S=>[S.id,S])),w=e.map(S=>y.get(S)).filter(S=>!!S);return d?w.slice(0,d):w}getSummaryForSession(e,n){let r=[e],s="";return n&&(s=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions sdk
          WHERE sdk.memory_session_id = session_summaries.memory_session_id
            AND COALESCE(NULLIF(sdk.platform_source, ''), '${f}') = ?
        )
      `,r.push(I(n))),this.db.prepare(`
      SELECT
        request, investigated, learned, completed, next_steps,
        files_read, files_edited, notes, prompt_number, created_at,
        created_at_epoch
      FROM session_summaries
      WHERE memory_session_id = ?
      ${s}
      ORDER BY ${P("created_at_epoch")} DESC, id DESC
      LIMIT 1
    `).get(...r)||null}getSessionById(e){return this.db.prepare(`
      SELECT id, content_session_id, memory_session_id, project,
             COALESCE(platform_source, '${f}') as platform_source,
             user_prompt, custom_title, status,
             observed_model, observed_billing
      FROM sdk_sessions
      WHERE id = ?
      LIMIT 1
    `).get(e)||null}findSessionDbIdByContentSessionId(e,n){return this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
        AND content_session_id = ?
      LIMIT 1
    `).get(f,I(n),e)?.id??null}claimTelegramWrapup({platformSource:e,contentSessionId:n,project:r,routeKey:s,summaryCreatedAtEpoch:o}){let i=Date.now();return this.db.prepare(`
      INSERT OR IGNORE INTO telegram_wrapups
      (platform_source, content_session_id, project, route_key, summary_created_at_epoch, status, claimed_at_epoch, sent_at_epoch)
      VALUES (?, ?, ?, ?, ?, 'claimed', ?, NULL)
    `).run(I(e),n,r,s,o,i).changes===1?!0:this.db.prepare(`
      UPDATE telegram_wrapups
      SET summary_created_at_epoch = ?, claimed_at_epoch = ?, sent_at_epoch = NULL
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
        AND claimed_at_epoch <= ?
    `).run(o,i,I(e),n,r,s,i-ks).changes===1}markTelegramWrapupSent({platformSource:e,contentSessionId:n,project:r,routeKey:s}){this.db.prepare(`
      UPDATE telegram_wrapups
      SET status = 'sent', sent_at_epoch = ?
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(Date.now(),I(e),n,r,s)}releaseTelegramWrapupClaim({platformSource:e,contentSessionId:n,project:r,routeKey:s}){this.db.prepare(`
      DELETE FROM telegram_wrapups
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(I(e),n,r,s)}setSessionObservedMetadata(e,n,r){this.db.prepare(`
      UPDATE sdk_sessions
      SET observed_model = COALESCE(?, observed_model),
          observed_billing = COALESCE(?, observed_billing)
      WHERE id = ?
    `).run(n||null,r||null,e)}getSdkSessionsBySessionIds(e,n=[]){if(e.length===0&&n.length===0)return[];let r=[...new Set(e),...new Set(n)],s=new Map;for(let o=0;o<r.length;o+=500){let i=r.slice(o,o+500),a=i.filter(E=>typeof E=="string"),_=i.filter(E=>typeof E=="number"),c=[];a.length&&c.push(`memory_session_id IN (${a.map(()=>"?").join(",")})`),_.length&&c.push(`id IN (SELECT session_db_id FROM user_prompts WHERE id IN (${_.map(()=>"?").join(",")}))`);let d=this.db.prepare(`
        SELECT id, content_session_id, memory_session_id, project,
               COALESCE(platform_source, '${f}') as platform_source,
               user_prompt, custom_title,
               started_at, started_at_epoch, completed_at, completed_at_epoch, status
        FROM sdk_sessions
        WHERE ${c.join(" OR ")}
        ORDER BY started_at_epoch DESC
      `);for(let E of d.all(...i))s.set(E.id,E)}return[...s.values()].sort((o,i)=>i.started_at_epoch-o.started_at_epoch)}getPromptNumberFromUserPrompts(e,n,r,s={}){let o=this.resolvePromptSessionDbId(e,n),i=o!==null?"session_db_id = ?":"content_session_id = ?",a=o!==null?o:e,_;if(r!==void 0?_=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i} AND created_at_epoch <= ?
      `).get(a,r).count:_=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i}
      `).get(a).count,o!==null&&s.includePrivateTurns!==!1){let c=r!==void 0?this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch <= ?").get(o,r):this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ?").get(o);_=Math.max(_,c.count)}return _}savePrivatePromptTurn(e,n,r){return this.db.transaction(()=>{let s=r!=null&&Number.isSafeInteger(r)&&r>0?r:Date.now(),o=this.db.prepare("SELECT prompt_number FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch = ?").get(n,s);if(o)return o.prompt_number;let i=this.getPromptNumberFromUserPrompts(e,n)+1;return this.db.prepare("INSERT OR IGNORE INTO private_prompt_turns(session_db_id, prompt_number, created_at_epoch) VALUES (?, ?, ?)").run(n,i,s),this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as n FROM private_prompt_turns WHERE session_db_id = ?").get(n).n}).immediate()}hasPrivatePromptTurnAfter(e,n){return this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number > ? LIMIT 1").get(e,n)!==null}latestPromptTurnBoundaryAt(e){return this.db.prepare(`
      SELECT MAX(at) AS at FROM (
        SELECT MAX(created_at_epoch) AS at FROM user_prompts WHERE session_db_id = ?
        UNION ALL
        SELECT MAX(created_at_epoch) AS at FROM private_prompt_turns WHERE session_db_id = ?
      )
    `).get(e,e)?.at??null}getMainThreadPrompts(e,n){let r=this.resolvePromptSessionDbId(e,void 0,n);return r===null?null:Zr(this.db,r)}getLatestPromptTextFromUserPrompts(e,n){let r=this.resolvePromptSessionDbId(e,n),s=r!==null?"session_db_id = ?":"content_session_id = ?",o=r!==null?r:e;return this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE ${s}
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
    `).get()?.newest??null}createSDKSession(e,n,r,s,o,i){let a=new Date,_=a.getTime(),c=o?I(o):f;if(this.isBeforeSessionDeletion(c,e,i))throw new Error("session_deleted");let d=pe(r);return s&&this.validateSetTitleMutation(e,c,s),this.db.transaction(()=>{let E=this.db.prepare(`
        SELECT id, platform_source
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
      `).get(f,c,e);if(E){if(n&&this.db.prepare(`
            UPDATE sdk_sessions SET project = ?
            WHERE id = ? AND (project IS NULL OR project = '' OR (project = 'unknown' AND cwd IS NULL))
          `).run(n,E.id),d&&d!==Ye&&this.db.prepare(`
            UPDATE sdk_sessions SET user_prompt = ?
            WHERE id = ? AND (user_prompt IS NULL OR user_prompt = '' OR user_prompt = ?)
          `).run(d,E.id,Ye),s){let T=this.db.prepare("SELECT custom_title FROM sdk_sessions WHERE id = ?").get(E.id);T&&T.custom_title===null&&(this.db.prepare(`
              UPDATE sdk_sessions SET custom_title = ?
              WHERE id = ? AND custom_title IS NULL
            `).run(s,E.id),this.enqueueSetTitleOp(e,c,s))}return E.id}let m=this.db.prepare(`
        INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title, started_at, started_at_epoch, status)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'active')
      `).run(e,n,c,d,s||null,a.toISOString(),_);return s&&this.enqueueSetTitleOp(e,c,s),Number(m.lastInsertRowid)}).immediate()}setSessionCwd(e,n,r){n.trim()&&this.db.prepare("UPDATE sdk_sessions SET cwd = ?, project_key_source = ? WHERE id = ? AND cwd IS NULL").run(n,r??null,e)}getSessionCwd(e){return this.db.prepare("SELECT cwd FROM sdk_sessions WHERE id = ?").get(e)?.cwd??null}getRecordedFolderForConversation(e,n){let r=this.db.prepare("SELECT cwd FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?").get(e,n);return r?{sessionIsRecorded:!0,recordedFolder:r.cwd??null}:{sessionIsRecorded:!1,recordedFolder:null}}enqueueSetTitleOp(e,n,r){let s=this.validateSetTitleMutation(e,n,r);this.enqueueMutationOp("1",s)}validateSetTitleMutation(e,n,r){let s={op:"set_title",target:{content_session_id:e,platform_source:n},fields:{custom_title:r}};return Yt(s),s}promptCommitted(e,n,r){if(this.db.inTransaction)return;this.notifySearchDocumentSaved("prompt",r);let s=n===null?null:this.db.prepare("SELECT project FROM sdk_sessions WHERE id = ?").get(n);se(s?{projects:[s.project]}:"all",e,"additive",{kinds:["prompt"]})}saveUserPrompt(e,n,r,s,o,i,a,_){let c=new Date(a??Date.now()),d=c.getTime(),E=pe(r),m=this.resolvePromptSessionDbId(e,s),R=this.db.prepare(`
      INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, native_prompt_id, native_prompt_hash, submitted_by_agent_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(m,e,n,E,c.toISOString(),d,o??null,i??null,_??null),N=Number(R.lastInsertRowid);return this.promptCommitted("saveUserPrompt",m,N),N}saveNativeUserPrompt(e,n,r,s,o=s,i={}){if(!r||r.length>256||/[\s\x00-\x1f\x7f]/.test(r))throw new Error("Invalid native prompt identity");let a=pe(s),_=(0,Ce.createHash)("sha256").update(Ne(o).trim()).digest("hex"),c=this.db.transaction(()=>{let d=this.db.prepare(`SELECT id, prompt_number, native_prompt_hash FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id = ?`).get(n,r);if(d){if(d.native_prompt_hash!==_)throw new Error("Native prompt identity was reused with different text");return{id:d.id,promptNumber:d.prompt_number,duplicate:!0}}let E=this.getPromptNumberFromUserPrompts(e,n)+1;return i.reopenSession!==!1&&this.reopenCompletedSession(n),{id:this.saveUserPrompt(e,E,a,n,r,_,i.createdAtEpoch),promptNumber:E,duplicate:!1}}).immediate();return c.duplicate||this.promptCommitted("saveNativeUserPrompt",n,c.id),c}importTranscriptUserPrompt(e){let n=pe(e.promptText);if(!n)return{reason:"private"};let r=I(e.platformSource),s=`transcript:${e.nativePromptId}`;if(this.isBeforeSessionDeletion(r,e.contentSessionId,e.createdAtEpoch)||this.db.prepare(`SELECT 1 FROM workspace_prompt_sources WHERE platform_source = ? AND content_session_id = ?
        AND transcript_id = ? AND prompt_row_id IS NULL`).get(r,e.contentSessionId,s))return{reason:"deleted"};let i=this.db.prepare(`SELECT id FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ? AND content_session_id = ?`).get(f,r,e.contentSessionId)?.id,a=s,_=i!==void 0&&this.db.prepare(`SELECT 1 FROM user_prompts
      WHERE session_db_id = ? AND native_prompt_id = ?`).get(i,a);if(i!==void 0&&!_){let d=[n,...(e.hookTextVariants??[]).map(pe).filter(Boolean)],m=this.db.prepare(`SELECT id, created_at_epoch FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id IS NULL AND origin_device_id IS NULL
          AND prompt_text IN (${d.map(()=>"?").join(", ")})
          AND ABS(created_at_epoch - ?) <= ?
        ORDER BY ABS(created_at_epoch - ?), id`).all(i,...d,e.createdAtEpoch,e.hookMatchWindowMs,e.createdAtEpoch).find(T=>!e.claimedHookRowIds.has(T.id));if(m)return e.claimedHookRowIds.add(m.id),{reason:"recorded-by-hook",hookRowId:m.id}}else if(i===void 0){let d=new Date(e.createdAtEpoch).toISOString(),E=this.db.prepare(`INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch, status)
        VALUES (?, NULL, ?, ?, NULL, ?, ?, ?, ?, 'completed')`).run(e.contentSessionId,e.project,r,d,e.createdAtEpoch,d,e.createdAtEpoch);i=Number(E.lastInsertRowid)}let c=this.saveNativeUserPrompt(e.contentSessionId,i,a,e.promptText,e.promptText,{createdAtEpoch:e.createdAtEpoch,reopenSession:!1});return{reason:c.duplicate?"already-imported":"new",promptRowId:c.id}}importWorkspaceSyncPrompt(e,n){if(!n.trim())throw new Error("A connected Cloud Sync account is required");let r=!1,s=this.db.transaction(()=>{let o=this.importTranscriptUserPrompt(e);r=o.reason==="new";let i=o.promptRowId??o.hookRowId;if(i===void 0)return null;let a=this.db.prepare(`SELECT workspace_sync_account, origin_device_id FROM user_prompts
        WHERE id = ?`).get(i);if(a.origin_device_id!==null)return null;if(this.db.prepare(`INSERT OR IGNORE INTO workspace_prompt_sources
        (platform_source, content_session_id, transcript_id, prompt_row_id) VALUES (?, ?, ?, ?)`).run(I(e.platformSource),e.contentSessionId,`transcript:${e.nativePromptId}`,i),a.workspace_sync_account===n)return i;if(a.workspace_sync_account!==null)throw new Error("This prompt was approved for a different Cloud Sync account");return this.db.prepare(`UPDATE user_prompts SET workspace_sync_account = ?,
        synced_at = CASE WHEN synced_at < 0 THEN synced_at ELSE NULL END WHERE id = ?`).run(n,i),this.db.prepare("DELETE FROM sync_launch_exclusions WHERE kind = 'prompt' AND origin_local_id = ?").run(String(i)),i}).immediate();return r&&s!==null&&this.notifySearchDocumentSaved("prompt",s),s}workspacePromptSyncCounts(e){let n=this.db.prepare(`SELECT count(*) FILTER (WHERE synced_at IS NULL) AS queued,
      count(*) FILTER (WHERE synced_at > 0) AS confirmed FROM user_prompts
      WHERE id IN (SELECT value FROM json_each(?)) AND origin_device_id IS NULL
        AND workspace_sync_account IS NOT NULL`).get(JSON.stringify([...e]));return{...n,failed:e.size-n.queued-n.confirmed}}listHookRecordedPrompts(e){return this.db.prepare(`SELECT up.id, COALESCE(NULLIF(s.platform_source, ''), ?) AS platformSource,
        s.content_session_id AS contentSessionId, s.project, s.cwd, up.prompt_text AS promptText, up.created_at_epoch AS createdAtEpoch
      FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id
      WHERE up.created_at_epoch >= ? AND s.project != ?
        AND (up.native_prompt_id IS NULL OR up.native_prompt_id NOT LIKE 'transcript:%')
      ORDER BY up.created_at_epoch, up.id`).all(f,e,oe)}streamObservationTokenFields(){return re(this.db.prepare("SELECT title, subtitle, narrative, facts, discovery_tokens FROM observations ORDER BY id"))}getUserPrompt(e,n,r){let s=this.resolvePromptSessionDbId(e,r);if(s!==null){let a=this.db.prepare(`
        SELECT prompt_text
        FROM user_prompts
        WHERE session_db_id = ? AND prompt_number = ?
        LIMIT 1
      `).get(s,n);return a?a.prompt_text:this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number = ?").get(s,n)?"":null}let i=this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE content_session_id = ? AND prompt_number = ?
      LIMIT 1
    `).get(e,n);return i?i.prompt_text:null}dedupConfig(){let e=ge.loadFromFile(et),n=(s,o)=>{let i=Number(e[s]);return Number.isFinite(i)?i:o},r=(s,o)=>Math.trunc(n(s,o));return{enabled:e.CLAUDE_MEM_DEDUP_ENABLED==="true",cosineThreshold:n("CLAUDE_MEM_DEDUP_COSINE_THRESHOLD",.8),idfVetoDf:r("CLAUDE_MEM_DEDUP_IDF_VETO_DF",10),minSharedTokens:r("CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS",2),maxScan:r("CLAUDE_MEM_DEDUP_MAX_SCAN",2e3),maxBackfillRows:r("CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS",5e4),minProjectDocs:r("CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS",10)}}listDedupCandidates(e,n=100,r){let s="SELECT c.id, c.project, c.method, c.score, c.status, c.created_at_epoch, c.observation_id, o1.title AS observation_title, c.duplicate_of_id, o2.title AS duplicate_of_title FROM observation_dedup_candidates c JOIN observations o1 ON o1.id = c.observation_id JOIN observations o2 ON o2.id = c.duplicate_of_id ",o="(? IS NULL OR c.status = ?) ",i="ORDER BY c.score DESC, c.id DESC LIMIT ?",a=r??null,_=Number.isFinite(n)?Math.max(1,Math.trunc(n)):100;return e?this.db.prepare(`${s}WHERE c.project = ? AND ${o}${i}`).all(e,a,a,_):this.db.prepare(`${s}WHERE ${o}${i}`).all(a,a,_)}resolveDedupCandidate(e,n){return this.db.prepare("UPDATE observation_dedup_candidates SET status = ? WHERE id = ?").run(n,e).changes>0}isDedupEnabled(){return this.dedupConfig().enabled}runDedupScan(){return Xr(this.db,this.dedupConfig())}maintainDedupOnInsert(e,n,r,s){Pr(this.db,e,r),Gr(this.db,e,s.minProjectDocs)&&jr(this.db,e,n,r,s)}storeObservation(e,n,r,s,o=0,i,a,_={}){if(!$t(r.title))throw new Error("storeObservation requires a non-empty title");let c=this.storeObservations(e,n,[r],null,s,o,i,a,_),d=c.observationIds[0];return{id:d,createdAtEpoch:c.createdAtEpoch,mergedIntoExisting:c.mergedIntoExisting[0]??!1,inserted:c.insertedObservationIds.includes(d)}}storeSummary(e,n,r,s,o=0,i){let a=i??Date.now(),_=new Date(a).toISOString(),d=this.db.prepare(`
      INSERT INTO session_summaries
      (memory_session_id, project, request, investigated, learned, completed,
       next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e,n,r.request,r.investigated,r.learned,r.completed,r.next_steps,JSON.stringify(r.files_read??[]),JSON.stringify(r.files_edited??[]),r.notes,s||null,o,_,a),E=Number(d.lastInsertRowid);return this.notifySearchDocumentSaved("summary",E),se({projects:[n]},"storeSummary"),{id:E,createdAtEpoch:a}}storeObservations(e,n,r,s,o,i=0,a,_,c={}){let d=a??Date.now(),E=new Date(d).toISOString(),m=Pn(d),T=new Date(d),R=this.dedupConfig(),N=I(this.cachedStatement("SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1").get(e)?.platform_source),M=this.db.transaction(()=>{let g=[],D=[],A=[],y=this.cachedStatement(`
        INSERT INTO observations
        (memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
         files_read, files_modified, prompt_number, discovery_tokens, agent_type, agent_id, content_hash, created_at, created_at_epoch,
         generated_by_model, metadata, title_norm_key, reinforcement_dates, last_reinforced, branch, commit_sha)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(memory_session_id, content_hash) DO NOTHING
        RETURNING id
      `),w=this.cachedStatement("SELECT id, type, subtitle, facts, concepts FROM observations WHERE memory_session_id = ? AND content_hash = ?"),S=(p,h)=>{h&&this.cachedStatement("UPDATE observations SET branch = NULL, commit_sha = NULL WHERE id = ? AND commit_sha IS NOT NULL AND commit_sha <> ?").run(p,h)};for(let p of r){if(!$t(p.title)){l.debug("DB","Skipping observation with empty title");continue}let h=c.sourceEventKey?"event-"+(0,Ce.createHash)("sha256").update(JSON.stringify([e,c.sourceEventKey,p.title,p.narrative])).digest("hex"):vn(e,p.title,p.narrative);if(h.startsWith("tuple-")){let W=Ht(e,p.title,p.narrative),X=Te(W,p),de=this.cachedStatement(`SELECT id, type, subtitle, facts, concepts FROM observations
            WHERE memory_session_id = ? AND content_hash IN (?, ?)
              AND title IS ? AND COALESCE(narrative, '') = ?
            ORDER BY content_hash = ? DESC`).all(e,W,X,p.title,p.narrative??"",X).find(Nt=>Te(W,Nt)===X);if(de){S(de.id,p.commit_sha),Se(this.db,de.id,T),g.push(de.id),D.push(!1);continue}}let k=Te(h,p),v=h,G=w.get(e,k);if(G){S(G.id,p.commit_sha),Se(this.db,G.id,T),g.push(G.id),D.push(!1);continue}let z=qe(n,N,p.title,he(p.agent_id,p.agent_type));if(R.enabled){let W=w.get(e,v);if(W&&Te(h,W)!==k&&(v=k,W=null),W){S(W.id,p.commit_sha),Se(this.db,W.id,T),g.push(W.id),D.push(!1);continue}let X=c.skipTitleDedup?null:xr(this.db,n,z,p.title);if(X){this.cachedStatement("UPDATE observations SET occurrence_count = occurrence_count + 1 WHERE id = ?").run(X.id),S(X.id,p.commit_sha),Se(this.db,X.id,T),g.push(X.id),D.push(!0);continue}}let De=()=>y.all(e,n,p.type,p.title,p.subtitle,JSON.stringify(p.facts),p.narrative,JSON.stringify(p.concepts),JSON.stringify(p.files_read),JSON.stringify(p.files_modified),o||null,i,p.agent_type??null,p.agent_id??null,v,E,d,_||null,p.metadata??null,z,m.dates,m.lastReinforced,p.branch??null,p.commit_sha??null)[0]??null,q=De(),Q=q?null:w.get(e,v);if(Q&&v===h&&Te(h,Q)!==k&&(v=k,q=De(),Q=q?null:w.get(e,v)),q){R.enabled&&this.maintainDedupOnInsert(n,q.id,p.title,R),this.indexObservationFiles(q.id,p.files_read,p.files_modified),g.push(q.id),D.push(!1),A.push(q.id);continue}if(!Q)throw new Error(`storeObservations: ON CONFLICT without existing row for content_hash=${v}`);S(Q.id,p.commit_sha),Se(this.db,Q.id,T),g.push(Q.id),D.push(!1)}if(A.length>1){let p=this.cachedStatement("UPDATE observations SET discovery_tokens = ? WHERE id = ?"),h=En(i,A.length);A.forEach((k,v)=>p.run(h[v],k))}let u=null,L=!1;if(s){let p=xs(r),h=s.files_read??p.files_read,k=s.files_edited??p.files_edited,v=o?this.cachedStatement(`SELECT id, request, investigated, learned, completed, next_steps,
                      files_read, files_edited, notes, discovery_tokens, sync_rev
               FROM session_summaries
               WHERE memory_session_id = ? AND prompt_number = ? AND origin_device_id IS NULL
               ORDER BY id DESC LIMIT 1`).get(e,o):void 0;if(v){let G=s.request&&s.request.trim()?s.request:v.request??"",z=s.investigated&&s.investigated.trim()?s.investigated:v.investigated??"",De=s.learned&&s.learned.trim()?s.learned:v.learned??"",q=s.completed&&s.completed.trim()?s.completed:v.completed??"",Q=s.next_steps??"",W=s.notes&&s.notes.trim()?s.notes:v.notes,X=[...new Set([...Bt(v.files_read),...h])],de=[...new Set([...Bt(v.files_edited),...k])],Nt=Math.max(v.discovery_tokens??0,i),Ps=lt(v.sync_rev||"0");this.cachedStatement(`
            UPDATE session_summaries SET
              request = ?, investigated = ?, learned = ?, completed = ?, next_steps = ?,
              files_read = ?, files_edited = ?, notes = ?, discovery_tokens = ?,
              created_at = ?, created_at_epoch = ?,
              sync_rev = ?, synced_at = NULL,
              branch = CASE WHEN ? IS NOT NULL THEN ? ELSE branch END,
              commit_sha = COALESCE(?, commit_sha)
            WHERE id = ?
          `).run(G,z,De,q,Q,JSON.stringify(X),JSON.stringify(de),W,Nt,E,d,Ps,c.summaryGitHead?.commitSha??null,c.summaryGitHead?.commitSha?c.summaryGitHead.branch:null,c.summaryGitHead?.commitSha??null,v.id),s.request=G,s.investigated=z,s.learned=De,s.completed=q,s.next_steps=Q,s.notes=W,s.files_read=X,s.files_edited=de,u=v.id,L=!0}else{let z=this.cachedStatement(`
            INSERT INTO session_summaries
            (memory_session_id, project, request, investigated, learned, completed,
             next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch,
             branch, commit_sha)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(e,n,s.request,s.investigated,s.learned,s.completed,s.next_steps,JSON.stringify(h),JSON.stringify(k),s.notes,o||null,i,E,d,c.summaryGitHead?.commitSha?c.summaryGitHead.branch:null,c.summaryGitHead?.commitSha??null);u=Number(z.lastInsertRowid)}}return c.committedToolUses?.toolUseIds.length&&this.markCommittedToolUses(c.committedToolUses),{observationIds:g,mergedIntoExisting:D,insertedObservationIds:A,summaryId:u,createdAtEpoch:d,summaryUpdated:L}}).immediate();return this.notifySearchDocumentsSaved(M.observationIds,M.summaryId),se({projects:[n]},"storeObservations",M.summaryUpdated?"removal":"additive"),M}notifySearchDocumentsSaved(e,n=null){for(let r of e)this.notifySearchDocumentSaved("observation",r);n!==null&&this.notifySearchDocumentSaved("summary",n)}notifySearchDocumentSaved(e,n){if(!this.db.inTransaction)try{this.onSearchDocumentSaved?.(e,n)}catch(r){l.warn("SEARCH","Could not notify the search index of a committed document",{kind:e,id:n},r instanceof Error?r:void 0)}}updateDiscoveryTokens(e,n,r){if(e.length===0&&n===null)return;let s=new Set;this.db.transaction(()=>{let o=this.cachedStatement(`UPDATE observations SET discovery_tokens = ?,
        synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END
        WHERE id = ? AND discovery_tokens IS NOT ? RETURNING project, merged_into_project`),i=this.cachedStatement("SELECT 1 FROM observations WHERE id = ?"),a=[...new Set(e)].filter(c=>i.get(c)!=null),_=En(r,a.length);for(let[c,d]of a.entries()){let E=_[c],m=o.all(E,E,d,E);for(let T of m)for(let R of _n(T))s.add(R)}n!==null&&this.cachedStatement(`UPDATE session_summaries SET discovery_tokens = MAX(COALESCE(discovery_tokens, 0), ?),
          synced_at = CASE WHEN COALESCE(discovery_tokens, 0) < ? THEN NULL ELSE synced_at END WHERE id = ?`).run(r,r,n)})(),s.size>0&&se({projects:[...s]},"updateDiscoveryTokens")}getSessionSummariesByIds(e,n={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s}=n,o=cn(n.limit),i=r==="relevance",a=r==="date_asc"?"ASC":"DESC",_=i?"":`ORDER BY ${P("ss.created_at_epoch")} ${a}, ss.id ${a}`,c=o&&!i?"LIMIT ?":"",d=[JSON.stringify(e)],E=[],m=ke("ss",n,{includeMerged:!0});m&&(E.push(m.sql),d.push(...m.params)),s&&(E.push(`COALESCE(NULLIF(s.platform_source, ''), '${f}') = ?`),d.push(I(s)));let T=E.length>0?`AND ${E.join(" AND ")}`:"";c&&d.push(o);let N=this.db.prepare(`
      SELECT ss.*
      FROM ${Da(n.viewerSearch)}
      WHERE ss.id IN (SELECT value FROM json_each(?)) ${T}
      ${_}
      ${c}
    `).all(...d);if(!i)return N;let O=new Map(N.map(g=>[g.id,g])),M=e.map(g=>O.get(g)).filter(g=>!!g);return o?M.slice(0,o):M}getUserPromptsByIds(e,n={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s}=n,o=cn(n.limit),i=r==="relevance",a=r==="date_asc"?"ASC":"DESC",_=i?"":`ORDER BY ${P("up.created_at_epoch")} ${a}, up.id ${a}`,c=o&&!i?"LIMIT ?":"",d=[JSON.stringify(e)],E=[];n.viewerSearch&&E.push(xe);let m=kt(this.db,n);m&&(E.push(m.sql),d.push(...m.params)),s&&(E.push(`COALESCE(NULLIF(s.platform_source, ''), '${f}') = ?`),d.push(I(s)));let T=E.length>0?`AND ${E.join(" AND ")}`:"";c&&d.push(o);let N=this.db.prepare(`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${f}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id IN (SELECT value FROM json_each(?)) ${T}
      ${_}
      ${c}
    `).all(...d);if(!i)return N;let O=new Map(N.map(g=>[g.id,g])),M=e.map(g=>O.get(g)).filter(g=>!!g);return o?M.slice(0,o):M}getTimelineAroundTimestamp(e,n=10,r=10,s,o,i,a){return this.getTimelineAroundObservation(null,e,n,r,s,o,i,a)}getTimelineAroundObservation(e,n,r=10,s=10,o,i,a,_){let c=i?I(i):void 0,d=Z({project:o,projects:a}),E=(u,L,p=!1,h=!1)=>{let k=[],v=[],G=h?nn(`${u}.commit_sha`,_):null;if(G&&(k.push(G.sql),v.push(...G.params)),d.length>0){let z=ee(u,d,{includeMerged:p});k.push(z.sql),v.push(...z.params)}return c&&(k.push(`COALESCE(NULLIF(${L}.platform_source, ''), '${f}') = ?`),v.push(c)),{clause:k.length>0?`AND ${k.join(" AND ")}`:"",params:v}},m=E("o","src",!0,!0),T=E("ss","src",!0,!0),R=E("s","s"),N=e===null?n:_e(n),O=P("o.created_at_epoch"),M=u=>u.length?_e(u[u.length-1].created_at_epoch):N,g,D;if(e!==null){let u=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE ${O} <= ?1 AND (${O} < ?1 OR o.id <= ?2)
          ${m.clause}
        ORDER BY ${O} DESC
        LIMIT ?
      `,L=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE ${O} >= ?1 AND (${O} > ?1 OR o.id >= ?2)
          ${m.clause}
        ORDER BY ${O} ASC
        LIMIT ?
      `;try{let p=this.db.prepare(u).all(N,e,...m.params,r+1),h=this.db.prepare(L).all(N,e,...m.params,s+1);if(p.length===0&&h.length===0)return{observations:[],sessions:[],prompts:[]};g=M(p),D=M(h)}catch(p){return p instanceof Error?l.error("DB","Error getting boundary observations",{project:o},p):l.error("DB","Error getting boundary observations with non-Error",{},new Error(String(p))),{observations:[],sessions:[],prompts:[]}}}else{let u=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE ${O} < ? ${m.clause}
        ORDER BY ${O} DESC
        LIMIT ?
      `,L=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE ${O} > ? ${m.clause}
        ORDER BY ${O} ASC
        LIMIT ?
      `;try{let p=this.db.prepare(u).all(N,...m.params,r),h=this.db.prepare(L).all(N,...m.params,s);g=M(p),D=M(h)}catch(p){return p instanceof Error?l.error("DB","Error getting boundary timestamps",{project:o},p):l.error("DB","Error getting boundary timestamps with non-Error",{},new Error(String(p))),{observations:[],sessions:[],prompts:[]}}}for(let u of[{alias:"ss",from:"session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id",scope:T},{alias:"up",from:"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id",scope:R}]){let L=P(`${u.alias}.created_at_epoch`);for(let p of[{comparison:"<",order:"DESC",depth:r},{comparison:">",order:"ASC",depth:s}]){if(p.depth===0)continue;let h=this.db.prepare(`
          SELECT ${u.alias}.created_at_epoch
          FROM ${u.from}
          WHERE ${L} ${p.comparison} ? ${u.scope.clause}
          ORDER BY ${L} ${p.order}
          LIMIT ?
        `).all(N,...u.scope.params,p.depth),k=M(h);g=Math.min(g,k),D=Math.max(D,k)}}let A=(u,L,p,h)=>{let k=P(`${p}.created_at_epoch`);return this.db.prepare(`
        SELECT * FROM (
          SELECT * FROM (
            SELECT ${u} FROM ${L}
            WHERE ${k} >= ? AND ${k} < ? ${h.clause}
            ORDER BY ${k} DESC, ${p}.id DESC LIMIT ?
          )
          UNION ALL
          SELECT ${u} FROM ${L}
          WHERE ${k} = ? ${h.clause}
          UNION ALL
          SELECT * FROM (
            SELECT ${u} FROM ${L}
            WHERE ${k} > ? AND ${k} <= ? ${h.clause}
            ORDER BY ${k} ASC, ${p}.id ASC LIMIT ?
          )
        )
        ORDER BY ${P("created_at_epoch")} ASC, id ASC
      `).all(g,N,...h.params,r,N,...h.params,N,D,...h.params,s)},y=A("o.*","observations o LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id","o",m),w=A("ss.*","session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id","ss",T),S=A(`up.*, s.project, s.memory_session_id, COALESCE(NULLIF(s.platform_source, ''), '${f}') as platform_source`,"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id","up",R);return{observations:y,sessions:w.map(u=>({id:u.id,memory_session_id:u.memory_session_id,project:u.project,request:u.request,completed:u.completed,next_steps:u.next_steps,created_at:u.created_at,created_at_epoch:u.created_at_epoch})),prompts:S.map(u=>({id:u.id,content_session_id:u.content_session_id,prompt_number:u.prompt_number,prompt_text:u.prompt_text,project:u.project,platform_source:u.platform_source,created_at:u.created_at,created_at_epoch:u.created_at_epoch}))}}getOrCreateManualSession(e,n=f){return this.db.transaction(()=>{let r=I(n),s=`manual-${e}-${r}`,o=`manual-content-${e}-${r}`,i=this.db.prepare(`
        SELECT memory_session_id FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?
      `).get(r,o);if(i)return i.memory_session_id;let a=this.db.prepare("SELECT memory_session_id, project, platform_source FROM sdk_sessions WHERE memory_session_id = ?").get(s);if(a?.project===e&&I(a.platform_source)===r)return a.memory_session_id;let c=this.db.prepare("SELECT 1 FROM deleted_memory_sessions WHERE memory_session_id = ?").get(s)||a?`${s}-${(0,Ce.randomUUID)()}`:s,d=this.getSessionDeletedAtEpochMs(r,o),E=new Date(Math.max(Date.now(),(d??-1)+1));return this.db.prepare(`
        INSERT INTO sdk_sessions (memory_session_id, content_session_id, project, platform_source, started_at, started_at_epoch, status)
        VALUES (?, ?, ?, ?, ?, ?, 'active')
      `).run(c,o,e,r,E.toISOString(),E.getTime()),l.info("SESSION","Created manual session",{memorySessionId:c,project:e,platformSource:r}),c}).immediate()}finalizeCachedStatements(){for(let e of this.statementCache.values())e.finalize();this.statementCache.clear()}close(){this.finalizeCachedStatements();try{this.db.close(!0)}catch(e){l.warn("DB","Strict close refused (statements outstanding on this Bun); falling back to lazy close",{},e),this.db.close(!1)}}cachedStatement(e){let n=this.statementCache.get(e);return n||(n=this.db.prepare(e),this.statementCache.set(e,n)),n}importSdkSession(e){let n=I(e.platform_source),r=this.db.prepare(`SELECT id FROM sdk_sessions
       WHERE platform_source = ? AND content_session_id = ?`).get(n,e.content_session_id);if(r)return{imported:!1,id:r.id};let s=e.custom_title??null;if(s!==null&&typeof s!="string")throw new TypeError("Imported custom_title must be a string or null");let o=this.db.prepare(`
      INSERT INTO sdk_sessions (
        content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title,
        started_at, started_at_epoch, completed_at, completed_at_epoch, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);return this.db.transaction(()=>({imported:!0,id:o.run(e.content_session_id,e.memory_session_id,e.project,n,e.user_prompt,s,e.started_at,e.started_at_epoch,e.completed_at,e.completed_at_epoch,e.status).lastInsertRowid}))()}importSessionSummary(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return l.warn("DB","Skipping imported session summary without memory_session_id",{project:typeof e?.project=="string"?e.project:null}),{imported:!1,id:0};let n=this.db.prepare(`SELECT id FROM session_summaries WHERE memory_session_id = ?
        AND request IS ? AND investigated IS ? AND learned IS ? AND completed IS ?
        AND next_steps IS ? AND files_read IS ? AND files_edited IS ? AND notes IS ?
        AND prompt_number IS ? AND created_at_epoch = ?`).get(e.memory_session_id,C(e.request),C(e.investigated),C(e.learned),C(e.completed),C(e.next_steps),C(e.files_read),C(e.files_edited),C(e.notes),e.prompt_number??null,e.created_at_epoch);if(n)return{imported:!1,id:n.id};let s=this.db.prepare(`
      INSERT INTO session_summaries (
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes,
        prompt_number, discovery_tokens, created_at, created_at_epoch, merged_into_project
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.memory_session_id,e.project,C(e.request),C(e.investigated),C(e.learned),C(e.completed),C(e.next_steps),C(e.files_read),C(e.files_edited),C(e.notes),e.prompt_number,e.discovery_tokens||0,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null),o=Number(s.lastInsertRowid);return this.notifySearchDocumentSaved("summary",o),se({projects:_n(e)},"importSessionSummary"),{imported:!0,id:o}}importObservation(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return l.warn("DB","Skipping imported observation without memory_session_id",{title:typeof e?.title=="string"?e.title:null,type:typeof e?.type=="string"?e.type:null}),{imported:!1,id:0};let n=this.db.prepare(`
      SELECT id FROM observations
      WHERE memory_session_id = ? AND text IS ? AND type = ?
        AND title IS ? AND subtitle IS ? AND facts IS ? AND narrative IS ?
        AND concepts IS ? AND files_read IS ? AND files_modified IS ?
        AND prompt_number IS ? AND agent_type IS ?
        AND agent_id IS ? AND created_at_epoch = ?
    `).get(e.memory_session_id,C(e.text),e.type,C(e.title),C(e.subtitle),C(e.facts),C(e.narrative),C(e.concepts),C(e.files_read),C(e.files_modified),e.prompt_number??null,e.agent_type??null,e.agent_id??null,e.created_at_epoch);if(n)return{imported:!1,id:n.id};for(let i of["metadata","generated_by_model","reinforcement_dates","last_reinforced"])if(e[i]!=null&&typeof e[i]!="string")throw new TypeError(`Imported ${i} must be a string or null`);let r=e.occurrence_count??1;if(!Number.isSafeInteger(r)||r<1)throw new TypeError("Imported occurrence_count must be a positive safe integer");let s=this.db.prepare(`
      INSERT INTO observations (
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, agent_type, agent_id,
        created_at, created_at_epoch, merged_into_project,
        metadata, generated_by_model, occurrence_count, reinforcement_dates, last_reinforced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),o=this.db.transaction(()=>{let a=s.run(e.memory_session_id,e.project,C(e.text),e.type,C(e.title),C(e.subtitle),C(e.facts),C(e.narrative),C(e.concepts),C(e.files_read),C(e.files_modified),e.prompt_number,e.discovery_tokens||0,e.agent_type??null,e.agent_id??null,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null,e.metadata??null,e.generated_by_model??null,r,e.reinforcement_dates??null,e.last_reinforced??null).lastInsertRowid;wn(this.db,a,e.files_read,e.files_modified);let _=this.db.prepare(`SELECT o.title, o.agent_id, o.agent_type, s.platform_source
        FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.id = ?`).get(a);this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?").run(qe(e.project,_.platform_source,_.title,he(_.agent_id,_.agent_type)),a);let c=this.dedupConfig();return c.enabled&&this.maintainDedupOnInsert(e.project,a,_.title,c),a})();return this.notifySearchDocumentSaved("observation",o),se({projects:_n(e)},"importObservation"),{imported:!0,id:o}}rebuildObservationsFTSIndex(){this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='observations_fts'").all().length>0&&this.db.run("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')")}importUserPrompt(e){let n=null,r=e.platform_source?I(e.platform_source):void 0;if(typeof e.session_db_id=="number"){let m=this.db.prepare(`
        SELECT id, content_session_id, COALESCE(NULLIF(platform_source, ''), '${f}') as platform_source
        FROM sdk_sessions
        WHERE id = ?
        LIMIT 1
      `).get(e.session_db_id);m&&m.content_session_id===e.content_session_id&&(!r||I(m.platform_source)===r)&&(n=m.id)}n===null&&(n=this.resolvePromptSessionDbId(e.content_session_id,void 0,r));let s=n!==null?"session_db_id = ?":"content_session_id = ?",o=n??e.content_session_id,i=e.native_prompt_id??null,_=(i===null?void 0:this.db.prepare(`
      SELECT id FROM user_prompts WHERE ${s} AND native_prompt_id = ?
    `).get(o,i))??this.db.prepare(`
      SELECT id FROM user_prompts
      WHERE ${s} AND prompt_number = ? AND prompt_text IS ? AND created_at_epoch = ?
        ${i===null?"":"AND native_prompt_id IS NULL"}
    `).get(o,e.prompt_number,C(e.prompt_text),e.created_at_epoch);if(_)return{imported:!1,id:_.id};let d=this.db.prepare(`
      INSERT INTO user_prompts (
        session_db_id, content_session_id, prompt_number, prompt_text,
        created_at, created_at_epoch, native_prompt_id, native_prompt_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(n,e.content_session_id,e.prompt_number,C(e.prompt_text),e.created_at,e.created_at_epoch,e.native_prompt_id??null,e.native_prompt_hash??null),E=Number(d.lastInsertRowid);return this.promptCommitted("importUserPrompt",n,E),{imported:!0,id:E}}};0&&(module.exports={SessionStore,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS,rollupObservationFileLists,splitTurnDiscoveryTokens});
//# sourceMappingURL=SessionStore.js.map
