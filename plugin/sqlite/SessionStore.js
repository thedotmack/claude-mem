var __CM_FILENAME__ = typeof __filename !== "undefined" ? __filename : require("node:path").resolve(process.argv[1] || "");
var __CM_DIRNAME__ = typeof __dirname !== "undefined" ? __dirname : require("node:path").dirname(__CM_FILENAME__);
var __IMPORT_META_URL__ = require("node:url").pathToFileURL(__CM_FILENAME__).href;
"use strict";var sn=Object.defineProperty;var Si=Object.getOwnPropertyDescriptor;var gi=Object.getOwnPropertyNames;var fi=Object.prototype.hasOwnProperty;var Ai=(t,e)=>{for(var n in e)sn(t,n,{get:e[n],enumerable:!0})},hi=(t,e,n,r)=>{if(e&&typeof e=="object"||typeof e=="function")for(let s of gi(e))!fi.call(t,s)&&s!==n&&sn(t,s,{get:()=>e[s],enumerable:!(r=Si(e,s))||r.enumerable});return t};var Ri=t=>hi(sn({},"__esModule",{value:!0}),t);var z_={};Ai(z_,{SYNC_ACCOUNT_EXCLUSIONS_DDL:()=>mi,SessionStore:()=>rr,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS:()=>pi,rollupObservationFileLists:()=>Ti,splitTurnDiscoveryTokens:()=>nr});module.exports=Ri(z_);var Ni=new Set,Oi=0;function Ne(t,e,n="additive",r){Oi++;for(let s of Ni)s({scope:t,reason:e,kind:n,...r?{changes:r}:{}})}var tr=require("bun:sqlite"),ke=require("crypto");var M=require("path"),fr=require("os"),Lt=require("fs"),Ar=require("url");var Tr=require("fs"),Sr=require("os"),_n=require("path");var O=require("fs"),cr=require("crypto"),X=require("path");var bi=null;function Ii(t){return(bi??process.stderr.write.bind(process.stderr))(t)}function Pe(t){Ii(t)}var Q_=Promise.resolve(!1);var on=process.platform==="win32";function Ze(t){return t.replace(/^\uFEFF/,"")}function an(t){return JSON.parse(Ze(t))}function Qe(t){return an((0,O.readFileSync)(t,"utf-8"))}function Li(t){(0,O.existsSync)(t)||(0,O.mkdirSync)(t,{recursive:!0})}function _r(t){try{return(0,O.realpathSync)(t)}catch(e){if(e.code!=="ENOENT")throw e;let n=(0,X.dirname)(t);return n===t?t:(0,X.join)(_r(n),(0,X.basename)(t))}}function Ci(t){let e=t,n=new Set;try{for(;(0,O.lstatSync)(e).isSymbolicLink();){let r=(0,X.resolve)(e);if(n.has(r))throw Object.assign(new Error(`Symlink loop at ${e}`),{code:"ELOOP"});n.add(r);try{return(0,O.realpathSync)(e)}catch(s){if(s.code!=="ENOENT")throw s;let i=s instanceof Error?s:new Error(String(s));Pe(`claude-mem: realpathSync failed for ${e}, resolving symlink manually: ${i.message}
`);let o=(0,O.readlinkSync)(e);e=(0,X.resolve)(_r((0,X.dirname)((0,X.resolve)(e))),o)}}}catch(r){if(r.code!=="ENOENT")throw r}return e}var Di=new Set(["EPERM","EBUSY","EACCES"]),ir=[10,20,40,80,160,320];function Mi(t){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,t)}function yi(t,e,n=O.renameSync,r=on){if(!r)return n(t,e);for(let s=0;;s++)try{n(t,e);return}catch(i){let o=i.code??"";if(s>=ir.length||!Di.has(o))throw i;Mi(ir[s])}}function ee(t,e,n={}){Pi(t,Buffer.from(JSON.stringify(e,null,2)+`
`,"utf-8"),{...n,writeHardLinksInPlace:!1})}var vi=600*1e3;function Ui(t){return(0,X.join)((0,X.dirname)(t),`.${(0,X.basename)(t)}.${process.pid}.${(0,cr.randomBytes)(6).toString("hex")}.tmp`)}function wi(t,e){let n=`.${e}.`;return t.startsWith(n)&&/^[0-9]+\.[0-9a-f]+\.tmp$/.test(t.slice(n.length))}function ar(t){let e=(0,X.dirname)(t),n=(0,X.basename)(t),r;try{r=(0,O.readdirSync)(e)}catch{return}let s=Date.now();for(let i of r)if(wi(i,n))try{let o=(0,X.join)(e,i);s-(0,O.statSync)(o).mtimeMs>vi&&(0,O.unlinkSync)(o)}catch{}}function dr(t,e,n){let r=0;for(;r<e.length;){let s=(0,O.writeSync)(t,e,r,e.length-r,n===null?null:n+r);if(s===0)throw new Error(`writeSync stalled at ${r}/${e.length} bytes`);r+=s}}function ki(t){if(on)return;let e;try{e=(0,O.openSync)(t,"r"),(0,O.fsyncSync)(e)}catch(n){let r=n instanceof Error?n:new Error(String(n));Pe(`claude-mem: directory fsync failed for ${t}: ${r.message}
`)}finally{if(e!==void 0)try{(0,O.closeSync)(e)}catch{}}}function Er(t,e,n){let r=Ui(t),s;try{return s=n!==void 0?(0,O.openSync)(r,"wx",n):(0,O.openSync)(r,"wx"),n!==void 0&&!on&&(0,O.fchmodSync)(s,n),dr(s,e,null),(0,O.fsyncSync)(s),(0,O.closeSync)(s),s=void 0,r}catch(i){if(s!==void 0)try{(0,O.closeSync)(s)}catch{}try{(0,O.unlinkSync)(r)}catch{}throw i}}function xi(t,e,n,r){let s;try{s=(0,O.openSync)(t,"r+")}catch(o){let a=o.code;if(a==="EACCES"||a==="EPERM")return!1;throw o}let i;try{i=Er(t,e,n)}catch(o){try{(0,O.closeSync)(s)}catch{}throw o}try{dr(s,e,0),(0,O.ftruncateSync)(s,e.length),r&&n!==void 0&&(0,O.fchmodSync)(s,n),(0,O.fsyncSync)(s)}catch(o){try{(0,O.closeSync)(s)}catch{}let a=o instanceof Error?o:new Error(String(o));throw new Error(`${a.message}; the new text is kept in ${i}`,{cause:a})}(0,O.closeSync)(s);try{(0,O.unlinkSync)(i)}catch{}return!0}function Pi(t,e,n={}){let r=Ci(t),s=(0,X.dirname)(r);Li(s);let i;try{i=(0,O.statSync)(r)}catch{}let o=n.mode??(i?Number(i.mode)&511:void 0);if(n.writeHardLinksInPlace!==!1&&i&&i.isFile()&&i.nlink>1&&xi(r,e,o,n.mode!==void 0)){ar(r);return}let a=Er(r,e,o);try{yi(a,r)}catch(c){try{(0,O.unlinkSync)(a)}catch{}throw c}ki(s),n.writeHardLinksInPlace!==!1&&ar(r)}var ur=require("os"),lr=require("path");function ce(t,e=process.platform,n=(0,ur.homedir)()){return typeof t!="string"||t.length===0?t:t==="~"?n:t.startsWith("~/")||e==="win32"&&t.startsWith("~\\")?(0,lr.join)(n,t.slice(2)):t}var pr=t=>t!==null&&typeof t=="object"&&!Array.isArray(t);function cn(t){let e=t.env;return pr(e)&&Object.keys(e).some(n=>n.startsWith("CLAUDE_MEM_"))?"nested":"flat"}function De(t){return cn(t)==="nested"?t.env:t}function mr(t){return cn(t)!=="nested"?t:Object.fromEntries(Object.entries(t).filter(([e])=>!e.startsWith("CLAUDE_MEM_")))}function dn(){if(process.env.CLAUDE_MEM_DATA_DIR)return ce(process.env.CLAUDE_MEM_DATA_DIR);let t=(0,_n.join)((0,Sr.homedir)(),".claude-mem"),e=(0,_n.join)(t,"settings.json");try{if((0,Tr.existsSync)(e)){let n=Qe(e);if(n===null||typeof n!="object"||Array.isArray(n))return t;let r=De(n);if(typeof r.CLAUDE_MEM_DATA_DIR=="string"&&r.CLAUDE_MEM_DATA_DIR)return ce(r.CLAUDE_MEM_DATA_DIR)}}catch{}return t}function Fi(){return typeof __CM_DIRNAME__<"u"?__CM_DIRNAME__:(0,M.dirname)((0,Ar.fileURLToPath)(__IMPORT_META_URL__))}var md=Fi(),P=dn(),$i=(0,M.join)((0,fr.homedir)(),".claude"),Hi=process.env.CLAUDE_CONFIG_DIR||$i,Td=(0,M.join)(Hi,"plugins","marketplaces","thedotmack"),Wi=(0,M.join)(P,"logs"),Ct=(0,M.join)(P,"settings.json"),Sd=(0,M.join)(P,"MY-RULES.md"),hr="claude-mem.db";var En=(0,M.join)(P,hr),Bi=(0,M.join)(P,"observer-sessions"),et=(0,M.basename)(Bi);var _e=(0,M.join)(P,"wire-gateway");var gr=448;function tt(t){if((0,Lt.mkdirSync)(t,{recursive:!0,mode:gr}),process.platform!=="win32")try{(0,Lt.chmodSync)(t,gr)}catch{}}var un={dataDir:()=>P,workerPid:()=>(0,M.join)(P,"worker.pid"),workerHeartbeat:()=>(0,M.join)(P,"worker-heartbeat.json"),serverPid:()=>(0,M.join)(P,".server-beta.pid"),serverPort:()=>(0,M.join)(P,".server-beta.port"),serverRuntime:()=>(0,M.join)(P,".server-beta.runtime.json"),settings:()=>(0,M.join)(P,"settings.json"),teamApps:()=>(0,M.join)(P,"teambrain-apps.json"),database:()=>(0,M.join)(P,hr),backups:()=>(0,M.join)(P,"backups","auto"),pendingRestore:()=>(0,M.join)(P,"backups","restore-pending.json"),lastRestore:()=>(0,M.join)(P,"backups","last-restore.json"),combinedCerts:()=>(0,M.join)(P,"combined_certs.pem"),transcriptsConfig:()=>(0,M.join)(P,"transcript-watch.json"),transcriptsState:()=>(0,M.join)(P,"transcript-watch-state.json"),corpora:()=>(0,M.join)(P,"corpora"),supervisorRegistry:()=>(0,M.join)(P,"supervisor.json"),envFile:()=>(0,M.join)(P,".env"),logsDir:()=>Wi,wireGatewayRoutes:()=>(0,M.join)(_e,"routes.json"),wireGatewayConsent:()=>(0,M.join)(_e,"consent.json"),wireGatewayRedactKey:()=>(0,M.join)(_e,"redact.key"),wireGatewayPid:()=>(0,M.join)(_e,"state","wire-gateway.pid"),wireGatewayPort:()=>(0,M.join)(_e,"state","wire-gateway.port"),wireGatewayRuntime:()=>(0,M.join)(_e,"state","wire-gateway.runtime.json"),wireGatewayProcessRegistry:()=>(0,M.join)(_e,"state","supervisor.json"),wireGatewayMagpieFollowerState:()=>(0,M.join)(_e,"state","magpie-follower.json"),wireGatewayPushEventLedger:()=>(0,M.join)(_e,"state","push-events.jsonl"),wireGatewayClientKeys:()=>(0,M.join)(_e,"keys","keys.json"),wireGatewayOutbox:()=>(0,M.join)(_e,"outbox")};var nt="__top_of_mind__";var Rr=[et,nt];function Ae(t){return{sql:`${t} NOT IN (${Rr.map(()=>"?").join(", ")})`,params:[...Rr]}}var q=require("fs"),Dt=require("path");var mn=(i=>(i[i.DEBUG=0]="DEBUG",i[i.INFO=1]="INFO",i[i.WARN=2]="WARN",i[i.ERROR=3]="ERROR",i[i.SILENT=4]="SILENT",i))(mn||{});function Gi(t){let e=(t||"INFO").toString().toUpperCase(),n=mn[e];return typeof n=="number"?n:1}var ln=null;function he(t){return t.replace(/\r/g,"\\r").replace(/\n/g,"\\n")}function ji(t){return"  "+t.replace(/\r/g,"\\r").replace(/\n(?![ \t]+at )/g,"\\n")}var pn=class{level=null;useColor;logFilePath=null;logFileInitialized=!1;logFileDate=null;logFd=null;constructor(){this.useColor=process.stdout.isTTY??!1}ensureLogFileInitialized(){let e=new Date().toISOString().split("T")[0];if(this.logFileInitialized&&this.logFileDate===e)return;let n=this.logFileDate!==e;this.closeLogFd(),this.logFileInitialized=!1,this.logFileDate=e;try{let r=un.logsDir();(0,q.existsSync)(r)||tt(r),this.logFilePath=(0,Dt.join)(r,`claude-mem-${e}.log`),this.logFileInitialized=!0}catch(r){n&&console.error("[LOGGER] Failed to initialize log file:",r instanceof Error?r.message:String(r)),this.logFilePath=null}}closeLogFd(){if(this.logFd!==null){try{(0,q.closeSync)(this.logFd)}catch{}this.logFd=null}}appendLine(e,n){if(this.logFd!==null){let r=!1;try{let s=(0,q.fstatSync)(this.logFd),i=(0,q.statSync)(e);r=s.ino===i.ino&&s.dev===i.dev}catch{}r||this.closeLogFd()}this.logFd===null&&((0,q.mkdirSync)((0,Dt.dirname)(e),{recursive:!0}),this.logFd=(0,q.openSync)(e,"a"));try{let r=Buffer.from(n,"utf8");for(;r.length>0;){let s=(0,q.writeSync)(this.logFd,r);if(s<=0)throw new Error("log write accepted 0 bytes");r=r.subarray(s)}}catch(r){throw this.closeLogFd(),r}}getLevel(){if(this.level===null)try{let e=un.settings();if((0,q.existsSync)(e)){let n=De(Qe(e));this.level=Gi(n.CLAUDE_MEM_LOG_LEVEL)}else this.level=1}catch(e){console.error("[LOGGER] Failed to load log level from settings:",e instanceof Error?e.message:String(e)),this.level=1}return this.level}safeStringify(e,n,r=6){let s=new WeakSet,i=(o,a)=>{if(typeof o=="bigint")return`${o}n`;if(o===null||typeof o!="object")return o;let c=o.toJSON,_=typeof c=="function"?c.call(o):o;if(typeof _=="bigint")return`${_}n`;if(_===null||typeof _!="object")return _;if(s.has(_))return"[Circular]";if(a>=r)return Array.isArray(_)?"[Array]":"[Object]";s.add(_);try{if(Array.isArray(_))return _.map(d=>i(d,a+1));let E={};for(let d of Object.keys(_))try{E[d]=i(_[d],a+1)}catch{E[d]="[unreadable]"}return E}finally{s.delete(_)}};try{return JSON.stringify(i(e,0),null,n)??String(e)}catch{return Array.isArray(e)?`[${e.length} items]`:"[unserializable]"}}formatData(e){if(e==null)return"";if(typeof e=="string")return e;if(typeof e=="number"||typeof e=="boolean")return e.toString();if(typeof e=="object"){if(e instanceof Error)return this.getLevel()===0?`${e.message}
${e.stack}`:e.message;if(Array.isArray(e))return`[${e.length} items]`;let n=Object.keys(e);return n.length===0?"{}":n.length<=3?this.safeStringify(e):`{${n.length} keys: ${n.slice(0,3).join(", ")}...}`}return String(e)}formatTool(e,n){if(!n)return e;let r=n;if(typeof n=="string")try{r=JSON.parse(n)}catch{r=n}if(r===null)return e;if(e==="Bash"&&r.command)return`${e}(${r.command})`;if(r.file_path)return`${e}(${r.file_path})`;if(r.notebook_path)return`${e}(${r.notebook_path})`;if(e==="Glob"&&r.pattern)return`${e}(${r.pattern})`;if(e==="Grep"&&r.pattern)return`${e}(${r.pattern})`;if(r.url)return`${e}(${r.url})`;if(r.query)return`${e}(${r.query})`;if(e==="Task"){if(r.subagent_type)return`${e}(${r.subagent_type})`;if(r.description)return`${e}(${r.description})`}return e==="Skill"&&r.skill?`${e}(${r.skill})`:e==="LSP"&&r.operation?`${e}(${r.operation})`:e}formatTimestamp(e){let n=e.getFullYear(),r=String(e.getMonth()+1).padStart(2,"0"),s=String(e.getDate()).padStart(2,"0"),i=String(e.getHours()).padStart(2,"0"),o=String(e.getMinutes()).padStart(2,"0"),a=String(e.getSeconds()).padStart(2,"0"),c=String(e.getMilliseconds()).padStart(3,"0");return`${n}-${r}-${s} ${i}:${o}:${a}.${c}`}log(e,n,r,s,i){if(e<this.getLevel())return;this.ensureLogFileInitialized();let o=this.formatTimestamp(new Date),a=mn[e].padEnd(5),c=n.padEnd(6),_="";s?.correlationId?_=`[${he(String(s.correlationId))}] `:s?.sessionId&&(_=`[session-${he(String(s.sessionId))}] `);let E="";i!=null&&(i instanceof Error?(E=` ${he(i.message)}`,this.getLevel()===0&&i.stack&&(E+=`
${ji(i.stack)}`)):this.getLevel()===0&&typeof i=="object"?E=`
`+this.safeStringify(i,2):E=" "+he(this.formatData(i)));let d="";if(s){let{sessionId:m,memorySessionId:f,correlationId:S,...g}=s;Object.keys(g).length>0&&(d=` {${Object.entries(g).map(([C,U])=>typeof U!="object"||U===null||U instanceof Error||U instanceof Date?`${he(C)}=${he(String(U))}`:`${he(C)}=${he(Array.isArray(U)?this.safeStringify(U):this.formatData(U))}`).join(", ")}}`)}let u=Yi(`[${o}] [${a}] [${c}] ${_}${he(r)}${d}${E}`);if(this.logFilePath)try{this.appendLine(this.logFilePath,u+`
`)}catch(m){let f=m instanceof Error?m:new Error(String(m));Pe(`[LOGGER] Failed to write to log file: ${f.message}
${f.stack??""}
`)}else Pe(u+`
`)}debug(e,n,r,s){this.log(0,e,n,r,s)}info(e,n,r,s){this.log(1,e,n,r,s)}warn(e,n,r,s){this.log(2,e,n,r,s)}setErrorSink(e){ln=e}error(e,n,r,s){this.log(3,e,n,r,s),this.routeErrorToSink(n,r,s)}routeErrorToSink(e,n,r){try{if(!ln||!(r instanceof Error))return;ln(r)}catch{}}dataIn(e,n,r,s){this.info(e,`\u2192 ${n}`,r,s)}dataOut(e,n,r,s){this.info(e,`\u2190 ${n}`,r,s)}success(e,n,r,s){this.info(e,`\u2713 ${n}`,r,s)}failure(e,n,r,s){this.error(e,`\u2717 ${n}`,r,s)}},Nr="(?<![A-Za-z0-9_-])cmw_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])",Xi=new RegExp(`/k/${Nr}`,"g"),Ki=new RegExp(Nr,"g");function Yi(t){return t.includes("cmw_")?t.replace(Xi,"/k/[REDACTED]").replace(Ki,"cmw_[REDACTED]"):t}var p=new pn;var Or=require("node:crypto");function br(t,e,n,r){return"history-"+(0,Or.createHash)("sha256").update(JSON.stringify([t,e,n,r])).digest("hex")}function Ir(t,e){return e===t||e.startsWith(t+"-")}function Re(t){let e=t.projects?.length?t.projects:t.project?[t.project]:[];return[...new Set(e.filter(n=>n.trim().length>0))]}function Z(t,e,n){let r=e.map(()=>"?").join(",");return n.includeMerged?{sql:`(${t}.project COLLATE NOCASE IN (${r}) OR ${t}.merged_into_project COLLATE NOCASE IN (${r}))`,params:[...e,...e]}:{sql:`${t}.project COLLATE NOCASE IN (${r})`,params:[...e]}}var Lr=1e3;function Dr(t,e,n){let r=t.query(`
    SELECT COUNT(*) AS total, json_group_array(id) AS ids FROM (
      SELECT id FROM ${e} WHERE project COLLATE NOCASE IN (SELECT value FROM json_each(?1))
      UNION ALL
      SELECT id FROM ${e} WHERE merged_into_project COLLATE NOCASE IN (SELECT value FROM json_each(?1))
      LIMIT ?2
    )`).get(JSON.stringify(n),Lr+1);return r.total>Lr?null:r.ids}function Tn(t,e,n,r){let s=Dr(t,e,r);return s===null?Z(n,r,{includeMerged:!0}):{sql:`${n}.id IN (SELECT value FROM json_each(?))`,params:[s]}}function te(t){return t.replace(/[A-Z]/g,e=>e.toLowerCase())}function Mt(t,e,{includeStoredSpellings:n=!0}={}){let r=Re({projects:e});return r.length===0?[]:t.transaction(()=>{let s=new Set(r),i=new Set(r.map(te));for(;;){let o=!1;for(let a of Vi(t,[...s],n)){let c=te(a);(n||!i.has(c))&&s.add(a),i.has(c)||(i.add(c),o=!0)}if(!o)return[...s]}})()}function Cr(t,e){return t.query(`
    WITH RECURSIVE targets(target) AS (
      SELECT (SELECT merged_into_project FROM ${e} WHERE merged_into_project COLLATE NOCASE >= ''
        ORDER BY merged_into_project COLLATE NOCASE LIMIT 1)
      UNION ALL
      SELECT (SELECT merged_into_project FROM ${e} WHERE merged_into_project COLLATE NOCASE > targets.target
        ORDER BY merged_into_project COLLATE NOCASE LIMIT 1)
      FROM targets WHERE target IS NOT NULL
    ), stamps(source, target) AS (
      SELECT (SELECT MIN(project) FROM ${e} WHERE merged_into_project COLLATE NOCASE IS targets.target), target
      FROM targets
      UNION ALL
      SELECT (SELECT MIN(project) FROM ${e}
        WHERE merged_into_project COLLATE NOCASE IS stamps.target AND project > stamps.source), target
      FROM stamps WHERE source IS NOT NULL
    )
    SELECT source, target FROM stamps WHERE source IS NOT NULL
  `).all()}function Mr(t){let e=new Map,n=new Map;t.transaction(()=>{for(let{source:i,target:o}of[...Cr(t,"observations"),...Cr(t,"session_summaries")]){let a=te(i),c=o?.trim()?te(o):null;e.set(a,(e.get(a)??new Set).add(c===a?null:c)),o&&c&&n.set(c,o)}})();let r=new Map,s=i=>{let o=r.get(i);if(o!==void 0)return o;r.set(i,null);let a=e.get(i),c=i;if(a&&!a.has(null)){let _=new Set([...a].map(E=>s(E)));_.has(null)?c=null:_.size===1&&([c]=_)}return r.set(i,c),c};return i=>{let o=te(i),a=s(o);return a===null||a===o?i:n.get(a)}}function Vi(t,e,n){let r=e.map((o,a)=>`?${a+1}`).join(","),s=n?[`SELECT DISTINCT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT project FROM observations WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT project FROM session_summaries WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${r})`]:[];s.push(`SELECT candidates.key FROM (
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
      )`);let i=t.prepare(s.join(" UNION "));try{return i.all(...e).map(a=>a.key)}finally{i.finalize()}}function rt(t,e,n){let r=Re(e);if(r.length>0)return Z(t,r,n);if(e.defaultExclusion!==!1)return e.viewerSearch?Ae(`${t}.project`):{sql:`${t}.project != ?`,params:[nt]}}var F=1e12;function y(t){return`CASE WHEN ${t} < ${F} THEN ${t} * 1000 ELSE ${t} END`}var Sn=y("up.created_at_epoch"),yr=`(${Sn} + ${1e4})`;function vr(t){let e=t==="seconds",n=e?`(${Sn} / 1000.0)`:Sn,r=e?`(${yr} / 1000.0)`:yr;return`
    SELECT 1
    FROM user_prompts duplicate
    WHERE duplicate.native_prompt_id IS NULL
      AND duplicate.session_db_id = up.session_db_id
      AND duplicate.prompt_text = up.prompt_text
      AND duplicate.created_at_epoch ${e?"<":">="} ${F}
      AND duplicate.created_at_epoch BETWEEN ${n} AND ${r}
      AND (duplicate.created_at_epoch > ${n} OR duplicate.id > up.id)`}var st=`
  (up.native_prompt_id IS NOT NULL OR NOT EXISTS (
    ${vr("milliseconds")}
    UNION ALL
    ${vr("seconds")}
  ))
`;var zi={hasToolError:!1,validationIssueCount:0};function Ji(t){let e=t;if(typeof e=="string"){if(!e.trim())return null;try{e=JSON.parse(e)}catch{return null}}return e===null||typeof e!="object"||Array.isArray(e)?null:e}function Zi(t){return typeof t=="number"&&Number.isSafeInteger(t)&&t>0?t:0}function gn(t){let e=`${t}.metadata`,n=`json_extract(${e}, '$.validationIssueCount')`;return`(CASE WHEN json_valid(${e}) THEN (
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
  ) ELSE 0 END)`}function yt(t){let e=Ji(t);if(!e)return{...zi};let n=Array.isArray(e.validationIssues)?e.validationIssues.length:0,r=n>0?n:Zi(e.validationIssueCount);return{hasToolError:e.is_error===!0||r>0,validationIssueCount:r}}var vt=require("crypto");function fn(t){return typeof t=="string"&&t.trim()!==""}function wr(t,e,n){let r=[t||"",e||"",n||""];return r.some(s=>s.includes("\0"))?"tuple-"+(0,vt.createHash)("sha256").update(JSON.stringify(r)).digest("hex"):An(t,e,n)}function An(t,e,n){return(0,vt.createHash)("sha256").update([t||"",e||"",n||""].join("\0")).digest("hex").slice(0,16)}function Ur(t){if(typeof t!="string")return t??[];try{return JSON.parse(t)}catch{return t}}function ot(t,e){return"details-"+(0,vt.createHash)("sha256").update(JSON.stringify([t,e.type,e.subtitle??null,Ur(e.facts),Ur(e.concepts)])).digest("hex")}var hn=`CASE WHEN json_valid(o.concepts) THEN CASE
    WHEN json_type(o.concepts) = 'array' THEN o.concepts
    WHEN json_type(o.concepts) = 'text' THEN json_array(json_extract(o.concepts, '$'))
    ELSE json_array(o.concepts) END ELSE json_array(o.concepts) END`;var R="claude";function Qi(t){return["antigravity-cli","antigravity","antigravity-app","antigravity-ide","agy"].includes(t)}function ea(t){return t.trim().toLowerCase().replace(/\s+/g,"-")}function b(t){if(!t)return R;let e=ea(t);return e?e==="transcript"||e.includes("codex")?"codex":e.includes("cursor")?"cursor":e.includes("claude")?"claude":e.includes("kimi")?"kimi":e==="pi-mono"?"pi":Qi(e)||e.startsWith("antigravity-")?"antigravity-cli":e:R}function kr(t){let e=["claude","codex","antigravity-cli","cursor","kimi"];return[...t].sort((n,r)=>{let s=e.indexOf(n),i=e.indexOf(r);return s!==-1||i!==-1?s===-1?1:i===-1?-1:s-i:n.localeCompare(r)})}var Rn=["decision","bugfix","feature","refactor","change"];function it(t){return`COALESCE(NULLIF((SELECT src.platform_source FROM sdk_sessions src
    WHERE src.memory_session_id = ${t}.memory_session_id), ''), '${R}')`}var ta=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;var na=255;function Nn(t,e){return typeof e!="string"||!ta.test(e)?null:{branch:typeof t=="string"&&t.length>0&&t.length<=na&&!/[\u0000-\u001f\u007f]/.test(t)?t:null,commitSha:e}}var qd=512*1024;var xr=require("child_process");var Pr=require("util");var ra=new Set(["HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","NO_PROXY","http_proxy","https_proxy","all_proxy","no_proxy","npm_config_proxy","npm_config_https_proxy","npm_config_noproxy","NODE_USE_ENV_PROXY","node_use_env_proxy","NODE_EXTRA_CA_CERTS"]),Jd=new Set(["CLAUDE_CODE_OAUTH_TOKEN","CLAUDE_CODE_GIT_BASH_PATH","CLAUDE_CODE_TMPDIR","CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS","CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC","CLAUDE_CODE_PATH","CLAUDE_CODE_USE_BEDROCK","CLAUDE_CODE_USE_VERTEX","CLAUDE_CODE_USE_FOUNDRY","CLAUDE_CODE_SKIP_BEDROCK_AUTH","CLAUDE_CODE_SKIP_VERTEX_AUTH","CLAUDE_CODE_SKIP_FOUNDRY_AUTH","ANTHROPIC_BEDROCK_BASE_URL","AWS_REGION","AWS_PROFILE","AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_SESSION_TOKEN","ANTHROPIC_VERTEX_PROJECT_ID","CLOUD_ML_REGION","GOOGLE_APPLICATION_CREDENTIALS",...ra]);var tE=15*6e4,nE=840*6e4;var EE=(0,Pr.promisify)(xr.execFile);var oa=5e3;var ia=16,aa=2e4,fE=(aa+2)*65*3+1024*64;var ca=32;var AE=ca*ia;var hE=60*6e4;var RE=3*oa;function Fe(t,e){return!e||e.hiddenCommitShas.length===0?null:{sql:`(${t} IS NULL OR ${t} NOT IN (SELECT value FROM json_each(?)))`,params:[JSON.stringify(e.hiddenCommitShas)]}}function Fr(t){if(typeof t!="string")return;let e=t.trim();if(!(!e||/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(e))&&!/^(?:unknown|undefined|null|none|n\/a|unspecified|unavailable|-)$/i.test(e)&&!/(?:<|&lt;)redacted\b|\[redacted\b|\{\{[A-Z_]+_[A-Z2-7]{8}\}\}/i.test(e))return e}function $r(t){return t&&t.length<=200?t:void 0}function Ut(t){return $r(Fr(t))}function _a(t){let e=Fr(t);return e==="<synthetic>"||e==="codex-default"||e==="configured-observer"?void 0:e}function Hr(t){if(t&&typeof t=="object"&&!Array.isArray(t))return t}function da(t){if(typeof t=="string")try{t=JSON.parse(t)}catch{return}return Hr(t)}function Wr(t){let e=t,n=da(e.metadata),r=Hr(n?.cmem_provenance_v1),s=Ut(n?.platformSource),i=Ut(e.platform_source),o=typeof e.memory_session_id=="string"&&e.memory_session_id.startsWith("manual-"),a=o&&n&&!Object.hasOwn(n,"cmem_provenance_v1")?n:void 0,c=o||Ut(r?.producer)?e.generated_by_model??a?.model:void 0,_=o&&i===R?s:i??s,E={};_&&(E.platformSource=b(_));for(let[d,u]of Object.entries({model:c,agentType:e.agent_type,agentId:e.agent_id,provider:r?.provider,producer:r?.producer??a?.producer,transport:r?.transport??a?.transport,observedModel:r?.observedModel})){let m=d==="model"||d==="observedModel"?$r(_a(u)):Ut(u);m&&(E[d]=m)}return Object.keys(E).length?{provenance:E}:{}}function at(t){let e=Wr(t),{platform_source:n,...r}=t,s=e.provenance?.platformSource;return{...r,...s&&{platform_source:s},...e}}function On(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e:[String(e)]}catch(e){return p.debug("DB","File list is not JSON; treating value as a single path",{value:t},e instanceof Error?e:new Error(String(e))),[t]}}function ct(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(n=>typeof n=="string"&&n.length>0):[]}catch{return[]}}function Br(t,e,n,r){t.prepare("DELETE FROM observation_files WHERE observation_id = ?").run(e);let s=new Set([...ct(n),...ct(r)]);if(s.size===0)return;let i=t.prepare("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let o of s)i.run(o,e)}function Gr(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(n=>typeof n=="string"&&n.length>0&&!Number.isNaN(Date.parse(n))):[]}catch{return[]}}function bn(t=new Date){return t.toISOString().slice(0,10)}function jr(t,e=new Date,n=10){let r=bn(e);if(t.includes(r))return t;let s=[...t,r];return s.length>n?s.slice(s.length-n):s}function Xr(t){let e=bn(new Date(t));return{dates:JSON.stringify([e]),lastReinforced:e}}function Kr(t,e,n=new Date){let r=t.prepare("SELECT reinforcement_dates FROM observations WHERE id = ?").get(e);if(!r)return!1;let s=Gr(r.reinforcement_dates),i=jr(s,n);return i===s?!1:(t.prepare("UPDATE observations SET reinforcement_dates = ?, last_reinforced = ? WHERE id = ?").run(JSON.stringify(i),i[i.length-1],e),!0)}var qr=require("crypto");var Ea=new Set(["team_guardrails","team_set_guardrails","team_backfill","team_connections","team_requests","team_request_answer","dumb_search","claude_mem_search","claude_mem_timeline","claude_mem_get_observations","mem_search","search","timeline","get_observations","get_summaries","get_tool_uses","get_transcript_segment","reobserve_transcript","save_meta_observation","session_start_context","observation_search","observation_context","memory_search","memory_context","get_review_stack","import_review_cards","smart_outline","open_memory_board","app_fetch_dashboard","app_add_memory","app_delete_memory","app_trigger_backup","app_check_update"]),ua=/(?:^|[-_:./])(?:claude[-_]mem|mcp[-_]search|cmem)(?:$|[-_:./])/i;function la(t){return ua.test(t)}function pa(t){if(!t.startsWith("mcp__"))return null;let e=t.split("__");return e.length<3||!la(e[1])?null:e.slice(2).join("__")}function In(t){if(!t)return!1;if(/^claude_mem_memory_search(?:_\d+)?$/.test(t)||t.startsWith("memory_")||t==="claude_mem_search"||t==="claude_mem_timeline"||t==="claude_mem_get_observations"||t==="dumb_search"||t==="mem_search"||t==="get_summaries"||t==="get_transcript_segment"||t==="reobserve_transcript"||t==="save_meta_observation"||t==="team_guardrails"||t==="team_set_guardrails"||t==="team_backfill"||t==="team_connections"||t==="team_requests"||t==="team_request_answer"||t==="get_review_stack"||t==="import_review_cards"||t==="open_memory_board"||t==="app_fetch_dashboard"||t==="app_add_memory"||t==="app_delete_memory"||t==="app_trigger_backup"||t==="app_check_update")return!0;let e=pa(t);return e!==null&&Ea.has(e)}function G(t){return t<1e12?t*1e3:t}var ma=64*1024;function Yr(t,e=ma){let n=Buffer.byteLength(t,"utf8");if(n<=e)return t;let r=Buffer.allocUnsafe(e),s=r.write(t,"utf8");return`${r.subarray(0,s).toString("utf8")}\u2026[truncated: ${n} bytes]`}function Ta(t,e,n){return(0,qr.createHash)("sha256").update(t||"").update("\0").update(e||"").update("\0").update(n||"").digest("hex").slice(0,16)}function zr(t){t.run(`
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
  `),t.transaction(()=>{let n=t.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_uses'").get(),r=/UNIQUE\s*\(\s*content_session_id\s*,\s*tool_use_id\s*\)/i;if(!r.test(n.sql))return;let s=t.query(`SELECT sql FROM sqlite_master
      WHERE tbl_name = 'tool_uses' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all(),i=t.query("SELECT seq FROM sqlite_sequence WHERE name = 'tool_uses'").get();t.run(n.sql.replace(/^CREATE TABLE\s+(?:"tool_uses"|tool_uses)\s*\(/i,"CREATE TABLE tool_uses_platform_new (").replace(r,"UNIQUE(platform_source, content_session_id, tool_use_id)")),t.run("INSERT INTO tool_uses_platform_new SELECT * FROM tool_uses"),t.run("DROP TABLE tool_uses"),t.run("ALTER TABLE tool_uses_platform_new RENAME TO tool_uses");for(let o of s)t.run(o.sql);i&&t.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tool_uses'",[i.seq])}).immediate(),t.query("PRAGMA table_info(tool_uses)").all().some(n=>n.name==="mcp_tool_name")||t.run("ALTER TABLE tool_uses ADD COLUMN mcp_tool_name TEXT"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project ON tool_uses(project)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project_nocase_created ON tool_uses(project COLLATE NOCASE, created_at_epoch DESC, id DESC)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_memory_session ON tool_uses(memory_session_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_content_session ON tool_uses(content_session_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_session_db_id ON tool_uses(session_db_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_tool_name ON tool_uses(tool_name)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_created_at_epoch ON tool_uses(created_at_epoch)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_observation_id ON tool_uses(observation_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_or_generation_id ON tool_uses(or_generation_id)"),t.run(`
    CREATE TABLE IF NOT EXISTS tool_use_observation_batches (
      platform_source TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      tool_use_id TEXT NOT NULL,
      observation_id INTEGER NOT NULL,
      PRIMARY KEY (platform_source, content_session_id, tool_use_id, observation_id)
    ) WITHOUT ROWID
  `),t.run("CREATE INDEX IF NOT EXISTS idx_tool_use_batches_observation_id ON tool_use_observation_batches(observation_id)"),t.run(`
    CREATE TRIGGER IF NOT EXISTS tool_use_observation_batches_follow_tool_use
    AFTER DELETE ON tool_uses
    BEGIN
      DELETE FROM tool_use_observation_batches
      WHERE platform_source = OLD.platform_source AND content_session_id = OLD.content_session_id AND tool_use_id = OLD.tool_use_id;
    END
  `)}function Jr(t,e){if(!e.toolUseId||!e.contentSessionId||!e.toolName||In(e.toolName))return null;let n=e.createdAtEpoch??Date.now(),r=new Date(n).toISOString(),s=Ta(e.toolName,e.toolInput,e.toolResponse),i=e.toolInput!=null?Yr(e.toolInput):null,o=e.toolResponse!=null?Yr(e.toolResponse):null,a=t.prepare(`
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
  `).all(e.toolUseId,e.contentSessionId,e.memorySessionId??null,e.sessionDbId??null,e.project??"",b(e.platformSource),e.toolName,i,o,e.cwd??null,e.promptNumber??null,e.agentType??null,e.agentId??null,e.orGenerationId??null,e.orSessionId??null,s,e.mcpToolName??null,r,n)[0]??null;return a?a.id:null}function Zr(t,e){let n=e.toolUseIds.filter(c=>typeof c=="string"&&c.length>0);if(n.length===0)return 0;let r=[...new Set([e.observationId,...e.batchObservationIds??[]])],s=n.map(()=>"?").join(","),i=t.prepare(`
    UPDATE tool_uses
    SET observation_id = COALESCE(observation_id, ?),
        memory_session_id = CASE WHEN observation_id IS NULL
          THEN COALESCE(?, memory_session_id)
          ELSE COALESCE(memory_session_id, ?)
        END
    WHERE content_session_id = ?
      AND platform_source = ?
      AND tool_use_id IN (${s})
      AND (observation_id IS NULL OR observation_id = ?)
  `).run(e.observationId,e.memorySessionId??null,e.memorySessionId??null,e.contentSessionId,b(e.platformSource),...n,e.observationId),o=t.prepare(`
    INSERT OR IGNORE INTO tool_use_observation_batches (platform_source, content_session_id, tool_use_id, observation_id)
    SELECT platform_source, content_session_id, tool_use_id, ? FROM tool_uses
    WHERE content_session_id = ? AND platform_source = ? AND tool_use_id IN (${s}) AND observation_id = ?
  `),a=b(e.platformSource);for(let c of r)o.run(c,e.contentSessionId,a,...n,e.observationId);return Number(i.changes??0)}function Qr(t,e,n,r){let s=t.prepare("SELECT 1 AS linked FROM tool_uses WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ? AND observation_id IS NOT NULL").get(b(r),e,n);return s!=null}function _t(t){return t?{clause:`COALESCE(NULLIF(platform_source, ''), '${R}') = ?`,param:b(t)}:null}var Sa=100;function es(t,e,n={}){let r=[],s=[];for(let d of e){if(typeof d=="number"&&Number.isInteger(d)){r.push(d);continue}if(typeof d=="string"&&d.trim().length>0){let u=Number(d);Number.isInteger(u)&&String(u)===d.trim()&&r.push(u),s.push(d.trim())}}if(r.length===0&&s.length===0)return[];let i=[],o=[];if(r.length>0&&(i.push(`SELECT id AS hit FROM tool_uses WHERE id IN (${r.map(()=>"?").join(",")})`),o.push(...r)),s.length>0){let d=n.contentSessionId?[n.contentSessionId]:[];i.push(`SELECT id AS hit FROM tool_uses
      WHERE tool_use_id IN (${s.map(()=>"?").join(",")}) ${d.length?"AND content_session_id = ?":""}`),o.push(...s,...d)}let a=["id = hit"],c=Re(n);if(c.length){let d=Z("tool_uses",c,{includeMerged:!1});a.push(d.sql),o.push(...d.params)}n.contentSessionId&&(a.push("content_session_id = ?"),o.push(n.contentSessionId));let _=_t(n.platformSource);_&&(a.push(_.clause),o.push(_.param));let E=n.limit&&n.limit>0?Math.floor(n.limit):Sa;return t.prepare(`
    SELECT tool_uses.* FROM (SELECT DISTINCT hit FROM (${i.join(" UNION ALL ")})) CROSS JOIN tool_uses
    WHERE ${a.join(" AND ")}
    ORDER BY ${y("created_at_epoch")} DESC, id DESC
    LIMIT ${E}
  `).all(...o)}function Ln(t,e){let n=[...new Set(e.toolUseIds.filter(o=>typeof o=="string"&&o.length>0))];if(n.length===0)return[];let r=[e.contentSessionId,...n],s=["t.content_session_id = ?",`t.tool_use_id IN (${n.map(()=>"?").join(",")})`],i=_t(e.platformSource);return i&&(s.push(i.clause.replace("platform_source","t.platform_source")),r.push(i.param)),t.prepare(`
    SELECT t.tool_use_id AS tool_use_id, o.id AS observation_id, o.type AS type, o.title AS title, o.subtitle AS subtitle, o.narrative AS narrative, o.facts AS facts,
      o.files_read AS files_read, o.files_modified AS files_modified, o.created_at_epoch AS created_at_epoch
    FROM tool_uses t
    JOIN observations o ON o.id IN (
      SELECT t.observation_id
      UNION
      SELECT b.observation_id FROM tool_use_observation_batches b
      WHERE b.platform_source = t.platform_source AND b.content_session_id = t.content_session_id AND b.tool_use_id = t.tool_use_id
    )
    WHERE ${s.join(" AND ")}
    ORDER BY t.tool_use_id, o.id
  `).all(...r)}function ts(t,e){if(e.toolUseIds.length===0)return[];let n=["content_session_id = ?",`tool_use_id IN (${e.toolUseIds.map(()=>"?").join(",")})`],r=[e.contentSessionId,...e.toolUseIds],s=_t(e.platformSource);return s&&(n.push(s.clause),r.push(s.param)),t.prepare(`SELECT tool_use_id FROM tool_uses WHERE ${n.join(" AND ")}`).all(...r).map(o=>o.tool_use_id)}var ga="exec-*";function ns(t,e){let n=["content_session_id = ?","agent_id IS ?"],r=[e.contentSessionId,e.subagentId],s=_t(e.platformSource);s&&(n.push(s.clause),r.push(s.param));let i=t.prepare(`SELECT max(id) AS id FROM tool_uses WHERE ${n.join(" AND ")} AND observation_id IS NOT NULL`).get(...r);if(i.id===null)return[];let o=t.prepare(`
    SELECT id, tool_use_id FROM tool_uses
    WHERE ${n.join(" AND ")} AND tool_use_id GLOB '${ga}'
      AND created_at_epoch > ? AND created_at_epoch <= ?
    ORDER BY id
  `);return e.scriptCalls.flatMap(({toolUseId:a,fromEpochMs:c,untilEpochMs:_})=>{let E=o.all(...r,c,_);if(E.length===0||E[E.length-1].id>i.id)return[];let d=new Set;return Ln(t,{...e,toolUseIds:E.map(u=>u.tool_use_id)}).filter(u=>!d.has(u.observation_id)&&d.add(u.observation_id)).map(u=>({...u,tool_use_id:a}))})}function rs(t,e={}){return os(t,e,"*")}function ss(t,e={}){return os(t,e,`
    id, tool_use_id, tool_name, project, content_session_id, memory_session_id,
    platform_source, agent_id, agent_type, observation_id, or_generation_id,
    or_session_id, prompt_number, created_at, created_at_epoch,
    COALESCE(length(CAST(tool_input AS BLOB)), 0) AS tool_input_bytes,
    COALESCE(length(CAST(tool_response AS BLOB)), 0) AS tool_response_bytes
  `)}var Vr=2e3;function os(t,e,n){let r=[],s=[];if(e.project&&(r.push("project COLLATE NOCASE = ?"),s.push(e.project)),e.contentSessionId&&(r.push("content_session_id = ?"),s.push(e.contentSessionId)),e.memorySessionId&&(r.push("memory_session_id = ?"),s.push(e.memorySessionId)),typeof e.sessionDbId=="number"&&(r.push("session_db_id = ?"),s.push(e.sessionDbId)),e.toolName){let S=Array.isArray(e.toolName)?e.toolName:[e.toolName];if(S.length>0){let g=`tool_name IN (${S.map(()=>"?").join(",")})`,L=t.query(`SELECT COUNT(*) AS total FROM (SELECT 1 FROM tool_uses WHERE ${g} LIMIT ${Vr})`).get(...S);r.push(L.total<Vr?g:`+${g}`),s.push(...S)}}e.agentId&&(r.push("agent_id = ?"),s.push(e.agentId));let i=_t(e.platformSource);i&&(r.push(i.clause),s.push(i.param));let o=e.orderBy==="date_asc"?"ASC":"DESC",a=Math.min(Math.max(Math.floor(e.limit??50),1),500),c=Math.max(Math.floor(e.offset??0),0),_=(S,g)=>{let L=[...r,S],C=[...s];return typeof e.dateStart=="number"&&(L.push("created_at_epoch >= ?"),C.push(e.dateStart/g)),typeof e.dateEnd=="number"&&(L.push("created_at_epoch <= ?"),C.push(e.dateEnd/g)),t.prepare(`
      SELECT id, created_at_epoch FROM tool_uses
      WHERE ${L.join(" AND ")}
      ORDER BY created_at_epoch ${o}, id ${o}
      LIMIT ?
    `).all(...C,c+a)},E=[..._(`created_at_epoch >= ${F}`,1),..._(`created_at_epoch < ${F}`,1e3)],d=o==="ASC"?1:-1;E.sort((S,g)=>d*(G(S.created_at_epoch)-G(g.created_at_epoch))||d*(S.id-g.id));let u=E.slice(c,c+a).map(S=>S.id);if(u.length===0)return[];let m=t.prepare(`SELECT ${n} FROM tool_uses WHERE id IN (${u.map(()=>"?").join(",")})`).all(...u),f=new Map(u.map((S,g)=>[S,g]));return m.sort((S,g)=>f.get(S.id)-f.get(g.id))}function is(t,e={}){let n=[],r=[];e.project&&(n.push("project COLLATE NOCASE = ?"),r.push(e.project)),e.contentSessionId&&(n.push("content_session_id = ?"),r.push(e.contentSessionId)),e.agentId&&(n.push("agent_id = ?"),r.push(e.agentId)),typeof e.dateStart=="number"&&(n.push(`${y("created_at_epoch")} >= ?`),r.push(e.dateStart)),typeof e.dateEnd=="number"&&(n.push(`${y("created_at_epoch")} <= ?`),r.push(e.dateEnd));let s=n.length>0?`WHERE ${n.join(" AND ")}`:"";return t.prepare(`
    SELECT tool_name, COUNT(DISTINCT tool_use_id) AS uses
    FROM tool_uses
    ${s}
    GROUP BY tool_name
    ORDER BY uses DESC, tool_name ASC
  `).all(...r)}function as(t){t.run(`CREATE TABLE IF NOT EXISTS remote_deliverable_reviews (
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
  )`),t.run("CREATE INDEX IF NOT EXISTS idx_deliverable_review_previews ON deliverable_review_files(preview_due) WHERE preview_due IS NOT NULL"),t.run("CREATE TABLE IF NOT EXISTS deliverable_review_backfill (singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_id INTEGER NOT NULL)")}function cs(t,e){let n=e.createdAtEpoch??Date.now(),r=t.prepare(`
    INSERT OR IGNORE INTO deliverables (
      project, content_session_id, platform_source, agent_id, title, kind, source_path, bucket_path, bytes, sha256,
      declared, list_name, field, tool_use_id, occurred_at_epoch, created_at, created_at_epoch
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(e.project,e.contentSessionId,e.platformSource,e.agentId??null,e.title,e.kind,e.sourcePath,e.bucketPath,e.bytes,e.sha256,e.declared?1:0,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,new Date(n).toISOString(),n);if(r.changes>0){let i=Number(r.lastInsertRowid);return p.debug("DB","Deliverable recorded",{id:i,project:e.project,bucketPath:e.bucketPath}),{id:i,inserted:!0}}return e.declared&&t.prepare(`
      UPDATE deliverables SET declared = 1, title = ?, kind = ?, agent_id = ?,
        source_path = ?, list_name = ?, field = ?, tool_use_id = ?, occurred_at_epoch = ?
      WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ? AND declared = 0
    `).run(e.title,e.kind,e.agentId??null,e.sourcePath,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,e.platformSource,e.contentSessionId,e.bucketPath),{id:t.prepare("SELECT id FROM deliverables WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ?").get(e.platformSource,e.contentSessionId,e.bucketPath)?.id??0,inserted:!1}}function _s(t,e){return!Number.isSafeInteger(e)||e<1?null:t.prepare("SELECT * FROM deliverables WHERE id = ?").get(e)??null}var Gt=require("fs");var ne=require("fs"),re=require("path"),lt=require("os");var wt={HEALTH_CHECK:3e3,API_REQUEST:3e4,SESSION_INIT_HOOK_CAP:15e3,SESSION_INIT_REQUEST:1e4,SESSION_INIT_REQUEST_MAX:14e3,HOOK_READINESS_WAIT:1e4,POST_SPAWN_WAIT:15e3,READINESS_WAIT:3e4,PORT_IN_USE_WAIT:3e3,POWERSHELL_COMMAND:1e4,WINDOWS_MULTIPLIER:1.5};function fa(t=process.platform){return t==="win32"?8e3:5e3}function ds(t=process.platform){return wt.SESSION_INIT_HOOK_CAP-fa(t)}function Es(t){return process.platform==="win32"?Math.round(t*wt.WINDOWS_MULTIPLIER):t}function Cn(t=process.platform){return t==="win32"?1e3:250}var ru=Cn();var Ns=require("util");var Dn={timeoutMs:6e5,maxOutputTokens:16e3};function us(t){try{return new URL(t).hostname.toLowerCase()==="openrouter.ai"}catch{return!1}}var ls=require("crypto"),kt=require("fs"),ps=require("os"),Me=require("path");var Aa=37700,ha=37877,Ra="37777",Na=77,ms=37954;function Ts(){return process.env.CLAUDE_MEM_DATA_DIR||(0,Me.join)((0,ps.homedir)(),".claude-mem")}function Ss(t){let e=(0,Me.join)(ce(t),"settings.json");if(!(0,kt.existsSync)(e))return null;try{let n=JSON.parse((0,kt.readFileSync)(e,"utf8").replace(/^\uFEFF/,"")),r=n.env;return r&&typeof r=="object"&&!Array.isArray(r)&&Object.keys(r).some(s=>s.startsWith("CLAUDE_MEM_"))?r:n}catch{return null}}function Oa(t){return String(Ss(t)?.CLAUDE_MEM_WORKER_PORT??"").trim()===Ra}function ba(t){let e=Ss(t);return["CLAUDE_MEM_SERVER_URL","CLAUDE_MEM_SERVER_BETA_URL"].some(n=>{let r=e?.[n];if(typeof r!="string")return!1;try{return new URL(r).port===String(ms)}catch{return!1}})}function gs(t=Ts(),e={}){let n=e.platform??process.platform,r=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;if(r!==null)return(r%100+100)%100;if(n==="win32"&&Oa(t))return Na;let s=ce(t,n),i=n==="win32"?Me.win32.resolve(s):(0,Me.resolve)(s);return n==="win32"&&(i=i.toLowerCase()),(0,ls.createHash)("sha256").update(i,"utf8").digest().readUInt32BE(0)%100}function xt(t,e){return Aa+gs(t,e)}function fs(t){if(typeof t!="string"&&typeof t!="number")return null;let e=String(t).trim();if(!/^\d+$/.test(e))return null;let n=Number(e);return!Number.isInteger(n)||n<1||n>65535?null:n}function Pt(t=Ts(),e={}){let n=e.platform??process.platform,r=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;return n==="win32"&&r===null&&ba(t)?ms:ha+gs(t,e)}var Ia="security_alert",La="sync-hub.black-pond-afbb.workers.dev",Ca="ziczmqtpmaxbornfghye.supabase.co",Da="https://sync.cmem.ai",Ma=new Set(["xiaomi/mimo-v2-flash:free","cohere/north-mini-code:free","meta/muse-ember-1.1:free"]);function dt(t){return typeof t=="boolean"?String(t):t}var ya=new Set(["CLAUDE_MEM_ALLOWED_ORIGINS","CLAUDE_MEM_SKIP_AGENT_TYPES","CLAUDE_MEM_REDACT_DISABLED_BUILTINS","CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES","CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS","CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES","CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS","CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS","CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS","CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES","CLAUDE_MEM_TELEGRAM_TRIGGER_CONCEPTS","CLAUDE_MEM_GROK_BOT_AWARENESS_AGENT_IDS","CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES","CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS","CLAUDE_MEM_GROK_BOT_INJECT_AGENT_IDS","CLAUDE_MEM_CCS_ALIGN_VIEWER_IDS","CLAUDE_MEM_CCS_ALIGN_TRIGGER_TYPES","CLAUDE_MEM_WIRE_GATEWAY_ALLOW_IPS"]);function va(t,e){return Array.isArray(e)?ya.has(t)?e.join(","):t!=="CLAUDE_MEM_SKIP_BASH_PATTERNS"?e:e.filter(r=>typeof r=="string"&&r.trim()).map(r=>`(?:${r.trim()})`).join("|"):e}var Ua=new Set(["claude-haiku-4-5-20251001","claude-haiku-4-5"]),wa=new Set(["claude-sonnet-4-5","claude-sonnet-4-6"]);function ka(t){let e=process.env.CLAUDE_MEM_ENV_FILE??(0,re.join)((0,re.dirname)(t),".env");try{return(0,ne.existsSync)(e)?!!(0,Ns.parseEnv)(Ze((0,ne.readFileSync)(e,"utf-8"))).ANTHROPIC_BASE_URL:!1}catch{return!0}}function xa(t,e){let n=t.CLAUDE_MEM_MODEL;if(typeof n!="string")return null;let r=n.trim(),s=Ua.has(r)?"haiku":wa.has(r)?"sonnet":null;return s===null?null:(typeof t.CLAUDE_MEM_CLAUDE_AUTH_METHOD=="string"?t.CLAUDE_MEM_CLAUDE_AUTH_METHOD.trim():"")!=="gateway"&&!ka(e)?s:null}function Pa(t){let e=t.CLAUDE_MEM_OPENROUTER_MODEL;if(typeof e!="string"||!Ma.has(e.trim()))return!1;let n=typeof t.CLAUDE_MEM_OPENROUTER_BASE_URL=="string"?t.CLAUDE_MEM_OPENROUTER_BASE_URL.trim():"";return n===""||us(n)}var As=18e4,hs=[{key:"CLAUDE_MEM_LLM_TIMEOUT_MS",legacy:"30000",markerTag:"llm-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS",legacy:"30000",markerTag:"field-optimize-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_MEDIA_CAPTURE_ENABLED",legacy:"false",markerTag:"media-capture-default-on-v1",unit:"",applyOnlyWhenSaved:!0},{key:"CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS",legacy:"400000",markerTag:"observer-max-conversation-chars-v1",unit:" chars",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_REDACT_ENABLED",legacy:"false",markerTag:"redaction-default-on-v1",unit:"",applyOnlyWhenSaved:!0},{key:"CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS",legacy:"250",markerTag:"hook-handoff-timeout-windows-v1",unit:"ms",applyOnlyWhenSaved:!1}];function ut(t,e){return(0,re.join)((0,re.dirname)(t),`.${(0,re.basename)(t)}.${e}`)}function pe(t,e){try{(0,ne.writeFileSync)(ut(t,e),new Date().toISOString(),{encoding:"utf-8",mode:384})}catch{}}var Ft=new Set,$e="search-by-meaning-migrated-v1",Et="search-cosine-distance-migrated-v1",Mn=new Set;function Rs(t,e=console.warn){Mn.has(t)||(Mn.add(t),e(`[SETTINGS] CLAUDE_MEM_CHROMA_MODE=remote is no longer supported; search by meaning is disabled (${t}). Set CLAUDE_MEM_SEARCH_BY_MEANING=true to use the local in-process index instead.`))}function Fa(t){if(typeof t!="string")return null;let e=t.trim();if(e.length===0)return null;try{let n=new URL(e).hostname;if(n===La||n===Ca)return Da}catch{return null}return null}var He=class{static DEFAULTS={CLAUDE_MEM_SKILLS_DISABLED:"",CLAUDE_MEM_HOOKS_MODULE_DISABLED:"false",CLAUDE_MEM_LAUNCHER:"auto",CLAUDE_MEM_MEMORY_SEARCH_HOOK_ENABLED:"true",CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED:"true",CLAUDE_MEM_MEMORY_WATCH_ROOTS:"",CLAUDE_MEM_MODEL:"haiku",CLAUDE_MEM_CONTEXT_OBSERVATIONS:"50",CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES:"false",CLAUDE_MEM_CONTEXT_PROJECTS:"current",CLAUDE_MEM_WORKER_PORT:String(xt()),CLAUDE_MEM_WORKER_HOST:"127.0.0.1",CLAUDE_MEM_WORKER_URL:"",CLAUDE_MEM_WORKER_INGEST_TOKEN:"",CLAUDE_MEM_WORKER_INGEST_MAX_BYTES:"5242880",CLAUDE_MEM_HOOK_SPOOL_TRANSPORT:"auto",CLAUDE_MEM_ALLOWED_ORIGINS:"",CLAUDE_MEM_PUBLIC_URL:"",CLAUDE_MEM_API_TIMEOUT_MS:String(Es(wt.API_REQUEST)),CLAUDE_MEM_SESSION_INIT_TIMEOUT_MS:String(ds()),CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS:String(Cn()),CLAUDE_MEM_IDLE_EXIT_SEC:"0",CLAUDE_MEM_SKIP_TOOLS:"ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion",CLAUDE_MEM_SKIP_BASH_PATTERNS:"",CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT:"false",CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS:"false",CLAUDE_MEM_SKIP_SUBAGENT_CONTEXT:"false",CLAUDE_MEM_SKIP_AGENT_TYPES:"",CLAUDE_MEM_CAPTURE_ADVISOR_CALLS:"false",CLAUDE_MEM_DELIVERABLES_ENABLED:"true",CLAUDE_MEM_PROVIDER:"claude",CLAUDE_MEM_PROVIDER_BY_SOURCE:"",CLAUDE_MEM_OBSERVER_ENABLED:"true",CLAUDE_MEM_OBSERVER_ACCOUNT:"",CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:"true",CLAUDE_MEM_REPO_RECALL_PAUSED:"false",CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS:"false",CLAUDE_MEM_MEDIA_INFERENCE_ENABLED:"false",CLAUDE_MEM_CODEX_MODEL:"",CLAUDE_MEM_CODEX_PATH:"codex",CLAUDE_MEM_CODEX_REASONING_EFFORT:"low",CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_CODEX_FIELD_CONDENSE_BACKLOG:"0",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_SIZE:"8",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS:"32000",CLAUDE_MEM_CLAUDE_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_CLAUDE_AUTH_METHOD:"subscription",CLAUDE_MEM_GEMINI_API_KEY:"",CLAUDE_MEM_GEMINI_API_KEYS:"",CLAUDE_MEM_GEMINI_MODEL:"gemini-flash-latest",CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED:"true",CLAUDE_MEM_OPENROUTER_API_KEY:"",CLAUDE_MEM_OPENROUTER_API_KEYS:"",CLAUDE_MEM_OPENROUTER_MODEL:"nvidia/nemotron-3.5-super-vl:free",CLAUDE_MEM_OPENROUTER_BASE_URL:"",CLAUDE_MEM_OPENROUTER_TEMPERATURE:"",CLAUDE_MEM_OPENROUTER_SITE_URL:"",CLAUDE_MEM_OPENROUTER_APP_NAME:"claude-mem",CLAUDE_MEM_OPENROUTER_EXTRA_BODY:"",CLAUDE_MEM_OPENROUTER_REASONING_EFFORT:"",CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION:"false",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST:"false",CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING:"",CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY:"",CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_PROFILES:"",CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE:"",CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER:"claude",CLAUDE_MEM_QUOTA_FALLBACK_MODEL:"",CLAUDE_MEM_QUOTA_FALLBACK_AUTH_METHOD:"",CLAUDE_MEM_QUOTA_ALLOW_EXTRA_USAGE:"false",CLAUDE_MEM_QUOTA_THRESHOLD_FIVE_HOUR:"0.95",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_OPUS:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_SONNET:"0.92",CLAUDE_MEM_QUOTA_THRESHOLD_OVERAGE:"0.95",CLAUDE_MEM_DATA_DIR:(0,re.join)((0,lt.homedir)(),".claude-mem"),CLAUDE_MEM_LOG_LEVEL:"INFO",CLAUDE_CODE_PATH:"",CLAUDE_MEM_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_MODE:"code",CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS:"false",CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS:"false",CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES:"",CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_CONTEXT_FULL_COUNT:"0",CLAUDE_MEM_CONTEXT_FULL_FIELD:"narrative",CLAUDE_MEM_CONTEXT_SESSION_COUNT:"10",CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY:"true",CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE:"false",CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY:"true",CLAUDE_MEM_BRANCH_SCOPED_MEMORY:"true",CLAUDE_MEM_REINFORCE_ALPHA:"0",CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT:"true",CLAUDE_MEM_WELCOME_HINT_ENABLED:"true",CLAUDE_MEM_WORK_STATE_ENABLED:"true",CLAUDE_MEM_WORK_STATE_BATCH_ENABLED:"false",CLAUDE_MEM_COMPACTION_NOTE_ENABLED:"false",CLAUDE_MEM_ENRICH_ALL_TOOLS:"false",CLAUDE_MEM_AUTO_CLEAR_ENABLED:"false",CLAUDE_MEM_AUTO_CLEAR_PERCENT:"40",CLAUDE_MEM_ENDLESS_MODE_ENABLED:"false",CLAUDE_MEM_FILE_READ_GATE_ENABLED:"true",CLAUDE_MEM_PRE_TOOL_GUARD:"false",CLAUDE_MEM_PRE_TOOL_GUARD_TIMEOUT_MS:"300",CLAUDE_MEM_LINE_ANCHORS_ENABLED:"false",CLAUDE_MEM_PI_TOOL_HINT_ENABLED:"false",CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED:"false",CLAUDE_MEM_FOLDER_USE_LOCAL_MD:"false",CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED:"false",CLAUDE_MEM_TRANSCRIPTS_ENABLED:"true",CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH:(0,re.join)((0,lt.homedir)(),".claude-mem","transcript-watch.json"),CLAUDE_MEM_CODEX_TRANSCRIPT_INGESTION:"false",CLAUDE_MEM_CODEX_SUBAGENT_INGESTION:"false",CLAUDE_MEM_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS:"100000",CLAUDE_MEM_OBSERVER_THINKING:"disabled",CLAUDE_MEM_OBSERVER_EFFORT:"",CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW:"",CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS:"4096",CLAUDE_MEM_OBSERVE_BARE_PROMPTS:"false",CLAUDE_MEM_HOOK_FAIL_LOUD_THRESHOLD:"3",CLAUDE_MEM_REDACT_ENABLED:"true",CLAUDE_MEM_REDACT_DISABLED_BUILTINS:"",CLAUDE_MEM_REDACT_CUSTOM_PATTERNS:"[]",CLAUDE_MEM_REDACT_LOG_MATCHES:"false",CLAUDE_MEM_REDACT_GENERIC_ENABLED:"false",CLAUDE_MEM_EXCLUDED_PROJECTS:"",CLAUDE_MEM_PROJECT_ENVIRONMENTS:"[]",CLAUDE_MEM_FOLDER_MD_EXCLUDE:"[]",CLAUDE_MEM_FOLDER_MD_PROJECTS:"[]",CLAUDE_MEM_FOLDER_MD_SKELETON_DENYLIST:"[]",CLAUDE_MEM_SEMANTIC_INJECT:"false",CLAUDE_MEM_SEMANTIC_INJECT_LIMIT:"5",CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION:"0",CLAUDE_MEM_SEMANTIC_INJECT_FORMAT:"narrative",CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL:"",CLAUDE_MEM_SEMANTIC_INJECT_MIN_SCORE:"0",CLAUDE_MEM_SEARCH_RERANK_ENABLED:"false",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES:"",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_RULES_INJECT_MODE:"file",CLAUDE_MEM_TOP_OF_MIND:"true",CLAUDE_MEM_TOP_OF_MIND_LAYER3:"true",CLAUDE_MEM_RULES_STATIC_MAX_CHARS:"",CLAUDE_MEM_TIER_ROUTING_ENABLED:"true",CLAUDE_MEM_TIER_SIMPLE_MODEL:"haiku",CLAUDE_MEM_TIER_SUMMARY_MODEL:"",CLAUDE_MEM_TIER_FAST_MODEL:"haiku",CLAUDE_MEM_TIER_SMART_MODEL:"sonnet",CLAUDE_MEM_SERVER_VECTOR_SEARCH:"auto",CLAUDE_MEM_EMBEDDING_BACKFILL_THREADS:"",CLAUDE_MEM_EMBEDDING_PROCESS_NICE:"10",CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:"1",CLAUDE_MEM_EMBEDDING_MAX_THREADS:"",CLAUDE_MEM_WORKER_EMBEDDING_MODEL:"",CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS:"",CLAUDE_MEM_EMBEDDING_MODEL:"all-MiniLM-L6-v2",CLAUDE_MEM_SEARCH_RECENCY_DAYS:"90",CLAUDE_MEM_SEARCH_MAX_DISTANCE:"",CLAUDE_MEM_SEARCH_BY_MEANING:"true",CLAUDE_MEM_SEARCH_HYBRID_FUSION:"true",CLAUDE_MEM_CLOUD_SYNC_TOKEN:"",CLAUDE_MEM_CLOUD_SYNC_USER_ID:"",CLAUDE_MEM_CLOUD_SYNC_HUB_URL:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME:(0,lt.hostname)(),CLAUDE_MEM_CLOUD_SYNC_WS:"true",CLAUDE_MEM_CLOUD_SYNC_KEEP_PULLING:"false",CLAUDE_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE:"40",CLAUDE_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS:"90000",CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH:"",CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID:"",CLAUDE_MEM_TEAMBRAIN_URL:"",CLAUDE_MEM_TEAMBRAIN_TEAM_ID:"",CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE:"[]",CLAUDE_MEM_LLM_TIMEOUT_MS:String(As),CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS:String(As),CLAUDE_MEM_FIELD_CONDENSE_ENABLED:"true",CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED:"true",CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED:"true",CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED:"true",CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS:"",CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS:"",CLAUDE_MEM_LLM_STREAM_IDLE_TIMEOUT_MS:"90000",CLAUDE_MEM_WORKER_HEARTBEAT_STALE_MS:"120000",CLAUDE_MEM_LOCAL_API_TOKEN:"",CLAUDE_MEM_LOCAL_MIRROR_ENABLED:"false",CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED:"false",CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST:"",CLAUDE_MEM_PRO_TRIAL_EMAIL:"",CLAUDE_MEM_PRO_TRIAL_AT:"",CLAUDE_MEM_PRO_TRIAL_STATE:"",CLAUDE_MEM_PRO_TRIAL_ENDS_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_EMAIL:"",CLAUDE_MEM_ONLINE_SIGNUP_NOTE:"",CLAUDE_MEM_ONLINE_SIGNUP_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_SENT:"",CLAUDE_MEM_CLAUDE_AUTO_MEMORY_DISABLED:"",CLAUDE_MEM_PRO_PLAN:"",CLAUDE_MEM_PRO_FALLBACK_AT:"",CLAUDE_MEM_PRO_FALLBACK_MESSAGE:"",CLAUDE_MEM_PRO_FALLBACK_ACTION:"",CLAUDE_MEM_PRO_FALLBACK_URL:"",CLAUDE_MEM_PRO_MEMORY_KEY:"",CLAUDE_MEM_PRO_MEMORY_BASE_URL:"",CLAUDE_MEM_PRO_MEMORY_MODEL:"",CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH:"true",CLAUDE_MEM_WORK_VIEW_REFRESH_INTERVAL_MIN:"10",CLAUDE_MEM_WORK_VIEW_SHARED_STATE:"",CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER:"",CLAUDE_MEM_WORK_VIEW_COPY_MODEL:"",CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER:"",CLAUDE_MEM_DREX_API_KEY:"",CLAUDE_MEM_DREX_MODEL:"drex-latest",CLAUDE_MEM_DREX_BASE_URL:"",CLAUDE_MEM_DECISION_PROVIDER:"",CLAUDE_MEM_DECISION_API_KEY:"",CLAUDE_MEM_DECISION_MODEL:"",CLAUDE_MEM_DECISION_BASE_URL:"",CLAUDE_MEM_DECISION_TIMEOUT_MS:"5000",CLAUDE_MEM_SANITIZE_PAYLOADS:"true",CLAUDE_MEM_WRITE_TRIAGE_RULES:"false",CLAUDE_MEM_WRITE_TRIAGE_MODEL:"false",CLAUDE_MEM_WRITE_TRIAGE_THRESHOLD:"0.4",CLAUDE_MEM_MEMORY_SUPERSEDE:"false",CLAUDE_MEM_MEMORY_SUPERSEDE_THRESHOLD:"0.75",CLAUDE_MEM_MEMORY_SUPERSEDE_MAX_CANDIDATES:"5",CLAUDE_MEM_WORK_VIEW_AGENT:"",CLAUDE_MEM_WORK_VIEW_CLAUDE_MODEL:"",CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT:"",CLAUDE_MEM_WORK_VIEW_CODEX_MODEL:"",CLAUDE_MEM_WORK_VIEW_GEMINI_MODEL:"",CLAUDE_MEM_WORK_VIEW_OPENCODE_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_TIMEOUT_MS:String(Dn.timeoutMs),CLAUDE_MEM_WORK_VIEW_MAX_OUTPUT_TOKENS:String(Dn.maxOutputTokens),CLAUDE_MEM_WORK_VIEW_REVIEW_BATCH:"8",CLAUDE_MEM_CORPUS_AGENT:"",CLAUDE_MEM_API_AGENT_EXTRA_BODY:"",CLAUDE_MEM_WORK_VIEW_TEXT_LANGUAGE:"",CLAUDE_MEM_BACKUP_ENABLED:"false",CLAUDE_MEM_BACKUP_INTERVAL_HOURS:"24",CLAUDE_MEM_BACKUP_RETAIN_COUNT:"7",CLAUDE_MEM_TELEGRAM_ENABLED:"true",CLAUDE_MEM_TELEGRAM_BOT_TOKEN:"",CLAUDE_MEM_TELEGRAM_CHAT_ID:"",CLAUDE_MEM_TELEGRAM_WRAPUPS_ENABLED:"true",CLAUDE_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED:"false",CLAUDE_MEM_TELEGRAM_WRAPUP_ROUTES:"{}",CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:"security_alert,sensitive",CLAUDE_MEM_TELEGRAM_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_ENABLED:"false",CLAUDE_MEM_GROK_BOT_AWARENESS_AGENT_IDS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_URL:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_SECRET:"",CLAUDE_MEM_NOTION_ENABLED:"false",CLAUDE_MEM_NOTION_TOKEN:"",CLAUDE_MEM_NOTION_DATABASE_ID:"",CLAUDE_MEM_NOTION_AUTO_CREATE_PROPERTIES:"true",CLAUDE_MEM_HINDSIGHT_ENABLED:"false",CLAUDE_MEM_HINDSIGHT_URL:"http://localhost:8888",CLAUDE_MEM_HINDSIGHT_API_KEY:"",CLAUDE_MEM_HINDSIGHT_BANK_ID:"claude-mem",CLAUDE_MEM_GBRAIN_ENABLED:"false",CLAUDE_MEM_GBRAIN_BIN:"gbrain",CLAUDE_MEM_GBRAIN_SLUG_PREFIX:"claude-mem",CLAUDE_MEM_PERSONAL_AI_DIR:"",CLAUDE_MEM_GROK_BOT_INJECT_ENABLED:"true",CLAUDE_MEM_GROK_BOT_INJECT_AGENT_IDS:"*",CLAUDE_MEM_GROK_BOT_INJECT_TIER:"episode",CLAUDE_MEM_GROK_BOT_INJECT_WINDOW:"80",CLAUDE_MEM_GROK_BOT_INJECT_FALLBACK:"house",CLAUDE_MEM_GROK_BOT_INJECT_PLATFORM_SOURCE:"",CLAUDE_MEM_GROK_BOT_INJECT_PROJECTS_BY_AGENT:"",CLAUDE_MEM_GROK_BOT_INJECT_MAX_LINE_CHARS:"160",CLAUDE_MEM_GROK_BOT_INJECT_DEBOUNCE_MS:"1500",CLAUDE_MEM_GROK_BOT_INJECT_STANDING_LINE:"",CLAUDE_MEM_CCS_ALIGN_ENABLED:"true",CLAUDE_MEM_CCS_ALIGN_VIEWER_IDS:"ccs-align",CLAUDE_MEM_CCS_ALIGN_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_CCS_ALIGN_PATCH_SHADOWS:"false",CLAUDE_MEM_QUEUE_ENGINE:"sqlite",CLAUDE_MEM_REDIS_URL:"",CLAUDE_MEM_REDIS_HOST:"127.0.0.1",CLAUDE_MEM_REDIS_PORT:"6379",CLAUDE_MEM_REDIS_MODE:"external",CLAUDE_MEM_QUEUE_REDIS_PREFIX:`claude_mem_${process.env.CLAUDE_MEM_WORKER_PORT??String(xt())}`,CLAUDE_MEM_AUTH_MODE:"api-key",CLAUDE_MEM_RUNTIME:"worker",CLAUDE_MEM_SERVER_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(Pt())}`,CLAUDE_MEM_SERVER_API_KEY:"",CLAUDE_MEM_SERVER_PROJECT_ID:"",CLAUDE_MEM_SERVER_BETA_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(Pt())}`,CLAUDE_MEM_SERVER_BETA_API_KEY:"",CLAUDE_MEM_SERVER_BETA_PROJECT_ID:"",CLAUDE_MEM_DEDUP_ENABLED:"false",CLAUDE_MEM_DEDUP_COSINE_THRESHOLD:"0.80",CLAUDE_MEM_DEDUP_IDF_VETO_DF:"10",CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS:"2",CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS:"10",CLAUDE_MEM_DEDUP_MAX_SCAN:"2000",CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS:"50000",CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED:"false",CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED:"false",CLAUDE_MEM_TOOL_USES_RETENTION_DAYS:"0",CLAUDE_MEM_LOG_RETENTION_DAYS:"30",CLAUDE_MEM_WORKER_AUTOSTART:"true",CLAUDE_MEM_AUTO_UPDATE:"true",CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL:"",CLAUDE_MEM_PROJECT_NAME_SOURCE:"path",CLAUDE_MEM_WIRE_GATEWAY_PORT:String(37600+(process.getuid?.()??77)%100),CLAUDE_MEM_WIRE_GATEWAY_HOST:"127.0.0.1",CLAUDE_MEM_WIRE_GATEWAY_AUTOSTART:"true",CLAUDE_MEM_WIRE_GATEWAY_DRAIN_TIMEOUT_MS:"600000",CLAUDE_MEM_WIRE_GATEWAY_MAX_REQUEST_BYTES:"67108864",CLAUDE_MEM_WIRE_GATEWAY_RETENTION_DAYS:"7",CLAUDE_MEM_WIRE_GATEWAY_RECORDING:"",CLAUDE_MEM_WIRE_GATEWAY_OUTBOUND_REDACTION:"false",CLAUDE_MEM_WIRE_GATEWAY_FORWARD_SUBSCRIPTION_SIGNINS:"false",CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_MODE:"false",CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_ROW_FORMAT:"timeline",CLAUDE_MEM_WIRE_GATEWAY_MEMORY_INJECTION:"true",CLAUDE_MEM_WIRE_GATEWAY_DURABLE_HEADER:"true",CLAUDE_MEM_WIRE_GATEWAY_CONTEXT_TIMEOUT_MS:"1500",CLAUDE_MEM_WIRE_GATEWAY_MEMORY_SEARCH_TOOL:"false",CLAUDE_MEM_WIRE_GATEWAY_OTLP:"true",CLAUDE_MEM_WIRE_GATEWAY_MAGPIE_RECORDINGS_DIR:"",CLAUDE_MEM_WIRE_GATEWAY_SHARED:"false",CLAUDE_MEM_WIRE_GATEWAY_SHARED_HOST:"0.0.0.0",CLAUDE_MEM_WIRE_GATEWAY_SHARED_PORT:"",CLAUDE_MEM_WIRE_GATEWAY_ALLOW_IPS:""};static getAllDefaults(){return{...this.DEFAULTS}}static defaultsForSettingsPath(e){let n={...this.DEFAULTS},r=(0,re.dirname)(e),s=String(fs(process.env.CLAUDE_MEM_WORKER_PORT)??xt(r)),i=process.env.CLAUDE_MEM_SERVER_PORT??String(Pt(r));return n.CLAUDE_MEM_WORKER_PORT=s,n.CLAUDE_MEM_QUEUE_REDIS_PREFIX=`claude_mem_${s}`,n.CLAUDE_MEM_SERVER_URL=`http://127.0.0.1:${i}`,n.CLAUDE_MEM_SERVER_BETA_URL=`http://127.0.0.1:${i}`,n}static get(e){let n=process.env[e]??this.DEFAULTS[e];return e==="CLAUDE_MEM_WORKER_HOST"?this.normalizeLoopbackHost(n):e==="CLAUDE_MEM_DATA_DIR"?ce(n):n}static normalizeLoopbackHost(e){return e==="localhost"?"127.0.0.1":e}static finalizeSettings(e,n,r=console.warn){let s=n?this.applyEnvOverrides(e,r):e;s.CLAUDE_MEM_WORKER_HOST=this.normalizeLoopbackHost(s.CLAUDE_MEM_WORKER_HOST);let i=s.CLAUDE_MEM_DATA_DIR?.trim();return i&&s.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH===this.DEFAULTS.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH&&(s.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH=(0,re.join)(ce(i),"transcript-watch.json")),s}static getInt(e){let n=this.get(e);return parseInt(n,10)}static environmentOverride(e,n=console.warn){if(process.env[e]!==void 0)return process.env[e];if(e==="CLAUDE_MEM_EMBEDDING_PROCESS_NICE")return process.env.CLAUDE_MEM_CHROMA_PROCESS_NICE;if(e==="CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO")return process.env.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO;if(e==="CLAUDE_MEM_EMBEDDING_MAX_THREADS"){let s=process.env.CLAUDE_MEM_CHROMA_MAX_THREADS?.trim();return s&&s!=="0"?s:void 0}if(e!=="CLAUDE_MEM_SEARCH_BY_MEANING")return;if(process.env.CLAUDE_MEM_DISABLE_VECTOR_SEARCH?.trim().toLowerCase()==="true")return"false";if(process.env.CLAUDE_MEM_CHROMA_MODE?.trim().toLowerCase()==="remote")return Rs("env",n),"false";let r=process.env.CLAUDE_MEM_CHROMA_ENABLED;return r==="true"||r==="false"?r:void 0}static resetRemoteChromaWarningsForTest(){Mn.clear()}static applyEnvOverrides(e,n=console.warn){let r={...e};for(let s of Object.keys(this.DEFAULTS)){let i=this.environmentOverride(s,n);i!==void 0&&(r[s]=i)}return r}static loadFromFile(e,n=!0,r={}){let s=r.warn??console.warn,i=o=>this.finalizeSettings(o,n,s);try{let o=this.defaultsForSettingsPath(e);if(!(0,ne.existsSync)(e)){if(!r.readOnly)try{let l={...o};delete l.CLAUDE_MEM_SEARCH_BY_MEANING,ee(e,l,{mode:384});for(let A of hs)pe(e,A.markerTag);pe(e,$e),pe(e,Et),s("[SETTINGS] Created settings file with defaults:",e)}catch(l){s("[SETTINGS] Failed to create settings file, using in-memory defaults:",e,l instanceof Error?l.message:String(l))}return i(o)}let a=(0,ne.readFileSync)(e,"utf-8"),c=an(a),_=De(c),E=_!==c,d=mr(c),u=E&&Object.keys(d).some(l=>l!=="env");if(E&&!u&&!r.readOnly)try{ee(e,_,{mode:384}),s("[SETTINGS] Migrated settings file from nested to flat schema:",e)}catch(l){s("[SETTINGS] Failed to auto-migrate settings file:",e,l instanceof Error?l.message:String(l))}if(_.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES===Ia&&(_={..._,CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:this.DEFAULTS.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES},!r.readOnly))try{ee(e,u?{...d,env:_}:_,{mode:384}),s("[SETTINGS] Migrated Telegram trigger types off the legacy default:",e)}catch(l){s("[SETTINGS] Failed to migrate Telegram trigger types:",e,l instanceof Error?l.message:String(l))}let m=xa(_,e);if(m!==null){let l=String(_.CLAUDE_MEM_MODEL).trim();if(_={..._,CLAUDE_MEM_MODEL:m},!r.readOnly)try{ee(e,u?{...d,env:_}:_,{mode:384}),s(`[SETTINGS] Migrated Claude model off the pinned ${l} to ${m}:`,e)}catch(A){s("[SETTINGS] Failed to migrate the pinned Claude model:",e,A instanceof Error?A.message:String(A))}}if(Pa(_)){let l=String(_.CLAUDE_MEM_OPENROUTER_MODEL).trim();if(_={..._,CLAUDE_MEM_OPENROUTER_MODEL:this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL},!r.readOnly)try{ee(e,u?{...d,env:_}:_,{mode:384}),s(`[SETTINGS] Migrated OpenRouter model off the retired default ${l} to ${this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL}:`,e)}catch(A){s("[SETTINGS] Failed to migrate the retired OpenRouter model:",e,A instanceof Error?A.message:String(A))}}let f=Fa(_.CLAUDE_MEM_CLOUD_SYNC_HUB_URL);if(f!==null&&(_={..._,CLAUDE_MEM_CLOUD_SYNC_HUB_URL:f},!r.readOnly))try{ee(e,u?{...d,env:_}:_,{mode:384}),s("[SETTINGS] Migrated cloud sync hub URL to",f,"from a retired hub host:",e)}catch(l){s("[SETTINGS] Failed to migrate cloud sync hub URL:",e,l instanceof Error?l.message:String(l))}for(let l of hs){if((0,ne.existsSync)(ut(e,l.markerTag))||this.DEFAULTS[l.key]===l.legacy)continue;if(_[l.key]!==l.legacy){r.readOnly||pe(e,l.markerTag);continue}if(r.readOnly&&l.applyOnlyWhenSaved)continue;let A=_;if(_={..._,[l.key]:this.DEFAULTS[l.key]},!r.readOnly)try{ee(e,u?{...d,env:_}:_,{mode:384}),pe(e,l.markerTag),s(`[SETTINGS] Migrated ${l.key} off the old ${l.legacy}${l.unit} default to ${this.DEFAULTS[l.key]}${l.unit}:`,e)}catch(v){l.applyOnlyWhenSaved&&(_=A);let H=`${l.key}\0${e}`;Ft.has(H)||(Ft.add(H),s(l.applyOnlyWhenSaved?`[SETTINGS] Failed to migrate ${l.key}; keeping the saved ${l.legacy} (reported once per process):`:`[SETTINGS] Failed to migrate ${l.key}; using the new default in memory (reported once per process):`,e,v instanceof Error?v.message:String(v)))}}let S=dt(_.CLAUDE_MEM_DISABLE_VECTOR_SEARCH),g=dt(_.CLAUDE_MEM_CHROMA_MODE),L=typeof S=="string"&&S.trim().toLowerCase()==="true",C=typeof g=="string"&&g.trim().toLowerCase()==="remote",U=dt(_.CLAUDE_MEM_CHROMA_ENABLED)==="false",N=_.CLAUDE_MEM_SEARCH_BY_MEANING!==void 0;!N&&C&&Rs(e,s),_.CLAUDE_MEM_EMBEDDING_PROCESS_NICE===void 0&&_.CLAUDE_MEM_CHROMA_PROCESS_NICE!==void 0&&(_={..._,CLAUDE_MEM_EMBEDDING_PROCESS_NICE:_.CLAUDE_MEM_CHROMA_PROCESS_NICE}),_.CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO===void 0&&_.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO!==void 0&&(_={..._,CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:_.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO});let T=dt(_.CLAUDE_MEM_CHROMA_MAX_THREADS),k=typeof T=="number"&&Number.isFinite(T)?String(T):typeof T=="string"?T.trim():"";if(_.CLAUDE_MEM_EMBEDDING_MAX_THREADS===void 0&&k&&k!=="0"&&(_={..._,CLAUDE_MEM_EMBEDDING_MAX_THREADS:k}),!N&&(L||C)){if(_={..._,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!r.readOnly&&!(0,ne.existsSync)(ut(e,$e)))try{ee(e,u?{...d,env:_}:_,{mode:384}),pe(e,$e)}catch(l){s("[SETTINGS] Failed to save the keyword-only search setting:",e,l instanceof Error?l.message:String(l))}}else if(!(0,ne.existsSync)(ut(e,$e)))if(!N&&U){if(_={..._,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!r.readOnly)try{ee(e,u?{...d,env:_}:_,{mode:384}),pe(e,$e)}catch(l){s("[SETTINGS] Failed to save the keyword-only search setting:",e,l instanceof Error?l.message:String(l))}}else r.readOnly||pe(e,$e);if(!(0,ne.existsSync)(ut(e,Et))){let l=_.CLAUDE_MEM_SEARCH_MAX_DISTANCE;if(typeof l=="number"||typeof l=="string"&&l.trim()!==""){if(_={..._,CLAUDE_MEM_SEARCH_MAX_DISTANCE:o.CLAUDE_MEM_SEARCH_MAX_DISTANCE},!r.readOnly)try{ee(e,u?{...d,env:_}:_,{mode:384}),pe(e,Et),s("[SETTINGS] Reset the Chroma CLAUDE_MEM_SEARCH_MAX_DISTANCE cutoff. Set it again using cosine distance:",e)}catch(v){let H=`${Et}\0${e}`;Ft.has(H)||(Ft.add(H),s("[SETTINGS] Could not save the cosine-distance migration. The old Chroma cutoff is disabled in memory:",e,v instanceof Error?v.message:String(v)))}}else r.readOnly||pe(e,Et)}let D={...o};for(let l of Object.keys(o))_[l]!==void 0&&(D[l]=va(l,dt(_[l])));return i(D)}catch(o){s("[SETTINGS] Failed to load settings, using defaults:",e,o instanceof Error?o.message:String(o));let a=this.defaultsForSettingsPath(e);return i(a)}}};var We=String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`,de=`(?=${We}{8})${We}*[A-Za-z]${We}*`,K=String.raw`(?:\\{0,3}["'])?`,$=String.raw`\s{0,8}`;function yn(t){return new RegExp(`${t}${de}`,"gi")}function ye(t){let e=t.replace(/\\.|[a-z]/g,n=>n.length===1?`[${n}${n.toUpperCase()}]`:n);return String.raw`(?:^|\/\/|@|[^\w.\/@%-])${e}`}function Ht(t){return`(?<=${t}${K}${$}[=:]${$}${K})`}function Os(t){return`(?<=${t}${K}(?:${$}[=:,]${$}|(?:[ \\t]|\\\\{1,3}t){1,8})${K})`}var $t=String.raw`(?:token|secret|api_key)`,Be=String.raw`\\{0,3}["']`,Un=String.raw`(?<!\\)"`,Fs=String.raw`(?:^|[\s?&]|\\[nrt]|${Un})`,$a=String.raw`(?:^|\n|\\n|${Un})[ \t]{0,8}(?:-[ \t]{1,8})?`,Ha=String.raw`(?:${Be})?[ \t]{0,8}(?:$|\r?\n|\\{1,3}[rn]|#|${Un})`,Wa=new RegExp([`${Ht(String.raw`\b\w*_(?:${$t}|apikey)`)}${de}`,`(?<=${Be}${$t}${Be}${$}:${$}${Be})${de}`,`${Ht(String.raw`\bxi?-api-key`)}${de}`,`(?<=${Fs}${$t}=${K})${de}(?!\\(|${We})`,String.raw`(?<=--(?:[a-z0-9]+[-_])*(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${K})${de}`,`(?<=${$a}${$t}:[ \\t]{1,8}${K})${de}(?=${Ha})`].join("|"),"gi"),bs=String.raw`(?<![A-Za-z0-9_])(?:[A-Za-z][A-Za-z0-9]{0,40}(?:Token|Secret|A(?:pi|PI)Key)|api[Kk]ey)`,Ba=new RegExp([`(?<=${bs}${K}${$}[=:]${$}${Be})${de}(?=${Be})`,`(?<=${Fs}${bs}=${K})${de}(?!\\(|${We})`].join("|"),"g"),Ga=String.raw`(?:(?<=\\[nrt])|\b)`;function $s(t){let e=t.regex.source.replace(/(^|\||\(\?:|\(\?<=)\\b/g,`$1${Ga}`);return{...t,regex:new RegExp(e,t.regex.flags)}}var wn=String.raw`[^\\\n\r"'\`<]`,vn=String.raw`[^\s=:;,/"'\`\\<>(){}]`,ja=String.raw`(?:${vn}*;[ \t]?)*${vn}+(?::${vn}+)?=`,Xa=String.raw`${wn}{0,200}?(?<![\w%+/-])(?=[\w%+/-]*\d)[\w%+/-]{12}`,Ka=String.raw`(?<=cookie=${K})[\w%/.~|-]{4,}[ \t]*(?:$|[\\\n\r"'\`])`,Oe=String.raw`(?:\s|\\{1,3}[nrt])`,Wt="-[A-Zac-z]{0,8}b",Ya=String.raw`(?:\\{1,2}|[\^\`])(?:\r?\n|(?:\\r)?\\n)`,kn=String.raw`(?:[ \t]|\\{1,3}t|${Ya})`,Va=String.raw`(?:(?<=[\\/].{4})(?:\.[Ee][Xx][Ee])?\\{0,3}["'](?=${Oe}))?`,qa=String.raw`(?:(?<![\\^])[;|&]|(?<![\\^\`](?:\\r|\r)?)(?:\\n|\n))`,Hs=String.raw`(?<=\\)'(?!${Oe})`,Is=String.raw`(?:(?<!\\)'|(?<=\\)'(?=${Oe}))`,Bt=`(?!${Oe}${Wt})`,Ls=String.raw`(?<=\\\\)'(?=${Oe}(?:[-\\$'"]|https?:|[^\s'"\\]+${Oe}-))`,za=String.raw`\$'(?:${Bt}(?:[^']|(?<=\\)(?!${Ls})'))*(?:(?<!\\)'|${Ls})`,Ja=String.raw`(?:${za}|(?<!\$)${Is}(?:${Bt}(?:[^']|${Hs}))*${Is}|"(?:${Bt}[^"])*")`,Cs=String.raw`(?:${Bt}(?!${qa})(?:[^'"]|${Hs}|${Ja}))*`,Za=String.raw`\b[Cc][Uu][Rr][Ll]\b${Va}${Cs}(?:${Oe}(?=${Wt})${Cs}){0,2}${Oe}${Wt}${kn}{0,8}`,Ws=String.raw`--cookie(?:=|${kn}{1,8})`,Ds=`(?:${Za}|${Ws})`,Qa=String.raw`(?:[^\\\s"'\`<;&|]|(?<=\^)[;&|]|(?:;+[^\s=;&|"'\\<]+)+=)`,ec=new RegExp([String.raw`(?<=["'])(?=[^\s=;"'\\<]+=)(?<=${Ds}[$^]?\\{0,3}["'])${wn}{4,}`,String.raw`(?<=${Wt}${kn}{0,8}|${Ws})(?=[^\s=;"'\\<$^])(?<=${Ds})(?=[^\s=;"'\\<$^]+=)${Qa}{4,}`].join("|"),"g"),tc=/cookie/i,nc=/curl|--cookie/i,rc=/aws_secret_access_key|secretaccesskey/i,sc=/aws_session_token|sessiontoken/i,oc=/accountkey|sharedaccesskey/i,ic=/gh[oprsu]_|github_pat_/,ac=/gl(?:pat|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat|oas)-/,cc=/st\.[0-9a-f]{8}-[0-9a-f]{4}-/,_c=/hooks\.slack\.com/i,dc=/discord(?:app)?\.com/i,Ec=/passw|_pwd/i,uc=/token|secret|api[_-]?key/i,Ms=/authorization/i,lc=/bearer/i,pc=/basic/i,mc=/re_[1-9A-HJ-NP-Za-km-z]{8}_/,Bs={cookie_header:t=>tc.test(t),curl_cookie:t=>nc.test(t),url_credentials:t=>t.includes("://")&&t.includes("@"),aws_access_key:t=>t.includes("AKIA")||t.includes("ASIA"),aws_secret_key:t=>rc.test(t),aws_bedrock_key:t=>t.includes("ABSK")||t.includes("bedrock-api-key-"),posthog_key:t=>t.includes("phx_"),aws_session_token:t=>sc.test(t),azure_connection_key:t=>oc.test(t),azure_sas_signature:t=>t.includes("sig="),readme_key:t=>t.includes("rdme_"),azure_client_secret:t=>t.includes("Q~"),github_pat:t=>t.includes("_")&&ic.test(t),openai_key:t=>t.includes("sk-"),resend_key:t=>mc.test(t),anthropic_key:t=>t.includes("sk-ant-"),slack_token:t=>t.includes("xox")||t.includes("xapp-"),sourcegraph_token:t=>t.includes("sgp_")||t.includes("slk_"),telegram_bot_token:t=>t.includes(":A"),jwt:t=>t.includes("eyJ"),langsmith_key:t=>t.includes("lsv2_"),private_key_pem:t=>t.includes("PRIVATE KEY"),stripe_key:t=>t.includes("_live_")||t.includes("_test_")||t.includes("whsec_"),shippo_token:t=>t.includes("shippo_"),square_token:t=>t.includes("EAAA")||t.includes("sq0"),google_api_key:t=>t.includes("AIza")||t.includes("AQ.Ab"),pinecone_key:t=>t.includes("pcsk_"),google_oauth_token:t=>t.includes("ya29."),google_oauth_secret:t=>t.includes("GOCSPX-"),duffel_token:t=>t.includes("duffel_"),mapbox_token:t=>t.includes("sk.eyJ")||t.includes("tk.eyJ"),mailgun_key:t=>t.includes("key-"),gitlab_token:t=>ac.test(t),huggingface_token:t=>t.includes("hf_"),apify_token:t=>t.includes("apify_api_"),replicate_token:t=>t.includes("r8_"),planetscale_token:t=>t.includes("pscale_"),contentful_token:t=>t.includes("CFPAT-"),npm_token:t=>t.includes("npm_"),npmrc_auth_token:t=>t.includes(":_authToken"),docker_pat:t=>t.includes("dckr_"),npmrc_password:t=>t.includes("_password")||t.includes("_auth"),onepassword_token:t=>t.includes("ops_eyJ")||t.includes("A3-"),linear_key:t=>t.includes("lin_api_"),notion_token:t=>t.includes("ntn_")||t.includes("secret_"),buildkite_token:t=>t.includes("bkua_"),sendgrid_key:t=>t.includes("SG."),docker_config_auth:t=>t.includes("auth"),brevo_key:t=>t.includes("sib-"),age_secret_key:t=>t.includes("AGE-SECRET-KEY-1"),digitalocean_token:t=>t.includes("_v1_"),shopify_token:t=>t.includes("shp")&&t.includes("_"),circleci_token:t=>t.includes("CCIPAT_"),pypi_token:t=>t.includes("pypi-AgE"),rubygems_key:t=>t.includes("rubygems_"),crates_io_token:t=>t.includes("cio"),nuget_key:t=>t.includes("oy2"),frameio_token:t=>t.includes("fio-u-"),databricks_token:t=>t.includes("dapi"),openshift_token:t=>t.includes("sha256~"),clojars_token:t=>t.includes("CLOJARS_"),vault_token:t=>t.includes("hvs.")||t.includes("hvb."),private_key_base64:t=>t.includes("LS0tLS1CRUdJTi"),terraform_cloud_token:t=>t.includes(".atlasv1."),nvidia_nim_key:t=>t.includes("nvapi-"),runcrate_key:t=>t.includes("rc_live_"),infracost_key:t=>t.includes("ico-"),cloudflare_token:t=>t.includes("cfk_")||t.includes("cfut_")||t.includes("cfat_"),netlify_token:t=>t.includes("nfp_")||t.includes("nfc_")||t.includes("nfo_"),vercel_token:t=>t.includes("vc")&&t.includes("_"),tailscale_key:t=>t.includes("tskey-"),fly_token:t=>t.includes("fo1_")||t.includes("fm1")||t.includes("fm2_"),groq_key:t=>t.includes("gsk_"),xai_key:t=>t.includes("xai-"),perplexity_key:t=>t.includes("pplx-"),together_key:t=>t.includes("tgp_v1_"),jina_key:t=>t.includes("jina_"),cursor_key:t=>t.includes("key_"),voyage_key:t=>t.includes("pa-"),wandb_key:t=>t.includes("wandb_v1_"),neon_api_key:t=>t.includes("napi_"),supabase_token:t=>t.includes("sbp_")||t.includes("sb_secret_"),sentry_token:t=>t.includes("sntry"),grafana_token:t=>t.includes("glsa_")||t.includes("glc_"),postman_key:t=>t.includes("PMAK-"),sonar_token:t=>t.includes("sqa_")||t.includes("sqp_")||t.includes("squ_")||t.includes("sqco_"),new_relic_key:t=>t.includes("NRAK-"),dynatrace_token:t=>t.includes("dt0"),harness_token:t=>t.includes("pat."),easypost_key:t=>t.includes("EZAK")||t.includes("EZTK"),flutterwave_key:t=>t.includes("FLWSECK"),figma_token:t=>t.includes("figd_"),scalingo_token:t=>t.includes("tk-us-"),airtable_token:t=>t.includes("pat"),pulumi_token:t=>t.includes("pul-"),infisical_token:t=>cc.test(t),doppler_token:t=>t.includes("dp."),heroku_key:t=>t.includes("HRKU-AA"),prefect_key:t=>t.includes("pnu_"),atlassian_token:t=>t.includes("ATATT3"),bitbucket_token:t=>t.includes("ATCTT3")||t.includes("ATBB"),elevenlabs_key:t=>t.includes("sk_"),fireworks_key:t=>t.includes("fw_"),tavily_key:t=>t.includes("tvly-"),firecrawl_key:t=>t.includes("fc-"),hubspot_token:t=>t.includes("pat-"),vercel_blob_token:t=>t.includes("vercel_blob_rw_"),dropbox_token:t=>t.includes("sl."),typeform_token:t=>t.includes("tfp_"),jfrog_token:t=>t.includes("AKCp")||t.includes("cmVmdGtu"),mailchimp_key:t=>t.includes("-us"),slack_webhook:t=>_c.test(t),chat_webhook:t=>/hooks\.zapier\.com|feishu\.cn|larksuite\.com|chat\.googleapis\.com|oapi\.dingtalk\.com|qyapi\.weixin\.qq\.com/i.test(t),discord_webhook:t=>dc.test(t),claude_mem_key:t=>t.includes("cmem_")||t.includes("cm_pro_"),generic_password:t=>Ec.test(t),generic_token:t=>uc.test(t),bearer_token:t=>Ms.test(t)&&lc.test(t),basic_auth:t=>Ms.test(t)&&pc.test(t)},Gs=[{name:"cookie_header",regex:new RegExp(`(?<=(?:\\b(?:set-)?cookie)${K}${$}[=:]${$}(?:\\[${$})?${K})(?![ \\t])(?=${ja}|${Xa}|${Ka})${wn}{4,}`,"gi")},{name:"curl_cookie",regex:ec},{name:"url_credentials",regex:/(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'"<>]*:)(?![${<])(?:[^\s\/@'"<>]+(?:@[^\s\/@?#\\'"<>]*)*|(?:@[^\s\/@?#\\'"<>]*)+)(?=@)/gi},{name:"aws_access_key",regex:/(?:AKIA|ASIA)[0-9A-Z]{16}/g},{name:"aws_secret_key",regex:new RegExp(`${Os(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=_-]|[.][A-Za-z0-9])`,"gi")},{name:"aws_bedrock_key",regex:/\b(?:ABSK[A-Za-z0-9+\/]{109,269}={0,2}|bedrock-api-key-YmVkcm9jay5hbWF6b25hd3MuY29t[A-Za-z0-9+\/=_-]*)(?![\w+\/=-])/g},{name:"posthog_key",regex:/\bphx_[A-Za-z0-9_]{43,48}(?!\w)/g},{name:"aws_session_token",regex:new RegExp(`${Os(String.raw`\b(?:aws_session_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}(?![A-Za-z0-9/+=_-]|[.][A-Za-z0-9])`,"gi")},{name:"azure_connection_key",regex:new RegExp(`${Ht(String.raw`\b(?:AccountKey|SharedAccessKey)`)}(?:[A-Za-z0-9+/]{86}==|[A-Za-z0-9+/]{43}=)(?![A-Za-z0-9+/=])`,"gi")},{name:"azure_sas_signature",regex:/(?<=(?:[?&;]|\\{1,3}u0026|[ \"']|^)sig=)(?:[A-Za-z0-9+\/]|%2[BbFf]){43}(?:=|%3[Dd])|(?<=(?:[?&]|\\{1,3}u0026|&amp;)sv=1\.0(?:&|\\{1,3}u0026|&amp;)sig=)[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"readme_key",regex:/\brdme_[a-z0-9]{70}(?!\w)/g},{name:"azure_client_secret",regex:/(?:(?<=\\[nrt])|(?<![\w~.-]))[A-Za-z0-9_~.]{3}\dQ~[A-Za-z0-9_~.-]{31,34}(?![\w~.-])/g},{name:"github_pat",regex:/\bgh[oprsu]_[A-Za-z0-9]{36,255}\b|\bghs_[A-Za-z0-9._-]{35,}[A-Za-z0-9_-]|\bgithub_pat_[A-Za-z0-9_]{82}\b/g},{name:"openai_key",regex:/\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"resend_key",regex:/\bre_[1-9A-HJ-NP-Za-km-z]{8}_[1-9A-HJ-NP-Za-km-z]{24}(?!\w)/g},{name:"anthropic_key",regex:/\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"slack_token",regex:/\b(?:xox[abceprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)|\bxoxd-[A-Za-z0-9%+\/=_-]{10,}/g},{name:"sourcegraph_token",regex:/\b(?:sgp_(?:[a-fA-F0-9]{16}|local)_[a-fA-F0-9]{40}|sgp_[a-fA-F0-9]{40}|slk_[a-f0-9]{64})(?!\w)/g},{name:"telegram_bot_token",regex:/(?<=\b|\bbot)[0-9]{6,16}:A[A-Za-z0-9_-]{34}(?![\w-])/g},{name:"jwt",regex:/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g},{name:"langsmith_key",regex:/\blsv2_(?:pt|sk)_[a-f0-9]{32}_[a-f0-9]{10}(?!\w)/g},{name:"private_key_pem",regex:/-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----(?:(?:(?!-----BEGIN )[\s\S])*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----|(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z-]+: [^\r\n\\]*)*(?:(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{60,}={0,2}(?=[\s"'\\]|$))+(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{16,}={0,2}(?=(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n){0,4}(?:\\{0,3}["']|$)))?|(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{16,}={0,2}(?=(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n){0,4}(?:\\{0,3}["']|$))))/g},{name:"stripe_key",regex:/\b(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}|whsec_[A-Za-z0-9]{32,})\b/g},{name:"shippo_token",regex:/\bshippo_(?:live|test)_[a-fA-F0-9]{40}(?!\w)/g},{name:"square_token",regex:/(?<![+/])\bEAAA[A-Za-z0-9_-]{60}(?![\w+/=-])|\bsq0(?:atp-[A-Za-z0-9_-]{22}|cs[bp]-[A-Za-z0-9_-]{43})(?![\w-])/g},{name:"google_api_key",regex:/\b(?:AIza[0-9A-Za-z_-]{35}|AQ\.Ab[0-9A-Za-z_-]{40,})(?!\w)/g},{name:"pinecone_key",regex:/\bpcsk_[A-Za-z0-9]{5,6}_[A-Za-z0-9]{63}(?!\w)/g},{name:"google_oauth_token",regex:/\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?!\w)/g},{name:"google_oauth_secret",regex:/\bGOCSPX-[A-Za-z0-9_-]{28}(?![\w-])/g},{name:"duffel_token",regex:/\bduffel_(?:test|live)_[A-Za-z0-9_=-]{43}(?![\w=-])/g},{name:"mapbox_token",regex:/\b(?:sk|tk)\.eyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{20,}(?![\w.-])/g},{name:"mailgun_key",regex:/\bkey-[0-9a-f]{32}(?![\w-])/g},{name:"gitlab_token",regex:/\bgl(?:pat|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat|oas)-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*(?!\w)/g},{name:"huggingface_token",regex:/\bhf_[A-Za-z0-9]{30,}\b/g},{name:"apify_token",regex:/\bapify_api_[A-Za-z0-9]{36}(?!\w)/g},{name:"replicate_token",regex:/\br8_[A-Za-z0-9_-]{37}(?![\w-])/g},{name:"planetscale_token",regex:/(?<=\b|-p)pscale_(?:tkn|oauth|pw)_[A-Za-z0-9_.=-]{32,}(?!\w)/g},{name:"contentful_token",regex:/\bCFPAT-[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"npm_token",regex:/\bnpm_[A-Za-z0-9]{36}\b/g},{name:"npmrc_auth_token",regex:/(?<=:_authToken\s{0,8}=\s{0,8}(?:\\{0,3}[\"'])?)[A-Za-z0-9_.+\/=-]{16,}/g},{name:"docker_pat",regex:/\bdckr_[po]at_[A-Za-z0-9_-]{27,}(?!\w)/g},{name:"npmrc_password",regex:/(?<=(?:^|\\[nr]|\/:)_(?:password|auth)\s{0,8}=\s{0,8}(?:\\{0,3}["\'])?)(?=[A-Za-z0-9+\/]*[0-9=]|[A-Za-z+\/]{24})[A-Za-z0-9+\/]{8,}={0,2}(?=\s*(?:\\|["\']|$))/gm},{name:"onepassword_token",regex:/\bops_eyJ[A-Za-z0-9+/]{250,}={0,3}(?![\w+/=])|\bA3-[A-Z0-9]{6}-(?:[A-Z0-9]{11}|[A-Z0-9]{6}-[A-Z0-9]{5})-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}(?![\w-])/g},{name:"linear_key",regex:/\blin_api_[A-Za-z0-9]{40}(?!\w)/g},{name:"notion_token",regex:/\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g},{name:"buildkite_token",regex:/\bbkua_[a-z0-9]{40}(?!\w)/g},{name:"brevo_key",regex:/\bx(?:key|smtp)sib-[a-f0-9]{64}-[A-Za-z0-9]{16}(?!\w)/g},{name:"age_secret_key",regex:/\bAGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}(?![\w-])/g},{name:"sendgrid_key",regex:/\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"docker_config_auth",regex:/(?<=\\{0,3}"auth\\{0,3}"\s{0,8}:\s{0,8}\\{0,3}")(?=[A-Za-z0-9+\/]*[0-9=]|[A-Za-z+\/]{24})[A-Za-z0-9+\/]{12,}={0,2}(?=\\{0,3}")/g},{name:"digitalocean_token",regex:/\bdo[opr]_v1_[a-f0-9]{64}\b/g},{name:"shopify_token",regex:/\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/g},{name:"circleci_token",regex:/\bCCIPAT_[A-Za-z0-9]{22}_[a-fA-F0-9]{40}(?!\w)/g},{name:"pypi_token",regex:/\bpypi-AgE[A-Za-z0-9_-]{50,}(?!\w)/g},{name:"rubygems_key",regex:/\brubygems_[a-f0-9]{48}(?!\w)/g},{name:"crates_io_token",regex:/\bcio(?=[A-Za-z]{0,31}\d)[A-Za-z0-9]{32}(?!\w)/g},{name:"nuget_key",regex:/\boy2[a-z0-9]{43}(?!\w)/g},{name:"frameio_token",regex:/\bfio-u-[A-Za-z0-9_=-]{64}(?![\w=-])/g},{name:"databricks_token",regex:/\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g},{name:"openshift_token",regex:/\bsha256~[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"clojars_token",regex:/\bCLOJARS_[A-Za-z0-9]{60}(?!\w)/g},{name:"vault_token",regex:/\b(?:hvs\.[\w-]{90,120}|hvb\.[\w-]{138,300})(?![\w-])/g},{name:"private_key_base64",regex:/\bLS0tLS1CRUdJTi(?:BQUklWQVRFIEtF|BSU0EgUFJJVkFURSBL|BFQyBQUklWQVRFIEtF|BPUEVOU1NIIFBSSVZBVEUgS0VZ|BFTkNSWVBURUQgUFJJVkFURSBL)[A-Za-z0-9+\/]{40,}={0,2}/g},{name:"terraform_cloud_token",regex:/\b[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9]{67}(?!\w)/g},{name:"nvidia_nim_key",regex:/\bnvapi-[A-Za-z0-9_-]{32,}(?!\w)/g},{name:"runcrate_key",regex:/\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g},{name:"infracost_key",regex:/\bico-[A-Za-z0-9]{32}(?![\w-])/g},{name:"cloudflare_token",regex:/\bcf(?:k|ut|at)_[A-Za-z0-9_-]{40,}(?!\w)/g},{name:"netlify_token",regex:/\bnf[cop]_(?=[A-Za-z_]{0,35}\d)[A-Za-z0-9_]{36}(?!\w)/g},{name:"vercel_token",regex:/\bvc[ipark]_[A-Za-z0-9]{24,}(?!\w)/g},{name:"tailscale_key",regex:/\btskey-[a-z]+-[A-Za-z0-9]{6,}-[A-Za-z0-9]{16,}(?!\w)/g},{name:"fly_token",regex:/\b(?:fo1_[A-Za-z0-9_-]{43}|fm(?:1[ar]|2)_[A-Za-z0-9+\/]{100,}={0,3})(?![A-Za-z0-9+\/=_-])/g},{name:"groq_key",regex:/\bgsk_[A-Za-z0-9]{52}(?!\w)/g},{name:"xai_key",regex:/\bxai-[A-Za-z0-9_]{80}(?!\w)/g},{name:"perplexity_key",regex:/\bpplx-[A-Za-z0-9]{48}(?!\w)/g},{name:"together_key",regex:/\btgp_v1_[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"jina_key",regex:/\bjina_[A-Za-z0-9]{60}(?!\w)/g},{name:"cursor_key",regex:/\bkey_[0-9a-f]{64}(?!\w)/g},{name:"voyage_key",regex:/\bpa-(?=[A-Za-z_-]{0,42}\d)(?=[a-z0-9_-]{0,42}[A-Z])[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"wandb_key",regex:/\bwandb_v1_[A-Za-z0-9_]{40,200}(?!\w)/g},{name:"neon_api_key",regex:/\bnapi_[A-Za-z0-9]{64}(?!\w)/g},{name:"supabase_token",regex:/\b(?:sbp_[a-f0-9]{40}|sb_secret_[A-Za-z0-9_-]{20,})(?!\w)/g},{name:"sentry_token",regex:/\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+\/]{20,}={0,2}_[A-Za-z0-9+\/]{43}(?![\w+\/]))/g},{name:"grafana_token",regex:/\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+\/]{32,400}={0,2}(?![\w+\/=]))/g},{name:"postman_key",regex:/\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g},{name:"sonar_token",regex:/\b(?:sq[apu]_[0-9a-f]{40}|sqco_[A-Za-z0-9]{59})(?!\w)/g},{name:"new_relic_key",regex:/\bNRAK-[A-Za-z0-9]{27}(?!\w)/g},{name:"dynatrace_token",regex:/\bdt0[a-z]\d{2}\.[A-Z0-9]{24}\.[A-Z0-9]{64}(?!\w)/g},{name:"harness_token",regex:/\bpat\.[A-Za-z0-9_-]{22}\.[0-9a-f]{24}\.[A-Za-z0-9]{20}(?!\w)/g},{name:"easypost_key",regex:/\bEZ[AT]K[A-Za-z0-9]{54}(?!\w)/g},{name:"flutterwave_key",regex:/\bFLWSECK(?:_TEST)?-[0-9a-z]{32}-X(?!\w)/g},{name:"figma_token",regex:/\bfigd_[A-Za-z0-9_-]{40,}(?!\w)/g},{name:"scalingo_token",regex:/\btk-us-[\w-]{48}(?![\w-])/g},{name:"airtable_token",regex:/\bpat[A-Za-z0-9]{14}\.[a-f0-9]{64}(?!\w)/g},{name:"pulumi_token",regex:/\bpul-[a-f0-9]{40}(?!\w)/g},{name:"infisical_token",regex:/\bst\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[0-9a-f]{32}(?:\.[0-9a-f]{32})?(?!\w|\.\w)/g},{name:"doppler_token",regex:/\bdp\.(?:(?:pt|ct|sa|said|scim|audit)\.|st\.(?:[a-z0-9_-]{2,35}\.)?)[A-Za-z0-9]{40,44}(?!\w)/g},{name:"heroku_key",regex:/\bHRKU-AA[0-9A-Za-z_-]{58}(?![\w-])/g},{name:"prefect_key",regex:/\bpnu_[A-Za-z0-9]{36}(?!\w)/g},{name:"atlassian_token",regex:/\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g},{name:"bitbucket_token",regex:/\b(?:ATCTT3[A-Za-z0-9_=-]{100,}|ATBB[A-Za-z0-9]{32})(?![\w=-])/g},{name:"elevenlabs_key",regex:/\bsk_[a-f0-9]{48}(?!\w)/g},{name:"fireworks_key",regex:/\bfw_[A-Za-z0-9]{20,40}(?!\w)/g},{name:"tavily_key",regex:/\btvly-[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"firecrawl_key",regex:/\bfc-[a-f0-9]{32}(?![\w-])/g},{name:"hubspot_token",regex:/\bpat-(?:na|eu|ap)[0-9]-[A-Za-z0-9]{8}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{12}(?![\w-])/g},{name:"vercel_blob_token",regex:/\bvercel_blob_rw_[A-Za-z0-9]+_[A-Za-z0-9]{20,}(?!\w)/g},{name:"dropbox_token",regex:/\bsl\.(?:u\.)?[A-Za-z0-9_-]{130,}(?!\w)/g},{name:"typeform_token",regex:/\btfp_[A-Za-z0-9_]{40,59}(?!\w)/g},{name:"jfrog_token",regex:/\b(?:AKCp[A-Za-z0-9]{69}|cmVmdGtu[A-Za-z0-9]{56})(?!\w)/g},{name:"mailchimp_key",regex:/\b[0-9a-f]{32}-us[0-9]{1,2}(?![\w-])/g},{name:"slack_webhook",regex:new RegExp(String.raw`(?<=${ye(String.raw`hooks\.slack\.com`)}\/(?:services|workflows|triggers)\/T[A-Z0-9]+\/[A-Z0-9]+\/(?:[0-9]+\/)?)[A-Za-z0-9]{20,}(?!\w)`,"g")},{name:"chat_webhook",regex:new RegExp(String.raw`(?<=${ye(String.raw`hooks\.zapier\.com`)}\/hooks\/catch\/[0-9]+\/|${ye(String.raw`open\.(?:feishu\.cn|larksuite\.com)`)}\/open-apis\/bot\/(?:v2\/)?hook\/|${ye(String.raw`chat\.googleapis\.com`)}\/v1\/spaces\/[\w-]+\/messages\?(?:key=[^&\\]{1,80}(?:&|\\{1,3}u0026))?token=|${ye(String.raw`oapi\.dingtalk\.com`)}\/robot\/send\?access_token=|${ye(String.raw`qyapi\.weixin\.qq\.com`)}\/cgi-bin\/webhook\/send\?key=)[A-Za-z0-9_-]{5,}(?:%3[Dd])*`,"g")},{name:"discord_webhook",regex:new RegExp(String.raw`(?<=${ye(String.raw`(?:(?:ptb|canary)\.)?discord(?:app)?\.com`)}\/api\/(?:v\d+\/)?webhooks\/[0-9]{17,20}\/)[A-Za-z0-9_-]{60,}(?![\w-])`,"g")},{name:"claude_mem_key",regex:/\bcmem_[A-Za-z0-9_-]{32,}|\bcm_pro_[A-Za-z0-9_-]{8,}/g}].map($s),Tc=[{name:"generic_password",regex:yn(Ht(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`))},{name:"generic_token",regex:Wa},{name:"generic_token",regex:Ba},{name:"bearer_token",regex:yn(`(?<=\\bAuthorization${K}${$}:${$}${K}Bearer${$})`)},{name:"basic_auth",regex:yn(`(?<=\\bAuthorization${K}${$}:${$}${K}Basic${$})`)}].map($s),js=Gs.map(t=>({...t,prefilter:Bs[t.name]})),Sc=Tc.map(t=>({...t,prefilter:Bs[t.name]})),gc="credential_reader_output",Uu=`<redacted type='${gc}'/>`,B=String.raw`[^|;&\n]{0,500}`,I=String.raw`[ \t]+`,j=String.raw`(?:${I}-[^\s|;&]+(?:${I}[^\s|;&-][^\s|;&]*)?){0,20}`;function x(t,e){return new RegExp(String.raw`(?<![\w.-])${t}(?:\.exe)?${e}`,"i")}var wu=[x("security",String.raw`${j}${I}find-(?:generic|internet)-password\b(?=${B}\s-[a-z]*[wg]\b)`),x("gh",String.raw`${j}${I}auth${I}token\b`),x("aws",String.raw`\s${B}\bsecretsmanager${I}get-secret-value\b`),x("aws",String.raw`\s${B}\bssm${I}get-parameters?(?:-by-path)?\b(?=${B}--with-decryption\b)`),x("aws",String.raw`\s${B}\bconfigure${I}get\b${B}aws_(?:secret_access_key|session_token)\b`),x("aws",String.raw`\s${B}\becr(?:-public)?${I}get-(?:login-password|authorization-token)\b`),x("aws",String.raw`\s${B}\bcodeartifact${I}get-authorization-token\b`),x("gcloud",String.raw`\s${B}\bsecrets${I}versions${I}access\b`),x("az",String.raw`\s${B}\bkeyvault${I}secret${I}show\b`),x("az",String.raw`\s${B}(?<![\w-])(?:keys${I}list|list-keys|show-connection-string|acr${I}credential${I}show)(?![\w-])`),x("op",String.raw`${j}${I}read\b`),x("op",String.raw`${j}${I}item${I}get\b(?=${B}\s--reveal\b)`),x("bw",String.raw`${j}${I}get${I}(?:item|notes|password|totp)\b`),x("doppler",String.raw`${j}${I}secrets${I}(?:get\b|download\b(?=${B}--no-file\b))`),x("secret-tool",String.raw`${I}lookup\b`),x("vault",String.raw`${j}${I}(?:read|kv${j}${I}get)\b`),x("(?:kubectl|oc)",String.raw`\s${B}\bget\s${B}(?<![\w-])secrets?(?![\w-])`),x("(?:kubectl|oc)",String.raw`${j}${I}config${I}view\b(?=${B}\s--raw\b)`),x("sops",String.raw`(?:\s${B})?\s(?:decrypt|--decrypt|-d)(?![\w-])`),x("ansible-vault",String.raw`${I}view\b`),x("(?:go|l)?pass",String.raw`${I}show\b`),x("git",String.raw`${j}${I}credential(?:${I}fill|-[\w-]+${I}get)\b`),x("heroku",String.raw`${I}config(?::get)?(?![\w:.-])`),x("infisical",String.raw`${j}${I}(?:export\b|secrets(?:${I}get\b|(?=${j}[ \t]*(?:$|[\n|;&>]))))`),x("railway",String.raw`${j}${I}var(?:s|iables?)?(?:${I}(?:list|ls)\b|(?=${j}[ \t]*(?:$|[\n|;&>]))(?!${B}\s--(?:set|delete)\b))`),x("(?:netlify|ntl)",String.raw`${j}${I}env:(?:get\b|list\b(?=${B}\s--(?:plain|json)\b))`),x("firebase",String.raw`${j}${I}functions:secrets:access\b`),x("chamber",String.raw`${j}${I}(?:read|export|env)\b`),x("dotenvx",String.raw`${j}${I}get\b`),x("pulumi",String.raw`\s(?=${B}--show-secrets\b)`),x("(?:keyring|rbw)",String.raw`${j}${I}get\b`)];var Tt=1024*1024,fc=64*1024,Ac=1024,ys=new Map,vs=new Set;function Xs(t,e){vs.has(t)||(vs.add(t),e())}function hc(t,e){let n=ys.get(e);if(n!==void 0)return n;let r=null;try{r=new RegExp(e,"g")}catch(s){Xs(`invalid\0${e}`,()=>p.warn("REDACT",`custom pattern "${t}" is not a valid regex, so nothing is being redacted for it`,{name:t},s instanceof Error?s:new Error(String(s))))}return ys.set(e,r),r}function Rc(t){let e=[];for(let r of t.customPatterns??[]){if(!r.name||r.name.length===0){Xs(`nameless\0${r.regex}`,()=>p.warn("REDACT","custom pattern has no name, so nothing is being redacted for it",void 0,{pattern:r}));continue}let s=hc(r.name,r.regex);s&&e.push({name:r.name,regex:s})}e.push(...js),t.genericEnabled&&e.push(...Sc);let n=new Set(t.disabledBuiltinPatterns??[]);return n.size>0?e.filter(r=>!n.has(r.name)):e}function gt(t,e){if(!e.enabled||t.length===0)return{redacted:t,counts:{},oversize:!1};let n=Rc(e),r=t.length>Tt,s={},i=c=>(s[c]=(s[c]??0)+1,`<redacted type='${c}'/>`),o=t,a=Nc(t,c=>ws(c,n));if(r)o=ks(t,[...Ks(t,n),...a],i);else{a.length>0&&(o=ks(t,[...ws(t,n),...a],i));for(let c of n)c.prefilter&&!c.prefilter(o)||(c.regex.lastIndex=0,o=o.replace(c.regex,()=>i(c.name)))}return e.logMatches&&Object.keys(s).length>0&&p.debug("REDACT","patterns matched",void 0,{counts:s}),{redacted:o,counts:s,oversize:r}}var Us=/(?:\x1b|(?<!\\)\\+u001[bB])\[[0-9;:]*[mK]/g;function Nc(t,e){let n=t.replace(Us,a=>"<".repeat(a.length));if(n===t)return[];let r="",s=[],i=0,o=a=>{for(r+=t.slice(i,a);i<a;i++)s.push(i)};for(let a of t.matchAll(Us))o(a.index),i+=a[0].length;return o(t.length),[...e(n),...e(r).map(a=>({...a,start:s[a.start],end:s[a.end-1]+1}))]}function ws(t,e){return t.length>Tt?Ks(t,e):e.flatMap((n,r)=>n.prefilter&&!n.prefilter(t)?[]:Array.from(t.matchAll(n.regex),s=>({start:s.index,end:s.index+s[0].length,name:n.name,priority:r})).filter(s=>s.end>s.start))}function Ks(t,e){let n=[],r=e.findIndex(i=>i.name==="private_key_pem");r!==-1&&n.push(...Oc(t,r));let s=Tt-fc;for(let i=0;;i+=s){let o=t.slice(i,i+Tt),a=i+Tt>=t.length;if(e.forEach((c,_)=>{if(!(c.prefilter&&!c.prefilter(o)))for(let E of o.matchAll(c.regex)){if(E[0].length===0)continue;let d=i+E.index,u=d+E[0].length;if(!a&&E.index+E[0].length===o.length&&E.index<s+Ac){let m=t.indexOf(`
`,u);u=m===-1?t.length:m}n.push({start:d,end:u,name:c.name,priority:_})}}),a)return n}}function Oc(t,e){let n=[],r="(?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----",s=new RegExp(`-----BEGIN ${r}`,"g"),i=new RegExp(`-----END ${r}`,"g");for(let o=s.exec(t);o;o=s.exec(t)){i.lastIndex=s.lastIndex;let a=i.exec(t)?i.lastIndex:t.length;n.push({start:o.index,end:a,name:"private_key_pem",priority:e}),s.lastIndex=a}return n}function ks(t,e,n){e.sort((o,a)=>o.start-a.start);let r=[];for(let o of e){let a=r[r.length-1];if(!a||o.start>=a.end){r.push({...o});continue}a.end=Math.max(a.end,o.end),o.priority<a.priority&&(a.name=o.name,a.priority=o.priority)}let s=[],i=0;for(let o of r)s.push(t.slice(i,o.start),n(o.name)),i=o.end;return s.push(t.slice(i)),s.join("")}function bc(t){let e=t;if(typeof t=="string"){if(t.trim()==="")return[];try{e=JSON.parse(t)}catch(n){return p.warn("REDACT","failed to parse CLAUDE_MEM_REDACT_CUSTOM_PATTERNS as JSON",void 0,n instanceof Error?n:new Error(String(n))),[]}}return Array.isArray(e)?e.filter(n=>n&&typeof n.name=="string"&&typeof n.regex=="string"):(p.warn("REDACT","CLAUDE_MEM_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring"),[])}function Ic(t){return{enabled:t.CLAUDE_MEM_REDACT_ENABLED==="true",disabledBuiltinPatterns:(t.CLAUDE_MEM_REDACT_DISABLED_BUILTINS??"").split(",").map(e=>e.trim()).filter(Boolean),customPatterns:bc(t.CLAUDE_MEM_REDACT_CUSTOM_PATTERNS??"[]"),logMatches:t.CLAUDE_MEM_REDACT_LOG_MATCHES==="true",genericEnabled:t.CLAUDE_MEM_REDACT_GENERIC_ENABLED==="true"}}var pt=null,xs=0,Lc=5e3,mt=null,Ps=!1,Cc={enabled:!0,disabledBuiltinPatterns:[],customPatterns:[],logMatches:!1},Dc=/"CLAUDE_MEM_REDACT_ENABLED"\s*:\s*"true"/;function Mc(t){if(!(0,Gt.existsSync)(t))return null;try{return(0,Gt.readFileSync)(t,"utf-8")}catch{return""}}function yc(t){if(t===null)return!1;try{let e=JSON.parse(Ze(t));return e===null||typeof e!="object"||Array.isArray(e)}catch{return!0}}function vc(t,e,n){return process.env.CLAUDE_MEM_REDACT_ENABLED==="false"||!(mt?.enabled===!0||Dc.test(e))?n:(Ps||(Ps=!0,p.warn("REDACT","settings.json could not be read; secret redaction stays on until it is repaired",{settingsPath:t,using:mt?.enabled?"the last configuration that loaded":"the built-in patterns"})),mt?.enabled?mt:Cc)}function ft(t=Ct){let e=Date.now();if(pt&&e-xs<Lc)return pt;let n=He.loadFromFile(t),r=Ic(n),s=Mc(t);return yc(s)?pt=vc(t,s,r):(pt=r,mt=r),xs=e,pt}var Uc=/(?:password|passwd)$|\w_pwd$/i,wc=/(?:^|_)(?:secret|token|api_?key)$|^xi?-api-key$/i,kc=/[A-Za-z0-9](?:Secret|Token|A(?:pi|PI)Key)$/,xc=new RegExp(`^${We}{8,}$`);function Pc(t,e,n){if(!n.genericEnabled)return null;let r=Uc.test(t)?"generic_password":wc.test(t)||kc.test(t)?"generic_token":null;return!r||n.disabledBuiltinPatterns?.includes(r)||!xc.test(e)||!/[A-Za-z]/.test(e)?null:`<redacted type='${r}'/>`}var Ys=/^(?:proxy-)?authorization$/i,Fc=new RegExp(`^(${$}Bearer${$})${de}`,"i");function $c(t,e,n){if(!n.genericEnabled||n.disabledBuiltinPatterns?.includes("bearer_token")||!Ys.test(t))return null;let r=Fc.exec(e);return r?`${r[1]}<redacted type='bearer_token'/>${e.slice(r[0].length)}`:null}var Hc=new RegExp(`^(${$}Basic${$})${de}`,"i");function Wc(t,e,n){if(!n.genericEnabled||n.disabledBuiltinPatterns?.includes("basic_auth")||!Ys.test(t))return null;let r=Hc.exec(e);return r?`${r[1]}<redacted type='basic_auth'/>${e.slice(r[0].length)}`:null}var Bc=/^(?:aws_session_token|SessionToken)$/i,Gc=/^[A-Za-z0-9/+=]{100,}$/;function jc(t,e,n){return n.disabledBuiltinPatterns?.includes("aws_session_token")||!Bc.test(t)||!Gc.test(e)?null:"<redacted type='aws_session_token'/>"}var Xc=/^(?:aws_secret_access_key|SecretAccessKey)$/i,Kc=/^[A-Za-z0-9/+=]{40}$/;function Yc(t,e,n){return n.disabledBuiltinPatterns?.includes("aws_secret_key")||!Xc.test(t)||!Kc.test(e)?null:"<redacted type='aws_secret_key'/>"}var Vs=/^(?:set-)?cookie$/i;function Vc(t,e,n){return n.disabledBuiltinPatterns?.includes("cookie_header")||!Vs.test(t)||e.trim().length<4?null:"<redacted type='cookie_header'/>"}function me(t,e=ft()){if(!e.enabled)return t;let n=(r,s)=>{if(typeof r=="string"){let i=s===void 0?null:Vc(s,r,e);if(i)return i;let o=gt(r,e);return s===void 0||Object.keys(o.counts).length>0?o.redacted:jc(s,r,e)??Yc(s,r,e)??$c(s,r,e)??Wc(s,r,e)??Pc(s,r,e)??o.redacted}return Array.isArray(r)?r.map(i=>n(i,s!==void 0&&Vs.test(s)?s:void 0)):r!==null&&typeof r=="object"?Object.fromEntries(Object.entries(r).map(([i,o])=>[i,n(o,i)])):r};return n(t)}var xn="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",ku=`${xn}_-`,xu=`${xn}_.-`,qs=String.raw`[A-Za-z0-9_\-./+=~!@#%^&*]`,St=String.raw`(?:\\?["'])?`;var qc=new Set(["private_key_pem","jwt","url_credentials","cookie_header","curl_cookie","aws_access_key","openai_key","anthropic_key","github_pat","google_api_key","huggingface_token","groq_key","xai_key","npm_token","pypi_token","sendgrid_key","claude_mem_key"]),Pu=js.filter(({name:t})=>!qc.has(t));var zs=String.raw`password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential`,Fu=new RegExp(zs,"gi"),$u=new RegExp(`${St}[ \\t]*[:=][ \\t]*${St}(${qs}{8,})`,"y"),Hu=new RegExp(`(?<![A-Za-z0-9_.-])${St}key${St}[ \\t]*[:=][ \\t]*${St}(${qs}{16,})`,"gi");var Wu=`${xn}+.-`;var Bu=Gs.find(({name:t})=>t==="private_key_pem").regex;var Js=String.raw`\{\{[A-Z][A-Z0-9_]*_[a-z2-7]{8}\}\}`,Gu=new RegExp(Js,"g"),ju=new RegExp(`^${Js}$`);var Xu=new RegExp(`${zs}|authori[sz]ation|cookie|^key$`);var zc=1024*1024,Pn="<redacted type='diagnostic_budget'/>",Fn=/^<redacted type='[^']+'\/>$/,se={cookie:"aaaa",awsSecret:"0".repeat(40),awsSession:"0".repeat(100),generic:"a".repeat(40),bearer:"Bearer aaaaaaaa",basic:"Basic aaaaaaaa"};function Zs(t){let e=0,n=!1,r=!1;for(let s=0;s<t.length;s++){let i=t.charCodeAt(s);n?r?r=!1:i===92?r=!0:i===34&&(n=!1):i===34?n=!0:i===58&&e++}return e}function Jc(t){for(let e=0;e<t.length;e++){let n=t.charCodeAt(e);if(!(n===32||n===9||n===10||n===13))return n===123||n===91||n===34}return!1}function Qs(t,e=ft()){if(!e.enabled)return t;let n=5e4,r={...e,customPatterns:[],logMatches:!1},s=new Map,i=c=>{let _=c.toLowerCase(),E=s.get(_);if(E!==void 0)return E;let d="none";if(me({[c]:se.cookie},r)[c]!==se.cookie)d="cookie";else if(me({[c]:se.awsSecret},r)[c]!==se.awsSecret)d="aws_secret_key";else if(me({[c]:se.awsSession},r)[c]!==se.awsSession)d="aws_session_token";else if(r.genericEnabled){let u=me({[c]:se.generic},r)[c];u!==se.generic?d=u.includes("generic_password")?"generic_password":"generic_token":(me({[c]:se.bearer},r)[c]!==se.bearer||me({[c]:se.basic},r)[c]!==se.basic)&&(d="auth")}return s.set(_,d),d},o=(c,_=[])=>{for(let S of _)if(i(S)==="cookie"){let g=me({[S]:c},e)[S];if(g!==c)return g;break}let E=gt(c,e).redacted;if(!_.length||Fn.test(E))return E;let d=E,u=new Set,m=[];for(let S of _){let g=i(S);if(!(g==="none"||g==="cookie"||u.has(g))&&(u.add(g),g!=="auth"&&m.push(S),d=me({[S]:d},e)[S],Fn.test(d)))return d}if(d!==E||E===c||!m.length)return d;let f=c.replace(/[A-Za-z]/g,"a").replace(/[0-9]/g,"0");for(let S of m){let g=me({[S]:f},r)[S];if(Fn.test(g))return g}return d},a=(c,_,E=[])=>{if(_>32||--n<0)return Pn;if(typeof c=="string"){if(c.length>zc)return o(c,E);if(Jc(c))try{let d=JSON.parse(c);if(d!==null&&(typeof d=="object"||typeof d=="string")){let u=JSON.stringify(d),m=a(d,_+1,E),f=JSON.stringify(m);if(f!==u||Zs(c)!==Zs(u))return f}}catch{}return o(c,E)}if(Array.isArray(c))return c.length>n?Pn:c.map(d=>a(d,_+1,E));if(c&&typeof c=="object"){let d=Object.entries(c);return d.length*2>n?Pn:Object.fromEntries(d.map(([u,m])=>[a(u,_+1,E),a(m,_+1,E.includes(u)?E:[u,...E])]))}return c};return a(t,0)}var qu=Object.freeze({maxImagesPerEvent:4,maxSourceBytes:3145728,maxCanonicalBytes:3145728,maxEncodedCanonicalBytes:1048576,maxPixels:24e6,maxDimension:8192,conversionTimeoutSeconds:5,maxConcurrentConversions:1,maxDerivativeBytes:262144,maxDerivativeDimension:1536,maxInlineEncodedBytes:4194304,maxObservationRefs:32,maxLabelChars:64,maxManifestBytes:8192,maxProvenanceBytes:8192,maxSourceLocatorChars:4096,maxGatewayImageBytes:1048576,maxUploadBodyBytes:3211264,ownerQuotaBytes:26843545600});var to=4096;var Zc=new Set(["set_title","set_prompt_session","remap_project"]),Qc=/^(?:0|[1-9][0-9]*)$/,no=18446744073709551615n;function Y(t){let e=Qs(t);throw p.debug("CLOUD_SYNC","Rejected invalid canonical content",{reason:e}),new Error(`canonical content: ${e}`)}function ht(t,e={}){return typeof t!="string"||!Qc.test(t)?Y("decimal values must be unsigned base-10 strings without leading zeroes"):(BigInt(t)>no&&Y("decimal value exceeds uint64"),e.positive&&t==="0"&&Y("decimal value must be positive"),t)}function Xt(t){let e=ht(t);return BigInt(e)===no&&Y("uint64 sequence overflow"),(BigInt(e)+1n).toString(10)}function e_(t){(t===null||typeof t!="object"||Array.isArray(t))&&Y("mutation must be an object");let e=t;if((typeof e.op!="string"||!Zc.has(e.op))&&Y("unsupported mutation op"),e.op==="set_title"){let i=At(e,["fields","op","target"],"set_title"),o=jt(i.target,["content_session_id","memory_session_id","platform_source"],"set_title.target");o.memory_session_id===void 0&&o.content_session_id===void 0&&Y("set_title target requires a session identifier");for(let c of["memory_session_id","content_session_id","platform_source"])o[c]!==void 0&&be(o[c],c);let a=At(i.fields,["custom_title"],"set_title.fields");be(a.custom_title,"custom_title");return}if(e.op==="set_prompt_session"){let i=At(e,["fields","op","target"],"set_prompt_session"),o=At(i.target,["origin_device_id","origin_local_id"],"set_prompt_session.target");t_(o.origin_device_id),ht(o.origin_local_id);let a=jt(i.fields,["content_session_id","memory_session_id","platform_source","project"],"set_prompt_session.fields");be(a.memory_session_id,"memory_session_id");for(let c of["content_session_id","platform_source","project"])a[c]!==void 0&&be(a[c],c);return}let n=At(e,["fields","op","where"],"remap_project"),r=jt(n.where,["memory_session_id","merged_into_project_is_null","project"],"remap_project.where");r.project!==void 0&&be(r.project,"project"),r.memory_session_id!==void 0&&be(r.memory_session_id,"memory_session_id"),r.merged_into_project_is_null!==void 0&&r.merged_into_project_is_null!==!0&&Y("merged_into_project_is_null may only be true"),Object.keys(r).length===0&&Y("remap_project where is empty");let s=jt(n.fields,["merged_into_project","project"],"remap_project.fields");s.project!==void 0&&be(s.project,"project"),s.merged_into_project!==void 0&&be(s.merged_into_project,"merged_into_project"),Object.keys(s).length===0&&Y("remap_project fields are empty")}function $n(t){e_(t)}function t_(t){return typeof t!="string"||t.length===0||Buffer.byteLength(t,"utf8")>128?Y(`origin_device_id must be a non-empty string of at most ${128} UTF-8 bytes`):t}function be(t,e){return typeof t!="string"||t.length===0||t.trim().length===0||Buffer.byteLength(t,"utf8")>to?Y(`${e} must be a non-blank string of at most ${to} UTF-8 bytes`):t}function At(t,e,n){if(t===null||typeof t!="object"||Array.isArray(t))return Y(`${n} must be an object`);let r=t,s=Object.keys(r).sort(),i=[...e].sort();return(s.length!==i.length||s.some((o,a)=>o!==i[a]))&&Y(`${n} must contain exactly: ${i.join(", ")}`),r}function jt(t,e,n){if(t===null||typeof t!="object"||Array.isArray(t))return Y(`${n} must be an object`);let r=t,s=new Set(e),i=Object.keys(r).find(o=>!s.has(o));return i&&Y(`${n} contains unknown field ${i}`),r}var ro=t=>typeof t=="string"&&/^__my_work_v\d+:/.test(t),Hn=t=>`(COALESCE(${t}, '') GLOB '__my_work_v[0-9]*:*'
  AND substr(${t}, 12, instr(substr(${t}, 12), ':') - 1) NOT GLOB '*[^0-9]*')`;function ao(t,e){let n=i=>i.replace(/[A-Z]/g,o=>o.toLowerCase()),r=new Set(e.map(n)),s=e.at(-1);return t.map(i=>s&&r.has(n(i.project))?{...i,scope_project:s}:i)}function co(t){t.run(`
    CREATE TABLE IF NOT EXISTS work_state_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      list_name TEXT NOT NULL,
      fields TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `),t.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_project ON work_state_entries(project COLLATE NOCASE, list_name, id)"),r_(t)}function r_(t){let e=new Set(t.query("PRAGMA table_info(work_state_entries)").all().map(n=>n.name));e.has("synced_at")||t.run("ALTER TABLE work_state_entries ADD COLUMN synced_at INTEGER"),e.has("origin_device_id")||t.run("ALTER TABLE work_state_entries ADD COLUMN origin_device_id TEXT"),e.has("origin_local_id")||t.run("ALTER TABLE work_state_entries ADD COLUMN origin_local_id TEXT"),e.has("sync_rev")||t.run("ALTER TABLE work_state_entries ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'"),t.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_unsynced ON work_state_entries(id) WHERE synced_at IS NULL"),t.run(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_work_state_entries_origin
    ON work_state_entries(origin_device_id, origin_local_id)
    WHERE origin_device_id IS NOT NULL
  `)}function _o(t,e){let n=e.createdAtEpoch??Date.now(),r=t.prepare(`
    INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?)
  `).run(e.project,e.listName,JSON.stringify(e.fields),new Date(n).toISOString(),n),s=Number(r.lastInsertRowid);return p.debug("DB","Work state entry appended",{id:s,project:e.project,listName:e.listName}),s}function Eo(t,e,n,r=""){if(e.length===0||ro(n))return[];let s=e.map(()=>"?").join(", "),i=n===void 0?"":" AND list_name = ?",o=t.prepare(`
    SELECT id, project, list_name, fields, created_at_epoch, origin_device_id, origin_local_id
    FROM work_state_entries
    WHERE project COLLATE NOCASE IN (${s})${i}
      AND NOT (
        list_name GLOB '__my_work_v[0-9]*:*'
        AND substr(list_name, 12, instr(substr(list_name, 12), ':') - 1) NOT GLOB '*[^0-9]*'
      )
  `);try{let a=o.all(...e,...n===void 0?[]:[n]);return a.sort((c,_)=>{if(c.created_at_epoch!==_.created_at_epoch)return c.created_at_epoch-_.created_at_epoch;let E=c.origin_device_id??r,d=_.origin_device_id??r,u=Buffer.compare(Buffer.from(E),Buffer.from(d));if(u!==0)return u;let m=io(c.origin_local_id,c.id),f=io(_.origin_local_id,_.id);return m<f?-1:m>f?1:0}),a.map(({origin_device_id:c,origin_local_id:_,...E})=>({...E,fields:JSON.parse(E.fields)}))}finally{o.finalize()}}var so=-(1n<<63n),oo=(1n<<63n)-1n,s_=/^\s*([+-]?\d+)/;function io(t,e){if(t===null)return BigInt(e);let n=s_.exec(t);if(!n)return 0n;let r=BigInt(n[1]);return r>oo?oo:r<so?so:r}var po=require("crypto");function Kt(t){return t.normalize("NFC").toLowerCase().replaceAll("i\u0307","i").replaceAll("\u03C2","\u03C3").normalize("NFC")}function Ge(t,e=Kt){let n=e(t??"").replace(/[^\p{L}\p{N}\p{M}\s]/gu," ").replace(/\s+/g," ").trim();return/[\p{L}\p{N}]/u.test(n)?n:""}function Wn(t,e){let n=Ge(t);if(!n||n!==Ge(e))return!1;let r=/(?:\(|=>|&&|\|\|)\s*(!+)(?=\s*[\p{L}\p{N}_$(])/u;if(r.test(t??"")||r.test(e??"")){let i=o=>(o??"").split(r).map((a,c)=>c%2?a:Ge(a));if(JSON.stringify(i(t))!==JSON.stringify(i(e)))return!1}let s=i=>(Kt(i??"").trim().replace(/^__([\s\S]*\s[\s\S]*)__$/u,"$1").match(/!==?|[\p{L}\p{N}\p{M}._/\\:@#=<>+~-]+/gu)??[]).map(o=>/^(?:\.+)$|[/\\]\.+$/u.test(o)?o:o.replace(/\.+$/u,"")).filter(o=>/^(?:\.+|[<>=]+|!==?)$/u.test(o)||/[/\\]/.test(o)||/[\p{L}\p{N}]/u.test(o)&&(/[._@#=<>+~]/.test(o)||/[\p{L}\p{N}\p{M}]:+[\p{L}\p{N}\p{M}]/u.test(o)||/^(?:-\d|--[\p{L}\p{N}])/u.test(o)||/^[a-z]:$/u.test(o)));return JSON.stringify(s(t))===JSON.stringify(s(e))}function je(t){return Kt(t??"").trim().split(/\s+/).filter(Boolean)}var uo=!1;function Te(t,...e){return typeof t.iterate=="function"?t.iterate(...e):(uo||(uo=!0,p.warn("DB","bun:sqlite lacks Statement.iterate(); falling back to .all()",{bunVersion:typeof Bun<"u"?Bun.version:"unknown",requiredBunVersion:">=1.1.31",impact:"rows are materialized in memory; upgrade Bun to restore streaming"})),t.all(...e))}function Bn(t,e){return Math.log(1+e/(t+.5))}function lo(t,e){return n=>Bn(t(n),e)}function ve(t,e){return!!t&&!!e}function Xe(t){return`(COALESCE(${t}.agent_id, '') = '' OR COALESCE(${t}.agent_type, '') = '')`}function Ke(t,e,n,r=!1,s){let i=Ge(n,s);if(i==="")return null;let o=b(e),a=r?"subagent":"main";return(0,po.createHash)("sha256").update(`${t}\0${o}\0${a}\0${i}`).digest("hex").slice(0,32)}function mo(t,e,n,r=!1){return Ke(t,e,n,r,s=>s.normalize("NFC").toLowerCase())}function To(t,e,n,r,s=n){if(n===null)return null;let i=t.prepare(`SELECT id, title, occurrence_count, created_at_epoch FROM observations WHERE project = ? AND title_norm_key IN (?, ?) ORDER BY ${y("created_at_epoch")} ASC, id ASC`);try{for(let o of Te(i,e,n,s)){let a=o;if(Wn(r,a.title))return{id:a.id,occurrence_count:a.occurrence_count,created_at_epoch:a.created_at_epoch}}return null}finally{i.finalize()}}function So(t,e,n){let r=[...new Set(je(n))],s=t.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, 1) ON CONFLICT(project, token) DO UPDATE SET df = df + 1");for(let i of r)s.run(e,i);t.prepare("INSERT INTO dedup_meta (project, doc_count) VALUES (?, 1) ON CONFLICT(project) DO UPDATE SET doc_count = doc_count + 1").run(e)}function go(t,e){return Bn(t+1,e)}function Yt(t,e,n,r){let s=Ge(t),i=new Map,o=[];for(let E of r){if(i.has(E))continue;let d=e(E);i.set(E,d),o.push(E)}let a=new Float64Array(o.length),c=0,_=[];for(let E=0;E<o.length;E++){let d=o[E],u=i.get(d);a[E]=u,c+=u*u,u>n&&_.push(d)}return{raw:t,norm:s,tokens:o,weights:a,tokenMap:i,normSq:c,vetoTokens:_}}function fo(t,e,n){if(t.norm!==""&&t.norm===e.norm&&Wn(t.raw,e.raw))return{tier:"exact",method:"exact",score:1};let r=n.minSharedTokens??2,s=t.tokens,i=e.tokenMap;if(s.length<r||i.size<r)return{tier:"none",method:"none",score:0};let o=t.vetoTokens;for(let m=0;m<o.length;m++)if(!i.has(o[m]))return{tier:"none",method:"none",score:0};let a=t.tokenMap,c=e.vetoTokens;for(let m=0;m<c.length;m++)if(!a.has(c[m]))return{tier:"none",method:"none",score:0};let _=t.weights,E=0,d=0;for(let m=0;m<s.length;m++){let f=i.get(s[m]);f!==void 0&&(E++,d+=_[m]*f)}if(E<r)return{tier:"none",method:"none",score:0};let u=t.normSq===0||e.normSq===0?0:d/Math.sqrt(t.normSq*e.normSq);return u>=n.cosineThreshold?{tier:"candidate",method:"idf_cosine",score:u}:{tier:"none",method:"none",score:0}}function Ao(t,e){return t.prepare("SELECT doc_count FROM dedup_meta WHERE project = ?").get(e)?.doc_count??0}function ho(t,e,n){let r=Ao(t,e),s=n===void 0?t.prepare("SELECT token, df FROM token_df WHERE project = ?").all(e):t.prepare("SELECT token, df FROM token_df WHERE project = ? AND token IN (SELECT value FROM json_each(?))").all(e,JSON.stringify([...new Set(n)])),i=new Map(s.map(o=>[o.token,o.df]));return{idfFn:lo(o=>i.get(o)??0,r),docCount:r}}function Ro(t){return t.prepare("INSERT OR IGNORE INTO observation_dedup_candidates (observation_id, duplicate_of_id, project, method, score, status, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")}function No(t,e,n){return Ao(t,e)>=n}function o_(t,e,n=Number.POSITIVE_INFINITY){return t.transaction(()=>{let r=t.prepare("SELECT COUNT(*) c FROM observations WHERE project = ?").get(e).c;if(r>n)return p.warn("DEDUP",`Skipping dedup backfill for project ${e}: ${r} rows exceeds cap ${n} (CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS)`),0;let s=t.prepare("SELECT o.id, o.title, o.agent_id, o.agent_type, s.platform_source FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.project = ?").all(e),i=t.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?"),o=t.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, ?)"),a=new Map;for(let c of s){i.run(Ke(e,c.platform_source,c.title,ve(c.agent_id,c.agent_type)),c.id);for(let _ of new Set(je(c.title)))a.set(_,(a.get(_)??0)+1)}t.prepare("DELETE FROM token_df WHERE project = ?").run(e);for(let[c,_]of a)o.run(e,c,_);return t.prepare("INSERT INTO dedup_meta (project, doc_count, last_rebuild_doc_count, deleted_since_rebuild) VALUES (?, ?, ?, 0) ON CONFLICT(project) DO UPDATE SET doc_count = excluded.doc_count, last_rebuild_doc_count = excluded.last_rebuild_doc_count, deleted_since_rebuild = 0").run(e,s.length,s.length),s.length}).immediate()}function i_(t,e,n){let r=Math.trunc(n.maxBackfillRows),s=Number.isSafeInteger(r)&&r<Number.MAX_SAFE_INTEGER?Math.max(0,r)+1:-1,i=t.prepare("SELECT id, title FROM observations WHERE project = ? AND title IS NOT NULL ORDER BY id ASC LIMIT ?").all(e,s);if(i.length<2)return 0;if(i.length>n.maxBackfillRows)return p.warn("DEDUP",`Skipping dedup sweep for project ${e}: more than ${n.maxBackfillRows} rows`),0;let{idfFn:o,docCount:a}=ho(t,e),c={cosineThreshold:n.cosineThreshold,vetoThetaIdf:go(n.idfVetoDf,a),minSharedTokens:n.minSharedTokens},_=i.map(N=>new Set(je(N.title))),E=new Map;for(let N of _)for(let T of N)E.set(T,(E.get(T)??0)+1);let d=Math.max(2,Math.ceil(Math.sqrt(i.length))*4),u=new Map;_.forEach((N,T)=>{for(let k of N){let D=E.get(k);if(D<2||D>d)continue;let l=u.get(k);l||(l={ids:[],cursor:0},u.set(k,l)),l.ids.push(T)}});let m=Ro(t),f=new Date().toISOString(),S=Date.now(),g=0,L=new Uint32Array(i.length),C=[],U=new Array(i.length);for(let N=0;N<i.length;N++){for(let k of _[N]){let D=u.get(k);if(!D)continue;let{ids:l}=D;for(;D.cursor<l.length&&l[D.cursor]<=N;)D.cursor++;for(let A=D.cursor;A<l.length;A++){let v=l[A],H=L[v];H===0&&C.push(v),L[v]=H+1}}if(C.length===0)continue;let T;for(let k=0;k<C.length;k++){let D=C[k],l=L[D];if(L[D]=0,l<n.minSharedTokens)continue;T??=U[N]??=Yt(i[N].title,o,c.vetoThetaIdf,_[N]);let A=U[D]??=Yt(i[D].title,o,c.vetoThetaIdf,_[D]),v=fo(T,A,c);v.tier==="candidate"&&(g+=m.run(i[D].id,i[N].id,e,v.method,v.score,"pending",f,S).changes)}C.length=0}return g}function Oo(t,e){return t.prepare("SELECT DISTINCT project FROM observations").all().map(r=>r.project).map(r=>{let s=o_(t,r,e.maxBackfillRows),i=i_(t,r,e);return{project:r,docs:s,candidates:i}})}function bo(t,e,n,r,s){if(!r)return 0;let i=N=>t.prepare(`SELECT id, title, created_at_epoch FROM observations WHERE project = ? AND id != ? AND title IS NOT NULL AND created_at_epoch ${N} ${F} ORDER BY created_at_epoch DESC, id DESC LIMIT ?`).all(e,n,s.maxScan),o=i(">="),a=i("<"),c=[...o,...a].sort((N,T)=>G(T.created_at_epoch)-G(N.created_at_epoch)||T.id-N.id).slice(0,s.maxScan);if(c.length===0)return 0;let _=je(r),E=new Set(_),d=c.map(N=>{let T=je(N.title);for(let k of T)E.add(k);return T}),{idfFn:u,docCount:m}=ho(t,e,E),f={cosineThreshold:s.cosineThreshold,vetoThetaIdf:go(s.idfVetoDf,m),minSharedTokens:s.minSharedTokens};c.length===s.maxScan&&p.debug("DEDUP",`Tier-1 scan hit MAX_SCAN=${s.maxScan} for project ${e}; older rows covered by dedup-scan`);let S=Ro(t),g=new Date().toISOString(),L=Date.now(),C=Yt(r,u,f.vetoThetaIdf,_),U=0;for(let N=0;N<c.length;N++){let T=c[N],k=Yt(T.title,u,f.vetoThetaIdf,d[N]),D=fo(C,k,f);D.tier==="candidate"&&(U+=S.run(n,T.id,e,D.method,D.score,"pending",g,L).changes)}return U}var Vt=["private","claude-mem-context","claude-mem-rules","claude-mem-timeline","system_instruction","system-instruction","persisted-output","system-reminder"],a_=new Set(Vt),Io=/<([A-Za-z_][A-Za-z0-9_-]*)/y,Lo=/<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y;function c_(t,e=a_){let n=Object.fromEntries(Vt.map(d=>[d,0]));if(!t.includes("<"))return{text:t,counts:n,total:0};let r=t.length,s=-1,i=new Map,o=[],a=0,c=0;for(;c<r;){if(t.charCodeAt(c)!==60){c+=1;continue}Lo.lastIndex=c;let d=Lo.exec(t);if(d){let f=d[1].toLowerCase(),S=i.get(f),g=S&&S.head<S.items.length?S.items[S.head]:void 0;g&&c>=g.attrEnd&&(S.head+=1,o.push([g.start,c+d[0].length]),n[f]+=1,a+=1),c+=d[0].length;continue}Io.lastIndex=c;let u=Io.exec(t),m=u?u[1].toLowerCase():"";if(u&&e.has(m)){let f=m,S=c+u[0].length;if(S>s){let C=t.indexOf(">",S);s=C===-1?r:C}let g={start:c,attrEnd:s},L=i.get(f);L?L.items.push(g):i.set(f,{items:[g],head:0}),c=S;continue}c+=1}o.sort((d,u)=>d[0]-u[0]);let _="",E=0;for(let[d,u]of o)d>E&&(_+=t.slice(E,d)),u>E&&(E=u);return _+=t.slice(E),{text:_,counts:n,total:a}}var Co=100;function __(t){return d_(t,c_(t))}function d_(t,{text:e,counts:n,total:r}){return r>Co&&p.warn("SYSTEM","tag count exceeds limit",void 0,{tagCount:r,maxAllowed:Co,contentLength:t.length}),{stripped:gt(e.trim(),ft()).redacted,counts:n}}function Ye(t){return __(t).stripped}var E_=["task-notification","agent-message","cross-session-message"],vl=new RegExp(`^\\s*<(${E_.join("|")})\\b[^>]*>(?:(?!<\\1\\b|</\\1\\b)[\\s\\S])*</\\1>\\s*$`),Ul=256*1024;function Do(t,e,n){let r=Math.min(t.length,Math.max(0,Math.floor(e))),s=Math.max(r,t.length-Math.max(0,Math.floor(n))),i=o=>{let a=t.charCodeAt(o-1),c=t.charCodeAt(o);return a>=55296&&a<=56319&&c>=56320&&c<=57343};return i(r)&&r--,i(s)&&s++,{head:t.slice(0,r),tail:t.slice(s)}}var Ue=4e3,Rt="[media prompt]",Mo="";function we(t){let e=Ye(t).trim();return e.length<=Ue?e:(p.debug("DB","Truncated stored prompt text to the configured cap",{originalLength:e.length,storedLength:Ue}),`${Do(e,Ue-1,0).head}\u2026`)}function yo(t){return t.length>=Ue-1&&t.endsWith("\u2026")}function vo(t,e,n,r,s){let i=Date.now()-r,o=s!==void 0?"up.session_db_id = ?":"up.content_session_id = ?",a=s??e;return t.prepare(`
    SELECT
      up.*,
      s.memory_session_id,
      s.project,
      COALESCE(s.platform_source, '${R}') as platform_source
    FROM user_prompts up
    JOIN sdk_sessions s ON up.session_db_id = s.id
    WHERE ${o}
      AND up.prompt_text = ?
      AND ${y("up.created_at_epoch")} >= ?
    ORDER BY ${y("up.created_at_epoch")} DESC, up.id DESC
    LIMIT 1
  `).get(a,n,i)??void 0}function Uo(t,e){let n=t.prepare(`
    SELECT up.prompt_number AS promptNumber, up.prompt_text AS text, up.submitted_by_agent_id AS agentId
    FROM user_prompts up
    WHERE up.session_db_id = ?
      AND (up.submitted_by_agent_id IS NULL OR up.submitted_by_agent_id = '${Mo}')
      AND ${st}
    ORDER BY up.prompt_number ASC, up.created_at_epoch ASC, up.id ASC
  `).all(e),r=n.flatMap((s,i)=>s.agentId===null?[]:[{promptNumber:s.promptNumber,text:s.text,isFirstOfSession:i===0,isStoredCopyCut:yo(s.text)}]);return{prompts:r,unattributedPromptCount:n.length-r.length}}var wo=120,u_=new RegExp(`<(?:${Vt.join("|")})(?=[\\s>/])`,"i");function l_(t){let e=Ye(t.length>Ue?t.slice(0,Ue):t),n=e.search(u_);return n<0?e:e.slice(0,n)}function ko(t){if(!t)return null;let e=l_(t).trim();if(!e||e===Rt)return null;let n=Array.from(e);return n.length<=wo?e:`${n.slice(0,wo-1).join("").trimEnd()}\u2026`}var p_=require("bun:sqlite");var Nt=5e3,m_=4194304,qe=81;function xo(t){let e=t.prepare("PRAGMA user_version");try{return e.get().user_version}finally{e.finalize()}}var qt=class extends Error{reason="schema_newer_than_binary";constructor(e){super(e),this.name="SchemaNewerThanBinaryError"}};function zt(t,e){t.run(`PRAGMA busy_timeout = ${Nt}`);let n=xo(t);if(!(n<=e))throw new qt(`SQLite database has schema v${n}; this claude-mem knows up to schema v${e}. Upgrade claude-mem before opening this database.`)}function Jt(t,e){zt(t,e),xo(t)<e&&t.run(`PRAGMA user_version = ${e}`)}function Po(t,e){t.transaction(()=>Jt(t,e)).immediate()}function T_(t){let e=t.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    LIMIT 1
  `);try{return e.get()!=null}finally{e.finalize()}}function Ve(t,e,n){try{t.run(e)}catch(r){let s=r instanceof Error?r:new Error(String(r));throw p.warn("DB",`Failed to apply SQLite pragma ${n}`,{sql:e},s),r}}function Gn(t,e={}){let{enableWal:n=!0,enableIncrementalAutoVacuum:r=!0}=e;Ve(t,`PRAGMA busy_timeout = ${Nt}`,"busy_timeout"),Ve(t,"PRAGMA foreign_keys = ON","foreign_keys"),Ve(t,"PRAGMA synchronous = NORMAL","synchronous"),Ve(t,`PRAGMA journal_size_limit = ${m_}`,"journal_size_limit"),r&&!T_(t)&&Ve(t,"PRAGMA auto_vacuum = INCREMENTAL","auto_vacuum"),n&&Ve(t,"PRAGMA journal_mode = WAL","journal_mode")}var Jl=Date.UTC(2027,0,1);var S_=80;function Fo(t,e){return t.query("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?").get("table",e)!==null}function Ho(t,e){t.transaction(()=>{Fo(t,"observer_usage_tracking")||(t.run(`CREATE TABLE IF NOT EXISTS observer_model_calls (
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
      )`),t.run("CREATE INDEX IF NOT EXISTS idx_observer_model_calls_ended_at ON observer_model_calls(ended_at_epoch)"),Fo(t,"observer_usage_legacy_daily")||A_(t,e),t.run(`CREATE TABLE observer_usage_tracking (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        tracked_since_epoch INTEGER NOT NULL
      )`),t.query("INSERT INTO observer_usage_tracking (id, tracked_since_epoch) VALUES (1, ?)").run(e)),t.query("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(S_,new Date(e).toISOString())}).immediate()}var $o=864e5,g_=1e12;function f_(t,e){return(Math.floor(t/$o)-(e-1))*$o}function A_(t,e){t.run(`CREATE TABLE observer_usage_legacy_daily (
    day_utc TEXT NOT NULL,
    model TEXT NOT NULL,
    discovery_tokens INTEGER NOT NULL,
    PRIMARY KEY (day_utc, model)
  ) WITHOUT ROWID`);let n=f_(e,30);t.query(`
    -- Legacy timestamps can have only second precision. Keep different prompts
    -- separate at the same instant, treating both NULL and 0 as unnumbered.
    WITH old_observations AS (
      SELECT memory_session_id, COALESCE(prompt_number, 0) AS prompt_number, generated_by_model AS model, discovery_tokens,
        CASE WHEN created_at_epoch < $millis THEN created_at_epoch * 1000 ELSE created_at_epoch END AS stamp
      FROM observations
      WHERE origin_device_id IS NULL AND (
        (created_at_epoch >= $start AND created_at_epoch < $cutover AND created_at_epoch >= $millis)
        OR (created_at_epoch >= $start / 1000.0 AND created_at_epoch < $cutover / 1000.0 AND created_at_epoch < $millis)
      )
    ),
    old_summaries AS (
      SELECT memory_session_id, COALESCE(prompt_number, 0) AS prompt_number, discovery_tokens,
        CASE WHEN created_at_epoch < $millis THEN created_at_epoch * 1000 ELSE created_at_epoch END AS stamp
      FROM session_summaries
      WHERE origin_device_id IS NULL AND discovery_tokens > 0 AND (
        (created_at_epoch >= $start AND created_at_epoch < $cutover AND created_at_epoch >= $millis)
        OR (created_at_epoch >= $start / 1000.0 AND created_at_epoch < $cutover / 1000.0 AND created_at_epoch < $millis)
      )
    ),
    observation_turns AS (
      SELECT memory_session_id, stamp, prompt_number,
        SUM(DISTINCT CASE WHEN discovery_tokens > 0 THEN discovery_tokens END) AS tokens,
        CASE WHEN COUNT(DISTINCT COALESCE(model, '')) = 1 THEN COALESCE(MIN(model), '') ELSE '' END AS model
      FROM old_observations
      GROUP BY memory_session_id, stamp, prompt_number
    ),
    evidence AS (
      SELECT memory_session_id, stamp, prompt_number, tokens, model FROM observation_turns
      UNION ALL
      SELECT summary.memory_session_id, summary.stamp, summary.prompt_number, MAX(summary.discovery_tokens), NULL
      FROM old_summaries summary
      -- Updating a summary can move its timestamp while keeping the original token count.
      -- Only an equal count for the same prompt suggests a shared legacy call.
      WHERE NOT EXISTS (
        SELECT 1 FROM observation_turns turn
        WHERE turn.memory_session_id = summary.memory_session_id
          AND turn.prompt_number = summary.prompt_number AND summary.prompt_number <> 0
          AND turn.stamp < summary.stamp AND turn.tokens = summary.discovery_tokens
      )
      GROUP BY memory_session_id, stamp, prompt_number
    ),
    turns AS (
      SELECT stamp, MAX(tokens) AS tokens, COALESCE(MAX(model), '') AS model
      FROM evidence
      GROUP BY memory_session_id, stamp, prompt_number
    )
    INSERT INTO observer_usage_legacy_daily (day_utc, model, discovery_tokens)
    SELECT strftime('%Y-%m-%d', stamp / 1000.0, 'unixepoch'), model, SUM(tokens)
    FROM turns
    WHERE tokens > 0
    GROUP BY 1, 2
  `).run({$start:n,$cutover:e,$millis:g_})}function jn(t){let e=`a.id IN (${t.candidateAttachmentIdsSql})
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
      WHERE id IN (SELECT a.id FROM media_attachments a WHERE ${e})`]}var Zt="SELECT event_key FROM media_events WHERE session_db_id=OLD.id",h_=jn({candidateAttachmentIdsSql:"SELECT attachment_id FROM observation_media_links WHERE observation_id=OLD.id",eventRefsBeingRemovedSql:"0",observationLinksBeingRemovedSql:"l.observation_id=OLD.id"}),R_=jn({candidateAttachmentIdsSql:`SELECT attachment_id FROM media_event_refs WHERE event_key IN (${Zt})`,eventRefsBeingRemovedSql:`r.event_key IN (${Zt})`,observationLinksBeingRemovedSql:"0"}),ip=jn({candidateAttachmentIdsSql:"SELECT attachment_id FROM media_event_refs WHERE event_key=$eventKey",eventRefsBeingRemovedSql:"r.event_key=$eventKey",observationLinksBeingRemovedSql:"0"});function Wo(t){t.transaction(()=>{t.exec(`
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
    `),Ot(t,"media_attachments","origin","TEXT NOT NULL DEFAULT 'native'"),Ot(t,"media_attachments","upload_attempts","INTEGER NOT NULL DEFAULT 0"),Ot(t,"media_attachments","upload_retry_at","INTEGER NOT NULL DEFAULT 0"),Ot(t,"media_attachments","upload_error","TEXT"),t.exec("CREATE INDEX IF NOT EXISTS idx_media_attachments_upload ON media_attachments(upload_state, upload_retry_at)"),Ot(t,"media_events","carry_prompt_number","INTEGER"),t.exec(`CREATE INDEX IF NOT EXISTS idx_media_events_carry ON media_events(session_db_id, carry_prompt_number)
      WHERE carry_prompt_number IS NOT NULL`),t.exec(`
      -- Recreated every startup so an older trigger definition never lingers.
      DROP TRIGGER IF EXISTS media_observation_delete;
      CREATE TRIGGER media_observation_delete AFTER DELETE ON observations BEGIN
        ${h_.join(`;
        `)};
        DELETE FROM observation_media_links WHERE observation_id=OLD.id;
        DELETE FROM media_event_results WHERE observation_id=OLD.id;
      END;
      DROP TRIGGER IF EXISTS media_session_delete;
      CREATE TRIGGER media_session_delete BEFORE DELETE ON sdk_sessions BEGIN
        ${R_.join(`;
        `)};
        DELETE FROM media_event_refs WHERE event_key IN (${Zt});
        DELETE FROM media_event_results WHERE event_key IN (${Zt});
        UPDATE media_events SET state='deleted' WHERE session_db_id=OLD.id;
      END;
    `);let e=new Date().toISOString();t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(69,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(70,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(71,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(72,e)})()}function Ot(t,e,n,r){t.prepare(`PRAGMA table_info(${e})`).all().some(i=>i.name===n)||t.exec(`ALTER TABLE ${e} ADD COLUMN ${n} ${r}`)}var bt="\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Myanmar}\\p{Script=Bopomofo}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF",Kn=new RegExp(`[${bt}]`,"u"),cp=new RegExp(`[${bt}]+|[^\\s${bt}]+`,"gu");var _p=new RegExp(`(?<=[${bt}])\\+(?=[${bt}])`,"gu");var Xn="\"'`,;:!?<>\\p{Ps}\\p{Pe}\\p{Pi}\\p{Pf}\u3001\u3002\uFF0C\uFF0E\uFF1B\uFF1A\uFF01\uFF1F\u2026\xB7\u30FB",dp=new RegExp(`^[${Xn}]+|(?<![.${Xn}])[.${Xn}]+$`,"gu"),Ep=new RegExp("^\\p{P}*$","u");var Ip=1440*60*1e3;var en=t=>`(SELECT state = 'ready' OR ${t}.id <= cursor FROM tool_uses_search_schema WHERE id = 1)`,kp=`
CREATE TRIGGER tool_uses_fts_ai AFTER INSERT ON tool_uses WHEN ${en("new")} BEGIN
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response) VALUES(new.id, new.tool_input, new.tool_response);
END;
CREATE TRIGGER tool_uses_fts_ad AFTER DELETE ON tool_uses WHEN ${en("old")} BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    VALUES('delete', old.id, old.tool_input, old.tool_response);
END;
CREATE TRIGGER tool_uses_fts_au AFTER UPDATE OF id, tool_input, tool_response ON tool_uses
WHEN old.id IS NOT new.id OR old.tool_input IS NOT new.tool_input OR old.tool_response IS NOT new.tool_response BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    SELECT 'delete', old.id, old.tool_input, old.tool_response WHERE ${en("old")};
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response)
    SELECT new.id, new.tool_input, new.tool_response WHERE ${en("new")};
END;`;var b_=[new Set(["database","databases","datastore","relational","sql","transactional","transactions","db"]),new Set(["log","logs","logging","aggregation"]),new Set(["telemetry","observability","monitoring","metrics"]),new Set(["error","errors","crash","trace","traces","tracing","span","spans"]),new Set(["image","images","picture","pictures","thumbnail","thumbnails"]),new Set(["deploy","deployed","deploys","deployment","region","hosting","cloud"]),new Set(["retry","retries","backoff","timeout","timeouts","deadline"]),new Set(["auth","authentication","authenticates","authenticate","signature","sign","signed","signing","hmac","mtls","passkey"]),new Set(["oauth","oidc","jwt","sso","saml","credential","credentials","secret","secrets","vault","identity","idp"]),new Set(["sbom","provenance","manifest","manifests","attestation"]),new Set(["backup","backups","snapshot","snapshots","archive","encrypt","encryption","compression"]),new Set(["proxy","ingress","gateway","throttle","throttles","throttling","ratelimit"]),new Set(["serialization","serialize","encoding","wire"])];function Ko(t){let e=t.toLowerCase();return e.length<=3||(e.length>4&&e.endsWith("ies")?e=`${e.slice(0,-3)}y`:e.length>4&&/(?:sses|xes|zes|shes)$/.test(e)?e=e.slice(0,-2):e.length>3&&e.endsWith("s")&&!e.endsWith("ss")&&!e.endsWith("us")&&!e.endsWith("is")&&(e=e.slice(0,-1)),e.length>=6?e.endsWith("ational")||e.endsWith("tional")&&e.length>=9||e.endsWith("ation")?e=e.slice(0,-5):e.endsWith("ssion")&&e.length>=8||e.endsWith("tion")&&e.length>=7?e=e.slice(0,-3):e.endsWith("ment")&&e.length>=7?e=e.slice(0,-4):e.endsWith("ing")?(e=e.slice(0,-3),/(.)\1$/.test(e)&&!/(?:ss|ll|ff|zz)$/.test(e)&&(e=e.slice(0,-1))):e.endsWith("ed")?(e=e.slice(0,-2),/(.)\1$/.test(e)&&!/(?:ss|ll|ff|zz)$/.test(e)&&(e=e.slice(0,-1))):e.endsWith("al")&&e.length>=7&&(e=e.slice(0,-2)):e.length===5&&e.endsWith("ed")&&(e=e.slice(0,-2)),e.length>=5&&e.endsWith("e")&&!/(?:ee|ie|oe|ue)$/.test(e)&&(e=e.slice(0,-1))),e}var Xo=new Map;for(let t of b_)for(let e of t)for(let n of[e,Ko(e)]){let r=Xo.get(n);r||(r=new Set,Xo.set(n,r));for(let s of t)r.add(s)}var C_=require("bun:sqlite"),Vo=require("node:crypto");var qo=["title","subtitle","narrative","text"],Yn=["facts","concepts"],zo=["files_read","files_modified"],Jo=["project","type"],Zo=["request","investigated","learned","completed","next_steps","notes"];var Bp=1024n*1024n;function Qo(t,e){return`CASE WHEN json_valid(${t}) AND instr(${t}, char(0)) = 0 THEN
    CASE WHEN json_type(${t}) IN ('array', 'text') THEN coalesce((
      SELECT group_concat(${e("value")}, ' ') FROM json_each(${t}) WHERE type = 'text'
    ), '') ELSE '' END
    ELSE ${e(t)} END`}function tn(t){return Qo(t,e=>e)}function D_(t){return Qo(t,e=>`CASE WHEN instr(${e}, '\\') > 0 THEN ${e} || ' ' || replace(${e}, '\\', '/') ELSE ${e} END`)}function M_(t){return`CASE WHEN json_valid(${t}) AND instr(${t}, char(0)) = 0 AND json_type(${t}) <> 'null'
    AND (json_type(${t}) = 'object' OR EXISTS (SELECT 1 FROM json_each(${t}) WHERE type <> 'text'))
    THEN ${tn(t)} || ' ' || ${t} ELSE ${tn(t)} END`}function y_(t){let e=new Map(Yn.map(n=>[tn(`${t}.${n}`),M_(`${t}.${n}`)]));return ei(t,!0).map(n=>e.get(n)??n)}function ei(t,e){let n=qo.map(s=>`${t}.${s}`),r=Yn.map(s=>`${t}.${s}`);return e?[...n,...r.map(tn),...Jo.map(s=>`${t}.${s}`),...zo.map(s=>D_(`${t}.${s}`))]:[...n,...r]}function v_(t,e){let n=Zo.map(r=>`${t}.${r}`);return e?[...n,`${t}.project`]:n}function Yo(t,e,n,r=s=>n(s,!0)){return{index:`${t}_substring_fts`,cursor:`${t}_substring_cursor`,bodyVersion:(0,Vo.createHash)("sha256").update(JSON.stringify([U_(r,"row"),e])).digest("hex"),triggers:[`${t}_substring_ai`,`${t}_substring_ad`,`${t}_substring_au`],indexedColumns:["id",...e],columns:n,bodyColumns:r}}var Gp={observations:Yo("observation",[...qo,...Yn,...Jo,...zo],ei,y_),session_summaries:Yo("summary",[...Zo,"project"],v_)};function U_(t,e){let n=t(e).map(r=>`coalesce(${r}, '')`).join(" || ' ' || ");return String.raw`(SELECT CASE WHEN instr(value, char(0)) THEN
    json_extract(replace(replace(json_quote(value), '\\', '\u005c'), '\u0000', ' '), '$')
    ELSE value END FROM (SELECT ${n} AS value))`}var jp=new RegExp("[ik]|(?=[^\\x00-\\x7f])\\p{Cased}","u");var Xp=new RegExp("(?=[^\\x00-\\x7f])\\p{Cased}","u");var k_=require("bun:sqlite");var Vn=`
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
`,qn=`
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
`;var x_="quarantine-unknown-kinds",P_="top-of-mind-lists",F_="top-of-mind-observations",Ym=[x_,P_,F_].join(",");var $_="hub_holds_back_top_of_mind_observations";function zn(t){return`(${t} IS NOT '__top_of_mind__' OR EXISTS (
    SELECT 1 FROM sync_state AS hub_cap WHERE hub_cap.k = '${$_}' AND hub_cap.v = '1'
  ))`}var ti=`(SELECT id, rev,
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
      END AS candidate FROM sync_outbox))`,H_=`(SELECT * FROM ${ti} ORDER BY id LIMIT 1)`;var nn=t=>`CASE WHEN json_valid(o.body) THEN json_extract(o.body, '$.payload.${t}') END`,W_={kind:"o.kind",localId:"o.origin_local_id",rev:"o.entity_rev",deleted:"o.deleted",project:nn("project"),memory:nn("memory_session_id"),content:nn("content_session_id"),merged:nn("merged_into_project")};var iT=Hn("list_name");function ni(t){t.run(`CREATE TABLE IF NOT EXISTS sync_recovery_jobs (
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
    created_at_epoch INTEGER NOT NULL)`)}var gT=`(i.kind = 'observation' AND EXISTS (SELECT 1 FROM observations o
  WHERE o.id = i.origin_local_id AND o.origin_device_id IS NULL AND NOT ${zn("o.project")}))`;var ze=["observation","summary","prompt"];var It={observation:["title","subtitle","narrative","text","facts"],summary:["request","investigated","learned","completed","next_steps","notes"],prompt:["prompt_text"]};function ri(t){return t.map(e=>e?.trim()).filter(Boolean).join(`
`)}function j_(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(n=>typeof n=="string"):[typeof e=="string"?e:t]}catch{return[t]}}function si(t){return ri(It.observation.flatMap(e=>e==="facts"?j_(t.facts):[t[e]]))}function oi(t){return ri(It.summary.map(e=>t[e]))}function ii(t){return t.prompt_text?.trim()??""}var Jn={observation:{table:"observations",render:si},summary:{table:"session_summaries",render:oi},prompt:{table:"user_prompts",render:ii}},Je=8,vT=1<<Je;function ai(t){t.run(`
    CREATE TABLE IF NOT EXISTS search_vectors (
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${ze.map(e=>`'${e}'`).join(", ")})),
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
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${ze.map(e=>`'${e}'`).join(", ")})),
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
    `),!e){for(let r of ze)t.run(`INSERT INTO search_index_pages SELECT ?, id >> ${Je}, 0, 0
          FROM ${Jn[r].table} GROUP BY id >> ${Je}`,[r]);t.run(`INSERT OR IGNORE INTO search_index_pages SELECT doc_kind, doc_id >> ${Je}, 0, 0
        FROM search_vectors GROUP BY doc_kind, doc_id >> ${Je}`)}let n=(r,s,i)=>`
      INSERT INTO search_index_pages (kind, page, documents, vectors)
        VALUES (${r}, ${s} >> ${Je}, ${i==="documents"?1:0}, ${i==="vectors"?1:0})
      ON CONFLICT (kind, page) DO UPDATE SET ${i} = ${i} + 1;
    `;for(let r of["INSERT","UPDATE","DELETE"]){let s=r==="UPDATE"?["OLD","NEW"]:[r==="INSERT"?"NEW":"OLD"];t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_vectors_${r} AFTER ${r} ON search_vectors
        BEGIN ${s.map(i=>n(`${i}.doc_kind`,`${i}.doc_id`,"vectors")).join(" ")} END`),t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_failures_${r} AFTER ${r} ON search_vector_failures
        BEGIN ${s.map(i=>n(`${i}.doc_kind`,`${i}.doc_id`,"vectors")).join(" ")} END`);for(let i of ze){let{table:o}=Jn[i],a=["id",...It[i]],c=r==="UPDATE"?` OF ${a.join(", ")} ON ${o} WHEN ${a.map(_=>`NEW.${_} IS NOT OLD.${_}`).join(" OR ")}`:` ON ${o}`;t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_${i}_${r} AFTER ${r}${c}
          BEGIN ${s.map(_=>n(`'${i}'`,`${_}.id`,"documents")).join(" ")} END`)}}}).immediate();for(let e of ze){let{table:n}=Jn[e],r=["id",...It[e]],s=`DELETE FROM search_vectors WHERE doc_kind = '${e}' AND doc_id = OLD.id; DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id;`,i="UPDATE search_index_revisions SET documents = documents + 1 WHERE id = 1;",o=r.map(a=>`NEW.${a} IS NOT OLD.${a}`).join(" OR ");t.run(`
      CREATE TRIGGER IF NOT EXISTS search_vectors_${e}_delete AFTER DELETE ON ${n}
      BEGIN ${s} END;
      CREATE TRIGGER IF NOT EXISTS search_vectors_${e}_update
      AFTER UPDATE OF ${r.join(", ")} ON ${n}
      WHEN ${o}
      BEGIN ${s} END;
      CREATE TRIGGER IF NOT EXISTS search_vector_failures_${e}_delete AFTER DELETE ON ${n}
      BEGIN DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS search_vector_failures_${e}_update
      AFTER UPDATE OF ${r.join(", ")} ON ${n}
      WHEN ${o}
      BEGIN DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_insert AFTER INSERT ON ${n}
      BEGIN ${i} END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_delete AFTER DELETE ON ${n}
      BEGIN ${i} END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_update
      AFTER UPDATE OF ${r.join(", ")} ON ${n}
      WHEN ${o}
      BEGIN ${i} END;
    `)}}var ci=require("zod"),_i=["user","assistant"],wT=ci.z.enum(_i);function di(t){t.run(`
    CREATE TABLE IF NOT EXISTS transcript_segments (
      session_db_id INTEGER NOT NULL,
      prompt_number INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN (${_i.map(e=>`'${e}'`).join(", ")})),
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
  `)}var pi=5*6e4,Ei=`
  CREATE TABLE IF NOT EXISTS sync_entity_heads (
    entity_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_device_id TEXT NOT NULL,
    origin_local_id TEXT NOT NULL,
    entity_rev TEXT NOT NULL,
    operation_sha256 TEXT NOT NULL,
    deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
    updated_at_epoch INTEGER NOT NULL
  )`,ui=`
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
  )`,li=`
  CREATE TABLE IF NOT EXISTS sync_launch_exclusions (
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_local_id TEXT NOT NULL,
    through_rev TEXT NOT NULL,
    PRIMARY KEY (kind, origin_local_id)
  )`,mi=`
  CREATE TABLE IF NOT EXISTS sync_account_exclusions (
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_local_id TEXT NOT NULL,
    through_rev TEXT NOT NULL,
    owner_user_id TEXT,
    held INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (kind, origin_local_id)
  )`,w=t=>typeof t=="object"&&t!==null?JSON.stringify(t):t??null;function Ti(t){let e=[],n=[],r=new Set,s=new Set;for(let i of t){for(let o of i.files_read??[])!o||r.has(o)||(r.add(o),e.push(o));for(let o of i.files_modified??[])!o||s.has(o)||(s.add(o),n.push(o))}return{files_read:e,files_edited:n}}var X_=200,K_=1e3,Zn=`char(${[9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279].join(", ")})`,Y_=56,V_=57;function q_(t){return`session_summaries ss ${t?"JOIN":"LEFT JOIN"} sdk_sessions s ON s.memory_session_id = ss.memory_session_id`}function Qn(t){let e=Number(t);return Number.isSafeInteger(e)&&e>0?e:void 0}function er(t){return typeof t.merged_into_project=="string"&&t.merged_into_project?[t.project,t.merged_into_project]:[t.project]}function nr(t,e){return e<=0?[]:Array.from({length:e},(n,r)=>r===0?t:0)}var rr=class{db;syncOpsEnabled;onSearchDocumentSaved;statementCache=new Map;localSyncDeviceId="";constructor(e=En,n={}){this.syncOpsEnabled=n.syncOpsEnabled??!0,this.onSearchDocumentSaved=n.onSearchDocumentSaved,e instanceof tr.Database?this.db=e:(e!==":memory:"&&tt(P),this.db=new tr.Database(e)),zt(this.db,qe),Gn(this.db),Po(this.db,qe),this.initializeSchema(),this.ensureWorkerPortColumn(),this.ensurePromptTrackingColumns(),this.removeSessionSummariesUniqueConstraint(),this.addObservationHierarchicalFields(),this.makeObservationsTextNullable(),this.createUserPromptsTable(),this.ensureDiscoveryTokensColumn(),this.createPendingMessagesTable(),this.renameSessionIdColumns(),this.addFailedAtEpochColumn(),this.addOnUpdateCascadeToForeignKeys(),this.addObservationContentHashColumn(),this.addSessionCustomTitleColumn(),this.addSessionPlatformSourceColumn(),this.addObservationModelColumns(),this.ensureMergedIntoProjectColumns(),this.addObservationSubagentColumns(),this.addObservationsUniqueContentHashIndex(),this.addObservationsMetadataColumn(),this.dropDeadPendingMessagesColumns(),this.ensurePendingMessagesToolUseIdColumn(),this.dropWorkerPidColumn(),this.ensureSDKSessionsPlatformContentIdentity(),this.ensureUserPromptsSessionDbId(),this.ensurePendingMessagesSessionToolUniqueIndex(),this.ensureSyncedAtColumns(),this.ensureSyncOriginColumns(),this.ensureSyncOutbox(),this.ensureSyncEntityLedger(),this.ensureSyncRevisionTextAffinity(),this.initializeSyncHubLaunchBaseline(),this.normalizeConceptTags(),this.ensureSDKSessionsObservedColumns(),this.ensureToolUsesTable(),this.ensureCommittedToolUsesTable(),this.ensureDeletedSessionCutoffTriggers(),this.ensureTelegramWrapupsTable(),this.addDedupTables(),this.refreshUnicodeTitleNormKeys(),this.ensureReinforcementColumns(),this.ensureSessionCwdColumn(),this.dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(),this.ensureProjectNocaseIndexes(),this.ensureAdvisorCallsTable(),this.ensureSessionProjectKeySourceColumn(),this.requeuePromptsDeadLetteredForSize(),this.ensureWorkStateTable(),this.ensureDeliverablesTable(),this.ensureHookSpoolConsumedTable(),this.ensureProjectRecencyIndexes(),this.ensureViewerDateIndexes(),this.ensureSessionCatalogRecencyIndex(),this.ensureMergedIntoProjectCoveringIndexes(),this.ensureNativePromptIdentity(),this.ensureObservationFileIndex(),this.ensureHistoryReplayReceiptsTable(),this.ensurePrivatePromptTurnsTable(),this.ensureHistoryReplayProjects(),this.ensureBranchScopeColumns(),this.ensureSyncAccountExclusionsTable(),this.ensureObservationAccessColumn(),this.ensureObservationSupersededColumn(),this.ensureObservationOpensTable(),Wo(this.db),Ho(this.db,Date.now()),this.ensureSearchVectors(),this.ensureTranscriptSegments()}ensureObservationAccessColumn(){this.db.query("PRAGMA table_info(observations)").all().some(n=>n.name==="last_accessed_at_epoch")||this.db.run("ALTER TABLE observations ADD COLUMN last_accessed_at_epoch INTEGER")}ensureObservationSupersededColumn(){this.db.query("PRAGMA table_info(observations)").all().some(n=>n.name==="superseded_by")||this.db.run("ALTER TABLE observations ADD COLUMN superseded_by INTEGER"),this.db.run(`CREATE INDEX IF NOT EXISTS idx_observations_superseded_by
      ON observations(superseded_by) WHERE superseded_by IS NOT NULL`),this.db.run(`CREATE TRIGGER IF NOT EXISTS clear_superseded_by_on_delete
      AFTER DELETE ON observations BEGIN
        UPDATE observations SET superseded_by = NULL WHERE superseded_by = OLD.id;
      END`)}ensureObservationOpensTable(){this.db.run(`
      CREATE TABLE IF NOT EXISTS observation_opens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        observation_id INTEGER NOT NULL,
        opened_at_epoch INTEGER NOT NULL,
        read_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        content_session_id TEXT,
        project TEXT,
        platform_source TEXT,
        agent_id TEXT
      )
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_observation_opens_observation ON observation_opens(observation_id, opened_at_epoch)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observation_opens_opened_at ON observation_opens(opened_at_epoch)"),this.db.run(`
      CREATE TRIGGER IF NOT EXISTS forget_observation_opens AFTER DELETE ON observations BEGIN
        DELETE FROM observation_opens WHERE observation_id = OLD.id;
      END
    `)}ensureTranscriptSegments(){this.db.transaction(()=>{di(this.db)}).immediate()}ensureSearchVectors(){this.db.transaction(()=>{ai(this.db)}).immediate()}ensureHistoryReplayReceiptsTable(){this.db.run(`CREATE TABLE IF NOT EXISTS history_replay_receipts (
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
          AND json_extract(o.metadata, '$.importSource.projectId') IS NOT NULL`).all(),n=new Map;for(let s of e){let i=[s.provider,s.conversation_id,s.project_id],o=JSON.stringify(i),a=n.get(o)??{key:i,names:new Set};n.set(o,a);let c=s.memory_session_id!==null&&Ir(br(s.provider,s.conversation_id,s.project_id,s.project),s.memory_session_id);a.names.add(c?s.project:null)}let r=this.db.prepare("INSERT OR IGNORE INTO history_replay_projects VALUES (?, ?, ?, ?)");for(let{key:s,names:i}of n.values()){let[o]=i;i.size===1&&o!==null&&r.run(...s,o)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(78,new Date().toISOString())}).immediate()}ensurePrivatePromptTurnsTable(){this.db.transaction(()=>{this.db.run(`CREATE TABLE IF NOT EXISTS private_prompt_turns (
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
        ${e("files_read")} UNION ${e("files_modified")}`),this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(68,new Date().toISOString())}).immediate()}indexObservationFiles(e,n,r){let s=new Set;for(let o of[...n,...r])typeof o=="string"&&o.length>0&&s.add(o);if(s.size===0)return;let i=this.cachedStatement("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let o of s)i.run(o,e)}ensureNativePromptIdentity(){this.db.transaction(()=>{let e=this.db.query("PRAGMA table_info(user_prompts)").all();for(let n of["native_prompt_id","native_prompt_hash","workspace_sync_account","submitted_by_agent_id"])e.some(r=>r.name===n)||this.db.run(`ALTER TABLE user_prompts ADD COLUMN ${n} TEXT`);this.db.run(`CREATE TABLE IF NOT EXISTS workspace_prompt_sources (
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
        ON s.memory_session_id = o.memory_session_id ORDER BY o.id`),n=this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?");try{for(let r of Te(e)){let s=r;n.run(Ke(s.project,s.platform_source,s.title,ve(s.agent_id,s.agent_type)),s.id)}this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(65,new Date().toISOString())}finally{e.finalize(),n.finalize()}}).immediate()}getIndexColumns(e){return this.db.query(`PRAGMA index_info(${JSON.stringify(e)})`).all().map(n=>n.name)}hasUniqueIndexOnColumns(e,n){return this.db.query(`PRAGMA index_list(${e})`).all().some(s=>{if(s.unique!==1)return!1;let i=this.getIndexColumns(s.name);return i.length===n.length&&i.every((o,a)=>o===n[a])})}resolvePromptSessionDbId(e,n,r){if(n!==void 0)return n;let s=r?b(r):void 0;return s?this.db.prepare(`
        SELECT id
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
        LIMIT 1
      `).get(R,s,e)?.id??null:this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE content_session_id = ?
      ORDER BY CASE COALESCE(NULLIF(platform_source, ''), '${R}')
        WHEN '${R}' THEN 0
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_token_df_project ON token_df(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_project ON observation_dedup_candidates(project, status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_obs ON observation_dedup_candidates(observation_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Y_,new Date().toISOString())}dropWorkerPidColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(32),r=this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="worker_pid");if(!(e&&!r)){if(r)try{this.db.run("DROP INDEX IF EXISTS idx_pending_messages_worker_pid"),this.db.run("ALTER TABLE pending_messages DROP COLUMN worker_pid"),p.debug("DB","Dropped worker_pid column and its index from pending_messages")}catch(s){p.warn("DB","Failed to drop worker_pid column from pending_messages",{},s instanceof Error?s:new Error(String(s)));return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(32,new Date().toISOString())}}ensureSDKSessionsPlatformContentIdentity(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(33),n=this.hasUniqueIndexOnColumns("sdk_sessions",["content_session_id"]),r=this.hasUniqueIndexOnColumns("sdk_sessions",["platform_source","content_session_id"]),i=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(o=>o.name==="platform_source");if(!(e&&!n&&r&&i)){if(i||this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${R}'`),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${R}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),n){this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildSdkSessionsWithCompositeIdentity(e),this.db.run("COMMIT")}catch(o){this.db.run("ROLLBACK");let a=o instanceof Error?o:new Error(String(o));throw p.error("DB","Failed to rebuild sdk_sessions with composite identity, rolled back",{},a),o}finally{this.db.run("PRAGMA foreign_keys = ON")}return}this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}}rebuildSdkSessionsWithCompositeIdentity(e){this.db.run("DROP TABLE IF EXISTS sdk_sessions_new"),this.db.run(`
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
    `),this.db.run("DROP TABLE sdk_sessions"),this.db.run("ALTER TABLE sdk_sessions_new RENAME TO sdk_sessions"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}ensureUserPromptsSessionDbId(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(34);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='user_prompts'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString());return}let s=this.db.query("PRAGMA table_info(user_prompts)").all().some(c=>c.name==="session_db_id"),o=this.db.query("PRAGMA foreign_key_list(user_prompts)").all().some(c=>c.table==="sdk_sessions"&&c.from==="content_session_id");if(e&&s&&!o)return;let a=s?`COALESCE(up.session_db_id, (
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
        )`;this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildUserPromptsWithSessionDbId(e,a),this.db.run("COMMIT")}catch(c){this.db.run("ROLLBACK");let _=c instanceof Error?c:new Error(String(c));throw p.error("DB","Failed to rebuild user_prompts with session_db_id, rolled back",{},_),c}finally{this.db.run("PRAGMA foreign_keys = ON")}}rebuildUserPromptsWithSessionDbId(e,n){this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_new"),this.db.run(`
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
    `),this.db.run("DROP TABLE user_prompts"),this.db.run("ALTER TABLE user_prompts_new RENAME TO user_prompts"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_session ON user_prompts(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_claude_session ON user_prompts(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_created ON user_prompts(created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_prompt_number ON user_prompts(prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_lookup ON user_prompts(session_db_id, prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_content_lookup ON user_prompts(content_session_id, prompt_number)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString())}ensurePendingMessagesSessionToolUniqueIndex(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(35);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString());return}let r=this.hasUniqueIndexOnColumns("pending_messages",["session_db_id","tool_use_id"]);if(!(e&&r)){this.db.run("BEGIN TRANSACTION");try{this.recreatePendingSessionToolUniqueIndex(e),this.db.run("COMMIT")}catch(s){this.db.run("ROLLBACK");let i=s instanceof Error?s:new Error(String(s));throw p.error("DB","Failed to recreate ux_pending_session_tool index, rolled back",{},i),s}}}recreatePendingSessionToolUniqueIndex(e){this.db.run("DROP INDEX IF EXISTS ux_pending_session_tool"),this.db.run(`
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
    `),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString())}ensureSyncedAtColumns(){for(let e of["observations","session_summaries","user_prompts"])this.db.query(`PRAGMA table_info(${e})`).all().some(s=>s.name==="synced_at")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN synced_at INTEGER`),p.debug("DB",`Added synced_at column to ${e} table`)),this.db.run(`CREATE INDEX IF NOT EXISTS idx_${e}_unsynced ON ${e}(id) WHERE synced_at IS NULL`);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(39,new Date().toISOString())}ensureSyncOriginColumns(){for(let e of["observations","session_summaries","user_prompts"]){let n=this.db.query(`PRAGMA table_info(${e})`).all(),r=new Set(n.map(s=>s.name));r.has("origin_device_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_device_id TEXT`),p.debug("DB",`Added origin_device_id column to ${e} table`)),r.has("origin_local_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_local_id TEXT`),p.debug("DB",`Added origin_local_id column to ${e} table`)),r.has("sync_rev")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'`),p.debug("DB",`Added sync_rev column to ${e} table`)),this.db.run(`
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
    `);let e=new Set(this.db.query("PRAGMA table_info(sync_outbox)").all().map(n=>n.name));e.has("canonical_body")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN canonical_body TEXT"),e.has("operation_sha256")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN operation_sha256 TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(42,new Date().toISOString())}ensureSyncRevisionTextAffinity(){let e=[{table:"observations",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"session_summaries",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"user_prompts",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"sync_outbox",column:"rev",temporary:"rev_text_v46"}],n=(o,a)=>this.db.query(`PRAGMA table_info(${o})`).all().find(c=>c.name===a),r=o=>o?.type.trim().toUpperCase()==="TEXT";if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(46)&&e.every(o=>r(n(o.table,o.column))))return;this.db.transaction(()=>{for(let o of e){let a=this.db.query(`PRAGMA table_info(${o.table})`).all(),c=a.find(E=>E.name===o.column);if(!c)throw new Error(`schema v46: missing ${o.table}.${o.column}`);for(let E of Te(this.db.query(`
          SELECT CAST(id AS TEXT) AS row_id,
                 typeof(${o.column}) AS storage_type,
                 CAST(${o.column} AS TEXT) AS revision
          FROM ${o.table}
        `))){let d=E;if(d.storage_type==="real")throw new Error(`schema v46: ${o.table}.${o.column} row ${d.row_id} is REAL and unrecoverably rounded`);if(d.storage_type!=="integer"&&d.storage_type!=="text")throw new Error(`schema v46: ${o.table}.${o.column} row ${d.row_id} has unsupported ${d.storage_type} storage`);try{ht(d.revision,{positive:!0})}catch{throw new Error(`schema v46: ${o.table}.${o.column} row ${d.row_id} is not a positive canonical uint64 revision`)}}if(r(c))continue;if(a.some(E=>E.name===o.temporary))throw new Error(`schema v46: unexpected temporary column ${o.table}.${o.temporary}`);this.db.run(`ALTER TABLE ${o.table} ADD COLUMN ${o.temporary} TEXT NOT NULL DEFAULT '1'`),this.db.run(`UPDATE ${o.table} SET ${o.temporary} = CAST(${o.column} AS TEXT)`);let _=this.db.prepare(`
          SELECT CAST(id AS TEXT) AS row_id
          FROM ${o.table}
          WHERE ${o.temporary} <> CAST(${o.column} AS TEXT)
          LIMIT 1
        `).get();if(_)throw new Error(`schema v46: failed to copy ${o.table}.${o.column} row ${_.row_id} exactly`);this.db.run(`ALTER TABLE ${o.table} DROP COLUMN ${o.column}`),this.db.run(`ALTER TABLE ${o.table} RENAME COLUMN ${o.temporary} TO ${o.column}`)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(46,new Date().toISOString())})()}ensureSyncEntityLedger(){ni(this.db),this.db.run(Ei),this.widenSyncKindCheck("sync_entity_heads",Ei),this.db.run(ui),new Set(this.db.query("PRAGMA table_info(sync_content_outbox)").all().map(n=>n.name)).has("deleted")||(this.db.run("ALTER TABLE sync_content_outbox ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0"),this.db.run(`
        UPDATE sync_content_outbox
        SET deleted = CASE WHEN json_extract(body, '$.deleted') = 1 THEN 1 ELSE 0 END
      `)),this.widenSyncKindCheck("sync_content_outbox",ui),this.db.run("CREATE INDEX IF NOT EXISTS idx_sync_content_outbox_kind_pending ON sync_content_outbox(kind, deleted DESC, id)"),this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(44,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(45,new Date().toISOString())}widenSyncKindCheck(e,n){let r=this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(e);if(!r||r.sql.includes("'work_state'"))return;let s=this.db.query(`PRAGMA table_info(${e})`).all().map(o=>o.name).join(", "),i=`${e}_pre_work_state`;this.db.transaction(()=>{this.db.run(`DROP TABLE IF EXISTS ${i}`),this.db.run(`ALTER TABLE ${e} RENAME TO ${i}`),this.db.run(n),this.db.run(`INSERT INTO ${e} (${s}) SELECT ${s} FROM ${i}`),this.db.run(`DROP TABLE ${i}`)}).immediate(),p.info("DB",`Rebuilt ${e} to admit the work_state sync kind`)}initializeSyncHubLaunchBaseline(){let e=[{table:"observations",kind:"observation"},{table:"session_summaries",kind:"summary"},{table:"user_prompts",kind:"prompt"}],n=this.db.prepare(`
      SELECT 1 AS present FROM sqlite_master
      WHERE type = 'table' AND name = 'sync_launch_exclusions'
    `).get()!=null;this.db.run(li),this.widenSyncKindCheck("sync_launch_exclusions",li);let r=this.db.prepare("SELECT version, applied_at FROM schema_versions WHERE version = ?").get(47);if(!r){let a=Date.now();this.db.transaction(()=>{this.db.run("DELETE FROM sync_launch_exclusions");for(let{table:E,kind:d}of e)this.db.prepare(`
            INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
            SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
            FROM ${E}
            WHERE origin_device_id IS NULL
          `).run(d),this.db.prepare(`
            UPDATE ${E} SET synced_at = ?
            WHERE synced_at IS NULL AND origin_device_id IS NULL
          `).run(a);this.db.run("DELETE FROM sync_outbox"),this.db.run("DELETE FROM sync_content_outbox"),this.db.run("DELETE FROM sync_dead_letter"),this.db.run("DELETE FROM sync_state");let _=new Date(a).toISOString();this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(47,_),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,_)})();return}if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(48)&&n)return;let i=Date.parse(r.applied_at);if(!Number.isSafeInteger(i)||i<0)throw new Error(`schema v48: invalid v47 applied_at ${r.applied_at}`);this.db.transaction(()=>{for(let{table:a,kind:c}of e)this.db.prepare(`
          INSERT OR IGNORE INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
          SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
          FROM ${a}
          WHERE origin_device_id IS NULL
            AND synced_at > 0
            AND synced_at <= ?
        `).run(c,i);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,new Date().toISOString())})()}normalizeConceptTags(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(49))return;let n=0;this.db.transaction(()=>{let s=this.db.prepare(`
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
      `);for(let i of s){if(i.origin_device_id!==null)continue;let o=Xt(i.sync_rev);this.db.prepare(`
          UPDATE observations SET sync_rev = ?, synced_at = NULL
          WHERE id = ? AND origin_device_id IS NULL
        `).run(o,i.id)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(49,new Date().toISOString())})(),p.debug("DB",`Normalized prefixed concept tags in ${n} observations (v49)`)}dropDeadPendingMessagesColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(31),n=this.db.query("PRAGMA table_info(pending_messages)").all(),r=new Set(n.map(o=>o.name)),i=["retry_count","failed_at_epoch","completed_at_epoch"].filter(o=>r.has(o));if(!(e&&i.length===0)){if(i.length>0){this.db.run("BEGIN TRANSACTION");try{this.db.run("DELETE FROM pending_messages WHERE status NOT IN ('pending', 'processing')");for(let o of i)this.db.run(`ALTER TABLE pending_messages DROP COLUMN ${o}`),p.debug("DB",`Dropped dead column ${o} from pending_messages`);e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString()),this.db.run("COMMIT")}catch(o){this.db.run("ROLLBACK"),p.warn("DB","Failed to drop dead columns from pending_messages",{},o instanceof Error?o:new Error(String(o)));return}return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString())}}initializeSchema(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(4,new Date().toISOString()),this.ensureObservationsTypeCheckRemoved()}ensureObservationsTypeCheckRemoved(){if(this.db.query("SELECT 1 FROM schema_versions WHERE version = 79").get())return;let e=this.db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'observations'").get(),n=/\s*CHECK\s*\(\s*type\s+IN\s*\([^)]*\)\s*\)/i;if(!e?.sql||!n.test(e.sql)){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString());return}let r=e.sql.replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?observations["`\]]?/i,"CREATE TABLE observations_new").replace(n,""),i=this.db.query("PRAGMA table_info(observations)").all().map(c=>`"${c.name.replace(/"/g,'""')}"`).join(", "),o=this.db.query("SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'observations' AND sql IS NOT NULL").all().map(c=>c.sql),a=this.db.query("PRAGMA foreign_keys").get();this.db.run("PRAGMA foreign_keys = OFF");try{this.db.transaction(()=>{this.db.run(r),this.db.run(`INSERT INTO observations_new (${i}) SELECT ${i} FROM observations`),this.db.run(`
          UPDATE sqlite_sequence AS replacement SET seq = previous.seq
          FROM sqlite_sequence AS previous
          WHERE replacement.name = 'observations_new' AND previous.name = 'observations'
            AND replacement.seq < previous.seq
        `),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations");for(let c of o)this.db.run(c);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString())}).immediate()}finally{this.db.run(`PRAGMA foreign_keys = ${a.foreign_keys?"ON":"OFF"}`)}p.debug("DB","Removed legacy CHECK constraint from observations.type")}ensureWorkerPortColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(r=>r.name==="worker_port")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN worker_port INTEGER"),p.debug("DB","Added worker_port column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(5,new Date().toISOString())}ensurePromptTrackingColumns(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(a=>a.name==="prompt_counter")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN prompt_counter INTEGER DEFAULT 0"),p.debug("DB","Added prompt_counter column to sdk_sessions table")),this.db.query("PRAGMA table_info(observations)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE observations ADD COLUMN prompt_number INTEGER"),p.debug("DB","Added prompt_number column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN prompt_number INTEGER"),p.debug("DB","Added prompt_number column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(6,new Date().toISOString())}repairOrphanedSessionParents(e){let n=this.db.prepare(`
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
        MIN(${y("c.created_at_epoch")}),
        'completed'
      FROM ${e} c
      WHERE c.memory_session_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.memory_session_id = c.memory_session_id)
      GROUP BY c.memory_session_id
      ON CONFLICT DO NOTHING
    `),p.warn("DB",`Created ${n} stub sdk_sessions parent(s) for orphaned ${e} rows before rebuild (#3378)`))}hasMemorySessionIdOnUpdateCascade(e){return this.db.query(`PRAGMA foreign_key_list(${e})`).all().some(r=>r.table==="sdk_sessions"&&r.from==="memory_session_id"&&r.on_update==="CASCADE")}carryLiveColumnsOntoNewTable(e,n,r){let s=this.db.query(`PRAGMA table_info(${e})`).all(),i=s.filter(o=>!r.includes(o.name));for(let o of i){let a=o.type?` ${o.type}`:"",c=o.dflt_value===null||o.dflt_value===void 0?"":` DEFAULT ${o.dflt_value}`;this.db.run(`ALTER TABLE ${n} ADD COLUMN "${o.name}"${a}${c}`),p.debug("DB",`Carried ${o.name} over the ${e} rebuild (#3849)`)}return s.map(o=>o.name)}removeSessionSummariesUniqueConstraint(){if(!this.db.query("PRAGMA index_list(session_summaries)").all().some(a=>a.unique===1&&a.origin==="u")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString());return}p.debug("DB","Removing UNIQUE constraint from session_summaries.memory_session_id"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("session_summaries");let r=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","created_at","created_at_epoch"],i=this.db.query("PRAGMA table_info(session_summaries)").all().filter(a=>!r.includes(a.name));this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.db.run(`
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
    `);for(let a of i){let c=a.type?` ${a.type}`:"",_=a.dflt_value===null||a.dflt_value===void 0?"":` DEFAULT ${a.dflt_value}`;this.db.run(`ALTER TABLE session_summaries_new ADD COLUMN "${a.name}"${c}${_}`),p.debug("DB",`Carried ${a.name} over the session_summaries UNIQUE-constraint rebuild (#3890)`)}let o=[...r,...i.map(a=>a.name)].map(a=>`"${a}"`).join(", ");this.db.run(`
      INSERT INTO session_summaries_new (${o})
      SELECT ${o}
      FROM session_summaries
    `),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `),this.recreateFtsTriggersIfIndexed("session_summaries"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString()),p.debug("DB","Successfully removed UNIQUE constraint from session_summaries.memory_session_id")}addObservationHierarchicalFields(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(8))return;if(this.db.query("PRAGMA table_info(observations)").all().some(s=>s.name==="title")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString());return}p.debug("DB","Adding hierarchical fields to observations table"),this.db.run(`
      ALTER TABLE observations ADD COLUMN title TEXT;
      ALTER TABLE observations ADD COLUMN subtitle TEXT;
      ALTER TABLE observations ADD COLUMN facts TEXT;
      ALTER TABLE observations ADD COLUMN narrative TEXT;
      ALTER TABLE observations ADD COLUMN concepts TEXT;
      ALTER TABLE observations ADD COLUMN files_read TEXT;
      ALTER TABLE observations ADD COLUMN files_modified TEXT;
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString()),p.debug("DB","Successfully added hierarchical fields to observations table")}makeObservationsTextNullable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(9))return;let r=this.db.query("PRAGMA table_info(observations)").all().find(s=>s.name==="text");if(!r||r.notnull===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString());return}p.debug("DB","Making observations.text nullable"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("observations"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.db.run(`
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
    `),this.recreateFtsTriggersIfIndexed("observations"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString()),p.debug("DB","Successfully made observations.text nullable")}recreateFtsTriggersIfIndexed(e){let n=`${e}_fts`;this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").all(n).length>0&&(this.db.run(`INSERT INTO ${n}(${n}) VALUES('rebuild')`),this.db.run(e==="observations"?Vn:qn))}createUserPromptsTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(10))return;if(this.db.query("PRAGMA table_info(user_prompts)").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString());return}p.debug("DB","Creating user_prompts table"),this.db.run("BEGIN TRANSACTION"),this.db.run(`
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
    `),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString()),p.debug("DB","Successfully created user_prompts table")}ensureDiscoveryTokensColumn(){this.db.query("PRAGMA table_info(observations)").all().some(i=>i.name==="discovery_tokens")||(this.db.run("ALTER TABLE observations ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),p.debug("DB","Added discovery_tokens column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(i=>i.name==="discovery_tokens")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),p.debug("DB","Added discovery_tokens column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(11,new Date().toISOString())}createPendingMessagesTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(16))return;if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString());return}p.debug("DB","Creating pending_messages table"),this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_session ON pending_messages(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_status ON pending_messages(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_claude_session ON pending_messages(content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString()),p.debug("DB","pending_messages table created successfully")}renameSessionIdColumns(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(17))return;p.debug("DB","Checking session ID columns for semantic clarity rename");let n=0,r=(s,i,o)=>{let a=this.db.query(`PRAGMA table_info(${s})`).all(),c=a.some(E=>E.name===i);return a.some(E=>E.name===o)?!1:c?(this.db.run(`ALTER TABLE ${s} RENAME COLUMN ${i} TO ${o}`),p.debug("DB",`Renamed ${s}.${i} to ${o}`),!0):(p.warn("DB",`Column ${i} not found in ${s}, skipping rename`),!1)};r("sdk_sessions","claude_session_id","content_session_id")&&n++,r("sdk_sessions","sdk_session_id","memory_session_id")&&n++,r("pending_messages","claude_session_id","content_session_id")&&n++,r("observations","sdk_session_id","memory_session_id")&&n++,r("session_summaries","sdk_session_id","memory_session_id")&&n++,r("user_prompts","claude_session_id","content_session_id")&&n++,this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(17,new Date().toISOString()),n>0?p.debug("DB",`Successfully renamed ${n} session ID columns`):p.debug("DB","No session ID column renames needed (already up to date)")}addFailedAtEpochColumn(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(20))return;this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="failed_at_epoch")||(this.db.run("ALTER TABLE pending_messages ADD COLUMN failed_at_epoch INTEGER"),p.debug("DB","Added failed_at_epoch column to pending_messages table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(20,new Date().toISOString())}addOnUpdateCascadeToForeignKeys(){let e=!this.hasMemorySessionIdOnUpdateCascade("observations"),n=!this.hasMemorySessionIdOnUpdateCascade("session_summaries");if(!e&&!n){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString());return}p.debug("DB","Adding ON UPDATE CASCADE to FK constraints on observations and session_summaries"),this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");let r=["id","memory_session_id","project","text","type","title","subtitle","facts","narrative","concepts","files_read","files_modified","prompt_number","discovery_tokens","created_at","created_at_epoch"],s=`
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
    `,i=`
      CREATE INDEX idx_observations_sdk_session ON observations(memory_session_id);
      CREATE INDEX idx_observations_project ON observations(project);
      CREATE INDEX idx_observations_type ON observations(type);
      CREATE INDEX idx_observations_created ON observations(created_at_epoch DESC);
    `,o=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","discovery_tokens","created_at","created_at_epoch"],a=`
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
    `,c=`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `;try{e&&(this.db.run("DROP TRIGGER IF EXISTS observations_ai"),this.db.run("DROP TRIGGER IF EXISTS observations_ad"),this.db.run("DROP TRIGGER IF EXISTS observations_au"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.recreateObservationsWithCascade(s,r,i)),n&&(this.db.run("DROP TRIGGER IF EXISTS session_summaries_ai"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_ad"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_au"),this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.recreateSessionSummariesWithCascade(a,o,c)),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString()),this.db.run("COMMIT"),this.db.run("PRAGMA foreign_keys = ON"),p.debug("DB","Successfully added ON UPDATE CASCADE to FK constraints")}catch(_){throw this.db.run("ROLLBACK"),this.db.run("PRAGMA foreign_keys = ON"),_ instanceof Error?_:new Error(String(_))}}recreateObservationsWithCascade(e,n,r){this.db.run(e);let i=this.carryLiveColumnsOntoNewTable("observations","observations_new",n).map(o=>`"${o}"`).join(", ");this.db.run(`INSERT INTO observations_new (${i}) SELECT ${i} FROM observations`),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations"),this.db.run(r),this.recreateFtsTriggersIfIndexed("observations")}recreateSessionSummariesWithCascade(e,n,r){this.db.run(e);let i=this.carryLiveColumnsOntoNewTable("session_summaries","session_summaries_new",n).map(o=>`"${o}"`).join(", ");this.db.run(`INSERT INTO session_summaries_new (${i}) SELECT ${i} FROM session_summaries`),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(r),this.recreateFtsTriggersIfIndexed("session_summaries")}addObservationContentHashColumn(){if(this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="content_hash")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString());return}this.db.run("ALTER TABLE observations ADD COLUMN content_hash TEXT"),this.db.run("UPDATE observations SET content_hash = substr(hex(randomblob(8)), 1, 16) WHERE content_hash IS NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_content_hash ON observations(content_hash, created_at_epoch)"),p.debug("DB","Added content_hash column to observations table with backfill and index"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString())}addSessionCustomTitleColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(23),r=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(s=>s.name==="custom_title");e&&r||(r||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN custom_title TEXT"),p.debug("DB","Added custom_title column to sdk_sessions table")),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(23,new Date().toISOString()))}addSessionPlatformSourceColumn(){let n=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(o=>o.name==="platform_source"),s=this.db.query("PRAGMA index_list(sdk_sessions)").all().some(o=>o.name==="idx_sdk_sessions_platform_source");this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(24)&&n&&s||(n||(this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${R}'`),p.debug("DB","Added platform_source column to sdk_sessions table")),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${R}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),s||this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(24,new Date().toISOString()))}addObservationModelColumns(){let e=this.db.query("PRAGMA table_info(observations)").all(),n=e.some(s=>s.name==="generated_by_model"),r=e.some(s=>s.name==="relevance_count");n&&r||(n||this.db.run("ALTER TABLE observations ADD COLUMN generated_by_model TEXT"),r||this.db.run("ALTER TABLE observations ADD COLUMN relevance_count INTEGER DEFAULT 0"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(26,new Date().toISOString()))}ensureSDKSessionsObservedColumns(){let e=this.db.query("PRAGMA table_info(sdk_sessions)").all(),n=e.some(s=>s.name==="observed_model"),r=e.some(s=>s.name==="observed_billing");n&&r||(n||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_model TEXT"),r||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_billing TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(50,new Date().toISOString()))}ensureToolUsesTable(){zr(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(51,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(75,new Date().toISOString())}ensureDeliverablesTable(){as(this.db)}recordDeliverable(e){return cs(this.db,e)}getDeliverable(e){return _s(this.db,e)}ensureWorkStateTable(){co(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(61,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(66,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(67,new Date().toISOString())}ensureProjectRecencyIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase_recent ON observations(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_recent ON observations(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase_recent ON session_summaries(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_recent ON session_summaries(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(63,new Date().toISOString())}ensureViewerDateIndexes(){let e=y("created_at_epoch");for(let n of["observations","session_summaries","user_prompts"])this.db.run(`CREATE INDEX IF NOT EXISTS idx_${n}_created_ms ON ${n}(${e} DESC, id DESC)`)}ensureSessionCatalogRecencyIndex(){this.db.run(`CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase_recent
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
    `).get(b(e),n,r)!=null}markSessionDeleted(e,n,r){let s=Date.now();this.db.prepare(`
      INSERT INTO deleted_content_sessions
        (platform_source, content_session_id, deleted_at_epoch_ms)
      VALUES (?, ?, ?)
      ON CONFLICT(platform_source, content_session_id)
      DO UPDATE SET deleted_at_epoch_ms = MAX(deleted_at_epoch_ms, excluded.deleted_at_epoch_ms)
    `).run(b(e),n,s),r&&this.db.prepare(`
        INSERT OR IGNORE INTO deleted_memory_sessions
          (memory_session_id, deleted_at_epoch_ms)
        VALUES (?, ?)
      `).run(r,s)}isSessionDeleted(e,n){return this.getSessionDeletedAtEpochMs(e,n)!==null}getSessionDeletedAtEpochMs(e,n){return this.db.prepare(`
      SELECT deleted_at_epoch_ms FROM deleted_content_sessions
      WHERE platform_source = ? AND content_session_id = ?
    `).get(b(e),n)?.deleted_at_epoch_ms??null}isBeforeSessionDeletion(e,n,r){let s=this.getSessionDeletedAtEpochMs(e,n);return s===null?!1:!(typeof r=="number"&&Number.isFinite(r)&&r>s)}markCommittedToolUses(e){if(!e.contentSessionId)throw new Error("Committed tool uses require a content session");let n=this.cachedStatement(`
      INSERT OR IGNORE INTO committed_observation_tool_uses
      (platform_source, content_session_id, tool_use_id, committed_at_epoch_ms)
      VALUES (?, ?, ?, ?)
    `),r=b(e.platformSource),s=Date.now();this.db.transaction(()=>{for(let i of new Set(e.toolUseIds))i&&n.run(r,e.contentSessionId,i,s)})()}isHookSpoolEntryConsumed(e){return this.db.prepare("SELECT 1 FROM hook_spool_consumed WHERE entry_key = ?").get(e)!=null}markHookSpoolEntryConsumed(e,n){this.db.prepare("INSERT INTO hook_spool_consumed (entry_key, consumed_at_epoch_ms) VALUES (?, ?) ON CONFLICT(entry_key) DO UPDATE SET consumed_at_epoch_ms = excluded.consumed_at_epoch_ms").run(e,n)}clearHookSpoolEntryConsumed(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE entry_key = ?").run(e)}pruneHookSpoolConsumedMarkersBefore(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE consumed_at_epoch_ms < ?").run(e)}ensureTelegramWrapupsTable(){this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_telegram_wrapups_platform_content ON telegram_wrapups(platform_source, content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(52,new Date().toISOString())}ensureReinforcementColumns(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(n=>n.name==="reinforcement_dates")||this.db.run("ALTER TABLE observations ADD COLUMN reinforcement_dates TEXT"),e.some(n=>n.name==="last_reinforced")||this.db.run("ALTER TABLE observations ADD COLUMN last_reinforced TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(V_,new Date().toISOString())}dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(){let e=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'trigger'
        AND name IN ('observations_au', 'session_summaries_au')
        AND sql NOT LIKE '%UPDATE OF%'
    `).all().map(r=>r.name),n=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE name IN ('user_prompts_fts', 'user_prompts_ai', 'user_prompts_ad', 'user_prompts_au')
    `).all();if(e.length>0||n.length>0){this.db.run("BEGIN TRANSACTION");try{e.includes("observations_au")&&(this.db.run("DROP TRIGGER observations_au"),this.db.run(Vn)),e.includes("session_summaries_au")&&(this.db.run("DROP TRIGGER session_summaries_au"),this.db.run(qn)),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_fts"),this.db.run("COMMIT")}catch(r){throw this.db.run("ROLLBACK"),p.error("DB","Failed to scope FTS update triggers / drop user_prompts_fts, rolled back",{},r instanceof Error?r:new Error(String(r))),r}p.info("DB","Scoped FTS update triggers to indexed columns and dropped the write-only user_prompts_fts",{rescopedTriggers:e,droppedUserPromptsFts:n.length>0})}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(54,new Date().toISOString())}ensureMergedIntoProjectColumns(){this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE observations ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into ON observations(merged_into_project)"),this.db.query("PRAGMA table_info(session_summaries)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE session_summaries ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into ON session_summaries(merged_into_project)")}requeuePromptsDeadLetteredForSize(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(60))return;let n="canonical content: body exceeds % UTF-8 bytes";this.db.transaction(()=>{let r=this.db.prepare(`
        UPDATE user_prompts SET synced_at = NULL
        WHERE synced_at = -1 AND origin_device_id IS NULL
          AND CAST(id AS TEXT) IN (
            SELECT origin_local_id FROM sync_dead_letter
            WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
          )
      `).run(n);this.db.prepare(`
        DELETE FROM sync_dead_letter WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
      `).run(n),r.changes>0&&p.info("DB","Re-queued prompts quarantined for size before the cloud-sync prompt clamp",{prompts:r.changes}),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(60,new Date().toISOString())})()}ensureSessionProjectKeySourceColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(n=>n.name==="project_key_source")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN project_key_source TEXT"),p.debug("DB","Added project_key_source column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(59,new Date().toISOString())}ensureBranchScopeColumns(){for(let e of["observations","session_summaries"]){let n=this.db.query(`PRAGMA table_info(${e})`).all();n.some(r=>r.name==="branch")||this.db.run(`ALTER TABLE ${e} ADD COLUMN branch TEXT`),n.some(r=>r.name==="commit_sha")||this.db.run(`ALTER TABLE ${e} ADD COLUMN commit_sha TEXT`)}this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_commit ON observations(project, commit_sha) WHERE commit_sha IS NOT NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_session_summaries_project_commit ON session_summaries(project, commit_sha) WHERE commit_sha IS NOT NULL"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(81,new Date().toISOString())}ensureSyncAccountExclusionsTable(){this.db.run(mi);let e=this.db.query("PRAGMA table_info(sync_account_exclusions)").all();e.some(n=>n.name==="owner_user_id")||this.db.run("ALTER TABLE sync_account_exclusions ADD COLUMN owner_user_id TEXT"),e.some(n=>n.name==="held")||this.db.run("ALTER TABLE sync_account_exclusions ADD COLUMN held INTEGER NOT NULL DEFAULT 0")}ensureSessionCwdColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(n=>n.name==="cwd")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN cwd TEXT"),p.debug("DB","Added cwd column to sdk_sessions table (#2864)")),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_cwd ON sdk_sessions(cwd)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(53,new Date().toISOString())}ensureProjectNocaseIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase ON observations(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase ON observations(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase ON session_summaries(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase ON session_summaries(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase ON sdk_sessions(project COLLATE NOCASE)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(55,new Date().toISOString())}ensureAdvisorCallsTable(){this.db.run(`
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
    `).run(e.sessionDbId,e.contentSessionId,e.project,e.platformSource,e.toolUseId,e.advisorModel??null,e.cwd??null,e.lastUserMessage??null,e.transcriptPath??null,e.transcriptByteOffset??null,e.advice,e.occurredAtEpoch,n.toISOString(),n.getTime());return r.changes>0?{id:Number(r.lastInsertRowid),inserted:!0}:{id:this.db.prepare("SELECT id FROM advisor_calls WHERE tool_use_id = ?").get(e.toolUseId)?.id??0,inserted:!1}}getAdvisorCalls(e,n,r,s){let i="SELECT * FROM advisor_calls",o=[],a=[];r?(a.push("project COLLATE NOCASE = ?"),o.push(r)):(a.push("project != ?"),o.push(et)),s&&(a.push("platform_source = ?"),o.push(s)),i+=` WHERE ${a.join(" AND ")}`,i+=" ORDER BY occurred_at_epoch DESC LIMIT ? OFFSET ?",o.push(n+1,e);let c=this.db.prepare(i).all(...o);return{items:c.slice(0,n),hasMore:c.length>n,offset:e,limit:n}}getAdvisorCallById(e){return this.db.prepare("SELECT * FROM advisor_calls WHERE id = ?").get(e)??null}addObservationSubagentColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(27),n=this.db.query("PRAGMA table_info(observations)").all(),r=n.some(o=>o.name==="agent_type"),s=n.some(o=>o.name==="agent_id");r||this.db.run("ALTER TABLE observations ADD COLUMN agent_type TEXT"),s||this.db.run("ALTER TABLE observations ADD COLUMN agent_id TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_type ON observations(agent_type)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_id ON observations(agent_id)");let i=this.db.query("PRAGMA table_info(pending_messages)").all();if(i.length>0){let o=i.some(c=>c.name==="agent_type"),a=i.some(c=>c.name==="agent_id");o||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_type TEXT"),a||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_id TEXT")}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(27,new Date().toISOString())}ensurePendingMessagesToolUseIdColumn(){if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString());return}this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="tool_use_id")||this.db.run("ALTER TABLE pending_messages ADD COLUMN tool_use_id TEXT"),this.db.run("BEGIN TRANSACTION");try{this.dedupePendingMessagesByToolUseId(),this.db.run("COMMIT")}catch(s){this.db.run("ROLLBACK");let i=s instanceof Error?s:new Error(String(s));throw p.error("DB","Failed to de-dupe pending_messages by tool_use_id, rolled back",{},i),s}}dedupePendingMessagesByToolUseId(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString())}addObservationsUniqueContentHashIndex(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(29))return;let n=this.db.query("PRAGMA table_info(observations)").all(),r=n.some(i=>i.name==="memory_session_id"),s=n.some(i=>i.name==="content_hash");if(!r||!s){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString());return}this.db.run("BEGIN TRANSACTION");try{this.dedupeObservationsByContentHash(),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK");let o=i instanceof Error?i:new Error(String(i));throw p.error("DB","Failed to de-dupe observations by content_hash, rolled back",{},o),i}}dedupeObservationsByContentHash(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString())}addObservationsMetadataColumn(){this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="metadata")||(this.db.run("ALTER TABLE observations ADD COLUMN metadata TEXT"),p.debug("DB","Added metadata column to observations table (#2116)")),this.db.run(`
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
      `).run(n,e),n&&this.requeuePromptSync(e)})()}enqueueMutationOp(e,n){if(!this.syncOpsEnabled)return;let r=JSON.parse(JSON.stringify(n));if(r.op==="set_prompt_session"){let s=r.target;s?.origin_device_id===null&&(s.origin_device_id="self")}$n(r),n.op==="set_prompt_session"&&this.cachedStatement(`
        DELETE FROM sync_outbox
        WHERE json_valid(body)
          AND json_extract(body, '$.op') = 'set_prompt_session'
          AND json_extract(body, '$.target.origin_device_id') IS ?
          AND json_extract(body, '$.target.origin_local_id') = ?
      `).run(n.target?.origin_device_id??null,String(n.target?.origin_local_id??"")),this.cachedStatement(`
      INSERT INTO sync_outbox (op_uuid, rev, body, created_at_epoch)
      VALUES (?, ?, ?, ?)
    `).run((0,ke.randomUUID)(),String(e),JSON.stringify(n),Date.now())}requeuePromptSync(e){if(!this.syncOpsEnabled)return;let n=this.cachedStatement(`
      SELECT memory_session_id, project, content_session_id, platform_source
      FROM sdk_sessions WHERE id = ?
    `).get(e);if(!n?.memory_session_id)return;this.db.transaction(()=>{let s=this.cachedStatement(`
        SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
      `).all(e);if(s.length===0)return;let i=this.cachedStatement(`
        UPDATE user_prompts SET sync_rev = ?, synced_at = NULL
        WHERE id = ? AND origin_device_id IS NULL
      `);for(let o of s){let a=Xt(o.sync_rev);i.run(a,o.id),this.enqueueMutationOp(a,{op:"set_prompt_session",target:{origin_device_id:null,origin_local_id:o.id},fields:{memory_session_id:n.memory_session_id,project:n.project,content_session_id:n.content_session_id,platform_source:n.platform_source}})}})()}markSessionCompleted(e){let n=Date.now(),r=new Date(n).toISOString();this.db.prepare(`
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
        `).run(n,e),this.requeuePromptSync(e)})(),p.info("DB","Registered memory_session_id before storage (FK fix)",{sessionDbId:e,newId:n})):s.memory_session_id!==n&&p.debug("DB","Keeping the registered memory_session_id",{sessionDbId:e,registered:s.memory_session_id,offered:n}),typeof r=="number"&&s.worker_port!==r&&this.db.prepare(`
        UPDATE sdk_sessions SET worker_port = ? WHERE id = ?
      `).run(r,e),s.memory_session_id??n}getProjectReadKeys(e){return Mt(this.db,e)}getAllProjects(e){let n=e?b(e):void 0,r=`
      SELECT DISTINCT project
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND ${Ae("project").sql}
    `,s=[...Ae("project").params];return n&&(r+=" AND COALESCE(platform_source, ?) = ?",s.push(R,n)),r+=" ORDER BY project ASC",this.db.prepare(r).all(...s).map(o=>o.project)}getProjectCatalog(e=!1,{foldMerged:n=!1}={}){let r=this.db.prepare(`
      SELECT
        COALESCE(platform_source, '${R}') as platform_source,
        project,
        ${e?"cwd,":""}
        MAX(${y("started_at_epoch")}) as latest_epoch
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND ${Ae("project").sql}
      GROUP BY COALESCE(platform_source, '${R}'), project${e?", cwd":""}
      ORDER BY latest_epoch DESC
    `).all(...Ae("project").params),s=[],i=new Set,o=new Map,a=new Map,c=E=>E;if(n){let E=Mr(this.db),d=new Map(r.map(u=>[te(u.project),u.project]).reverse());c=u=>{let m=E(u);return m===u?u:d.get(te(m))??m}}for(let E of r){let d=b(E.platform_source),u=c(E.project),m=o.get(d);if(m||o.set(d,m=new Set),m.add(u),E.cwd){let f=a.get(E.project);f||a.set(E.project,f=new Set),f.add(E.cwd)}i.has(u)||(i.add(u),s.push(u))}let _=kr([...o.keys()]);return{projects:s,sources:_,...e&&{checkoutPathsByProject:Object.fromEntries([...a].map(([E,d])=>[E,[...d]])),projectMerges:this.db.query(`
          SELECT DISTINCT project AS source, merged_into_project AS target FROM observations
          WHERE merged_into_project COLLATE NOCASE >= ''
          UNION
          SELECT DISTINCT project, merged_into_project FROM session_summaries
          WHERE merged_into_project COLLATE NOCASE >= ''
        `).all()},projectsBySource:Object.fromEntries(_.map(E=>[E,[...o.get(E)??[]]]))}}getSessionCatalog(e={}){let n=Math.min(Math.max(Math.trunc(e.limit??X_),1),K_),r=Math.max(Math.trunc(e.offset??0),0),s=`
      SELECT
        s.id AS session_row_id,
        s.content_session_id,
        s.project,
        COALESCE(s.platform_source, '${R}') as platform_source,
        s.custom_title,
        -- Compare in milliseconds because imported summaries can use seconds.
        -- The index's rowid order breaks ties without a per-session sort.
        (
          SELECT TRIM(ss.request, ${Zn})
          FROM session_summaries ss
          WHERE ss.memory_session_id = s.memory_session_id
            AND TRIM(ss.request, ${Zn}) != ''
            AND ${y("ss.created_at_epoch")} = (
              SELECT MAX(${y("newest.created_at_epoch")})
              FROM session_summaries newest
              WHERE newest.memory_session_id = s.memory_session_id
                AND TRIM(newest.request, ${Zn}) != ''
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
    `,i=`
      FROM sdk_sessions s
      WHERE s.project IS NOT NULL AND s.project != ''
        AND ${Ae("s.project").sql}
    `,o=[...Ae("s.project").params],a="";e.platformSource&&(a=` AND COALESCE(s.platform_source, '${R}') = ?`,o.push(b(e.platformSource)));let c=e.project,_=()=>{let d=c?Mt(this.db,[c],{includeStoredSpellings:!1}):[],u=c?Z("s",d.length?d:[c],{includeMerged:!1}):null,m=`${i}${a}${u?` AND ${u.sql}`:""}`,f=[...o,...u?.params??[]],S=this.db.prepare(`
        SELECT s.id, s.started_at_epoch
        ${m}
          AND s.started_at_epoch >= ? AND s.started_at_epoch < ?
        ORDER BY s.started_at_epoch DESC, s.id DESC LIMIT ?
      `),g=(N,T)=>S.all(...f,N,T,r+n+1),L=[...g(F,Number.MAX_SAFE_INTEGER),...g(Number.MIN_SAFE_INTEGER,F)].sort((N,T)=>G(T.started_at_epoch)-G(N.started_at_epoch)||T.id-N.id).slice(r,r+n+1).map(N=>N.id);if(L.length===0)return[];let C=new Map(this.db.prepare(`${s}
        FROM sdk_sessions s WHERE s.id IN (${L.map(()=>"?").join(",")})
      `).all(...L).map(({session_row_id:N,...T})=>[N,T])),U=L.flatMap(N=>C.get(N)??[]);if(c&&d.length>1){let N=te(c);for(let T of U)te(T.project)!==N&&(T.merged_into_project=c)}return U},E=this.db.transaction(_)();return{sessions:E.slice(0,n).map(d=>({...d,first_prompt:ko(d.first_prompt)})),hasMore:E.length>n}}getUserPromptById(e){return this.db.prepare(`
      SELECT
        up.*,
        s.memory_session_id,
        s.project,
        COALESCE(s.platform_source, '${R}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ?
    `).get(e)}findRecentDuplicateUserPrompt(e,n,r,s){return vo(this.db,e,we(n),r,this.resolvePromptSessionDbId(e,s)??void 0)}getRecentSessionsWithStatus(e,n=3,r,s=this.getProjectReadKeys([e])){let i=Z("s",s.length?s:[e],{includeMerged:!1}),o=[...i.params],a="";r&&(a=`AND COALESCE(NULLIF(s.platform_source, ''), '${R}') = ?`,o.push(b(r))),o.push(n);let c=`?${o.length}`;return this.db.prepare(`
      WITH scoped AS NOT MATERIALIZED (
        SELECT s.id, s.started_at_epoch
        FROM sdk_sessions s
        WHERE ${i.sql} AND s.memory_session_id IS NOT NULL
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
        SELECT id FROM (SELECT id FROM scoped WHERE started_at_epoch >= ${F}
          ORDER BY started_at_epoch DESC, id DESC LIMIT ${c})
        UNION ALL
        SELECT id FROM (SELECT id FROM scoped WHERE started_at_epoch < ${F}
          ORDER BY started_at_epoch DESC, id DESC LIMIT ${c})
      )
      ORDER BY ${y("s.started_at_epoch")} DESC, s.id DESC
      LIMIT ${c}
    `).all(...o).reverse()}getObservationsForSession(e,n,r){let s=[e],i="";n&&(i=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions s
          WHERE s.memory_session_id = observations.memory_session_id
            AND COALESCE(NULLIF(s.platform_source, ''), '${R}') = ?
        )
      `,s.push(b(n)));let o=r?Z("observations",r,{includeMerged:!0}):null;return o&&s.push(...o.params),this.db.prepare(`
      SELECT title, subtitle, type, prompt_number
      FROM observations
      WHERE memory_session_id = ?
      ${i}
      ${o?`AND ${o.sql}`:""}
      ORDER BY ${y("created_at_epoch")} ASC, id ASC
    `).all(...s)}reconfirmationWatches=new Set;watchReconfirmations(){let e=new Set;return this.reconfirmationWatches.add(e),{has:n=>e.has(n),stop:()=>{this.reconfirmationWatches.delete(e)}}}markObservationSuperseded(e,n){return e<n?this.db.query(`
      UPDATE observations SET superseded_by = ?
      WHERE id = ? AND superseded_by IS NULL
        AND substr(observations.memory_session_id, 1, 7) <> 'manual-'
        AND observations.type NOT IN ('security_alert', 'security_note')
        AND EXISTS (
          SELECT 1 FROM observations newer WHERE newer.id = ?
            AND newer.superseded_by IS NULL
            AND newer.project COLLATE NOCASE = observations.project
            AND newer.branch IS observations.branch
            AND (${Xe("newer")} = ${Xe("observations")})
            AND ${it("newer")} = ${it("observations")}
        )
    `).run(n,e,n).changes===1:!1}findSupersedeCandidates(e){if(!Number.isSafeInteger(e.limit)||e.limit<=0)return[];let n=y("o.created_at_epoch"),r=e.isSubagent?`NOT ${Xe("o")}`:Xe("o");return this.db.query(`
      SELECT o.* FROM observations o
      WHERE o.project COLLATE NOCASE = ? AND o.branch IS ?
        AND substr(o.memory_session_id, 1, 7) <> 'manual-'
        AND o.type NOT IN ('security_alert', 'security_note')
        AND ${r}
        AND ${it("o")} = (SELECT ${it("fresh")} FROM observations fresh WHERE fresh.id = ?)
        AND o.superseded_by IS NULL AND o.id <> ? AND o.id < ? AND ${n} <= ?
      ORDER BY o.id IN (
        SELECT observation_id FROM observation_files WHERE path IN (SELECT value FROM json_each(?))
      ) DESC, (o.title COLLATE NOCASE IS ?) DESC,
        o.type IN (${Rn.map(()=>"?").join(", ")}) DESC, ${n} DESC, o.id DESC
      LIMIT ?
    `).all(e.project,e.branch||null,e.excludeId,e.excludeId,e.maxId,e.maxCreatedAtEpoch,JSON.stringify(e.filesModified??[]),e.title??"",...Rn,e.limit)}listSupersededObservations({project:e,limit:n=20,offset:r=0}={}){let s="o.superseded_by IS NOT NULL"+(e?" AND o.project COLLATE NOCASE = ?":""),i=e?[e]:[],o=Number.isSafeInteger(n)?Math.min(100,Math.max(1,n)):20,a=Number.isSafeInteger(r)?Math.max(0,r):0;return this.db.transaction(()=>{let{total:c}=this.db.query(`SELECT COUNT(*) AS total FROM observations o WHERE ${s}`).get(...i);return{items:this.db.query(`
        SELECT o.*, r.title AS superseded_by_title
        FROM observations o LEFT JOIN observations r ON r.id = o.superseded_by
        WHERE ${s}
        ORDER BY ${y("o.created_at_epoch")} DESC, o.id DESC
        LIMIT ? OFFSET ?
      `).all(...i,o,a),total:c}})()}clearSupersededIfSet(e){for(let n of this.reconfirmationWatches)n.add(e);return this.cachedStatement("UPDATE observations SET superseded_by = NULL WHERE id = ? AND superseded_by IS NOT NULL").run(e).changes===1}restoreSupersededObservation(e){return this.db.transaction(()=>{let n=this.db.query("SELECT project, superseded_by FROM observations WHERE id = ?").get(e);return n?{found:!0,restored:this.clearSupersededIfSet(e),project:n.project}:{found:!1,restored:!1,project:null}}).immediate()}getObservationById(e,n){let r=[e];n&&r.push(b(n));let s=this.db.prepare(`
      SELECT o.*, s.platform_source
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.id = ?
      ${n?`AND COALESCE(NULLIF(s.platform_source, ''), '${R}') = ?`:""}
    `).get(...r);return s&&at(s)}upsertToolUse(e){return Jr(this.db,e)}isToolUseLinkedToObservation(e,n,r){return Qr(this.db,e,n,r)}linkToolUsesToObservation(e){return Zr(this.db,e)}getToolUsesByIds(e,n={}){return es(this.db,e,n)}queryToolUses(e={}){return rs(this.db,e)}getToolUseObservations(e){return Ln(this.db,e)}getCapturedToolUseIds(e){return ts(this.db,e)}getScriptCallObservations(e){return ns(this.db,e)}queryToolUseIndex(e={}){return ss(this.db,e)}appendWorkStateEntry(e){let n=_o(this.db,e);return Ne({projects:[e.project]},"appendWorkStateEntry","additive",{kinds:["work_state"],workStateLists:[e.listName]}),n}setLocalSyncDeviceId(e){this.localSyncDeviceId=e}getLocalSyncDeviceId(){return this.localSyncDeviceId}getWorkStateEntries(e,n,r=e){return ao(Eo(this.db,this.getProjectReadKeys(e),n,this.localSyncDeviceId),r)}countToolUses(e={}){return is(this.db,e)}recordObservationAccess(e,n={}){let r=[...new Set(e.filter(c=>Number.isSafeInteger(c)&&c>0))];if(r.length===0)return 0;let s=n.atEpochMs??Date.now(),i=n.readId??(0,ke.randomUUID)(),o=c=>typeof c=="string"&&c.trim()?c.trim():null,a=this.db.query("PRAGMA busy_timeout").get()?.timeout??Nt;this.db.run("PRAGMA busy_timeout = 0");try{return this.db.transaction(()=>{let c=new Set(this.db.prepare("SELECT id FROM observations WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(r)).map(d=>d.id)),_=this.db.prepare(`
          INSERT INTO observation_opens
            (observation_id, opened_at_epoch, read_id, position, content_session_id, project, platform_source, agent_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `),E=0;for(let d of r)c.has(d)&&_.run(d,s,i,E++,o(n.contentSessionId),o(n.project),o(n.platformSource),o(n.agentId));return this.db.prepare(`
          UPDATE observations
          SET relevance_count = COALESCE(relevance_count, 0) + 1,
              last_accessed_at_epoch = ?
          WHERE id IN (SELECT value FROM json_each(?))
        `).run(s,JSON.stringify(r)).changes}).immediate()}finally{this.db.run(`PRAGMA busy_timeout = ${Number.isSafeInteger(a)&&a>=0?a:Nt}`)}}getObservationsByIds(e,n={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s,type:i,concepts:o,files:a,hasToolError:c,omitMetadata:_}=n,E=Qn(n.limit),d=r==="relevance",u=r==="date_asc"?"ASC":"DESC",m=d?"":`ORDER BY ${y("o.created_at_epoch")} ${u}, o.id ${u}`,f=E&&!d?"LIMIT ?":"",S=[JSON.stringify(e)],g=[];n.excludeSuperseded&&g.push("o.superseded_by IS NULL");let L=rt("o",{...n,defaultExclusion:n.viewerSearch===!0},{includeMerged:!0});L&&(g.push(L.sql),S.push(...L.params));let C=Fe("o.commit_sha",n.branchScope);if(C&&(g.push(C.sql),S.push(...C.params)),s&&(g.push(`COALESCE(NULLIF(s.platform_source, ''), '${R}') = ?`),S.push(b(s))),i)if(Array.isArray(i)){let l=i.map(()=>"?").join(",");g.push(`o.type IN (${l})`),S.push(...i)}else g.push("o.type = ?"),S.push(i);if(o){let l=Array.isArray(o)?o:[o],A=l.map(()=>`EXISTS (SELECT 1 FROM json_each(${hn}) WHERE type = 'text' AND value = ?)`);A.length>0&&(S.push(...l),g.push(`(${A.join(" OR ")})`))}if(a){let l=Array.isArray(a)?a:[a],A=H=>`CASE WHEN json_valid(${H}) THEN CASE WHEN json_type(${H}) = 'array' THEN ${H} ELSE '[]' END ELSE '[]' END`,v=l.map(()=>`(EXISTS (SELECT 1 FROM json_each(${A("o.files_read")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM json_each(${A("o.files_modified")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\'))`);v.length>0&&(l.forEach(H=>{let oe=H.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");S.push(`%${oe}%`,`%${oe}%`)}),g.push(`(${v.join(" OR ")})`))}c===!0&&g.push(gn("o"));let U=g.length>0?`WHERE o.id IN (SELECT value FROM json_each(?)) AND ${g.join(" AND ")}`:"WHERE o.id IN (SELECT value FROM json_each(?))";f&&S.push(E);let T=this.db.prepare(`
      SELECT o.*, s.platform_source
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      ${U}
      ${m}
      ${f}
    `).all(...S).map(l=>{let{metadata:A,...v}=at(l);return{...v,...!_&&{metadata:A},...yt(A)}});if(!d)return T;let k=new Map(T.map(l=>[l.id,l])),D=e.map(l=>k.get(l)).filter(l=>!!l);return E?D.slice(0,E):D}getSummaryForSession(e,n,r){let s=[e],i="";n&&(i=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions sdk
          WHERE sdk.memory_session_id = session_summaries.memory_session_id
            AND COALESCE(NULLIF(sdk.platform_source, ''), '${R}') = ?
        )
      `,s.push(b(n)));let o=r?Z("session_summaries",r,{includeMerged:!0}):null;return o&&s.push(...o.params),this.db.prepare(`
      SELECT
        request, investigated, learned, completed, next_steps,
        files_read, files_edited, notes, prompt_number, created_at,
        created_at_epoch
      FROM session_summaries
      WHERE memory_session_id = ?
      ${i}
      ${o?`AND ${o.sql}`:""}
      ORDER BY ${y("created_at_epoch")} DESC, id DESC
      LIMIT 1
    `).get(...s)||null}getSessionById(e){return this.db.prepare(`
      SELECT id, content_session_id, memory_session_id, project,
             COALESCE(platform_source, '${R}') as platform_source,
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
    `).get(R,b(n),e)?.id??null}claimTelegramWrapup({platformSource:e,contentSessionId:n,project:r,routeKey:s,summaryCreatedAtEpoch:i}){let o=Date.now();return this.db.prepare(`
      INSERT OR IGNORE INTO telegram_wrapups
      (platform_source, content_session_id, project, route_key, summary_created_at_epoch, status, claimed_at_epoch, sent_at_epoch)
      VALUES (?, ?, ?, ?, ?, 'claimed', ?, NULL)
    `).run(b(e),n,r,s,i,o).changes===1?!0:this.db.prepare(`
      UPDATE telegram_wrapups
      SET summary_created_at_epoch = ?, claimed_at_epoch = ?, sent_at_epoch = NULL
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
        AND claimed_at_epoch <= ?
    `).run(i,o,b(e),n,r,s,o-pi).changes===1}markTelegramWrapupSent({platformSource:e,contentSessionId:n,project:r,routeKey:s}){this.db.prepare(`
      UPDATE telegram_wrapups
      SET status = 'sent', sent_at_epoch = ?
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(Date.now(),b(e),n,r,s)}releaseTelegramWrapupClaim({platformSource:e,contentSessionId:n,project:r,routeKey:s}){this.db.prepare(`
      DELETE FROM telegram_wrapups
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(b(e),n,r,s)}setSessionObservedMetadata(e,n,r){this.db.prepare(`
      UPDATE sdk_sessions
      SET observed_model = COALESCE(?, observed_model),
          observed_billing = COALESCE(?, observed_billing)
      WHERE id = ?
    `).run(n||null,r||null,e)}getSdkSessionsBySessionIds(e,n=[]){if(e.length===0&&n.length===0)return[];let r=[...new Set(e),...new Set(n)],s=new Map;for(let i=0;i<r.length;i+=500){let o=r.slice(i,i+500),a=o.filter(d=>typeof d=="string"),c=o.filter(d=>typeof d=="number"),_=[];a.length&&_.push(`memory_session_id IN (${a.map(()=>"?").join(",")})`),c.length&&_.push(`id IN (SELECT session_db_id FROM user_prompts WHERE id IN (${c.map(()=>"?").join(",")}))`);let E=this.db.prepare(`
        SELECT id, content_session_id, memory_session_id, project,
               COALESCE(platform_source, '${R}') as platform_source,
               user_prompt, custom_title,
               started_at, started_at_epoch, completed_at, completed_at_epoch, status
        FROM sdk_sessions
        WHERE ${_.join(" OR ")}
        ORDER BY started_at_epoch DESC
      `);for(let d of E.all(...o))s.set(d.id,d)}return[...s.values()].sort((i,o)=>G(o.started_at_epoch)-G(i.started_at_epoch)||o.id-i.id)}getPromptNumberFromUserPrompts(e,n,r,s={}){let i=this.resolvePromptSessionDbId(e,n),o=i!==null?"session_db_id = ?":"content_session_id = ?",a=i!==null?i:e,c;if(r!==void 0&&r<F&&(r*=1e3),r!==void 0?c=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${o} AND ${y("created_at_epoch")} <= ?
      `).get(a,r).count:c=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${o}
      `).get(a).count,i!==null&&s.includePrivateTurns!==!1){let _=r!==void 0?this.db.prepare(`SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ? AND ${y("created_at_epoch")} <= ?`).get(i,r):this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ?").get(i);c=Math.max(c,_.count)}return c}savePrivatePromptTurn(e,n,r){return this.db.transaction(()=>{let s=r!=null&&Number.isSafeInteger(r)&&r>0?r:Date.now(),i=this.db.prepare("SELECT prompt_number FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch = ?").get(n,s);if(i)return i.prompt_number;let o=this.getPromptNumberFromUserPrompts(e,n)+1;return this.db.prepare("INSERT OR IGNORE INTO private_prompt_turns(session_db_id, prompt_number, created_at_epoch) VALUES (?, ?, ?)").run(n,o,s),this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as n FROM private_prompt_turns WHERE session_db_id = ?").get(n).n}).immediate()}hasPrivatePromptTurnAfter(e,n){return this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number > ? LIMIT 1").get(e,n)!==null}latestPromptTurnBoundaryAt(e){return this.db.prepare(`
      SELECT MAX(at) AS at FROM (
        SELECT MAX(${y("created_at_epoch")}) AS at FROM user_prompts WHERE session_db_id = ?
        UNION ALL
        SELECT MAX(${y("created_at_epoch")}) AS at FROM private_prompt_turns WHERE session_db_id = ?
      )
    `).get(e,e)?.at??null}getMainThreadPrompts(e,n){let r=this.resolvePromptSessionDbId(e,void 0,n);return r===null?null:Uo(this.db,r)}getLatestPromptTextFromUserPrompts(e,n){let r=this.resolvePromptSessionDbId(e,n),s=r!==null?"session_db_id = ?":"content_session_id = ?",i=r!==null?r:e;return this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE ${s}
        AND prompt_text IS NOT NULL
        AND length(trim(prompt_text)) > 0
      ORDER BY prompt_number DESC, created_at_epoch DESC
      LIMIT 1
    `).get(i)?.prompt_text??null}getNewestCapturedActivityEpoch(){return this.db.prepare(`
      SELECT MAX(newest) AS newest FROM (
        SELECT MAX(created_at_epoch) AS newest FROM user_prompts
          WHERE origin_device_id IS NULL AND created_at_epoch >= ${F}
        UNION ALL
        SELECT MAX(created_at_epoch) * 1000 AS newest FROM user_prompts
          WHERE origin_device_id IS NULL AND created_at_epoch < ${F}
        UNION ALL
        SELECT MAX(created_at_epoch) AS newest FROM tool_uses
          WHERE created_at_epoch >= ${F}
        UNION ALL
        SELECT MAX(created_at_epoch) * 1000 AS newest FROM tool_uses
          WHERE created_at_epoch < ${F}
      )
    `).get()?.newest??null}createSDKSession(e,n,r,s,i,o){let a=new Date,c=a.getTime(),_=i?b(i):R;if(this.isBeforeSessionDeletion(_,e,o))throw new Error("session_deleted");let E=we(r);return s&&this.validateSetTitleMutation(e,_,s),this.db.transaction(()=>{let d=this.db.prepare(`
        SELECT id, platform_source
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
      `).get(R,_,e);if(d){if(n&&this.db.prepare(`
            UPDATE sdk_sessions SET project = ?
            WHERE id = ? AND (project IS NULL OR project = '' OR (project = 'unknown' AND cwd IS NULL))
          `).run(n,d.id),E&&E!==Rt&&this.db.prepare(`
            UPDATE sdk_sessions SET user_prompt = ?
            WHERE id = ? AND (user_prompt IS NULL OR user_prompt = '' OR user_prompt = ?)
          `).run(E,d.id,Rt),s){let m=this.db.prepare("SELECT custom_title FROM sdk_sessions WHERE id = ?").get(d.id);m&&m.custom_title===null&&(this.db.prepare(`
              UPDATE sdk_sessions SET custom_title = ?
              WHERE id = ? AND custom_title IS NULL
            `).run(s,d.id),this.enqueueSetTitleOp(e,_,s))}return d.id}let u=this.db.prepare(`
        INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title, started_at, started_at_epoch, status)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'active')
      `).run(e,n,_,E,s||null,a.toISOString(),c);return s&&this.enqueueSetTitleOp(e,_,s),Number(u.lastInsertRowid)}).immediate()}setSessionCwd(e,n,r){n.trim()&&this.db.prepare("UPDATE sdk_sessions SET cwd = ?, project_key_source = ? WHERE id = ? AND cwd IS NULL").run(n,r??null,e)}getSessionCwd(e){return this.db.prepare("SELECT cwd FROM sdk_sessions WHERE id = ?").get(e)?.cwd??null}getRecordedFolderForConversation(e,n){let r=this.db.prepare("SELECT cwd FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?").get(e,n);return r?{sessionIsRecorded:!0,recordedFolder:r.cwd??null}:{sessionIsRecorded:!1,recordedFolder:null}}enqueueSetTitleOp(e,n,r){let s=this.validateSetTitleMutation(e,n,r);this.enqueueMutationOp("1",s)}validateSetTitleMutation(e,n,r){let s={op:"set_title",target:{content_session_id:e,platform_source:n},fields:{custom_title:r}};return $n(s),s}promptCommitted(e,n,r){if(this.db.inTransaction)return;this.notifySearchDocumentSaved("prompt",r);let s=n===null?null:this.db.prepare("SELECT project FROM sdk_sessions WHERE id = ?").get(n);Ne(s?{projects:[s.project]}:"all",e,"additive",{kinds:["prompt"]})}saveUserPrompt(e,n,r,s,i,o,a,c){let _=new Date(a??Date.now()),E=_.getTime(),d=we(r),u=this.resolvePromptSessionDbId(e,s),f=this.db.prepare(`
      INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, native_prompt_id, native_prompt_hash, submitted_by_agent_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(u,e,n,d,_.toISOString(),E,i??null,o??null,c??null),S=Number(f.lastInsertRowid);return this.promptCommitted("saveUserPrompt",u,S),S}hasNativePrompt(e,n,r){return!!this.db.prepare(`SELECT 1 FROM user_prompts
      WHERE session_db_id = ? AND prompt_number = ? AND native_prompt_id = ?`).get(e,n,r)}localOpenCodePrompt(e,n){return this.db.prepare(`SELECT p.id, p.prompt_number, p.native_prompt_hash
      FROM user_prompts p JOIN sdk_sessions s ON s.id = p.session_db_id
      WHERE p.session_db_id = ? AND p.native_prompt_id = ? AND p.origin_device_id IS NULL
        AND s.platform_source = 'opencode'`).get(e,n)}nativePromptHash(e){return(0,ke.createHash)("sha256").update(Ye(e).trim()).digest("hex")}saveNativeUserPrompt(e,n,r,s,i=s,o={}){if(!r||r.length>256||/[\s\x00-\x1f\x7f]/.test(r))throw new Error("Invalid native prompt identity");let a=we(s),c=this.nativePromptHash(i),_=this.db.transaction(()=>{let d=this.db.prepare(`SELECT id, prompt_number, native_prompt_hash FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id = ?`).get(n,r)??(r.startsWith("msg_")?this.localOpenCodePrompt(n,`transcript:${r}`):null);if(d){if(d.native_prompt_hash!==c)throw new Error("Native prompt identity was reused with different text");return{id:d.id,promptNumber:d.prompt_number,duplicate:!0}}let u=this.getPromptNumberFromUserPrompts(e,n)+1;return o.reopenSession!==!1&&this.reopenCompletedSession(n),{id:this.saveUserPrompt(e,u,a,n,r,c,o.createdAtEpoch,o.submittedByAgentId),promptNumber:u,duplicate:!1}}).immediate();return _.duplicate||this.promptCommitted("saveNativeUserPrompt",n,_.id),_}importTranscriptUserPrompt(e){let n=we(e.promptText);if(!n)return{reason:"private"};let r=b(e.platformSource),s=`transcript:${e.nativePromptId}`;if(this.isBeforeSessionDeletion(r,e.contentSessionId,e.createdAtEpoch)||this.db.prepare(`SELECT 1 FROM workspace_prompt_sources WHERE platform_source = ? AND content_session_id = ?
        AND transcript_id = ? AND prompt_row_id IS NULL`).get(r,e.contentSessionId,s))return{reason:"deleted"};let o=this.db.prepare(`SELECT id FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ? AND content_session_id = ?`).get(R,r,e.contentSessionId)?.id,a=s,c=o!==void 0&&this.db.prepare(`SELECT id, native_prompt_hash FROM user_prompts
      WHERE session_db_id = ? AND native_prompt_id = ?`).get(o,a);if(c&&r==="opencode"&&e.hookTextVariants?.some(E=>this.nativePromptHash(E)===c.native_prompt_hash))return{reason:"already-imported",promptRowId:c.id};if(o!==void 0&&!c){if(r==="opencode"&&e.nativePromptId.startsWith("msg_")){let m=this.localOpenCodePrompt(o,e.nativePromptId);if(m)return e.claimedHookRowIds.add(m.id),{reason:"recorded-by-hook",hookRowId:m.id}}let E=[n,...(e.hookTextVariants??[]).map(we).filter(Boolean)],u=this.db.prepare(`SELECT id, created_at_epoch FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
          AND (native_prompt_id IS NULL OR (? = 'codex' AND native_prompt_id GLOB 'codex-turn:*'))
          AND prompt_text IN (${E.map(()=>"?").join(", ")})
          AND ABS(${y("created_at_epoch")} - ?) <= ?
        ORDER BY ABS(${y("created_at_epoch")} - ?), id`).all(o,r,...E,e.createdAtEpoch,e.hookMatchWindowMs,e.createdAtEpoch).find(m=>!e.claimedHookRowIds.has(m.id));if(u)return e.claimedHookRowIds.add(u.id),{reason:"recorded-by-hook",hookRowId:u.id}}else if(o===void 0){let E=new Date(e.createdAtEpoch).toISOString(),d=this.db.prepare(`INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch, status)
        VALUES (?, NULL, ?, ?, NULL, ?, ?, ?, ?, 'completed')`).run(e.contentSessionId,e.project,r,E,e.createdAtEpoch,E,e.createdAtEpoch);o=Number(d.lastInsertRowid)}let _=this.saveNativeUserPrompt(e.contentSessionId,o,a,e.promptText,e.promptText,{createdAtEpoch:e.createdAtEpoch,reopenSession:!1});return{reason:_.duplicate?"already-imported":"new",promptRowId:_.id}}importWorkspaceSyncPrompt(e,n){if(!n.trim())throw new Error("A connected Cloud Sync account is required");let r=!1,s=this.db.transaction(()=>{let i=this.importTranscriptUserPrompt(e);r=i.reason==="new";let o=i.promptRowId??i.hookRowId;if(o===void 0)return null;let a=this.db.prepare(`SELECT workspace_sync_account, origin_device_id FROM user_prompts
        WHERE id = ?`).get(o);if(a.origin_device_id!==null)return null;if(this.db.prepare(`INSERT OR IGNORE INTO workspace_prompt_sources
        (platform_source, content_session_id, transcript_id, prompt_row_id) VALUES (?, ?, ?, ?)`).run(b(e.platformSource),e.contentSessionId,`transcript:${e.nativePromptId}`,o),a.workspace_sync_account===n)return o;if(a.workspace_sync_account!==null)throw new Error("This prompt was approved for a different Cloud Sync account");return this.db.prepare(`UPDATE user_prompts SET workspace_sync_account = ?,
        synced_at = CASE WHEN synced_at < 0 THEN synced_at ELSE NULL END WHERE id = ?`).run(n,o),this.db.prepare("DELETE FROM sync_launch_exclusions WHERE kind = 'prompt' AND origin_local_id = ?").run(String(o)),o}).immediate();return r&&s!==null&&this.notifySearchDocumentSaved("prompt",s),s}workspacePromptSyncCounts(e){let n=this.db.prepare(`SELECT count(*) FILTER (WHERE synced_at IS NULL) AS queued,
      count(*) FILTER (WHERE synced_at > 0) AS confirmed FROM user_prompts
      WHERE id IN (SELECT value FROM json_each(?)) AND origin_device_id IS NULL
        AND workspace_sync_account IS NOT NULL`).get(JSON.stringify([...e]));return{...n,failed:e.size-n.queued-n.confirmed}}listHookRecordedPrompts(e){return this.db.prepare(`SELECT up.id, COALESCE(NULLIF(s.platform_source, ''), ?) AS platformSource,
        s.content_session_id AS contentSessionId, s.project, s.cwd, up.prompt_text AS promptText,
        ${y("up.created_at_epoch")} AS createdAtEpoch
      FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id
      WHERE (up.created_at_epoch >= ${F} AND up.created_at_epoch >= ?
        OR up.created_at_epoch < ${F} AND up.created_at_epoch >= ?)
        AND s.project != ?
        AND (up.native_prompt_id IS NULL OR up.native_prompt_id NOT LIKE 'transcript:%')
      ORDER BY ${y("up.created_at_epoch")}, up.id`).all(R,e,e/1e3,et)}streamObservationTokenFields(){return Te(this.db.prepare("SELECT title, subtitle, narrative, facts, discovery_tokens FROM observations ORDER BY id"))}getUserPrompt(e,n,r){let s=this.resolvePromptSessionDbId(e,r);if(s!==null){let a=this.db.prepare(`
        SELECT prompt_text
        FROM user_prompts
        WHERE session_db_id = ? AND prompt_number = ?
        LIMIT 1
      `).get(s,n);return a?a.prompt_text:this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number = ?").get(s,n)?"":null}let o=this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE content_session_id = ? AND prompt_number = ?
      LIMIT 1
    `).get(e,n);return o?o.prompt_text:null}dedupConfig(){let e=He.loadFromFile(Ct),n=(s,i)=>{let o=Number(e[s]);return Number.isFinite(o)?o:i},r=(s,i)=>Math.trunc(n(s,i));return{enabled:e.CLAUDE_MEM_DEDUP_ENABLED==="true",cosineThreshold:n("CLAUDE_MEM_DEDUP_COSINE_THRESHOLD",.8),idfVetoDf:r("CLAUDE_MEM_DEDUP_IDF_VETO_DF",10),minSharedTokens:r("CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS",2),maxScan:r("CLAUDE_MEM_DEDUP_MAX_SCAN",2e3),maxBackfillRows:r("CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS",5e4),minProjectDocs:r("CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS",10)}}listDedupCandidates(e,n=100,r){let s="SELECT c.id, c.project, c.method, c.score, c.status, c.created_at_epoch, c.observation_id, o1.title AS observation_title, c.duplicate_of_id, o2.title AS duplicate_of_title FROM observation_dedup_candidates c JOIN observations o1 ON o1.id = c.observation_id JOIN observations o2 ON o2.id = c.duplicate_of_id ",i="(? IS NULL OR c.status = ?) ",o="ORDER BY c.score DESC, c.id DESC LIMIT ?",a=r??null,c=Number.isFinite(n)?Math.max(1,Math.trunc(n)):100;return e?this.db.prepare(`${s}WHERE c.project = ? AND ${i}${o}`).all(e,a,a,c):this.db.prepare(`${s}WHERE ${i}${o}`).all(a,a,c)}resolveDedupCandidate(e,n){return this.db.prepare("UPDATE observation_dedup_candidates SET status = ? WHERE id = ?").run(n,e).changes>0}isDedupEnabled(){return this.dedupConfig().enabled}runDedupScan(){return Oo(this.db,this.dedupConfig())}maintainDedupOnInsert(e,n,r,s){So(this.db,e,r),No(this.db,e,s.minProjectDocs)&&bo(this.db,e,n,r,s)}storeObservation(e,n,r,s,i=0,o,a,c={}){if(!fn(r.title))throw new Error("storeObservation requires a non-empty title");let _=this.storeObservations(e,n,[r],null,s,i,o,a,c),E=_.observationIds[0];return{id:E,createdAtEpoch:_.createdAtEpoch,mergedIntoExisting:_.mergedIntoExisting[0]??!1,inserted:_.insertedObservationIds.includes(E)}}storeSummary(e,n,r,s,i=0,o){let a=o??Date.now(),c=new Date(a).toISOString(),E=this.db.prepare(`
      INSERT INTO session_summaries
      (memory_session_id, project, request, investigated, learned, completed,
       next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e,n,r.request,r.investigated,r.learned,r.completed,r.next_steps,JSON.stringify(r.files_read??[]),JSON.stringify(r.files_edited??[]),r.notes,s||null,i,c,a),d=Number(E.lastInsertRowid);return this.notifySearchDocumentSaved("summary",d),Ne({projects:[n]},"storeSummary"),{id:d,createdAtEpoch:a}}storeObservations(e,n,r,s,i,o=0,a,c,_={}){let E=a??Date.now(),d=new Date(E).toISOString(),u=Xr(E),m=new Date(E),f=this.dedupConfig(),S=b(this.cachedStatement("SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1").get(e)?.platform_source),L=this.db.transaction(()=>{let U=[],N=[],T=[],k=[],D=this.cachedStatement(`
        INSERT INTO observations
        (memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
         files_read, files_modified, prompt_number, discovery_tokens, agent_type, agent_id, content_hash, created_at, created_at_epoch,
         generated_by_model, metadata, title_norm_key, reinforcement_dates, last_reinforced, branch, commit_sha)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(memory_session_id, content_hash) DO NOTHING
        RETURNING id
      `),l=this.cachedStatement("SELECT id, project, type, subtitle, facts, concepts, agent_id, agent_type FROM observations WHERE memory_session_id = ? AND content_hash = ?"),A=this.cachedStatement(`SELECT id, project, agent_id, agent_type, content_hash FROM observations
          WHERE memory_session_id = ?1 AND content_hash = ?2
         UNION ALL
         SELECT id, project, agent_id, agent_type, content_hash FROM observations
          WHERE memory_session_id = ?1 AND content_hash BETWEEN ?3 AND ?4`),v=te(n),H=(h,z)=>{z&&this.cachedStatement("UPDATE observations SET branch = NULL, commit_sha = NULL WHERE id = ? AND commit_sha IS NOT NULL AND commit_sha <> ?").run(h,z)},oe=(h,z,Ee=!1)=>{this.clearSupersededIfSet(h)&&k.push(h),H(h,z),Kr(this.db,h,m),U.push(h),N.push(Ee)};for(let h of r){if(!fn(h.title)){p.debug("DB","Skipping observation with empty title");continue}let z=ve(h.agent_id,h.agent_type),Ee=W=>te(W.project)===v&&ve(W.agent_id,W.agent_type)===z,ue=_.sourceEventKey?"event-"+(0,ke.createHash)("sha256").update(JSON.stringify([e,_.sourceEventKey,h.title,h.narrative])).digest("hex"):wr(e,h.title,h.narrative);if(ue.startsWith("tuple-")){let W=An(e,h.title,h.narrative),ae=ot(W,h),xe=this.cachedStatement(`SELECT id, project, type, subtitle, facts, concepts, agent_id, agent_type FROM observations
            WHERE memory_session_id = ? AND content_hash IN (?, ?)
              AND title IS ? AND COALESCE(narrative, '') = ?
            ORDER BY content_hash = ? DESC`).all(e,W,ae,h.title,h.narrative??"",ae).find(or=>Ee(or)&&ot(W,or)===ae);if(xe){oe(xe.id,h.commit_sha);continue}}let Ie=ot(ue,h),V=W=>Ee(W)&&ot(ue,W)===Ie,J=ue,Q=`${z?"subagent":"main"}-${Ie}`,Se=A.all(e,Ie,Q,`${Q}:~`),Le=Se.find(Ee);if(Le){oe(Le.id,h.commit_sha);continue}let le=Ie;if(Se.length){let W=new Set(Se.map(ae=>ae.content_hash));le=Q;for(let ae=1;ae<=Se.length&&W.has(le);ae++)le=`${Q}:${ae}`}let ge=Ke(n,S,h.title,z);if(f.enabled){let W=l.get(e,J);if(W&&!V(W)&&(J=le,W=null),W){oe(W.id,h.commit_sha);continue}let ae=h.type==="approval"||/^Approval\b/i.test(h.title),xe=_.skipTitleDedup||ae?null:To(this.db,n,ge,h.title,mo(n,S,h.title,z));if(xe){this.cachedStatement("UPDATE observations SET occurrence_count = occurrence_count + 1 WHERE id = ?").run(xe.id),oe(xe.id,h.commit_sha,!0);continue}}let fe=()=>D.all(e,n,h.type,h.title,h.subtitle,JSON.stringify(h.facts),h.narrative,JSON.stringify(h.concepts),JSON.stringify(h.files_read),JSON.stringify(h.files_modified),i||null,o,h.agent_type??null,h.agent_id??null,J,d,E,(h.generated_by_model??c)||null,h.metadata??null,ge,u.dates,u.lastReinforced,h.branch??null,h.commit_sha??null)[0]??null,ie=fe(),Ce=ie?null:l.get(e,J);if(Ce&&J===ue&&!V(Ce)&&(J=le,ie=fe(),Ce=ie?null:l.get(e,J)),ie){f.enabled&&this.maintainDedupOnInsert(n,ie.id,h.title,f),this.indexObservationFiles(ie.id,h.files_read,h.files_modified),U.push(ie.id),N.push(!1),T.push(ie.id);continue}if(!Ce)throw new Error(`storeObservations: ON CONFLICT without existing row for content_hash=${J}`);oe(Ce.id,h.commit_sha)}if(T.length>1){let h=this.cachedStatement("UPDATE observations SET discovery_tokens = ? WHERE id = ?"),z=nr(o,T.length);T.forEach((Ee,ue)=>h.run(z[ue],Ee))}let rn=null,sr=!1;if(s){let h=Ti(r),z=new Set(s.files_read??h.files_read),Ee=new Set(s.files_edited??h.files_edited);if(_.includeTurnFiles&&i!==void 0&&i>0){let J=this.cachedStatement(`
            SELECT o.files_read, o.files_modified, o.metadata
            FROM observations o INDEXED BY idx_observations_sdk_session
            WHERE o.memory_session_id = ? AND o.prompt_number = ? AND o.project = ?
              AND o.origin_device_id IS NULL AND ${Xe("o")}
              AND (o.branch IS NULL OR ? IS NULL OR o.branch = ? OR o.commit_sha = ?)
            ORDER BY o.id`),{branch:Q=null,commitSha:Se=null}=_.summaryGitHead??{},Le=Te(J,e,i,n,Q,Q,Se);for(let le of Le){let ge=le;if(!yt(ge.metadata).hasToolError){for(let fe of ct(ge.files_read))z.add(fe);for(let fe of ct(ge.files_modified))Ee.add(fe)}}}let ue=[...z],Ie=[...Ee],V=i?this.cachedStatement(`SELECT id, request, investigated, learned, completed, next_steps,
                      files_read, files_edited, notes, discovery_tokens, sync_rev
               FROM session_summaries
               WHERE memory_session_id = ? AND prompt_number = ? AND origin_device_id IS NULL
               ORDER BY id DESC LIMIT 1`).get(e,i):void 0;if(V){let J=s.request&&s.request.trim()?s.request:V.request??"",Q=s.investigated&&s.investigated.trim()?s.investigated:V.investigated??"",Se=s.learned&&s.learned.trim()?s.learned:V.learned??"",Le=s.completed&&s.completed.trim()?s.completed:V.completed??"",le=s.next_steps??"",ge=s.notes&&s.notes.trim()?s.notes:V.notes,fe=[...new Set([...On(V.files_read),...ue])],ie=[...new Set([...On(V.files_edited),...Ie])],Ce=Math.max(V.discovery_tokens??0,o),W=Xt(V.sync_rev||"0");this.cachedStatement(`
            UPDATE session_summaries SET
              request = ?, investigated = ?, learned = ?, completed = ?, next_steps = ?,
              files_read = ?, files_edited = ?, notes = ?, discovery_tokens = ?,
              created_at = ?, created_at_epoch = ?,
              sync_rev = ?, synced_at = NULL,
              branch = CASE WHEN ? IS NOT NULL THEN ? ELSE branch END,
              commit_sha = COALESCE(?, commit_sha)
            WHERE id = ?
          `).run(J,Q,Se,Le,le,JSON.stringify(fe),JSON.stringify(ie),ge,Ce,d,E,W,_.summaryGitHead?.commitSha??null,_.summaryGitHead?.commitSha?_.summaryGitHead.branch:null,_.summaryGitHead?.commitSha??null,V.id),s.request=J,s.investigated=Q,s.learned=Se,s.completed=Le,s.next_steps=le,s.notes=ge,s.files_read=fe,s.files_edited=ie,rn=V.id,sr=!0}else{let Q=this.cachedStatement(`
            INSERT INTO session_summaries
            (memory_session_id, project, request, investigated, learned, completed,
             next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch,
             branch, commit_sha)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(e,n,s.request,s.investigated,s.learned,s.completed,s.next_steps,JSON.stringify(ue),JSON.stringify(Ie),s.notes,i||null,o,d,E,_.summaryGitHead?.commitSha?_.summaryGitHead.branch:null,_.summaryGitHead?.commitSha??null);rn=Number(Q.lastInsertRowid)}}return _.committedToolUses?.toolUseIds.length&&this.markCommittedToolUses(_.committedToolUses),{observationIds:U,mergedIntoExisting:N,insertedObservationIds:T,restoredObservationIds:k,summaryId:rn,createdAtEpoch:E,summaryUpdated:sr}}).immediate();this.notifySearchDocumentsSaved(L.observationIds,L.summaryId);let C=L.restoredObservationIds.length>0;return(!C||!_.deferRestoreInvalidation)&&Ne({projects:[n]},"storeObservations",L.summaryUpdated||C?"removal":"additive"),L}notifySearchDocumentsSaved(e,n=null){for(let r of e)this.notifySearchDocumentSaved("observation",r);n!==null&&this.notifySearchDocumentSaved("summary",n)}notifySearchDocumentSaved(e,n){if(!this.db.inTransaction)try{this.onSearchDocumentSaved?.(e,n)}catch(r){p.warn("SEARCH","Could not notify the search index of a committed document",{kind:e,id:n},r instanceof Error?r:void 0)}}updateDiscoveryTokens(e,n,r){if(e.length===0&&n===null)return;let s=new Set;this.db.transaction(()=>{let i=this.cachedStatement(`UPDATE observations SET discovery_tokens = ?,
        synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END
        WHERE id = ? AND discovery_tokens IS NOT ? RETURNING project, merged_into_project`),o=this.cachedStatement("SELECT 1 FROM observations WHERE id = ?"),a=[...new Set(e)].filter(_=>o.get(_)!=null),c=nr(r,a.length);for(let[_,E]of a.entries()){let d=c[_],u=i.all(d,d,E,d);for(let m of u)for(let f of er(m))s.add(f)}n!==null&&this.cachedStatement(`UPDATE session_summaries SET discovery_tokens = MAX(COALESCE(discovery_tokens, 0), ?),
          synced_at = CASE WHEN COALESCE(discovery_tokens, 0) < ? THEN NULL ELSE synced_at END WHERE id = ?`).run(r,r,n)})(),s.size>0&&Ne({projects:[...s]},"updateDiscoveryTokens")}getSessionSummariesByIds(e,n={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s}=n,i=Qn(n.limit),o=r==="relevance",a=r==="date_asc"?"ASC":"DESC",c=o?"":`ORDER BY ${y("ss.created_at_epoch")} ${a}, ss.id ${a}`,_=i&&!o?"LIMIT ?":"",E=[JSON.stringify(e)],d=[],u=rt("ss",{...n,defaultExclusion:n.viewerSearch===!0},{includeMerged:!0});u&&(d.push(u.sql),E.push(...u.params));let m=Fe("ss.commit_sha",n.branchScope);m&&(d.push(m.sql),E.push(...m.params)),s&&(d.push(`COALESCE(NULLIF(s.platform_source, ''), '${R}') = ?`),E.push(b(s)));let f=d.length>0?`AND ${d.join(" AND ")}`:"";_&&E.push(i);let g=this.db.prepare(`
      SELECT ss.*
      FROM ${q_(n.viewerSearch)}
      WHERE ss.id IN (SELECT value FROM json_each(?)) ${f}
      ${c}
      ${_}
    `).all(...E);if(!o)return g;let L=new Map(g.map(U=>[U.id,U])),C=e.map(U=>L.get(U)).filter(U=>!!U);return i?C.slice(0,i):C}getUserPromptsByIds(e,n={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s}=n,i=Qn(n.limit),o=r==="relevance",a=r==="date_asc"?"ASC":"DESC",c=o?"":`ORDER BY ${y("up.created_at_epoch")} ${a}, up.id ${a}`,_=i&&!o?"LIMIT ?":"",E=[JSON.stringify(e)],d=[];n.viewerSearch&&d.push(st);let u=rt("s",{...n,defaultExclusion:n.viewerSearch===!0},{includeMerged:!1});u&&(d.push(u.sql),E.push(...u.params)),s&&(d.push(`COALESCE(NULLIF(s.platform_source, ''), '${R}') = ?`),E.push(b(s)));let m=d.length>0?`AND ${d.join(" AND ")}`:"";_&&E.push(i);let S=this.db.prepare(`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${R}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id IN (SELECT value FROM json_each(?)) ${m}
      ${c}
      ${_}
    `).all(...E);if(!o)return S;let g=new Map(S.map(C=>[C.id,C])),L=e.map(C=>g.get(C)).filter(C=>!!C);return i?L.slice(0,i):L}getTimelineAroundTimestamp(e,n=10,r=10,s,i,o,a){return this.getTimelineAroundObservation(null,e,n,r,s,i,o,a)}getTimelineAroundObservation(e,n,r=10,s=10,i,o,a,c){let _=o?b(o):void 0,E=Re({project:i,projects:a}),d=(T,k,D=!1,l=!1)=>{let A=[],v=[],H=l?Fe(`${T}.commit_sha`,c):null;if(H&&(A.push(H.sql),v.push(...H.params)),E.length>0){let oe=D?Tn(this.db,T==="o"?"observations":"session_summaries",T,E):Z(T,E,{includeMerged:!1});A.push(oe.sql),v.push(...oe.params)}return _&&(A.push(`COALESCE(NULLIF(${k}.platform_source, ''), '${R}') = ?`),v.push(_)),{clause:A.length>0?`AND ${A.join(" AND ")}`:"",params:v}},u=d("o","src",!0,!0),m=d("ss","src",!0,!0),f=d("s","s"),S=e===null?n:G(n),g;if(e!==null){let T=y("o.created_at_epoch"),k=A=>A.length?G(A[A.length-1].created_at_epoch):S,D=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE ${T} <= ?1 AND (${T} < ?1 OR o.id <= ?2)
          ${u.clause}
        ORDER BY ${T} DESC
        LIMIT ?
      `,l=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE ${T} >= ?1 AND (${T} > ?1 OR o.id >= ?2)
          ${u.clause}
        ORDER BY ${T} ASC
        LIMIT ?
      `;try{let A=this.db.prepare(D).all(S,e,...u.params,r+1),v=this.db.prepare(l).all(S,e,...u.params,s+1);if(A.length===0&&v.length===0)return{observations:[],sessions:[],prompts:[]};g={start:k(A),end:k(v)}}catch(A){return A instanceof Error?p.error("DB","Error getting boundary observations",{project:i},A):p.error("DB","Error getting boundary observations with non-Error",{},new Error(String(A))),{observations:[],sessions:[],prompts:[]}}}let L=(T,k,D,l,A)=>{let v=y(`${D}.created_at_epoch`);return this.db.prepare(`
        SELECT ${T} FROM ${k}
        WHERE ${D}.id IN (
          SELECT id FROM (
            SELECT ${D}.id FROM ${k}
            WHERE ${v} < ? ${A?`AND ${v} >= ?`:""} ${l.clause}
            ORDER BY ${v} DESC, ${D}.id DESC LIMIT ?
          )
          UNION ALL
          SELECT ${D}.id FROM ${k}
          WHERE ${v} = ? ${l.clause}
          UNION ALL
          SELECT id FROM (
            SELECT ${D}.id FROM ${k}
            WHERE ${v} > ? ${A?`AND ${v} <= ?`:""} ${l.clause}
            ORDER BY ${v} ASC, ${D}.id ASC LIMIT ?
          )
        )
        ORDER BY ${v} ASC, ${D}.id ASC
      `).all(S,...A?[A.start]:[],...l.params,r,S,...l.params,S,...A?[A.end]:[],...l.params,s)},C=L("ss.*","session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id","ss",m),U=L(`up.*, s.project, s.memory_session_id, COALESCE(NULLIF(s.platform_source, ''), '${R}') as platform_source`,"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id","up",f);if(g)for(let T of[C,U])T.length&&(g.start=Math.min(g.start,G(T[0].created_at_epoch)),g.end=Math.max(g.end,G(T[T.length-1].created_at_epoch)));return{observations:L("o.*, src.platform_source","observations o LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id","o",u,g).map(at),sessions:C.map(T=>({id:T.id,memory_session_id:T.memory_session_id,project:T.project,request:T.request,investigated:T.investigated,learned:T.learned,completed:T.completed,next_steps:T.next_steps,notes:T.notes,branch:T.branch??null,created_at:T.created_at,created_at_epoch:T.created_at_epoch})),prompts:U.map(T=>({id:T.id,content_session_id:T.content_session_id,prompt_number:T.prompt_number,prompt_text:T.prompt_text,project:T.project,platform_source:T.platform_source,created_at:T.created_at,created_at_epoch:T.created_at_epoch}))}}getOrCreateManualSession(e,n=R){return this.db.transaction(()=>{let r=b(n),s=`manual-${e}-${r}`,i=`manual-content-${e}-${r}`,o=this.db.prepare(`
        SELECT memory_session_id FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?
      `).get(r,i);if(o)return o.memory_session_id;let a=this.db.prepare("SELECT memory_session_id, project, platform_source FROM sdk_sessions WHERE memory_session_id = ?").get(s);if(a?.project===e&&b(a.platform_source)===r)return a.memory_session_id;let _=this.db.prepare("SELECT 1 FROM deleted_memory_sessions WHERE memory_session_id = ?").get(s)||a?`${s}-${(0,ke.randomUUID)()}`:s,E=this.getSessionDeletedAtEpochMs(r,i),d=new Date(Math.max(Date.now(),(E??-1)+1));return this.db.prepare(`
        INSERT INTO sdk_sessions (memory_session_id, content_session_id, project, platform_source, started_at, started_at_epoch, status)
        VALUES (?, ?, ?, ?, ?, ?, 'active')
      `).run(_,i,e,r,d.toISOString(),d.getTime()),p.info("SESSION","Created manual session",{memorySessionId:_,project:e,platformSource:r}),_}).immediate()}finalizeCachedStatements(){for(let e of this.statementCache.values())e.finalize();this.statementCache.clear()}close(){this.finalizeCachedStatements();try{this.db.close(!0)}catch(e){p.warn("DB","Strict close refused (statements outstanding on this Bun); falling back to lazy close",{},e),this.db.close(!1)}}cachedStatement(e){let n=this.statementCache.get(e);return n||(n=this.db.prepare(e),this.statementCache.set(e,n)),n}importSdkSession(e){let n=b(e.platform_source),r=this.db.prepare(`SELECT id FROM sdk_sessions
       WHERE platform_source = ? AND content_session_id = ?`).get(n,e.content_session_id);if(r)return{imported:!1,id:r.id};let s=e.custom_title??null;if(s!==null&&typeof s!="string")throw new TypeError("Imported custom_title must be a string or null");let i=this.db.prepare(`
      INSERT INTO sdk_sessions (
        content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title,
        started_at, started_at_epoch, completed_at, completed_at_epoch, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);return this.db.transaction(()=>({imported:!0,id:i.run(e.content_session_id,e.memory_session_id,e.project,n,e.user_prompt,s,e.started_at,e.started_at_epoch,e.completed_at,e.completed_at_epoch,e.status).lastInsertRowid}))()}importSessionSummary(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return p.warn("DB","Skipping imported session summary without memory_session_id",{project:typeof e?.project=="string"?e.project:null}),{imported:!1,id:0};let n=this.db.prepare(`SELECT id FROM session_summaries WHERE memory_session_id = ?
        AND request IS ? AND investigated IS ? AND learned IS ? AND completed IS ?
        AND next_steps IS ? AND files_read IS ? AND files_edited IS ? AND notes IS ?
        AND prompt_number IS ? AND created_at_epoch = ?`).get(e.memory_session_id,w(e.request),w(e.investigated),w(e.learned),w(e.completed),w(e.next_steps),w(e.files_read),w(e.files_edited),w(e.notes),e.prompt_number??null,e.created_at_epoch);if(n)return{imported:!1,id:n.id};let r=Nn(e.branch,e.commit_sha),i=this.db.prepare(`
      INSERT INTO session_summaries (
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes,
        prompt_number, discovery_tokens, created_at, created_at_epoch, merged_into_project,
        branch, commit_sha
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.memory_session_id,e.project,w(e.request),w(e.investigated),w(e.learned),w(e.completed),w(e.next_steps),w(e.files_read),w(e.files_edited),w(e.notes),e.prompt_number,e.discovery_tokens||0,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null,r?.branch??null,r?.commitSha??null),o=Number(i.lastInsertRowid);return this.notifySearchDocumentSaved("summary",o),Ne({projects:er(e)},"importSessionSummary"),{imported:!0,id:o}}importObservation(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return p.warn("DB","Skipping imported observation without memory_session_id",{title:typeof e?.title=="string"?e.title:null,type:typeof e?.type=="string"?e.type:null}),{imported:!1,id:0};let n=this.db.prepare(`
      SELECT id FROM observations
      WHERE memory_session_id = ? AND text IS ? AND type = ?
        AND title IS ? AND subtitle IS ? AND facts IS ? AND narrative IS ?
        AND concepts IS ? AND files_read IS ? AND files_modified IS ?
        AND prompt_number IS ? AND agent_type IS ?
        AND agent_id IS ? AND created_at_epoch = ?
    `).get(e.memory_session_id,w(e.text),e.type,w(e.title),w(e.subtitle),w(e.facts),w(e.narrative),w(e.concepts),w(e.files_read),w(e.files_modified),e.prompt_number??null,e.agent_type??null,e.agent_id??null,e.created_at_epoch);if(n)return{imported:!1,id:n.id};for(let a of["metadata","generated_by_model","reinforcement_dates","last_reinforced"])if(e[a]!=null&&typeof e[a]!="string")throw new TypeError(`Imported ${a} must be a string or null`);let r=e.occurrence_count??1;if(!Number.isSafeInteger(r)||r<1)throw new TypeError("Imported occurrence_count must be a positive safe integer");let s=Nn(e.branch,e.commit_sha),i=this.db.prepare(`
      INSERT INTO observations (
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, agent_type, agent_id,
        created_at, created_at_epoch, merged_into_project,
        metadata, generated_by_model, occurrence_count, reinforcement_dates, last_reinforced,
        branch, commit_sha
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),o=this.db.transaction(()=>{let c=i.run(e.memory_session_id,e.project,w(e.text),e.type,w(e.title),w(e.subtitle),w(e.facts),w(e.narrative),w(e.concepts),w(e.files_read),w(e.files_modified),e.prompt_number,e.discovery_tokens||0,e.agent_type??null,e.agent_id??null,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null,e.metadata??null,e.generated_by_model??null,r,e.reinforcement_dates??null,e.last_reinforced??null,s?.branch??null,s?.commitSha??null).lastInsertRowid;Br(this.db,c,e.files_read,e.files_modified);let _=this.db.prepare(`SELECT o.title, o.agent_id, o.agent_type, s.platform_source
        FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.id = ?`).get(c);this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?").run(Ke(e.project,_.platform_source,_.title,ve(_.agent_id,_.agent_type)),c);let E=this.dedupConfig();return E.enabled&&this.maintainDedupOnInsert(e.project,c,_.title,E),c})();return this.notifySearchDocumentSaved("observation",o),Ne({projects:er(e)},"importObservation"),{imported:!0,id:o}}rebuildObservationsFTSIndex(){this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='observations_fts'").all().length>0&&this.db.run("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')")}importUserPrompt(e){let n=null,r=e.platform_source?b(e.platform_source):void 0;if(typeof e.session_db_id=="number"){let E=this.db.prepare(`
        SELECT id, content_session_id, COALESCE(NULLIF(platform_source, ''), '${R}') as platform_source
        FROM sdk_sessions
        WHERE id = ?
        LIMIT 1
      `).get(e.session_db_id);E&&E.content_session_id===e.content_session_id&&(!r||b(E.platform_source)===r)&&(n=E.id)}if(n??=this.resolvePromptSessionDbId(e.content_session_id,void 0,r),n===null)throw new Error("No matching session for this prompt. Import its parent session first.");let s=e.native_prompt_id??null,o=(s===null?void 0:this.db.prepare(`
      SELECT id FROM user_prompts WHERE session_db_id = ? AND native_prompt_id = ?
    `).get(n,s))??this.db.prepare(`
      SELECT id FROM user_prompts
      WHERE session_db_id = ? AND prompt_number = ? AND prompt_text IS ? AND created_at_epoch = ?
        ${s===null?"":"AND native_prompt_id IS NULL"}
    `).get(n,e.prompt_number,w(e.prompt_text),e.created_at_epoch);if(o)return{imported:!1,id:o.id};let c=this.db.prepare(`
      INSERT INTO user_prompts (
        session_db_id, content_session_id, prompt_number, prompt_text,
        created_at, created_at_epoch, native_prompt_id, native_prompt_hash, submitted_by_agent_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(n,e.content_session_id,e.prompt_number,w(e.prompt_text),e.created_at,e.created_at_epoch,e.native_prompt_id??null,e.native_prompt_hash??null,e.submitted_by_agent_id??null),_=Number(c.lastInsertRowid);return this.promptCommitted("importUserPrompt",n,_),{imported:!0,id:_}}};0&&(module.exports={SYNC_ACCOUNT_EXCLUSIONS_DDL,SessionStore,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS,rollupObservationFileLists,splitTurnDiscoveryTokens});
//# sourceMappingURL=SessionStore.js.map
