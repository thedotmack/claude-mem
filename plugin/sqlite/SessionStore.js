var __CM_FILENAME__ = typeof __filename !== "undefined" ? __filename : require("node:path").resolve(process.argv[1] || "");
var __CM_DIRNAME__ = typeof __dirname !== "undefined" ? __dirname : require("node:path").dirname(__CM_FILENAME__);
var __IMPORT_META_URL__ = require("node:url").pathToFileURL(__CM_FILENAME__).href;
"use strict";var zt=Object.defineProperty;var Jo=Object.getOwnPropertyDescriptor;var Qo=Object.getOwnPropertyNames;var Zo=Object.prototype.hasOwnProperty;var ei=(t,e)=>{for(var n in e)zt(t,n,{get:e[n],enumerable:!0})},ti=(t,e,n,r)=>{if(e&&typeof e=="object"||typeof e=="function")for(let s of Qo(e))!Zo.call(t,s)&&s!==n&&zt(t,s,{get:()=>e[s],enumerable:!(r=Jo(e,s))||r.enumerable});return t};var ni=t=>ti(zt({},"__esModule",{value:!0}),t);var C_={};ei(C_,{SYNC_ACCOUNT_EXCLUSIONS_DDL:()=>qo,SessionStore:()=>Vn,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS:()=>Vo,rollupObservationFileLists:()=>zo,splitTurnDiscoveryTokens:()=>Yn});module.exports=ni(C_);var ri=new Set,si=0;function Ne(t,e,n="additive",r){si++;for(let s of ri)s({scope:t,reason:e,kind:n,...r?{changes:r}:{}})}var Kn=require("bun:sqlite"),Ue=require("crypto");var L=require("path"),_r=require("os"),Rt=require("fs"),dr=require("url");var ir=require("fs"),ar=require("os"),en=require("path");var N=require("fs"),Qn=require("crypto"),G=require("path");var oi=null;function ii(t){return(oi??process.stderr.write.bind(process.stderr))(t)}function we(t){ii(t)}var y_=Promise.resolve(!1);var Jt=process.platform==="win32";function Ke(t){return t.replace(/^\uFEFF/,"")}function Qt(t){return JSON.parse(Ke(t))}function Ye(t){return Qt((0,N.readFileSync)(t,"utf-8"))}function ai(t){(0,N.existsSync)(t)||(0,N.mkdirSync)(t,{recursive:!0})}function Zn(t){try{return(0,N.realpathSync)(t)}catch(e){if(e.code!=="ENOENT")throw e;let n=(0,G.dirname)(t);return n===t?t:(0,G.join)(Zn(n),(0,G.basename)(t))}}function ci(t){let e=t,n=new Set;try{for(;(0,N.lstatSync)(e).isSymbolicLink();){let r=(0,G.resolve)(e);if(n.has(r))throw Object.assign(new Error(`Symlink loop at ${e}`),{code:"ELOOP"});n.add(r);try{return(0,N.realpathSync)(e)}catch(s){if(s.code!=="ENOENT")throw s;let o=s instanceof Error?s:new Error(String(s));we(`claude-mem: realpathSync failed for ${e}, resolving symlink manually: ${o.message}
`);let i=(0,N.readlinkSync)(e);e=(0,G.resolve)(Zn((0,G.dirname)((0,G.resolve)(e))),i)}}}catch(r){if(r.code!=="ENOENT")throw r}return e}var _i=new Set(["EPERM","EBUSY","EACCES"]),zn=[10,20,40,80,160,320];function di(t){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,t)}function Ei(t,e,n=N.renameSync,r=Jt){if(!r)return n(t,e);for(let s=0;;s++)try{n(t,e);return}catch(o){let i=o.code??"";if(s>=zn.length||!_i.has(i))throw o;di(zn[s])}}function Z(t,e,n={}){Si(t,Buffer.from(JSON.stringify(e,null,2)+`
`,"utf-8"),{...n,writeHardLinksInPlace:!1})}var li=600*1e3;function ui(t){return(0,G.join)((0,G.dirname)(t),`.${(0,G.basename)(t)}.${process.pid}.${(0,Qn.randomBytes)(6).toString("hex")}.tmp`)}function pi(t,e){let n=`.${e}.`;return t.startsWith(n)&&/^[0-9]+\.[0-9a-f]+\.tmp$/.test(t.slice(n.length))}function Jn(t){let e=(0,G.dirname)(t),n=(0,G.basename)(t),r;try{r=(0,N.readdirSync)(e)}catch{return}let s=Date.now();for(let o of r)if(pi(o,n))try{let i=(0,G.join)(e,o);s-(0,N.statSync)(i).mtimeMs>li&&(0,N.unlinkSync)(i)}catch{}}function er(t,e,n){let r=0;for(;r<e.length;){let s=(0,N.writeSync)(t,e,r,e.length-r,n===null?null:n+r);if(s===0)throw new Error(`writeSync stalled at ${r}/${e.length} bytes`);r+=s}}function mi(t){if(Jt)return;let e;try{e=(0,N.openSync)(t,"r"),(0,N.fsyncSync)(e)}catch(n){let r=n instanceof Error?n:new Error(String(n));we(`claude-mem: directory fsync failed for ${t}: ${r.message}
`)}finally{if(e!==void 0)try{(0,N.closeSync)(e)}catch{}}}function tr(t,e,n){let r=ui(t),s;try{return s=n!==void 0?(0,N.openSync)(r,"wx",n):(0,N.openSync)(r,"wx"),n!==void 0&&!Jt&&(0,N.fchmodSync)(s,n),er(s,e,null),(0,N.fsyncSync)(s),(0,N.closeSync)(s),s=void 0,r}catch(o){if(s!==void 0)try{(0,N.closeSync)(s)}catch{}try{(0,N.unlinkSync)(r)}catch{}throw o}}function Ti(t,e,n,r){let s;try{s=(0,N.openSync)(t,"r+")}catch(i){let a=i.code;if(a==="EACCES"||a==="EPERM")return!1;throw i}let o;try{o=tr(t,e,n)}catch(i){try{(0,N.closeSync)(s)}catch{}throw i}try{er(s,e,0),(0,N.ftruncateSync)(s,e.length),r&&n!==void 0&&(0,N.fchmodSync)(s,n),(0,N.fsyncSync)(s)}catch(i){try{(0,N.closeSync)(s)}catch{}let a=i instanceof Error?i:new Error(String(i));throw new Error(`${a.message}; the new text is kept in ${o}`,{cause:a})}(0,N.closeSync)(s);try{(0,N.unlinkSync)(o)}catch{}return!0}function Si(t,e,n={}){let r=ci(t),s=(0,G.dirname)(r);ai(s);let o;try{o=(0,N.statSync)(r)}catch{}let i=n.mode??(o?Number(o.mode)&511:void 0);if(n.writeHardLinksInPlace!==!1&&o&&o.isFile()&&o.nlink>1&&Ti(r,e,i,n.mode!==void 0)){Jn(r);return}let a=tr(r,e,i);try{Ei(a,r)}catch(c){try{(0,N.unlinkSync)(a)}catch{}throw c}mi(s),n.writeHardLinksInPlace!==!1&&Jn(r)}var nr=require("os"),rr=require("path");function oe(t,e=process.platform,n=(0,nr.homedir)()){return typeof t!="string"||t.length===0?t:t==="~"?n:t.startsWith("~/")||e==="win32"&&t.startsWith("~\\")?(0,rr.join)(n,t.slice(2)):t}var sr=t=>t!==null&&typeof t=="object"&&!Array.isArray(t);function Zt(t){let e=t.env;return sr(e)&&Object.keys(e).some(n=>n.startsWith("CLAUDE_MEM_"))?"nested":"flat"}function Ce(t){return Zt(t)==="nested"?t.env:t}function or(t){return Zt(t)!=="nested"?t:Object.fromEntries(Object.entries(t).filter(([e])=>!e.startsWith("CLAUDE_MEM_")))}function tn(){if(process.env.CLAUDE_MEM_DATA_DIR)return oe(process.env.CLAUDE_MEM_DATA_DIR);let t=(0,en.join)((0,ar.homedir)(),".claude-mem"),e=(0,en.join)(t,"settings.json");try{if((0,ir.existsSync)(e)){let n=Ye(e);if(n===null||typeof n!="object"||Array.isArray(n))return t;let r=Ce(n);if(typeof r.CLAUDE_MEM_DATA_DIR=="string"&&r.CLAUDE_MEM_DATA_DIR)return oe(r.CLAUDE_MEM_DATA_DIR)}}catch{}return t}function gi(){return typeof __CM_DIRNAME__<"u"?__CM_DIRNAME__:(0,L.dirname)((0,dr.fileURLToPath)(__IMPORT_META_URL__))}var Y_=gi(),x=tn(),fi=(0,L.join)((0,_r.homedir)(),".claude"),Ai=process.env.CLAUDE_CONFIG_DIR||fi,V_=(0,L.join)(Ai,"plugins","marketplaces","thedotmack"),hi=(0,L.join)(x,"logs"),Nt=(0,L.join)(x,"settings.json"),q_=(0,L.join)(x,"MY-RULES.md"),Er="claude-mem.db";var nn=(0,L.join)(x,Er),Ri=(0,L.join)(x,"observer-sessions"),Ve=(0,L.basename)(Ri);var ie=(0,L.join)(x,"wire-gateway");var cr=448;function qe(t){if((0,Rt.mkdirSync)(t,{recursive:!0,mode:cr}),process.platform!=="win32")try{(0,Rt.chmodSync)(t,cr)}catch{}}var rn={dataDir:()=>x,workerPid:()=>(0,L.join)(x,"worker.pid"),workerHeartbeat:()=>(0,L.join)(x,"worker-heartbeat.json"),serverPid:()=>(0,L.join)(x,".server-beta.pid"),serverPort:()=>(0,L.join)(x,".server-beta.port"),serverRuntime:()=>(0,L.join)(x,".server-beta.runtime.json"),settings:()=>(0,L.join)(x,"settings.json"),teamApps:()=>(0,L.join)(x,"teambrain-apps.json"),database:()=>(0,L.join)(x,Er),backups:()=>(0,L.join)(x,"backups","auto"),pendingRestore:()=>(0,L.join)(x,"backups","restore-pending.json"),lastRestore:()=>(0,L.join)(x,"backups","last-restore.json"),combinedCerts:()=>(0,L.join)(x,"combined_certs.pem"),transcriptsConfig:()=>(0,L.join)(x,"transcript-watch.json"),transcriptsState:()=>(0,L.join)(x,"transcript-watch-state.json"),corpora:()=>(0,L.join)(x,"corpora"),supervisorRegistry:()=>(0,L.join)(x,"supervisor.json"),envFile:()=>(0,L.join)(x,".env"),logsDir:()=>hi,wireGatewayRoutes:()=>(0,L.join)(ie,"routes.json"),wireGatewayConsent:()=>(0,L.join)(ie,"consent.json"),wireGatewayRedactKey:()=>(0,L.join)(ie,"redact.key"),wireGatewayPid:()=>(0,L.join)(ie,"state","wire-gateway.pid"),wireGatewayPort:()=>(0,L.join)(ie,"state","wire-gateway.port"),wireGatewayRuntime:()=>(0,L.join)(ie,"state","wire-gateway.runtime.json"),wireGatewayProcessRegistry:()=>(0,L.join)(ie,"state","supervisor.json"),wireGatewayMagpieFollowerState:()=>(0,L.join)(ie,"state","magpie-follower.json"),wireGatewayPushEventLedger:()=>(0,L.join)(ie,"state","push-events.jsonl"),wireGatewayClientKeys:()=>(0,L.join)(ie,"keys","keys.json"),wireGatewayOutbox:()=>(0,L.join)(ie,"outbox")};var ze="__top_of_mind__";var lr=[Ve,ze];function fe(t){return{sql:`${t} NOT IN (${lr.map(()=>"?").join(", ")})`,params:[...lr]}}var V=require("fs"),Ot=require("path");var an=(o=>(o[o.DEBUG=0]="DEBUG",o[o.INFO=1]="INFO",o[o.WARN=2]="WARN",o[o.ERROR=3]="ERROR",o[o.SILENT=4]="SILENT",o))(an||{});function Ni(t){let e=(t||"INFO").toString().toUpperCase(),n=an[e];return typeof n=="number"?n:1}var sn=null;function Ae(t){return t.replace(/\r/g,"\\r").replace(/\n/g,"\\n")}function Oi(t){return"  "+t.replace(/\r/g,"\\r").replace(/\n(?![ \t]+at )/g,"\\n")}var on=class{level=null;useColor;logFilePath=null;logFileInitialized=!1;logFileDate=null;logFd=null;constructor(){this.useColor=process.stdout.isTTY??!1}ensureLogFileInitialized(){let e=new Date().toISOString().split("T")[0];if(this.logFileInitialized&&this.logFileDate===e)return;let n=this.logFileDate!==e;this.closeLogFd(),this.logFileInitialized=!1,this.logFileDate=e;try{let r=rn.logsDir();(0,V.existsSync)(r)||qe(r),this.logFilePath=(0,Ot.join)(r,`claude-mem-${e}.log`),this.logFileInitialized=!0}catch(r){n&&console.error("[LOGGER] Failed to initialize log file:",r instanceof Error?r.message:String(r)),this.logFilePath=null}}closeLogFd(){if(this.logFd!==null){try{(0,V.closeSync)(this.logFd)}catch{}this.logFd=null}}appendLine(e,n){if(this.logFd!==null){let r=!1;try{let s=(0,V.fstatSync)(this.logFd),o=(0,V.statSync)(e);r=s.ino===o.ino&&s.dev===o.dev}catch{}r||this.closeLogFd()}this.logFd===null&&((0,V.mkdirSync)((0,Ot.dirname)(e),{recursive:!0}),this.logFd=(0,V.openSync)(e,"a"));try{let r=Buffer.from(n,"utf8");for(;r.length>0;){let s=(0,V.writeSync)(this.logFd,r);if(s<=0)throw new Error("log write accepted 0 bytes");r=r.subarray(s)}}catch(r){throw this.closeLogFd(),r}}getLevel(){if(this.level===null)try{let e=rn.settings();if((0,V.existsSync)(e)){let n=Ce(Ye(e));this.level=Ni(n.CLAUDE_MEM_LOG_LEVEL)}else this.level=1}catch(e){console.error("[LOGGER] Failed to load log level from settings:",e instanceof Error?e.message:String(e)),this.level=1}return this.level}safeStringify(e,n,r=6){let s=new WeakSet,o=(i,a)=>{if(typeof i=="bigint")return`${i}n`;if(i===null||typeof i!="object")return i;let c=i.toJSON,_=typeof c=="function"?c.call(i):i;if(typeof _=="bigint")return`${_}n`;if(_===null||typeof _!="object")return _;if(s.has(_))return"[Circular]";if(a>=r)return Array.isArray(_)?"[Array]":"[Object]";s.add(_);try{if(Array.isArray(_))return _.map(E=>o(E,a+1));let d={};for(let E of Object.keys(_))try{d[E]=o(_[E],a+1)}catch{d[E]="[unreadable]"}return d}finally{s.delete(_)}};try{return JSON.stringify(o(e,0),null,n)??String(e)}catch{return Array.isArray(e)?`[${e.length} items]`:"[unserializable]"}}formatData(e){if(e==null)return"";if(typeof e=="string")return e;if(typeof e=="number"||typeof e=="boolean")return e.toString();if(typeof e=="object"){if(e instanceof Error)return this.getLevel()===0?`${e.message}
${e.stack}`:e.message;if(Array.isArray(e))return`[${e.length} items]`;let n=Object.keys(e);return n.length===0?"{}":n.length<=3?this.safeStringify(e):`{${n.length} keys: ${n.slice(0,3).join(", ")}...}`}return String(e)}formatTool(e,n){if(!n)return e;let r=n;if(typeof n=="string")try{r=JSON.parse(n)}catch{r=n}if(r===null)return e;if(e==="Bash"&&r.command)return`${e}(${r.command})`;if(r.file_path)return`${e}(${r.file_path})`;if(r.notebook_path)return`${e}(${r.notebook_path})`;if(e==="Glob"&&r.pattern)return`${e}(${r.pattern})`;if(e==="Grep"&&r.pattern)return`${e}(${r.pattern})`;if(r.url)return`${e}(${r.url})`;if(r.query)return`${e}(${r.query})`;if(e==="Task"){if(r.subagent_type)return`${e}(${r.subagent_type})`;if(r.description)return`${e}(${r.description})`}return e==="Skill"&&r.skill?`${e}(${r.skill})`:e==="LSP"&&r.operation?`${e}(${r.operation})`:e}formatTimestamp(e){let n=e.getFullYear(),r=String(e.getMonth()+1).padStart(2,"0"),s=String(e.getDate()).padStart(2,"0"),o=String(e.getHours()).padStart(2,"0"),i=String(e.getMinutes()).padStart(2,"0"),a=String(e.getSeconds()).padStart(2,"0"),c=String(e.getMilliseconds()).padStart(3,"0");return`${n}-${r}-${s} ${o}:${i}:${a}.${c}`}log(e,n,r,s,o){if(e<this.getLevel())return;this.ensureLogFileInitialized();let i=this.formatTimestamp(new Date),a=an[e].padEnd(5),c=n.padEnd(6),_="";s?.correlationId?_=`[${Ae(String(s.correlationId))}] `:s?.sessionId&&(_=`[session-${Ae(String(s.sessionId))}] `);let d="";o!=null&&(o instanceof Error?(d=` ${Ae(o.message)}`,this.getLevel()===0&&o.stack&&(d+=`
${Oi(o.stack)}`)):this.getLevel()===0&&typeof o=="object"?d=`
`+this.safeStringify(o,2):d=" "+Ae(this.formatData(o)));let E="";if(s){let{sessionId:m,memorySessionId:A,correlationId:S,...g}=s;Object.keys(g).length>0&&(E=` {${Object.entries(g).map(([I,y])=>typeof y!="object"||y===null||y instanceof Error||y instanceof Date?`${Ae(I)}=${Ae(String(y))}`:`${Ae(I)}=${Ae(Array.isArray(y)?this.safeStringify(y):this.formatData(y))}`).join(", ")}}`)}let l=Li(`[${i}] [${a}] [${c}] ${_}${Ae(r)}${E}${d}`);if(this.logFilePath)try{this.appendLine(this.logFilePath,l+`
`)}catch(m){let A=m instanceof Error?m:new Error(String(m));we(`[LOGGER] Failed to write to log file: ${A.message}
${A.stack??""}
`)}else we(l+`
`)}debug(e,n,r,s){this.log(0,e,n,r,s)}info(e,n,r,s){this.log(1,e,n,r,s)}warn(e,n,r,s){this.log(2,e,n,r,s)}setErrorSink(e){sn=e}error(e,n,r,s){this.log(3,e,n,r,s),this.routeErrorToSink(n,r,s)}routeErrorToSink(e,n,r){try{if(!sn||!(r instanceof Error))return;sn(r)}catch{}}dataIn(e,n,r,s){this.info(e,`\u2192 ${n}`,r,s)}dataOut(e,n,r,s){this.info(e,`\u2190 ${n}`,r,s)}success(e,n,r,s){this.info(e,`\u2713 ${n}`,r,s)}failure(e,n,r,s){this.error(e,`\u2717 ${n}`,r,s)}},ur="(?<![A-Za-z0-9_-])cmw_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])",Ii=new RegExp(`/k/${ur}`,"g"),bi=new RegExp(ur,"g");function Li(t){return t.includes("cmw_")?t.replace(Ii,"/k/[REDACTED]").replace(bi,"cmw_[REDACTED]"):t}var p=new on;var pr=require("node:crypto");function mr(t,e,n,r){return"history-"+(0,pr.createHash)("sha256").update(JSON.stringify([t,e,n,r])).digest("hex")}function Tr(t,e){return e===t||e.startsWith(t+"-")}function he(t){let e=t.projects?.length?t.projects:t.project?[t.project]:[];return[...new Set(e.filter(n=>n.trim().length>0))]}function ae(t,e,n){let r=e.map(()=>"?").join(",");return n.includeMerged?{sql:`(${t}.project COLLATE NOCASE IN (${r}) OR ${t}.merged_into_project COLLATE NOCASE IN (${r}))`,params:[...e,...e]}:{sql:`${t}.project COLLATE NOCASE IN (${r})`,params:[...e]}}function ee(t){return t.replace(/[A-Z]/g,e=>e.toLowerCase())}function cn(t,e,{includeStoredSpellings:n=!0}={}){let r=he({projects:e});return r.length===0?[]:t.transaction(()=>{let s=new Set(r),o=new Set(r.map(ee));for(;;){let i=!1;for(let a of Ci(t,[...s],n)){let c=ee(a);(n||!o.has(c))&&s.add(a),o.has(c)||(o.add(c),i=!0)}if(!i)return[...s]}})()}function Sr(t,e){return t.query(`
    WITH RECURSIVE targets(target) AS (
      SELECT (SELECT merged_into_project FROM ${e} WHERE merged_into_project COLLATE NOCASE IS NOT NULL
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
  `).all()}function gr(t){let e=new Map,n=new Map;t.transaction(()=>{for(let{source:o,target:i}of[...Sr(t,"observations"),...Sr(t,"session_summaries")]){let a=ee(o),c=i?.trim()?ee(i):null;e.set(a,(e.get(a)??new Set).add(c===a?null:c)),i&&c&&n.set(c,i)}})();let r=new Map,s=o=>{let i=r.get(o);if(i!==void 0)return i;r.set(o,null);let a=e.get(o),c=o;if(a&&!a.has(null)){let _=new Set([...a].map(d=>s(d)));_.has(null)?c=null:_.size===1&&([c]=_)}return r.set(o,c),c};return o=>{let i=ee(o),a=s(i);return a===null||a===i?o:n.get(a)}}function Ci(t,e,n){let r=e.map((i,a)=>`?${a+1}`).join(","),s=n?[`SELECT DISTINCT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT project FROM observations WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT project FROM session_summaries WHERE project COLLATE NOCASE IN (${r})`,`SELECT DISTINCT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${r})`]:[];s.push(`SELECT candidates.key FROM (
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
      )`);let o=t.prepare(s.join(" UNION "));try{return o.all(...e).map(a=>a.key)}finally{o.finalize()}}function Je(t,e,n){let r=he(e);if(r.length>0)return ae(t,r,n);if(e.defaultExclusion!==!1)return e.viewerSearch?fe(`${t}.project`):{sql:`${t}.project != ?`,params:[ze]}}var H=1e12;function v(t){return`CASE WHEN ${t} < ${H} THEN ${t} * 1000 ELSE ${t} END`}var _n=v("up.created_at_epoch"),fr=`(${_n} + ${1e4})`;function Ar(t){let e=t==="seconds",n=e?`(${_n} / 1000.0)`:_n,r=e?`(${fr} / 1000.0)`:fr;return`
    SELECT 1
    FROM user_prompts duplicate
    WHERE duplicate.native_prompt_id IS NULL
      AND duplicate.session_db_id = up.session_db_id
      AND duplicate.prompt_text = up.prompt_text
      AND duplicate.created_at_epoch ${e?"<":">="} ${H}
      AND duplicate.created_at_epoch BETWEEN ${n} AND ${r}
      AND (duplicate.created_at_epoch > ${n} OR duplicate.id > up.id)`}var Qe=`
  (up.native_prompt_id IS NOT NULL OR NOT EXISTS (
    ${Ar("milliseconds")}
    UNION ALL
    ${Ar("seconds")}
  ))
`;var Mi={hasToolError:!1,validationIssueCount:0};function yi(t){let e=t;if(typeof e=="string"){if(!e.trim())return null;try{e=JSON.parse(e)}catch{return null}}return e===null||typeof e!="object"||Array.isArray(e)?null:e}function vi(t){return typeof t=="number"&&Number.isSafeInteger(t)&&t>0?t:0}function dn(t){let e=`${t}.metadata`,n=`json_extract(${e}, '$.validationIssueCount')`;return`(CASE WHEN json_valid(${e}) THEN (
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
  ) ELSE 0 END)`}function It(t){let e=yi(t);if(!e)return{...Mi};let n=Array.isArray(e.validationIssues)?e.validationIssues.length:0,r=n>0?n:vi(e.validationIssueCount);return{hasToolError:e.is_error===!0||r>0,validationIssueCount:r}}var bt=require("crypto");function En(t){return typeof t=="string"&&t.trim()!==""}function Rr(t,e,n){let r=[t||"",e||"",n||""];return r.some(s=>s.includes("\0"))?"tuple-"+(0,bt.createHash)("sha256").update(JSON.stringify(r)).digest("hex"):ln(t,e,n)}function ln(t,e,n){return(0,bt.createHash)("sha256").update([t||"",e||"",n||""].join("\0")).digest("hex").slice(0,16)}function hr(t){if(typeof t!="string")return t??[];try{return JSON.parse(t)}catch{return t}}function Ze(t,e){return"details-"+(0,bt.createHash)("sha256").update(JSON.stringify([t,e.type,e.subtitle??null,hr(e.facts),hr(e.concepts)])).digest("hex")}function un(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e:[String(e)]}catch(e){return p.debug("DB","File list is not JSON; treating value as a single path",{value:t},e instanceof Error?e:new Error(String(e))),[t]}}function et(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(n=>typeof n=="string"&&n.length>0):[]}catch{return[]}}function Nr(t,e,n,r){t.prepare("DELETE FROM observation_files WHERE observation_id = ?").run(e);let s=new Set([...et(n),...et(r)]);if(s.size===0)return;let o=t.prepare("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of s)o.run(i,e)}function Or(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(n=>typeof n=="string"&&n.length>0&&!Number.isNaN(Date.parse(n))):[]}catch{return[]}}function pn(t=new Date){return t.toISOString().slice(0,10)}function Ir(t,e=new Date,n=10){let r=pn(e);if(t.includes(r))return t;let s=[...t,r];return s.length>n?s.slice(s.length-n):s}function br(t){let e=pn(new Date(t));return{dates:JSON.stringify([e]),lastReinforced:e}}function ke(t,e,n=new Date){let r=t.prepare("SELECT reinforcement_dates FROM observations WHERE id = ?").get(e);if(!r)return!1;let s=Or(r.reinforcement_dates),o=Ir(s,n);return o===s?!1:(t.prepare("UPDATE observations SET reinforcement_dates = ?, last_reinforced = ? WHERE id = ?").run(JSON.stringify(o),o[o.length-1],e),!0)}var Dr=require("crypto");var O="claude";function Ui(t){return["antigravity-cli","antigravity","antigravity-ide","agy"].includes(t)}function wi(t){return t.trim().toLowerCase().replace(/\s+/g,"-")}function C(t){if(!t)return O;let e=wi(t);return e?e==="transcript"||e.includes("codex")?"codex":e.includes("cursor")?"cursor":e.includes("claude")?"claude":e.includes("kimi")?"kimi":e==="pi-mono"?"pi":Ui(e)||e.startsWith("antigravity-")?"antigravity-cli":e:O}function Lr(t){let e=["claude","codex","antigravity-cli","cursor","kimi"];return[...t].sort((n,r)=>{let s=e.indexOf(n),o=e.indexOf(r);return s!==-1||o!==-1?s===-1?1:o===-1?-1:s-o:n.localeCompare(r)})}var ki=new Set(["team_guardrails","team_set_guardrails","team_requests","team_request_answer","dumb_search","claude_mem_search","claude_mem_timeline","claude_mem_get_observations","mem_search","search","timeline","get_observations","get_summaries","get_tool_uses","get_transcript_segment","reobserve_transcript","save_meta_observation","session_start_context","observation_search","observation_context","memory_search","memory_context","get_review_stack","import_review_cards"]),xi=/(?:^|[-_:./])(?:claude[-_]mem|mcp[-_]search|cmem)(?:$|[-_:./])/i;function Pi(t){return xi.test(t)}function Fi(t){if(!t.startsWith("mcp__"))return null;let e=t.split("__");return e.length<3||!Pi(e[1])?null:e.slice(2).join("__")}function mn(t){if(!t)return!1;if(/^claude_mem_memory_search(?:_\d+)?$/.test(t)||t.startsWith("memory_")||t==="claude_mem_search"||t==="claude_mem_timeline"||t==="claude_mem_get_observations"||t==="dumb_search"||t==="mem_search"||t==="get_summaries"||t==="get_transcript_segment"||t==="reobserve_transcript"||t==="save_meta_observation"||t==="team_guardrails"||t==="team_set_guardrails"||t==="team_requests"||t==="team_request_answer"||t==="get_review_stack"||t==="import_review_cards")return!0;let e=Fi(t);return e!==null&&ki.has(e)}function W(t){return t<1e12?t*1e3:t}var $i=64*1024;function Cr(t,e=$i){let n=Buffer.byteLength(t,"utf8");if(n<=e)return t;let r=Buffer.allocUnsafe(e),s=r.write(t,"utf8");return`${r.subarray(0,s).toString("utf8")}\u2026[truncated: ${n} bytes]`}function Hi(t,e,n){return(0,Dr.createHash)("sha256").update(t||"").update("\0").update(e||"").update("\0").update(n||"").digest("hex").slice(0,16)}function Mr(t){t.run(`
    CREATE TABLE IF NOT EXISTS tool_uses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_use_id TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      memory_session_id TEXT,
      session_db_id INTEGER,
      project TEXT NOT NULL,
      platform_source TEXT NOT NULL DEFAULT '${O}',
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
      WHERE tbl_name = 'tool_uses' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all(),o=t.query("SELECT seq FROM sqlite_sequence WHERE name = 'tool_uses'").get();t.run(n.sql.replace(/^CREATE TABLE\s+(?:"tool_uses"|tool_uses)\s*\(/i,"CREATE TABLE tool_uses_platform_new (").replace(r,"UNIQUE(platform_source, content_session_id, tool_use_id)")),t.run("INSERT INTO tool_uses_platform_new SELECT * FROM tool_uses"),t.run("DROP TABLE tool_uses"),t.run("ALTER TABLE tool_uses_platform_new RENAME TO tool_uses");for(let i of s)t.run(i.sql);o&&t.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tool_uses'",[o.seq])}).immediate(),t.query("PRAGMA table_info(tool_uses)").all().some(n=>n.name==="mcp_tool_name")||t.run("ALTER TABLE tool_uses ADD COLUMN mcp_tool_name TEXT"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project ON tool_uses(project)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project_nocase_created ON tool_uses(project COLLATE NOCASE, created_at_epoch DESC, id DESC)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_memory_session ON tool_uses(memory_session_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_content_session ON tool_uses(content_session_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_session_db_id ON tool_uses(session_db_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_tool_name ON tool_uses(tool_name)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_created_at_epoch ON tool_uses(created_at_epoch)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_observation_id ON tool_uses(observation_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_or_generation_id ON tool_uses(or_generation_id)"),t.run(`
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
  `)}function yr(t,e){if(!e.toolUseId||!e.contentSessionId||!e.toolName||mn(e.toolName))return null;let n=e.createdAtEpoch??Date.now(),r=new Date(n).toISOString(),s=Hi(e.toolName,e.toolInput,e.toolResponse),o=e.toolInput!=null?Cr(e.toolInput):null,i=e.toolResponse!=null?Cr(e.toolResponse):null,a=t.prepare(`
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
  `).all(e.toolUseId,e.contentSessionId,e.memorySessionId??null,e.sessionDbId??null,e.project??"",C(e.platformSource),e.toolName,o,i,e.cwd??null,e.promptNumber??null,e.agentType??null,e.agentId??null,e.orGenerationId??null,e.orSessionId??null,s,e.mcpToolName??null,r,n)[0]??null;return a?a.id:null}function vr(t,e){let n=e.toolUseIds.filter(c=>typeof c=="string"&&c.length>0);if(n.length===0)return 0;let r=[...new Set([e.observationId,...e.batchObservationIds??[]])],s=n.map(()=>"?").join(","),o=t.prepare(`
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
  `).run(e.observationId,e.memorySessionId??null,e.memorySessionId??null,e.contentSessionId,C(e.platformSource),...n,e.observationId),i=t.prepare(`
    INSERT OR IGNORE INTO tool_use_observation_batches (platform_source, content_session_id, tool_use_id, observation_id)
    SELECT platform_source, content_session_id, tool_use_id, ? FROM tool_uses
    WHERE content_session_id = ? AND platform_source = ? AND tool_use_id IN (${s}) AND observation_id = ?
  `),a=C(e.platformSource);for(let c of r)i.run(c,e.contentSessionId,a,...n,e.observationId);return Number(o.changes??0)}function Ur(t,e,n,r){let s=t.prepare("SELECT 1 AS linked FROM tool_uses WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ? AND observation_id IS NOT NULL").get(C(r),e,n);return s!=null}function tt(t){return t?{clause:`COALESCE(NULLIF(platform_source, ''), '${O}') = ?`,param:C(t)}:null}var Wi=100;function wr(t,e,n={}){let r=[],s=[];for(let E of e){if(typeof E=="number"&&Number.isInteger(E)){r.push(E);continue}if(typeof E=="string"&&E.trim().length>0){let l=Number(E);Number.isInteger(l)&&String(l)===E.trim()&&r.push(l),s.push(E.trim())}}if(r.length===0&&s.length===0)return[];let o=[],i=[];r.length>0&&(o.push(`id IN (${r.map(()=>"?").join(",")})`),i.push(...r)),s.length>0&&(o.push(`tool_use_id IN (${s.map(()=>"?").join(",")})`),i.push(...s));let a=[`(${o.join(" OR ")})`],c=he(n);if(c.length){let E=ae("tool_uses",c,{includeMerged:!1});a.push(E.sql),i.push(...E.params)}n.contentSessionId&&(a.push("content_session_id = ?"),i.push(n.contentSessionId));let _=tt(n.platformSource);_&&(a.push(_.clause),i.push(_.param));let d=n.limit&&n.limit>0?Math.floor(n.limit):Wi;return t.prepare(`
    SELECT * FROM tool_uses
    WHERE ${a.join(" AND ")}
    ORDER BY ${v("created_at_epoch")} DESC, id DESC
    LIMIT ${d}
  `).all(...i)}function Tn(t,e){let n=[...new Set(e.toolUseIds.filter(i=>typeof i=="string"&&i.length>0))];if(n.length===0)return[];let r=[e.contentSessionId,...n],s=["t.content_session_id = ?",`t.tool_use_id IN (${n.map(()=>"?").join(",")})`],o=tt(e.platformSource);return o&&(s.push(o.clause.replace("platform_source","t.platform_source")),r.push(o.param)),t.prepare(`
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
  `).all(...r)}function kr(t,e){if(e.toolUseIds.length===0)return[];let n=["content_session_id = ?",`tool_use_id IN (${e.toolUseIds.map(()=>"?").join(",")})`],r=[e.contentSessionId,...e.toolUseIds],s=tt(e.platformSource);return s&&(n.push(s.clause),r.push(s.param)),t.prepare(`SELECT tool_use_id FROM tool_uses WHERE ${n.join(" AND ")}`).all(...r).map(i=>i.tool_use_id)}var Bi="exec-*";function xr(t,e){let n=["content_session_id = ?","agent_id IS ?"],r=[e.contentSessionId,e.subagentId],s=tt(e.platformSource);s&&(n.push(s.clause),r.push(s.param));let o=t.prepare(`SELECT max(id) AS id FROM tool_uses WHERE ${n.join(" AND ")} AND observation_id IS NOT NULL`).get(...r);if(o.id===null)return[];let i=t.prepare(`
    SELECT id, tool_use_id FROM tool_uses
    WHERE ${n.join(" AND ")} AND tool_use_id GLOB '${Bi}'
      AND created_at_epoch > ? AND created_at_epoch <= ?
    ORDER BY id
  `);return e.scriptCalls.flatMap(({toolUseId:a,fromEpochMs:c,untilEpochMs:_})=>{let d=i.all(...r,c,_);if(d.length===0||d[d.length-1].id>o.id)return[];let E=new Set;return Tn(t,{...e,toolUseIds:d.map(l=>l.tool_use_id)}).filter(l=>!E.has(l.observation_id)&&E.add(l.observation_id)).map(l=>({...l,tool_use_id:a}))})}function Pr(t,e={}){return $r(t,e,"*")}function Fr(t,e={}){return $r(t,e,`
    id, tool_use_id, tool_name, project, content_session_id, memory_session_id,
    platform_source, agent_id, agent_type, observation_id, or_generation_id,
    or_session_id, prompt_number, created_at, created_at_epoch,
    COALESCE(length(CAST(tool_input AS BLOB)), 0) AS tool_input_bytes,
    COALESCE(length(CAST(tool_response AS BLOB)), 0) AS tool_response_bytes
  `)}function $r(t,e,n){let r=[],s=[];if(e.project&&(r.push("project COLLATE NOCASE = ?"),s.push(e.project)),e.contentSessionId&&(r.push("content_session_id = ?"),s.push(e.contentSessionId)),e.memorySessionId&&(r.push("memory_session_id = ?"),s.push(e.memorySessionId)),typeof e.sessionDbId=="number"&&(r.push("session_db_id = ?"),s.push(e.sessionDbId)),e.toolName){let S=Array.isArray(e.toolName)?e.toolName:[e.toolName];S.length>0&&(r.push(`tool_name IN (${S.map(()=>"?").join(",")})`),s.push(...S))}e.agentId&&(r.push("agent_id = ?"),s.push(e.agentId));let o=tt(e.platformSource);o&&(r.push(o.clause),s.push(o.param));let i=e.orderBy==="date_asc"?"ASC":"DESC",a=Math.min(Math.max(Math.floor(e.limit??50),1),500),c=Math.max(Math.floor(e.offset??0),0),_=(S,g)=>{let M=[...r,S],I=[...s];return typeof e.dateStart=="number"&&(M.push("created_at_epoch >= ?"),I.push(e.dateStart/g)),typeof e.dateEnd=="number"&&(M.push("created_at_epoch <= ?"),I.push(e.dateEnd/g)),t.prepare(`
      SELECT id, created_at_epoch FROM tool_uses
      WHERE ${M.join(" AND ")}
      ORDER BY created_at_epoch ${i}, id ${i}
      LIMIT ?
    `).all(...I,c+a)},d=[..._(`created_at_epoch >= ${H}`,1),..._(`created_at_epoch < ${H}`,1e3)],E=i==="ASC"?1:-1;d.sort((S,g)=>E*(W(S.created_at_epoch)-W(g.created_at_epoch))||E*(S.id-g.id));let l=d.slice(c,c+a).map(S=>S.id);if(l.length===0)return[];let m=t.prepare(`SELECT ${n} FROM tool_uses WHERE id IN (${l.map(()=>"?").join(",")})`).all(...l),A=new Map(l.map((S,g)=>[S,g]));return m.sort((S,g)=>A.get(S.id)-A.get(g.id))}function Hr(t,e={}){let n=[],r=[];e.project&&(n.push("project COLLATE NOCASE = ?"),r.push(e.project)),e.contentSessionId&&(n.push("content_session_id = ?"),r.push(e.contentSessionId)),e.agentId&&(n.push("agent_id = ?"),r.push(e.agentId)),typeof e.dateStart=="number"&&(n.push(`${v("created_at_epoch")} >= ?`),r.push(e.dateStart)),typeof e.dateEnd=="number"&&(n.push(`${v("created_at_epoch")} <= ?`),r.push(e.dateEnd));let s=n.length>0?`WHERE ${n.join(" AND ")}`:"";return t.prepare(`
    SELECT tool_name, COUNT(DISTINCT tool_use_id) AS uses
    FROM tool_uses
    ${s}
    GROUP BY tool_name
    ORDER BY uses DESC, tool_name ASC
  `).all(...r)}function Wr(t){t.run(`CREATE TABLE IF NOT EXISTS remote_deliverable_reviews (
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
  )`),t.run("CREATE INDEX IF NOT EXISTS idx_deliverable_review_previews ON deliverable_review_files(preview_due) WHERE preview_due IS NOT NULL"),t.run("CREATE TABLE IF NOT EXISTS deliverable_review_backfill (singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_id INTEGER NOT NULL)")}function Br(t,e){let n=e.createdAtEpoch??Date.now(),r=t.prepare(`
    INSERT OR IGNORE INTO deliverables (
      project, content_session_id, platform_source, agent_id, title, kind, source_path, bucket_path, bytes, sha256,
      declared, list_name, field, tool_use_id, occurred_at_epoch, created_at, created_at_epoch
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(e.project,e.contentSessionId,e.platformSource,e.agentId??null,e.title,e.kind,e.sourcePath,e.bucketPath,e.bytes,e.sha256,e.declared?1:0,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,new Date(n).toISOString(),n);if(r.changes>0){let o=Number(r.lastInsertRowid);return p.debug("DB","Deliverable recorded",{id:o,project:e.project,bucketPath:e.bucketPath}),{id:o,inserted:!0}}return e.declared&&t.prepare(`
      UPDATE deliverables SET declared = 1, title = ?, kind = ?, agent_id = ?,
        source_path = ?, list_name = ?, field = ?, tool_use_id = ?, occurred_at_epoch = ?
      WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ? AND declared = 0
    `).run(e.title,e.kind,e.agentId??null,e.sourcePath,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,e.platformSource,e.contentSessionId,e.bucketPath),{id:t.prepare("SELECT id FROM deliverables WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ?").get(e.platformSource,e.contentSessionId,e.bucketPath)?.id??0,inserted:!1}}function Gr(t,e){return!Number.isSafeInteger(e)||e<1?null:t.prepare("SELECT * FROM deliverables WHERE id = ?").get(e)??null}var xt=require("fs");var te=require("fs"),ne=require("path"),ot=require("os");var Lt={HEALTH_CHECK:3e3,API_REQUEST:3e4,SESSION_INIT_HOOK_CAP:15e3,SESSION_INIT_REQUEST:1e4,SESSION_INIT_REQUEST_MAX:14e3,HOOK_READINESS_WAIT:1e4,POST_SPAWN_WAIT:15e3,READINESS_WAIT:3e4,PORT_IN_USE_WAIT:3e3,POWERSHELL_COMMAND:1e4,WINDOWS_MULTIPLIER:1.5};function Gi(t=process.platform){return t==="win32"?8e3:5e3}function jr(t=process.platform){return Lt.SESSION_INIT_HOOK_CAP-Gi(t)}function Xr(t){return process.platform==="win32"?Math.round(t*Lt.WINDOWS_MULTIPLIER):t}function Sn(t=process.platform){return t==="win32"?1e3:250}var Xd=Sn();var rs=require("util");var gn={timeoutMs:6e5,maxOutputTokens:16e3};function Kr(t){try{return new URL(t).hostname.toLowerCase()==="openrouter.ai"}catch{return!1}}var Yr=require("crypto"),Ct=require("fs"),Vr=require("os"),De=require("path");var ji=37700,Xi=37877,Ki="37777",Yi=77,qr=37954;function zr(){return process.env.CLAUDE_MEM_DATA_DIR||(0,De.join)((0,Vr.homedir)(),".claude-mem")}function Jr(t){let e=(0,De.join)(oe(t),"settings.json");if(!(0,Ct.existsSync)(e))return null;try{let n=JSON.parse((0,Ct.readFileSync)(e,"utf8").replace(/^\uFEFF/,"")),r=n.env;return r&&typeof r=="object"&&!Array.isArray(r)&&Object.keys(r).some(s=>s.startsWith("CLAUDE_MEM_"))?r:n}catch{return null}}function Vi(t){return String(Jr(t)?.CLAUDE_MEM_WORKER_PORT??"").trim()===Ki}function qi(t){let e=Jr(t);return["CLAUDE_MEM_SERVER_URL","CLAUDE_MEM_SERVER_BETA_URL"].some(n=>{let r=e?.[n];if(typeof r!="string")return!1;try{return new URL(r).port===String(qr)}catch{return!1}})}function Qr(t=zr(),e={}){let n=e.platform??process.platform,r=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;if(r!==null)return(r%100+100)%100;if(n==="win32"&&Vi(t))return Yi;let s=oe(t,n),o=n==="win32"?De.win32.resolve(s):(0,De.resolve)(s);return n==="win32"&&(o=o.toLowerCase()),(0,Yr.createHash)("sha256").update(o,"utf8").digest().readUInt32BE(0)%100}function Dt(t,e){return ji+Qr(t,e)}function Zr(t){if(typeof t!="string"&&typeof t!="number")return null;let e=String(t).trim();if(!/^\d+$/.test(e))return null;let n=Number(e);return!Number.isInteger(n)||n<1||n>65535?null:n}function Mt(t=zr(),e={}){let n=e.platform??process.platform,r=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;return n==="win32"&&r===null&&qi(t)?qr:Xi+Qr(t,e)}var zi="security_alert",Ji="sync-hub.black-pond-afbb.workers.dev",Qi="ziczmqtpmaxbornfghye.supabase.co",Zi="https://sync.cmem.ai",ea=new Set(["xiaomi/mimo-v2-flash:free","cohere/north-mini-code:free","meta/muse-ember-1.1:free"]);function nt(t){return typeof t=="boolean"?String(t):t}var ta=new Set(["CLAUDE_MEM_ALLOWED_ORIGINS","CLAUDE_MEM_SKIP_AGENT_TYPES","CLAUDE_MEM_REDACT_DISABLED_BUILTINS","CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES","CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS","CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES","CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS","CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS","CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS","CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES","CLAUDE_MEM_TELEGRAM_TRIGGER_CONCEPTS","CLAUDE_MEM_GROK_BOT_AWARENESS_AGENT_IDS","CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES","CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS","CLAUDE_MEM_GROK_BOT_INJECT_AGENT_IDS","CLAUDE_MEM_CCS_ALIGN_VIEWER_IDS","CLAUDE_MEM_CCS_ALIGN_TRIGGER_TYPES","CLAUDE_MEM_WIRE_GATEWAY_ALLOW_IPS"]);function na(t,e){return Array.isArray(e)?ta.has(t)?e.join(","):t!=="CLAUDE_MEM_SKIP_BASH_PATTERNS"?e:e.filter(r=>typeof r=="string"&&r.trim()).map(r=>`(?:${r.trim()})`).join("|"):e}var ra=new Set(["claude-haiku-4-5-20251001","claude-haiku-4-5"]),sa=new Set(["claude-sonnet-4-5","claude-sonnet-4-6"]);function oa(t){let e=process.env.CLAUDE_MEM_ENV_FILE??(0,ne.join)((0,ne.dirname)(t),".env");try{return(0,te.existsSync)(e)?!!(0,rs.parseEnv)(Ke((0,te.readFileSync)(e,"utf-8"))).ANTHROPIC_BASE_URL:!1}catch{return!0}}function ia(t,e){let n=t.CLAUDE_MEM_MODEL;if(typeof n!="string")return null;let r=n.trim(),s=ra.has(r)?"haiku":sa.has(r)?"sonnet":null;return s===null?null:(typeof t.CLAUDE_MEM_CLAUDE_AUTH_METHOD=="string"?t.CLAUDE_MEM_CLAUDE_AUTH_METHOD.trim():"")!=="gateway"&&!oa(e)?s:null}function aa(t){let e=t.CLAUDE_MEM_OPENROUTER_MODEL;if(typeof e!="string"||!ea.has(e.trim()))return!1;let n=typeof t.CLAUDE_MEM_OPENROUTER_BASE_URL=="string"?t.CLAUDE_MEM_OPENROUTER_BASE_URL.trim():"";return n===""||Kr(n)}var es=18e4,ts=[{key:"CLAUDE_MEM_LLM_TIMEOUT_MS",legacy:"30000",markerTag:"llm-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS",legacy:"30000",markerTag:"field-optimize-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_MEDIA_CAPTURE_ENABLED",legacy:"false",markerTag:"media-capture-default-on-v1",unit:"",applyOnlyWhenSaved:!0},{key:"CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS",legacy:"400000",markerTag:"observer-max-conversation-chars-v1",unit:" chars",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_REDACT_ENABLED",legacy:"false",markerTag:"redaction-default-on-v1",unit:"",applyOnlyWhenSaved:!0},{key:"CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS",legacy:"250",markerTag:"hook-handoff-timeout-windows-v1",unit:"ms",applyOnlyWhenSaved:!1}];function st(t,e){return(0,ne.join)((0,ne.dirname)(t),`.${(0,ne.basename)(t)}.${e}`)}function de(t,e){try{(0,te.writeFileSync)(st(t,e),new Date().toISOString(),{encoding:"utf-8",mode:384})}catch{}}var yt=new Set,xe="search-by-meaning-migrated-v1",rt="search-cosine-distance-migrated-v1",fn=new Set;function ns(t,e=console.warn){fn.has(t)||(fn.add(t),e(`[SETTINGS] CLAUDE_MEM_CHROMA_MODE=remote is no longer supported; search by meaning is disabled (${t}). Set CLAUDE_MEM_SEARCH_BY_MEANING=true to use the local in-process index instead.`))}function ca(t){if(typeof t!="string")return null;let e=t.trim();if(e.length===0)return null;try{let n=new URL(e).hostname;if(n===Ji||n===Qi)return Zi}catch{return null}return null}var Pe=class{static DEFAULTS={CLAUDE_MEM_SKILLS_DISABLED:"",CLAUDE_MEM_HOOKS_MODULE_DISABLED:"false",CLAUDE_MEM_LAUNCHER:"auto",CLAUDE_MEM_MEMORY_SEARCH_HOOK_ENABLED:"true",CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED:"true",CLAUDE_MEM_MEMORY_WATCH_ROOTS:"",CLAUDE_MEM_MODEL:"haiku",CLAUDE_MEM_CONTEXT_OBSERVATIONS:"50",CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES:"false",CLAUDE_MEM_CONTEXT_PROJECTS:"current",CLAUDE_MEM_WORKER_PORT:String(Dt()),CLAUDE_MEM_WORKER_HOST:"127.0.0.1",CLAUDE_MEM_WORKER_URL:"",CLAUDE_MEM_WORKER_INGEST_TOKEN:"",CLAUDE_MEM_WORKER_INGEST_MAX_BYTES:"5242880",CLAUDE_MEM_HOOK_SPOOL_TRANSPORT:"auto",CLAUDE_MEM_ALLOWED_ORIGINS:"",CLAUDE_MEM_PUBLIC_URL:"",CLAUDE_MEM_API_TIMEOUT_MS:String(Xr(Lt.API_REQUEST)),CLAUDE_MEM_SESSION_INIT_TIMEOUT_MS:String(jr()),CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS:String(Sn()),CLAUDE_MEM_IDLE_EXIT_SEC:"0",CLAUDE_MEM_SKIP_TOOLS:"ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion",CLAUDE_MEM_SKIP_BASH_PATTERNS:"",CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT:"false",CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS:"false",CLAUDE_MEM_SKIP_SUBAGENT_CONTEXT:"false",CLAUDE_MEM_SKIP_AGENT_TYPES:"",CLAUDE_MEM_CAPTURE_ADVISOR_CALLS:"false",CLAUDE_MEM_DELIVERABLES_ENABLED:"true",CLAUDE_MEM_PROVIDER:"claude",CLAUDE_MEM_PROVIDER_BY_SOURCE:"",CLAUDE_MEM_OBSERVER_ENABLED:"true",CLAUDE_MEM_OBSERVER_ACCOUNT:"",CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:"true",CLAUDE_MEM_REPO_RECALL_PAUSED:"false",CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS:"false",CLAUDE_MEM_MEDIA_INFERENCE_ENABLED:"false",CLAUDE_MEM_CODEX_MODEL:"",CLAUDE_MEM_CODEX_PATH:"codex",CLAUDE_MEM_CODEX_REASONING_EFFORT:"low",CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_CODEX_FIELD_CONDENSE_BACKLOG:"0",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_SIZE:"8",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS:"32000",CLAUDE_MEM_CLAUDE_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_CLAUDE_AUTH_METHOD:"subscription",CLAUDE_MEM_GEMINI_API_KEY:"",CLAUDE_MEM_GEMINI_API_KEYS:"",CLAUDE_MEM_GEMINI_MODEL:"gemini-flash-latest",CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED:"true",CLAUDE_MEM_OPENROUTER_API_KEY:"",CLAUDE_MEM_OPENROUTER_API_KEYS:"",CLAUDE_MEM_OPENROUTER_MODEL:"nvidia/nemotron-3.5-super-vl:free",CLAUDE_MEM_OPENROUTER_BASE_URL:"",CLAUDE_MEM_OPENROUTER_TEMPERATURE:"",CLAUDE_MEM_OPENROUTER_SITE_URL:"",CLAUDE_MEM_OPENROUTER_APP_NAME:"claude-mem",CLAUDE_MEM_OPENROUTER_EXTRA_BODY:"",CLAUDE_MEM_OPENROUTER_REASONING_EFFORT:"",CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION:"false",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST:"false",CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING:"",CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY:"",CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_PROFILES:"",CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE:"",CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER:"claude",CLAUDE_MEM_QUOTA_FALLBACK_MODEL:"",CLAUDE_MEM_QUOTA_FALLBACK_AUTH_METHOD:"",CLAUDE_MEM_QUOTA_ALLOW_EXTRA_USAGE:"false",CLAUDE_MEM_QUOTA_THRESHOLD_FIVE_HOUR:"0.95",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_OPUS:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_SONNET:"0.92",CLAUDE_MEM_QUOTA_THRESHOLD_OVERAGE:"0.95",CLAUDE_MEM_DATA_DIR:(0,ne.join)((0,ot.homedir)(),".claude-mem"),CLAUDE_MEM_LOG_LEVEL:"INFO",CLAUDE_CODE_PATH:"",CLAUDE_MEM_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_MODE:"code",CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS:"false",CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS:"false",CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES:"",CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_CONTEXT_FULL_COUNT:"0",CLAUDE_MEM_CONTEXT_FULL_FIELD:"narrative",CLAUDE_MEM_CONTEXT_SESSION_COUNT:"10",CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY:"true",CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE:"false",CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY:"true",CLAUDE_MEM_BRANCH_SCOPED_MEMORY:"true",CLAUDE_MEM_REINFORCE_ALPHA:"0",CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT:"true",CLAUDE_MEM_WELCOME_HINT_ENABLED:"true",CLAUDE_MEM_WORK_STATE_ENABLED:"true",CLAUDE_MEM_WORK_STATE_BATCH_ENABLED:"false",CLAUDE_MEM_COMPACTION_NOTE_ENABLED:"false",CLAUDE_MEM_ENRICH_ALL_TOOLS:"false",CLAUDE_MEM_AUTO_CLEAR_ENABLED:"false",CLAUDE_MEM_AUTO_CLEAR_PERCENT:"40",CLAUDE_MEM_ENDLESS_MODE_ENABLED:"false",CLAUDE_MEM_FILE_READ_GATE_ENABLED:"true",CLAUDE_MEM_LINE_ANCHORS_ENABLED:"false",CLAUDE_MEM_PI_TOOL_HINT_ENABLED:"false",CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED:"false",CLAUDE_MEM_FOLDER_USE_LOCAL_MD:"false",CLAUDE_MEM_TRANSCRIPTS_ENABLED:"true",CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH:(0,ne.join)((0,ot.homedir)(),".claude-mem","transcript-watch.json"),CLAUDE_MEM_CODEX_TRANSCRIPT_INGESTION:"false",CLAUDE_MEM_CODEX_SUBAGENT_INGESTION:"false",CLAUDE_MEM_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS:"100000",CLAUDE_MEM_OBSERVER_THINKING:"disabled",CLAUDE_MEM_OBSERVER_EFFORT:"",CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW:"",CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS:"4096",CLAUDE_MEM_OBSERVE_BARE_PROMPTS:"false",CLAUDE_MEM_HOOK_FAIL_LOUD_THRESHOLD:"3",CLAUDE_MEM_REDACT_ENABLED:"true",CLAUDE_MEM_REDACT_DISABLED_BUILTINS:"",CLAUDE_MEM_REDACT_CUSTOM_PATTERNS:"[]",CLAUDE_MEM_REDACT_LOG_MATCHES:"false",CLAUDE_MEM_REDACT_GENERIC_ENABLED:"false",CLAUDE_MEM_EXCLUDED_PROJECTS:"",CLAUDE_MEM_PROJECT_ENVIRONMENTS:"[]",CLAUDE_MEM_FOLDER_MD_EXCLUDE:"[]",CLAUDE_MEM_FOLDER_MD_PROJECTS:"[]",CLAUDE_MEM_FOLDER_MD_SKELETON_DENYLIST:"[]",CLAUDE_MEM_SEMANTIC_INJECT:"false",CLAUDE_MEM_SEMANTIC_INJECT_LIMIT:"5",CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION:"0",CLAUDE_MEM_SEMANTIC_INJECT_FORMAT:"narrative",CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL:"",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES:"",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_RULES_INJECT_MODE:"file",CLAUDE_MEM_TOP_OF_MIND:"true",CLAUDE_MEM_TOP_OF_MIND_LAYER3:"true",CLAUDE_MEM_RULES_STATIC_MAX_CHARS:"",CLAUDE_MEM_TIER_ROUTING_ENABLED:"true",CLAUDE_MEM_TIER_SIMPLE_MODEL:"haiku",CLAUDE_MEM_TIER_SUMMARY_MODEL:"",CLAUDE_MEM_TIER_FAST_MODEL:"haiku",CLAUDE_MEM_TIER_SMART_MODEL:"sonnet",CLAUDE_MEM_SERVER_VECTOR_SEARCH:"auto",CLAUDE_MEM_EMBEDDING_BACKFILL_THREADS:"",CLAUDE_MEM_EMBEDDING_PROCESS_NICE:"10",CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:"1",CLAUDE_MEM_EMBEDDING_MAX_THREADS:"",CLAUDE_MEM_EMBEDDING_MODEL:"all-MiniLM-L6-v2",CLAUDE_MEM_SEARCH_RECENCY_DAYS:"90",CLAUDE_MEM_SEARCH_MAX_DISTANCE:"",CLAUDE_MEM_SEARCH_BY_MEANING:"true",CLAUDE_MEM_SEARCH_HYBRID_FUSION:"true",CLAUDE_MEM_CLOUD_SYNC_TOKEN:"",CLAUDE_MEM_CLOUD_SYNC_USER_ID:"",CLAUDE_MEM_CLOUD_SYNC_HUB_URL:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME:(0,ot.hostname)(),CLAUDE_MEM_CLOUD_SYNC_WS:"true",CLAUDE_MEM_CLOUD_SYNC_KEEP_PULLING:"false",CLAUDE_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE:"40",CLAUDE_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS:"90000",CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH:"",CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID:"",CLAUDE_MEM_TEAMBRAIN_URL:"",CLAUDE_MEM_TEAMBRAIN_TEAM_ID:"",CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE:"[]",CLAUDE_MEM_LLM_TIMEOUT_MS:String(es),CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS:String(es),CLAUDE_MEM_FIELD_CONDENSE_ENABLED:"true",CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED:"true",CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED:"true",CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED:"true",CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS:"",CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS:"",CLAUDE_MEM_LLM_STREAM_IDLE_TIMEOUT_MS:"90000",CLAUDE_MEM_WORKER_HEARTBEAT_STALE_MS:"120000",CLAUDE_MEM_LOCAL_API_TOKEN:"",CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST:"",CLAUDE_MEM_PRO_TRIAL_EMAIL:"",CLAUDE_MEM_PRO_TRIAL_AT:"",CLAUDE_MEM_PRO_TRIAL_STATE:"",CLAUDE_MEM_PRO_TRIAL_ENDS_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_EMAIL:"",CLAUDE_MEM_ONLINE_SIGNUP_NOTE:"",CLAUDE_MEM_ONLINE_SIGNUP_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_SENT:"",CLAUDE_MEM_CLAUDE_AUTO_MEMORY_DISABLED:"",CLAUDE_MEM_PRO_PLAN:"",CLAUDE_MEM_PRO_FALLBACK_AT:"",CLAUDE_MEM_PRO_FALLBACK_MESSAGE:"",CLAUDE_MEM_PRO_FALLBACK_ACTION:"",CLAUDE_MEM_PRO_FALLBACK_URL:"",CLAUDE_MEM_PRO_MEMORY_KEY:"",CLAUDE_MEM_PRO_MEMORY_BASE_URL:"",CLAUDE_MEM_PRO_MEMORY_MODEL:"",CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH:"true",CLAUDE_MEM_WORK_VIEW_REFRESH_INTERVAL_MIN:"10",CLAUDE_MEM_WORK_VIEW_SHARED_STATE:"",CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER:"",CLAUDE_MEM_WORK_VIEW_COPY_MODEL:"",CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER:"",CLAUDE_MEM_DREX_API_KEY:"",CLAUDE_MEM_DREX_MODEL:"drex-latest",CLAUDE_MEM_DREX_BASE_URL:"",CLAUDE_MEM_WORK_VIEW_AGENT:"",CLAUDE_MEM_WORK_VIEW_CLAUDE_MODEL:"",CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT:"",CLAUDE_MEM_WORK_VIEW_CODEX_MODEL:"",CLAUDE_MEM_WORK_VIEW_GEMINI_MODEL:"",CLAUDE_MEM_WORK_VIEW_OPENCODE_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_TIMEOUT_MS:String(gn.timeoutMs),CLAUDE_MEM_WORK_VIEW_MAX_OUTPUT_TOKENS:String(gn.maxOutputTokens),CLAUDE_MEM_WORK_VIEW_REVIEW_BATCH:"8",CLAUDE_MEM_CORPUS_AGENT:"",CLAUDE_MEM_API_AGENT_EXTRA_BODY:"",CLAUDE_MEM_WORK_VIEW_TEXT_LANGUAGE:"",CLAUDE_MEM_BACKUP_ENABLED:"false",CLAUDE_MEM_BACKUP_INTERVAL_HOURS:"24",CLAUDE_MEM_BACKUP_RETAIN_COUNT:"7",CLAUDE_MEM_TELEGRAM_ENABLED:"true",CLAUDE_MEM_TELEGRAM_BOT_TOKEN:"",CLAUDE_MEM_TELEGRAM_CHAT_ID:"",CLAUDE_MEM_TELEGRAM_WRAPUPS_ENABLED:"true",CLAUDE_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED:"false",CLAUDE_MEM_TELEGRAM_WRAPUP_ROUTES:"{}",CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:"security_alert,sensitive",CLAUDE_MEM_TELEGRAM_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_ENABLED:"false",CLAUDE_MEM_GROK_BOT_AWARENESS_AGENT_IDS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_URL:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_SECRET:"",CLAUDE_MEM_NOTION_ENABLED:"false",CLAUDE_MEM_NOTION_TOKEN:"",CLAUDE_MEM_NOTION_DATABASE_ID:"",CLAUDE_MEM_NOTION_AUTO_CREATE_PROPERTIES:"true",CLAUDE_MEM_HINDSIGHT_ENABLED:"false",CLAUDE_MEM_HINDSIGHT_URL:"http://localhost:8888",CLAUDE_MEM_HINDSIGHT_API_KEY:"",CLAUDE_MEM_HINDSIGHT_BANK_ID:"claude-mem",CLAUDE_MEM_GBRAIN_ENABLED:"false",CLAUDE_MEM_GBRAIN_BIN:"gbrain",CLAUDE_MEM_GBRAIN_SLUG_PREFIX:"claude-mem",CLAUDE_MEM_PERSONAL_AI_DIR:"",CLAUDE_MEM_GROK_BOT_INJECT_ENABLED:"true",CLAUDE_MEM_GROK_BOT_INJECT_AGENT_IDS:"*",CLAUDE_MEM_GROK_BOT_INJECT_TIER:"episode",CLAUDE_MEM_GROK_BOT_INJECT_WINDOW:"80",CLAUDE_MEM_GROK_BOT_INJECT_FALLBACK:"house",CLAUDE_MEM_GROK_BOT_INJECT_PLATFORM_SOURCE:"",CLAUDE_MEM_GROK_BOT_INJECT_PROJECTS_BY_AGENT:"",CLAUDE_MEM_GROK_BOT_INJECT_MAX_LINE_CHARS:"160",CLAUDE_MEM_GROK_BOT_INJECT_DEBOUNCE_MS:"1500",CLAUDE_MEM_GROK_BOT_INJECT_STANDING_LINE:"",CLAUDE_MEM_CCS_ALIGN_ENABLED:"true",CLAUDE_MEM_CCS_ALIGN_VIEWER_IDS:"ccs-align",CLAUDE_MEM_CCS_ALIGN_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_CCS_ALIGN_PATCH_SHADOWS:"false",CLAUDE_MEM_QUEUE_ENGINE:"sqlite",CLAUDE_MEM_REDIS_URL:"",CLAUDE_MEM_REDIS_HOST:"127.0.0.1",CLAUDE_MEM_REDIS_PORT:"6379",CLAUDE_MEM_REDIS_MODE:"external",CLAUDE_MEM_QUEUE_REDIS_PREFIX:`claude_mem_${process.env.CLAUDE_MEM_WORKER_PORT??String(Dt())}`,CLAUDE_MEM_AUTH_MODE:"api-key",CLAUDE_MEM_RUNTIME:"worker",CLAUDE_MEM_SERVER_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(Mt())}`,CLAUDE_MEM_SERVER_API_KEY:"",CLAUDE_MEM_SERVER_PROJECT_ID:"",CLAUDE_MEM_SERVER_BETA_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(Mt())}`,CLAUDE_MEM_SERVER_BETA_API_KEY:"",CLAUDE_MEM_SERVER_BETA_PROJECT_ID:"",CLAUDE_MEM_DEDUP_ENABLED:"false",CLAUDE_MEM_DEDUP_COSINE_THRESHOLD:"0.80",CLAUDE_MEM_DEDUP_IDF_VETO_DF:"10",CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS:"2",CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS:"10",CLAUDE_MEM_DEDUP_MAX_SCAN:"2000",CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS:"50000",CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED:"false",CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED:"false",CLAUDE_MEM_TOOL_USES_RETENTION_DAYS:"0",CLAUDE_MEM_LOG_RETENTION_DAYS:"30",CLAUDE_MEM_WORKER_AUTOSTART:"true",CLAUDE_MEM_AUTO_UPDATE:"true",CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL:"",CLAUDE_MEM_PROJECT_NAME_SOURCE:"path",CLAUDE_MEM_WIRE_GATEWAY_PORT:String(37600+(process.getuid?.()??77)%100),CLAUDE_MEM_WIRE_GATEWAY_HOST:"127.0.0.1",CLAUDE_MEM_WIRE_GATEWAY_AUTOSTART:"true",CLAUDE_MEM_WIRE_GATEWAY_DRAIN_TIMEOUT_MS:"600000",CLAUDE_MEM_WIRE_GATEWAY_MAX_REQUEST_BYTES:"67108864",CLAUDE_MEM_WIRE_GATEWAY_RETENTION_DAYS:"7",CLAUDE_MEM_WIRE_GATEWAY_RECORDING:"",CLAUDE_MEM_WIRE_GATEWAY_OUTBOUND_REDACTION:"false",CLAUDE_MEM_WIRE_GATEWAY_FORWARD_SUBSCRIPTION_SIGNINS:"false",CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_MODE:"false",CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_ROW_FORMAT:"timeline",CLAUDE_MEM_WIRE_GATEWAY_MEMORY_INJECTION:"true",CLAUDE_MEM_WIRE_GATEWAY_DURABLE_HEADER:"true",CLAUDE_MEM_WIRE_GATEWAY_CONTEXT_TIMEOUT_MS:"1500",CLAUDE_MEM_WIRE_GATEWAY_MEMORY_SEARCH_TOOL:"false",CLAUDE_MEM_WIRE_GATEWAY_OTLP:"true",CLAUDE_MEM_WIRE_GATEWAY_MAGPIE_RECORDINGS_DIR:"",CLAUDE_MEM_WIRE_GATEWAY_SHARED:"false",CLAUDE_MEM_WIRE_GATEWAY_SHARED_HOST:"0.0.0.0",CLAUDE_MEM_WIRE_GATEWAY_SHARED_PORT:"",CLAUDE_MEM_WIRE_GATEWAY_ALLOW_IPS:""};static getAllDefaults(){return{...this.DEFAULTS}}static defaultsForSettingsPath(e){let n={...this.DEFAULTS},r=(0,ne.dirname)(e),s=String(Zr(process.env.CLAUDE_MEM_WORKER_PORT)??Dt(r)),o=process.env.CLAUDE_MEM_SERVER_PORT??String(Mt(r));return n.CLAUDE_MEM_WORKER_PORT=s,n.CLAUDE_MEM_QUEUE_REDIS_PREFIX=`claude_mem_${s}`,n.CLAUDE_MEM_SERVER_URL=`http://127.0.0.1:${o}`,n.CLAUDE_MEM_SERVER_BETA_URL=`http://127.0.0.1:${o}`,n}static get(e){let n=process.env[e]??this.DEFAULTS[e];return e==="CLAUDE_MEM_WORKER_HOST"?this.normalizeLoopbackHost(n):e==="CLAUDE_MEM_DATA_DIR"?oe(n):n}static normalizeLoopbackHost(e){return e==="localhost"?"127.0.0.1":e}static finalizeSettings(e,n,r=console.warn){let s=n?this.applyEnvOverrides(e,r):e;s.CLAUDE_MEM_WORKER_HOST=this.normalizeLoopbackHost(s.CLAUDE_MEM_WORKER_HOST);let o=s.CLAUDE_MEM_DATA_DIR?.trim();return o&&s.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH===this.DEFAULTS.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH&&(s.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH=(0,ne.join)(oe(o),"transcript-watch.json")),s}static getInt(e){let n=this.get(e);return parseInt(n,10)}static environmentOverride(e,n=console.warn){if(process.env[e]!==void 0)return process.env[e];if(e==="CLAUDE_MEM_EMBEDDING_PROCESS_NICE")return process.env.CLAUDE_MEM_CHROMA_PROCESS_NICE;if(e==="CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO")return process.env.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO;if(e==="CLAUDE_MEM_EMBEDDING_MAX_THREADS"){let s=process.env.CLAUDE_MEM_CHROMA_MAX_THREADS?.trim();return s&&s!=="0"?s:void 0}if(e!=="CLAUDE_MEM_SEARCH_BY_MEANING")return;if(process.env.CLAUDE_MEM_DISABLE_VECTOR_SEARCH?.trim().toLowerCase()==="true")return"false";if(process.env.CLAUDE_MEM_CHROMA_MODE?.trim().toLowerCase()==="remote")return ns("env",n),"false";let r=process.env.CLAUDE_MEM_CHROMA_ENABLED;return r==="true"||r==="false"?r:void 0}static resetRemoteChromaWarningsForTest(){fn.clear()}static applyEnvOverrides(e,n=console.warn){let r={...e};for(let s of Object.keys(this.DEFAULTS)){let o=this.environmentOverride(s,n);o!==void 0&&(r[s]=o)}return r}static loadFromFile(e,n=!0,r={}){let s=r.warn??console.warn,o=i=>this.finalizeSettings(i,n,s);try{let i=this.defaultsForSettingsPath(e);if(!(0,te.existsSync)(e)){if(!r.readOnly)try{let u={...i};delete u.CLAUDE_MEM_SEARCH_BY_MEANING,Z(e,u,{mode:384});for(let f of ts)de(e,f.markerTag);de(e,xe),de(e,rt),s("[SETTINGS] Created settings file with defaults:",e)}catch(u){s("[SETTINGS] Failed to create settings file, using in-memory defaults:",e,u instanceof Error?u.message:String(u))}return o(i)}let a=(0,te.readFileSync)(e,"utf-8"),c=Qt(a),_=Ce(c),d=_!==c,E=or(c),l=d&&Object.keys(E).some(u=>u!=="env");if(d&&!l&&!r.readOnly)try{Z(e,_,{mode:384}),s("[SETTINGS] Migrated settings file from nested to flat schema:",e)}catch(u){s("[SETTINGS] Failed to auto-migrate settings file:",e,u instanceof Error?u.message:String(u))}if(_.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES===zi&&(_={..._,CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:this.DEFAULTS.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES},!r.readOnly))try{Z(e,l?{...E,env:_}:_,{mode:384}),s("[SETTINGS] Migrated Telegram trigger types off the legacy default:",e)}catch(u){s("[SETTINGS] Failed to migrate Telegram trigger types:",e,u instanceof Error?u.message:String(u))}let m=ia(_,e);if(m!==null){let u=String(_.CLAUDE_MEM_MODEL).trim();if(_={..._,CLAUDE_MEM_MODEL:m},!r.readOnly)try{Z(e,l?{...E,env:_}:_,{mode:384}),s(`[SETTINGS] Migrated Claude model off the pinned ${u} to ${m}:`,e)}catch(f){s("[SETTINGS] Failed to migrate the pinned Claude model:",e,f instanceof Error?f.message:String(f))}}if(aa(_)){let u=String(_.CLAUDE_MEM_OPENROUTER_MODEL).trim();if(_={..._,CLAUDE_MEM_OPENROUTER_MODEL:this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL},!r.readOnly)try{Z(e,l?{...E,env:_}:_,{mode:384}),s(`[SETTINGS] Migrated OpenRouter model off the retired default ${u} to ${this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL}:`,e)}catch(f){s("[SETTINGS] Failed to migrate the retired OpenRouter model:",e,f instanceof Error?f.message:String(f))}}let A=ca(_.CLAUDE_MEM_CLOUD_SYNC_HUB_URL);if(A!==null&&(_={..._,CLAUDE_MEM_CLOUD_SYNC_HUB_URL:A},!r.readOnly))try{Z(e,l?{...E,env:_}:_,{mode:384}),s("[SETTINGS] Migrated cloud sync hub URL to",A,"from a retired hub host:",e)}catch(u){s("[SETTINGS] Failed to migrate cloud sync hub URL:",e,u instanceof Error?u.message:String(u))}for(let u of ts){if((0,te.existsSync)(st(e,u.markerTag))||this.DEFAULTS[u.key]===u.legacy)continue;if(_[u.key]!==u.legacy){r.readOnly||de(e,u.markerTag);continue}if(r.readOnly&&u.applyOnlyWhenSaved)continue;let f=_;if(_={..._,[u.key]:this.DEFAULTS[u.key]},!r.readOnly)try{Z(e,l?{...E,env:_}:_,{mode:384}),de(e,u.markerTag),s(`[SETTINGS] Migrated ${u.key} off the old ${u.legacy}${u.unit} default to ${this.DEFAULTS[u.key]}${u.unit}:`,e)}catch(D){u.applyOnlyWhenSaved&&(_=f);let P=`${u.key}\0${e}`;yt.has(P)||(yt.add(P),s(u.applyOnlyWhenSaved?`[SETTINGS] Failed to migrate ${u.key}; keeping the saved ${u.legacy} (reported once per process):`:`[SETTINGS] Failed to migrate ${u.key}; using the new default in memory (reported once per process):`,e,D instanceof Error?D.message:String(D)))}}let S=nt(_.CLAUDE_MEM_DISABLE_VECTOR_SEARCH),g=nt(_.CLAUDE_MEM_CHROMA_MODE),M=typeof S=="string"&&S.trim().toLowerCase()==="true",I=typeof g=="string"&&g.trim().toLowerCase()==="remote",y=nt(_.CLAUDE_MEM_CHROMA_ENABLED)==="false",h=_.CLAUDE_MEM_SEARCH_BY_MEANING!==void 0;!h&&I&&ns(e,s),_.CLAUDE_MEM_EMBEDDING_PROCESS_NICE===void 0&&_.CLAUDE_MEM_CHROMA_PROCESS_NICE!==void 0&&(_={..._,CLAUDE_MEM_EMBEDDING_PROCESS_NICE:_.CLAUDE_MEM_CHROMA_PROCESS_NICE}),_.CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO===void 0&&_.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO!==void 0&&(_={..._,CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:_.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO});let T=nt(_.CLAUDE_MEM_CHROMA_MAX_THREADS),k=typeof T=="number"&&Number.isFinite(T)?String(T):typeof T=="string"?T.trim():"";if(_.CLAUDE_MEM_EMBEDDING_MAX_THREADS===void 0&&k&&k!=="0"&&(_={..._,CLAUDE_MEM_EMBEDDING_MAX_THREADS:k}),!h&&(M||I)){if(_={..._,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!r.readOnly&&!(0,te.existsSync)(st(e,xe)))try{Z(e,l?{...E,env:_}:_,{mode:384}),de(e,xe)}catch(u){s("[SETTINGS] Failed to save the keyword-only search setting:",e,u instanceof Error?u.message:String(u))}}else if(!(0,te.existsSync)(st(e,xe)))if(!h&&y){if(_={..._,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!r.readOnly)try{Z(e,l?{...E,env:_}:_,{mode:384}),de(e,xe)}catch(u){s("[SETTINGS] Failed to save the keyword-only search setting:",e,u instanceof Error?u.message:String(u))}}else r.readOnly||de(e,xe);if(!(0,te.existsSync)(st(e,rt))){let u=_.CLAUDE_MEM_SEARCH_MAX_DISTANCE;if(typeof u=="number"||typeof u=="string"&&u.trim()!==""){if(_={..._,CLAUDE_MEM_SEARCH_MAX_DISTANCE:i.CLAUDE_MEM_SEARCH_MAX_DISTANCE},!r.readOnly)try{Z(e,l?{...E,env:_}:_,{mode:384}),de(e,rt),s("[SETTINGS] Reset the Chroma CLAUDE_MEM_SEARCH_MAX_DISTANCE cutoff. Set it again using cosine distance:",e)}catch(D){let P=`${rt}\0${e}`;yt.has(P)||(yt.add(P),s("[SETTINGS] Could not save the cosine-distance migration. The old Chroma cutoff is disabled in memory:",e,D instanceof Error?D.message:String(D)))}}else r.readOnly||de(e,rt)}let b={...i};for(let u of Object.keys(i))_[u]!==void 0&&(b[u]=na(u,nt(_[u])));return o(b)}catch(i){s("[SETTINGS] Failed to load settings, using defaults:",e,i instanceof Error?i.message:String(i));let a=this.defaultsForSettingsPath(e);return o(a)}}};var ct=String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`,Oe=`(?=${ct}{8})${ct}*[A-Za-z]${ct}*`,z=String.raw`(?:\\{0,3}["'])?`,B=String.raw`\s{0,8}`;function An(t){return new RegExp(`${t}${Oe}`,"gi")}function ss(t){let e=t.replace(/\\.|[a-z]/g,n=>n.length===1?`[${n}${n.toUpperCase()}]`:n);return String.raw`(?:^|\/\/|@|[^\w.\/@%-])${e}`}function Nn(t){return`(?<=${t}${z}${B}[=:]${B}${z})`}function os(t){return`(?<=${t}${z}(?:${B}[=:,]${B}|(?:[ \\t]|\\\\{1,3}t){1,8})${z})`}var vt=String.raw`(?:token|secret|api_key)`,Ut=String.raw`\\{0,3}["']`,On=String.raw`(?<!\\)"`,_a=String.raw`(?:^|[\s?&]|\\[nrt]|${On})`,da=String.raw`(?:^|\n|\\n|${On})[ \t]{0,8}(?:-[ \t]{1,8})?`,Ea=String.raw`(?:${Ut})?[ \t]{0,8}(?:$|\r?\n|\\{1,3}[rn]|#|${On})`,la=new RegExp([`${Nn(String.raw`\b\w*_${vt}`)}${Oe}`,`(?<=${Ut}${vt}${Ut}${B}:${B}${Ut})${Oe}`,`(?<=${_a}${vt}=${z})${Oe}(?!\\(|${ct})`,String.raw`(?<=--(?:[a-z0-9]+[-_])*(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${z})${Oe}`,`(?<=${da}${vt}:[ \\t]{1,8}${z})${Oe}(?=${Ea})`].join("|"),"gi"),ua=String.raw`(?:(?<=\\[nrt])|\b)`;function Ss(t){let e=t.regex.source.replace(/(^|\||\(\?:|\(\?<=)\\b/g,`$1${ua}`);return{...t,regex:new RegExp(e,t.regex.flags)}}var In=String.raw`[^\\\n\r"'\`<]`,hn=String.raw`[^\s=:;,/"'\`\\<>(){}]`,pa=String.raw`(?:${hn}*;[ \t]?)*${hn}+(?::${hn}+)?=`,ma=String.raw`${In}{0,200}?(?<![\w%+/-])(?=[\w%+/-]*\d)[\w%+/-]{12}`,Ta=String.raw`(?<=cookie=${z})[\w%/.~|-]{4,}[ \t]*(?:$|[\\\n\r"'\`])`,Ie=String.raw`(?:\s|\\{1,3}[nrt])`,wt="-[A-Zac-z]{0,8}b",Sa=String.raw`(?:\\{1,2}|[\^\`])(?:\r?\n|(?:\\r)?\\n)`,bn=String.raw`(?:[ \t]|\\{1,3}t|${Sa})`,ga=String.raw`(?:(?<=[\\/].{4})(?:\.[Ee][Xx][Ee])?\\{0,3}["'](?=${Ie}))?`,fa=String.raw`(?:(?<![\\^])[;|&]|(?<![\\^\`](?:\\r|\r)?)(?:\\n|\n))`,gs=String.raw`(?<=\\)'(?!${Ie})`,is=String.raw`(?:(?<!\\)'|(?<=\\)'(?=${Ie}))`,kt=`(?!${Ie}${wt})`,as=String.raw`(?<=\\\\)'(?=${Ie}(?:[-\\$'"]|https?:|[^\s'"\\]+${Ie}-))`,Aa=String.raw`\$'(?:${kt}(?:[^']|(?<=\\)(?!${as})'))*(?:(?<!\\)'|${as})`,ha=String.raw`(?:${Aa}|(?<!\$)${is}(?:${kt}(?:[^']|${gs}))*${is}|"(?:${kt}[^"])*")`,cs=String.raw`(?:${kt}(?!${fa})(?:[^'"]|${gs}|${ha}))*`,Ra=String.raw`\b[Cc][Uu][Rr][Ll]\b${ga}${cs}(?:${Ie}(?=${wt})${cs}){0,2}${Ie}${wt}${bn}{0,8}`,fs=String.raw`--cookie(?:=|${bn}{1,8})`,_s=`(?:${Ra}|${fs})`,Na=String.raw`(?:[^\\\s"'\`<;&|]|(?<=\^)[;&|]|(?:;+[^\s=;&|"'\\<]+)+=)`,Oa=new RegExp([String.raw`(?<=["'])(?=[^\s=;"'\\<]+=)(?<=${_s}[$^]?\\{0,3}["'])${In}{4,}`,String.raw`(?<=${wt}${bn}{0,8}|${fs})(?=[^\s=;"'\\<$^])(?<=${_s})(?=[^\s=;"'\\<$^]+=)${Na}{4,}`].join("|"),"g"),Ia=/cookie/i,ba=/curl|--cookie/i,La=/aws_secret_access_key|secretaccesskey/i,Ca=/aws_session_token|sessiontoken/i,Da=/accountkey|sharedaccesskey/i,Ma=/gh[oprsu]_|github_pat_/,ya=/gl(?:pat|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat|oas)-/,va=/st\.[0-9a-f]{8}-[0-9a-f]{4}-/,Ua=/hooks\.slack\.com/i,wa=/discord(?:app)?\.com/i,ka=/passw|_pwd/i,xa=/token|secret|api[_-]key/i,ds=/authorization/i,Pa=/bearer/i,Fa=/basic/i,$a=/re_[1-9A-HJ-NP-Za-km-z]{8}_/,As={cookie_header:t=>Ia.test(t),curl_cookie:t=>ba.test(t),url_credentials:t=>t.includes("://")&&t.includes("@"),aws_access_key:t=>t.includes("AKIA")||t.includes("ASIA"),aws_secret_key:t=>La.test(t),posthog_key:t=>t.includes("phx_"),aws_session_token:t=>Ca.test(t),azure_connection_key:t=>Da.test(t),readme_key:t=>t.includes("rdme_"),github_pat:t=>t.includes("_")&&Ma.test(t),openai_key:t=>t.includes("sk-"),resend_key:t=>$a.test(t),anthropic_key:t=>t.includes("sk-ant-"),slack_token:t=>t.includes("xox")||t.includes("xapp-"),sourcegraph_token:t=>t.includes("sgp_")||t.includes("slk_"),telegram_bot_token:t=>t.includes(":A"),jwt:t=>t.includes("eyJ"),langsmith_key:t=>t.includes("lsv2_"),private_key_pem:t=>t.includes("PRIVATE KEY"),stripe_key:t=>t.includes("_live_")||t.includes("_test_")||t.includes("whsec_"),shippo_token:t=>t.includes("shippo_"),square_token:t=>t.includes("EAAA")||t.includes("sq0"),google_api_key:t=>t.includes("AIza")||t.includes("AQ.Ab"),pinecone_key:t=>t.includes("pcsk_"),google_oauth_token:t=>t.includes("ya29."),google_oauth_secret:t=>t.includes("GOCSPX-"),duffel_token:t=>t.includes("duffel_"),mapbox_token:t=>t.includes("sk.eyJ")||t.includes("tk.eyJ"),mailgun_key:t=>t.includes("key-"),gitlab_token:t=>ya.test(t),huggingface_token:t=>t.includes("hf_"),apify_token:t=>t.includes("apify_api_"),replicate_token:t=>t.includes("r8_"),planetscale_token:t=>t.includes("pscale_"),contentful_token:t=>t.includes("CFPAT-"),npm_token:t=>t.includes("npm_"),docker_pat:t=>t.includes("dckr_"),onepassword_token:t=>t.includes("ops_eyJ")||t.includes("A3-"),linear_key:t=>t.includes("lin_api_"),notion_token:t=>t.includes("ntn_")||t.includes("secret_"),buildkite_token:t=>t.includes("bkua_"),sendgrid_key:t=>t.includes("SG."),brevo_key:t=>t.includes("sib-"),age_secret_key:t=>t.includes("AGE-SECRET-KEY-1"),digitalocean_token:t=>t.includes("_v1_"),shopify_token:t=>t.includes("shp")&&t.includes("_"),circleci_token:t=>t.includes("CCIPAT_"),pypi_token:t=>t.includes("pypi-AgE"),rubygems_key:t=>t.includes("rubygems_"),frameio_token:t=>t.includes("fio-u-"),databricks_token:t=>t.includes("dapi"),clojars_token:t=>t.includes("CLOJARS_"),vault_token:t=>t.includes("hvs.")||t.includes("hvb."),terraform_cloud_token:t=>t.includes(".atlasv1."),nvidia_nim_key:t=>t.includes("nvapi-"),runcrate_key:t=>t.includes("rc_live_"),infracost_key:t=>t.includes("ico-"),cloudflare_token:t=>t.includes("cfk_")||t.includes("cfut_")||t.includes("cfat_"),netlify_token:t=>t.includes("nfp_")||t.includes("nfc_")||t.includes("nfo_"),vercel_token:t=>t.includes("vc")&&t.includes("_"),tailscale_key:t=>t.includes("tskey-"),fly_token:t=>t.includes("fo1_")||t.includes("fm1")||t.includes("fm2_"),groq_key:t=>t.includes("gsk_"),xai_key:t=>t.includes("xai-"),perplexity_key:t=>t.includes("pplx-"),neon_api_key:t=>t.includes("napi_"),supabase_token:t=>t.includes("sbp_")||t.includes("sb_secret_"),sentry_token:t=>t.includes("sntry"),grafana_token:t=>t.includes("glsa_")||t.includes("glc_"),postman_key:t=>t.includes("PMAK-"),sonar_token:t=>t.includes("sqa_")||t.includes("sqp_")||t.includes("squ_")||t.includes("sqco_"),new_relic_key:t=>t.includes("NRAK-"),figma_token:t=>t.includes("figd_"),scalingo_token:t=>t.includes("tk-us-"),airtable_token:t=>t.includes("pat"),pulumi_token:t=>t.includes("pul-"),infisical_token:t=>va.test(t),doppler_token:t=>t.includes("dp."),heroku_key:t=>t.includes("HRKU-AA"),prefect_key:t=>t.includes("pnu_"),atlassian_token:t=>t.includes("ATATT3"),slack_webhook:t=>Ua.test(t),discord_webhook:t=>wa.test(t),claude_mem_key:t=>t.includes("cmem_")||t.includes("cm_pro_"),generic_password:t=>ka.test(t),generic_token:t=>xa.test(t),bearer_token:t=>ds.test(t)&&Pa.test(t),basic_auth:t=>ds.test(t)&&Fa.test(t)},Ha=[{name:"cookie_header",regex:new RegExp(`(?<=(?:\\b(?:set-)?cookie)${z}${B}[=:]${B}(?:\\[${B})?${z})(?![ \\t])(?=${pa}|${ma}|${Ta})${In}{4,}`,"gi")},{name:"curl_cookie",regex:Oa},{name:"url_credentials",regex:/(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'"<>]*:)(?![${<])(?:[^\s\/@'"<>]+(?:@[^\s\/@?#\\'"<>]*)*|(?:@[^\s\/@?#\\'"<>]*)+)(?=@)/gi},{name:"aws_access_key",regex:/(?:AKIA|ASIA)[0-9A-Z]{16}/g},{name:"aws_secret_key",regex:new RegExp(`${os(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=_-]|[.][A-Za-z0-9])`,"gi")},{name:"posthog_key",regex:/\bphx_[A-Za-z0-9_]{43,48}(?!\w)/g},{name:"aws_session_token",regex:new RegExp(`${os(String.raw`\b(?:aws_session_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}(?![A-Za-z0-9/+=_-]|[.][A-Za-z0-9])`,"gi")},{name:"azure_connection_key",regex:new RegExp(`${Nn(String.raw`\b(?:AccountKey|SharedAccessKey)`)}(?:[A-Za-z0-9+/]{86}==|[A-Za-z0-9+/]{43}=)(?![A-Za-z0-9+/=])`,"gi")},{name:"readme_key",regex:/\brdme_[a-z0-9]{70}(?!\w)/g},{name:"github_pat",regex:/\bgh[oprsu]_[A-Za-z0-9]{36}\b|\bghs_[A-Za-z0-9._-]{35,}[A-Za-z0-9_-]|\bgithub_pat_[A-Za-z0-9_]{82}\b/g},{name:"openai_key",regex:/\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"resend_key",regex:/\bre_[1-9A-HJ-NP-Za-km-z]{8}_[1-9A-HJ-NP-Za-km-z]{24}(?!\w)/g},{name:"anthropic_key",regex:/\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"slack_token",regex:/\b(?:xox[abceprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)|\bxoxd-[A-Za-z0-9%+\/=_-]{10,}/g},{name:"sourcegraph_token",regex:/\b(?:sgp_(?:[a-fA-F0-9]{16}|local)_[a-fA-F0-9]{40}|sgp_[a-fA-F0-9]{40}|slk_[a-f0-9]{64})(?!\w)/g},{name:"telegram_bot_token",regex:/(?<=\b|\bbot)[0-9]{6,16}:A[A-Za-z0-9_-]{34}(?![\w-])/g},{name:"jwt",regex:/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g},{name:"langsmith_key",regex:/\blsv2_(?:pt|sk)_[a-f0-9]{32}_[a-f0-9]{10}(?!\w)/g},{name:"private_key_pem",regex:/-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----(?:(?:(?!-----BEGIN )[\s\S])*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----|(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z-]+: [^\r\n\\]*)*(?:(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{60,}={0,2}(?=[\s"'\\]|$))+(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{16,}={0,2}(?=(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n){0,4}(?:\\{0,3}["']|$)))?|(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{16,}={0,2}(?=(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n){0,4}(?:\\{0,3}["']|$))))/g},{name:"stripe_key",regex:/\b(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}|whsec_[A-Za-z0-9]{32,})\b/g},{name:"shippo_token",regex:/\bshippo_(?:live|test)_[a-fA-F0-9]{40}(?!\w)/g},{name:"square_token",regex:/(?<![+/])\bEAAA[A-Za-z0-9_-]{60}(?![\w+/=-])|\bsq0(?:atp-[A-Za-z0-9_-]{22}|cs[bp]-[A-Za-z0-9_-]{43})(?![\w-])/g},{name:"google_api_key",regex:/\b(?:AIza[0-9A-Za-z_-]{35}|AQ\.Ab[0-9A-Za-z_-]{40,})(?!\w)/g},{name:"pinecone_key",regex:/\bpcsk_[A-Za-z0-9]{5,6}_[A-Za-z0-9]{63}(?!\w)/g},{name:"google_oauth_token",regex:/\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?!\w)/g},{name:"google_oauth_secret",regex:/\bGOCSPX-[A-Za-z0-9_-]{28}(?![\w-])/g},{name:"duffel_token",regex:/\bduffel_(?:test|live)_[A-Za-z0-9_=-]{43}(?![\w=-])/g},{name:"mapbox_token",regex:/\b(?:sk|tk)\.eyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{20,}(?![\w.-])/g},{name:"mailgun_key",regex:/\bkey-[0-9a-f]{32}(?![\w-])/g},{name:"gitlab_token",regex:/\bgl(?:pat|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat|oas)-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*(?!\w)/g},{name:"huggingface_token",regex:/\bhf_[A-Za-z0-9]{30,}\b/g},{name:"apify_token",regex:/\bapify_api_[A-Za-z0-9]{36}(?!\w)/g},{name:"replicate_token",regex:/\br8_[A-Za-z0-9_-]{37}(?![\w-])/g},{name:"planetscale_token",regex:/(?<=\b|-p)pscale_(?:tkn|oauth|pw)_[A-Za-z0-9_.=-]{32,}(?!\w)/g},{name:"contentful_token",regex:/\bCFPAT-[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"npm_token",regex:/\bnpm_[A-Za-z0-9]{36}\b/g},{name:"docker_pat",regex:/\bdckr_[po]at_[A-Za-z0-9_-]{27,}(?!\w)/g},{name:"onepassword_token",regex:/\bops_eyJ[A-Za-z0-9+/]{250,}={0,3}(?![\w+/=])|\bA3-[A-Z0-9]{6}-(?:[A-Z0-9]{11}|[A-Z0-9]{6}-[A-Z0-9]{5})-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}(?![\w-])/g},{name:"linear_key",regex:/\blin_api_[A-Za-z0-9]{40}(?!\w)/g},{name:"notion_token",regex:/\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g},{name:"buildkite_token",regex:/\bbkua_[a-z0-9]{40}(?!\w)/g},{name:"brevo_key",regex:/\bx(?:key|smtp)sib-[a-f0-9]{64}-[A-Za-z0-9]{16}(?!\w)/g},{name:"age_secret_key",regex:/\bAGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}(?![\w-])/g},{name:"sendgrid_key",regex:/\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"digitalocean_token",regex:/\bdo[opr]_v1_[a-f0-9]{64}\b/g},{name:"shopify_token",regex:/\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/g},{name:"circleci_token",regex:/\bCCIPAT_[A-Za-z0-9]{22}_[a-fA-F0-9]{40}(?!\w)/g},{name:"pypi_token",regex:/\bpypi-AgE[A-Za-z0-9_-]{50,}(?!\w)/g},{name:"rubygems_key",regex:/\brubygems_[a-f0-9]{48}(?!\w)/g},{name:"frameio_token",regex:/\bfio-u-[A-Za-z0-9_=-]{64}(?![\w=-])/g},{name:"databricks_token",regex:/\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g},{name:"clojars_token",regex:/\bCLOJARS_[A-Za-z0-9]{60}(?!\w)/g},{name:"vault_token",regex:/\b(?:hvs\.[\w-]{90,120}|hvb\.[\w-]{138,300})(?![\w-])/g},{name:"terraform_cloud_token",regex:/\b[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9]{67}(?!\w)/g},{name:"nvidia_nim_key",regex:/\bnvapi-[A-Za-z0-9_-]{32,}(?!\w)/g},{name:"runcrate_key",regex:/\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g},{name:"infracost_key",regex:/\bico-[A-Za-z0-9]{32}(?![\w-])/g},{name:"cloudflare_token",regex:/\bcf(?:k|ut|at)_[A-Za-z0-9_-]{40,}(?!\w)/g},{name:"netlify_token",regex:/\bnf[cop]_(?=[A-Za-z_]{0,35}\d)[A-Za-z0-9_]{36}(?!\w)/g},{name:"vercel_token",regex:/\bvc[ipark]_[A-Za-z0-9]{24,}(?!\w)/g},{name:"tailscale_key",regex:/\btskey-[a-z]+-[A-Za-z0-9]{6,}-[A-Za-z0-9]{16,}(?!\w)/g},{name:"fly_token",regex:/\b(?:fo1_[A-Za-z0-9_-]{43}|fm(?:1[ar]|2)_[A-Za-z0-9+\/]{100,}={0,3})(?![A-Za-z0-9+\/=_-])/g},{name:"groq_key",regex:/\bgsk_[A-Za-z0-9]{52}(?!\w)/g},{name:"xai_key",regex:/\bxai-[A-Za-z0-9_]{80}(?!\w)/g},{name:"perplexity_key",regex:/\bpplx-[A-Za-z0-9]{48}(?!\w)/g},{name:"neon_api_key",regex:/\bnapi_[A-Za-z0-9]{64}(?!\w)/g},{name:"supabase_token",regex:/\b(?:sbp_[a-f0-9]{40}|sb_secret_[A-Za-z0-9_-]{20,})(?!\w)/g},{name:"sentry_token",regex:/\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+\/]{20,}={0,2}_[A-Za-z0-9+\/]{43}(?![\w+\/]))/g},{name:"grafana_token",regex:/\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+\/]{32,400}={0,2}(?![\w+\/=]))/g},{name:"postman_key",regex:/\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g},{name:"sonar_token",regex:/\b(?:sq[apu]_[0-9a-f]{40}|sqco_[A-Za-z0-9]{59})(?!\w)/g},{name:"new_relic_key",regex:/\bNRAK-[A-Za-z0-9]{27}(?!\w)/g},{name:"figma_token",regex:/\bfigd_[A-Za-z0-9_-]{40,}(?!\w)/g},{name:"scalingo_token",regex:/\btk-us-[\w-]{48}(?![\w-])/g},{name:"airtable_token",regex:/\bpat[A-Za-z0-9]{14}\.[a-f0-9]{64}(?!\w)/g},{name:"pulumi_token",regex:/\bpul-[a-f0-9]{40}(?!\w)/g},{name:"infisical_token",regex:/\bst\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[0-9a-f]{32}(?:\.[0-9a-f]{32})?(?!\w|\.\w)/g},{name:"doppler_token",regex:/\bdp\.(?:(?:pt|ct|sa|said|scim|audit)\.|st\.(?:[a-z0-9_-]{2,35}\.)?)[A-Za-z0-9]{40,44}(?!\w)/g},{name:"heroku_key",regex:/\bHRKU-AA[0-9A-Za-z_-]{58}(?![\w-])/g},{name:"prefect_key",regex:/\bpnu_[A-Za-z0-9]{36}(?!\w)/g},{name:"atlassian_token",regex:/\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g},{name:"slack_webhook",regex:new RegExp(String.raw`(?<=${ss(String.raw`hooks\.slack\.com`)}\/(?:services|workflows|triggers)\/T[A-Z0-9]+\/[A-Z0-9]+\/(?:[0-9]+\/)?)[A-Za-z0-9]{20,}(?!\w)`,"g")},{name:"discord_webhook",regex:new RegExp(String.raw`(?<=${ss(String.raw`(?:(?:ptb|canary)\.)?discord(?:app)?\.com`)}\/api\/(?:v\d+\/)?webhooks\/[0-9]{17,20}\/)[A-Za-z0-9_-]{60,}(?![\w-])`,"g")},{name:"claude_mem_key",regex:/\bcmem_[A-Za-z0-9_-]{32,}|\bcm_pro_[A-Za-z0-9_-]{8,}/g}].map(Ss),Wa=[{name:"generic_password",regex:An(Nn(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`))},{name:"generic_token",regex:la},{name:"bearer_token",regex:An(`(?<=\\bAuthorization${z}${B}:${B}${z}Bearer${B})`)},{name:"basic_auth",regex:An(`(?<=\\bAuthorization${z}${B}:${B}${z}Basic${B})`)}].map(Ss),Ba=Ha.map(t=>({...t,prefilter:As[t.name]})),Ga=Wa.map(t=>({...t,prefilter:As[t.name]})),ja="credential_reader_output",hE=`<redacted type='${ja}'/>`,j=String.raw`[^|;&\n]{0,500}`,U=String.raw`[ \t]+`,Ee=String.raw`(?:${U}-[^\s|;&]+(?:${U}[^\s|;&-][^\s|;&]*)?){0,20}`;function F(t,e){return new RegExp(String.raw`(?<![\w.-])${t}(?:\.exe)?${e}`,"i")}var RE=[F("security",String.raw`${Ee}${U}find-(?:generic|internet)-password\b(?=${j}\s-[a-z]*[wg]\b)`),F("gh",String.raw`${Ee}${U}auth${U}token\b`),F("aws",String.raw`\s${j}\bsecretsmanager${U}get-secret-value\b`),F("aws",String.raw`\s${j}\bssm${U}get-parameters?(?:-by-path)?\b(?=${j}--with-decryption\b)`),F("aws",String.raw`\s${j}\bconfigure${U}get\b${j}aws_(?:secret_access_key|session_token)\b`),F("aws",String.raw`\s${j}\becr(?:-public)?${U}get-(?:login-password|authorization-token)\b`),F("aws",String.raw`\s${j}\bcodeartifact${U}get-authorization-token\b`),F("gcloud",String.raw`\s${j}\bsecrets${U}versions${U}access\b`),F("az",String.raw`\s${j}\bkeyvault${U}secret${U}show\b`),F("az",String.raw`\s${j}(?<![\w-])(?:keys${U}list|list-keys|show-connection-string|acr${U}credential${U}show)(?![\w-])`),F("op",String.raw`${Ee}${U}read\b`),F("op",String.raw`${Ee}${U}item${U}get\b(?=${j}\s--reveal\b)`),F("bw",String.raw`${Ee}${U}get${U}(?:item|notes|password|totp)\b`),F("doppler",String.raw`${Ee}${U}secrets${U}(?:get\b|download\b(?=${j}--no-file\b))`),F("secret-tool",String.raw`${U}lookup\b`),F("vault",String.raw`${Ee}${U}(?:read|kv${Ee}${U}get)\b`),F("(?:kubectl|oc)",String.raw`\s${j}\bget\s${j}(?<![\w-])secrets?(?![\w-])`),F("(?:kubectl|oc)",String.raw`${Ee}${U}config${U}view\b(?=${j}\s--raw\b)`),F("sops",String.raw`(?:\s${j})?\s(?:decrypt|--decrypt|-d)(?![\w-])`),F("ansible-vault",String.raw`${U}view\b`),F("(?:go|l)?pass",String.raw`${U}show\b`),F("git",String.raw`${Ee}${U}credential(?:${U}fill|-[\w-]+${U}get)\b`),F("heroku",String.raw`${U}config(?::get)?(?![\w:.-])`)];var _t=1024*1024,Xa=64*1024,Ka=1024,Es=new Map,ls=new Set;function hs(t,e){ls.has(t)||(ls.add(t),e())}function Ya(t,e){let n=Es.get(e);if(n!==void 0)return n;let r=null;try{r=new RegExp(e,"g")}catch(s){hs(`invalid\0${e}`,()=>p.warn("REDACT",`custom pattern "${t}" is not a valid regex, so nothing is being redacted for it`,{name:t},s instanceof Error?s:new Error(String(s))))}return Es.set(e,r),r}function Va(t){let e=[];for(let r of t.customPatterns??[]){if(!r.name||r.name.length===0){hs(`nameless\0${r.regex}`,()=>p.warn("REDACT","custom pattern has no name, so nothing is being redacted for it",void 0,{pattern:r}));continue}let s=Ya(r.name,r.regex);s&&e.push({name:r.name,regex:s})}e.push(...Ba),t.genericEnabled&&e.push(...Ga);let n=new Set(t.disabledBuiltinPatterns??[]);return n.size>0?e.filter(r=>!n.has(r.name)):e}function Et(t,e){if(!e.enabled||t.length===0)return{redacted:t,counts:{},oversize:!1};let n=Va(e),r=t.length>_t,s={},o=c=>(s[c]=(s[c]??0)+1,`<redacted type='${c}'/>`),i=t,a=qa(t,n);if(r)i=ps(t,[...Rs(t,n),...a],o);else{a.length>0&&(i=ps(t,[...Rn(t,n),...a],o));for(let c of n)c.prefilter&&!c.prefilter(i)||(c.regex.lastIndex=0,i=i.replace(c.regex,()=>o(c.name)))}return e.logMatches&&Object.keys(s).length>0&&p.debug("REDACT","patterns matched",void 0,{counts:s}),{redacted:i,counts:s,oversize:r}}var us=/(?:\x1b|(?<!\\)\\+u001[bB])\[[0-9;:]*[mK]/g;function qa(t,e){let n=t.replace(us,a=>"<".repeat(a.length));if(n===t)return[];let r="",s=[],o=0,i=a=>{for(r+=t.slice(o,a);o<a;o++)s.push(o)};for(let a of t.matchAll(us))i(a.index),o+=a[0].length;return i(t.length),[...Rn(n,e),...Rn(r,e).map(a=>({...a,start:s[a.start],end:s[a.end-1]+1}))]}function Rn(t,e){return t.length>_t?Rs(t,e):e.flatMap((n,r)=>n.prefilter&&!n.prefilter(t)?[]:Array.from(t.matchAll(n.regex),s=>({start:s.index,end:s.index+s[0].length,name:n.name,priority:r})).filter(s=>s.end>s.start))}function Rs(t,e){let n=[],r=e.findIndex(o=>o.name==="private_key_pem");r!==-1&&n.push(...za(t,r));let s=_t-Xa;for(let o=0;;o+=s){let i=t.slice(o,o+_t),a=o+_t>=t.length;if(e.forEach((c,_)=>{if(!(c.prefilter&&!c.prefilter(i)))for(let d of i.matchAll(c.regex)){if(d[0].length===0)continue;let E=o+d.index,l=E+d[0].length;if(!a&&d.index+d[0].length===i.length&&d.index<s+Ka){let m=t.indexOf(`
`,l);l=m===-1?t.length:m}n.push({start:E,end:l,name:c.name,priority:_})}}),a)return n}}function za(t,e){let n=[],r="(?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----",s=new RegExp(`-----BEGIN ${r}`,"g"),o=new RegExp(`-----END ${r}`,"g");for(let i=s.exec(t);i;i=s.exec(t)){o.lastIndex=s.lastIndex;let a=o.exec(t)?o.lastIndex:t.length;n.push({start:i.index,end:a,name:"private_key_pem",priority:e}),s.lastIndex=a}return n}function ps(t,e,n){e.sort((i,a)=>i.start-a.start);let r=[];for(let i of e){let a=r[r.length-1];if(!a||i.start>=a.end){r.push({...i});continue}a.end=Math.max(a.end,i.end),i.priority<a.priority&&(a.name=i.name,a.priority=i.priority)}let s=[],o=0;for(let i of r)s.push(t.slice(o,i.start),n(i.name)),o=i.end;return s.push(t.slice(o)),s.join("")}function Ja(t){let e=t;if(typeof t=="string"){if(t.trim()==="")return[];try{e=JSON.parse(t)}catch(n){return p.warn("REDACT","failed to parse CLAUDE_MEM_REDACT_CUSTOM_PATTERNS as JSON",void 0,n instanceof Error?n:new Error(String(n))),[]}}return Array.isArray(e)?e.filter(n=>n&&typeof n.name=="string"&&typeof n.regex=="string"):(p.warn("REDACT","CLAUDE_MEM_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring"),[])}function Qa(t){return{enabled:t.CLAUDE_MEM_REDACT_ENABLED==="true",disabledBuiltinPatterns:(t.CLAUDE_MEM_REDACT_DISABLED_BUILTINS??"").split(",").map(e=>e.trim()).filter(Boolean),customPatterns:Ja(t.CLAUDE_MEM_REDACT_CUSTOM_PATTERNS??"[]"),logMatches:t.CLAUDE_MEM_REDACT_LOG_MATCHES==="true",genericEnabled:t.CLAUDE_MEM_REDACT_GENERIC_ENABLED==="true"}}var it=null,ms=0,Za=5e3,at=null,Ts=!1,ec={enabled:!0,disabledBuiltinPatterns:[],customPatterns:[],logMatches:!1},tc=/"CLAUDE_MEM_REDACT_ENABLED"\s*:\s*"true"/;function nc(t){if(!(0,xt.existsSync)(t))return null;try{return(0,xt.readFileSync)(t,"utf-8")}catch{return""}}function rc(t){if(t===null)return!1;try{let e=JSON.parse(Ke(t));return e===null||typeof e!="object"||Array.isArray(e)}catch{return!0}}function sc(t,e,n){return process.env.CLAUDE_MEM_REDACT_ENABLED==="false"||!(at?.enabled===!0||tc.test(e))?n:(Ts||(Ts=!0,p.warn("REDACT","settings.json could not be read; secret redaction stays on until it is repaired",{settingsPath:t,using:at?.enabled?"the last configuration that loaded":"the built-in patterns"})),at?.enabled?at:ec)}function lt(t=Nt){let e=Date.now();if(it&&e-ms<Za)return it;let n=Pe.loadFromFile(t),r=Qa(n),s=nc(t);return rc(s)?it=sc(t,s,r):(it=r,at=r),ms=e,it}var oc=/(?:password|passwd)$|\w_pwd$/i,ic=/(?:^|_)(?:secret|token|api_key)$/i,ac=new RegExp(`^${ct}{8,}$`);function cc(t,e,n){if(!n.genericEnabled)return null;let r=oc.test(t)?"generic_password":ic.test(t)?"generic_token":null;return!r||n.disabledBuiltinPatterns?.includes(r)||!ac.test(e)||!/[A-Za-z]/.test(e)?null:`<redacted type='${r}'/>`}var Ns=/^(?:proxy-)?authorization$/i,_c=new RegExp(`^(${B}Bearer${B})${Oe}`,"i");function dc(t,e,n){if(!n.genericEnabled||n.disabledBuiltinPatterns?.includes("bearer_token")||!Ns.test(t))return null;let r=_c.exec(e);return r?`${r[1]}<redacted type='bearer_token'/>${e.slice(r[0].length)}`:null}var Ec=new RegExp(`^(${B}Basic${B})${Oe}`,"i");function lc(t,e,n){if(!n.genericEnabled||n.disabledBuiltinPatterns?.includes("basic_auth")||!Ns.test(t))return null;let r=Ec.exec(e);return r?`${r[1]}<redacted type='basic_auth'/>${e.slice(r[0].length)}`:null}var uc=/^(?:aws_session_token|SessionToken)$/i,pc=/^[A-Za-z0-9/+=]{100,}$/;function mc(t,e,n){return n.disabledBuiltinPatterns?.includes("aws_session_token")||!uc.test(t)||!pc.test(e)?null:"<redacted type='aws_session_token'/>"}var Tc=/^(?:aws_secret_access_key|SecretAccessKey)$/i,Sc=/^[A-Za-z0-9/+=]{40}$/;function gc(t,e,n){return n.disabledBuiltinPatterns?.includes("aws_secret_key")||!Tc.test(t)||!Sc.test(e)?null:"<redacted type='aws_secret_key'/>"}var Os=/^(?:set-)?cookie$/i;function fc(t,e,n){return n.disabledBuiltinPatterns?.includes("cookie_header")||!Os.test(t)||e.trim().length<4?null:"<redacted type='cookie_header'/>"}function le(t,e=lt()){if(!e.enabled)return t;let n=(r,s)=>{if(typeof r=="string"){let o=s===void 0?null:fc(s,r,e);if(o)return o;let i=Et(r,e);return s===void 0||Object.keys(i.counts).length>0?i.redacted:mc(s,r,e)??gc(s,r,e)??dc(s,r,e)??lc(s,r,e)??cc(s,r,e)??i.redacted}return Array.isArray(r)?r.map(o=>n(o,s!==void 0&&Os.test(s)?s:void 0)):r!==null&&typeof r=="object"?Object.fromEntries(Object.entries(r).map(([o,i])=>[o,n(i,o)])):r};return n(t)}var Ln="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",NE=`${Ln}_-`,OE=`${Ln}_.-`,Is=String.raw`[A-Za-z0-9_\-./+=~!@#%^&*]`,dt=String.raw`(?:\\?["'])?`;var bs=String.raw`password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential`,IE=new RegExp(bs,"gi"),bE=new RegExp(`${dt}[ \\t]*[:=][ \\t]*${dt}(${Is}{8,})`,"y"),LE=new RegExp(`(?<![A-Za-z0-9_.-])${dt}key${dt}[ \\t]*[:=][ \\t]*${dt}(${Is}{16,})`,"gi");var CE=`${Ln}+.-`;var Ls=String.raw`\{\{[A-Z][A-Z0-9_]*_[a-z2-7]{8}\}\}`,DE=new RegExp(Ls,"g"),ME=new RegExp(`^${Ls}$`);var yE=new RegExp(`${bs}|authori[sz]ation|cookie|^key$`);var Ac=1024*1024,Cn="<redacted type='diagnostic_budget'/>",Dn=/^<redacted type='[^']+'\/>$/,re={cookie:"aaaa",awsSecret:"0".repeat(40),awsSession:"0".repeat(100),generic:"a".repeat(40),bearer:"Bearer aaaaaaaa",basic:"Basic aaaaaaaa"};function Cs(t){let e=0,n=!1,r=!1;for(let s=0;s<t.length;s++){let o=t.charCodeAt(s);n?r?r=!1:o===92?r=!0:o===34&&(n=!1):o===34?n=!0:o===58&&e++}return e}function hc(t){for(let e=0;e<t.length;e++){let n=t.charCodeAt(e);if(!(n===32||n===9||n===10||n===13))return n===123||n===91||n===34}return!1}function Ds(t,e=lt()){if(!e.enabled)return t;let n=5e4,r={...e,customPatterns:[],logMatches:!1},s=new Map,o=c=>{let _=c.toLowerCase(),d=s.get(_);if(d!==void 0)return d;let E="none";if(le({[c]:re.cookie},r)[c]!==re.cookie)E="cookie";else if(le({[c]:re.awsSecret},r)[c]!==re.awsSecret)E="aws_secret_key";else if(le({[c]:re.awsSession},r)[c]!==re.awsSession)E="aws_session_token";else if(r.genericEnabled){let l=le({[c]:re.generic},r)[c];l!==re.generic?E=l.includes("generic_password")?"generic_password":"generic_token":(le({[c]:re.bearer},r)[c]!==re.bearer||le({[c]:re.basic},r)[c]!==re.basic)&&(E="auth")}return s.set(_,E),E},i=(c,_=[])=>{for(let S of _)if(o(S)==="cookie"){let g=le({[S]:c},e)[S];if(g!==c)return g;break}let d=Et(c,e).redacted;if(!_.length||Dn.test(d))return d;let E=d,l=new Set,m=[];for(let S of _){let g=o(S);if(!(g==="none"||g==="cookie"||l.has(g))&&(l.add(g),g!=="auth"&&m.push(S),E=le({[S]:E},e)[S],Dn.test(E)))return E}if(E!==d||d===c||!m.length)return E;let A=c.replace(/[A-Za-z]/g,"a").replace(/[0-9]/g,"0");for(let S of m){let g=le({[S]:A},r)[S];if(Dn.test(g))return g}return E},a=(c,_,d=[])=>{if(_>32||--n<0)return Cn;if(typeof c=="string"){if(c.length>Ac)return i(c,d);if(hc(c))try{let E=JSON.parse(c);if(E!==null&&(typeof E=="object"||typeof E=="string")){let l=JSON.stringify(E),m=a(E,_+1,d),A=JSON.stringify(m);if(A!==l||Cs(c)!==Cs(l))return A}}catch{}return i(c,d)}if(Array.isArray(c))return c.length>n?Cn:c.map(E=>a(E,_+1,d));if(c&&typeof c=="object"){let E=Object.entries(c);return E.length*2>n?Cn:Object.fromEntries(E.map(([l,m])=>[a(l,_+1,d),a(m,_+1,d.includes(l)?d:[l,...d])]))}return c};return a(t,0)}var kE=Object.freeze({maxImagesPerEvent:4,maxSourceBytes:3145728,maxCanonicalBytes:3145728,maxEncodedCanonicalBytes:1048576,maxPixels:24e6,maxDimension:8192,conversionTimeoutSeconds:5,maxConcurrentConversions:1,maxDerivativeBytes:262144,maxDerivativeDimension:1536,maxInlineEncodedBytes:4194304,maxObservationRefs:32,maxLabelChars:64,maxManifestBytes:8192,maxProvenanceBytes:8192,maxSourceLocatorChars:4096,maxGatewayImageBytes:1048576,maxUploadBodyBytes:3211264,ownerQuotaBytes:26843545600});var ys=4096;var Rc=new Set(["set_title","set_prompt_session","remap_project"]),Nc=/^(?:0|[1-9][0-9]*)$/,vs=18446744073709551615n;function X(t){let e=Ds(t);throw p.debug("CLOUD_SYNC","Rejected invalid canonical content",{reason:e}),new Error(`canonical content: ${e}`)}function pt(t,e={}){return typeof t!="string"||!Nc.test(t)?X("decimal values must be unsigned base-10 strings without leading zeroes"):(BigInt(t)>vs&&X("decimal value exceeds uint64"),e.positive&&t==="0"&&X("decimal value must be positive"),t)}function Ft(t){let e=pt(t);return BigInt(e)===vs&&X("uint64 sequence overflow"),(BigInt(e)+1n).toString(10)}function Oc(t){(t===null||typeof t!="object"||Array.isArray(t))&&X("mutation must be an object");let e=t;if((typeof e.op!="string"||!Rc.has(e.op))&&X("unsupported mutation op"),e.op==="set_title"){let o=ut(e,["fields","op","target"],"set_title"),i=Pt(o.target,["content_session_id","memory_session_id","platform_source"],"set_title.target");i.memory_session_id===void 0&&i.content_session_id===void 0&&X("set_title target requires a session identifier");for(let c of["memory_session_id","content_session_id","platform_source"])i[c]!==void 0&&be(i[c],c);let a=ut(o.fields,["custom_title"],"set_title.fields");be(a.custom_title,"custom_title");return}if(e.op==="set_prompt_session"){let o=ut(e,["fields","op","target"],"set_prompt_session"),i=ut(o.target,["origin_device_id","origin_local_id"],"set_prompt_session.target");Ic(i.origin_device_id),pt(i.origin_local_id);let a=Pt(o.fields,["content_session_id","memory_session_id","platform_source","project"],"set_prompt_session.fields");be(a.memory_session_id,"memory_session_id");for(let c of["content_session_id","platform_source","project"])a[c]!==void 0&&be(a[c],c);return}let n=ut(e,["fields","op","where"],"remap_project"),r=Pt(n.where,["memory_session_id","merged_into_project_is_null","project"],"remap_project.where");r.project!==void 0&&be(r.project,"project"),r.memory_session_id!==void 0&&be(r.memory_session_id,"memory_session_id"),r.merged_into_project_is_null!==void 0&&r.merged_into_project_is_null!==!0&&X("merged_into_project_is_null may only be true"),Object.keys(r).length===0&&X("remap_project where is empty");let s=Pt(n.fields,["merged_into_project","project"],"remap_project.fields");s.project!==void 0&&be(s.project,"project"),s.merged_into_project!==void 0&&be(s.merged_into_project,"merged_into_project"),Object.keys(s).length===0&&X("remap_project fields are empty")}function Mn(t){Oc(t)}function Ic(t){return typeof t!="string"||t.length===0||Buffer.byteLength(t,"utf8")>128?X(`origin_device_id must be a non-empty string of at most ${128} UTF-8 bytes`):t}function be(t,e){return typeof t!="string"||t.length===0||t.trim().length===0||Buffer.byteLength(t,"utf8")>ys?X(`${e} must be a non-blank string of at most ${ys} UTF-8 bytes`):t}function ut(t,e,n){if(t===null||typeof t!="object"||Array.isArray(t))return X(`${n} must be an object`);let r=t,s=Object.keys(r).sort(),o=[...e].sort();return(s.length!==o.length||s.some((i,a)=>i!==o[a]))&&X(`${n} must contain exactly: ${o.join(", ")}`),r}function Pt(t,e,n){if(t===null||typeof t!="object"||Array.isArray(t))return X(`${n} must be an object`);let r=t,s=new Set(e),o=Object.keys(r).find(i=>!s.has(i));return o&&X(`${n} contains unknown field ${o}`),r}var Us=t=>typeof t=="string"&&/^__my_work_v\d+:/.test(t),yn=t=>`(COALESCE(${t}, '') GLOB '__my_work_v[0-9]*:*'
  AND substr(${t}, 12, instr(substr(${t}, 12), ':') - 1) NOT GLOB '*[^0-9]*')`;function Ps(t,e){let n=o=>o.replace(/[A-Z]/g,i=>i.toLowerCase()),r=new Set(e.map(n)),s=e.at(-1);return t.map(o=>s&&r.has(n(o.project))?{...o,scope_project:s}:o)}function Fs(t){t.run(`
    CREATE TABLE IF NOT EXISTS work_state_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      list_name TEXT NOT NULL,
      fields TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `),t.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_project ON work_state_entries(project COLLATE NOCASE, list_name, id)"),Lc(t)}function Lc(t){let e=new Set(t.query("PRAGMA table_info(work_state_entries)").all().map(n=>n.name));e.has("synced_at")||t.run("ALTER TABLE work_state_entries ADD COLUMN synced_at INTEGER"),e.has("origin_device_id")||t.run("ALTER TABLE work_state_entries ADD COLUMN origin_device_id TEXT"),e.has("origin_local_id")||t.run("ALTER TABLE work_state_entries ADD COLUMN origin_local_id TEXT"),e.has("sync_rev")||t.run("ALTER TABLE work_state_entries ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'"),t.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_unsynced ON work_state_entries(id) WHERE synced_at IS NULL"),t.run(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_work_state_entries_origin
    ON work_state_entries(origin_device_id, origin_local_id)
    WHERE origin_device_id IS NOT NULL
  `)}function $s(t,e){let n=e.createdAtEpoch??Date.now(),r=t.prepare(`
    INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?)
  `).run(e.project,e.listName,JSON.stringify(e.fields),new Date(n).toISOString(),n),s=Number(r.lastInsertRowid);return p.debug("DB","Work state entry appended",{id:s,project:e.project,listName:e.listName}),s}function Hs(t,e,n,r=""){if(e.length===0||Us(n))return[];let s=e.map(()=>"?").join(", "),o=n===void 0?"":" AND list_name = ?",i=t.prepare(`
    SELECT id, project, list_name, fields, created_at_epoch, origin_device_id, origin_local_id
    FROM work_state_entries
    WHERE project COLLATE NOCASE IN (${s})${o}
      AND NOT (
        list_name GLOB '__my_work_v[0-9]*:*'
        AND substr(list_name, 12, instr(substr(list_name, 12), ':') - 1) NOT GLOB '*[^0-9]*'
      )
  `);try{let a=i.all(...e,...n===void 0?[]:[n]);return a.sort((c,_)=>{if(c.created_at_epoch!==_.created_at_epoch)return c.created_at_epoch-_.created_at_epoch;let d=c.origin_device_id??r,E=_.origin_device_id??r,l=Buffer.compare(Buffer.from(d),Buffer.from(E));if(l!==0)return l;let m=xs(c.origin_local_id,c.id),A=xs(_.origin_local_id,_.id);return m<A?-1:m>A?1:0}),a.map(({origin_device_id:c,origin_local_id:_,...d})=>({...d,fields:JSON.parse(d.fields)}))}finally{i.finalize()}}var ws=-(1n<<63n),ks=(1n<<63n)-1n,Cc=/^\s*([+-]?\d+)/;function xs(t,e){if(t===null)return BigInt(e);let n=Cc.exec(t);if(!n)return 0n;let r=BigInt(n[1]);return r>ks?ks:r<ws?ws:r}var js=require("crypto");function $t(t){return t.normalize("NFC").toLowerCase().replaceAll("i\u0307","i").replaceAll("\u03C2","\u03C3").normalize("NFC")}function Fe(t,e=$t){let n=e(t??"").replace(/[^\p{L}\p{N}\p{M}\s]/gu," ").replace(/\s+/g," ").trim();return/[\p{L}\p{N}]/u.test(n)?n:""}function vn(t,e){let n=Fe(t);if(!n||n!==Fe(e))return!1;let r=/(?:\(|=>|&&|\|\|)\s*(!+)(?=\s*[\p{L}\p{N}_$(])/u;if(r.test(t??"")||r.test(e??"")){let o=i=>(i??"").split(r).map((a,c)=>c%2?a:Fe(a));if(JSON.stringify(o(t))!==JSON.stringify(o(e)))return!1}let s=o=>($t(o??"").trim().replace(/^__([\s\S]*\s[\s\S]*)__$/u,"$1").match(/!==?|[\p{L}\p{N}\p{M}._/\\:@#=<>+~-]+/gu)??[]).map(i=>/^(?:\.+)$|[/\\]\.+$/u.test(i)?i:i.replace(/\.+$/u,"")).filter(i=>/^(?:\.+|[<>=]+|!==?)$/u.test(i)||/[/\\]/.test(i)||/[\p{L}\p{N}]/u.test(i)&&(/[._@#=<>+~]/.test(i)||/[\p{L}\p{N}\p{M}]:+[\p{L}\p{N}\p{M}]/u.test(i)||/^(?:-\d|--[\p{L}\p{N}])/u.test(i)||/^[a-z]:$/u.test(i)));return JSON.stringify(s(t))===JSON.stringify(s(e))}function $e(t){return $t(t??"").trim().split(/\s+/).filter(Boolean)}var Ws=!1;function ue(t,...e){return typeof t.iterate=="function"?t.iterate(...e):(Ws||(Ws=!0,p.warn("DB","bun:sqlite lacks Statement.iterate(); falling back to .all()",{bunVersion:typeof Bun<"u"?Bun.version:"unknown",requiredBunVersion:">=1.1.31",impact:"rows are materialized in memory; upgrade Bun to restore streaming"})),t.all(...e))}function Un(t,e){return Math.log(1+e/(t+.5))}function Bs(t,e){return n=>Un(t(n),e)}function Me(t,e){return!!t&&!!e}function Gs(t){return`(COALESCE(${t}.agent_id, '') = '' OR COALESCE(${t}.agent_type, '') = '')`}function He(t,e,n,r=!1,s){let o=Fe(n,s);if(o==="")return null;let i=C(e),a=r?"subagent":"main";return(0,js.createHash)("sha256").update(`${t}\0${i}\0${a}\0${o}`).digest("hex").slice(0,32)}function Xs(t,e,n,r=!1){return He(t,e,n,r,s=>s.normalize("NFC").toLowerCase())}function Ks(t,e,n,r,s=n){if(n===null)return null;let o=t.prepare(`SELECT id, title, occurrence_count, created_at_epoch FROM observations WHERE project = ? AND title_norm_key IN (?, ?) ORDER BY ${v("created_at_epoch")} ASC, id ASC`);try{for(let i of ue(o,e,n,s)){let a=i;if(vn(r,a.title))return{id:a.id,occurrence_count:a.occurrence_count,created_at_epoch:a.created_at_epoch}}return null}finally{o.finalize()}}function Ys(t,e,n){let r=[...new Set($e(n))],s=t.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, 1) ON CONFLICT(project, token) DO UPDATE SET df = df + 1");for(let o of r)s.run(e,o);t.prepare("INSERT INTO dedup_meta (project, doc_count) VALUES (?, 1) ON CONFLICT(project) DO UPDATE SET doc_count = doc_count + 1").run(e)}function Vs(t,e){return Un(t+1,e)}function Ht(t,e,n,r){let s=Fe(t),o=new Map,i=[];for(let d of r){if(o.has(d))continue;let E=e(d);o.set(d,E),i.push(d)}let a=new Float64Array(i.length),c=0,_=[];for(let d=0;d<i.length;d++){let E=i[d],l=o.get(E);a[d]=l,c+=l*l,l>n&&_.push(E)}return{raw:t,norm:s,tokens:i,weights:a,tokenMap:o,normSq:c,vetoTokens:_}}function qs(t,e,n){if(t.norm!==""&&t.norm===e.norm&&vn(t.raw,e.raw))return{tier:"exact",method:"exact",score:1};let r=n.minSharedTokens??2,s=t.tokens,o=e.tokenMap;if(s.length<r||o.size<r)return{tier:"none",method:"none",score:0};let i=t.vetoTokens;for(let m=0;m<i.length;m++)if(!o.has(i[m]))return{tier:"none",method:"none",score:0};let a=t.tokenMap,c=e.vetoTokens;for(let m=0;m<c.length;m++)if(!a.has(c[m]))return{tier:"none",method:"none",score:0};let _=t.weights,d=0,E=0;for(let m=0;m<s.length;m++){let A=o.get(s[m]);A!==void 0&&(d++,E+=_[m]*A)}if(d<r)return{tier:"none",method:"none",score:0};let l=t.normSq===0||e.normSq===0?0:E/Math.sqrt(t.normSq*e.normSq);return l>=n.cosineThreshold?{tier:"candidate",method:"idf_cosine",score:l}:{tier:"none",method:"none",score:0}}function zs(t,e){return t.prepare("SELECT doc_count FROM dedup_meta WHERE project = ?").get(e)?.doc_count??0}function Js(t,e,n){let r=zs(t,e),s=n===void 0?t.prepare("SELECT token, df FROM token_df WHERE project = ?").all(e):t.prepare("SELECT token, df FROM token_df WHERE project = ? AND token IN (SELECT value FROM json_each(?))").all(e,JSON.stringify([...new Set(n)])),o=new Map(s.map(i=>[i.token,i.df]));return{idfFn:Bs(i=>o.get(i)??0,r),docCount:r}}function Qs(t){return t.prepare("INSERT OR IGNORE INTO observation_dedup_candidates (observation_id, duplicate_of_id, project, method, score, status, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")}function Zs(t,e,n){return zs(t,e)>=n}function Dc(t,e,n=Number.POSITIVE_INFINITY){return t.transaction(()=>{let r=t.prepare("SELECT COUNT(*) c FROM observations WHERE project = ?").get(e).c;if(r>n)return p.warn("DEDUP",`Skipping dedup backfill for project ${e}: ${r} rows exceeds cap ${n} (CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS)`),0;let s=t.prepare("SELECT o.id, o.title, o.agent_id, o.agent_type, s.platform_source FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.project = ?").all(e),o=t.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?"),i=t.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, ?)"),a=new Map;for(let c of s){o.run(He(e,c.platform_source,c.title,Me(c.agent_id,c.agent_type)),c.id);for(let _ of new Set($e(c.title)))a.set(_,(a.get(_)??0)+1)}t.prepare("DELETE FROM token_df WHERE project = ?").run(e);for(let[c,_]of a)i.run(e,c,_);return t.prepare("INSERT INTO dedup_meta (project, doc_count, last_rebuild_doc_count, deleted_since_rebuild) VALUES (?, ?, ?, 0) ON CONFLICT(project) DO UPDATE SET doc_count = excluded.doc_count, last_rebuild_doc_count = excluded.last_rebuild_doc_count, deleted_since_rebuild = 0").run(e,s.length,s.length),s.length}).immediate()}function Mc(t,e,n){let r=Math.trunc(n.maxBackfillRows),s=Number.isSafeInteger(r)&&r<Number.MAX_SAFE_INTEGER?Math.max(0,r)+1:-1,o=t.prepare("SELECT id, title FROM observations WHERE project = ? AND title IS NOT NULL ORDER BY id ASC LIMIT ?").all(e,s);if(o.length<2)return 0;if(o.length>n.maxBackfillRows)return p.warn("DEDUP",`Skipping dedup sweep for project ${e}: more than ${n.maxBackfillRows} rows`),0;let{idfFn:i,docCount:a}=Js(t,e),c={cosineThreshold:n.cosineThreshold,vetoThetaIdf:Vs(n.idfVetoDf,a),minSharedTokens:n.minSharedTokens},_=o.map(h=>new Set($e(h.title))),d=new Map;for(let h of _)for(let T of h)d.set(T,(d.get(T)??0)+1);let E=Math.max(2,Math.ceil(Math.sqrt(o.length))*4),l=new Map;_.forEach((h,T)=>{for(let k of h){let b=d.get(k);if(b<2||b>E)continue;let u=l.get(k);u||(u={ids:[],cursor:0},l.set(k,u)),u.ids.push(T)}});let m=Qs(t),A=new Date().toISOString(),S=Date.now(),g=0,M=new Uint32Array(o.length),I=[],y=new Array(o.length);for(let h=0;h<o.length;h++){for(let k of _[h]){let b=l.get(k);if(!b)continue;let{ids:u}=b;for(;b.cursor<u.length&&u[b.cursor]<=h;)b.cursor++;for(let f=b.cursor;f<u.length;f++){let D=u[f],P=M[D];P===0&&I.push(D),M[D]=P+1}}if(I.length===0)continue;let T;for(let k=0;k<I.length;k++){let b=I[k],u=M[b];if(M[b]=0,u<n.minSharedTokens)continue;T??=y[h]??=Ht(o[h].title,i,c.vetoThetaIdf,_[h]);let f=y[b]??=Ht(o[b].title,i,c.vetoThetaIdf,_[b]),D=qs(T,f,c);D.tier==="candidate"&&(g+=m.run(o[b].id,o[h].id,e,D.method,D.score,"pending",A,S).changes)}I.length=0}return g}function eo(t,e){return t.prepare("SELECT DISTINCT project FROM observations").all().map(r=>r.project).map(r=>{let s=Dc(t,r,e.maxBackfillRows),o=Mc(t,r,e);return{project:r,docs:s,candidates:o}})}function to(t,e,n,r,s){if(!r)return 0;let o=h=>t.prepare(`SELECT id, title, created_at_epoch FROM observations WHERE project = ? AND id != ? AND title IS NOT NULL AND created_at_epoch ${h} ${H} ORDER BY created_at_epoch DESC, id DESC LIMIT ?`).all(e,n,s.maxScan),i=o(">="),a=o("<"),c=[...i,...a].sort((h,T)=>W(T.created_at_epoch)-W(h.created_at_epoch)||T.id-h.id).slice(0,s.maxScan);if(c.length===0)return 0;let _=$e(r),d=new Set(_),E=c.map(h=>{let T=$e(h.title);for(let k of T)d.add(k);return T}),{idfFn:l,docCount:m}=Js(t,e,d),A={cosineThreshold:s.cosineThreshold,vetoThetaIdf:Vs(s.idfVetoDf,m),minSharedTokens:s.minSharedTokens};c.length===s.maxScan&&p.debug("DEDUP",`Tier-1 scan hit MAX_SCAN=${s.maxScan} for project ${e}; older rows covered by dedup-scan`);let S=Qs(t),g=new Date().toISOString(),M=Date.now(),I=Ht(r,l,A.vetoThetaIdf,_),y=0;for(let h=0;h<c.length;h++){let T=c[h],k=Ht(T.title,l,A.vetoThetaIdf,E[h]),b=qs(I,k,A);b.tier==="candidate"&&(y+=S.run(n,T.id,e,b.method,b.score,"pending",g,M).changes)}return y}var Wt=["private","claude-mem-context","claude-mem-rules","claude-mem-timeline","system_instruction","system-instruction","persisted-output","system-reminder"],yc=new Set(Wt),no=/<([A-Za-z_][A-Za-z0-9_-]*)/y,ro=/<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y;function vc(t,e=yc){let n=Object.fromEntries(Wt.map(E=>[E,0]));if(!t.includes("<"))return{text:t,counts:n,total:0};let r=t.length,s=-1,o=new Map,i=[],a=0,c=0;for(;c<r;){if(t.charCodeAt(c)!==60){c+=1;continue}ro.lastIndex=c;let E=ro.exec(t);if(E){let A=E[1].toLowerCase(),S=o.get(A),g=S&&S.head<S.items.length?S.items[S.head]:void 0;g&&c>=g.attrEnd&&(S.head+=1,i.push([g.start,c+E[0].length]),n[A]+=1,a+=1),c+=E[0].length;continue}no.lastIndex=c;let l=no.exec(t),m=l?l[1].toLowerCase():"";if(l&&e.has(m)){let A=m,S=c+l[0].length;if(S>s){let I=t.indexOf(">",S);s=I===-1?r:I}let g={start:c,attrEnd:s},M=o.get(A);M?M.items.push(g):o.set(A,{items:[g],head:0}),c=S;continue}c+=1}i.sort((E,l)=>E[0]-l[0]);let _="",d=0;for(let[E,l]of i)E>d&&(_+=t.slice(d,E)),l>d&&(d=l);return _+=t.slice(d),{text:_,counts:n,total:a}}var so=100;function Uc(t){return wc(t,vc(t))}function wc(t,{text:e,counts:n,total:r}){return r>so&&p.warn("SYSTEM","tag count exceeds limit",void 0,{tagCount:r,maxAllowed:so,contentLength:t.length}),{stripped:Et(e.trim(),lt()).redacted,counts:n}}function We(t){return Uc(t).stripped}var kc=["task-notification","agent-message","cross-session-message"],gl=new RegExp(`^\\s*<(${kc.join("|")})\\b[^>]*>(?:(?!<\\1\\b|</\\1\\b)[\\s\\S])*</\\1>\\s*$`),fl=256*1024;function oo(t,e,n){let r=Math.min(t.length,Math.max(0,Math.floor(e))),s=Math.max(r,t.length-Math.max(0,Math.floor(n))),o=i=>{let a=t.charCodeAt(i-1),c=t.charCodeAt(i);return a>=55296&&a<=56319&&c>=56320&&c<=57343};return o(r)&&r--,o(s)&&s++,{head:t.slice(0,r),tail:t.slice(s)}}var ye=4e3,mt="[media prompt]",io="";function ve(t){let e=We(t).trim();return e.length<=ye?e:(p.debug("DB","Truncated stored prompt text to the configured cap",{originalLength:e.length,storedLength:ye}),`${oo(e,ye-1,0).head}\u2026`)}function ao(t){return t.length>=ye-1&&t.endsWith("\u2026")}function co(t,e,n,r,s){let o=Date.now()-r,i=s!==void 0?"up.session_db_id = ?":"up.content_session_id = ?",a=s??e;return t.prepare(`
    SELECT
      up.*,
      s.memory_session_id,
      s.project,
      COALESCE(s.platform_source, '${O}') as platform_source
    FROM user_prompts up
    JOIN sdk_sessions s ON up.session_db_id = s.id
    WHERE ${i}
      AND up.prompt_text = ?
      AND ${v("up.created_at_epoch")} >= ?
    ORDER BY ${v("up.created_at_epoch")} DESC, up.id DESC
    LIMIT 1
  `).get(a,n,o)??void 0}function _o(t,e){let n=t.prepare(`
    SELECT up.prompt_number AS promptNumber, up.prompt_text AS text, up.submitted_by_agent_id AS agentId
    FROM user_prompts up
    WHERE up.session_db_id = ?
      AND (up.submitted_by_agent_id IS NULL OR up.submitted_by_agent_id = '${io}')
      AND ${Qe}
    ORDER BY up.prompt_number ASC, up.created_at_epoch ASC, up.id ASC
  `).all(e),r=n.flatMap((s,o)=>s.agentId===null?[]:[{promptNumber:s.promptNumber,text:s.text,isFirstOfSession:o===0,isStoredCopyCut:ao(s.text)}]);return{prompts:r,unattributedPromptCount:n.length-r.length}}var Eo=120,xc=new RegExp(`<(?:${Wt.join("|")})(?=[\\s>/])`,"i");function Pc(t){let e=We(t.length>ye?t.slice(0,ye):t),n=e.search(xc);return n<0?e:e.slice(0,n)}function lo(t){if(!t)return null;let e=Pc(t).trim();if(!e||e===mt)return null;let n=Array.from(e);return n.length<=Eo?e:`${n.slice(0,Eo-1).join("").trimEnd()}\u2026`}var Fc=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;var $c=255;function wn(t,e){return typeof e!="string"||!Fc.test(e)?null:{branch:typeof t=="string"&&t.length>0&&t.length<=$c&&!/[\u0000-\u001f\u007f]/.test(t)?t:null,commitSha:e}}var wl=512*1024;var Hc=require("bun:sqlite");var Tt=5e3,Wc=4194304,Ge=81;function uo(t){let e=t.prepare("PRAGMA user_version");try{return e.get().user_version}finally{e.finalize()}}var Bt=class extends Error{reason="schema_newer_than_binary";constructor(e){super(e),this.name="SchemaNewerThanBinaryError"}};function Gt(t,e){t.run(`PRAGMA busy_timeout = ${Tt}`);let n=uo(t);if(!(n<=e))throw new Bt(`SQLite database has schema v${n}; this claude-mem knows up to schema v${e}. Upgrade claude-mem before opening this database.`)}function jt(t,e){Gt(t,e),uo(t)<e&&t.run(`PRAGMA user_version = ${e}`)}function po(t,e){t.transaction(()=>jt(t,e)).immediate()}function Bc(t){let e=t.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    LIMIT 1
  `);try{return e.get()!=null}finally{e.finalize()}}function Be(t,e,n){try{t.run(e)}catch(r){let s=r instanceof Error?r:new Error(String(r));throw p.warn("DB",`Failed to apply SQLite pragma ${n}`,{sql:e},s),r}}function kn(t,e={}){let{enableWal:n=!0,enableIncrementalAutoVacuum:r=!0}=e;Be(t,`PRAGMA busy_timeout = ${Tt}`,"busy_timeout"),Be(t,"PRAGMA foreign_keys = ON","foreign_keys"),Be(t,"PRAGMA synchronous = NORMAL","synchronous"),Be(t,`PRAGMA journal_size_limit = ${Wc}`,"journal_size_limit"),r&&!Bc(t)&&Be(t,"PRAGMA auto_vacuum = INCREMENTAL","auto_vacuum"),n&&Be(t,"PRAGMA journal_mode = WAL","journal_mode")}var $l=Date.UTC(2027,0,1);var Gc=80;function mo(t,e){return t.query("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?").get("table",e)!==null}function So(t,e){t.transaction(()=>{mo(t,"observer_usage_tracking")||(t.run(`CREATE TABLE IF NOT EXISTS observer_model_calls (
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
      )`),t.run("CREATE INDEX IF NOT EXISTS idx_observer_model_calls_ended_at ON observer_model_calls(ended_at_epoch)"),mo(t,"observer_usage_legacy_daily")||Kc(t,e),t.run(`CREATE TABLE observer_usage_tracking (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        tracked_since_epoch INTEGER NOT NULL
      )`),t.query("INSERT INTO observer_usage_tracking (id, tracked_since_epoch) VALUES (1, ?)").run(e)),t.query("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Gc,new Date(e).toISOString())}).immediate()}var To=864e5,jc=1e12;function Xc(t,e){return(Math.floor(t/To)-(e-1))*To}function Kc(t,e){t.run(`CREATE TABLE observer_usage_legacy_daily (
    day_utc TEXT NOT NULL,
    model TEXT NOT NULL,
    discovery_tokens INTEGER NOT NULL,
    PRIMARY KEY (day_utc, model)
  ) WITHOUT ROWID`);let n=Xc(e,30);t.query(`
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
  `).run({$start:n,$cutover:e,$millis:jc})}function xn(t){let e=`a.id IN (${t.candidateAttachmentIdsSql})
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
      WHERE id IN (SELECT a.id FROM media_attachments a WHERE ${e})`]}var Xt="SELECT event_key FROM media_events WHERE session_db_id=OLD.id",Yc=xn({candidateAttachmentIdsSql:"SELECT attachment_id FROM observation_media_links WHERE observation_id=OLD.id",eventRefsBeingRemovedSql:"0",observationLinksBeingRemovedSql:"l.observation_id=OLD.id"}),Vc=xn({candidateAttachmentIdsSql:`SELECT attachment_id FROM media_event_refs WHERE event_key IN (${Xt})`,eventRefsBeingRemovedSql:`r.event_key IN (${Xt})`,observationLinksBeingRemovedSql:"0"}),Vl=xn({candidateAttachmentIdsSql:"SELECT attachment_id FROM media_event_refs WHERE event_key=$eventKey",eventRefsBeingRemovedSql:"r.event_key=$eventKey",observationLinksBeingRemovedSql:"0"});function go(t){t.transaction(()=>{t.exec(`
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
    `),St(t,"media_attachments","origin","TEXT NOT NULL DEFAULT 'native'"),St(t,"media_attachments","upload_attempts","INTEGER NOT NULL DEFAULT 0"),St(t,"media_attachments","upload_retry_at","INTEGER NOT NULL DEFAULT 0"),St(t,"media_attachments","upload_error","TEXT"),t.exec("CREATE INDEX IF NOT EXISTS idx_media_attachments_upload ON media_attachments(upload_state, upload_retry_at)"),St(t,"media_events","carry_prompt_number","INTEGER"),t.exec(`CREATE INDEX IF NOT EXISTS idx_media_events_carry ON media_events(session_db_id, carry_prompt_number)
      WHERE carry_prompt_number IS NOT NULL`),t.exec(`
      -- Recreated every startup so an older trigger definition never lingers.
      DROP TRIGGER IF EXISTS media_observation_delete;
      CREATE TRIGGER media_observation_delete AFTER DELETE ON observations BEGIN
        ${Yc.join(`;
        `)};
        DELETE FROM observation_media_links WHERE observation_id=OLD.id;
        DELETE FROM media_event_results WHERE observation_id=OLD.id;
      END;
      DROP TRIGGER IF EXISTS media_session_delete;
      CREATE TRIGGER media_session_delete BEFORE DELETE ON sdk_sessions BEGIN
        ${Vc.join(`;
        `)};
        DELETE FROM media_event_refs WHERE event_key IN (${Xt});
        DELETE FROM media_event_results WHERE event_key IN (${Xt});
        UPDATE media_events SET state='deleted' WHERE session_db_id=OLD.id;
      END;
    `);let e=new Date().toISOString();t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(69,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(70,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(71,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(72,e)})()}function St(t,e,n,r){t.prepare(`PRAGMA table_info(${e})`).all().some(o=>o.name===n)||t.exec(`ALTER TABLE ${e} ADD COLUMN ${n} ${r}`)}var gt="\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Myanmar}\\p{Script=Bopomofo}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF",Pn=new RegExp(`[${gt}]`,"u"),zl=new RegExp(`[${gt}]+|[^\\s${gt}]+`,"gu");var Jl=new RegExp(`(?<=[${gt}])\\+(?=[${gt}])`,"gu");var lu=1440*60*1e3;var Yt=t=>`(SELECT state = 'ready' OR ${t}.id <= cursor FROM tool_uses_search_schema WHERE id = 1)`,hu=`
CREATE TRIGGER tool_uses_fts_ai AFTER INSERT ON tool_uses WHEN ${Yt("new")} BEGIN
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response) VALUES(new.id, new.tool_input, new.tool_response);
END;
CREATE TRIGGER tool_uses_fts_ad AFTER DELETE ON tool_uses WHEN ${Yt("old")} BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    VALUES('delete', old.id, old.tool_input, old.tool_response);
END;
CREATE TRIGGER tool_uses_fts_au AFTER UPDATE OF id, tool_input, tool_response ON tool_uses
WHEN old.id IS NOT new.id OR old.tool_input IS NOT new.tool_input OR old.tool_response IS NOT new.tool_response BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    SELECT 'delete', old.id, old.tool_input, old.tool_response WHERE ${Yt("old")};
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response)
    SELECT new.id, new.tool_input, new.tool_response WHERE ${Yt("new")};
END;`;var Jc=[new Set(["database","databases","datastore","relational","sql","transactional","transactions","db"]),new Set(["log","logs","logging","aggregation"]),new Set(["telemetry","observability","monitoring","metrics"]),new Set(["error","errors","crash","trace","traces","tracing","span","spans"]),new Set(["image","images","picture","pictures","thumbnail","thumbnails"]),new Set(["deploy","deployed","deploys","deployment","region","hosting","cloud"]),new Set(["retry","retries","backoff","timeout","timeouts","deadline"]),new Set(["auth","authentication","authenticates","authenticate","signature","sign","signed","signing","hmac","mtls","passkey"]),new Set(["oauth","oidc","jwt","sso","saml","credential","credentials","secret","secrets","vault","identity","idp"]),new Set(["sbom","provenance","manifest","manifests","attestation"]),new Set(["backup","backups","snapshot","snapshots","archive","encrypt","encryption","compression"]),new Set(["proxy","ingress","gateway","throttle","throttles","throttling","ratelimit"]),new Set(["serialization","serialize","encoding","wire"])];function No(t){let e=t.toLowerCase();return e.length<=3||(e.length>4&&e.endsWith("ies")?e=`${e.slice(0,-3)}y`:e.length>4&&/(?:sses|xes|zes|shes)$/.test(e)?e=e.slice(0,-2):e.length>3&&e.endsWith("s")&&!e.endsWith("ss")&&!e.endsWith("us")&&!e.endsWith("is")&&(e=e.slice(0,-1)),e.length>=6?e.endsWith("ational")||e.endsWith("tional")&&e.length>=9||e.endsWith("ation")?e=e.slice(0,-5):e.endsWith("ssion")&&e.length>=8||e.endsWith("tion")&&e.length>=7?e=e.slice(0,-3):e.endsWith("ment")&&e.length>=7?e=e.slice(0,-4):e.endsWith("ing")?(e=e.slice(0,-3),/(.)\1$/.test(e)&&!/(?:ss|ll|ff|zz)$/.test(e)&&(e=e.slice(0,-1))):e.endsWith("ed")?(e=e.slice(0,-2),/(.)\1$/.test(e)&&!/(?:ss|ll|ff|zz)$/.test(e)&&(e=e.slice(0,-1))):e.endsWith("al")&&e.length>=7&&(e=e.slice(0,-2)):e.length===5&&e.endsWith("ed")&&(e=e.slice(0,-2)),e.length>=5&&e.endsWith("e")&&!/(?:ee|ie|oe|ue)$/.test(e)&&(e=e.slice(0,-1))),e}var Ro=new Map;for(let t of Jc)for(let e of t)for(let n of[e,No(e)]){let r=Ro.get(n);r||(r=new Set,Ro.set(n,r));for(let s of t)r.add(s)}var e_=require("bun:sqlite"),Io=require("node:crypto");var bo=["title","subtitle","narrative","text"],Fn=["facts","concepts"],Lo=["files_read","files_modified"],Co=["project","type"],Do=["request","investigated","learned","completed","next_steps","notes"];var Cu=1024n*1024n;function Mo(t,e){return`CASE WHEN json_valid(${t}) AND instr(${t}, char(0)) = 0 THEN
    CASE WHEN json_type(${t}) IN ('array', 'text') THEN coalesce((
      SELECT group_concat(${e("value")}, ' ') FROM json_each(${t}) WHERE type = 'text'
    ), '') ELSE '' END
    ELSE ${e(t)} END`}function Vt(t){return Mo(t,e=>e)}function t_(t){return Mo(t,e=>`CASE WHEN instr(${e}, '\\') > 0 THEN ${e} || ' ' || replace(${e}, '\\', '/') ELSE ${e} END`)}function n_(t){return`CASE WHEN json_valid(${t}) AND instr(${t}, char(0)) = 0 AND json_type(${t}) <> 'null'
    AND (json_type(${t}) = 'object' OR EXISTS (SELECT 1 FROM json_each(${t}) WHERE type <> 'text'))
    THEN ${Vt(t)} || ' ' || ${t} ELSE ${Vt(t)} END`}function r_(t){let e=new Map(Fn.map(n=>[Vt(`${t}.${n}`),n_(`${t}.${n}`)]));return yo(t,!0).map(n=>e.get(n)??n)}function yo(t,e){let n=bo.map(s=>`${t}.${s}`),r=Fn.map(s=>`${t}.${s}`);return e?[...n,...r.map(Vt),...Co.map(s=>`${t}.${s}`),...Lo.map(s=>t_(`${t}.${s}`))]:[...n,...r]}function s_(t,e){let n=Do.map(r=>`${t}.${r}`);return e?[...n,`${t}.project`]:n}function Oo(t,e,n,r=s=>n(s,!0)){return{index:`${t}_substring_fts`,cursor:`${t}_substring_cursor`,bodyVersion:(0,Io.createHash)("sha256").update(JSON.stringify([o_(r,"row"),e])).digest("hex"),triggers:[`${t}_substring_ai`,`${t}_substring_ad`,`${t}_substring_au`],indexedColumns:["id",...e],columns:n,bodyColumns:r}}var Du={observations:Oo("observation",[...bo,...Fn,...Co,...Lo],yo,r_),session_summaries:Oo("summary",[...Do,"project"],s_)};function o_(t,e){let n=t(e).map(r=>`coalesce(${r}, '')`).join(" || ' ' || ");return String.raw`(SELECT CASE WHEN instr(value, char(0)) THEN
    json_extract(replace(replace(json_quote(value), '\\', '\u005c'), '\u0000', ' '), '$')
    ELSE value END FROM (SELECT ${n} AS value))`}var Mu=new RegExp("[ik]|(?=[^\\x00-\\x7f])\\p{Cased}","u");var yu=new RegExp("(?=[^\\x00-\\x7f])\\p{Cased}","u");var u_=require("bun:sqlite");var vo=require("child_process");var Uo=require("util");var i_=new Set(["HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","NO_PROXY","http_proxy","https_proxy","all_proxy","no_proxy","npm_config_proxy","npm_config_https_proxy","npm_config_noproxy","NODE_USE_ENV_PROXY","node_use_env_proxy","NODE_EXTRA_CA_CERTS"]),ku=new Set(["CLAUDE_CODE_OAUTH_TOKEN","CLAUDE_CODE_GIT_BASH_PATH","CLAUDE_CODE_TMPDIR","CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS","CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC","CLAUDE_CODE_PATH","CLAUDE_CODE_USE_BEDROCK","CLAUDE_CODE_USE_VERTEX","CLAUDE_CODE_USE_FOUNDRY","CLAUDE_CODE_SKIP_BEDROCK_AUTH","CLAUDE_CODE_SKIP_VERTEX_AUTH","CLAUDE_CODE_SKIP_FOUNDRY_AUTH","ANTHROPIC_BEDROCK_BASE_URL","AWS_REGION","AWS_PROFILE","AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_SESSION_TOKEN","ANTHROPIC_VERTEX_PROJECT_ID","CLOUD_ML_REGION","GOOGLE_APPLICATION_CREDENTIALS",...i_]);var $u=15*6e4,Hu=840*6e4;var qu=(0,Uo.promisify)(vo.execFile);var c_=5e3;var __=16,d_=2e4,rp=(d_+2)*65*3+1024*64;var E_=32;var sp=E_*__;var op=60*6e4;var ip=3*c_;function ft(t,e){return!e||e.hiddenCommitShas.length===0?null:{sql:`(${t} IS NULL OR ${t} NOT IN (SELECT value FROM json_each(?)))`,params:[JSON.stringify(e.hiddenCommitShas)]}}var $n=`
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
`,Hn=`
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
`;var p_="quarantine-unknown-kinds",m_="top-of-mind-lists",T_="top-of-mind-observations",om=[p_,m_,T_].join(",");var S_="hub_holds_back_top_of_mind_observations";function Wn(t){return`(${t} IS NOT '__top_of_mind__' OR EXISTS (
    SELECT 1 FROM sync_state AS hub_cap WHERE hub_cap.k = '${S_}' AND hub_cap.v = '1'
  ))`}var wo=`(SELECT id, rev,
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
      END AS candidate FROM sync_outbox))`,g_=`(SELECT * FROM ${wo} ORDER BY id LIMIT 1)`;var qt=t=>`CASE WHEN json_valid(o.body) THEN json_extract(o.body, '$.payload.${t}') END`,f_={kind:"o.kind",localId:"o.origin_local_id",rev:"o.entity_rev",deleted:"o.deleted",project:qt("project"),memory:qt("memory_session_id"),content:qt("content_session_id"),merged:qt("merged_into_project")};var gm=yn("list_name");function ko(t){t.run(`CREATE TABLE IF NOT EXISTS sync_recovery_jobs (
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
    created_at_epoch INTEGER NOT NULL)`)}var Mm=`(i.kind = 'observation' AND EXISTS (SELECT 1 FROM observations o
  WHERE o.id = i.origin_local_id AND o.origin_device_id IS NULL AND NOT ${Wn("o.project")}))`;var xo=`CASE WHEN json_valid(o.concepts) THEN CASE
    WHEN json_type(o.concepts) = 'array' THEN o.concepts
    WHEN json_type(o.concepts) = 'text' THEN json_array(json_extract(o.concepts, '$'))
    ELSE json_array(o.concepts) END ELSE json_array(o.concepts) END`;var je=["observation","summary","prompt"];var At={observation:["title","subtitle","narrative","text","facts"],summary:["request","investigated","learned","completed","next_steps","notes"],prompt:["prompt_text"]};function Po(t){return t.map(e=>e?.trim()).filter(Boolean).join(`
`)}function R_(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(n=>typeof n=="string"):[typeof e=="string"?e:t]}catch{return[t]}}function Fo(t){return Po(At.observation.flatMap(e=>e==="facts"?R_(t.facts):[t[e]]))}function $o(t){return Po(At.summary.map(e=>t[e]))}function Ho(t){return t.prompt_text?.trim()??""}var Bn={observation:{table:"observations",render:Fo},summary:{table:"session_summaries",render:$o},prompt:{table:"user_prompts",render:Ho}},Xe=8,Xm=1<<Xe;function Wo(t){t.run(`
    CREATE TABLE IF NOT EXISTS search_vectors (
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${je.map(e=>`'${e}'`).join(", ")})),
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
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${je.map(e=>`'${e}'`).join(", ")})),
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
    `),!e){for(let r of je)t.run(`INSERT INTO search_index_pages SELECT ?, id >> ${Xe}, 0, 0
          FROM ${Bn[r].table} GROUP BY id >> ${Xe}`,[r]);t.run(`INSERT OR IGNORE INTO search_index_pages SELECT doc_kind, doc_id >> ${Xe}, 0, 0
        FROM search_vectors GROUP BY doc_kind, doc_id >> ${Xe}`)}let n=(r,s,o)=>`
      INSERT INTO search_index_pages (kind, page, documents, vectors)
        VALUES (${r}, ${s} >> ${Xe}, ${o==="documents"?1:0}, ${o==="vectors"?1:0})
      ON CONFLICT (kind, page) DO UPDATE SET ${o} = ${o} + 1;
    `;for(let r of["INSERT","UPDATE","DELETE"]){let s=r==="UPDATE"?["OLD","NEW"]:[r==="INSERT"?"NEW":"OLD"];t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_vectors_${r} AFTER ${r} ON search_vectors
        BEGIN ${s.map(o=>n(`${o}.doc_kind`,`${o}.doc_id`,"vectors")).join(" ")} END`),t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_failures_${r} AFTER ${r} ON search_vector_failures
        BEGIN ${s.map(o=>n(`${o}.doc_kind`,`${o}.doc_id`,"vectors")).join(" ")} END`);for(let o of je){let{table:i}=Bn[o],a=["id",...At[o]],c=r==="UPDATE"?` OF ${a.join(", ")} ON ${i} WHEN ${a.map(_=>`NEW.${_} IS NOT OLD.${_}`).join(" OR ")}`:` ON ${i}`;t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_${o}_${r} AFTER ${r}${c}
          BEGIN ${s.map(_=>n(`'${o}'`,`${_}.id`,"documents")).join(" ")} END`)}}}).immediate();for(let e of je){let{table:n}=Bn[e],r=["id",...At[e]],s=`DELETE FROM search_vectors WHERE doc_kind = '${e}' AND doc_id = OLD.id; DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id;`,o="UPDATE search_index_revisions SET documents = documents + 1 WHERE id = 1;",i=r.map(a=>`NEW.${a} IS NOT OLD.${a}`).join(" OR ");t.run(`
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
    `)}}var Bo=require("zod"),Go=["user","assistant"],Ym=Bo.z.enum(Go);function jo(t){t.run(`
    CREATE TABLE IF NOT EXISTS transcript_segments (
      session_db_id INTEGER NOT NULL,
      prompt_number INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN (${Go.map(e=>`'${e}'`).join(", ")})),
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
  `)}var Vo=5*6e4,Xo=`
  CREATE TABLE IF NOT EXISTS sync_entity_heads (
    entity_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_device_id TEXT NOT NULL,
    origin_local_id TEXT NOT NULL,
    entity_rev TEXT NOT NULL,
    operation_sha256 TEXT NOT NULL,
    deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
    updated_at_epoch INTEGER NOT NULL
  )`,Ko=`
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
  )`,Yo=`
  CREATE TABLE IF NOT EXISTS sync_launch_exclusions (
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_local_id TEXT NOT NULL,
    through_rev TEXT NOT NULL,
    PRIMARY KEY (kind, origin_local_id)
  )`,qo=`
  CREATE TABLE IF NOT EXISTS sync_account_exclusions (
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_local_id TEXT NOT NULL,
    through_rev TEXT NOT NULL,
    owner_user_id TEXT,
    held INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (kind, origin_local_id)
  )`,w=t=>typeof t=="object"&&t!==null?JSON.stringify(t):t??null;function zo(t){let e=[],n=[],r=new Set,s=new Set;for(let o of t){for(let i of o.files_read??[])!i||r.has(i)||(r.add(i),e.push(i));for(let i of o.files_modified??[])!i||s.has(i)||(s.add(i),n.push(i))}return{files_read:e,files_edited:n}}var N_=200,O_=1e3,Gn=`char(${[9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279].join(", ")})`,I_=56,b_=57;function L_(t){return`session_summaries ss ${t?"JOIN":"LEFT JOIN"} sdk_sessions s ON s.memory_session_id = ss.memory_session_id`}function jn(t){let e=Number(t);return Number.isSafeInteger(e)&&e>0?e:void 0}function Xn(t){return typeof t.merged_into_project=="string"&&t.merged_into_project?[t.project,t.merged_into_project]:[t.project]}function Yn(t,e){return e<=0?[]:Array.from({length:e},(n,r)=>r===0?t:0)}var Vn=class{db;syncOpsEnabled;onSearchDocumentSaved;statementCache=new Map;localSyncDeviceId="";constructor(e=nn,n={}){this.syncOpsEnabled=n.syncOpsEnabled??!0,this.onSearchDocumentSaved=n.onSearchDocumentSaved,e instanceof Kn.Database?this.db=e:(e!==":memory:"&&qe(x),this.db=new Kn.Database(e)),Gt(this.db,Ge),kn(this.db),po(this.db,Ge),this.initializeSchema(),this.ensureWorkerPortColumn(),this.ensurePromptTrackingColumns(),this.removeSessionSummariesUniqueConstraint(),this.addObservationHierarchicalFields(),this.makeObservationsTextNullable(),this.createUserPromptsTable(),this.ensureDiscoveryTokensColumn(),this.createPendingMessagesTable(),this.renameSessionIdColumns(),this.addFailedAtEpochColumn(),this.addOnUpdateCascadeToForeignKeys(),this.addObservationContentHashColumn(),this.addSessionCustomTitleColumn(),this.addSessionPlatformSourceColumn(),this.addObservationModelColumns(),this.ensureMergedIntoProjectColumns(),this.addObservationSubagentColumns(),this.addObservationsUniqueContentHashIndex(),this.addObservationsMetadataColumn(),this.dropDeadPendingMessagesColumns(),this.ensurePendingMessagesToolUseIdColumn(),this.dropWorkerPidColumn(),this.ensureSDKSessionsPlatformContentIdentity(),this.ensureUserPromptsSessionDbId(),this.ensurePendingMessagesSessionToolUniqueIndex(),this.ensureSyncedAtColumns(),this.ensureSyncOriginColumns(),this.ensureSyncOutbox(),this.ensureSyncEntityLedger(),this.ensureSyncRevisionTextAffinity(),this.initializeSyncHubLaunchBaseline(),this.normalizeConceptTags(),this.ensureSDKSessionsObservedColumns(),this.ensureToolUsesTable(),this.ensureCommittedToolUsesTable(),this.ensureDeletedSessionCutoffTriggers(),this.ensureTelegramWrapupsTable(),this.addDedupTables(),this.refreshUnicodeTitleNormKeys(),this.ensureReinforcementColumns(),this.ensureSessionCwdColumn(),this.dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(),this.ensureProjectNocaseIndexes(),this.ensureAdvisorCallsTable(),this.ensureSessionProjectKeySourceColumn(),this.requeuePromptsDeadLetteredForSize(),this.ensureWorkStateTable(),this.ensureDeliverablesTable(),this.ensureHookSpoolConsumedTable(),this.ensureProjectRecencyIndexes(),this.ensureViewerDateIndexes(),this.ensureSessionCatalogRecencyIndex(),this.ensureMergedIntoProjectCoveringIndexes(),this.ensureNativePromptIdentity(),this.ensureObservationFileIndex(),this.ensureHistoryReplayReceiptsTable(),this.ensurePrivatePromptTurnsTable(),this.ensureHistoryReplayProjects(),this.ensureBranchScopeColumns(),this.ensureSyncAccountExclusionsTable(),this.ensureObservationAccessColumn(),this.ensureObservationOpensTable(),go(this.db),So(this.db,Date.now()),this.ensureSearchVectors(),this.ensureTranscriptSegments()}ensureObservationAccessColumn(){this.db.query("PRAGMA table_info(observations)").all().some(n=>n.name==="last_accessed_at_epoch")||this.db.run("ALTER TABLE observations ADD COLUMN last_accessed_at_epoch INTEGER")}ensureObservationOpensTable(){this.db.run(`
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
    `)}ensureTranscriptSegments(){this.db.transaction(()=>{jo(this.db)}).immediate()}ensureSearchVectors(){this.db.transaction(()=>{Wo(this.db)}).immediate()}ensureHistoryReplayReceiptsTable(){this.db.run(`CREATE TABLE IF NOT EXISTS history_replay_receipts (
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
          AND json_extract(o.metadata, '$.importSource.projectId') IS NOT NULL`).all(),n=new Map;for(let s of e){let o=[s.provider,s.conversation_id,s.project_id],i=JSON.stringify(o),a=n.get(i)??{key:o,names:new Set};n.set(i,a);let c=s.memory_session_id!==null&&Tr(mr(s.provider,s.conversation_id,s.project_id,s.project),s.memory_session_id);a.names.add(c?s.project:null)}let r=this.db.prepare("INSERT OR IGNORE INTO history_replay_projects VALUES (?, ?, ?, ?)");for(let{key:s,names:o}of n.values()){let[i]=o;o.size===1&&i!==null&&r.run(...s,i)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(78,new Date().toISOString())}).immediate()}ensurePrivatePromptTurnsTable(){this.db.transaction(()=>{this.db.run(`CREATE TABLE IF NOT EXISTS private_prompt_turns (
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
          SELECT COALESCE(NULLIF(s.platform_source,''), '${O}'), s.content_session_id,
            OLD.native_prompt_id, NULL FROM sdk_sessions s WHERE s.id = OLD.session_db_id;
        END`),this.db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_native_identity
        ON user_prompts(session_db_id, native_prompt_id) WHERE native_prompt_id IS NOT NULL`),this.db.run(`CREATE INDEX IF NOT EXISTS idx_user_prompts_legacy_window
        ON user_prompts(session_db_id, created_at_epoch) WHERE native_prompt_id IS NULL`)}).immediate()}refreshUnicodeTitleNormKeys(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 65").get())return;let e=this.db.prepare(`SELECT o.id, o.project, o.title, o.agent_id, o.agent_type,
        s.platform_source FROM observations o LEFT JOIN sdk_sessions s
        ON s.memory_session_id = o.memory_session_id ORDER BY o.id`),n=this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?");try{for(let r of ue(e)){let s=r;n.run(He(s.project,s.platform_source,s.title,Me(s.agent_id,s.agent_type)),s.id)}this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(65,new Date().toISOString())}finally{e.finalize(),n.finalize()}}).immediate()}getIndexColumns(e){return this.db.query(`PRAGMA index_info(${JSON.stringify(e)})`).all().map(n=>n.name)}hasUniqueIndexOnColumns(e,n){return this.db.query(`PRAGMA index_list(${e})`).all().some(s=>{if(s.unique!==1)return!1;let o=this.getIndexColumns(s.name);return o.length===n.length&&o.every((i,a)=>i===n[a])})}resolvePromptSessionDbId(e,n,r){if(n!==void 0)return n;let s=r?C(r):void 0;return s?this.db.prepare(`
        SELECT id
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
        LIMIT 1
      `).get(O,s,e)?.id??null:this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE content_session_id = ?
      ORDER BY CASE COALESCE(NULLIF(platform_source, ''), '${O}')
        WHEN '${O}' THEN 0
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_token_df_project ON token_df(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_project ON observation_dedup_candidates(project, status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_obs ON observation_dedup_candidates(observation_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(I_,new Date().toISOString())}dropWorkerPidColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(32),r=this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="worker_pid");if(!(e&&!r)){if(r)try{this.db.run("DROP INDEX IF EXISTS idx_pending_messages_worker_pid"),this.db.run("ALTER TABLE pending_messages DROP COLUMN worker_pid"),p.debug("DB","Dropped worker_pid column and its index from pending_messages")}catch(s){p.warn("DB","Failed to drop worker_pid column from pending_messages",{},s instanceof Error?s:new Error(String(s)));return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(32,new Date().toISOString())}}ensureSDKSessionsPlatformContentIdentity(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(33),n=this.hasUniqueIndexOnColumns("sdk_sessions",["content_session_id"]),r=this.hasUniqueIndexOnColumns("sdk_sessions",["platform_source","content_session_id"]),o=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source");if(!(e&&!n&&r&&o)){if(o||this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${O}'`),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${O}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),n){this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildSdkSessionsWithCompositeIdentity(e),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK");let a=i instanceof Error?i:new Error(String(i));throw p.error("DB","Failed to rebuild sdk_sessions with composite identity, rolled back",{},a),i}finally{this.db.run("PRAGMA foreign_keys = ON")}return}this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}}rebuildSdkSessionsWithCompositeIdentity(e){this.db.run("DROP TABLE IF EXISTS sdk_sessions_new"),this.db.run(`
      CREATE TABLE sdk_sessions_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_session_id TEXT NOT NULL,
        memory_session_id TEXT UNIQUE,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL DEFAULT '${O}',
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
        COALESCE(NULLIF(platform_source, ''), '${O}'),
        user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch,
        status, worker_port, prompt_counter, custom_title
      FROM sdk_sessions
    `),this.db.run("DROP TABLE sdk_sessions"),this.db.run("ALTER TABLE sdk_sessions_new RENAME TO sdk_sessions"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}ensureUserPromptsSessionDbId(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(34);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='user_prompts'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString());return}let s=this.db.query("PRAGMA table_info(user_prompts)").all().some(c=>c.name==="session_db_id"),i=this.db.query("PRAGMA foreign_key_list(user_prompts)").all().some(c=>c.table==="sdk_sessions"&&c.from==="content_session_id");if(e&&s&&!i)return;let a=s?`COALESCE(up.session_db_id, (
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${O}')
            WHEN '${O}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        ))`:`(
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${O}')
            WHEN '${O}' THEN 0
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
    `),this.db.run("DROP TABLE user_prompts"),this.db.run("ALTER TABLE user_prompts_new RENAME TO user_prompts"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_session ON user_prompts(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_claude_session ON user_prompts(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_created ON user_prompts(created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_prompt_number ON user_prompts(prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_lookup ON user_prompts(session_db_id, prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_content_lookup ON user_prompts(content_session_id, prompt_number)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString())}ensurePendingMessagesSessionToolUniqueIndex(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(35);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString());return}let r=this.hasUniqueIndexOnColumns("pending_messages",["session_db_id","tool_use_id"]);if(!(e&&r)){this.db.run("BEGIN TRANSACTION");try{this.recreatePendingSessionToolUniqueIndex(e),this.db.run("COMMIT")}catch(s){this.db.run("ROLLBACK");let o=s instanceof Error?s:new Error(String(s));throw p.error("DB","Failed to recreate ux_pending_session_tool index, rolled back",{},o),s}}}recreatePendingSessionToolUniqueIndex(e){this.db.run("DROP INDEX IF EXISTS ux_pending_session_tool"),this.db.run(`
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
    `);let e=new Set(this.db.query("PRAGMA table_info(sync_outbox)").all().map(n=>n.name));e.has("canonical_body")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN canonical_body TEXT"),e.has("operation_sha256")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN operation_sha256 TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(42,new Date().toISOString())}ensureSyncRevisionTextAffinity(){let e=[{table:"observations",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"session_summaries",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"user_prompts",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"sync_outbox",column:"rev",temporary:"rev_text_v46"}],n=(i,a)=>this.db.query(`PRAGMA table_info(${i})`).all().find(c=>c.name===a),r=i=>i?.type.trim().toUpperCase()==="TEXT";if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(46)&&e.every(i=>r(n(i.table,i.column))))return;this.db.transaction(()=>{for(let i of e){let a=this.db.query(`PRAGMA table_info(${i.table})`).all(),c=a.find(d=>d.name===i.column);if(!c)throw new Error(`schema v46: missing ${i.table}.${i.column}`);for(let d of ue(this.db.query(`
          SELECT CAST(id AS TEXT) AS row_id,
                 typeof(${i.column}) AS storage_type,
                 CAST(${i.column} AS TEXT) AS revision
          FROM ${i.table}
        `))){let E=d;if(E.storage_type==="real")throw new Error(`schema v46: ${i.table}.${i.column} row ${E.row_id} is REAL and unrecoverably rounded`);if(E.storage_type!=="integer"&&E.storage_type!=="text")throw new Error(`schema v46: ${i.table}.${i.column} row ${E.row_id} has unsupported ${E.storage_type} storage`);try{pt(E.revision,{positive:!0})}catch{throw new Error(`schema v46: ${i.table}.${i.column} row ${E.row_id} is not a positive canonical uint64 revision`)}}if(r(c))continue;if(a.some(d=>d.name===i.temporary))throw new Error(`schema v46: unexpected temporary column ${i.table}.${i.temporary}`);this.db.run(`ALTER TABLE ${i.table} ADD COLUMN ${i.temporary} TEXT NOT NULL DEFAULT '1'`),this.db.run(`UPDATE ${i.table} SET ${i.temporary} = CAST(${i.column} AS TEXT)`);let _=this.db.prepare(`
          SELECT CAST(id AS TEXT) AS row_id
          FROM ${i.table}
          WHERE ${i.temporary} <> CAST(${i.column} AS TEXT)
          LIMIT 1
        `).get();if(_)throw new Error(`schema v46: failed to copy ${i.table}.${i.column} row ${_.row_id} exactly`);this.db.run(`ALTER TABLE ${i.table} DROP COLUMN ${i.column}`),this.db.run(`ALTER TABLE ${i.table} RENAME COLUMN ${i.temporary} TO ${i.column}`)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(46,new Date().toISOString())})()}ensureSyncEntityLedger(){ko(this.db),this.db.run(Xo),this.widenSyncKindCheck("sync_entity_heads",Xo),this.db.run(Ko),new Set(this.db.query("PRAGMA table_info(sync_content_outbox)").all().map(n=>n.name)).has("deleted")||(this.db.run("ALTER TABLE sync_content_outbox ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0"),this.db.run(`
        UPDATE sync_content_outbox
        SET deleted = CASE WHEN json_extract(body, '$.deleted') = 1 THEN 1 ELSE 0 END
      `)),this.widenSyncKindCheck("sync_content_outbox",Ko),this.db.run("CREATE INDEX IF NOT EXISTS idx_sync_content_outbox_kind_pending ON sync_content_outbox(kind, deleted DESC, id)"),this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(44,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(45,new Date().toISOString())}widenSyncKindCheck(e,n){let r=this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(e);if(!r||r.sql.includes("'work_state'"))return;let s=this.db.query(`PRAGMA table_info(${e})`).all().map(i=>i.name).join(", "),o=`${e}_pre_work_state`;this.db.transaction(()=>{this.db.run(`DROP TABLE IF EXISTS ${o}`),this.db.run(`ALTER TABLE ${e} RENAME TO ${o}`),this.db.run(n),this.db.run(`INSERT INTO ${e} (${s}) SELECT ${s} FROM ${o}`),this.db.run(`DROP TABLE ${o}`)}).immediate(),p.info("DB",`Rebuilt ${e} to admit the work_state sync kind`)}initializeSyncHubLaunchBaseline(){let e=[{table:"observations",kind:"observation"},{table:"session_summaries",kind:"summary"},{table:"user_prompts",kind:"prompt"}],n=this.db.prepare(`
      SELECT 1 AS present FROM sqlite_master
      WHERE type = 'table' AND name = 'sync_launch_exclusions'
    `).get()!=null;this.db.run(Yo),this.widenSyncKindCheck("sync_launch_exclusions",Yo);let r=this.db.prepare("SELECT version, applied_at FROM schema_versions WHERE version = ?").get(47);if(!r){let a=Date.now();this.db.transaction(()=>{this.db.run("DELETE FROM sync_launch_exclusions");for(let{table:d,kind:E}of e)this.db.prepare(`
            INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
            SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
            FROM ${d}
            WHERE origin_device_id IS NULL
          `).run(E),this.db.prepare(`
            UPDATE ${d} SET synced_at = ?
            WHERE synced_at IS NULL AND origin_device_id IS NULL
          `).run(a);this.db.run("DELETE FROM sync_outbox"),this.db.run("DELETE FROM sync_content_outbox"),this.db.run("DELETE FROM sync_dead_letter"),this.db.run("DELETE FROM sync_state");let _=new Date(a).toISOString();this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(47,_),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,_)})();return}if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(48)&&n)return;let o=Date.parse(r.applied_at);if(!Number.isSafeInteger(o)||o<0)throw new Error(`schema v48: invalid v47 applied_at ${r.applied_at}`);this.db.transaction(()=>{for(let{table:a,kind:c}of e)this.db.prepare(`
          INSERT OR IGNORE INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
          SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
          FROM ${a}
          WHERE origin_device_id IS NULL
            AND synced_at > 0
            AND synced_at <= ?
        `).run(c,o);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,new Date().toISOString())})()}normalizeConceptTags(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(49))return;let n=0;this.db.transaction(()=>{let s=this.db.prepare(`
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
      `);for(let o of s){if(o.origin_device_id!==null)continue;let i=Ft(o.sync_rev);this.db.prepare(`
          UPDATE observations SET sync_rev = ?, synced_at = NULL
          WHERE id = ? AND origin_device_id IS NULL
        `).run(i,o.id)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(49,new Date().toISOString())})(),p.debug("DB",`Normalized prefixed concept tags in ${n} observations (v49)`)}dropDeadPendingMessagesColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(31),n=this.db.query("PRAGMA table_info(pending_messages)").all(),r=new Set(n.map(i=>i.name)),o=["retry_count","failed_at_epoch","completed_at_epoch"].filter(i=>r.has(i));if(!(e&&o.length===0)){if(o.length>0){this.db.run("BEGIN TRANSACTION");try{this.db.run("DELETE FROM pending_messages WHERE status NOT IN ('pending', 'processing')");for(let i of o)this.db.run(`ALTER TABLE pending_messages DROP COLUMN ${i}`),p.debug("DB",`Dropped dead column ${i} from pending_messages`);e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString()),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK"),p.warn("DB","Failed to drop dead columns from pending_messages",{},i instanceof Error?i:new Error(String(i)));return}return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString())}}initializeSchema(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(4,new Date().toISOString()),this.ensureObservationsTypeCheckRemoved()}ensureObservationsTypeCheckRemoved(){if(this.db.query("SELECT 1 FROM schema_versions WHERE version = 79").get())return;let e=this.db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'observations'").get(),n=/\s*CHECK\s*\(\s*type\s+IN\s*\([^)]*\)\s*\)/i;if(!e?.sql||!n.test(e.sql)){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString());return}let r=e.sql.replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?observations["`\]]?/i,"CREATE TABLE observations_new").replace(n,""),o=this.db.query("PRAGMA table_info(observations)").all().map(c=>`"${c.name.replace(/"/g,'""')}"`).join(", "),i=this.db.query("SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'observations' AND sql IS NOT NULL").all().map(c=>c.sql),a=this.db.query("PRAGMA foreign_keys").get();this.db.run("PRAGMA foreign_keys = OFF");try{this.db.transaction(()=>{this.db.run(r),this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run(`
          UPDATE sqlite_sequence AS replacement SET seq = previous.seq
          FROM sqlite_sequence AS previous
          WHERE replacement.name = 'observations_new' AND previous.name = 'observations'
            AND replacement.seq < previous.seq
        `),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations");for(let c of i)this.db.run(c);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString())}).immediate()}finally{this.db.run(`PRAGMA foreign_keys = ${a.foreign_keys?"ON":"OFF"}`)}p.debug("DB","Removed legacy CHECK constraint from observations.type")}ensureWorkerPortColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(r=>r.name==="worker_port")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN worker_port INTEGER"),p.debug("DB","Added worker_port column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(5,new Date().toISOString())}ensurePromptTrackingColumns(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(a=>a.name==="prompt_counter")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN prompt_counter INTEGER DEFAULT 0"),p.debug("DB","Added prompt_counter column to sdk_sessions table")),this.db.query("PRAGMA table_info(observations)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE observations ADD COLUMN prompt_number INTEGER"),p.debug("DB","Added prompt_number column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN prompt_number INTEGER"),p.debug("DB","Added prompt_number column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(6,new Date().toISOString())}repairOrphanedSessionParents(e){let n=this.db.prepare(`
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
    `),p.warn("DB",`Created ${n} stub sdk_sessions parent(s) for orphaned ${e} rows before rebuild (#3378)`))}hasMemorySessionIdOnUpdateCascade(e){return this.db.query(`PRAGMA foreign_key_list(${e})`).all().some(r=>r.table==="sdk_sessions"&&r.from==="memory_session_id"&&r.on_update==="CASCADE")}carryLiveColumnsOntoNewTable(e,n,r){let s=this.db.query(`PRAGMA table_info(${e})`).all(),o=s.filter(i=>!r.includes(i.name));for(let i of o){let a=i.type?` ${i.type}`:"",c=i.dflt_value===null||i.dflt_value===void 0?"":` DEFAULT ${i.dflt_value}`;this.db.run(`ALTER TABLE ${n} ADD COLUMN "${i.name}"${a}${c}`),p.debug("DB",`Carried ${i.name} over the ${e} rebuild (#3849)`)}return s.map(i=>i.name)}removeSessionSummariesUniqueConstraint(){if(!this.db.query("PRAGMA index_list(session_summaries)").all().some(a=>a.unique===1&&a.origin==="u")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString());return}p.debug("DB","Removing UNIQUE constraint from session_summaries.memory_session_id"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("session_summaries");let r=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","created_at","created_at_epoch"],o=this.db.query("PRAGMA table_info(session_summaries)").all().filter(a=>!r.includes(a.name));this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.db.run(`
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
    `);for(let a of o){let c=a.type?` ${a.type}`:"",_=a.dflt_value===null||a.dflt_value===void 0?"":` DEFAULT ${a.dflt_value}`;this.db.run(`ALTER TABLE session_summaries_new ADD COLUMN "${a.name}"${c}${_}`),p.debug("DB",`Carried ${a.name} over the session_summaries UNIQUE-constraint rebuild (#3890)`)}let i=[...r,...o.map(a=>a.name)].map(a=>`"${a}"`).join(", ");this.db.run(`
      INSERT INTO session_summaries_new (${i})
      SELECT ${i}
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
    `),this.recreateFtsTriggersIfIndexed("observations"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString()),p.debug("DB","Successfully made observations.text nullable")}recreateFtsTriggersIfIndexed(e){let n=`${e}_fts`;this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").all(n).length>0&&(this.db.run(`INSERT INTO ${n}(${n}) VALUES('rebuild')`),this.db.run(e==="observations"?$n:Hn))}createUserPromptsTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(10))return;if(this.db.query("PRAGMA table_info(user_prompts)").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString());return}p.debug("DB","Creating user_prompts table"),this.db.run("BEGIN TRANSACTION"),this.db.run(`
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
    `),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString()),p.debug("DB","Successfully created user_prompts table")}ensureDiscoveryTokensColumn(){this.db.query("PRAGMA table_info(observations)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE observations ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),p.debug("DB","Added discovery_tokens column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),p.debug("DB","Added discovery_tokens column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(11,new Date().toISOString())}createPendingMessagesTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(16))return;if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString());return}p.debug("DB","Creating pending_messages table"),this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_session ON pending_messages(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_status ON pending_messages(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_claude_session ON pending_messages(content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString()),p.debug("DB","pending_messages table created successfully")}renameSessionIdColumns(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(17))return;p.debug("DB","Checking session ID columns for semantic clarity rename");let n=0,r=(s,o,i)=>{let a=this.db.query(`PRAGMA table_info(${s})`).all(),c=a.some(d=>d.name===o);return a.some(d=>d.name===i)?!1:c?(this.db.run(`ALTER TABLE ${s} RENAME COLUMN ${o} TO ${i}`),p.debug("DB",`Renamed ${s}.${o} to ${i}`),!0):(p.warn("DB",`Column ${o} not found in ${s}, skipping rename`),!1)};r("sdk_sessions","claude_session_id","content_session_id")&&n++,r("sdk_sessions","sdk_session_id","memory_session_id")&&n++,r("pending_messages","claude_session_id","content_session_id")&&n++,r("observations","sdk_session_id","memory_session_id")&&n++,r("session_summaries","sdk_session_id","memory_session_id")&&n++,r("user_prompts","claude_session_id","content_session_id")&&n++,this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(17,new Date().toISOString()),n>0?p.debug("DB",`Successfully renamed ${n} session ID columns`):p.debug("DB","No session ID column renames needed (already up to date)")}addFailedAtEpochColumn(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(20))return;this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="failed_at_epoch")||(this.db.run("ALTER TABLE pending_messages ADD COLUMN failed_at_epoch INTEGER"),p.debug("DB","Added failed_at_epoch column to pending_messages table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(20,new Date().toISOString())}addOnUpdateCascadeToForeignKeys(){let e=!this.hasMemorySessionIdOnUpdateCascade("observations"),n=!this.hasMemorySessionIdOnUpdateCascade("session_summaries");if(!e&&!n){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString());return}p.debug("DB","Adding ON UPDATE CASCADE to FK constraints on observations and session_summaries"),this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");let r=["id","memory_session_id","project","text","type","title","subtitle","facts","narrative","concepts","files_read","files_modified","prompt_number","discovery_tokens","created_at","created_at_epoch"],s=`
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
    `,c=`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `;try{e&&(this.db.run("DROP TRIGGER IF EXISTS observations_ai"),this.db.run("DROP TRIGGER IF EXISTS observations_ad"),this.db.run("DROP TRIGGER IF EXISTS observations_au"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.recreateObservationsWithCascade(s,r,o)),n&&(this.db.run("DROP TRIGGER IF EXISTS session_summaries_ai"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_ad"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_au"),this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.recreateSessionSummariesWithCascade(a,i,c)),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString()),this.db.run("COMMIT"),this.db.run("PRAGMA foreign_keys = ON"),p.debug("DB","Successfully added ON UPDATE CASCADE to FK constraints")}catch(_){throw this.db.run("ROLLBACK"),this.db.run("PRAGMA foreign_keys = ON"),_ instanceof Error?_:new Error(String(_))}}recreateObservationsWithCascade(e,n,r){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("observations","observations_new",n).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations"),this.db.run(r),this.recreateFtsTriggersIfIndexed("observations")}recreateSessionSummariesWithCascade(e,n,r){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("session_summaries","session_summaries_new",n).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO session_summaries_new (${o}) SELECT ${o} FROM session_summaries`),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(r),this.recreateFtsTriggersIfIndexed("session_summaries")}addObservationContentHashColumn(){if(this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="content_hash")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString());return}this.db.run("ALTER TABLE observations ADD COLUMN content_hash TEXT"),this.db.run("UPDATE observations SET content_hash = substr(hex(randomblob(8)), 1, 16) WHERE content_hash IS NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_content_hash ON observations(content_hash, created_at_epoch)"),p.debug("DB","Added content_hash column to observations table with backfill and index"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString())}addSessionCustomTitleColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(23),r=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(s=>s.name==="custom_title");e&&r||(r||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN custom_title TEXT"),p.debug("DB","Added custom_title column to sdk_sessions table")),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(23,new Date().toISOString()))}addSessionPlatformSourceColumn(){let n=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source"),s=this.db.query("PRAGMA index_list(sdk_sessions)").all().some(i=>i.name==="idx_sdk_sessions_platform_source");this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(24)&&n&&s||(n||(this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${O}'`),p.debug("DB","Added platform_source column to sdk_sessions table")),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${O}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),s||this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(24,new Date().toISOString()))}addObservationModelColumns(){let e=this.db.query("PRAGMA table_info(observations)").all(),n=e.some(s=>s.name==="generated_by_model"),r=e.some(s=>s.name==="relevance_count");n&&r||(n||this.db.run("ALTER TABLE observations ADD COLUMN generated_by_model TEXT"),r||this.db.run("ALTER TABLE observations ADD COLUMN relevance_count INTEGER DEFAULT 0"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(26,new Date().toISOString()))}ensureSDKSessionsObservedColumns(){let e=this.db.query("PRAGMA table_info(sdk_sessions)").all(),n=e.some(s=>s.name==="observed_model"),r=e.some(s=>s.name==="observed_billing");n&&r||(n||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_model TEXT"),r||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_billing TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(50,new Date().toISOString()))}ensureToolUsesTable(){Mr(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(51,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(75,new Date().toISOString())}ensureDeliverablesTable(){Wr(this.db)}recordDeliverable(e){return Br(this.db,e)}getDeliverable(e){return Gr(this.db,e)}ensureWorkStateTable(){Fs(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(61,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(66,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(67,new Date().toISOString())}ensureProjectRecencyIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase_recent ON observations(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_recent ON observations(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase_recent ON session_summaries(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_recent ON session_summaries(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(63,new Date().toISOString())}ensureViewerDateIndexes(){let e=v("created_at_epoch");for(let n of["observations","session_summaries","user_prompts"])this.db.run(`CREATE INDEX IF NOT EXISTS idx_${n}_created_ms ON ${n}(${e} DESC, id DESC)`)}ensureSessionCatalogRecencyIndex(){this.db.run(`CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase_recent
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
    `).get(C(e),n,r)!=null}markSessionDeleted(e,n,r){let s=Date.now();this.db.prepare(`
      INSERT INTO deleted_content_sessions
        (platform_source, content_session_id, deleted_at_epoch_ms)
      VALUES (?, ?, ?)
      ON CONFLICT(platform_source, content_session_id)
      DO UPDATE SET deleted_at_epoch_ms = MAX(deleted_at_epoch_ms, excluded.deleted_at_epoch_ms)
    `).run(C(e),n,s),r&&this.db.prepare(`
        INSERT OR IGNORE INTO deleted_memory_sessions
          (memory_session_id, deleted_at_epoch_ms)
        VALUES (?, ?)
      `).run(r,s)}isSessionDeleted(e,n){return this.getSessionDeletedAtEpochMs(e,n)!==null}getSessionDeletedAtEpochMs(e,n){return this.db.prepare(`
      SELECT deleted_at_epoch_ms FROM deleted_content_sessions
      WHERE platform_source = ? AND content_session_id = ?
    `).get(C(e),n)?.deleted_at_epoch_ms??null}isBeforeSessionDeletion(e,n,r){let s=this.getSessionDeletedAtEpochMs(e,n);return s===null?!1:!(typeof r=="number"&&Number.isFinite(r)&&r>s)}markCommittedToolUses(e){if(!e.contentSessionId)throw new Error("Committed tool uses require a content session");let n=this.cachedStatement(`
      INSERT OR IGNORE INTO committed_observation_tool_uses
      (platform_source, content_session_id, tool_use_id, committed_at_epoch_ms)
      VALUES (?, ?, ?, ?)
    `),r=C(e.platformSource),s=Date.now();this.db.transaction(()=>{for(let o of new Set(e.toolUseIds))o&&n.run(r,e.contentSessionId,o,s)})()}isHookSpoolEntryConsumed(e){return this.db.prepare("SELECT 1 FROM hook_spool_consumed WHERE entry_key = ?").get(e)!=null}markHookSpoolEntryConsumed(e,n){this.db.prepare("INSERT INTO hook_spool_consumed (entry_key, consumed_at_epoch_ms) VALUES (?, ?) ON CONFLICT(entry_key) DO UPDATE SET consumed_at_epoch_ms = excluded.consumed_at_epoch_ms").run(e,n)}clearHookSpoolEntryConsumed(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE entry_key = ?").run(e)}pruneHookSpoolConsumedMarkersBefore(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE consumed_at_epoch_ms < ?").run(e)}ensureTelegramWrapupsTable(){this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_telegram_wrapups_platform_content ON telegram_wrapups(platform_source, content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(52,new Date().toISOString())}ensureReinforcementColumns(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(n=>n.name==="reinforcement_dates")||this.db.run("ALTER TABLE observations ADD COLUMN reinforcement_dates TEXT"),e.some(n=>n.name==="last_reinforced")||this.db.run("ALTER TABLE observations ADD COLUMN last_reinforced TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(b_,new Date().toISOString())}dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(){let e=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'trigger'
        AND name IN ('observations_au', 'session_summaries_au')
        AND sql NOT LIKE '%UPDATE OF%'
    `).all().map(r=>r.name),n=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE name IN ('user_prompts_fts', 'user_prompts_ai', 'user_prompts_ad', 'user_prompts_au')
    `).all();if(e.length>0||n.length>0){this.db.run("BEGIN TRANSACTION");try{e.includes("observations_au")&&(this.db.run("DROP TRIGGER observations_au"),this.db.run($n)),e.includes("session_summaries_au")&&(this.db.run("DROP TRIGGER session_summaries_au"),this.db.run(Hn)),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_fts"),this.db.run("COMMIT")}catch(r){throw this.db.run("ROLLBACK"),p.error("DB","Failed to scope FTS update triggers / drop user_prompts_fts, rolled back",{},r instanceof Error?r:new Error(String(r))),r}p.info("DB","Scoped FTS update triggers to indexed columns and dropped the write-only user_prompts_fts",{rescopedTriggers:e,droppedUserPromptsFts:n.length>0})}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(54,new Date().toISOString())}ensureMergedIntoProjectColumns(){this.db.query("PRAGMA table_info(observations)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE observations ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into ON observations(merged_into_project)"),this.db.query("PRAGMA table_info(session_summaries)").all().some(r=>r.name==="merged_into_project")||this.db.run("ALTER TABLE session_summaries ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into ON session_summaries(merged_into_project)")}requeuePromptsDeadLetteredForSize(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(60))return;let n="canonical content: body exceeds % UTF-8 bytes";this.db.transaction(()=>{let r=this.db.prepare(`
        UPDATE user_prompts SET synced_at = NULL
        WHERE synced_at = -1 AND origin_device_id IS NULL
          AND CAST(id AS TEXT) IN (
            SELECT origin_local_id FROM sync_dead_letter
            WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
          )
      `).run(n);this.db.prepare(`
        DELETE FROM sync_dead_letter WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
      `).run(n),r.changes>0&&p.info("DB","Re-queued prompts quarantined for size before the cloud-sync prompt clamp",{prompts:r.changes}),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(60,new Date().toISOString())})()}ensureSessionProjectKeySourceColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(n=>n.name==="project_key_source")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN project_key_source TEXT"),p.debug("DB","Added project_key_source column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(59,new Date().toISOString())}ensureBranchScopeColumns(){for(let e of["observations","session_summaries"]){let n=this.db.query(`PRAGMA table_info(${e})`).all();n.some(r=>r.name==="branch")||this.db.run(`ALTER TABLE ${e} ADD COLUMN branch TEXT`),n.some(r=>r.name==="commit_sha")||this.db.run(`ALTER TABLE ${e} ADD COLUMN commit_sha TEXT`)}this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_commit ON observations(project, commit_sha) WHERE commit_sha IS NOT NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_session_summaries_project_commit ON session_summaries(project, commit_sha) WHERE commit_sha IS NOT NULL"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(81,new Date().toISOString())}ensureSyncAccountExclusionsTable(){this.db.run(qo);let e=this.db.query("PRAGMA table_info(sync_account_exclusions)").all();e.some(n=>n.name==="owner_user_id")||this.db.run("ALTER TABLE sync_account_exclusions ADD COLUMN owner_user_id TEXT"),e.some(n=>n.name==="held")||this.db.run("ALTER TABLE sync_account_exclusions ADD COLUMN held INTEGER NOT NULL DEFAULT 0")}ensureSessionCwdColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(n=>n.name==="cwd")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN cwd TEXT"),p.debug("DB","Added cwd column to sdk_sessions table (#2864)")),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_cwd ON sdk_sessions(cwd)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(53,new Date().toISOString())}ensureProjectNocaseIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase ON observations(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase ON observations(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase ON session_summaries(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase ON session_summaries(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase ON sdk_sessions(project COLLATE NOCASE)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(55,new Date().toISOString())}ensureAdvisorCallsTable(){this.db.run(`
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
    `).run(e.sessionDbId,e.contentSessionId,e.project,e.platformSource,e.toolUseId,e.advisorModel??null,e.cwd??null,e.lastUserMessage??null,e.transcriptPath??null,e.transcriptByteOffset??null,e.advice,e.occurredAtEpoch,n.toISOString(),n.getTime());return r.changes>0?{id:Number(r.lastInsertRowid),inserted:!0}:{id:this.db.prepare("SELECT id FROM advisor_calls WHERE tool_use_id = ?").get(e.toolUseId)?.id??0,inserted:!1}}getAdvisorCalls(e,n,r,s){let o="SELECT * FROM advisor_calls",i=[],a=[];r?(a.push("project COLLATE NOCASE = ?"),i.push(r)):(a.push("project != ?"),i.push(Ve)),s&&(a.push("platform_source = ?"),i.push(s)),o+=` WHERE ${a.join(" AND ")}`,o+=" ORDER BY occurred_at_epoch DESC LIMIT ? OFFSET ?",i.push(n+1,e);let c=this.db.prepare(o).all(...i);return{items:c.slice(0,n),hasMore:c.length>n,offset:e,limit:n}}getAdvisorCallById(e){return this.db.prepare("SELECT * FROM advisor_calls WHERE id = ?").get(e)??null}addObservationSubagentColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(27),n=this.db.query("PRAGMA table_info(observations)").all(),r=n.some(i=>i.name==="agent_type"),s=n.some(i=>i.name==="agent_id");r||this.db.run("ALTER TABLE observations ADD COLUMN agent_type TEXT"),s||this.db.run("ALTER TABLE observations ADD COLUMN agent_id TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_type ON observations(agent_type)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_id ON observations(agent_id)");let o=this.db.query("PRAGMA table_info(pending_messages)").all();if(o.length>0){let i=o.some(c=>c.name==="agent_type"),a=o.some(c=>c.name==="agent_id");i||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_type TEXT"),a||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_id TEXT")}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(27,new Date().toISOString())}ensurePendingMessagesToolUseIdColumn(){if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString());return}this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="tool_use_id")||this.db.run("ALTER TABLE pending_messages ADD COLUMN tool_use_id TEXT"),this.db.run("BEGIN TRANSACTION");try{this.dedupePendingMessagesByToolUseId(),this.db.run("COMMIT")}catch(s){this.db.run("ROLLBACK");let o=s instanceof Error?s:new Error(String(s));throw p.error("DB","Failed to de-dupe pending_messages by tool_use_id, rolled back",{},o),s}}dedupePendingMessagesByToolUseId(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString())}addObservationsUniqueContentHashIndex(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(29))return;let n=this.db.query("PRAGMA table_info(observations)").all(),r=n.some(o=>o.name==="memory_session_id"),s=n.some(o=>o.name==="content_hash");if(!r||!s){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString());return}this.db.run("BEGIN TRANSACTION");try{this.dedupeObservationsByContentHash(),this.db.run("COMMIT")}catch(o){this.db.run("ROLLBACK");let i=o instanceof Error?o:new Error(String(o));throw p.error("DB","Failed to de-dupe observations by content_hash, rolled back",{},i),o}}dedupeObservationsByContentHash(){this.db.run(`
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
      `).run(n,e),n&&this.requeuePromptSync(e)})()}enqueueMutationOp(e,n){if(!this.syncOpsEnabled)return;let r=JSON.parse(JSON.stringify(n));if(r.op==="set_prompt_session"){let s=r.target;s?.origin_device_id===null&&(s.origin_device_id="self")}Mn(r),n.op==="set_prompt_session"&&this.cachedStatement(`
        DELETE FROM sync_outbox
        WHERE json_valid(body)
          AND json_extract(body, '$.op') = 'set_prompt_session'
          AND json_extract(body, '$.target.origin_device_id') IS ?
          AND json_extract(body, '$.target.origin_local_id') = ?
      `).run(n.target?.origin_device_id??null,String(n.target?.origin_local_id??"")),this.cachedStatement(`
      INSERT INTO sync_outbox (op_uuid, rev, body, created_at_epoch)
      VALUES (?, ?, ?, ?)
    `).run((0,Ue.randomUUID)(),String(e),JSON.stringify(n),Date.now())}requeuePromptSync(e){if(!this.syncOpsEnabled)return;let n=this.cachedStatement(`
      SELECT memory_session_id, project, content_session_id, platform_source
      FROM sdk_sessions WHERE id = ?
    `).get(e);if(!n?.memory_session_id)return;this.db.transaction(()=>{let s=this.cachedStatement(`
        SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
      `).all(e);if(s.length===0)return;let o=this.cachedStatement(`
        UPDATE user_prompts SET sync_rev = ?, synced_at = NULL
        WHERE id = ? AND origin_device_id IS NULL
      `);for(let i of s){let a=Ft(i.sync_rev);o.run(a,i.id),this.enqueueMutationOp(a,{op:"set_prompt_session",target:{origin_device_id:null,origin_local_id:i.id},fields:{memory_session_id:n.memory_session_id,project:n.project,content_session_id:n.content_session_id,platform_source:n.platform_source}})}})()}markSessionCompleted(e){let n=Date.now(),r=new Date(n).toISOString();this.db.prepare(`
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
      `).run(r,e),s.memory_session_id??n}getProjectReadKeys(e){return cn(this.db,e)}getAllProjects(e){let n=e?C(e):void 0,r=`
      SELECT DISTINCT project
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND ${fe("project").sql}
    `,s=[...fe("project").params];return n&&(r+=" AND COALESCE(platform_source, ?) = ?",s.push(O,n)),r+=" ORDER BY project ASC",this.db.prepare(r).all(...s).map(i=>i.project)}getProjectCatalog(e=!1,{foldMerged:n=!1}={}){let r=this.db.prepare(`
      SELECT
        COALESCE(platform_source, '${O}') as platform_source,
        project,
        ${e?"cwd,":""}
        MAX(${v("started_at_epoch")}) as latest_epoch
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND ${fe("project").sql}
      GROUP BY COALESCE(platform_source, '${O}'), project${e?", cwd":""}
      ORDER BY latest_epoch DESC
    `).all(...fe("project").params),s=[],o=new Set,i=new Map,a=new Map,c=d=>d;if(n){let d=gr(this.db),E=new Map(r.map(l=>[ee(l.project),l.project]).reverse());c=l=>{let m=d(l);return m===l?l:E.get(ee(m))??m}}for(let d of r){let E=C(d.platform_source),l=c(d.project),m=i.get(E);if(m||i.set(E,m=new Set),m.add(l),d.cwd){let A=a.get(d.project);A||a.set(d.project,A=new Set),A.add(d.cwd)}o.has(l)||(o.add(l),s.push(l))}let _=Lr([...i.keys()]);return{projects:s,sources:_,...e&&{checkoutPathsByProject:Object.fromEntries([...a].map(([d,E])=>[d,[...E]])),projectMerges:this.db.query(`
          SELECT DISTINCT project AS source, merged_into_project AS target FROM observations
          WHERE merged_into_project COLLATE NOCASE IS NOT NULL
          UNION
          SELECT DISTINCT project, merged_into_project FROM session_summaries
          WHERE merged_into_project COLLATE NOCASE IS NOT NULL
        `).all()},projectsBySource:Object.fromEntries(_.map(d=>[d,[...i.get(d)??[]]]))}}getSessionCatalog(e={}){let n=Math.min(Math.max(Math.trunc(e.limit??N_),1),O_),r=Math.max(Math.trunc(e.offset??0),0),s=`
      SELECT
        s.id AS session_row_id,
        s.content_session_id,
        s.project,
        COALESCE(s.platform_source, '${O}') as platform_source,
        s.custom_title,
        -- Compare in milliseconds because imported summaries can use seconds.
        -- The index's rowid order breaks ties without a per-session sort.
        (
          SELECT TRIM(ss.request, ${Gn})
          FROM session_summaries ss
          WHERE ss.memory_session_id = s.memory_session_id
            AND TRIM(ss.request, ${Gn}) != ''
            AND ${v("ss.created_at_epoch")} = (
              SELECT MAX(${v("newest.created_at_epoch")})
              FROM session_summaries newest
              WHERE newest.memory_session_id = s.memory_session_id
                AND TRIM(newest.request, ${Gn}) != ''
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
    `,o=`
      FROM sdk_sessions s
      WHERE s.project IS NOT NULL AND s.project != ''
        AND ${fe("s.project").sql}
    `,i=[...fe("s.project").params],a="";e.platformSource&&(a=` AND COALESCE(s.platform_source, '${O}') = ?`,i.push(C(e.platformSource)));let c=e.project,_=()=>{let E=c?cn(this.db,[c],{includeStoredSpellings:!1}):[],l=c?ae("s",E.length?E:[c],{includeMerged:!1}):null,m=`${o}${a}${l?` AND ${l.sql}`:""}`,A=[...i,...l?.params??[]],S=this.db.prepare(`
        SELECT s.id, s.started_at_epoch
        ${m}
          AND s.started_at_epoch >= ? AND s.started_at_epoch < ?
        ORDER BY s.started_at_epoch DESC, s.id DESC LIMIT ?
      `),g=(h,T)=>S.all(...A,h,T,r+n+1),M=[...g(H,Number.MAX_SAFE_INTEGER),...g(Number.MIN_SAFE_INTEGER,H)].sort((h,T)=>W(T.started_at_epoch)-W(h.started_at_epoch)||T.id-h.id).slice(r,r+n+1).map(h=>h.id);if(M.length===0)return[];let I=new Map(this.db.prepare(`${s}
        FROM sdk_sessions s WHERE s.id IN (${M.map(()=>"?").join(",")})
      `).all(...M).map(({session_row_id:h,...T})=>[h,T])),y=M.flatMap(h=>I.get(h)??[]);if(c&&E.length>1){let h=ee(c);for(let T of y)ee(T.project)!==h&&(T.merged_into_project=c)}return y},d=this.db.transaction(_)();return{sessions:d.slice(0,n).map(E=>({...E,first_prompt:lo(E.first_prompt)})),hasMore:d.length>n}}getUserPromptById(e){return this.db.prepare(`
      SELECT
        up.*,
        s.memory_session_id,
        s.project,
        COALESCE(s.platform_source, '${O}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ?
    `).get(e)}findRecentDuplicateUserPrompt(e,n,r,s){return co(this.db,e,ve(n),r,this.resolvePromptSessionDbId(e,s)??void 0)}getRecentSessionsWithStatus(e,n=3,r,s=this.getProjectReadKeys([e])){let o=ae("s",s.length?s:[e],{includeMerged:!1}),i=[...o.params],a="";r&&(a=`AND COALESCE(NULLIF(s.platform_source, ''), '${O}') = ?`,i.push(C(r))),i.push(n);let c=`?${i.length}`;return this.db.prepare(`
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
        SELECT id FROM (SELECT id FROM scoped WHERE started_at_epoch >= ${H}
          ORDER BY started_at_epoch DESC, id DESC LIMIT ${c})
        UNION ALL
        SELECT id FROM (SELECT id FROM scoped WHERE started_at_epoch < ${H}
          ORDER BY started_at_epoch DESC, id DESC LIMIT ${c})
      )
      ORDER BY ${v("s.started_at_epoch")} DESC, s.id DESC
      LIMIT ${c}
    `).all(...i).reverse()}getObservationsForSession(e,n,r){let s=[e],o="";n&&(o=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions s
          WHERE s.memory_session_id = observations.memory_session_id
            AND COALESCE(NULLIF(s.platform_source, ''), '${O}') = ?
        )
      `,s.push(C(n)));let i=r?ae("observations",r,{includeMerged:!0}):null;return i&&s.push(...i.params),this.db.prepare(`
      SELECT title, subtitle, type, prompt_number
      FROM observations
      WHERE memory_session_id = ?
      ${o}
      ${i?`AND ${i.sql}`:""}
      ORDER BY ${v("created_at_epoch")} ASC, id ASC
    `).all(...s)}getObservationById(e,n){return n?this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.id = ?
        AND COALESCE(NULLIF(s.platform_source, ''), '${O}') = ?
    `).get(e,C(n))||null:this.db.prepare(`
        SELECT *
        FROM observations
        WHERE id = ?
      `).get(e)||null}upsertToolUse(e){return yr(this.db,e)}isToolUseLinkedToObservation(e,n,r){return Ur(this.db,e,n,r)}linkToolUsesToObservation(e){return vr(this.db,e)}getToolUsesByIds(e,n={}){return wr(this.db,e,n)}queryToolUses(e={}){return Pr(this.db,e)}getToolUseObservations(e){return Tn(this.db,e)}getCapturedToolUseIds(e){return kr(this.db,e)}getScriptCallObservations(e){return xr(this.db,e)}queryToolUseIndex(e={}){return Fr(this.db,e)}appendWorkStateEntry(e){let n=$s(this.db,e);return Ne({projects:[e.project]},"appendWorkStateEntry","additive",{kinds:["work_state"],workStateLists:[e.listName]}),n}setLocalSyncDeviceId(e){this.localSyncDeviceId=e}getLocalSyncDeviceId(){return this.localSyncDeviceId}getWorkStateEntries(e,n,r=e){return Ps(Hs(this.db,this.getProjectReadKeys(e),n,this.localSyncDeviceId),r)}countToolUses(e={}){return Hr(this.db,e)}recordObservationAccess(e,n={}){let r=[...new Set(e.filter(c=>Number.isSafeInteger(c)&&c>0))];if(r.length===0)return 0;let s=n.atEpochMs??Date.now(),o=n.readId??(0,Ue.randomUUID)(),i=c=>typeof c=="string"&&c.trim()?c.trim():null,a=this.db.query("PRAGMA busy_timeout").get()?.timeout??Tt;this.db.run("PRAGMA busy_timeout = 0");try{return this.db.transaction(()=>{let c=new Set(this.db.prepare("SELECT id FROM observations WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(r)).map(E=>E.id)),_=this.db.prepare(`
          INSERT INTO observation_opens
            (observation_id, opened_at_epoch, read_id, position, content_session_id, project, platform_source, agent_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `),d=0;for(let E of r)c.has(E)&&_.run(E,s,o,d++,i(n.contentSessionId),i(n.project),i(n.platformSource),i(n.agentId));return this.db.prepare(`
          UPDATE observations
          SET relevance_count = COALESCE(relevance_count, 0) + 1,
              last_accessed_at_epoch = ?
          WHERE id IN (SELECT value FROM json_each(?))
        `).run(s,JSON.stringify(r)).changes}).immediate()}finally{this.db.run(`PRAGMA busy_timeout = ${Number.isSafeInteger(a)&&a>=0?a:Tt}`)}}getObservationsByIds(e,n={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s,type:o,concepts:i,files:a,hasToolError:c,omitMetadata:_}=n,d=jn(n.limit),E=r==="relevance",l=r==="date_asc"?"ASC":"DESC",m=E?"":`ORDER BY ${v("o.created_at_epoch")} ${l}, o.id ${l}`,A=d&&!E?"LIMIT ?":"",S=[JSON.stringify(e)],g=[],M=Je("o",{...n,defaultExclusion:n.viewerSearch===!0},{includeMerged:!0});M&&(g.push(M.sql),S.push(...M.params));let I=ft("o.commit_sha",n.branchScope);if(I&&(g.push(I.sql),S.push(...I.params)),s&&(g.push(`COALESCE(NULLIF(s.platform_source, ''), '${O}') = ?`),S.push(C(s))),o)if(Array.isArray(o)){let u=o.map(()=>"?").join(",");g.push(`o.type IN (${u})`),S.push(...o)}else g.push("o.type = ?"),S.push(o);if(i){let u=Array.isArray(i)?i:[i],f=u.map(()=>`EXISTS (SELECT 1 FROM json_each(${xo}) WHERE type = 'text' AND value = ?)`);f.length>0&&(S.push(...u),g.push(`(${f.join(" OR ")})`))}if(a){let u=Array.isArray(a)?a:[a],f=P=>`CASE WHEN json_valid(${P}) THEN CASE WHEN json_type(${P}) = 'array' THEN ${P} ELSE '[]' END ELSE '[]' END`,D=u.map(()=>`(EXISTS (SELECT 1 FROM json_each(${f("o.files_read")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM json_each(${f("o.files_modified")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\'))`);D.length>0&&(u.forEach(P=>{let R=P.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");S.push(`%${R}%`,`%${R}%`)}),g.push(`(${D.join(" OR ")})`))}c===!0&&g.push(dn("o"));let y=g.length>0?`WHERE o.id IN (SELECT value FROM json_each(?)) AND ${g.join(" AND ")}`:"WHERE o.id IN (SELECT value FROM json_each(?))";A&&S.push(d);let T=this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      ${y}
      ${m}
      ${A}
    `).all(...S).map(u=>{let f=It(u.metadata);if(_){let{metadata:D,...P}=u;return{...P,...f}}return{...u,...f}});if(!E)return T;let k=new Map(T.map(u=>[u.id,u])),b=e.map(u=>k.get(u)).filter(u=>!!u);return d?b.slice(0,d):b}getSummaryForSession(e,n,r){let s=[e],o="";n&&(o=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions sdk
          WHERE sdk.memory_session_id = session_summaries.memory_session_id
            AND COALESCE(NULLIF(sdk.platform_source, ''), '${O}') = ?
        )
      `,s.push(C(n)));let i=r?ae("session_summaries",r,{includeMerged:!0}):null;return i&&s.push(...i.params),this.db.prepare(`
      SELECT
        request, investigated, learned, completed, next_steps,
        files_read, files_edited, notes, prompt_number, created_at,
        created_at_epoch
      FROM session_summaries
      WHERE memory_session_id = ?
      ${o}
      ${i?`AND ${i.sql}`:""}
      ORDER BY ${v("created_at_epoch")} DESC, id DESC
      LIMIT 1
    `).get(...s)||null}getSessionById(e){return this.db.prepare(`
      SELECT id, content_session_id, memory_session_id, project,
             COALESCE(platform_source, '${O}') as platform_source,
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
    `).get(O,C(n),e)?.id??null}claimTelegramWrapup({platformSource:e,contentSessionId:n,project:r,routeKey:s,summaryCreatedAtEpoch:o}){let i=Date.now();return this.db.prepare(`
      INSERT OR IGNORE INTO telegram_wrapups
      (platform_source, content_session_id, project, route_key, summary_created_at_epoch, status, claimed_at_epoch, sent_at_epoch)
      VALUES (?, ?, ?, ?, ?, 'claimed', ?, NULL)
    `).run(C(e),n,r,s,o,i).changes===1?!0:this.db.prepare(`
      UPDATE telegram_wrapups
      SET summary_created_at_epoch = ?, claimed_at_epoch = ?, sent_at_epoch = NULL
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
        AND claimed_at_epoch <= ?
    `).run(o,i,C(e),n,r,s,i-Vo).changes===1}markTelegramWrapupSent({platformSource:e,contentSessionId:n,project:r,routeKey:s}){this.db.prepare(`
      UPDATE telegram_wrapups
      SET status = 'sent', sent_at_epoch = ?
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(Date.now(),C(e),n,r,s)}releaseTelegramWrapupClaim({platformSource:e,contentSessionId:n,project:r,routeKey:s}){this.db.prepare(`
      DELETE FROM telegram_wrapups
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(C(e),n,r,s)}setSessionObservedMetadata(e,n,r){this.db.prepare(`
      UPDATE sdk_sessions
      SET observed_model = COALESCE(?, observed_model),
          observed_billing = COALESCE(?, observed_billing)
      WHERE id = ?
    `).run(n||null,r||null,e)}getSdkSessionsBySessionIds(e,n=[]){if(e.length===0&&n.length===0)return[];let r=[...new Set(e),...new Set(n)],s=new Map;for(let o=0;o<r.length;o+=500){let i=r.slice(o,o+500),a=i.filter(E=>typeof E=="string"),c=i.filter(E=>typeof E=="number"),_=[];a.length&&_.push(`memory_session_id IN (${a.map(()=>"?").join(",")})`),c.length&&_.push(`id IN (SELECT session_db_id FROM user_prompts WHERE id IN (${c.map(()=>"?").join(",")}))`);let d=this.db.prepare(`
        SELECT id, content_session_id, memory_session_id, project,
               COALESCE(platform_source, '${O}') as platform_source,
               user_prompt, custom_title,
               started_at, started_at_epoch, completed_at, completed_at_epoch, status
        FROM sdk_sessions
        WHERE ${_.join(" OR ")}
        ORDER BY started_at_epoch DESC
      `);for(let E of d.all(...i))s.set(E.id,E)}return[...s.values()].sort((o,i)=>W(i.started_at_epoch)-W(o.started_at_epoch)||i.id-o.id)}getPromptNumberFromUserPrompts(e,n,r,s={}){let o=this.resolvePromptSessionDbId(e,n),i=o!==null?"session_db_id = ?":"content_session_id = ?",a=o!==null?o:e,c;if(r!==void 0&&r<H&&(r*=1e3),r!==void 0?c=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i} AND ${v("created_at_epoch")} <= ?
      `).get(a,r).count:c=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i}
      `).get(a).count,o!==null&&s.includePrivateTurns!==!1){let _=r!==void 0?this.db.prepare(`SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ? AND ${v("created_at_epoch")} <= ?`).get(o,r):this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ?").get(o);c=Math.max(c,_.count)}return c}savePrivatePromptTurn(e,n,r){return this.db.transaction(()=>{let s=r!=null&&Number.isSafeInteger(r)&&r>0?r:Date.now(),o=this.db.prepare("SELECT prompt_number FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch = ?").get(n,s);if(o)return o.prompt_number;let i=this.getPromptNumberFromUserPrompts(e,n)+1;return this.db.prepare("INSERT OR IGNORE INTO private_prompt_turns(session_db_id, prompt_number, created_at_epoch) VALUES (?, ?, ?)").run(n,i,s),this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as n FROM private_prompt_turns WHERE session_db_id = ?").get(n).n}).immediate()}hasPrivatePromptTurnAfter(e,n){return this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number > ? LIMIT 1").get(e,n)!==null}latestPromptTurnBoundaryAt(e){return this.db.prepare(`
      SELECT MAX(at) AS at FROM (
        SELECT MAX(${v("created_at_epoch")}) AS at FROM user_prompts WHERE session_db_id = ?
        UNION ALL
        SELECT MAX(${v("created_at_epoch")}) AS at FROM private_prompt_turns WHERE session_db_id = ?
      )
    `).get(e,e)?.at??null}getMainThreadPrompts(e,n){let r=this.resolvePromptSessionDbId(e,void 0,n);return r===null?null:_o(this.db,r)}getLatestPromptTextFromUserPrompts(e,n){let r=this.resolvePromptSessionDbId(e,n),s=r!==null?"session_db_id = ?":"content_session_id = ?",o=r!==null?r:e;return this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE ${s}
        AND prompt_text IS NOT NULL
        AND length(trim(prompt_text)) > 0
      ORDER BY prompt_number DESC, created_at_epoch DESC
      LIMIT 1
    `).get(o)?.prompt_text??null}getNewestCapturedActivityEpoch(){return this.db.prepare(`
      SELECT MAX(newest) AS newest FROM (
        SELECT MAX(created_at_epoch) AS newest FROM user_prompts
          WHERE origin_device_id IS NULL AND created_at_epoch >= ${H}
        UNION ALL
        SELECT MAX(created_at_epoch) * 1000 AS newest FROM user_prompts
          WHERE origin_device_id IS NULL AND created_at_epoch < ${H}
        UNION ALL
        SELECT MAX(created_at_epoch) AS newest FROM tool_uses
          WHERE created_at_epoch >= ${H}
        UNION ALL
        SELECT MAX(created_at_epoch) * 1000 AS newest FROM tool_uses
          WHERE created_at_epoch < ${H}
      )
    `).get()?.newest??null}createSDKSession(e,n,r,s,o,i){let a=new Date,c=a.getTime(),_=o?C(o):O;if(this.isBeforeSessionDeletion(_,e,i))throw new Error("session_deleted");let d=ve(r);return s&&this.validateSetTitleMutation(e,_,s),this.db.transaction(()=>{let E=this.db.prepare(`
        SELECT id, platform_source
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
      `).get(O,_,e);if(E){if(n&&this.db.prepare(`
            UPDATE sdk_sessions SET project = ?
            WHERE id = ? AND (project IS NULL OR project = '' OR (project = 'unknown' AND cwd IS NULL))
          `).run(n,E.id),d&&d!==mt&&this.db.prepare(`
            UPDATE sdk_sessions SET user_prompt = ?
            WHERE id = ? AND (user_prompt IS NULL OR user_prompt = '' OR user_prompt = ?)
          `).run(d,E.id,mt),s){let m=this.db.prepare("SELECT custom_title FROM sdk_sessions WHERE id = ?").get(E.id);m&&m.custom_title===null&&(this.db.prepare(`
              UPDATE sdk_sessions SET custom_title = ?
              WHERE id = ? AND custom_title IS NULL
            `).run(s,E.id),this.enqueueSetTitleOp(e,_,s))}return E.id}let l=this.db.prepare(`
        INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title, started_at, started_at_epoch, status)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'active')
      `).run(e,n,_,d,s||null,a.toISOString(),c);return s&&this.enqueueSetTitleOp(e,_,s),Number(l.lastInsertRowid)}).immediate()}setSessionCwd(e,n,r){n.trim()&&this.db.prepare("UPDATE sdk_sessions SET cwd = ?, project_key_source = ? WHERE id = ? AND cwd IS NULL").run(n,r??null,e)}getSessionCwd(e){return this.db.prepare("SELECT cwd FROM sdk_sessions WHERE id = ?").get(e)?.cwd??null}getRecordedFolderForConversation(e,n){let r=this.db.prepare("SELECT cwd FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?").get(e,n);return r?{sessionIsRecorded:!0,recordedFolder:r.cwd??null}:{sessionIsRecorded:!1,recordedFolder:null}}enqueueSetTitleOp(e,n,r){let s=this.validateSetTitleMutation(e,n,r);this.enqueueMutationOp("1",s)}validateSetTitleMutation(e,n,r){let s={op:"set_title",target:{content_session_id:e,platform_source:n},fields:{custom_title:r}};return Mn(s),s}promptCommitted(e,n,r){if(this.db.inTransaction)return;this.notifySearchDocumentSaved("prompt",r);let s=n===null?null:this.db.prepare("SELECT project FROM sdk_sessions WHERE id = ?").get(n);Ne(s?{projects:[s.project]}:"all",e,"additive",{kinds:["prompt"]})}saveUserPrompt(e,n,r,s,o,i,a,c){let _=new Date(a??Date.now()),d=_.getTime(),E=ve(r),l=this.resolvePromptSessionDbId(e,s),A=this.db.prepare(`
      INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, native_prompt_id, native_prompt_hash, submitted_by_agent_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(l,e,n,E,_.toISOString(),d,o??null,i??null,c??null),S=Number(A.lastInsertRowid);return this.promptCommitted("saveUserPrompt",l,S),S}hasNativePrompt(e,n,r){return!!this.db.prepare(`SELECT 1 FROM user_prompts
      WHERE session_db_id = ? AND prompt_number = ? AND native_prompt_id = ?`).get(e,n,r)}saveNativeUserPrompt(e,n,r,s,o=s,i={}){if(!r||r.length>256||/[\s\x00-\x1f\x7f]/.test(r))throw new Error("Invalid native prompt identity");let a=ve(s),c=(0,Ue.createHash)("sha256").update(We(o).trim()).digest("hex"),_=this.db.transaction(()=>{let d=this.db.prepare(`SELECT id, prompt_number, native_prompt_hash FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id = ?`).get(n,r);if(d){if(d.native_prompt_hash!==c)throw new Error("Native prompt identity was reused with different text");return{id:d.id,promptNumber:d.prompt_number,duplicate:!0}}let E=this.getPromptNumberFromUserPrompts(e,n)+1;return i.reopenSession!==!1&&this.reopenCompletedSession(n),{id:this.saveUserPrompt(e,E,a,n,r,c,i.createdAtEpoch,i.submittedByAgentId),promptNumber:E,duplicate:!1}}).immediate();return _.duplicate||this.promptCommitted("saveNativeUserPrompt",n,_.id),_}importTranscriptUserPrompt(e){let n=ve(e.promptText);if(!n)return{reason:"private"};let r=C(e.platformSource),s=`transcript:${e.nativePromptId}`;if(this.isBeforeSessionDeletion(r,e.contentSessionId,e.createdAtEpoch)||this.db.prepare(`SELECT 1 FROM workspace_prompt_sources WHERE platform_source = ? AND content_session_id = ?
        AND transcript_id = ? AND prompt_row_id IS NULL`).get(r,e.contentSessionId,s))return{reason:"deleted"};let i=this.db.prepare(`SELECT id FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ? AND content_session_id = ?`).get(O,r,e.contentSessionId)?.id,a=s,c=i!==void 0&&this.db.prepare(`SELECT 1 FROM user_prompts
      WHERE session_db_id = ? AND native_prompt_id = ?`).get(i,a);if(i!==void 0&&!c){let d=[n,...(e.hookTextVariants??[]).map(ve).filter(Boolean)],l=this.db.prepare(`SELECT id, created_at_epoch FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
          AND (native_prompt_id IS NULL OR (? = 'codex' AND native_prompt_id GLOB 'codex-turn:*'))
          AND prompt_text IN (${d.map(()=>"?").join(", ")})
          AND ABS(${v("created_at_epoch")} - ?) <= ?
        ORDER BY ABS(${v("created_at_epoch")} - ?), id`).all(i,r,...d,e.createdAtEpoch,e.hookMatchWindowMs,e.createdAtEpoch).find(m=>!e.claimedHookRowIds.has(m.id));if(l)return e.claimedHookRowIds.add(l.id),{reason:"recorded-by-hook",hookRowId:l.id}}else if(i===void 0){let d=new Date(e.createdAtEpoch).toISOString(),E=this.db.prepare(`INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch, status)
        VALUES (?, NULL, ?, ?, NULL, ?, ?, ?, ?, 'completed')`).run(e.contentSessionId,e.project,r,d,e.createdAtEpoch,d,e.createdAtEpoch);i=Number(E.lastInsertRowid)}let _=this.saveNativeUserPrompt(e.contentSessionId,i,a,e.promptText,e.promptText,{createdAtEpoch:e.createdAtEpoch,reopenSession:!1});return{reason:_.duplicate?"already-imported":"new",promptRowId:_.id}}importWorkspaceSyncPrompt(e,n){if(!n.trim())throw new Error("A connected Cloud Sync account is required");let r=!1,s=this.db.transaction(()=>{let o=this.importTranscriptUserPrompt(e);r=o.reason==="new";let i=o.promptRowId??o.hookRowId;if(i===void 0)return null;let a=this.db.prepare(`SELECT workspace_sync_account, origin_device_id FROM user_prompts
        WHERE id = ?`).get(i);if(a.origin_device_id!==null)return null;if(this.db.prepare(`INSERT OR IGNORE INTO workspace_prompt_sources
        (platform_source, content_session_id, transcript_id, prompt_row_id) VALUES (?, ?, ?, ?)`).run(C(e.platformSource),e.contentSessionId,`transcript:${e.nativePromptId}`,i),a.workspace_sync_account===n)return i;if(a.workspace_sync_account!==null)throw new Error("This prompt was approved for a different Cloud Sync account");return this.db.prepare(`UPDATE user_prompts SET workspace_sync_account = ?,
        synced_at = CASE WHEN synced_at < 0 THEN synced_at ELSE NULL END WHERE id = ?`).run(n,i),this.db.prepare("DELETE FROM sync_launch_exclusions WHERE kind = 'prompt' AND origin_local_id = ?").run(String(i)),i}).immediate();return r&&s!==null&&this.notifySearchDocumentSaved("prompt",s),s}workspacePromptSyncCounts(e){let n=this.db.prepare(`SELECT count(*) FILTER (WHERE synced_at IS NULL) AS queued,
      count(*) FILTER (WHERE synced_at > 0) AS confirmed FROM user_prompts
      WHERE id IN (SELECT value FROM json_each(?)) AND origin_device_id IS NULL
        AND workspace_sync_account IS NOT NULL`).get(JSON.stringify([...e]));return{...n,failed:e.size-n.queued-n.confirmed}}listHookRecordedPrompts(e){return this.db.prepare(`SELECT up.id, COALESCE(NULLIF(s.platform_source, ''), ?) AS platformSource,
        s.content_session_id AS contentSessionId, s.project, s.cwd, up.prompt_text AS promptText,
        ${v("up.created_at_epoch")} AS createdAtEpoch
      FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id
      WHERE (up.created_at_epoch >= ${H} AND up.created_at_epoch >= ?
        OR up.created_at_epoch < ${H} AND up.created_at_epoch >= ?)
        AND s.project != ?
        AND (up.native_prompt_id IS NULL OR up.native_prompt_id NOT LIKE 'transcript:%')
      ORDER BY ${v("up.created_at_epoch")}, up.id`).all(O,e,e/1e3,Ve)}streamObservationTokenFields(){return ue(this.db.prepare("SELECT title, subtitle, narrative, facts, discovery_tokens FROM observations ORDER BY id"))}getUserPrompt(e,n,r){let s=this.resolvePromptSessionDbId(e,r);if(s!==null){let a=this.db.prepare(`
        SELECT prompt_text
        FROM user_prompts
        WHERE session_db_id = ? AND prompt_number = ?
        LIMIT 1
      `).get(s,n);return a?a.prompt_text:this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number = ?").get(s,n)?"":null}let i=this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE content_session_id = ? AND prompt_number = ?
      LIMIT 1
    `).get(e,n);return i?i.prompt_text:null}dedupConfig(){let e=Pe.loadFromFile(Nt),n=(s,o)=>{let i=Number(e[s]);return Number.isFinite(i)?i:o},r=(s,o)=>Math.trunc(n(s,o));return{enabled:e.CLAUDE_MEM_DEDUP_ENABLED==="true",cosineThreshold:n("CLAUDE_MEM_DEDUP_COSINE_THRESHOLD",.8),idfVetoDf:r("CLAUDE_MEM_DEDUP_IDF_VETO_DF",10),minSharedTokens:r("CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS",2),maxScan:r("CLAUDE_MEM_DEDUP_MAX_SCAN",2e3),maxBackfillRows:r("CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS",5e4),minProjectDocs:r("CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS",10)}}listDedupCandidates(e,n=100,r){let s="SELECT c.id, c.project, c.method, c.score, c.status, c.created_at_epoch, c.observation_id, o1.title AS observation_title, c.duplicate_of_id, o2.title AS duplicate_of_title FROM observation_dedup_candidates c JOIN observations o1 ON o1.id = c.observation_id JOIN observations o2 ON o2.id = c.duplicate_of_id ",o="(? IS NULL OR c.status = ?) ",i="ORDER BY c.score DESC, c.id DESC LIMIT ?",a=r??null,c=Number.isFinite(n)?Math.max(1,Math.trunc(n)):100;return e?this.db.prepare(`${s}WHERE c.project = ? AND ${o}${i}`).all(e,a,a,c):this.db.prepare(`${s}WHERE ${o}${i}`).all(a,a,c)}resolveDedupCandidate(e,n){return this.db.prepare("UPDATE observation_dedup_candidates SET status = ? WHERE id = ?").run(n,e).changes>0}isDedupEnabled(){return this.dedupConfig().enabled}runDedupScan(){return eo(this.db,this.dedupConfig())}maintainDedupOnInsert(e,n,r,s){Ys(this.db,e,r),Zs(this.db,e,s.minProjectDocs)&&to(this.db,e,n,r,s)}storeObservation(e,n,r,s,o=0,i,a,c={}){if(!En(r.title))throw new Error("storeObservation requires a non-empty title");let _=this.storeObservations(e,n,[r],null,s,o,i,a,c),d=_.observationIds[0];return{id:d,createdAtEpoch:_.createdAtEpoch,mergedIntoExisting:_.mergedIntoExisting[0]??!1,inserted:_.insertedObservationIds.includes(d)}}storeSummary(e,n,r,s,o=0,i){let a=i??Date.now(),c=new Date(a).toISOString(),d=this.db.prepare(`
      INSERT INTO session_summaries
      (memory_session_id, project, request, investigated, learned, completed,
       next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e,n,r.request,r.investigated,r.learned,r.completed,r.next_steps,JSON.stringify(r.files_read??[]),JSON.stringify(r.files_edited??[]),r.notes,s||null,o,c,a),E=Number(d.lastInsertRowid);return this.notifySearchDocumentSaved("summary",E),Ne({projects:[n]},"storeSummary"),{id:E,createdAtEpoch:a}}storeObservations(e,n,r,s,o,i=0,a,c,_={}){let d=a??Date.now(),E=new Date(d).toISOString(),l=br(d),m=new Date(d),A=this.dedupConfig(),S=C(this.cachedStatement("SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1").get(e)?.platform_source),M=this.db.transaction(()=>{let I=[],y=[],h=[],T=this.cachedStatement(`
        INSERT INTO observations
        (memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
         files_read, files_modified, prompt_number, discovery_tokens, agent_type, agent_id, content_hash, created_at, created_at_epoch,
         generated_by_model, metadata, title_norm_key, reinforcement_dates, last_reinforced, branch, commit_sha)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(memory_session_id, content_hash) DO NOTHING
        RETURNING id
      `),k=this.cachedStatement("SELECT id, project, type, subtitle, facts, concepts, agent_id, agent_type FROM observations WHERE memory_session_id = ? AND content_hash = ?"),b=this.cachedStatement(`SELECT id, project, agent_id, agent_type, content_hash FROM observations
          WHERE memory_session_id = ?1 AND content_hash = ?2
         UNION ALL
         SELECT id, project, agent_id, agent_type, content_hash FROM observations
          WHERE memory_session_id = ?1 AND content_hash BETWEEN ?3 AND ?4`),u=ee(n),f=(R,J)=>{J&&this.cachedStatement("UPDATE observations SET branch = NULL, commit_sha = NULL WHERE id = ? AND commit_sha IS NOT NULL AND commit_sha <> ?").run(R,J)};for(let R of r){if(!En(R.title)){p.debug("DB","Skipping observation with empty title");continue}let J=Me(R.agent_id,R.agent_type),Re=$=>ee($.project)===u&&Me($.agent_id,$.agent_type)===J,ce=_.sourceEventKey?"event-"+(0,Ue.createHash)("sha256").update(JSON.stringify([e,_.sourceEventKey,R.title,R.narrative])).digest("hex"):Rr(e,R.title,R.narrative);if(ce.startsWith("tuple-")){let $=ln(e,R.title,R.narrative),Y=Ze($,R),ht=this.cachedStatement(`SELECT id, project, type, subtitle, facts, concepts, agent_id, agent_type FROM observations
            WHERE memory_session_id = ? AND content_hash IN (?, ?)
              AND title IS ? AND COALESCE(narrative, '') = ?
            ORDER BY content_hash = ? DESC`).all(e,$,Y,R.title,R.narrative??"",Y).find(qn=>Re(qn)&&Ze($,qn)===Y);if(ht){f(ht.id,R.commit_sha),ke(this.db,ht.id,m),I.push(ht.id),y.push(!1);continue}}let Le=Ze(ce,R),K=$=>Re($)&&Ze(ce,$)===Le,q=ce,Q=`${J?"subagent":"main"}-${Le}`,pe=b.all(e,Le,Q,`${Q}:~`),me=pe.find(Re);if(me){f(me.id,R.commit_sha),ke(this.db,me.id,m),I.push(me.id),y.push(!1);continue}let _e=Le;if(pe.length){let $=new Set(pe.map(Y=>Y.content_hash));_e=Q;for(let Y=1;Y<=pe.length&&$.has(_e);Y++)_e=`${Q}:${Y}`}let Te=He(n,S,R.title,J);if(A.enabled){let $=k.get(e,q);if($&&!K($)&&(q=_e,$=null),$){f($.id,R.commit_sha),ke(this.db,$.id,m),I.push($.id),y.push(!1);continue}let Y=_.skipTitleDedup?null:Ks(this.db,n,Te,R.title,Xs(n,S,R.title,J));if(Y){this.cachedStatement("UPDATE observations SET occurrence_count = occurrence_count + 1 WHERE id = ?").run(Y.id),f(Y.id,R.commit_sha),ke(this.db,Y.id,m),I.push(Y.id),y.push(!0);continue}}let Se=()=>T.all(e,n,R.type,R.title,R.subtitle,JSON.stringify(R.facts),R.narrative,JSON.stringify(R.concepts),JSON.stringify(R.files_read),JSON.stringify(R.files_modified),o||null,i,R.agent_type??null,R.agent_id??null,q,E,d,c||null,R.metadata??null,Te,l.dates,l.lastReinforced,R.branch??null,R.commit_sha??null)[0]??null,se=Se(),ge=se?null:k.get(e,q);if(ge&&q===ce&&!K(ge)&&(q=_e,se=Se(),ge=se?null:k.get(e,q)),se){A.enabled&&this.maintainDedupOnInsert(n,se.id,R.title,A),this.indexObservationFiles(se.id,R.files_read,R.files_modified),I.push(se.id),y.push(!1),h.push(se.id);continue}if(!ge)throw new Error(`storeObservations: ON CONFLICT without existing row for content_hash=${q}`);f(ge.id,R.commit_sha),ke(this.db,ge.id,m),I.push(ge.id),y.push(!1)}if(h.length>1){let R=this.cachedStatement("UPDATE observations SET discovery_tokens = ? WHERE id = ?"),J=Yn(i,h.length);h.forEach((Re,ce)=>R.run(J[ce],Re))}let D=null,P=!1;if(s){let R=zo(r),J=new Set(s.files_read??R.files_read),Re=new Set(s.files_edited??R.files_edited);if(_.includeTurnFiles&&o!==void 0&&o>0){let q=this.cachedStatement(`
            SELECT o.files_read, o.files_modified, o.metadata
            FROM observations o INDEXED BY idx_observations_sdk_session
            WHERE o.memory_session_id = ? AND o.prompt_number = ? AND o.project = ?
              AND o.origin_device_id IS NULL AND ${Gs("o")}
              AND (o.branch IS NULL OR ? IS NULL OR o.branch = ? OR o.commit_sha = ?)
            ORDER BY o.id`),{branch:Q=null,commitSha:pe=null}=_.summaryGitHead??{},me=ue(q,e,o,n,Q,Q,pe);for(let _e of me){let Te=_e;if(!It(Te.metadata).hasToolError){for(let Se of et(Te.files_read))J.add(Se);for(let Se of et(Te.files_modified))Re.add(Se)}}}let ce=[...J],Le=[...Re],K=o?this.cachedStatement(`SELECT id, request, investigated, learned, completed, next_steps,
                      files_read, files_edited, notes, discovery_tokens, sync_rev
               FROM session_summaries
               WHERE memory_session_id = ? AND prompt_number = ? AND origin_device_id IS NULL
               ORDER BY id DESC LIMIT 1`).get(e,o):void 0;if(K){let q=s.request&&s.request.trim()?s.request:K.request??"",Q=s.investigated&&s.investigated.trim()?s.investigated:K.investigated??"",pe=s.learned&&s.learned.trim()?s.learned:K.learned??"",me=s.completed&&s.completed.trim()?s.completed:K.completed??"",_e=s.next_steps??"",Te=s.notes&&s.notes.trim()?s.notes:K.notes,Se=[...new Set([...un(K.files_read),...ce])],se=[...new Set([...un(K.files_edited),...Le])],ge=Math.max(K.discovery_tokens??0,i),$=Ft(K.sync_rev||"0");this.cachedStatement(`
            UPDATE session_summaries SET
              request = ?, investigated = ?, learned = ?, completed = ?, next_steps = ?,
              files_read = ?, files_edited = ?, notes = ?, discovery_tokens = ?,
              created_at = ?, created_at_epoch = ?,
              sync_rev = ?, synced_at = NULL,
              branch = CASE WHEN ? IS NOT NULL THEN ? ELSE branch END,
              commit_sha = COALESCE(?, commit_sha)
            WHERE id = ?
          `).run(q,Q,pe,me,_e,JSON.stringify(Se),JSON.stringify(se),Te,ge,E,d,$,_.summaryGitHead?.commitSha??null,_.summaryGitHead?.commitSha?_.summaryGitHead.branch:null,_.summaryGitHead?.commitSha??null,K.id),s.request=q,s.investigated=Q,s.learned=pe,s.completed=me,s.next_steps=_e,s.notes=Te,s.files_read=Se,s.files_edited=se,D=K.id,P=!0}else{let Q=this.cachedStatement(`
            INSERT INTO session_summaries
            (memory_session_id, project, request, investigated, learned, completed,
             next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch,
             branch, commit_sha)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(e,n,s.request,s.investigated,s.learned,s.completed,s.next_steps,JSON.stringify(ce),JSON.stringify(Le),s.notes,o||null,i,E,d,_.summaryGitHead?.commitSha?_.summaryGitHead.branch:null,_.summaryGitHead?.commitSha??null);D=Number(Q.lastInsertRowid)}}return _.committedToolUses?.toolUseIds.length&&this.markCommittedToolUses(_.committedToolUses),{observationIds:I,mergedIntoExisting:y,insertedObservationIds:h,summaryId:D,createdAtEpoch:d,summaryUpdated:P}}).immediate();return this.notifySearchDocumentsSaved(M.observationIds,M.summaryId),Ne({projects:[n]},"storeObservations",M.summaryUpdated?"removal":"additive"),M}notifySearchDocumentsSaved(e,n=null){for(let r of e)this.notifySearchDocumentSaved("observation",r);n!==null&&this.notifySearchDocumentSaved("summary",n)}notifySearchDocumentSaved(e,n){if(!this.db.inTransaction)try{this.onSearchDocumentSaved?.(e,n)}catch(r){p.warn("SEARCH","Could not notify the search index of a committed document",{kind:e,id:n},r instanceof Error?r:void 0)}}updateDiscoveryTokens(e,n,r){if(e.length===0&&n===null)return;let s=new Set;this.db.transaction(()=>{let o=this.cachedStatement(`UPDATE observations SET discovery_tokens = ?,
        synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END
        WHERE id = ? AND discovery_tokens IS NOT ? RETURNING project, merged_into_project`),i=this.cachedStatement("SELECT 1 FROM observations WHERE id = ?"),a=[...new Set(e)].filter(_=>i.get(_)!=null),c=Yn(r,a.length);for(let[_,d]of a.entries()){let E=c[_],l=o.all(E,E,d,E);for(let m of l)for(let A of Xn(m))s.add(A)}n!==null&&this.cachedStatement(`UPDATE session_summaries SET discovery_tokens = MAX(COALESCE(discovery_tokens, 0), ?),
          synced_at = CASE WHEN COALESCE(discovery_tokens, 0) < ? THEN NULL ELSE synced_at END WHERE id = ?`).run(r,r,n)})(),s.size>0&&Ne({projects:[...s]},"updateDiscoveryTokens")}getSessionSummariesByIds(e,n={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s}=n,o=jn(n.limit),i=r==="relevance",a=r==="date_asc"?"ASC":"DESC",c=i?"":`ORDER BY ${v("ss.created_at_epoch")} ${a}, ss.id ${a}`,_=o&&!i?"LIMIT ?":"",d=[JSON.stringify(e)],E=[],l=Je("ss",{...n,defaultExclusion:n.viewerSearch===!0},{includeMerged:!0});l&&(E.push(l.sql),d.push(...l.params));let m=ft("ss.commit_sha",n.branchScope);m&&(E.push(m.sql),d.push(...m.params)),s&&(E.push(`COALESCE(NULLIF(s.platform_source, ''), '${O}') = ?`),d.push(C(s)));let A=E.length>0?`AND ${E.join(" AND ")}`:"";_&&d.push(o);let g=this.db.prepare(`
      SELECT ss.*
      FROM ${L_(n.viewerSearch)}
      WHERE ss.id IN (SELECT value FROM json_each(?)) ${A}
      ${c}
      ${_}
    `).all(...d);if(!i)return g;let M=new Map(g.map(y=>[y.id,y])),I=e.map(y=>M.get(y)).filter(y=>!!y);return o?I.slice(0,o):I}getUserPromptsByIds(e,n={}){if(e.length===0)return[];let{orderBy:r="date_desc",platformSource:s}=n,o=jn(n.limit),i=r==="relevance",a=r==="date_asc"?"ASC":"DESC",c=i?"":`ORDER BY ${v("up.created_at_epoch")} ${a}, up.id ${a}`,_=o&&!i?"LIMIT ?":"",d=[JSON.stringify(e)],E=[];n.viewerSearch&&E.push(Qe);let l=Je("s",{...n,defaultExclusion:n.viewerSearch===!0},{includeMerged:!1});l&&(E.push(l.sql),d.push(...l.params)),s&&(E.push(`COALESCE(NULLIF(s.platform_source, ''), '${O}') = ?`),d.push(C(s)));let m=E.length>0?`AND ${E.join(" AND ")}`:"";_&&d.push(o);let S=this.db.prepare(`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${O}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id IN (SELECT value FROM json_each(?)) ${m}
      ${c}
      ${_}
    `).all(...d);if(!i)return S;let g=new Map(S.map(I=>[I.id,I])),M=e.map(I=>g.get(I)).filter(I=>!!I);return o?M.slice(0,o):M}getTimelineAroundTimestamp(e,n=10,r=10,s,o,i,a){return this.getTimelineAroundObservation(null,e,n,r,s,o,i,a)}getTimelineAroundObservation(e,n,r=10,s=10,o,i,a,c){let _=i?C(i):void 0,d=he({project:o,projects:a}),E=(T,k,b=!1,u=!1)=>{let f=[],D=[],P=u?ft(`${T}.commit_sha`,c):null;if(P&&(f.push(P.sql),D.push(...P.params)),d.length>0){let R=ae(T,d,{includeMerged:b});f.push(R.sql),D.push(...R.params)}return _&&(f.push(`COALESCE(NULLIF(${k}.platform_source, ''), '${O}') = ?`),D.push(_)),{clause:f.length>0?`AND ${f.join(" AND ")}`:"",params:D}},l=E("o","src",!0,!0),m=E("ss","src",!0,!0),A=E("s","s"),S=e===null?n:W(n),g;if(e!==null){let T=v("o.created_at_epoch"),k=f=>f.length?W(f[f.length-1].created_at_epoch):S,b=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE ${T} <= ?1 AND (${T} < ?1 OR o.id <= ?2)
          ${l.clause}
        ORDER BY ${T} DESC
        LIMIT ?
      `,u=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE ${T} >= ?1 AND (${T} > ?1 OR o.id >= ?2)
          ${l.clause}
        ORDER BY ${T} ASC
        LIMIT ?
      `;try{let f=this.db.prepare(b).all(S,e,...l.params,r+1),D=this.db.prepare(u).all(S,e,...l.params,s+1);if(f.length===0&&D.length===0)return{observations:[],sessions:[],prompts:[]};g={start:k(f),end:k(D)}}catch(f){return f instanceof Error?p.error("DB","Error getting boundary observations",{project:o},f):p.error("DB","Error getting boundary observations with non-Error",{},new Error(String(f))),{observations:[],sessions:[],prompts:[]}}}let M=(T,k,b,u,f)=>{let D=v(`${b}.created_at_epoch`);return this.db.prepare(`
        SELECT ${T} FROM ${k}
        WHERE ${b}.id IN (
          SELECT id FROM (
            SELECT ${b}.id FROM ${k}
            WHERE ${D} < ? ${f?`AND ${D} >= ?`:""} ${u.clause}
            ORDER BY ${D} DESC, ${b}.id DESC LIMIT ?
          )
          UNION ALL
          SELECT ${b}.id FROM ${k}
          WHERE ${D} = ? ${u.clause}
          UNION ALL
          SELECT id FROM (
            SELECT ${b}.id FROM ${k}
            WHERE ${D} > ? ${f?`AND ${D} <= ?`:""} ${u.clause}
            ORDER BY ${D} ASC, ${b}.id ASC LIMIT ?
          )
        )
        ORDER BY ${D} ASC, ${b}.id ASC
      `).all(S,...f?[f.start]:[],...u.params,r,S,...u.params,S,...f?[f.end]:[],...u.params,s)},I=M("ss.*","session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id","ss",m),y=M(`up.*, s.project, s.memory_session_id, COALESCE(NULLIF(s.platform_source, ''), '${O}') as platform_source`,"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id","up",A);if(g)for(let T of[I,y])T.length&&(g.start=Math.min(g.start,W(T[0].created_at_epoch)),g.end=Math.max(g.end,W(T[T.length-1].created_at_epoch)));return{observations:M("o.*","observations o LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id","o",l,g),sessions:I.map(T=>({id:T.id,memory_session_id:T.memory_session_id,project:T.project,request:T.request,investigated:T.investigated,learned:T.learned,completed:T.completed,next_steps:T.next_steps,notes:T.notes,branch:T.branch??null,created_at:T.created_at,created_at_epoch:T.created_at_epoch})),prompts:y.map(T=>({id:T.id,content_session_id:T.content_session_id,prompt_number:T.prompt_number,prompt_text:T.prompt_text,project:T.project,platform_source:T.platform_source,created_at:T.created_at,created_at_epoch:T.created_at_epoch}))}}getOrCreateManualSession(e,n=O){return this.db.transaction(()=>{let r=C(n),s=`manual-${e}-${r}`,o=`manual-content-${e}-${r}`,i=this.db.prepare(`
        SELECT memory_session_id FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?
      `).get(r,o);if(i)return i.memory_session_id;let a=this.db.prepare("SELECT memory_session_id, project, platform_source FROM sdk_sessions WHERE memory_session_id = ?").get(s);if(a?.project===e&&C(a.platform_source)===r)return a.memory_session_id;let _=this.db.prepare("SELECT 1 FROM deleted_memory_sessions WHERE memory_session_id = ?").get(s)||a?`${s}-${(0,Ue.randomUUID)()}`:s,d=this.getSessionDeletedAtEpochMs(r,o),E=new Date(Math.max(Date.now(),(d??-1)+1));return this.db.prepare(`
        INSERT INTO sdk_sessions (memory_session_id, content_session_id, project, platform_source, started_at, started_at_epoch, status)
        VALUES (?, ?, ?, ?, ?, ?, 'active')
      `).run(_,o,e,r,E.toISOString(),E.getTime()),p.info("SESSION","Created manual session",{memorySessionId:_,project:e,platformSource:r}),_}).immediate()}finalizeCachedStatements(){for(let e of this.statementCache.values())e.finalize();this.statementCache.clear()}close(){this.finalizeCachedStatements();try{this.db.close(!0)}catch(e){p.warn("DB","Strict close refused (statements outstanding on this Bun); falling back to lazy close",{},e),this.db.close(!1)}}cachedStatement(e){let n=this.statementCache.get(e);return n||(n=this.db.prepare(e),this.statementCache.set(e,n)),n}importSdkSession(e){let n=C(e.platform_source),r=this.db.prepare(`SELECT id FROM sdk_sessions
       WHERE platform_source = ? AND content_session_id = ?`).get(n,e.content_session_id);if(r)return{imported:!1,id:r.id};let s=e.custom_title??null;if(s!==null&&typeof s!="string")throw new TypeError("Imported custom_title must be a string or null");let o=this.db.prepare(`
      INSERT INTO sdk_sessions (
        content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title,
        started_at, started_at_epoch, completed_at, completed_at_epoch, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);return this.db.transaction(()=>({imported:!0,id:o.run(e.content_session_id,e.memory_session_id,e.project,n,e.user_prompt,s,e.started_at,e.started_at_epoch,e.completed_at,e.completed_at_epoch,e.status).lastInsertRowid}))()}importSessionSummary(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return p.warn("DB","Skipping imported session summary without memory_session_id",{project:typeof e?.project=="string"?e.project:null}),{imported:!1,id:0};let n=this.db.prepare(`SELECT id FROM session_summaries WHERE memory_session_id = ?
        AND request IS ? AND investigated IS ? AND learned IS ? AND completed IS ?
        AND next_steps IS ? AND files_read IS ? AND files_edited IS ? AND notes IS ?
        AND prompt_number IS ? AND created_at_epoch = ?`).get(e.memory_session_id,w(e.request),w(e.investigated),w(e.learned),w(e.completed),w(e.next_steps),w(e.files_read),w(e.files_edited),w(e.notes),e.prompt_number??null,e.created_at_epoch);if(n)return{imported:!1,id:n.id};let r=wn(e.branch,e.commit_sha),o=this.db.prepare(`
      INSERT INTO session_summaries (
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes,
        prompt_number, discovery_tokens, created_at, created_at_epoch, merged_into_project,
        branch, commit_sha
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.memory_session_id,e.project,w(e.request),w(e.investigated),w(e.learned),w(e.completed),w(e.next_steps),w(e.files_read),w(e.files_edited),w(e.notes),e.prompt_number,e.discovery_tokens||0,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null,r?.branch??null,r?.commitSha??null),i=Number(o.lastInsertRowid);return this.notifySearchDocumentSaved("summary",i),Ne({projects:Xn(e)},"importSessionSummary"),{imported:!0,id:i}}importObservation(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return p.warn("DB","Skipping imported observation without memory_session_id",{title:typeof e?.title=="string"?e.title:null,type:typeof e?.type=="string"?e.type:null}),{imported:!1,id:0};let n=this.db.prepare(`
      SELECT id FROM observations
      WHERE memory_session_id = ? AND text IS ? AND type = ?
        AND title IS ? AND subtitle IS ? AND facts IS ? AND narrative IS ?
        AND concepts IS ? AND files_read IS ? AND files_modified IS ?
        AND prompt_number IS ? AND agent_type IS ?
        AND agent_id IS ? AND created_at_epoch = ?
    `).get(e.memory_session_id,w(e.text),e.type,w(e.title),w(e.subtitle),w(e.facts),w(e.narrative),w(e.concepts),w(e.files_read),w(e.files_modified),e.prompt_number??null,e.agent_type??null,e.agent_id??null,e.created_at_epoch);if(n)return{imported:!1,id:n.id};for(let a of["metadata","generated_by_model","reinforcement_dates","last_reinforced"])if(e[a]!=null&&typeof e[a]!="string")throw new TypeError(`Imported ${a} must be a string or null`);let r=e.occurrence_count??1;if(!Number.isSafeInteger(r)||r<1)throw new TypeError("Imported occurrence_count must be a positive safe integer");let s=wn(e.branch,e.commit_sha),o=this.db.prepare(`
      INSERT INTO observations (
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, agent_type, agent_id,
        created_at, created_at_epoch, merged_into_project,
        metadata, generated_by_model, occurrence_count, reinforcement_dates, last_reinforced,
        branch, commit_sha
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),i=this.db.transaction(()=>{let c=o.run(e.memory_session_id,e.project,w(e.text),e.type,w(e.title),w(e.subtitle),w(e.facts),w(e.narrative),w(e.concepts),w(e.files_read),w(e.files_modified),e.prompt_number,e.discovery_tokens||0,e.agent_type??null,e.agent_id??null,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null,e.metadata??null,e.generated_by_model??null,r,e.reinforcement_dates??null,e.last_reinforced??null,s?.branch??null,s?.commitSha??null).lastInsertRowid;Nr(this.db,c,e.files_read,e.files_modified);let _=this.db.prepare(`SELECT o.title, o.agent_id, o.agent_type, s.platform_source
        FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.id = ?`).get(c);this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?").run(He(e.project,_.platform_source,_.title,Me(_.agent_id,_.agent_type)),c);let d=this.dedupConfig();return d.enabled&&this.maintainDedupOnInsert(e.project,c,_.title,d),c})();return this.notifySearchDocumentSaved("observation",i),Ne({projects:Xn(e)},"importObservation"),{imported:!0,id:i}}rebuildObservationsFTSIndex(){this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='observations_fts'").all().length>0&&this.db.run("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')")}importUserPrompt(e){let n=null,r=e.platform_source?C(e.platform_source):void 0;if(typeof e.session_db_id=="number"){let d=this.db.prepare(`
        SELECT id, content_session_id, COALESCE(NULLIF(platform_source, ''), '${O}') as platform_source
        FROM sdk_sessions
        WHERE id = ?
        LIMIT 1
      `).get(e.session_db_id);d&&d.content_session_id===e.content_session_id&&(!r||C(d.platform_source)===r)&&(n=d.id)}if(n??=this.resolvePromptSessionDbId(e.content_session_id,void 0,r),n===null)throw new Error("No matching session for this prompt. Import its parent session first.");let s=e.native_prompt_id??null,i=(s===null?void 0:this.db.prepare(`
      SELECT id FROM user_prompts WHERE session_db_id = ? AND native_prompt_id = ?
    `).get(n,s))??this.db.prepare(`
      SELECT id FROM user_prompts
      WHERE session_db_id = ? AND prompt_number = ? AND prompt_text IS ? AND created_at_epoch = ?
        ${s===null?"":"AND native_prompt_id IS NULL"}
    `).get(n,e.prompt_number,w(e.prompt_text),e.created_at_epoch);if(i)return{imported:!1,id:i.id};let c=this.db.prepare(`
      INSERT INTO user_prompts (
        session_db_id, content_session_id, prompt_number, prompt_text,
        created_at, created_at_epoch, native_prompt_id, native_prompt_hash, submitted_by_agent_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(n,e.content_session_id,e.prompt_number,w(e.prompt_text),e.created_at,e.created_at_epoch,e.native_prompt_id??null,e.native_prompt_hash??null,e.submitted_by_agent_id??null),_=Number(c.lastInsertRowid);return this.promptCommitted("importUserPrompt",n,_),{imported:!0,id:_}}};0&&(module.exports={SYNC_ACCOUNT_EXCLUSIONS_DDL,SessionStore,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS,rollupObservationFileLists,splitTurnDiscoveryTokens});
//# sourceMappingURL=SessionStore.js.map
