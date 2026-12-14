var __CM_FILENAME__ = typeof __filename !== "undefined" ? __filename : require("node:path").resolve(process.argv[1] || "");
var __CM_DIRNAME__ = typeof __dirname !== "undefined" ? __dirname : require("node:path").dirname(__CM_FILENAME__);
var __IMPORT_META_URL__ = require("node:url").pathToFileURL(__CM_FILENAME__).href;
"use strict";var Vr=Object.defineProperty;var uc=Object.getOwnPropertyDescriptor;var lc=Object.getOwnPropertyNames;var Ec=Object.prototype.hasOwnProperty;var pc=(t,e)=>{for(var r in e)Vr(t,r,{get:e[r],enumerable:!0})},mc=(t,e,r,s)=>{if(e&&typeof e=="object"||typeof e=="function")for(let n of lc(e))!Ec.call(t,n)&&n!==r&&Vr(t,n,{get:()=>e[n],enumerable:!(s=uc(e,n))||s.enumerable});return t};var fc=t=>mc(Vr({},"__esModule",{value:!0}),t);var Ku={};pc(Ku,{SessionStore:()=>ln,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS:()=>cc,rollupObservationFileLists:()=>dc,splitTurnDiscoveryTokens:()=>un});module.exports=fc(Ku);var Ai=require("node:crypto");var us=require("crypto");var Y=require("fs"),ar=require("path");var P=require("path"),Nn=require("os"),ir=require("fs"),On=require("url");var hn=require("fs"),Rn=require("os"),Qr=require("path");var U=require("fs"),pn=require("crypto"),V=require("path");var Tc=null;function gc(t){return(Tc??process.stderr.write.bind(process.stderr))(t)}function ze(t){gc(t)}var Yu=Promise.resolve();var Yr=process.platform==="win32";function At(t){return t.replace(/^\uFEFF/,"")}function Jr(t){return JSON.parse(At(t))}function Nt(t){return Jr((0,U.readFileSync)(t,"utf-8"))}function Sc(t){(0,U.existsSync)(t)||(0,U.mkdirSync)(t,{recursive:!0})}function mn(t){try{return(0,U.realpathSync)(t)}catch(e){if(e.code!=="ENOENT")throw e;let r=(0,V.dirname)(t);return r===t?t:(0,V.join)(mn(r),(0,V.basename)(t))}}function hc(t){let e=t,r=new Set;try{for(;(0,U.lstatSync)(e).isSymbolicLink();){let s=(0,V.resolve)(e);if(r.has(s))throw Object.assign(new Error(`Symlink loop at ${e}`),{code:"ELOOP"});r.add(s);try{return(0,U.realpathSync)(e)}catch(n){if(n.code!=="ENOENT")throw n;let o=n instanceof Error?n:new Error(String(n));ze(`claude-mem: realpathSync failed for ${e}, resolving symlink manually: ${o.message}
`);let i=(0,U.readlinkSync)(e);e=(0,V.resolve)(mn((0,V.dirname)((0,V.resolve)(e))),i)}}}catch(s){if(s.code!=="ENOENT")throw s}return e}var Rc=new Set(["EPERM","EBUSY","EACCES"]),En=[10,20,40,80,160,320];function Ac(t){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,t)}function Nc(t,e,r=U.renameSync,s=Yr){if(!s)return r(t,e);for(let n=0;;n++)try{r(t,e);return}catch(o){let i=o.code??"";if(n>=En.length||!Rc.has(i))throw o;Ac(En[n])}}function Oc(t,e,r={}){let s=hc(t);Sc((0,V.dirname)(s));let n=(0,V.dirname)(s),o=(0,V.basename)(s),i=(0,V.join)(n,`.${o}.${process.pid}.${(0,pn.randomBytes)(6).toString("hex")}.tmp`),a=r.mode;if(a===void 0)try{a=(0,U.statSync)(s).mode&511}catch{}let c;try{c=a!==void 0?(0,U.openSync)(i,"wx",a):(0,U.openSync)(i,"wx"),a!==void 0&&!Yr&&(0,U.fchmodSync)(c,a);let d=0;for(;d<e.length;){let _=(0,U.writeSync)(c,e,d,e.length-d);if(_===0)throw new Error(`writeSync stalled at ${d}/${e.length} bytes`);d+=_}if((0,U.fsyncSync)(c),(0,U.closeSync)(c),c=void 0,Nc(i,s),!Yr){let _;try{_=(0,U.openSync)(n,"r"),(0,U.fsyncSync)(_)}catch(u){let E=u instanceof Error?u:new Error(String(u));ze(`claude-mem: directory fsync failed for ${n}: ${E.message}
`)}finally{if(_!==void 0)try{(0,U.closeSync)(_)}catch{}}}}catch(d){if(c!==void 0)try{(0,U.closeSync)(c)}catch{}try{(0,U.unlinkSync)(i)}catch{}throw d}}function Z(t,e,r={}){Oc(t,Buffer.from(JSON.stringify(e,null,2)+`
`,"utf-8"),r)}var fn=require("os"),Tn=require("path");function z(t,e=process.platform,r=(0,fn.homedir)()){return typeof t!="string"||t.length===0?t:t==="~"?r:t.startsWith("~/")||e==="win32"&&t.startsWith("~\\")?(0,Tn.join)(r,t.slice(2)):t}var gn=t=>t!==null&&typeof t=="object"&&!Array.isArray(t);function zr(t){let e=t.env;return gn(e)&&Object.keys(e).some(r=>r.startsWith("CLAUDE_MEM_"))?"nested":"flat"}function Fe(t){return zr(t)==="nested"?t.env:t}function Sn(t){return zr(t)!=="nested"?t:Object.fromEntries(Object.entries(t).filter(([e])=>!e.startsWith("CLAUDE_MEM_")))}function Zr(){if(process.env.CLAUDE_MEM_DATA_DIR)return z(process.env.CLAUDE_MEM_DATA_DIR);let t=(0,Qr.join)((0,Rn.homedir)(),".claude-mem"),e=(0,Qr.join)(t,"settings.json");try{if((0,hn.existsSync)(e)){let r=Nt(e);if(r===null||typeof r!="object"||Array.isArray(r))return t;let s=Fe(r);if(typeof s.CLAUDE_MEM_DATA_DIR=="string"&&s.CLAUDE_MEM_DATA_DIR)return z(s.CLAUDE_MEM_DATA_DIR)}}catch{}return t}function Ic(){return typeof __CM_DIRNAME__<"u"?__CM_DIRNAME__:(0,P.dirname)((0,On.fileURLToPath)(__IMPORT_META_URL__))}var ul=Ic(),$=Zr(),bc=(0,P.join)((0,Nn.homedir)(),".claude"),In=process.env.CLAUDE_CONFIG_DIR||bc,ll=(0,P.join)(In,"plugins","marketplaces","thedotmack"),Lc=(0,P.join)($,"logs"),Ot=(0,P.join)($,"settings.json"),bn="claude-mem.db";var es=(0,P.join)($,bn),yc=(0,P.join)($,"observer-sessions"),Ae=(0,P.basename)(yc);var An=448;function It(t){if((0,ir.mkdirSync)(t,{recursive:!0,mode:An}),process.platform!=="win32")try{(0,ir.chmodSync)(t,An)}catch{}}var ts={dataDir:()=>$,workerPid:()=>(0,P.join)($,"worker.pid"),workerHeartbeat:()=>(0,P.join)($,"worker-heartbeat.json"),serverPid:()=>(0,P.join)($,".server-beta.pid"),serverPort:()=>(0,P.join)($,".server-beta.port"),serverRuntime:()=>(0,P.join)($,".server-beta.runtime.json"),settings:()=>(0,P.join)($,"settings.json"),database:()=>(0,P.join)($,bn),backups:()=>(0,P.join)($,"backups","auto"),pendingRestore:()=>(0,P.join)($,"backups","restore-pending.json"),lastRestore:()=>(0,P.join)($,"backups","last-restore.json"),combinedCerts:()=>(0,P.join)($,"combined_certs.pem"),transcriptsConfig:()=>(0,P.join)($,"transcript-watch.json"),transcriptsState:()=>(0,P.join)($,"transcript-watch-state.json"),corpora:()=>(0,P.join)($,"corpora"),supervisorRegistry:()=>(0,P.join)($,"supervisor.json"),envFile:()=>(0,P.join)($,".env"),logsDir:()=>Lc};var ns=(o=>(o[o.DEBUG=0]="DEBUG",o[o.INFO=1]="INFO",o[o.WARN=2]="WARN",o[o.ERROR=3]="ERROR",o[o.SILENT=4]="SILENT",o))(ns||{});function Cc(t){let e=(t||"INFO").toString().toUpperCase(),r=ns[e];return typeof r=="number"?r:1}var rs=null;function me(t){return t.replace(/\r/g,"\\r").replace(/\n/g,"\\n")}function Dc(t){return"  "+t.replace(/\r/g,"\\r").replace(/\n(?![ \t]+at )/g,"\\n")}var ss=class{level=null;useColor;logFilePath=null;logFileInitialized=!1;logFileDate=null;logFd=null;constructor(){this.useColor=process.stdout.isTTY??!1}ensureLogFileInitialized(){let e=new Date().toISOString().split("T")[0];if(this.logFileInitialized&&this.logFileDate===e)return;let r=this.logFileDate!==e;this.closeLogFd(),this.logFileInitialized=!1,this.logFileDate=e;try{let s=ts.logsDir();(0,Y.existsSync)(s)||It(s),this.logFilePath=(0,ar.join)(s,`claude-mem-${e}.log`),this.logFileInitialized=!0}catch(s){r&&console.error("[LOGGER] Failed to initialize log file:",s instanceof Error?s.message:String(s)),this.logFilePath=null}}closeLogFd(){if(this.logFd!==null){try{(0,Y.closeSync)(this.logFd)}catch{}this.logFd=null}}appendLine(e,r){if(this.logFd!==null){let s=!1;try{let n=(0,Y.fstatSync)(this.logFd),o=(0,Y.statSync)(e);s=n.ino===o.ino&&n.dev===o.dev}catch{}s||this.closeLogFd()}this.logFd===null&&((0,Y.mkdirSync)((0,ar.dirname)(e),{recursive:!0}),this.logFd=(0,Y.openSync)(e,"a"));try{let s=Buffer.from(r,"utf8");for(;s.length>0;){let n=(0,Y.writeSync)(this.logFd,s);if(n<=0)throw new Error("log write accepted 0 bytes");s=s.subarray(n)}}catch(s){throw this.closeLogFd(),s}}getLevel(){if(this.level===null)try{let e=ts.settings();if((0,Y.existsSync)(e)){let r=Fe(Nt(e));this.level=Cc(r.CLAUDE_MEM_LOG_LEVEL)}else this.level=1}catch(e){console.error("[LOGGER] Failed to load log level from settings:",e instanceof Error?e.message:String(e)),this.level=1}return this.level}safeStringify(e,r,s=6){let n=new WeakSet,o=(i,a)=>{if(typeof i=="bigint")return`${i}n`;if(i===null||typeof i!="object")return i;let c=i.toJSON,d=typeof c=="function"?c.call(i):i;if(typeof d=="bigint")return`${d}n`;if(d===null||typeof d!="object")return d;if(n.has(d))return"[Circular]";if(a>=s)return Array.isArray(d)?"[Array]":"[Object]";n.add(d);try{if(Array.isArray(d))return d.map(u=>o(u,a+1));let _={};for(let u of Object.keys(d))try{_[u]=o(d[u],a+1)}catch{_[u]="[unreadable]"}return _}finally{n.delete(d)}};try{return JSON.stringify(o(e,0),null,r)??String(e)}catch{return Array.isArray(e)?`[${e.length} items]`:"[unserializable]"}}formatData(e){if(e==null)return"";if(typeof e=="string")return e;if(typeof e=="number"||typeof e=="boolean")return e.toString();if(typeof e=="object"){if(e instanceof Error)return this.getLevel()===0?`${e.message}
${e.stack}`:e.message;if(Array.isArray(e))return`[${e.length} items]`;let r=Object.keys(e);return r.length===0?"{}":r.length<=3?this.safeStringify(e):`{${r.length} keys: ${r.slice(0,3).join(", ")}...}`}return String(e)}formatTool(e,r){if(!r)return e;let s=r;if(typeof r=="string")try{s=JSON.parse(r)}catch{s=r}if(s===null)return e;if(e==="Bash"&&s.command)return`${e}(${s.command})`;if(s.file_path)return`${e}(${s.file_path})`;if(s.notebook_path)return`${e}(${s.notebook_path})`;if(e==="Glob"&&s.pattern)return`${e}(${s.pattern})`;if(e==="Grep"&&s.pattern)return`${e}(${s.pattern})`;if(s.url)return`${e}(${s.url})`;if(s.query)return`${e}(${s.query})`;if(e==="Task"){if(s.subagent_type)return`${e}(${s.subagent_type})`;if(s.description)return`${e}(${s.description})`}return e==="Skill"&&s.skill?`${e}(${s.skill})`:e==="LSP"&&s.operation?`${e}(${s.operation})`:e}formatTimestamp(e){let r=e.getFullYear(),s=String(e.getMonth()+1).padStart(2,"0"),n=String(e.getDate()).padStart(2,"0"),o=String(e.getHours()).padStart(2,"0"),i=String(e.getMinutes()).padStart(2,"0"),a=String(e.getSeconds()).padStart(2,"0"),c=String(e.getMilliseconds()).padStart(3,"0");return`${r}-${s}-${n} ${o}:${i}:${a}.${c}`}log(e,r,s,n,o){if(e<this.getLevel())return;this.ensureLogFileInitialized();let i=this.formatTimestamp(new Date),a=ns[e].padEnd(5),c=r.padEnd(6),d="";n?.correlationId?d=`[${me(String(n.correlationId))}] `:n?.sessionId&&(d=`[session-${me(String(n.sessionId))}] `);let _="";o!=null&&(o instanceof Error?(_=` ${me(o.message)}`,this.getLevel()===0&&o.stack&&(_+=`
${Dc(o.stack)}`)):this.getLevel()===0&&typeof o=="object"?_=`
`+this.safeStringify(o,2):_=" "+me(this.formatData(o)));let u="";if(n){let{sessionId:l,memorySessionId:p,correlationId:g,...O}=n;Object.keys(O).length>0&&(u=` {${Object.entries(O).map(([h,T])=>typeof T!="object"||T===null||T instanceof Error||T instanceof Date?`${me(h)}=${me(String(T))}`:`${me(h)}=${me(Array.isArray(T)?this.safeStringify(T):this.formatData(T))}`).join(", ")}}`)}let E=`[${i}] [${a}] [${c}] ${d}${me(s)}${u}${_}`;if(this.logFilePath)try{this.appendLine(this.logFilePath,E+`
`)}catch(l){let p=l instanceof Error?l:new Error(String(l));ze(`[LOGGER] Failed to write to log file: ${p.message}
${p.stack??""}
`)}else ze(E+`
`)}debug(e,r,s,n){this.log(0,e,r,s,n)}info(e,r,s,n){this.log(1,e,r,s,n)}warn(e,r,s,n){this.log(2,e,r,s,n)}setErrorSink(e){rs=e}error(e,r,s,n){this.log(3,e,r,s,n),this.routeErrorToSink(r,s,n)}routeErrorToSink(e,r,s){try{if(!rs||!(s instanceof Error))return;rs(s)}catch{}}dataIn(e,r,s,n){this.info(e,`\u2192 ${r}`,s,n)}dataOut(e,r,s,n){this.info(e,`\u2190 ${r}`,s,n)}success(e,r,s,n){this.info(e,`\u2713 ${r}`,s,n)}failure(e,r,s,n){this.error(e,`\u2717 ${r}`,s,n)}},m=new ss;var fr=require("fs");var ee=require("fs"),te=require("path"),Ct=require("os");var cr={HEALTH_CHECK:3e3,API_REQUEST:3e4,SESSION_INIT_HOOK_CAP:15e3,SESSION_INIT_REQUEST:1e4,SESSION_INIT_REQUEST_MAX:14e3,HOOK_READINESS_WAIT:1e4,POST_SPAWN_WAIT:15e3,READINESS_WAIT:3e4,PORT_IN_USE_WAIT:3e3,POWERSHELL_COMMAND:1e4,WINDOWS_MULTIPLIER:1.5};function vc(t=process.platform){return t==="win32"?8e3:5e3}function Ln(t=process.platform){return cr.SESSION_INIT_HOOK_CAP-vc(t)}function yn(t){return process.platform==="win32"?Math.round(t*cr.WINDOWS_MULTIPLIER):t}var Wn=require("util");var os={timeoutMs:6e5,maxOutputTokens:16e3};function Cn(t){try{return new URL(t).hostname.toLowerCase()==="openrouter.ai"}catch{return!1}}var Dn=require("crypto"),dr=require("fs"),vn=require("os"),Pe=require("path");var Mc=37700,wc=37877,Uc="37777",kc=77,Mn=37954;function wn(){return process.env.CLAUDE_MEM_DATA_DIR||(0,Pe.join)((0,vn.homedir)(),".claude-mem")}function Un(t){let e=(0,Pe.join)(z(t),"settings.json");if(!(0,dr.existsSync)(e))return null;try{let r=JSON.parse((0,dr.readFileSync)(e,"utf8").replace(/^\uFEFF/,"")),s=r.env;return s&&typeof s=="object"&&!Array.isArray(s)&&Object.keys(s).some(n=>n.startsWith("CLAUDE_MEM_"))?s:r}catch{return null}}function xc(t){return String(Un(t)?.CLAUDE_MEM_WORKER_PORT??"").trim()===Uc}function Fc(t){let e=Un(t);return["CLAUDE_MEM_SERVER_URL","CLAUDE_MEM_SERVER_BETA_URL"].some(r=>{let s=e?.[r];if(typeof s!="string")return!1;try{return new URL(s).port===String(Mn)}catch{return!1}})}function kn(t=wn(),e={}){let r=e.platform??process.platform,s=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;if(s!==null)return(s%100+100)%100;if(r==="win32"&&xc(t))return kc;let n=z(t,r),o=r==="win32"?Pe.win32.resolve(n):(0,Pe.resolve)(n);return r==="win32"&&(o=o.toLowerCase()),(0,Dn.createHash)("sha256").update(o,"utf8").digest().readUInt32BE(0)%100}function _r(t,e){return Mc+kn(t,e)}function xn(t){if(typeof t!="string"&&typeof t!="number")return null;let e=String(t).trim();if(!/^\d+$/.test(e))return null;let r=Number(e);return!Number.isInteger(r)||r<1||r>65535?null:r}function ur(t=wn(),e={}){let r=e.platform??process.platform,s=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;return r==="win32"&&s===null&&Fc(t)?Mn:wc+kn(t,e)}var Pc="security_alert",$c="sync-hub.black-pond-afbb.workers.dev",Wc="ziczmqtpmaxbornfghye.supabase.co",Hc="https://sync.cmem.ai",Bc=new Set(["xiaomi/mimo-v2-flash:free","cohere/north-mini-code:free"]);function bt(t){return typeof t=="boolean"?String(t):t}var jc=new Set(["claude-haiku-4-5-20251001","claude-haiku-4-5"]),Gc=new Set(["claude-sonnet-4-5","claude-sonnet-4-6"]);function Xc(t){let e=process.env.CLAUDE_MEM_ENV_FILE??(0,te.join)((0,te.dirname)(t),".env");try{return(0,ee.existsSync)(e)?!!(0,Wn.parseEnv)(At((0,ee.readFileSync)(e,"utf-8"))).ANTHROPIC_BASE_URL:!1}catch{return!0}}function qc(t,e){let r=t.CLAUDE_MEM_MODEL;if(typeof r!="string")return null;let s=r.trim(),n=jc.has(s)?"haiku":Gc.has(s)?"sonnet":null;return n===null?null:(typeof t.CLAUDE_MEM_CLAUDE_AUTH_METHOD=="string"?t.CLAUDE_MEM_CLAUDE_AUTH_METHOD.trim():"")!=="gateway"&&!Xc(e)?n:null}function Kc(t){let e=t.CLAUDE_MEM_OPENROUTER_MODEL;if(typeof e!="string"||!Bc.has(e.trim()))return!1;let r=typeof t.CLAUDE_MEM_OPENROUTER_BASE_URL=="string"?t.CLAUDE_MEM_OPENROUTER_BASE_URL.trim():"";return r===""||Cn(r)}var Fn=18e4,Pn=[{key:"CLAUDE_MEM_LLM_TIMEOUT_MS",legacy:"30000",markerTag:"llm-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS",legacy:"30000",markerTag:"field-optimize-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_MEDIA_CAPTURE_ENABLED",legacy:"false",markerTag:"media-capture-default-on-v1",unit:"",applyOnlyWhenSaved:!0},{key:"CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS",legacy:"400000",markerTag:"observer-max-conversation-chars-v1",unit:" chars",applyOnlyWhenSaved:!1}];function yt(t,e){return(0,te.join)((0,te.dirname)(t),`.${(0,te.basename)(t)}.${e}`)}function ce(t,e){try{(0,ee.writeFileSync)(yt(t,e),new Date().toISOString(),{encoding:"utf-8",mode:384})}catch{}}var lr=new Set,Qe="search-by-meaning-migrated-v1",Lt="search-cosine-distance-migrated-v1",is=new Set;function $n(t,e=console.warn){is.has(t)||(is.add(t),e(`[SETTINGS] CLAUDE_MEM_CHROMA_MODE=remote is no longer supported; search by meaning is disabled (${t}). Set CLAUDE_MEM_SEARCH_BY_MEANING=true to use the local in-process index instead.`))}function Vc(t){if(typeof t!="string")return null;let e=t.trim();if(e.length===0)return null;try{let r=new URL(e).hostname;if(r===$c||r===Wc)return Hc}catch{return null}return null}var $e=class{static DEFAULTS={CLAUDE_MEM_SKILLS_DISABLED:"",CLAUDE_MEM_HOOKS_MODULE_DISABLED:"false",CLAUDE_MEM_LAUNCHER:"auto",CLAUDE_MEM_MEMORY_SEARCH_HOOK_ENABLED:"true",CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED:"true",CLAUDE_MEM_MEMORY_WATCH_ROOTS:"",CLAUDE_MEM_MODEL:"haiku",CLAUDE_MEM_CONTEXT_OBSERVATIONS:"50",CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES:"false",CLAUDE_MEM_CONTEXT_PROJECTS:"current",CLAUDE_MEM_WORKER_PORT:String(_r()),CLAUDE_MEM_WORKER_HOST:"127.0.0.1",CLAUDE_MEM_WORKER_URL:"",CLAUDE_MEM_WORKER_INGEST_TOKEN:"",CLAUDE_MEM_WORKER_INGEST_MAX_BYTES:"5242880",CLAUDE_MEM_HOOK_SPOOL_TRANSPORT:"auto",CLAUDE_MEM_ALLOWED_ORIGINS:"",CLAUDE_MEM_PUBLIC_URL:"",CLAUDE_MEM_API_TIMEOUT_MS:String(yn(cr.API_REQUEST)),CLAUDE_MEM_SESSION_INIT_TIMEOUT_MS:String(Ln()),CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS:"250",CLAUDE_MEM_IDLE_EXIT_SEC:"0",CLAUDE_MEM_SKIP_TOOLS:"ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion",CLAUDE_MEM_SKIP_BASH_PATTERNS:"",CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT:"false",CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS:"false",CLAUDE_MEM_SKIP_AGENT_TYPES:"",CLAUDE_MEM_CAPTURE_ADVISOR_CALLS:"false",CLAUDE_MEM_DELIVERABLES_ENABLED:"true",CLAUDE_MEM_PROVIDER:"claude",CLAUDE_MEM_PROVIDER_BY_SOURCE:"",CLAUDE_MEM_OBSERVER_ENABLED:"true",CLAUDE_MEM_OBSERVER_ACCOUNT:"",CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:"true",CLAUDE_MEM_LIBRARY_REMOTE_UPLOAD_ENABLED:"false",CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS:"false",CLAUDE_MEM_MEDIA_INFERENCE_ENABLED:"false",CLAUDE_MEM_CODEX_MODEL:"",CLAUDE_MEM_CODEX_PATH:"codex",CLAUDE_MEM_CODEX_REASONING_EFFORT:"low",CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_SIZE:"8",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS:"32000",CLAUDE_MEM_CLAUDE_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_CLAUDE_AUTH_METHOD:"subscription",CLAUDE_MEM_GEMINI_API_KEY:"",CLAUDE_MEM_GEMINI_API_KEYS:"",CLAUDE_MEM_GEMINI_MODEL:"gemini-flash-latest",CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED:"true",CLAUDE_MEM_OPENROUTER_API_KEY:"",CLAUDE_MEM_OPENROUTER_API_KEYS:"",CLAUDE_MEM_OPENROUTER_MODEL:"meta/muse-ember-1.1:free",CLAUDE_MEM_OPENROUTER_BASE_URL:"",CLAUDE_MEM_OPENROUTER_TEMPERATURE:"",CLAUDE_MEM_OPENROUTER_SITE_URL:"",CLAUDE_MEM_OPENROUTER_APP_NAME:"claude-mem",CLAUDE_MEM_OPENROUTER_EXTRA_BODY:"",CLAUDE_MEM_OPENROUTER_REASONING_EFFORT:"",CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION:"false",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST:"false",CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING:"",CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY:"",CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_PROFILES:"",CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE:"",CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER:"claude",CLAUDE_MEM_QUOTA_FALLBACK_MODEL:"",CLAUDE_MEM_QUOTA_FALLBACK_AUTH_METHOD:"",CLAUDE_MEM_QUOTA_ALLOW_EXTRA_USAGE:"false",CLAUDE_MEM_QUOTA_THRESHOLD_FIVE_HOUR:"0.95",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_OPUS:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_SONNET:"0.92",CLAUDE_MEM_QUOTA_THRESHOLD_OVERAGE:"0.95",CLAUDE_MEM_DATA_DIR:(0,te.join)((0,Ct.homedir)(),".claude-mem"),CLAUDE_MEM_LOG_LEVEL:"INFO",CLAUDE_CODE_PATH:"",CLAUDE_MEM_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_MODE:"code",CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS:"false",CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS:"false",CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES:"",CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_CONTEXT_FULL_COUNT:"0",CLAUDE_MEM_CONTEXT_FULL_FIELD:"narrative",CLAUDE_MEM_CONTEXT_SESSION_COUNT:"10",CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY:"true",CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE:"false",CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY:"true",CLAUDE_MEM_REINFORCE_ALPHA:"0",CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT:"true",CLAUDE_MEM_WELCOME_HINT_ENABLED:"true",CLAUDE_MEM_WORK_STATE_ENABLED:"true",CLAUDE_MEM_WORK_STATE_BATCH_ENABLED:"false",CLAUDE_MEM_COMPACTION_NOTE_ENABLED:"false",CLAUDE_MEM_ENRICH_ALL_TOOLS:"false",CLAUDE_MEM_AUTO_CLEAR_ENABLED:"false",CLAUDE_MEM_AUTO_CLEAR_PERCENT:"40",CLAUDE_MEM_FILE_READ_GATE_ENABLED:"true",CLAUDE_MEM_LINE_ANCHORS_ENABLED:"false",CLAUDE_MEM_PI_TOOL_HINT_ENABLED:"false",CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED:"false",CLAUDE_MEM_FOLDER_USE_LOCAL_MD:"false",CLAUDE_MEM_TRANSCRIPTS_ENABLED:"true",CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH:(0,te.join)((0,Ct.homedir)(),".claude-mem","transcript-watch.json"),CLAUDE_MEM_CODEX_TRANSCRIPT_INGESTION:"false",CLAUDE_MEM_CODEX_SUBAGENT_INGESTION:"false",CLAUDE_MEM_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS:"100000",CLAUDE_MEM_OBSERVER_THINKING:"disabled",CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW:"",CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS:"4096",CLAUDE_MEM_OBSERVE_BARE_PROMPTS:"false",CLAUDE_MEM_HOOK_FAIL_LOUD_THRESHOLD:"3",CLAUDE_MEM_REDACT_ENABLED:"false",CLAUDE_MEM_REDACT_DISABLED_BUILTINS:"",CLAUDE_MEM_REDACT_CUSTOM_PATTERNS:"[]",CLAUDE_MEM_REDACT_LOG_MATCHES:"false",CLAUDE_MEM_REDACT_GENERIC_ENABLED:"false",CLAUDE_MEM_EXCLUDED_PROJECTS:"",CLAUDE_MEM_PROJECT_ENVIRONMENTS:"[]",CLAUDE_MEM_FOLDER_MD_EXCLUDE:"[]",CLAUDE_MEM_FOLDER_MD_SKELETON_DENYLIST:"[]",CLAUDE_MEM_SEMANTIC_INJECT:"false",CLAUDE_MEM_SEMANTIC_INJECT_LIMIT:"5",CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION:"0",CLAUDE_MEM_SEMANTIC_INJECT_FORMAT:"narrative",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES:"",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_RULES_INJECT_MODE:"file",CLAUDE_MEM_RULES_STATIC_MAX_CHARS:"",CLAUDE_MEM_TIER_ROUTING_ENABLED:"true",CLAUDE_MEM_TIER_SIMPLE_MODEL:"haiku",CLAUDE_MEM_TIER_SUMMARY_MODEL:"",CLAUDE_MEM_TIER_FAST_MODEL:"haiku",CLAUDE_MEM_TIER_SMART_MODEL:"sonnet",CLAUDE_MEM_SERVER_VECTOR_SEARCH:"auto",CLAUDE_MEM_EMBEDDING_BACKFILL_THREADS:"",CLAUDE_MEM_EMBEDDING_PROCESS_NICE:"10",CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:"1",CLAUDE_MEM_EMBEDDING_MAX_THREADS:"",CLAUDE_MEM_EMBEDDING_MODEL:"all-MiniLM-L6-v2",CLAUDE_MEM_SEARCH_RECENCY_DAYS:"90",CLAUDE_MEM_SEARCH_MAX_DISTANCE:"",CLAUDE_MEM_SEARCH_BY_MEANING:"true",CLAUDE_MEM_CLOUD_SYNC_TOKEN:"",CLAUDE_MEM_CLOUD_SYNC_USER_ID:"",CLAUDE_MEM_CLOUD_SYNC_HUB_URL:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME:(0,Ct.hostname)(),CLAUDE_MEM_CLOUD_SYNC_WS:"true",CLAUDE_MEM_CLOUD_SYNC_KEEP_PULLING:"false",CLAUDE_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE:"40",CLAUDE_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS:"90000",CLAUDE_MEM_TEAMBRAIN_URL:"",CLAUDE_MEM_TEAMBRAIN_TEAM_ID:"",CLAUDE_MEM_LLM_TIMEOUT_MS:String(Fn),CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS:String(Fn),CLAUDE_MEM_FIELD_CONDENSE_ENABLED:"true",CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS:"",CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS:"",CLAUDE_MEM_LLM_STREAM_IDLE_TIMEOUT_MS:"90000",CLAUDE_MEM_WORKER_HEARTBEAT_STALE_MS:"120000",CLAUDE_MEM_LOCAL_API_TOKEN:"",CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST:"",CLAUDE_MEM_PRO_TRIAL_EMAIL:"",CLAUDE_MEM_PRO_TRIAL_AT:"",CLAUDE_MEM_PRO_TRIAL_STATE:"",CLAUDE_MEM_PRO_TRIAL_ENDS_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_EMAIL:"",CLAUDE_MEM_ONLINE_SIGNUP_NOTE:"",CLAUDE_MEM_ONLINE_SIGNUP_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_SENT:"",CLAUDE_MEM_CLAUDE_AUTO_MEMORY_DISABLED:"",CLAUDE_MEM_PRO_PLAN:"",CLAUDE_MEM_PRO_FALLBACK_AT:"",CLAUDE_MEM_PRO_FALLBACK_MESSAGE:"",CLAUDE_MEM_PRO_FALLBACK_ACTION:"",CLAUDE_MEM_PRO_FALLBACK_URL:"",CLAUDE_MEM_PRO_MEMORY_KEY:"",CLAUDE_MEM_PRO_MEMORY_BASE_URL:"",CLAUDE_MEM_PRO_MEMORY_MODEL:"",CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH:"true",CLAUDE_MEM_WORK_VIEW_REFRESH_INTERVAL_MIN:"10",CLAUDE_MEM_WORK_VIEW_SHARED_STATE:"",CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER:"",CLAUDE_MEM_WORK_VIEW_COPY_MODEL:"",CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER:"",CLAUDE_MEM_DREX_API_KEY:"",CLAUDE_MEM_DREX_MODEL:"drex-latest",CLAUDE_MEM_DREX_BASE_URL:"",CLAUDE_MEM_WORK_VIEW_AGENT:"",CLAUDE_MEM_WORK_VIEW_CLAUDE_MODEL:"",CLAUDE_MEM_WORK_VIEW_CODEX_MODEL:"",CLAUDE_MEM_WORK_VIEW_GEMINI_MODEL:"",CLAUDE_MEM_WORK_VIEW_OPENCODE_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_TIMEOUT_MS:String(os.timeoutMs),CLAUDE_MEM_WORK_VIEW_MAX_OUTPUT_TOKENS:String(os.maxOutputTokens),CLAUDE_MEM_WORK_VIEW_REVIEW_BATCH:"8",CLAUDE_MEM_CORPUS_AGENT:"",CLAUDE_MEM_API_AGENT_EXTRA_BODY:"",CLAUDE_MEM_WORK_VIEW_TEXT_LANGUAGE:"",CLAUDE_MEM_BACKUP_ENABLED:"false",CLAUDE_MEM_BACKUP_INTERVAL_HOURS:"24",CLAUDE_MEM_BACKUP_RETAIN_COUNT:"7",CLAUDE_MEM_TELEGRAM_ENABLED:"true",CLAUDE_MEM_TELEGRAM_BOT_TOKEN:"",CLAUDE_MEM_TELEGRAM_CHAT_ID:"",CLAUDE_MEM_TELEGRAM_WRAPUPS_ENABLED:"true",CLAUDE_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED:"false",CLAUDE_MEM_TELEGRAM_WRAPUP_ROUTES:"{}",CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:"security_alert,sensitive",CLAUDE_MEM_TELEGRAM_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_ENABLED:"false",CLAUDE_MEM_GROK_BOT_AWARENESS_AGENT_IDS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_URL:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_SECRET:"",CLAUDE_MEM_NOTION_ENABLED:"false",CLAUDE_MEM_NOTION_TOKEN:"",CLAUDE_MEM_NOTION_DATABASE_ID:"",CLAUDE_MEM_NOTION_AUTO_CREATE_PROPERTIES:"true",CLAUDE_MEM_HINDSIGHT_ENABLED:"false",CLAUDE_MEM_HINDSIGHT_URL:"http://localhost:8888",CLAUDE_MEM_HINDSIGHT_API_KEY:"",CLAUDE_MEM_HINDSIGHT_BANK_ID:"claude-mem",CLAUDE_MEM_GROK_BOT_INJECT_ENABLED:"true",CLAUDE_MEM_GROK_BOT_INJECT_AGENT_IDS:"*",CLAUDE_MEM_GROK_BOT_INJECT_TIER:"episode",CLAUDE_MEM_GROK_BOT_INJECT_WINDOW:"80",CLAUDE_MEM_GROK_BOT_INJECT_FALLBACK:"house",CLAUDE_MEM_GROK_BOT_INJECT_PLATFORM_SOURCE:"",CLAUDE_MEM_GROK_BOT_INJECT_PROJECTS_BY_AGENT:"",CLAUDE_MEM_GROK_BOT_INJECT_MAX_LINE_CHARS:"160",CLAUDE_MEM_GROK_BOT_INJECT_DEBOUNCE_MS:"1500",CLAUDE_MEM_GROK_BOT_INJECT_STANDING_LINE:"",CLAUDE_MEM_CCS_ALIGN_ENABLED:"true",CLAUDE_MEM_CCS_ALIGN_VIEWER_IDS:"ccs-align",CLAUDE_MEM_CCS_ALIGN_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_CCS_ALIGN_PATCH_SHADOWS:"false",CLAUDE_MEM_QUEUE_ENGINE:"sqlite",CLAUDE_MEM_REDIS_URL:"",CLAUDE_MEM_REDIS_HOST:"127.0.0.1",CLAUDE_MEM_REDIS_PORT:"6379",CLAUDE_MEM_REDIS_MODE:"external",CLAUDE_MEM_QUEUE_REDIS_PREFIX:`claude_mem_${process.env.CLAUDE_MEM_WORKER_PORT??String(_r())}`,CLAUDE_MEM_AUTH_MODE:"api-key",CLAUDE_MEM_RUNTIME:"worker",CLAUDE_MEM_SERVER_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(ur())}`,CLAUDE_MEM_SERVER_API_KEY:"",CLAUDE_MEM_SERVER_PROJECT_ID:"",CLAUDE_MEM_SERVER_BETA_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(ur())}`,CLAUDE_MEM_SERVER_BETA_API_KEY:"",CLAUDE_MEM_SERVER_BETA_PROJECT_ID:"",CLAUDE_MEM_DEDUP_ENABLED:"false",CLAUDE_MEM_DEDUP_COSINE_THRESHOLD:"0.80",CLAUDE_MEM_DEDUP_IDF_VETO_DF:"10",CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS:"2",CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS:"10",CLAUDE_MEM_DEDUP_MAX_SCAN:"2000",CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS:"50000",CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED:"false",CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED:"false",CLAUDE_MEM_TOOL_USES_RETENTION_DAYS:"0",CLAUDE_MEM_LOG_RETENTION_DAYS:"30",CLAUDE_MEM_WORKER_AUTOSTART:"true",CLAUDE_MEM_AUTO_UPDATE:"true",CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL:"",CLAUDE_MEM_PROJECT_NAME_SOURCE:"path"};static getAllDefaults(){return{...this.DEFAULTS}}static defaultsForSettingsPath(e){let r={...this.DEFAULTS},s=(0,te.dirname)(e),n=String(xn(process.env.CLAUDE_MEM_WORKER_PORT)??_r(s)),o=process.env.CLAUDE_MEM_SERVER_PORT??String(ur(s));return r.CLAUDE_MEM_WORKER_PORT=n,r.CLAUDE_MEM_QUEUE_REDIS_PREFIX=`claude_mem_${n}`,r.CLAUDE_MEM_SERVER_URL=`http://127.0.0.1:${o}`,r.CLAUDE_MEM_SERVER_BETA_URL=`http://127.0.0.1:${o}`,r}static get(e){let r=process.env[e]??this.DEFAULTS[e];return e==="CLAUDE_MEM_WORKER_HOST"?this.normalizeWorkerHost(r):e==="CLAUDE_MEM_DATA_DIR"?z(r):r}static normalizeWorkerHost(e){return e==="localhost"?"127.0.0.1":e}static finalizeSettings(e,r,s=console.warn){let n=r?this.applyEnvOverrides(e,s):e;n.CLAUDE_MEM_WORKER_HOST=this.normalizeWorkerHost(n.CLAUDE_MEM_WORKER_HOST);let o=n.CLAUDE_MEM_DATA_DIR?.trim();return o&&n.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH===this.DEFAULTS.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH&&(n.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH=(0,te.join)(z(o),"transcript-watch.json")),n}static getInt(e){let r=this.get(e);return parseInt(r,10)}static environmentOverride(e,r=console.warn){if(process.env[e]!==void 0)return process.env[e];if(e==="CLAUDE_MEM_EMBEDDING_PROCESS_NICE")return process.env.CLAUDE_MEM_CHROMA_PROCESS_NICE;if(e==="CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO")return process.env.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO;if(e==="CLAUDE_MEM_EMBEDDING_MAX_THREADS"){let n=process.env.CLAUDE_MEM_CHROMA_MAX_THREADS?.trim();return n&&n!=="0"?n:void 0}if(e!=="CLAUDE_MEM_SEARCH_BY_MEANING")return;if(process.env.CLAUDE_MEM_DISABLE_VECTOR_SEARCH?.trim().toLowerCase()==="true")return"false";if(process.env.CLAUDE_MEM_CHROMA_MODE?.trim().toLowerCase()==="remote")return $n("env",r),"false";let s=process.env.CLAUDE_MEM_CHROMA_ENABLED;return s==="true"||s==="false"?s:void 0}static resetRemoteChromaWarningsForTest(){is.clear()}static applyEnvOverrides(e,r=console.warn){let s={...e};for(let n of Object.keys(this.DEFAULTS)){let o=this.environmentOverride(n,r);o!==void 0&&(s[n]=o)}return s}static loadFromFile(e,r=!0,s={}){let n=s.warn??console.warn,o=i=>this.finalizeSettings(i,r,n);try{let i=this.defaultsForSettingsPath(e);if(!(0,ee.existsSync)(e)){if(!s.readOnly)try{let S={...i};delete S.CLAUDE_MEM_SEARCH_BY_MEANING,Z(e,S,{mode:384});for(let b of Pn)ce(e,b.markerTag);ce(e,Qe),ce(e,Lt),n("[SETTINGS] Created settings file with defaults:",e)}catch(S){n("[SETTINGS] Failed to create settings file, using in-memory defaults:",e,S instanceof Error?S.message:String(S))}return o(i)}let a=(0,ee.readFileSync)(e,"utf-8"),c=Jr(a),d=Fe(c),_=d!==c,u=Sn(c),E=_&&Object.keys(u).some(S=>S!=="env");if(_&&!E&&!s.readOnly)try{Z(e,d,{mode:384}),n("[SETTINGS] Migrated settings file from nested to flat schema:",e)}catch(S){n("[SETTINGS] Failed to auto-migrate settings file:",e,S instanceof Error?S.message:String(S))}if(d.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES===Pc&&(d={...d,CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:this.DEFAULTS.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES},!s.readOnly))try{Z(e,E?{...u,env:d}:d,{mode:384}),n("[SETTINGS] Migrated Telegram trigger types off the legacy default:",e)}catch(S){n("[SETTINGS] Failed to migrate Telegram trigger types:",e,S instanceof Error?S.message:String(S))}let l=qc(d,e);if(l!==null){let S=String(d.CLAUDE_MEM_MODEL).trim();if(d={...d,CLAUDE_MEM_MODEL:l},!s.readOnly)try{Z(e,E?{...u,env:d}:d,{mode:384}),n(`[SETTINGS] Migrated Claude model off the pinned ${S} to ${l}:`,e)}catch(b){n("[SETTINGS] Failed to migrate the pinned Claude model:",e,b instanceof Error?b.message:String(b))}}if(Kc(d)){let S=String(d.CLAUDE_MEM_OPENROUTER_MODEL).trim();if(d={...d,CLAUDE_MEM_OPENROUTER_MODEL:this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL},!s.readOnly)try{Z(e,E?{...u,env:d}:d,{mode:384}),n(`[SETTINGS] Migrated OpenRouter model off the retired default ${S} to ${this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL}:`,e)}catch(b){n("[SETTINGS] Failed to migrate the retired OpenRouter model:",e,b instanceof Error?b.message:String(b))}}let p=Vc(d.CLAUDE_MEM_CLOUD_SYNC_HUB_URL);if(p!==null&&(d={...d,CLAUDE_MEM_CLOUD_SYNC_HUB_URL:p},!s.readOnly))try{Z(e,E?{...u,env:d}:d,{mode:384}),n("[SETTINGS] Migrated cloud sync hub URL to",p,"from a retired hub host:",e)}catch(S){n("[SETTINGS] Failed to migrate cloud sync hub URL:",e,S instanceof Error?S.message:String(S))}for(let S of Pn){if((0,ee.existsSync)(yt(e,S.markerTag)))continue;if(d[S.key]!==S.legacy){s.readOnly||ce(e,S.markerTag);continue}if(s.readOnly&&S.applyOnlyWhenSaved)continue;let b=d;if(d={...d,[S.key]:this.DEFAULTS[S.key]},!s.readOnly)try{Z(e,E?{...u,env:d}:d,{mode:384}),ce(e,S.markerTag),n(`[SETTINGS] Migrated ${S.key} off the old ${S.legacy}${S.unit} default to ${this.DEFAULTS[S.key]}${S.unit}:`,e)}catch(F){S.applyOnlyWhenSaved&&(d=b);let j=`${S.key}\0${e}`;lr.has(j)||(lr.add(j),n(S.applyOnlyWhenSaved?`[SETTINGS] Failed to migrate ${S.key}; keeping the saved ${S.legacy} (reported once per process):`:`[SETTINGS] Failed to migrate ${S.key}; using the new default in memory (reported once per process):`,e,F instanceof Error?F.message:String(F)))}}let g=bt(d.CLAUDE_MEM_DISABLE_VECTOR_SEARCH),O=bt(d.CLAUDE_MEM_CHROMA_MODE),A=typeof g=="string"&&g.trim().toLowerCase()==="true",h=typeof O=="string"&&O.trim().toLowerCase()==="remote",T=bt(d.CLAUDE_MEM_CHROMA_ENABLED)==="false",f=d.CLAUDE_MEM_SEARCH_BY_MEANING!==void 0;!f&&h&&$n(e,n),d.CLAUDE_MEM_EMBEDDING_PROCESS_NICE===void 0&&d.CLAUDE_MEM_CHROMA_PROCESS_NICE!==void 0&&(d={...d,CLAUDE_MEM_EMBEDDING_PROCESS_NICE:d.CLAUDE_MEM_CHROMA_PROCESS_NICE}),d.CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO===void 0&&d.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO!==void 0&&(d={...d,CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:d.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO});let C=bt(d.CLAUDE_MEM_CHROMA_MAX_THREADS),L=typeof C=="number"&&Number.isFinite(C)?String(C):typeof C=="string"?C.trim():"";if(d.CLAUDE_MEM_EMBEDDING_MAX_THREADS===void 0&&L&&L!=="0"&&(d={...d,CLAUDE_MEM_EMBEDDING_MAX_THREADS:L}),!f&&(A||h)){if(d={...d,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!s.readOnly&&!(0,ee.existsSync)(yt(e,Qe)))try{Z(e,E?{...u,env:d}:d,{mode:384}),ce(e,Qe)}catch(S){n("[SETTINGS] Failed to save the keyword-only search setting:",e,S instanceof Error?S.message:String(S))}}else if(!(0,ee.existsSync)(yt(e,Qe)))if(!f&&T){if(d={...d,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!s.readOnly)try{Z(e,E?{...u,env:d}:d,{mode:384}),ce(e,Qe)}catch(S){n("[SETTINGS] Failed to save the keyword-only search setting:",e,S instanceof Error?S.message:String(S))}}else s.readOnly||ce(e,Qe);if(!(0,ee.existsSync)(yt(e,Lt))){let S=d.CLAUDE_MEM_SEARCH_MAX_DISTANCE;if(typeof S=="number"||typeof S=="string"&&S.trim()!==""){if(d={...d,CLAUDE_MEM_SEARCH_MAX_DISTANCE:i.CLAUDE_MEM_SEARCH_MAX_DISTANCE},!s.readOnly)try{Z(e,E?{...u,env:d}:d,{mode:384}),ce(e,Lt),n("[SETTINGS] Reset the Chroma CLAUDE_MEM_SEARCH_MAX_DISTANCE cutoff. Set it again using cosine distance:",e)}catch(F){let j=`${Lt}\0${e}`;lr.has(j)||(lr.add(j),n("[SETTINGS] Could not save the cosine-distance migration. The old Chroma cutoff is disabled in memory:",e,F instanceof Error?F.message:String(F)))}}else s.readOnly||ce(e,Lt)}let I={...i};for(let S of Object.keys(i))d[S]!==void 0&&(I[S]=bt(d[S]));return o(I)}catch(i){n("[SETTINGS] Failed to load settings, using defaults:",e,i instanceof Error?i.message:String(i));let a=this.defaultsForSettingsPath(e);return o(a)}}};var Mt=String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`,Ne=`(?=${Mt}{8})${Mt}*[A-Za-z]${Mt}*`,oe=String.raw`(?:\\{0,3}["'])?`,K=String.raw`\s{0,8}`;function as(t){return new RegExp(`${t}${Ne}`,"gi")}function Hn(t){let e=t.replace(/\\.|[a-z]/g,r=>r.length===1?`[${r}${r.toUpperCase()}]`:r);return String.raw`(?:^|\/\/|@|[^\w.\/@%-])${e}`}function mr(t){return`(?<=${t}${oe}${K}[=:]${K}${oe})`}var Er=String.raw`(?:token|secret|api_key)`,pr=String.raw`\\{0,3}["']`,cs=String.raw`(?<!\\)"`,Yc=String.raw`(?:^|[\s?&]|\\[nrt]|${cs})`,Jc=String.raw`(?:^|\n|\\n|${cs})[ \t]{0,8}(?:-[ \t]{1,8})?`,zc=String.raw`(?:${pr})?[ \t]{0,8}(?:$|\r?\n|\\{1,3}[rn]|#|${cs})`,Qc=new RegExp([`${mr(String.raw`\b\w*_${Er}`)}${Ne}`,`(?<=${pr}${Er}${pr}${K}:${K}${pr})${Ne}`,`(?<=${Yc}${Er}=${oe})${Ne}(?!\\(|${Mt})`,String.raw`(?<=--(?:[a-z0-9]+[-_])*(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${oe})${Ne}`,`(?<=${Jc}${Er}:[ \\t]{1,8}${oe})${Ne}(?=${zc})`].join("|"),"gi"),Zc=String.raw`(?:(?<=\\[nrt])|\b)`;function ed(t){let e=t.regex.source.replace(/(^|\||\(\?:)\\b/g,`$1${Zc}`);return{...t,regex:new RegExp(e,t.regex.flags)}}var td=String.raw`[^\\\n\r"'\`<]`,rd=[{name:"cookie_header",regex:new RegExp(`(?<=(?:\\b(?:set-)?cookie)${oe}${K}[=:]${K}(?:\\[${K})?${oe})(?![ \\t])${td}{4,}`,"gi")},{name:"url_credentials",regex:/(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'"<>]*:)(?![${<])[^\s\/@'"<>]+(?=@)/gi},{name:"aws_access_key",regex:/(?:AKIA|ASIA)[0-9A-Z]{16}/g},{name:"aws_secret_key",regex:new RegExp(`${mr(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}`,"gi")},{name:"aws_session_token",regex:new RegExp(`${mr(String.raw`\b(?:aws_session_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}`,"gi")},{name:"github_pat",regex:/\bgh[oprsu]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{82}\b/g},{name:"openai_key",regex:/\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"anthropic_key",regex:/\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"slack_token",regex:/\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)/g},{name:"jwt",regex:/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g},{name:"private_key_pem",regex:/-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g},{name:"stripe_key",regex:/\b(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}|whsec_[A-Za-z0-9]{32,})\b/g},{name:"google_api_key",regex:/\bAIza[0-9A-Za-z_-]{35}(?!\w)/g},{name:"google_oauth_token",regex:/\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?!\w)/g},{name:"gitlab_token",regex:/\bgl(?:pat|dt|rt)-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*(?!\w)/g},{name:"huggingface_token",regex:/\bhf_[A-Za-z0-9]{30,}\b/g},{name:"npm_token",regex:/\bnpm_[A-Za-z0-9]{36}\b/g},{name:"docker_pat",regex:/\bdckr_pat_[A-Za-z0-9_-]{27,}(?!\w)/g},{name:"linear_key",regex:/\blin_api_[A-Za-z0-9]{40}(?!\w)/g},{name:"notion_token",regex:/\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g},{name:"sendgrid_key",regex:/\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"digitalocean_token",regex:/\bdo[opr]_v1_[a-f0-9]{64}\b/g},{name:"shopify_token",regex:/\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/g},{name:"pypi_token",regex:/\bpypi-AgE[A-Za-z0-9_-]{50,}(?!\w)/g},{name:"databricks_token",regex:/\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g},{name:"vault_token",regex:/\b(?:hvs\.[\w-]{90,120}|hvb\.[\w-]{138,300})(?![\w-])/g},{name:"nvidia_nim_key",regex:/\bnvapi-[A-Za-z0-9_-]{32,}(?!\w)/g},{name:"runcrate_key",regex:/\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g},{name:"groq_key",regex:/\bgsk_[A-Za-z0-9]{52}(?!\w)/g},{name:"xai_key",regex:/\bxai-[A-Za-z0-9_]{80}(?!\w)/g},{name:"perplexity_key",regex:/\bpplx-[A-Za-z0-9]{48}(?!\w)/g},{name:"supabase_token",regex:/\bsbp_[a-f0-9]{40}(?!\w)/g},{name:"sentry_token",regex:/\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+\/]{20,}={0,2}_[A-Za-z0-9+\/]{43}(?![\w+\/]))/g},{name:"grafana_token",regex:/\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+\/]{32,400}={0,2}(?![\w+\/=]))/g},{name:"postman_key",regex:/\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g},{name:"pulumi_token",regex:/\bpul-[a-f0-9]{40}(?!\w)/g},{name:"doppler_token",regex:/\bdp\.pt\.[A-Za-z0-9]{43}(?!\w)/g},{name:"heroku_key",regex:/\bHRKU-AA[0-9A-Za-z_-]{58}(?![\w-])/g},{name:"atlassian_token",regex:/\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g},{name:"slack_webhook",regex:new RegExp(String.raw`(?<=${Hn(String.raw`hooks\.slack\.com`)}\/(?:services|workflows|triggers)\/T[A-Z0-9]+\/[A-Z0-9]+\/(?:[0-9]+\/)?)[A-Za-z0-9]{20,}(?!\w)`,"g")},{name:"discord_webhook",regex:new RegExp(String.raw`(?<=${Hn(String.raw`(?:(?:ptb|canary)\.)?discord(?:app)?\.com`)}\/api\/(?:v\d+\/)?webhooks\/[0-9]{17,20}\/)[A-Za-z0-9_-]{60,}(?![\w-])`,"g")},{name:"claude_mem_key",regex:/\bcmem_[A-Za-z0-9_-]{32,}|\bcm_pro_[A-Za-z0-9_-]{8,}/g}].map(ed),sd=[{name:"generic_password",regex:as(mr(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`))},{name:"generic_token",regex:Qc},{name:"bearer_token",regex:as(`(?<=\\bAuthorization${oe}${K}:${K}${oe}Bearer${K})`)},{name:"basic_auth",regex:as(`(?<=\\bAuthorization${oe}${K}:${K}${oe}Basic${K})`)}],nd=1024*1024,od="<redacted type='oversize'/>",Bn=new Map,jn=new Set;function qn(t,e){jn.has(t)||(jn.add(t),e())}function id(t,e){let r=Bn.get(e);if(r!==void 0)return r;let s=null;try{s=new RegExp(e,"g")}catch(n){qn(`invalid\0${e}`,()=>m.warn("REDACT",`custom pattern "${t}" is not a valid regex, so nothing is being redacted for it`,{name:t},n instanceof Error?n:new Error(String(n))))}return Bn.set(e,s),s}function Oe(t,e){if(!e.enabled||t.length===0)return{redacted:t,counts:{},oversize:!1};if(t.length>nd)return m.warn("REDACT","field exceeds the 1M-char redaction cap; replaced by an oversize marker",void 0,{inputLength:t.length}),{redacted:od,counts:{oversize:1},oversize:!0};let r=new Set(e.disabledBuiltinPatterns??[]),s={},n=t,o=[];for(let a of e.customPatterns??[]){if(!a.name||a.name.length===0){qn(`nameless\0${a.regex}`,()=>m.warn("REDACT","custom pattern has no name, so nothing is being redacted for it",void 0,{pattern:a}));continue}let c=id(a.name,a.regex);c&&o.push({name:a.name,regex:c})}let i=[...o,...rd,...e.genericEnabled?sd:[]];for(let a of i)r.has(a.name)||(a.regex.lastIndex=0,n=n.replace(a.regex,()=>(s[a.name]=(s[a.name]??0)+1,`<redacted type='${a.name}'/>`)));return e.logMatches&&Object.keys(s).length>0&&m.debug("REDACT","patterns matched",void 0,{counts:s}),{redacted:n,counts:s,oversize:!1}}function ad(t){let e=t;if(typeof t=="string"){if(t.trim()==="")return[];try{e=JSON.parse(t)}catch(r){return m.warn("REDACT","failed to parse CLAUDE_MEM_REDACT_CUSTOM_PATTERNS as JSON",void 0,r instanceof Error?r:new Error(String(r))),[]}}return Array.isArray(e)?e.filter(r=>r&&typeof r.name=="string"&&typeof r.regex=="string"):(m.warn("REDACT","CLAUDE_MEM_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring"),[])}function cd(t){return{enabled:t.CLAUDE_MEM_REDACT_ENABLED==="true",disabledBuiltinPatterns:(t.CLAUDE_MEM_REDACT_DISABLED_BUILTINS??"").split(",").map(e=>e.trim()).filter(Boolean),customPatterns:ad(t.CLAUDE_MEM_REDACT_CUSTOM_PATTERNS??"[]"),logMatches:t.CLAUDE_MEM_REDACT_LOG_MATCHES==="true",genericEnabled:t.CLAUDE_MEM_REDACT_GENERIC_ENABLED==="true"}}var Dt=null,Gn=0,dd=5e3,vt=null,Xn=!1,_d={enabled:!0,disabledBuiltinPatterns:[],customPatterns:[],logMatches:!1},ud=/"CLAUDE_MEM_REDACT_ENABLED"\s*:\s*"true"/;function ld(t){if(!(0,fr.existsSync)(t))return null;try{return(0,fr.readFileSync)(t,"utf-8")}catch{return""}}function Ed(t){if(t===null)return!1;try{let e=JSON.parse(At(t));return e===null||typeof e!="object"||Array.isArray(e)}catch{return!0}}function pd(t,e,r){return process.env.CLAUDE_MEM_REDACT_ENABLED==="false"||!(vt?.enabled===!0||ud.test(e))?r:(Xn||(Xn=!0,m.warn("REDACT","settings.json could not be read; secret redaction stays on until it is repaired",{settingsPath:t,using:vt?.enabled?"the last configuration that loaded":"the built-in patterns"})),vt?.enabled?vt:_d)}function Ie(t=Ot){let e=Date.now();if(Dt&&e-Gn<dd)return Dt;let r=$e.loadFromFile(t),s=cd(r),n=s.enabled?null:ld(t);return Ed(n)?Dt=pd(t,n,s):(Dt=s,vt=s),Gn=e,Dt}var md=/(?:password|passwd)$|\w_pwd$/i,fd=/(?:^|_)(?:secret|token|api_key)$/i,Td=new RegExp(`^${Mt}{8,}$`);function gd(t,e,r){if(!r.genericEnabled)return null;let s=md.test(t)?"generic_password":fd.test(t)?"generic_token":null;return!s||r.disabledBuiltinPatterns?.includes(s)||!Td.test(e)||!/[A-Za-z]/.test(e)?null:`<redacted type='${s}'/>`}var Kn=/^(?:proxy-)?authorization$/i,Sd=new RegExp(`^(${K}Bearer${K})${Ne}`,"i");function hd(t,e,r){if(!r.genericEnabled||r.disabledBuiltinPatterns?.includes("bearer_token")||!Kn.test(t))return null;let s=Sd.exec(e);return s?`${s[1]}<redacted type='bearer_token'/>${e.slice(s[0].length)}`:null}var Rd=new RegExp(`^(${K}Basic${K})${Ne}`,"i");function Ad(t,e,r){if(!r.genericEnabled||r.disabledBuiltinPatterns?.includes("basic_auth")||!Kn.test(t))return null;let s=Rd.exec(e);return s?`${s[1]}<redacted type='basic_auth'/>${e.slice(s[0].length)}`:null}var Nd=/^(?:aws_session_token|SessionToken)$/i,Od=/^[A-Za-z0-9/+=]{100,}$/;function Id(t,e,r){return r.disabledBuiltinPatterns?.includes("aws_session_token")||!Nd.test(t)||!Od.test(e)?null:"<redacted type='aws_session_token'/>"}var bd=/^(?:aws_secret_access_key|SecretAccessKey)$/i,Ld=/^[A-Za-z0-9/+=]{40}$/;function yd(t,e,r){return r.disabledBuiltinPatterns?.includes("aws_secret_key")||!bd.test(t)||!Ld.test(e)?null:"<redacted type='aws_secret_key'/>"}var Vn=/^(?:set-)?cookie$/i;function Cd(t,e,r){return r.disabledBuiltinPatterns?.includes("cookie_header")||!Vn.test(t)||e.trim().length<4?null:"<redacted type='cookie_header'/>"}function We(t,e=Ie()){if(!e.enabled)return t;let r=(s,n)=>{if(typeof s=="string"){let o=n===void 0?null:Cd(n,s,e);if(o)return o;let i=Oe(s,e);return n===void 0||Object.keys(i.counts).length>0?i.redacted:Id(n,s,e)??yd(n,s,e)??hd(n,s,e)??Ad(n,s,e)??gd(n,s,e)??i.redacted}return Array.isArray(s)?s.map(o=>r(o,n!==void 0&&Vn.test(n)?n:void 0)):s!==null&&typeof s=="object"?Object.fromEntries(Object.entries(s).map(([o,i])=>[o,r(i,o)])):s};return r(t)}var Dd=1024*1024,ds="<redacted type='diagnostic_budget'/>";function Yn(t,e=Ie()){if(!e.enabled)return t;let r=5e4,s=(o,i=[])=>{if(!i.length)return Oe(o,e).redacted;for(let a of i){let c=We({[a]:o},e)[a];if(c!==o)return c}return o},n=(o,i,a=[])=>{if(i>32||--r<0)return ds;if(typeof o=="string"){if(o.length>Dd)return Oe(o,e).redacted;try{let c=JSON.parse(o);if(c!==null&&(typeof c=="object"||typeof c=="string")){let d=n(c,i+1,a),_=JSON.stringify(d);if(_!==JSON.stringify(c))return _}}catch{}return s(o,a)}if(Array.isArray(o))return o.length>r?ds:o.map(c=>n(c,i+1,a));if(o&&typeof o=="object"){let c=Object.entries(o);return c.length>r?ds:Object.fromEntries(c.map(([d,_])=>[s(d,a),n(_,i+1,[d,...a])]))}return o};return n(t,0)}var Kl=Object.freeze({maxImagesPerEvent:4,maxSourceBytes:3145728,maxCanonicalBytes:3145728,maxEncodedCanonicalBytes:1048576,maxPixels:24e6,maxDimension:8192,conversionTimeoutSeconds:5,maxConcurrentConversions:1,maxDerivativeBytes:262144,maxDerivativeDimension:1536,maxInlineEncodedBytes:4194304,maxObservationRefs:32,maxLabelChars:64,maxManifestBytes:8192,maxProvenanceBytes:8192,maxSourceLocatorChars:4096,maxGatewayImageBytes:1048576,maxUploadBodyBytes:3211264,ownerQuotaBytes:26843545600});var zn=4096;var vd=new Set(["set_title","set_prompt_session","remap_project"]),Md=/^(?:0|[1-9][0-9]*)$/,Qn=18446744073709551615n;function B(t){let e=Yn(t);throw m.debug("CLOUD_SYNC","Rejected invalid canonical content",{reason:e}),new Error(`canonical content: ${e}`)}function D(t){return JSON.stringify(_s(t,new Set))}function _s(t,e){if(t===null||typeof t=="string"||typeof t=="boolean")return t;if(typeof t=="number")return Number.isFinite(t)||B("numbers must be finite"),!Number.isSafeInteger(t)&&Number.isInteger(t)&&B("integers must be safe; use decimal strings for uint64 values"),Object.is(t,-0)?0:t;typeof t!="object"&&B(`unsupported JSON value ${typeof t}`),e.has(t)&&B("cycles are not allowed"),e.add(t);try{if(Array.isArray(t))return t.map(o=>_s(o,e));let r=Object.getPrototypeOf(t);r!==Object.prototype&&r!==null&&B("objects must be plain objects");let s=t,n={};for(let o of Object.keys(s).sort()){let i=s[o];i===void 0&&B(`undefined is not allowed at ${o}`),n[o]=_s(i,e)}return n}finally{e.delete(t)}}function Q(t){return(0,us.createHash)("sha256").update(t,"utf8").digest("base64url")}function de(t,e={}){return typeof t!="string"||!Md.test(t)?B("decimal values must be unsigned base-10 strings without leading zeroes"):(BigInt(t)>Qn&&B("decimal value exceeds uint64"),e.positive&&t==="0"&&B("decimal value must be positive"),t)}function Ut(t,e){return de(t),de(e),t.length!==e.length?t.length<e.length?-1:1:t===e?0:t<e?-1:1}function Ze(t){let e=de(t);return BigInt(e)===Qn&&B("uint64 sequence overflow"),(BigInt(e)+1n).toString(10)}function wd(t){(t===null||typeof t!="object"||Array.isArray(t))&&B("mutation must be an object");let e=t;if((typeof e.op!="string"||!vd.has(e.op))&&B("unsupported mutation op"),e.op==="set_title"){let o=wt(e,["fields","op","target"],"set_title"),i=Tr(o.target,["content_session_id","memory_session_id","platform_source"],"set_title.target");i.memory_session_id===void 0&&i.content_session_id===void 0&&B("set_title target requires a session identifier");for(let c of["memory_session_id","content_session_id","platform_source"])i[c]!==void 0&&be(i[c],c);let a=wt(o.fields,["custom_title"],"set_title.fields");be(a.custom_title,"custom_title");return}if(e.op==="set_prompt_session"){let o=wt(e,["fields","op","target"],"set_prompt_session"),i=wt(o.target,["origin_device_id","origin_local_id"],"set_prompt_session.target");Ud(i.origin_device_id),de(i.origin_local_id);let a=Tr(o.fields,["content_session_id","memory_session_id","platform_source","project"],"set_prompt_session.fields");be(a.memory_session_id,"memory_session_id");for(let c of["content_session_id","platform_source","project"])a[c]!==void 0&&be(a[c],c);return}let r=wt(e,["fields","op","where"],"remap_project"),s=Tr(r.where,["memory_session_id","merged_into_project_is_null","project"],"remap_project.where");s.project!==void 0&&be(s.project,"project"),s.memory_session_id!==void 0&&be(s.memory_session_id,"memory_session_id"),s.merged_into_project_is_null!==void 0&&s.merged_into_project_is_null!==!0&&B("merged_into_project_is_null may only be true"),Object.keys(s).length===0&&B("remap_project where is empty");let n=Tr(r.fields,["merged_into_project","project"],"remap_project.fields");n.project!==void 0&&be(n.project,"project"),n.merged_into_project!==void 0&&be(n.merged_into_project,"merged_into_project"),Object.keys(n).length===0&&B("remap_project fields are empty")}function ls(t){wd(t)}function Ud(t){return typeof t!="string"||t.length===0||Buffer.byteLength(t,"utf8")>128?B(`origin_device_id must be a non-empty string of at most ${128} UTF-8 bytes`):t}function be(t,e){return typeof t!="string"||t.length===0||t.trim().length===0||Buffer.byteLength(t,"utf8")>zn?B(`${e} must be a non-blank string of at most ${zn} UTF-8 bytes`):t}function wt(t,e,r){if(t===null||typeof t!="object"||Array.isArray(t))return B(`${r} must be an object`);let s=t,n=Object.keys(s).sort(),o=[...e].sort();return(n.length!==o.length||n.some((i,a)=>i!==o[a]))&&B(`${r} must contain exactly: ${o.join(", ")}`),s}function Tr(t,e,r){if(t===null||typeof t!="object"||Array.isArray(t))return B(`${r} must be an object`);let s=t,n=new Set(e),o=Object.keys(s).find(i=>!n.has(i));return o&&B(`${r} contains unknown field ${o}`),s}var Zn=require("node:crypto"),ps=t=>(0,Zn.createHash)("sha256").update(D(t)).digest("hex"),eo=(t,e)=>t+"_"+ps([t,e]).slice(0,32),to=(t,e,r)=>eo(t,e)+ps(r).slice(0,32),ro=(t,e,r)=>to("entry",t,[e,r]),Sr=(t,e,r,s)=>to("asset",t,[e,r,s]);var so=(t,e)=>"seen_"+ps([t,e]),hr=(t,e,r)=>e.startsWith(eo(t,r)),kt="__my_work_v1:";var He=48e3,gr=48e3,ms=128e3,re=512,xt=32,Ft=t=>typeof t=="string"&&/^__my_work_v\d+:/.test(t),Pt=t=>`(COALESCE(${t}, '') GLOB '__my_work_v[0-9]*:*'
  AND substr(${t}, 12, instr(substr(${t}, 12), ':') - 1) NOT GLOB '*[^0-9]*')`,ie=(t,e)=>D([t,e]),ye=(t,e,r,s=!1)=>Q(D({kind:t,key:e,value:s?null:r,deleted:s})),kd=new Set(["copy","story"]),Rr=t=>kd.has(t),x=t=>{throw new TypeError(`Shared My Work: ${t}`)},$t=(t,e,r)=>((typeof t!="string"||!t.trim()||t.length>e||t.includes("\0"))&&x(`invalid ${r}`),t);function Wt(t){return $t(t,128,"writer"),Buffer.byteLength(t,"utf8")>128&&x("writer exceeds canonical byte limit"),t}function rt(t,e){return(typeof t!="string"||!/^[a-z][a-z0-9_-]{0,47}$/.test(t))&&x("invalid kind"),$t(e,1024,"key"),ie(t,e)}var Le=t=>((typeof t!="string"||!/^[A-Za-z0-9_-]{43}$/.test(t))&&x("invalid hash"),t),tt=t=>Buffer.byteLength(t,"utf8"),Es=Symbol("verified-redaction-reference"),no=Symbol("verified-review-card"),oo=(t,e)=>t?.[no]===e,et=(t,e)=>{(!t||typeof t!="object"||Array.isArray(t)||Object.keys(t).length!==e.length||e.some(r=>!Object.hasOwn(t,r)))&&x("invalid fields")};function io({batchId:t,writer:e,kind:r,key:s,revision:n,base:o=null,value:i,deleted:a=!1}){Wt(e),$t(t,100,"batch"),rt(r,s),de(n,{positive:!0}),o!==null&&Le(o),typeof a!="boolean"&&x("invalid deletion flag"),r==="feed-seen"&&(a||i?.seenRevision!==n)&&x("invalid seen revision");let c=D(a?null:i);return tt(c)>He&&x("value exceeds byte limit"),{version:1,record:"entry",batch:t,writer:e,kind:r,key:s,revision:n,base:o,deleted:a,payload:c,hash:ye(r,s,a?null:i,a)}}var Ar=t=>{if(t[Es])return t[Es];let e=Object.fromEntries(["version","record","batch","writer","kind","key","revision","base","deleted","payload","hash"].map(r=>[r,t[r]]));return{kind:t.kind,key:t.key,revision:t.revision,hash:t.hash,entryHash:Q(D(e))}};function ao(t,{batchId:e,writer:r}){Wt(r),$t(e,100,"batch"),(!Array.isArray(t)||!t.length||t.length>re)&&x("invalid batch size");let s=new Set,n=[[]],o=2;for(let d of t){(d.batch!==e||d.writer!==r)&&x("entry belongs to another batch");let _=rt(d.kind,d.key);s.has(_)&&x("duplicate logical object in batch"),s.add(_);let u=Ar(d),E=tt(D(u));E+2>gr&&x("manifest reference exceeds byte limit");let l=n.at(-1);l.length&&o+1+E>gr&&(l=[],n.push(l),o=2),o+=(l.length?1:0)+E,l.push(u)}n.length>xt&&x("too many manifest parts");let i=n.map((d,_)=>{let u=D(d);return{version:1,record:"manifest",batch:e,writer:r,part:_,payload:u,hash:Q(u)}}),a=D(i.map(d=>d.hash)),c={version:1,record:"commit",batch:e,writer:r,count:t.length,payload:a,hash:Q(a)};return[...t.map(d=>({listName:`${kt}entry`,fields:d})),...i.map(d=>({listName:`${kt}manifest`,fields:d})),{listName:`${kt}commit`,fields:c}]}function Nr(t,e,{redactionReceipt:r=null}={}){if(!Ft(t.list_name))return null;if(!t.list_name.startsWith(kt))return{unsupported:!0};typeof t.fields=="string"&&tt(t.fields)>ms&&x("row exceeds byte limit");let s=typeof t.fields=="string"?JSON.parse(t.fields):t.fields;if(!s||s.version!==1)return{unsupported:!0};let n=t.origin_device_id??e;if(Wt(n),s.writer!==n&&x("writer does not match origin"),$t(s.batch,100,"batch"),Le(s.hash),t.list_name!==`${kt}${s.record}`&&x("record/list mismatch"),s.record==="entry"){et(s,["version","record","batch","writer","kind","key","revision","base","deleted","payload","hash"]),rt(s.kind,s.key),de(s.revision,{positive:!0}),s.base!==null&&Le(s.base),(typeof s.deleted!="boolean"||typeof s.payload!="string"||tt(s.payload)>He)&&x("invalid entry payload");let o=JSON.parse(s.payload);s.kind==="feed-seen"&&(s.deleted||o?.seenRevision!==s.revision)&&x("invalid seen revision"),(D(o)!==s.payload||s.deleted&&o!==null)&&x("entry hash mismatch");let i={...s,value:o};if(ye(s.kind,s.key,o,s.deleted)!==s.hash){let a=r;(!a||String(t.id)!==String(a.row_id)||t.origin_device_id!==a.origin_device_id||String(t.origin_local_id)!==a.origin_local_id||String(t.sync_rev)!==a.sync_rev||Q(D(s))!==a.stored_fields_hash)&&x("entry hash mismatch");let c=JSON.parse(a.original_ref_json),d=c?.domain==="stack-card-v1";d&&(et(c,["domain","ref"]),(s.kind!=="stack-card"||s.deleted||!o||typeof o!="object"||Array.isArray(o))&&x("invalid card disclosure"));let _=d?c.ref:c;et(_,["kind","key","revision","hash","entryHash"]),Le(_.hash),Le(_.entryHash),(_.kind!==s.kind||_.key!==s.key||_.revision!==s.revision||_.hash!==s.hash)&&x("redaction receipt does not match entry"),Object.defineProperty(i,Es,{value:_}),d&&Object.defineProperty(o,no,{value:s.key})}return i}if(s.record==="manifest"){et(s,["version","record","batch","writer","part","payload","hash"]),(!Number.isInteger(s.part)||s.part<0||s.part>=xt||typeof s.payload!="string"||tt(s.payload)>gr)&&x("invalid manifest");let o=JSON.parse(s.payload);(!Array.isArray(o)||!o.length||o.length>re||D(o)!==s.payload)&&x("invalid references");for(let i of o)et(i,["kind","key","revision","hash","entryHash"]),rt(i.kind,i.key),de(i.revision,{positive:!0}),Le(i.hash),Le(i.entryHash);return Q(s.payload)!==s.hash&&x("manifest hash mismatch"),{...s,refs:o}}if(s.record==="commit"){et(s,["version","record","batch","writer","count","payload","hash"]),(!Number.isInteger(s.count)||s.count<1||s.count>re||typeof s.payload!="string"||tt(s.payload)>gr)&&x("invalid commit");let o=JSON.parse(s.payload);return(!Array.isArray(o)||!o.length||o.length>xt||D(o)!==s.payload)&&x("invalid commit parts"),o.forEach(Le),Q(s.payload)!==s.hash&&x("commit hash mismatch"),{...s,parts:o}}x("unknown record type")}var lo=require("node:crypto"),M=require("zod");var fs=["seen","skip","approve"];var co=t=>t==="seen"||t==="approve",aE=[...fs,"undo","bookmark","follow-up","set-follow-up","seen-group","undo-group"],Ce="stack-card",xd=[Ce,"stack-part","stack-event","stack-group-part","stack-receipt"],Fd=new Set(xd),De=t=>Fd.has(t),Ts=12,Ht=160*1024,_o=t=>t.normalize("NFKC").toLowerCase();var Be=class extends Error{constructor(r,s){super(s);this.status=r}status},je=t=>(0,lo.createHash)("sha256").update(t).digest("hex"),Gt=t=>"weekly-"+je(t),Eo=/^weekly-[a-f0-9]{64}$/,Or=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,Ir=M.z.string().regex(/^[a-f0-9]{64}$/),Bt=M.z.string().regex(Or,"Use a UUID for this review action."),fe=M.z.string().regex(Eo,"Choose a card from your stack."),Te=M.z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),po=Te.max(864e13),nt=t=>M.z.string().trim().min(1).max(t).refine(e=>!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(e),"Use readable text."),gs=(t,e,r,s)=>nt(r).transform(n=>n.split(/\s+/u).join(" ")).refine(n=>n.split(" ").length>=t&&n.split(" ").length<=e,s+" needs "+t+"\u2013"+e+" words."),Ss=nt(64).transform(t=>t.split(/\s+/u).join(" ")),br=_o,ve=t=>"focus-"+je(br(t)),mo=M.z.string().regex(/^focus-[a-f0-9]{64}$/),uo=M.z.string().trim().max(4096).refine(t=>{if(!t.startsWith("https://")||/[\s\x00-\x1f\x7f\\]/u.test(t))return!1;try{let e=new URL(t);return e.protocol==="https:"&&e.hostname.includes(".")&&!e.username&&!e.password}catch{return!1}},"Use an original HTTPS link."),jt={key:nt(4096),focus:Ss,title:gs(3,5,120,"Title"),what:gs(10,15,360,"Description"),context:gs(10,15,360,"Context"),source:uo.optional(),preview:uo.optional()},hs=32e3,Rs=4,fo=200,Pd=["image/png","image/jpeg","image/webp"],$d=M.z.string().max(4*Math.ceil(Ht/3)+40);function To(t,e){if(!e||e.length>4*Math.ceil(Ht/3)||e.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(e))return null;let r=Buffer.from(e,"base64");return r.length>Ht||r.toString("base64")!==e?null:(t==="image/png"?r.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex")):t==="image/jpeg"?r.subarray(0,3).equals(Buffer.from("ffd8ff","hex")):r.toString("ascii",0,4)==="RIFF"&&r.toString("ascii",8,12)==="WEBP")?r:null}var Wd=M.z.strictObject({...jt,imageData:$d.optional(),excerpt:nt(16e3).optional()}).refine(t=>!!(t.source||t.preview||t.imageData||t.excerpt),"Include the original source, preview or an excerpt."),uE=M.z.strictObject({cards:M.z.array(Wd).min(1).max(Ts)});var go=M.z.strictObject({...jt,focus:Ss.or(st()),title:jt.title.or(st()),what:jt.what.or(st()),context:jt.context.or(st()),focusId:mo.optional(),contentId:Ir,createdAt:po,excerptParts:Te.max(Rs),imageParts:Te.max(Math.ceil(4*Math.ceil(Ht/3)/hs)),imageType:M.z.enum(Pd).nullable(),imageHash:Ir.nullable()}).refine(t=>t.imageType===null==(t.imageParts===0)&&t.imageHash===null==(t.imageParts===0)),Hd=go.refine(t=>!!(t.source||t.preview||t.excerptParts||t.imageParts));function st(){return nt(He).refine(t=>/<redacted type='[^']+'\/>/u.test(t))}var Bd=[M.z.strictObject({action:M.z.enum(fs),cardId:fe,expectedReviewId:Bt.nullable()}),M.z.strictObject({action:M.z.literal("undo"),cardId:fe,reviewId:Bt}),M.z.strictObject({action:M.z.literal("bookmark"),cardId:fe,saved:M.z.boolean(),revision:Te}),M.z.strictObject({action:M.z.literal("follow-up"),cardId:fe,body:nt(4e3)}),M.z.strictObject({action:M.z.literal("set-follow-up"),cardId:fe,followUpId:Bt,closed:M.z.boolean(),revision:Te}),M.z.strictObject({action:M.z.literal("seen-group"),focus:Ss.or(st()),cardId:fe.optional()}),M.z.strictObject({action:M.z.literal("undo-group"),groupId:Bt})],jd=M.z.discriminatedUnion("action",Bd);var Gd=jd.or(M.z.strictObject({action:M.z.literal("follow-up"),cardId:fe,body:st()})),Xd=M.z.strictObject({input:Gd,fingerprint:Ir,createdAt:po,order:Te.min(1),reviewerId:M.z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/).optional(),parts:Te.max(511),focusId:mo.optional()}).refine(t=>t.input.action==="approve"==!!t.reviewerId).refine(t=>t.parts===0&&t.focusId===void 0||t.input.action==="seen-group"),qd=M.z.array(M.z.strictObject({cardId:fe,previous:Bt.nullable()})).min(1).max(fo),Kd=M.z.strictObject({fingerprint:Ir,added:Te,existing:Te,firstId:fe}),So=/^(weekly-[a-f0-9]{64}):[a-f0-9]{64}:(excerpt|image):([0-6])$/,Lr=t=>So.exec(t)?.[2]==="image",Vd=/^([0-9a-f-]{36}):(0|[1-9]\d{0,2})$/;function ot(t,e,r,s=!1){switch(t){case"stack-card":{if(!Eo.test(e))return!1;if(s)return!0;let n=oo(r,e),o=(n?go:Hd).safeParse(r);return o.success&&(Gt(o.data.key)===e||n&&o.data.key===e)}case"stack-part":{let n=So.exec(e);return n?s?!0:typeof r=="string"&&!!r&&(n[2]==="image"?r.length<=hs&&r.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(r):Number(n[3])<Rs&&Buffer.byteLength(JSON.stringify(r))<=He):!1}case"stack-event":return Or.test(e)&&(s||Xd.safeParse(r).success);case"stack-receipt":return Or.test(e)&&(s||Kd.safeParse(r).success);case"stack-group-part":{let n=Vd.exec(e);return!!n&&Or.test(n[1])&&Number(n[2])<511&&(s||qd.safeParse(r).success)}default:return!1}}var ho="local_shared_work_redactions",Yd="shared_review_card_repair";function Ro(t,e=void 0){let r=Ie();if(e!==void 0&&We(e,r)!==e)throw new TypeError("Shared My Work: redaction would change a project identity");let s={...t};if(delete s.payload,D(We(s,r))!==D(s))throw new TypeError("Shared My Work: redaction would change a protocol identity");if(t.record!=="entry"&&D(We(JSON.parse(t.payload),r))!==t.payload)throw new TypeError("Shared My Work: redaction would change a manifest identity")}function Ao(t){try{return t.query("SELECT v FROM sync_state WHERE k=?").get(Yd)?.v??""}catch(e){if(/no such table/i.test(String(e.message)))return"";throw e}}function No(t,e){try{let r=e?t.query(`SELECT * FROM ${ho} WHERE row_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(e)):t.query(`SELECT * FROM ${ho}`).all();return new Map(r.map(s=>[String(s.row_id),s]))}catch(r){if(/no such table/i.test(String(r.message)))return new Map;throw r}}function Oo(t){return We(t,Ie())}var As=["feed-entry","feed-asset","feed-definition","feed-seen"],Jd=new Set(As),_e=t=>Jd.has(t);var Io=["write","declaration","attachment","publish"],bo=["image","pdf","video","audio","slides","document","web","text","spreadsheet","other"];var Lo=["origin-only","available","missing","denied","unsupported","failed","unresolved"];var yo=["observation","summary","prompt","work-state"];var ko=require("node:crypto");var Xt="list_name IN ('__my_work_v1:entry','__my_work_v1:manifest','__my_work_v1:commit')",G=(t,e="")=>`CASE WHEN json_valid(${e}fields) THEN json_extract(${e}fields,'$.${t}') END`,Ns=["group","progress","stack-event","stack-group-part","stack-card"],yr="("+[...As,...Ns].map(t=>"'"+t+"'").join(",")+")";function xo(t){t.query("SELECT count(*) FROM sqlite_master WHERE name IN ('work_feed_instruction_position','work_feed_group_members','work_feed_requests','work_feed_asset_names','work_feed_review_cards','work_feed_attention') HAVING count(*)=6").get()||t.transaction(()=>{if(t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_dirty'").get()){vo(t),Mo(t),wo(t),Uo(t),Do(t),Co(t);return}t.exec(`
      CREATE INDEX IF NOT EXISTS work_feed_batch_rows ON work_state_entries(${G("writer")},${G("batch")})
        WHERE ${Xt};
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
    `),vo(t),Mo(t),wo(t),Uo(t),Do(t),Co(t)}).immediate()}function Co(t){let r=t.query("PRAGMA table_info(work_feed_requests)").all().some(s=>s.name==="approval_by");r&&t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_attention'").get()||(r||t.exec(`ALTER TABLE work_feed_requests ADD COLUMN approval_asset TEXT;
    ALTER TABLE work_feed_requests ADD COLUMN approval_by TEXT;`),t.exec(`CREATE TABLE IF NOT EXISTS work_feed_delivery_reviews(asset TEXT PRIMARY KEY,card TEXT NOT NULL UNIQUE,reviewer TEXT) WITHOUT ROWID;
    CREATE VIEW IF NOT EXISTS work_feed_attention AS SELECT r.key,r.request,
      r.attention AND (r.approval_by IS NULL OR r.approval_by IS NOT d.reviewer) AS attention
      FROM work_feed_requests r LEFT JOIN work_feed_delivery_reviews d ON d.asset=r.approval_asset;
    INSERT OR IGNORE INTO work_feed_dirty(writer,batch)
      SELECT c.writer,c.batch FROM work_feed_heads h JOIN work_feed_candidates c
        ON c.kind=h.kind AND c.key=h.key AND c.source_id=h.source_id
      WHERE h.kind IN ('feed-entry','feed-asset') AND h.deleted=0;`))}function Do(t){if(t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_review_cards'").get())return;let r=!!t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_insert'").get()?"('stack-event','stack-group-part','stack-card')":yr;t.exec(`CREATE TABLE work_feed_review_cards(kind TEXT NOT NULL,key TEXT NOT NULL,target TEXT NOT NULL,
    PRIMARY KEY(kind,key,target)) WITHOUT ROWID;
    CREATE INDEX work_feed_reviews_by_target ON work_feed_review_cards(target,kind,key);
    DROP TRIGGER IF EXISTS work_feed_insert; DROP TRIGGER IF EXISTS work_feed_delete; DROP TRIGGER IF EXISTS work_feed_replace;`);let s=n=>`INSERT OR IGNORE INTO work_feed_dirty(writer,batch)
      SELECT ${G("writer",n+".")},${G("batch",n+".")}
      WHERE ${n}.${Xt} AND typeof(${G("writer",n+".")})='text' AND typeof(${G("batch",n+".")})='text'
      AND (EXISTS (SELECT 1 FROM work_state_entries WHERE ${Xt}
          AND ${G("writer")}=${G("writer",n+".")} AND ${G("batch")}=${G("batch",n+".")}
          AND list_name='__my_work_v1:entry' AND json_extract(fields,'$.kind') IN ${yr})
        OR EXISTS (SELECT 1 FROM work_feed_candidates WHERE writer=${G("writer",n+".")} AND batch=${G("batch",n+".")}))
      ON CONFLICT DO NOTHING;`;t.exec(`CREATE TRIGGER IF NOT EXISTS work_feed_insert AFTER INSERT ON work_state_entries BEGIN ${s("NEW")} END;
      CREATE TRIGGER IF NOT EXISTS work_feed_delete AFTER DELETE ON work_state_entries BEGIN ${s("OLD")} END;
      CREATE TRIGGER IF NOT EXISTS work_feed_replace AFTER UPDATE OF fields,list_name,origin_device_id,origin_local_id,sync_rev ON work_state_entries BEGIN ${s("OLD")} ${s("NEW")} END;
      INSERT OR IGNORE INTO work_feed_dirty(writer,batch)
        SELECT ${G("writer")},${G("batch")} FROM work_state_entries
        WHERE list_name='__my_work_v1:entry' AND json_valid(fields)
        AND json_extract(fields,'$.kind') IN ${r}
        AND typeof(${G("writer")})='text' AND typeof(${G("batch")})='text';`)}function vo(t){t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_requests'").get()||t.exec(`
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
  `)}function Mo(t){t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_group_members'").get()||t.exec(`CREATE TABLE work_feed_group_members(key TEXT NOT NULL,conversation TEXT NOT NULL,
      PRIMARY KEY(key,conversation)) WITHOUT ROWID;
    CREATE INDEX work_feed_member_groups ON work_feed_group_members(conversation,key);
    INSERT INTO work_feed_group_members
      SELECT h.key,m.value FROM work_feed_heads h JOIN work_state_entries e ON h.source_id=e.id,
        json_each(json_extract(e.fields,'$.payload'),'$.members') m WHERE h.kind='group' AND h.deleted=0;`)}function wo(t){t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_instruction_position'").get()||t.exec(`ALTER TABLE work_feed_spent_causes ADD COLUMN scope_digest TEXT;
    ALTER TABLE work_feed_spent_causes ADD COLUMN last_definition TEXT;
    CREATE UNIQUE INDEX work_feed_instruction_position ON work_feed_spent_causes(scope_digest) WHERE scope_digest IS NOT NULL`)}var Os=t=>(0,ko.createHash)("sha256").update(t).digest("hex");function Uo(t){if(t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_asset_names'").get())return;t.exec(`CREATE TABLE IF NOT EXISTS work_feed_asset_turns(key TEXT NOT NULL,request TEXT NOT NULL,slot TEXT NOT NULL,event_at INTEGER NOT NULL,
    PRIMARY KEY(key,request)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS work_feed_slot_versions ON work_feed_asset_turns(request,slot,event_at DESC);
    ALTER TABLE work_feed_asset_turns ADD COLUMN name_digest TEXT;
    CREATE INDEX work_feed_asset_names ON work_feed_asset_turns(request,name_digest,event_at DESC);`);let e=t.prepare(`
    SELECT h.key,m.value AS request,json_extract(e.fields,'$.payload')->>'$.outputSlot' AS slot,h.event_at,
      json_extract(e.fields,'$.payload')->>'$.title' AS title FROM work_feed_heads h JOIN work_state_entries e ON h.source_id=e.id,
      json_each(json_extract(e.fields,'$.payload'),'$.provenance') m
      WHERE h.kind='feed-asset' AND h.deleted=0 AND json_extract(m.value,'$.kind')='prompt'`),r=t.query("INSERT OR REPLACE INTO work_feed_asset_turns(key,request,slot,event_at,name_digest) VALUES(?,?,?,?,?)");try{for(let s of e.iterate())r.run(s.key,s.request,s.slot,s.event_at,Os(s.title))}finally{e.finalize()}}var zd={".png":"image",".jpg":"image",".jpeg":"image",".webp":"image",".gif":"image",".svg":"image",".mp4":"video",".mov":"video",".webm":"video",".pdf":"document",".docx":"document",".pptx":"deck",".key":"deck",".xlsx":"spreadsheet",".csv":"spreadsheet",".html":"page"};var Qd="mcp__codex_apps__github_create_pull_request";function Po(t){if(typeof t!="string")return null;try{let e=new URL(t.trim());return["http:","https:"].includes(e.protocol)&&!e.username&&!e.password?e.href:null}catch{return null}}var Fo=String.raw`(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|[^\s"';&|()]+)`,Zd=String.raw`(?:-[Cc]\s+${Fo}|--no-pager|-P|--no-optional-locks`+String.raw`|--(?:git-dir|work-tree)(?:=|\s+)${Fo}`+String.raw`|"--(?:git-dir|work-tree)=(?:[^"\\]|\\[\s\S])*"|'--(?:git-dir|work-tree)=[^']*')`,RE=String.raw`(?:^|[;&|(\n])\s*(?:rtk\s+)?(?:\/usr\/bin\/)?git(?:\s+${Zd})*\s+`;var AE=Object.keys(zd).map(t=>`files_modified LIKE '%${t}"%'`).join(" OR "),NE=`(tool_name IN ('Artifact', 'mcp__claude_ai_Notion__notion-create-pages', 'mcp__claude_ai_Claude_Docs__batch', 'mcp__claude_ai_Claude_Docs__create')
  OR tool_name LIKE '%chatgpt_space__create_page' OR tool_name LIKE '%sites__save_version_and_deploy%'
  OR tool_name = 'create_pull_request' OR tool_name GLOB '*__create_pull_request'
  OR tool_name = '${Qd}'
  OR (tool_name = 'Bash' AND tool_input LIKE '%gh pr create%'))`;var Is=require("node:fs"),qt=require("node:os"),ge=require("node:path");var e_=t=>{try{return(0,Is.realpathSync)(t)}catch{return t}},t_=[...new Set([(0,ge.resolve)((0,qt.tmpdir)()),e_((0,ge.resolve)((0,qt.tmpdir)())),"/tmp","/private/tmp"])],r_=(0,qt.homedir)(),JE=new Set(t_.map(t=>(0,ge.basename)(t)).filter(t=>t&&t!=="tmp"));var zE=[".claude",".codex",".gemini",".claude-mem",".cursor"].map(t=>(0,ge.join)(r_,t));function $o(t){return!t?.content_session_id||!t?.platform_source?null:JSON.stringify(["conversation",t.platform_source,t.content_session_id])}function Wo(t,e,r){if(!t||typeof t!="object"||Array.isArray(t)||Object.keys(t).length!==e.length||e.some(s=>!Object.hasOwn(t,s)))throw new TypeError(`${r} has an invalid shape.`)}function it(t,e,r,s=!1){if(typeof t!="string"||!s&&!t.trim()||t.length>e)throw new TypeError(`${r} must be ${s?"0":"1"}\u2013${e} characters.`);return t.trim()}function Ho(t,e){if(Wo(t,["title","summary","next","workstreams",...Object.hasOwn(t||{},"stage")?["stage"]:[]],"Human copy"),!Array.isArray(t.workstreams))throw new TypeError("workstreams must be an array.");let r=new Set(e.workstreams.map(o=>o.id));if(t.workstreams.length!==r.size)throw new TypeError("Every supplied workstream must appear exactly once.");let s=new Set,n=t.workstreams.map(o=>{if(Wo(o,["id","title","summary"],"Workstream copy"),!r.has(o.id)||s.has(o.id))throw new TypeError("Unknown or duplicate workstream id.");return s.add(o.id),{id:o.id,title:it(o.title,90,"Workstream title"),summary:it(o.summary,200,"Workstream summary")}});return{title:it(t.title,100,"Request title"),summary:it(t.summary,240,"Request summary"),next:it(t.next,160,"Next step",!0),...Object.hasOwn(t,"stage")?{stage:it(t.stage,40,"Stage",!0)}:{},workstreams:n}}var ai=require("node:net");var __="review",u_=t=>typeof t=="string"&&/^sr2_[a-f0-9]{64}$/.test(t);function Bo(t,e,r,s=!1){return t!==__||!u_(e)?!1:s?!0:!!(r&&typeof r=="object"&&!Array.isArray(r)&&Object.keys(r).length===5&&r.version===2&&r.requestId===e&&/^[a-f0-9]{64}$/.test(r.fingerprint??"")&&typeof r.checked=="boolean"&&Number.isSafeInteger(r.checkedAtEpoch)&&r.checkedAtEpoch>=0&&Number.isFinite(new Date(r.checkedAtEpoch).getTime()))}var jo=["shipped","in-progress","stalled","abandoned","unknown"];var at=["private","claude-mem-context","system_instruction","system-instruction","persisted-output","system-reminder"],l_=new Set(at),Go=/<([A-Za-z_][A-Za-z0-9_-]*)/y,Xo=/<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y;function E_(t){let e=Object.fromEntries(at.map(_=>[_,0]));if(!t.includes("<"))return{text:t,counts:e,total:0};let r=t.length,s=-1,n=new Map,o=[],i=0,a=0;for(;a<r;){if(t.charCodeAt(a)!==60){a+=1;continue}Xo.lastIndex=a;let _=Xo.exec(t);if(_){let E=_[1],l=n.get(E),p=l&&l.head<l.items.length?l.items[l.head]:void 0;p&&a>=p.attrEnd&&(l.head+=1,o.push([p.start,a+_[0].length]),e[E]+=1,i+=1),a+=_[0].length;continue}Go.lastIndex=a;let u=Go.exec(t);if(u&&l_.has(u[1])){let E=u[1],l=a+u[0].length;if(l>s){let O=t.indexOf(">",l);s=O===-1?r:O}let p={start:a,attrEnd:s},g=n.get(E);g?g.items.push(p):n.set(E,{items:[p],head:0}),a=l;continue}a+=1}o.sort((_,u)=>_[0]-u[0]);let c="",d=0;for(let[_,u]of o)_>d&&(c+=t.slice(d,_)),u>d&&(d=u);return c+=t.slice(d),{text:c,counts:e,total:i}}var qo=100;function p_(t){return m_(t,E_(t))}function m_(t,{text:e,counts:r,total:s}){return s>qo&&m.warn("SYSTEM","tag count exceeds limit",void 0,{tagCount:s,maxAllowed:qo,contentLength:t.length}),{stripped:Oe(e.trim(),Ie()).redacted,counts:r}}function Ge(t){return p_(t).stripped}var f_=["task-notification"],Tp=new RegExp(`^\\s*<(${f_.join("|")})\\b[^>]*>(?:(?!<\\1\\b|</\\1\\b)[\\s\\S])*</\\1>\\s*$`),gp=256*1024;var Ko=new RegExp("</?(?:"+at.join("|")+")(?![A-Za-z0-9_-])","iu");function bs(t){let e=t.join(`
`);return Ko.test(e.replace(/\s+/gu,""))||Ko.test(e)}var Vo=["met","unmet","inconclusive"];var R=require("zod");var Cs=t=>!/(?:[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\\]|[a-z][a-z0-9+.-]*:\/\/|(?:^|[\s('"=\x60])(?:~?\/|\.{1,2}\/|[a-z]:\/|\$\{?(?:HOME|USERPROFILE)\}?\/)|(?:token|secret|password|api[_-]?key|signature)\s*=\s*\S)/iu.test(t)&&Oe(t,{enabled:!0,genericEnabled:!0}).redacted===t,Me=t=>R.z.string().min(1).max(t).refine(e=>e.trim().length>0&&Cs(e));var X=R.z.string().min(1).max(200).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/).refine(Cs),dt=X.refine(t=>!/^(?:unknown|unattributed|you)$/i.test(t)),T_=R.z.string().min(1).max(200).regex(/^[\w.-]+(?:\/[\w.-]+)?$/).refine(t=>t.split("/").every(e=>e!=="."&&e!=="..")&&Cs(t));var g_=48,ae=R.z.string().min(1).max(20).regex(/^[1-9][0-9]*$/).refine(t=>t.length<20||t<="18446744073709551615"),Yo=R.z.number().int().nonnegative().max(864e13),Ds=R.z.string().regex(/^entry_[a-f0-9]{64}$/),Kt=R.z.string().regex(/^asset_[a-f0-9]{64}$/),Vt=R.z.string().regex(/^definition_[a-f0-9]{64}$/),Jo=R.z.string().regex(/^g_[a-f0-9]{12}$/),S_=R.z.string().max(440).refine(t=>{try{let e=JSON.parse(t);return Array.isArray(e)&&e.length===3&&e[0]==="conversation"&&X.safeParse(e[1]).success&&X.safeParse(e[2]).success&&JSON.stringify(e)===t}catch{return!1}}),ct=t=>R.z.array(t).max(64).refine(e=>new Set(e).size===e.length),vs=R.z.strictObject({projectIds:ct(T_),agentIds:ct(dt),personIds:ct(dt),focusIds:ct(X),instructionIds:ct(Vt)}),zo=R.z.strictObject({kind:R.z.enum(yo),device:X,row:ae}),Qo=R.z.strictObject({kind:R.z.literal("session"),conversation:S_}),Zo=R.z.string().regex(/^[a-zA-Z0-9_-]{43}$/),ei=R.z.strictObject({kind:R.z.literal("group"),key:Jo,revision:ae,valueHash:Zo.optional()}),Ls={kind:R.z.literal("progress"),key:Jo,revision:ae},ti=R.z.union([zo,Qo,ei,R.z.strictObject({...Ls,valueHash:Zo.optional()}),R.z.strictObject({...Ls,facet:R.z.literal("milestone"),index:R.z.number().int().min(0).max(99)}),R.z.strictObject({...Ls,facet:R.z.literal("outcome")}),R.z.strictObject({kind:R.z.literal("rule"),key:R.z.string().regex(/^(?:own|pref)_[a-f0-9]{12}$/),revision:ae,device:X,row:ae}),R.z.strictObject({kind:R.z.literal("asset"),key:Kt})]);var Cr=(t=0)=>R.z.array(ti).min(t).max(g_).refine(e=>new Set(e.map(D)).size===e.length),h_=R.z.strictObject({id:Ds,originDeviceId:X,cause:X,purpose:R.z.literal("general").or(Vt),createdAt:Yo,authorId:dt.optional(),headline:Me(200),body:Me(2400),request:R.z.union([zo.refine(t=>t.kind==="prompt"||t.kind==="summary"||t.kind==="work-state"),Qo,ei]),evidence:Cr(1),assetIds:ct(Kt),scopes:vs,ownerDirections:R.z.array(R.z.strictObject({source:R.z.strictObject({kind:R.z.literal("prompt"),device:X,row:ae}),revision:ae})).max(12).optional(),deliveryFacts:R.z.array(R.z.strictObject({assetId:Kt,digest:R.z.string().regex(/^[a-f0-9]{64}$/)})).min(1).max(12).optional(),definitionGrants:R.z.array(R.z.strictObject({id:Vt,revision:ae,valueHash:R.z.string().regex(/^[A-Za-z0-9_-]{43}$/)})).max(16).refine(t=>new Set(t.map(e=>e.id)).size===t.length).optional(),ownerAction:R.z.strictObject({approvalBy:dt.optional(),text:Me(480),evidence:Cr(1)}).optional(),continuation:ti.optional()}).refine(t=>!t.ownerDirections||t.ownerDirections.every(({source:e})=>e.device===t.originDeviceId&&t.evidence.some(r=>r.kind==="prompt"&&r.device===e.device&&r.row===e.row))).refine(t=>!t.deliveryFacts||t.deliveryFacts.every(e=>t.assetIds.includes(e.assetId))).refine(t=>t.purpose==="general"||t.scopes.instructionIds.includes(t.purpose)),R_=R.z.strictObject({id:Kt,originDeviceId:X,producerId:X.optional(),captureSignal:R.z.enum(Io).optional(),sourceEventId:X,outputSlot:X,version:X,title:Me(240),assetType:R.z.enum(bo),eventAt:Yo,provenance:Cr(),scopes:vs,contentHash:R.z.string().regex(/^[a-f0-9]{64}$/).optional(),representation:R.z.strictObject({id:X,recipe:X}).optional(),inspection:R.z.strictObject({request:R.z.strictObject({kind:R.z.literal("prompt"),device:X,row:ae}),requestRevision:ae,requestHash:R.z.string().regex(/^[a-f0-9]{64}$/),assetVersion:X,inspectedHash:R.z.string().regex(/^[a-f0-9]{64}$/).optional(),deliveredToLibrary:R.z.boolean(),findings:R.z.array(R.z.strictObject({criterion:Me(240),result:R.z.enum(Vo),evidence:Me(320)})).min(1).max(16)}).optional(),availability:R.z.enum(Lo),failureReason:Me(320).optional(),inspectionRefs:Cr()}).refine(t=>{let e=t.inspection;return e&&(bs(e.findings.flatMap(r=>[r.criterion,r.evidence]))||e.assetVersion!==t.version||e.request.device!==t.originDeviceId||!t.provenance.some(r=>D(r)===D(e.request))||e.inspectedHash&&e.inspectedHash!==t.representation?.id||!e.inspectedHash&&(e.deliveredToLibrary||e.findings.some(r=>r.result==="met")))?!1:t.availability==="available"||t.availability==="origin-only"?t.failureReason===void 0:t.representation===void 0&&(t.availability!=="failed"||t.failureReason!==void 0)}),ys=R.z.strictObject({id:Vt,ownerId:dt,instruction:Me(2400),scopes:vs}),Cp=ys.pick({instruction:!0,scopes:!0}).extend({instruction:ys.shape.instruction.refine(t=>!bs([t]))}),A_=R.z.strictObject({readerId:dt,entryId:Ds,seenRevision:ae});function ri(t,e,r,s,n){if(s&&r!==null)return!1;switch(t){case"feed-entry":{if(!Ds.safeParse(e).success||n!==void 0&&!hr("entry",e,n))return!1;if(s)return!0;let o=h_.safeParse(r);return o.success&&o.data.id===e&&(n===void 0||o.data.originDeviceId===n)&&ro(o.data.originDeviceId,o.data.cause,o.data.purpose)===e}case"feed-asset":{if(!Kt.safeParse(e).success||n!==void 0&&!hr("asset",e,n))return!1;if(s)return!0;let o=R_.safeParse(r);return o.success&&o.data.id===e&&(n===void 0||o.data.originDeviceId===n)&&Sr(o.data.originDeviceId,o.data.sourceEventId,o.data.outputSlot,o.data.version)===e}case"feed-definition":{if(!Vt.safeParse(e).success)return!1;if(s)return!0;let o=ys.safeParse(r);return o.success&&o.data.id===e&&hr("definition",e,o.data.ownerId)}case"feed-seen":{if(s)return!1;let o=A_.safeParse(r);return o.success&&e===so(o.data.readerId,o.data.entryId)}}}var N_={observation:"observations",summary:"session_summaries",prompt:"user_prompts","work-state":"work_state_entries"};var H=t=>!!(t&&typeof t=="object"&&!Array.isArray(t)),Xe=t=>{try{let e=JSON.parse(t);return Array.isArray(e)&&e.length===3&&e[0]==="conversation"&&e.slice(1).every(r=>typeof r=="string"&&r.length>0)}catch{return!1}},Ms=t=>H(t)&&Object.hasOwn(N_,t.kind)&&typeof t.device=="string"&&t.device.length>0&&/^\d+$/.test(t.row??"");function ks(t){let e=Po(t);if(!e)return null;let r=new URL(e),s=r.hostname.replace(/^\[|\]$/g,"").replace(/\.$/,"").toLowerCase();if((0,ai.isIP)(s)||!s.includes(".")||/(?:^|\.)(?:localhost|local|lan|internal|home|test|invalid)$/.test(s))return null;let n;try{n=decodeURIComponent(r.pathname)}catch{return null}if(/(?:^|\/)(?:api\/(?:media|work-view|deliverables)|private)(?:\/|$)/i.test(n)||/\/storage\/v1\/object\/(?:sign|authenticated)(?:\/|$)/i.test(n))return null;let o=a=>{let c=a.replace(/([A-Z]+)([A-Z][a-z])/g,"$1_$2").replace(/([a-z0-9])([A-Z])/g,"$1_$2").toLowerCase().replace(/[^a-z0-9]+/g,"_"),d=c.replace(/_/g,"");return/(?:^|_)(?:token|signature|sig|credential|secret|password|key|auth|authorization|policy|expires|expiry|expiration)(?:$|_)/.test(c)||/^(?:xamz|xgoog|awsaccesskeyid$|googleaccessid$|accesskeyid$)/.test(d)||/(?:token|signature|credential|secret|password|authorization|policy|expires|expiry|expiration|(?:api|access|private|signing|client|service|account|session)key)$/.test(d)},i=new URLSearchParams(r.hash.slice(1));for(let a of[r.searchParams,i])for(let[c,d]of a)if(o(c)||/^(?:path|file|filename|source)$/i.test(c)&&xs(d)===null)return null;return e}function xs(t){return typeof t!="string"||t.length>2e3||/^(?:[\\/]|~(?:[\\/]|$)|[a-z]:|\.{1,2}[\\/]|file:|\$(?:HOME|USERPROFILE)(?:[\\/]|$)|\$\{(?:HOME|USERPROFILE)\}|%(?:HOME|USERPROFILE)%)/i.test(t.trim())||t.includes("\\")||/[\u0000-\u001f]/.test(t)?null:t}var O_=new Set(["__proto__","constructor","prototype","path","bucketPath","sourcePath","bucket_path","source_path","pid","lock","objectKey","object_key","tool_input","tool_response","toolInput","toolResponse","raw","token","apiKey","api_key","authorization"]),w=(t,e=12e3)=>typeof t=="string"&&t.length<=e,N=(t,e)=>t==null||e(t),Se=t=>w(t,40)&&Number.isFinite(Date.parse(t)),we=t=>typeof t=="number"&&t>=0&&Number.isFinite(new Date(t).getTime()),q=(t,e,r=512)=>Array.isArray(t)&&t.length<=r&&t.every(e),I_=["directive","correction","praise","frustration"],b_=t=>H(t)&&w(t.quote,4e3)&&N(t.at,Se),si=t=>H(t)&&w(t.preference,2e3)&&N(t.kind,e=>I_.includes(e))&&N(t.quotes,e=>q(e,b_,100))&&N(t.quote,e=>w(e,4e3))&&N(t.at,Se);function ws(t,e=0){return e>16?!1:t==null||typeof t=="boolean"||typeof t=="string"?!0:typeof t=="number"?Number.isFinite(t):Array.isArray(t)?t.every(r=>ws(r,e+1)):H(t)&&Object.entries(t).every(([r,s])=>!O_.has(r)&&ws(s,e+1)&&(!["url","fileUrl"].includes(r)||N(s,n=>!!ks(n)))&&(!["project","projectRoot"].includes(r)||N(s,n=>xs(n)!==null)))}var Us=t=>q(t,e=>typeof e=="string"||H(e),100),L_=t=>H(t)&&["landed","usage","value"].every(e=>N(t[e],r=>H(r)&&w(r.text,4e3)&&N(r.evidence,Us)))&&["regressions","changes"].every(e=>N(t[e],r=>q(r,s=>H(s)&&N(s.text,n=>w(n,4e3))&&N(s.what,n=>w(n,4e3))&&N(s.why,n=>w(n,4e3)),100))),ni=t=>typeof t=="string"&&/^[a-f0-9]{7,64}$/i.test(t),y_=t=>w(t,1024)&&t.length>0&&!t.startsWith("/")&&!/[\s\\\x00-\x1f\x7f~^:?*\[]|\.\.|@\{/.test(t),C_=t=>w(t,256)&&/^[\w.-]+\/[\w.-]+$/.test(t)&&!t.split("/").some(e=>e==="."||e===".."),D_=t=>H(t)&&w(t.kind,80)&&w(t.title,2e3)&&N(t.atEpoch,we)&&N(t.sha,ni)&&N(t.branch,y_)&&N(t.repo,C_)&&N(t.heads,e=>q(e,ni,100))&&(t.availability==="origin-only"?/^local_[a-f0-9]{64}$/.test(t.productId??"")&&w(t.originDeviceId,2e3)&&t.originDeviceId.length>0&&t.url==null&&t.fileUrl==null:t.availability==null&&!!ks(t.url));function Yt(t,e,r,s=!1,n=void 0){if(_e(t))return ri(t,e,r,s,n);if(De(t))return ot(t,e,r,s);if(t==="review")return Bo(t,e,r,s);let o=/^g_[a-f0-9]{12}$/.test(e);if(!(t==="group"||t==="progress"?o:t==="story"?e==="current":["ignored","provenance"].includes(t)?Xe(e):["refresh","copy","exclusion"].includes(t))||n!==void 0&&t==="refresh"&&e!==n)return!1;if(n!==void 0&&t==="exclusion"){let a;try{a=JSON.parse(e)}catch{return!1}if(!Ms(a)||a.kind!=="prompt"||a.device!==n)return!1}if(s)return!0;if(!ws(r))return!1;if(t==="ignored")return w(r,48e3);if(!H(r))return!1;if(t==="group")return H(r.group)&&w(r.group.title,120)&&r.group.title.trim().length>0&&Xe(r.group.anchor)&&q(r.members,Xe)&&r.members.length>0&&new Set(r.members).size===r.members.length&&r.members.includes(r.group.anchor)&&N(r.group.projectRoot,a=>w(a,2e3))&&N(r.group.rootNamed,a=>typeof a=="boolean")&&N(r.group.product,a=>w(a,48e3))&&N(r.group.anchorAsk,a=>H(a)&&w(a.text,2e3)&&N(a.atEpoch,we))&&N(r.group.links,a=>q(a,c=>H(c)&&w(c.kind,80)&&w(c.evidence,48e3)&&q(c.conversations,Xe)))&&N(r.suggestions,a=>H(a)&&Object.entries(a).every(([c,d])=>Xe(c)&&H(d)&&d.requestId===e&&N(d.confidence,_=>typeof _=="number"&&_>=0&&_<=1)&&N(d.evidence,_=>w(_,4e3))&&N(d.status,_=>["open","joined","declined","dismissed"].includes(_))));if(t==="progress")return r.groupId===e&&jo.includes(r.state)&&Number.isInteger(r.percent)&&r.percent>=0&&r.percent<=100&&["summary","narrative","title"].every(a=>N(r[a],c=>w(c,12e3)))&&["startedAt","shippedAt","lastActivityAt","reviewedThrough","checkedAt","changedAt"].every(a=>N(r[a],Se))&&N(r.milestones,a=>q(a,c=>H(c)&&w(c.text,4e3)&&N(c.at,Se)&&N(c.evidence,Us),100))&&N(r.preferences,a=>q(a,si,100))&&N(r.readings,a=>q(a,c=>H(c)&&Se(c.at)&&Number.isInteger(c.percent)&&c.percent>=0&&c.percent<=100,100))&&N(r.reviewedConversations,a=>q(a,Xe))&&N(r.coercedFields,a=>q(a,c=>w(c,200)))&&N(r.evidence,Us)&&N(r.outcome,L_)&&N(r.ownerMove,a=>H(a)&&w(a.what,200)&&a.what.trim().length>0&&N(a.since,Se));if(t==="story")return N(r.narrative,a=>w(a,48e3))&&q(r.preferences,si,100)&&N(r.ruleMergePairs,a=>q(a,c=>typeof c=="string"&&/^pref_[a-f0-9]{12}:pref_[a-f0-9]{12}$/.test(c),20))&&N(r.writtenAt,Se)&&N(r.generatedAt,a=>Se(a)||we(a))&&N(r.source,a=>w(a,80));if(t==="refresh")return r.originDeviceId===e&&["idle","running","ok","failed","waiting-for-agent"].includes(r.state)&&["reason","agent","result"].every(a=>N(r[a],c=>w(c,12e3)))&&["startedAt","finishedAt","checkedAt"].every(a=>N(r[a],Se));if(t==="exclusion"){let a;try{a=JSON.parse(e)}catch{return!1}return Ms(r.ref)&&r.ref.kind==="prompt"&&["kind","device","row"].every(c=>a?.[c]===r.ref[c])&&(r.conversation==null||Xe(r.conversation))&&(r.opening==null||typeof r.opening=="boolean")}if(t==="provenance")return $o(r.session)===e&&H(r.session)&&["project","platform_source","content_session_id","memory_session_id","custom_title","status"].every(a=>N(r.session[a],c=>w(c,2e3)))&&N(r.session.user_prompt,a=>w(a,1200))&&["started_at_epoch","completed_at_epoch"].every(a=>N(r.session[a],we))&&q(r.attributions,a=>H(a)&&Ms(a.work)&&a.work.kind==="work-state"&&N(a.agentId,c=>w(c,256))&&N(a.agentType,c=>w(c,256))&&N(a.promptNumber,c=>Number.isInteger(c)&&c>=0)&&N(a.atEpoch,we))&&q(r.products,a=>D_(a)&&(a.availability!=="origin-only"||n===void 0||a.originDeviceId===n))&&q(r.launches,a=>H(a)&&w(a.agent_id,256)&&N(a.status,c=>w(c,80))&&N(a.is_async,c=>typeof c=="boolean"||c===0||c===1)&&N(a.description,c=>w(c,160))&&N(a.created_at_epoch,we))&&q(r.activity,a=>H(a)&&N(a.agent_id,c=>w(c,256))&&N(a.last_epoch,we));if(t==="copy"){if(!/^[a-f0-9]{64}$/.test(r.fingerprint??"")||!H(r.copy)||!N(r.generatedAt,we))return!1;try{return Ho(r.copy,{workstreams:r.copy.workstreams}),!0}catch{return!1}}return!1}function Fs(t){return D(t.kind==="group"?{kind:t.kind,key:t.key}:t)}var _i=require("node:crypto");var M_=t=>je(JSON.stringify(["review-request",t])).slice(0,30);function ci(t){let e=new Map(t.map(r=>[M_(r.id),r]));return(r,s)=>{let n=/^weekly-(a[12])([a-f0-9]{30})[a-f0-9]{32}$/.exec(r),o=n&&e.get(n[2]);if(!o)return;let i=n[1]==="a1";return{id:r,key:r,historical:!0,requestId:o.id,createdAt:s,...i&&{category:"decision"},title:o.title||(i?"Decision":"Deliverable"),focus:o.focus,focusId:ve(o.focus),context:o.focus,what:i?"This decision is no longer waiting for review.":"This link is no longer listed on the request."}}}var qe=(t,e)=>t<e?-1:t>e?1:0,_t=(t,e)=>t+"/"+e,ui=(t,e,r,s)=>t+":"+e+":"+r+":"+s,Jt=()=>new Be(409,"This review changed. Refresh the stack and try again."),Dr=()=>new Be(404,"This item is no longer in your review stack.");function w_(t){let e=new Map;for(let r of t){if(!De(r.kind)||!(r.valueOmitted===!0&&r.kind==="stack-part"&&Lr(r.key))&&!ot(r.kind,r.key,r.value,r.deleted))continue;let n=_t(r.kind,r.key),o=e.get(n);(!o||(Ut(r.revision,o.revision)||qe(r.writer??"",o.writer??"")||qe(r.batchId??"",o.batchId??""))>0)&&e.set(n,r)}return[...e.values()]}function U_(t){let e=w_(t),r=new Map(e.map(n=>[_t(n.kind,n.key),n]));return{winners:e,rows:r,get:(n,o)=>{let i=r.get(_t(n,o));return i&&!i.deleted?i.value:void 0}}}function di(t,e,r,s){let n=[],o=s==="image"?r.imageParts:r.excerptParts;for(let i=0;i<o;i++){let a=t.get("stack-part",ui(e,r.contentId,s,i));if(typeof a!="string")return null;n.push(a)}return n}function k_(t,e,r,s){let{contentId:n,excerptParts:o,imageParts:i,imageType:a,imageHash:c,...d}=r,_={...d,id:e,focusId:r.focusId??ve(r.focus)};if(o){let u=di(t,e,r,"excerpt");if(!u)return null;_.excerpt=u.join("")}if(i&&a&&c)if(s.thumbnailUrl){for(let u=0;u<i;u++){let E=t.rows.get(_t("stack-part",ui(e,n,"image",u)));if(!E||E.deleted)return null}_.preview=s.thumbnailUrl(e,c)}else{let u=di(t,e,r,"image");if(!u)return null;let E=u.join("");if(je(E)!==c||!To(a,E))return null;_.imageData="data:"+a+";base64,"+E}return _}function x_(t,e,r,s=!1){if(!r)return t;let n={...t,key:r(t.key)===t.key?t.key:e,focus:r(t.focus),title:r(t.title),what:r(t.what),context:r(t.context)};return t.excerpt!==void 0&&(n.excerpt=r(t.excerpt)),t.source!==void 0&&r(t.source)!==t.source&&delete n.source,!s&&t.preview!==void 0&&r(t.preview)!==t.preview&&delete n.preview,n}function F_(){return{cards:new Map,reviews:new Map,bookmarks:new Map,followUps:new Map,groups:new Map,clock:0}}function P_(t,e){let r=je(t+":"+e);return r.slice(0,8)+"-"+r.slice(8,12)+"-4"+r.slice(13,16)+"-8"+r.slice(17,20)+"-"+r.slice(20,32)}function vr(t,e,r){let s=t.reviews.get(e);if(s?.groupId){let n=t.groups.get(s.groupId);n&&n.summary.activeCount--}r?t.reviews.set(e,r):t.reviews.delete(e)}function $_(t,e,r,s,n,o,i=!1,a){if(r.action!=="seen-group"&&"cardId"in r&&!t.cards.has(r.cardId))throw Dr();switch(r.action){case"approve":case"seen":case"skip":{if(!i&&t.cards.get(r.cardId)?.historical)throw Dr();let c=t.reviews.get(r.cardId);if(r.action==="approve"&&(!a||!t.cards.get(r.cardId)?.canApprove))throw Dr();if((c?.id??null)!==r.expectedReviewId||c?.action==="approve"||c?.action==="seen"&&r.action!=="approve")throw Jt();vr(t,r.cardId,{id:e,cardId:r.cardId,action:r.action,createdAt:s,...a&&{reviewerId:a}});break}case"undo":{if(t.reviews.get(r.cardId)?.id!==r.reviewId)throw Jt();vr(t,r.cardId);break}case"bookmark":{let c=t.bookmarks.get(r.cardId);if((c?.revision??0)!==r.revision)throw Jt();c?.saved!==r.saved&&t.bookmarks.set(r.cardId,{cardId:r.cardId,saved:r.saved,revision:r.revision+1});break}case"follow-up":t.followUps.set(e,{id:e,cardId:r.cardId,body:r.body,createdAt:s,closedAt:null,revision:1});break;case"set-follow-up":{let c=t.followUps.get(r.followUpId);if(!c||c.cardId!==r.cardId)throw Dr();if(c.revision!==r.revision)throw Jt();c.closedAt!==null!==r.closed&&t.followUps.set(c.id,{...c,closedAt:r.closed?s:null,revision:c.revision+1});break}case"seen-group":{let c=new Map,d=o?void 0:n.map(E=>t.cards.get(E.cardId)).find(E=>E&&br(E.focus)===br(r.focus)),_=o??d?.focusId??ve(r.focus),u=r.focus;for(let E of n){let l=t.cards.get(E.cardId),p=t.reviews.get(E.cardId);!l||l.focusId!==_&&!(i&&l.requestId&&o)||(p?.id??null)!==E.previous||co(p?.action)||(o&&l.focusId===_&&(u=l.focus),c.set(l.id,p),vr(t,l.id,{id:P_(e,l.id),cardId:l.id,groupId:e,action:"seen",createdAt:s}))}if(i&&n.length&&n.every(E=>!t.cards.has(E.cardId)))break;t.groups.set(e,{summary:{id:e,focus:u,focusId:_,createdAt:s,count:c.size,activeCount:c.size},displaced:c});break}case"undo-group":{let c=t.groups.get(r.groupId);if(!c)throw Jt();for(let[d,_]of c.displaced)t.reviews.get(d)?.groupId===r.groupId&&vr(t,d,_);t.groups.delete(r.groupId);break}}}function W_(t,e){let r=F_(),s=[];for(let c of t.winners)if(!c.deleted)if(c.kind===Ce){let d=k_(t,c.key,c.value,e);d&&r.cards.set(d.id,d)}else c.kind==="stack-event"&&s.push({id:c.key,value:c.value});for(let c of e.automaticCards??[]){if(t.rows.get(_t(Ce,c.id))?.deleted)continue;let d=r.cards.get(c.id);r.cards.set(c.id,d?{...d,...c.requestId&&{requestId:c.requestId},...c.localSource&&{localSource:c.localSource},...c.localPreview&&{localPreview:c.localPreview}}:c)}let n=ci((e.automaticSources??[]).filter(c=>!e.redactText||e.redactText(c.id)===c.id)),o=new Set;function i(c,d){if(r.cards.has(c)||t.rows.has(_t(Ce,c)))return;let _=n(c,d);_&&(r.cards.set(c,_),o.add(c))}s.sort((c,d)=>c.value.order-d.value.order||qe(c.id,d.id));for(let{id:c,value:d}of s){r.clock=Math.max(r.clock,d.order);let _=[],u=!0;for(let E=0;E<d.parts;E++){let l=t.get("stack-group-part",c+":"+E);if(!l){u=!1;break}_.push(...l)}if(u){"cardId"in d.input&&d.input.cardId&&i(d.input.cardId,d.createdAt);for(let E of _)i(E.cardId,d.createdAt);try{$_(r,c,d.input,d.createdAt,_,d.focusId,!0,d.reviewerId)}catch(E){if(!(E instanceof Be))throw E}}}let a=new Set([...r.followUps.values()].map(c=>c.cardId));for(let c of o)!r.reviews.has(c)&&!r.bookmarks.get(c)?.saved&&!a.has(c)&&r.cards.delete(c);return r}function li(t,e={}){let r=U_(t),s=W_(r,e),n=(0,_i.createHash)("sha256");for(let d of[...r.winners].sort((_,u)=>qe(_.kind,u.kind)||qe(_.key,u.key)))n.update(D([d.kind,d.key,d.hash,d.revision,d.valueHash??d.hash]));let o=(d,_)=>_.createdAt-d.createdAt||qe(d.id,_.id),i=[...s.cards.values()].sort(o).map(d=>{let _=r.get(Ce,d.id),u=x_(d,d.id,e.redactText,!!e.thumbnailUrl&&!!_?.imageParts);if(e.redactText)for(let E of["requestId","localSource","localPreview"]){let l=u[E];l&&e.redactText(l)!==l&&delete u[E]}return u}),a=[...s.followUps.values()].sort(o).map(d=>e.redactText?{...d,body:e.redactText(d.body)}:d),c=[...s.groups.values()].map(d=>d.summary).sort(o).map(d=>e.redactText?{...d,focus:e.redactText(d.focus)}:d);for(let{imageData:d,preview:_,...u}of i){let E=r.get(Ce,u.id),l=E?.imageParts?E.preview:_;l!==void 0&&(!e.redactText||e.redactText(l)===l)&&n.update(D(l)),n.update(D(u))}for(let d of a)n.update(D([d.id,d.body]));for(let d of c)n.update(D([d.id,d.focus]));return{revision:n.digest("hex"),cards:i,reviews:[...s.reviews.values()].sort(o),bookmarks:[...s.bookmarks.values()].sort((d,_)=>qe(d.cardId,_.cardId)),followUps:a,groups:c}}var Sm=512*1024;function Ps(t){let e=t.inspection,r="auto-file:"+t.id+(e?":"+e.requestRevision+":"+e.requestHash:""),s=t.scopes.projectIds[0]??"My Work";return{id:Gt(r),key:r,title:t.title,focus:s,focusId:ve(s),what:"A verified viewing copy is ready for review.",context:"Captured during this request.",createdAt:t.eventAt,...e&&{canApprove:!0,findings:e.findings}}}function Ei(t,e){let r=Ps(e);if(t.query("SELECT 1 FROM work_feed_heads WHERE kind='stack-card' AND key=?").get(r.id))return;let n=t.query(`
    WITH groups(id) AS MATERIALIZED (
      SELECT DISTINCT substr(key,1,36) FROM work_feed_review_cards WHERE target=? AND kind='stack-group-part'
    ), related(kind,key) AS (
      SELECT kind,key FROM work_feed_review_cards WHERE target=? AND kind='stack-event'
      UNION SELECT 'stack-event',id FROM groups
      UNION SELECT r.kind,r.key FROM groups g JOIN work_feed_review_cards r ON r.target=g.id AND r.kind='stack-event'
      UNION SELECT h.kind,h.key FROM groups g JOIN work_feed_heads h ON h.kind='stack-group-part'
        AND h.key>=g.id||':' AND h.key<g.id||';'
    )
    SELECT h.kind,h.key,e.fields FROM related r JOIN work_feed_heads h ON h.kind=r.kind AND h.key=r.key
      JOIN work_state_entries e ON e.id=h.source_id WHERE h.deleted=0`).all(r.id,r.id).map(o=>{let{payload:i,revision:a,hash:c}=JSON.parse(o.fields);return{kind:o.kind,key:o.key,value:JSON.parse(i),hash:c,revision:a,deleted:!1}});return li(n,{automaticCards:[r]}).reviews.find(o=>o.cardId===r.id&&o.action==="approve")?.reviewerId}var H_=t=>_e(t)||Ns.includes(t);function pi(t,e,r){t.query(`INSERT OR IGNORE INTO temp.work_feed_changed_reviews SELECT target FROM work_feed_review_cards
    WHERE kind=? AND key=?`).run(e,r),t.query("INSERT OR IGNORE INTO temp.work_feed_changed_reviews VALUES(?)").run(e==="stack-group-part"?r.split(":")[0]:r)}function B_(t){t.exec(`INSERT OR IGNORE INTO temp.work_feed_changed_reviews
    SELECT p.target FROM temp.work_feed_changed_reviews g JOIN work_feed_review_cards p
    ON p.kind='stack-group-part' AND p.key>=g.target||':' AND p.key<g.target||';'`);let e=t.prepare(`SELECT d.asset,json_extract(e.fields,'$.payload') AS payload
    FROM temp.work_feed_changed_reviews t CROSS JOIN work_feed_delivery_reviews d ON d.card=t.target
    JOIN work_feed_heads h ON h.kind='feed-asset' AND h.key=d.asset JOIN work_state_entries e ON e.id=h.source_id`),r=t.query("UPDATE work_feed_delivery_reviews SET reviewer=? WHERE asset=?");try{for(let s of e.iterate())r.run(Ei(t,JSON.parse(s.payload))??null,s.asset)}finally{e.finalize()}t.exec("DELETE FROM temp.work_feed_changed_reviews")}function j_(t,e,r){(e==="stack-event"||e==="stack-group-part")&&(pi(t,e,r),t.query("DELETE FROM work_feed_review_cards WHERE kind=? AND key=?").run(e,r)),e==="stack-card"&&t.query("INSERT OR IGNORE INTO temp.work_feed_changed_reviews VALUES(?)").run(r),e==="feed-asset"&&(t.query("DELETE FROM work_feed_delivery_reviews WHERE asset=?").run(r),t.query("DELETE FROM work_feed_asset_turns WHERE key=?").run(r)),e==="group"&&t.query("DELETE FROM work_feed_group_members WHERE key=?").run(r),e==="feed-entry"&&t.query("DELETE FROM work_feed_requests WHERE key=?").run(r),t.query("DELETE FROM work_feed_scopes WHERE kind=? AND key=?").run(e,r);let s=t.query(`SELECT c.*,e.fields FROM work_feed_candidates c
    JOIN work_state_entries e ON e.id=c.source_id WHERE c.kind=? AND c.key=?
    ORDER BY length(c.revision) DESC,c.revision DESC,c.writer_order DESC,c.batch_order DESC LIMIT 1`).get(e,r);if(!s){t.query("DELETE FROM work_feed_heads WHERE kind=? AND key=?").run(e,r);return}let{deleted:n,payload:o}=JSON.parse(s.fields),i=JSON.parse(o);if(!n&&(e==="stack-event"||e==="stack-group-part")){let a=e==="stack-event"?[i.input.cardId??i.input.groupId]:i.map(d=>d.cardId),c=t.query("INSERT OR IGNORE INTO work_feed_review_cards(kind,key,target) VALUES(?,?,?)");for(let d of a)d&&c.run(e,r,d);pi(t,e,r)}if(e==="feed-asset"&&!n){if(i.inspection){let c=Ps(i);t.query("INSERT INTO work_feed_delivery_reviews(asset,card) VALUES(?,?)").run(r,c.id),t.query("INSERT OR IGNORE INTO temp.work_feed_changed_reviews VALUES(?)").run(c.id)}let a=t.query("INSERT INTO work_feed_asset_turns(key,request,slot,event_at,name_digest) VALUES(?,?,?,?,?)");for(let c of i.provenance)c.kind==="prompt"&&a.run(r,Fs(c),i.outputSlot,i.eventAt,Os(i.title))}if(e==="group"&&!n){let a=t.query("INSERT INTO work_feed_group_members(key,conversation) VALUES(?,?)");for(let c of i.members)a.run(r,c)}if(e==="feed-entry"&&!n){let a=i,c=a.ownerAction,d=c?.evidence.find(u=>u.kind==="asset")?.key,_=a.deliveryFacts?.some(u=>u.assetId===d)?d:null;t.query("INSERT INTO work_feed_requests(key,request,purpose,event_at,attention,approval_asset,approval_by) VALUES(?,?,?,?,?,?,?)").run(r,Fs(a.request),a.purpose,a.createdAt,c?1:0,_??null,c?.approvalBy??null)}if(t.query(`INSERT INTO work_feed_heads(kind,key,writer,revision,source_id,deleted,event_at,owner,asset_type)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(kind,key) DO UPDATE SET writer=excluded.writer,revision=excluded.revision,
    source_id=excluded.source_id,deleted=excluded.deleted,event_at=excluded.event_at,owner=excluded.owner,asset_type=excluded.asset_type`).run(e,r,s.writer,s.revision,s.source_id,+n,e==="feed-entry"?i?.createdAt??0:e==="feed-asset"?i?.eventAt??0:0,e==="feed-definition"?i?.ownerId??null:e==="feed-seen"?i?.readerId??null:null,e==="feed-asset"?i?.assetType??null:null),_e(e)&&i?.scopes){let a=t.query("INSERT INTO work_feed_scopes VALUES(?,?,?,?)");for(let[c,d]of Object.entries(i.scopes))for(let _ of d)a.run(e,r,c,_)}}var mi=t=>Buffer.from(t,"utf16le").swap16();function G_(t,e,{writer:r,batch:s}){t.query(`INSERT OR IGNORE INTO temp.work_feed_changed SELECT kind,key FROM work_feed_candidates
    WHERE writer=? AND batch=?`).run(r,s),t.query("DELETE FROM work_feed_candidates WHERE writer=? AND batch=?").run(r,s);let n=`${Xt} AND ${G("writer")}=? AND ${G("batch")}=?`;if(!t.query(`SELECT 1 FROM work_state_entries WHERE ${n} AND list_name='__my_work_v1:entry'
    AND json_extract(fields,'$.kind') IN ${yr} LIMIT 1`).get(r,s))return;let i=`${n} AND length(CAST(fields AS BLOB))<=?
    AND (origin_device_id=? OR (origin_device_id IS NULL AND ?=?))`,a=[r,s,ms,r,e,r],c=re+xt+1,d="id,list_name,fields,origin_device_id,origin_local_id,sync_rev",u=t.query(`SELECT ${d} FROM work_state_entries WHERE ${i} LIMIT ?`).all(...a,c+1);if(u.length>c&&(u=t.query(`SELECT ${d},MIN(id) FROM work_state_entries WHERE ${i}
      GROUP BY list_name,fields,origin_device_id ORDER BY MIN(id) LIMIT ?`).all(...a,c+1),u.length>c))return;let E=$s(t,{deviceId:e,rows:u,includeSourceId:!0,validateValue:Yt}),l=t.query(`INSERT INTO work_feed_candidates(kind,key,writer,batch,revision,source_id,writer_order,batch_order)
    VALUES(?,?,?,?,?,?,?,?)`);for(let p of E.records.values())!H_(p.kind)||typeof p.sourceId!="number"||(l.run(p.kind,p.key,r,s,p.revision,p.sourceId,mi(r),mi(s)),t.query("INSERT OR IGNORE INTO temp.work_feed_changed VALUES(?,?)").run(p.kind,p.key))}function fi(t,e){if(!t.query("SELECT 1 FROM work_feed_dirty LIMIT 1").get())return;t.exec("CREATE TEMP TABLE IF NOT EXISTS work_feed_changed(kind TEXT,key TEXT,PRIMARY KEY(kind,key)) WITHOUT ROWID"),t.exec("CREATE TEMP TABLE IF NOT EXISTS work_feed_changed_reviews(target TEXT PRIMARY KEY) WITHOUT ROWID");let r=t.query("SELECT writer,batch FROM work_feed_dirty LIMIT 64"),s=t.query("DELETE FROM work_feed_dirty WHERE writer=? AND batch=?"),n;for(;(n=r.all()).length;)for(let a of n)G_(t,e,a),s.run(a.writer,a.batch);let o=t.query("SELECT kind,key FROM temp.work_feed_changed LIMIT 256"),i;for(;(i=o.all()).length;)for(let{kind:a,key:c}of i)j_(t,a,c),t.query("DELETE FROM temp.work_feed_changed WHERE kind=? AND key=?").run(a,c);B_(t)}function Ti(t,e){t.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_feed_dirty'").get()&&fi(t,e)}function gi(t,e,r,s){if(s!==Yt||!r.every(a=>_e(a.kind))||!t.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_feed_heads'").get())return null;fi(t,e);let n=t.query(`
    SELECT e.fields, EXISTS (
      SELECT 1 FROM work_feed_candidates c JOIN work_state_entries peer ON peer.id=c.source_id
      WHERE c.kind=h.kind AND c.key=h.key AND length(c.revision)=length(h.revision) AND c.revision=h.revision
        AND json_extract(peer.fields,'$.hash') <> json_extract(e.fields,'$.hash')
    ) AS conflicted
    FROM work_feed_heads h JOIN work_state_entries e ON e.id=h.source_id
    WHERE h.kind=? AND h.key=?`),o=new Map,i=[];for(let{kind:a,key:c}of r){let d=n.get(a,c);if(!d)continue;let{revision:_,hash:u,payload:E,deleted:l}=JSON.parse(d.fields);o.set(ie(a,c),{revision:_,hash:u,valueHash:ye(a,c,JSON.parse(E),l)}),d.conflicted&&!Rr(a)&&i.push({kind:a,key:c})}return{records:o,diagnostics:{conflicts:i}}}var ut=(t,e)=>t===e?0:t<e?-1:1,X_="id, list_name, fields, origin_device_id, origin_local_id, sync_rev",Ke=Symbol("invalid shared row"),Mr=Symbol("not a shared row"),Ni=Symbol("unsupported shared row"),Ws=new WeakMap,Oi=604,Si=24424+Math.floor(663*2**20/(3*Oi));function q_(t,e,r){let s=Ws.get(t);s||Ws.set(t,s=new Map);let n=s.get(r??null);n||s.set(r??null,n=new Map);let o=n.get(e);return o||n.set(e,o={rows:new Map,values:new Map,ceilingReported:!1}),o}var wr=class extends Error{constructor(e){super("Shared My Work: a shared row changed while it was being read"),this.rowId=e}};function $s(t,e){return K_(t,e,!t.inTransaction)}function K_(t,e,r){if(e.rows){let s={db:t,deviceId:e.deviceId,validateValue:e.validateValue,reviewStack:e.reviewStack,excludeFeed:e.excludeFeed??e.reviewStack==="exclude",reread:n=>n,...e.includeSourceId?{sourceId:n=>n.source.id}:{},receiptRowIds:e.rows.map(n=>n.id)};return Li(e.rows.map(n=>bi(s,n,n)),s,e.includeHistory??!1,new Map)}try{return hi(t,e,r)}catch(s){if(!(s instanceof wr))throw s;return Ws.delete(t),m.error("WORKER","Shared My Work: a kept shared row summary no longer matches its row; cleared this connection's row cache and read again",{rowId:s.rowId}),hi(t,e,r)}}function hi(t,{deviceId:e,validateValue:r,includeHistory:s=!1,reviewStack:n="full",excludeFeed:o=n==="exclude"},i){let a=()=>{let c,d;try{c=t.prepare(`SELECT id, origin_device_id, sync_rev FROM work_state_entries WHERE ${Pt("list_name")}`),d=t.prepare(`SELECT ${X_} FROM work_state_entries WHERE id = ?`)}catch(_){if(c?.finalize(),/no such (table|column)/i.test(String(_.message)))return V_(s);throw _}try{let _=q_(t,e,r),u=Ao(t);(_.repairClock??"")!==u&&(_.rows.clear(),_.values.clear(),_.repairClock=u);let E={db:t,deviceId:e,validateValue:r,reviewStack:n,excludeFeed:o,reread:A=>d.get(A)},l=new Map,p=[];for(let A of c.iterate()){let h=`${A.origin_device_id??""}\0${A.sync_rev??""}`,T=_.rows.get(A.id);if(T?.stamp!==h){let f=d.get(A.id);T={stamp:h,item:f?bi(E,f,A.id):Mr}}l.set(A.id,T),p.push(T.item)}let g=new Map,O=Li(p,E,s,g,_.values);return i&&(_.rows=l,_.values=g,l.size>Si&&!_.ceilingReported&&(_.ceilingReported=!0,m.error("WORKER","Shared My Work history is past the size the cloud viewer machine was sized for; nothing was dropped, but resize from a new measurement or compact superseded history",{rows:l.size,ceiling:Si,bytesPerRow:Oi}))),O}finally{c.finalize(),d.finalize()}};return t.inTransaction?a():t.transaction(a)()}function V_(t){return{records:new Map,heads:new Map,...t?{history:new Map}:{},revision:Q("[]"),diagnostics:{pending:0,invalid:0,unsupported:0,conflicts:[]}}}function Ii(t,e){try{return Nr(e,t.deviceId)}catch{t.redactionReceipts??=No(t.db,t.receiptRowIds);let r=t.redactionReceipts.get(String(e.id));if(!r)return Ke;try{return Nr(e,t.deviceId,{redactionReceipt:r})}catch{return Ke}}}function bi(t,e,r){if(!Ft(e.list_name))return Mr;let s=Ii(t,e);return s===Ke?Ke:s?s.unsupported?Ni:s.record==="entry"?Y_(s,r,t.validateValue):s.record==="manifest"?{record:"manifest",batch:s.batch,writer:s.writer,part:s.part,hash:s.hash,refs:s.refs.map(n=>D(n))}:{record:"commit",batch:s.batch,writer:s.writer,count:s.count,hash:s.hash,parts:s.parts}:Mr}function Li(t,e,r,s,n=new Map){let o=new Map,i=new Map,a=r?new Map:void 0,c={pending:0,invalid:0,unsupported:0,conflicts:[]},d=l=>{let p=s.get(l)??n.get(l);if(!p){let g=e.reread(l.source);if(p=g?Ii(e,g):Ke,p===Ke||p?.record!=="entry"||p.hash!==l.hash||p.revision!==l.revision||p.batch!==l.batch||p.writer!==l.writer||p.kind!==l.kind||p.key!==l.key)throw new wr(l.source)}return(!l.imageHead||e.reviewStack==null||e.reviewStack==="full")&&s.set(l,p),p},_=new Map;for(let l of t){if(l===Mr)continue;if(l===Ke){c.invalid++;continue}if(l===Ni){c.unsupported++;continue}let p=D([l.writer,l.batch]),g=_.get(p);g||(g={entries:new Map,manifests:new Map,commits:new Map,invalid:!1},_.set(p,g));let O=l.record==="entry"?g.entries:l.record==="manifest"?g.manifests:g.commits,A=l.record==="entry"?ie(l.kind,l.key):l.record==="manifest"?l.part:l.hash,h=O.get(A),T=f=>D(f.record==="entry"?d(f):f);h&&T(h)!==T(l)&&(g.invalid=!0),O.set(A,l)}let u=new Map;for(let l of _.values()){if(l.invalid||l.commits.size>1){c.invalid++;continue}let p=[...l.commits.values()][0];if(!p){c.pending++;continue}let g=[],O=!1,A=!1,h;for(let T=0;T<p.parts.length;T++){let f=l.manifests.get(T);if(!f){O=!0;break}if(f.hash!==p.parts[T]){A=!0;break}for(let C of f.refs){h??=new Map([...l.entries.values()].map(I=>[I.ref,I]));let L=h.get(C);if(!L){let{kind:I,key:S}=JSON.parse(C);l.entries.has(ie(I,S))?A=!0:O=!0;break}g.push(L)}}if(A){c.invalid++;continue}if(O){c.pending++;continue}if(g.length!==p.count||l.entries.size!==p.count||l.manifests.size!==p.parts.length||new Set(g.map(T=>ie(T.kind,T.key))).size!==g.length){c.invalid++;continue}if(e.validateValue&&!g.every(T=>T.valid)){c.invalid++;continue}for(let T of g){if(e.reviewStack==="exclude"&&De(T.kind)||e.excludeFeed&&_e(T.kind))continue;let f=ie(T.kind,T.key);u.has(f)||u.set(f,[]),u.get(f).push(T)}}for(let[l,p]of[...u].sort(([g],[O])=>ut(g,O))){p.sort((T,f)=>Ut(T.revision,f.revision)||ut(T.writer,f.writer)||ut(T.batch,f.batch));let g=p.at(-1),O=p.filter(T=>T.revision===g.revision),A=T=>{if(e.reviewStack==="metadata"&&T.imageHead)return{kind:T.kind,key:T.key,value:null,valueOmitted:!0,sourceId:typeof T.source=="object"?T.source.id:T.source,revision:T.revision,writer:T.writer,hash:T.hash,batchId:T.batch,...T.imageHead};let f=d(T);return{...e.sourceId?{sourceId:e.sourceId(T)}:{},kind:f.kind,key:f.key,value:f.value,deleted:f.deleted,revision:f.revision,writer:f.writer,hash:f.hash,batchId:f.batch,base:f.base,valueHash:ye(f.kind,f.key,f.value,f.deleted)}},h=O.map(A);if(i.set(l,h),a&&g.kind==="group"){let T=p.slice(0,-h.length).map(A);a.set(l,T.concat(h.map(f=>({...f}))))}new Set(O.map(T=>T.hash)).size>1&&!Rr(g.kind)&&c.conflicts.push({kind:g.kind,key:g.key,revision:g.revision,writers:[...new Set(O.map(T=>T.writer))].sort()}),o.set(l,{...h.at(-1)})}c.conflicts.sort((l,p)=>ut(ie(l.kind,l.key),ie(p.kind,p.key)));let E=Q(D([...o].sort(([l],[p])=>ut(l,p)).map(([l,p])=>[l,p.revision,p.writer,p.hash,p.valueHash,i.get(l).map(g=>[g.hash,g.valueHash]).sort((g,O)=>ut(D(g),D(O)))])));return{records:o,heads:i,...a?{history:a}:{},revision:E,diagnostics:c}}function Y_(t,e,r){let s=!0;if(r)try{s=r(t.kind,t.key,t.value,t.deleted,t.writer)===!0}catch{s=!1}return{record:"entry",kind:t.kind,key:t.key,revision:t.revision,writer:t.writer,batch:t.batch,hash:t.hash,ref:D(Ar(t)),valid:s,source:e,...t.kind==="stack-part"&&Lr(t.key)?{imageHead:{base:t.base,deleted:t.deleted,valueHash:ye(t.kind,t.key,t.value,t.deleted)}}:{}}}var Ri=new WeakMap,J_=t=>`${t.query("PRAGMA data_version").get().data_version}:${t.query("SELECT total_changes() AS changes").get().changes}`;function yi(t,{deviceId:e,project:r,updates:s,now:n=Date.now(),validateValue:o,reader:i,readState:a}){if(Wt(e),i!==void 0){let c=Ri.get(i);if(!c||c.db!==t||c.deviceId!==e||c.validateValue!==(o??null))throw new TypeError("Shared My Work: the reader reads another database, device or validator");if(c.excludeFeed&&Array.isArray(s)&&s.some(d=>_e(d.kind)))throw new TypeError("Shared My Work: the reader excludes feed updates");if(c.reviewStack==="exclude"&&Array.isArray(s)&&s.some(d=>De(d.kind)))throw new TypeError("Shared My Work: the reader excludes review stack updates")}if(a!==void 0){let c=i===void 0?null:Ri.get(i),d=c?.lastInTransaction;if(!d||!t.inTransaction||a!==d.state||J_(t)!==d.mark)throw new TypeError("Shared My Work: readState must be what this reader returned in the open transaction, with nothing written since");c.lastInTransaction=null}if(typeof r!="string"||!r.trim()||r.length>1024)throw new TypeError("Shared My Work: invalid project");if(!Array.isArray(s)||s.length>re)throw new RangeError("Shared My Work: too many updates");if(!Number.isSafeInteger(n)||n<0||!Number.isFinite(new Date(n).getTime()))throw new TypeError("Shared My Work: invalid timestamp");return t.transaction(()=>{let c=a??gi(t,e,s,o)??(i?i():$s(t,{deviceId:e,validateValue:o,reviewStack:"metadata",excludeFeed:!s.some(p=>_e(p.kind))})),d=(0,Ai.randomUUID)(),_=[],u=new Set;for(let p of s){let g=rt(p.kind,p.key);if(u.has(g))throw new TypeError("Shared My Work: duplicate update");u.add(g);let O=c.records.get(g);if(Object.hasOwn(p,"expectedHash")&&p.expectedHash!==(O?.hash??null))throw new Error("Shared My Work: changed since read");let A=p.deleted===!0,h=A?null:Oo(p.value);if(o&&o(p.kind,p.key,h,A,e)!==!0)throw new TypeError("Shared My Work: invalid object value");let T;if(p.kind==="feed-seen"){if(A||!h)throw new TypeError("Shared My Work: invalid seen position");if(T=h.seenRevision,O&&Ut(T,O.revision)<=0)continue}let f=c.diagnostics.conflicts.some(C=>ie(C.kind,C.key)===g);if(!(!f&&(O?.valueHash??O?.hash)===ye(p.kind,p.key,h,A))&&!(!O&&A)){if(f&&!Object.hasOwn(p,"expectedHash"))throw new Error("Shared My Work: unresolved conflict requires expectedHash");_.push(io({batchId:d,writer:e,kind:p.kind,key:p.key,revision:T??Ze(O?.revision??"0"),base:O?.hash??null,value:h,deleted:A}))}}if(!_.length)return{changed:0,rowIds:[],batchId:null};let E=ao(_,{batchId:d,writer:e});for(let p of E)Ro(p.fields,r);let l=t.prepare("INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?)");try{let p=E.map(g=>Number(l.run(r,g.listName,D(g.fields),new Date(n).toISOString(),n).lastInsertRowid));return Ti(t,e),{changed:_.length,rowIds:p,batchId:d}}finally{l.finalize()}})()}function z_(t,e,r,s){return!!t.query(`SELECT 1 FROM user_prompts p WHERE p.id=? AND p.session_db_id IS NOT NULL
    AND (? IS NULL OR p.session_db_id=?) AND p.created_at_epoch<=?
    AND NOT EXISTS (SELECT 1 FROM user_prompts n WHERE n.session_db_id=p.session_db_id AND n.id!=p.id
      AND n.created_at_epoch BETWEEN p.created_at_epoch AND ?)
    AND NOT EXISTS (SELECT 1 FROM private_prompt_turns t WHERE t.session_db_id=p.session_db_id
      AND t.created_at_epoch BETWEEN p.created_at_epoch AND ?)
    AND NOT EXISTS (SELECT 1 FROM library_erased_turns e WHERE e.session_db_id=p.session_db_id
      AND e.created_at_epoch BETWEEN p.created_at_epoch AND ?)`).get(e,s??null,s??null,r,r,r,r)}function Ci(t,e){for(let r=0;r<e.length;r+=re)yi(t,{deviceId:e[r].writer,project:"__my_work__",validateValue:Yt,updates:e.slice(r,r+re).map(({key:s})=>({kind:"feed-asset",key:s,deleted:!0}))})}function Ur(t,e,r,s){if(e===null)return;let n=t.query(`
    SELECT h.key,h.writer FROM sdk_sessions s JOIN deliverables d
      ON d.content_session_id=s.content_session_id AND d.platform_source=s.platform_source
    JOIN library_source_refs r ON r.deliverable_id=d.id
    JOIN library_output_details o ON o.deliverable_id=d.id
    JOIN user_prompts p ON p.id=o.prompt_id
    JOIN work_feed_heads h ON h.key=r.asset_id AND h.kind='feed-asset' AND h.deleted=0
    JOIN library_local_identity l ON l.singleton=1 AND l.device_id=h.writer
    WHERE s.id=? AND d.occurred_at_epoch>=? AND p.created_at_epoch<=? AND p.id IS NOT ?
  `).all(e,r,r,s??null);Ci(t,n)}function Hs(t){let e=t.query("SELECT device_id FROM library_local_identity WHERE singleton=1").get(),r=t.query("SELECT 1 FROM library_prompt_grant_checks WHERE device_id=?");r.get(e.device_id)||t.transaction(()=>{if(r.get(e.device_id))return;let s=t.query(`
      SELECT h.key,h.writer,d.id,o.prompt_id AS prompt,r.event_at AS at,s.id AS session
      FROM library_output_details o JOIN deliverables d ON d.id=o.deliverable_id
      JOIN sdk_sessions s ON s.content_session_id=d.content_session_id AND s.platform_source=d.platform_source
      JOIN library_source_refs r ON r.deliverable_id=d.id
      JOIN work_feed_heads h ON h.kind='feed-asset' AND h.key=r.asset_id AND h.deleted=0 AND h.writer=?
      WHERE d.id>? ORDER BY d.id LIMIT ?`),n=0;for(;;){let o=s.all(e.device_id,n,re);if(!o.length)break;Ci(t,o.filter(i=>!z_(t,i.prompt,i.at,i.session))),n=o[o.length-1].id}t.query("INSERT INTO library_prompt_grant_checks(device_id) VALUES (?)").run(e.device_id)}).immediate()}var Q_=new Set,Z_=0;function Ue(t,e,r="additive",s){Z_++;for(let n of Q_)n({scope:t,reason:e,kind:r,...s?{changes:s}:{}})}var _n=require("bun:sqlite"),ht=require("crypto");var Di=require("node:crypto");function vi(t,e,r,s){return"history-"+(0,Di.createHash)("sha256").update(JSON.stringify([t,e,r,s])).digest("hex")}function Mi(t,e){return e===t||e.startsWith(t+"-")}function ue(t){let e=t.projects?.length?t.projects:t.project?[t.project]:[];return[...new Set(e.filter(r=>r.trim().length>0))]}function le(t,e,r){let s=e.map(()=>"?").join(",");return r.includeMerged?{sql:`(${t}.project COLLATE NOCASE IN (${s}) OR ${t}.merged_into_project COLLATE NOCASE IN (${s}))`,params:[...e,...e]}:{sql:`${t}.project COLLATE NOCASE IN (${s})`,params:[...e]}}function zt(t){return t.replace(/[A-Z]/g,e=>e.toLowerCase())}function Qt(t,e,{includeStoredSpellings:r=!0}={}){let s=ue({projects:e});return s.length===0?[]:t.transaction(()=>{let n=new Set(s),o=new Set(s.map(zt));for(;;){let i=!1;for(let a of eu(t,[...n],r)){let c=zt(a);(r||!o.has(c))&&n.add(a),o.has(c)||(o.add(c),i=!0)}if(!i)return[...n]}})()}function eu(t,e,r){let s=e.map((i,a)=>`?${a+1}`).join(","),n=r?[`SELECT DISTINCT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${s})`,`SELECT DISTINCT project FROM observations WHERE project COLLATE NOCASE IN (${s})`,`SELECT DISTINCT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${s})`,`SELECT DISTINCT project FROM session_summaries WHERE project COLLATE NOCASE IN (${s})`,`SELECT DISTINCT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${s})`]:[];n.push(`SELECT candidates.key FROM (
        SELECT DISTINCT project AS key FROM observations WHERE merged_into_project COLLATE NOCASE IN (${s})
        UNION
        SELECT DISTINCT project AS key FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${s})
      ) candidates
      WHERE candidates.key COLLATE NOCASE NOT IN (${s})
        AND NOT EXISTS (
        SELECT 1 FROM observations
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM observations WHERE merged_into_project COLLATE NOCASE IN (${s})
        )
      ) AND NOT EXISTS (
        SELECT 1 FROM session_summaries
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${s})
        )
      )`);let o=t.prepare(n.join(" UNION "));try{return o.all(...e).map(a=>a.key)}finally{o.finalize()}}function Zt(t,e,r){let s=ue(e);if(s.length>0)return le(t,s,r);if(e.viewerSearch)return{sql:`${t}.project != ?`,params:[Ae]}}function Bs(t,e){let r=e.viewerSearch?Qt(t,ue(e)):e.projects;return Zt("s",{...e,projects:r},{includeMerged:!1})}var er=1e12;function Ee(t){return`CASE WHEN ${t} < ${er} THEN ${t} * 1000 ELSE ${t} END`}var js=Ee("up.created_at_epoch"),wi=`(${js} + ${1e4})`;function Ui(t){let e=t==="seconds",r=e?`(${js} / 1000.0)`:js,s=e?`(${wi} / 1000.0)`:wi;return`
    SELECT 1
    FROM user_prompts duplicate
    WHERE duplicate.native_prompt_id IS NULL
      AND duplicate.session_db_id = up.session_db_id
      AND duplicate.prompt_text = up.prompt_text
      AND duplicate.created_at_epoch ${e?"<":">="} ${er}
      AND duplicate.created_at_epoch BETWEEN ${r} AND ${s}
      AND (duplicate.created_at_epoch > ${r} OR duplicate.id > up.id)`}var tr=`
  (up.native_prompt_id IS NOT NULL OR NOT EXISTS (
    ${Ui("milliseconds")}
    UNION ALL
    ${Ui("seconds")}
  ))
`;var ru={hasToolError:!1,validationIssueCount:0};function su(t){let e=t;if(typeof e=="string"){if(!e.trim())return null;try{e=JSON.parse(e)}catch{return null}}return e===null||typeof e!="object"||Array.isArray(e)?null:e}function nu(t){return typeof t=="number"&&Number.isSafeInteger(t)&&t>0?t:0}function Gs(t){let e=`${t}.metadata`,r=`json_extract(${e}, '$.validationIssueCount')`;return`(CASE WHEN json_valid(${e}) THEN (
    CASE WHEN json_type(${e}) = 'object' THEN (
      (json_type(${e}, '$.is_error') = 'true' AND json_extract(${e}, '$.is_error') = 1)
      OR (json_type(${e}, '$.validationIssues') = 'array' AND json_array_length(${e}, '$.validationIssues') > 0)
      OR (
        json_type(${e}, '$.validationIssueCount') IN ('integer', 'real')
        AND ${r} > 0
        AND ${r} <= ${Number.MAX_SAFE_INTEGER}
        AND CAST(${r} AS INTEGER) = ${r}
      )
    ) ELSE 0 END
  ) ELSE 0 END)`}function Xs(t){let e=su(t);if(!e)return{...ru};let r=Array.isArray(e.validationIssues)?e.validationIssues.length:0,s=r>0?r:nu(e.validationIssueCount);return{hasToolError:e.is_error===!0||s>0,validationIssueCount:s}}var kr=require("crypto");function qs(t){return typeof t=="string"&&t.trim()!==""}function xi(t,e,r){let s=[t||"",e||"",r||""];return s.some(n=>n.includes("\0"))?"tuple-"+(0,kr.createHash)("sha256").update(JSON.stringify(s)).digest("hex"):Ks(t,e,r)}function Ks(t,e,r){return(0,kr.createHash)("sha256").update([t||"",e||"",r||""].join("\0")).digest("hex").slice(0,16)}function ki(t){if(typeof t!="string")return t??[];try{return JSON.parse(t)}catch{return t}}function lt(t,e){return"details-"+(0,kr.createHash)("sha256").update(JSON.stringify([t,e.type,e.subtitle??null,ki(e.facts),ki(e.concepts)])).digest("hex")}function Vs(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e:[String(e)]}catch(e){return m.debug("DB","File list is not JSON; treating value as a single path",{value:t},e instanceof Error?e:new Error(String(e))),[t]}}function Fi(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(r=>typeof r=="string"&&r.length>0):[]}catch{return[]}}function Pi(t,e,r,s){t.prepare("DELETE FROM observation_files WHERE observation_id = ?").run(e);let n=new Set([...Fi(r),...Fi(s)]);if(n.size===0)return;let o=t.prepare("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of n)o.run(i,e)}function $i(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(r=>typeof r=="string"&&r.length>0):[]}catch{return[]}}function Ys(t=new Date){return t.toISOString().slice(0,10)}function Wi(t,e=new Date,r=10){let s=Ys(e);if(t.includes(s))return t;let n=[...t,s];return n.length>r?n.slice(n.length-r):n}function Hi(t){let e=Ys(new Date(t));return{dates:JSON.stringify([e]),lastReinforced:e}}function Et(t,e,r=new Date){let s=t.prepare("SELECT reinforcement_dates FROM observations WHERE id = ?").get(e);if(!s)return!1;let n=$i(s.reinforcement_dates),o=Wi(n,r);return o===n?!1:(t.prepare("UPDATE observations SET reinforcement_dates = ?, last_reinforced = ? WHERE id = ?").run(JSON.stringify(o),o[o.length-1],e),!0)}var Gi=require("crypto");var y="claude";function ou(t){return t.trim().toLowerCase().replace(/\s+/g,"-")}function v(t){if(!t)return y;let e=ou(t);return e?e==="transcript"||e.includes("codex")?"codex":e.includes("cursor")?"cursor":e.includes("claude")?"claude":e.includes("kimi")?"kimi":e==="pi-mono"?"pi":e==="agy"||e==="antigravity"||e.startsWith("antigravity-")?"antigravity-cli":e:y}function Bi(t){let e=["claude","codex","antigravity-cli","cursor","kimi"];return[...t].sort((r,s)=>{let n=e.indexOf(r),o=e.indexOf(s);return n!==-1||o!==-1?n===-1?1:o===-1?-1:n-o:r.localeCompare(s)})}var iu=new Set(["dumb_search","claude_mem_search","claude_mem_timeline","claude_mem_get_observations","mem_search","search","timeline","get_observations","get_summaries","get_tool_uses","session_start_context","observation_search","observation_context","memory_search","memory_context","get_review_stack","import_review_cards"]);function au(t){if(!t.startsWith("mcp__"))return null;let e=t.split("__");if(e.length<3)return null;let r=e[1].toLowerCase();return!r.includes("claude-mem")&&!r.includes("claude_mem")&&!r.includes("mcp-search")&&!r.includes("mcp_search")&&!r.includes("cmem")?null:e.slice(2).join("__")}function Js(t){if(!t)return!1;if(t.startsWith("memory_")||t==="claude_mem_search"||t==="claude_mem_timeline"||t==="claude_mem_get_observations"||t==="dumb_search"||t==="mem_search"||t==="get_summaries"||t==="get_review_stack"||t==="import_review_cards")return!0;let e=au(t);return e!==null&&iu.has(e)}var cu=64*1024;function ji(t,e=cu){let r=Buffer.byteLength(t,"utf8");if(r<=e)return t;let s=Buffer.allocUnsafe(e),n=s.write(t,"utf8");return`${s.subarray(0,n).toString("utf8")}\u2026[truncated: ${r} bytes]`}function du(t,e,r){return(0,Gi.createHash)("sha256").update(t||"").update("\0").update(e||"").update("\0").update(r||"").digest("hex").slice(0,16)}function Xi(t){t.run(`
    CREATE TABLE IF NOT EXISTS tool_uses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_use_id TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      memory_session_id TEXT,
      session_db_id INTEGER,
      project TEXT NOT NULL,
      platform_source TEXT NOT NULL DEFAULT '${y}',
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
  `),t.transaction(()=>{let e=t.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_uses'").get(),r=/UNIQUE\s*\(\s*content_session_id\s*,\s*tool_use_id\s*\)/i;if(!r.test(e.sql))return;let s=t.query(`SELECT sql FROM sqlite_master
      WHERE tbl_name = 'tool_uses' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all(),n=t.query("SELECT seq FROM sqlite_sequence WHERE name = 'tool_uses'").get();t.run(e.sql.replace(/^CREATE TABLE\s+(?:"tool_uses"|tool_uses)\s*\(/i,"CREATE TABLE tool_uses_platform_new (").replace(r,"UNIQUE(platform_source, content_session_id, tool_use_id)")),t.run("INSERT INTO tool_uses_platform_new SELECT * FROM tool_uses"),t.run("DROP TABLE tool_uses"),t.run("ALTER TABLE tool_uses_platform_new RENAME TO tool_uses");for(let o of s)t.run(o.sql);n&&t.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tool_uses'",[n.seq])}).immediate(),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project ON tool_uses(project)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project_nocase_created ON tool_uses(project COLLATE NOCASE, created_at_epoch DESC, id DESC)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_memory_session ON tool_uses(memory_session_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_content_session ON tool_uses(content_session_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_session_db_id ON tool_uses(session_db_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_tool_name ON tool_uses(tool_name)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_created_at_epoch ON tool_uses(created_at_epoch)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_observation_id ON tool_uses(observation_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_or_generation_id ON tool_uses(or_generation_id)")}function qi(t,e){if(!e.toolUseId||!e.contentSessionId||!e.toolName||Js(e.toolName))return null;let r=e.createdAtEpoch??Date.now(),s=new Date(r).toISOString(),n=du(e.toolName,e.toolInput,e.toolResponse),o=e.toolInput!=null?ji(e.toolInput):null,i=e.toolResponse!=null?ji(e.toolResponse):null,a=t.prepare(`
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
  `).all(e.toolUseId,e.contentSessionId,e.memorySessionId??null,e.sessionDbId??null,e.project??"",v(e.platformSource),e.toolName,o,i,e.cwd??null,e.promptNumber??null,e.agentType??null,e.agentId??null,e.orGenerationId??null,e.orSessionId??null,n,s,r)[0]??null;return a?a.id:null}function Ki(t,e){let r=e.toolUseIds.filter(o=>typeof o=="string"&&o.length>0);if(r.length===0)return 0;let s=r.map(()=>"?").join(","),n=t.prepare(`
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
  `).run(e.observationId,e.memorySessionId??null,e.memorySessionId??null,e.contentSessionId,v(e.platformSource),...r,e.observationId);return Number(n.changes??0)}function Vi(t){return t?{clause:`COALESCE(NULLIF(platform_source, ''), '${y}') = ?`,param:v(t)}:null}var _u=100;function Yi(t,e,r={}){let s=[],n=[];for(let u of e){if(typeof u=="number"&&Number.isInteger(u)){s.push(u);continue}if(typeof u=="string"&&u.trim().length>0){let E=Number(u);Number.isInteger(E)&&String(E)===u.trim()&&s.push(E),n.push(u.trim())}}if(s.length===0&&n.length===0)return[];let o=[],i=[];s.length>0&&(o.push(`id IN (${s.map(()=>"?").join(",")})`),i.push(...s)),n.length>0&&(o.push(`tool_use_id IN (${n.map(()=>"?").join(",")})`),i.push(...n));let a=[`(${o.join(" OR ")})`],c=ue(r);if(c.length){let u=le("tool_uses",c,{includeMerged:!1});a.push(u.sql),i.push(...u.params)}r.contentSessionId&&(a.push("content_session_id = ?"),i.push(r.contentSessionId));let d=Vi(r.platformSource);d&&(a.push(d.clause),i.push(d.param));let _=r.limit&&r.limit>0?Math.floor(r.limit):_u;return t.prepare(`
    SELECT * FROM tool_uses
    WHERE ${a.join(" AND ")}
    ORDER BY created_at_epoch DESC
    LIMIT ${_}
  `).all(...i)}function Ji(t,e={}){return Qi(t,e,"*")}function zi(t,e={}){return Qi(t,e,`
    id, tool_use_id, tool_name, project, content_session_id, memory_session_id,
    platform_source, agent_id, agent_type, observation_id, or_generation_id,
    or_session_id, prompt_number, created_at, created_at_epoch,
    COALESCE(length(CAST(tool_input AS BLOB)), 0) AS tool_input_bytes,
    COALESCE(length(CAST(tool_response AS BLOB)), 0) AS tool_response_bytes
  `)}function Qi(t,e,r){let s=[],n=[];if(e.project&&(s.push("project COLLATE NOCASE = ?"),n.push(e.project)),e.contentSessionId&&(s.push("content_session_id = ?"),n.push(e.contentSessionId)),e.memorySessionId&&(s.push("memory_session_id = ?"),n.push(e.memorySessionId)),typeof e.sessionDbId=="number"&&(s.push("session_db_id = ?"),n.push(e.sessionDbId)),e.toolName){let _=Array.isArray(e.toolName)?e.toolName:[e.toolName];_.length>0&&(s.push(`tool_name IN (${_.map(()=>"?").join(",")})`),n.push(..._))}e.agentId&&(s.push("agent_id = ?"),n.push(e.agentId));let o=Vi(e.platformSource);o&&(s.push(o.clause),n.push(o.param)),typeof e.dateStart=="number"&&(s.push("created_at_epoch >= ?"),n.push(e.dateStart)),typeof e.dateEnd=="number"&&(s.push("created_at_epoch <= ?"),n.push(e.dateEnd));let i=s.length>0?`WHERE ${s.join(" AND ")}`:"",a=e.orderBy==="date_asc"?"ASC":"DESC",c=Math.min(Math.max(Math.floor(e.limit??50),1),500),d=Math.max(Math.floor(e.offset??0),0);return t.prepare(`
    SELECT ${r} FROM tool_uses
    ${i}
    ORDER BY created_at_epoch ${a}, id ${a}
    LIMIT ${c} OFFSET ${d}
  `).all(...n)}function Zi(t,e={}){let r=[],s=[];e.project&&(r.push("project COLLATE NOCASE = ?"),s.push(e.project)),e.contentSessionId&&(r.push("content_session_id = ?"),s.push(e.contentSessionId)),e.agentId&&(r.push("agent_id = ?"),s.push(e.agentId)),typeof e.dateStart=="number"&&(r.push("created_at_epoch >= ?"),s.push(e.dateStart)),typeof e.dateEnd=="number"&&(r.push("created_at_epoch <= ?"),s.push(e.dateEnd));let n=r.length>0?`WHERE ${r.join(" AND ")}`:"";return t.prepare(`
    SELECT tool_name, COUNT(DISTINCT tool_use_id) AS uses
    FROM tool_uses
    ${n}
    GROUP BY tool_name
    ORDER BY uses DESC, tool_name ASC
  `).all(...s)}var ea=`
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
  `,zs=`CREATE TABLE IF NOT EXISTS deliverable_review_files (
    deliverable_id INTEGER PRIMARY KEY REFERENCES deliverables(id) ON DELETE CASCADE,
    card_key TEXT NOT NULL UNIQUE,
    preview_due INTEGER
  )`;function uu(t){if(!t.query("PRAGMA table_info(deliverables)").all().some(n=>n.name==="bucket_path"&&n.notnull))return;let r=t.query("SELECT seq FROM sqlite_sequence WHERE name='deliverables'").get();t.exec(zs),t.exec(`
    CREATE TEMP TABLE migrate_deliverable_reviews AS SELECT * FROM deliverable_review_files;
    DROP TABLE deliverable_review_files;
    ALTER TABLE deliverables RENAME TO migrate_deliverables;
  `),t.exec(ea);let s="id, project, content_session_id, platform_source, agent_id, title, kind, source_path, bucket_path, bytes, sha256, declared, list_name, field, tool_use_id, occurred_at_epoch, created_at, created_at_epoch";t.exec(`INSERT INTO deliverables (${s}) SELECT ${s} FROM migrate_deliverables`),t.exec("DROP TABLE migrate_deliverables"),r&&t.query("UPDATE sqlite_sequence SET seq=max(seq,?) WHERE name='deliverables'").run(r.seq),t.exec(zs),t.exec("INSERT INTO deliverable_review_files SELECT * FROM temp.migrate_deliverable_reviews"),t.exec("DROP TABLE temp.migrate_deliverable_reviews")}function ta(t){t.transaction(()=>lu(t)).immediate()}function lu(t){if(uu(t),t.run(`CREATE TABLE IF NOT EXISTS remote_deliverable_reviews (
    platform_source TEXT NOT NULL, content_session_id TEXT NOT NULL, card_key TEXT PRIMARY KEY
  )`),t.run("CREATE INDEX IF NOT EXISTS idx_remote_deliverable_reviews_session ON remote_deliverable_reviews(platform_source, content_session_id)"),t.exec(ea),t.exec(`
    CREATE TABLE IF NOT EXISTS library_representations (
      sha256 TEXT PRIMARY KEY, content BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS library_inspection_requests (
      prompt_id INTEGER PRIMARY KEY REFERENCES user_prompts(id) ON DELETE CASCADE,
      binding TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL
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
    CREATE TABLE IF NOT EXISTS library_prompt_grant_checks (device_id TEXT PRIMARY KEY);
  `),t.query("SELECT 1 FROM sqlite_master WHERE name='sync_state' AND type='table'").get()){let r="library_prompt_grants_checked:";t.query(`INSERT OR IGNORE INTO library_prompt_grant_checks(device_id)
      SELECT substr(k, ?) FROM sync_state WHERE k GLOB ? AND v='1'`).run(r.length+1,r+"*"),t.query("DELETE FROM sync_state WHERE k GLOB ? AND v='1'").run(r+"*")}t.query("PRAGMA table_info(library_output_details)").all().some(r=>r.name==="request_revision")||(t.exec("ALTER TABLE library_output_details ADD COLUMN request_revision TEXT"),t.exec("ALTER TABLE library_output_details ADD COLUMN request_hash TEXT")),t.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_deliverables_occurrence ON deliverables(platform_source, content_session_id, source_event_id, output_slot, asset_version) WHERE source_event_id IS NOT NULL"),t.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_deliverables_session_copy ON deliverables(platform_source, content_session_id, bucket_path)"),t.run("CREATE INDEX IF NOT EXISTS idx_deliverables_project ON deliverables(project COLLATE NOCASE, created_at_epoch)"),t.run("CREATE INDEX IF NOT EXISTS idx_deliverables_created ON deliverables(created_at_epoch DESC)"),t.exec(zs),t.run("CREATE INDEX IF NOT EXISTS idx_deliverable_review_previews ON deliverable_review_files(preview_due) WHERE preview_due IS NOT NULL"),t.run("CREATE TABLE IF NOT EXISTS deliverable_review_backfill (singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_id INTEGER NOT NULL)")}function ra(t,e){let r=e.createdAtEpoch??Date.now(),s=t.prepare(`
    INSERT OR IGNORE INTO deliverables (
      project, content_session_id, platform_source, agent_id, title, kind, source_path, bucket_path, bytes, sha256,
      declared, list_name, field, tool_use_id, occurred_at_epoch, created_at, created_at_epoch
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(e.project,e.contentSessionId,e.platformSource,e.agentId??null,e.title,e.kind,e.sourcePath,e.bucketPath,e.bytes,e.sha256,e.declared?1:0,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,new Date(r).toISOString(),r);if(s.changes>0){let o=Number(s.lastInsertRowid);return m.debug("DB","Deliverable recorded",{id:o,project:e.project,bucketPath:e.bucketPath}),{id:o,inserted:!0}}return e.declared&&t.prepare(`
      UPDATE deliverables SET declared = 1, title = ?, kind = ?, agent_id = ?,
        source_path = ?, list_name = ?, field = ?, tool_use_id = ?, occurred_at_epoch = ?
      WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ? AND declared = 0
    `).run(e.title,e.kind,e.agentId??null,e.sourcePath,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,e.platformSource,e.contentSessionId,e.bucketPath),{id:t.prepare("SELECT id FROM deliverables WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ?").get(e.platformSource,e.contentSessionId,e.bucketPath)?.id??0,inserted:!1}}function sa(t,e){return!Number.isSafeInteger(e)||e<1?null:t.prepare("SELECT * FROM deliverables WHERE id = ? AND bucket_path IS NOT NULL AND source_path IS NOT NULL AND bytes IS NOT NULL AND sha256 IS NOT NULL").get(e)??null}function na(t,e){let r=o=>o.replace(/[A-Z]/g,i=>i.toLowerCase()),s=new Set(e.map(r)),n=e.at(-1);return t.map(o=>n&&s.has(r(o.project))?{...o,scope_project:n}:o)}function oa(t){t.run(`
    CREATE TABLE IF NOT EXISTS work_state_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      list_name TEXT NOT NULL,
      fields TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `),t.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_project ON work_state_entries(project COLLATE NOCASE, list_name, id)"),Eu(t),t.exec(`CREATE INDEX IF NOT EXISTS work_feed_decisions_recent ON work_state_entries(list_name,created_at_epoch DESC,id DESC)
    WHERE list_name IN ('my-focus','my-rules','owner-goals');
    CREATE INDEX IF NOT EXISTS work_feed_decisions_by_task ON work_state_entries(list_name,json_extract(fields,'$.task'),created_at_epoch DESC)
    WHERE list_name IN ('my-focus','my-rules','owner-goals') AND json_valid(fields);`),xo(t)}function Eu(t){let e=new Set(t.query("PRAGMA table_info(work_state_entries)").all().map(r=>r.name));e.has("synced_at")||t.run("ALTER TABLE work_state_entries ADD COLUMN synced_at INTEGER"),e.has("origin_device_id")||t.run("ALTER TABLE work_state_entries ADD COLUMN origin_device_id TEXT"),e.has("origin_local_id")||t.run("ALTER TABLE work_state_entries ADD COLUMN origin_local_id TEXT"),e.has("sync_rev")||t.run("ALTER TABLE work_state_entries ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'"),t.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_unsynced ON work_state_entries(id) WHERE synced_at IS NULL"),t.run(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_work_state_entries_origin
    ON work_state_entries(origin_device_id, origin_local_id)
    WHERE origin_device_id IS NOT NULL
  `)}function ia(t,e){let r=e.createdAtEpoch??Date.now(),s=t.prepare(`
    INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?)
  `).run(e.project,e.listName,JSON.stringify(e.fields),new Date(r).toISOString(),r),n=Number(s.lastInsertRowid);return m.debug("DB","Work state entry appended",{id:n,project:e.project,listName:e.listName}),n}function aa(t,e,r,s=""){if(e.length===0||Ft(r))return[];let n=e.map(()=>"?").join(", "),o=r===void 0?"":" AND list_name = ?",i=t.prepare(`
    SELECT id, project, list_name, fields, created_at_epoch
    FROM work_state_entries
    WHERE project COLLATE NOCASE IN (${n})${o}
      AND NOT (
        list_name GLOB '__my_work_v[0-9]*:*'
        AND substr(list_name, 12, instr(substr(list_name, 12), ':') - 1) NOT GLOB '*[^0-9]*'
      )
    ORDER BY created_at_epoch, COALESCE(origin_device_id, ?), COALESCE(CAST(origin_local_id AS INTEGER), id)
  `);try{return i.all(...e,...r===void 0?[]:[r],s).map(c=>({...c,fields:JSON.parse(c.fields)}))}finally{i.finalize()}}var Ea=require("crypto");function xr(t){let e=(t??"").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s]/gu," ").replace(/\s+/g," ").trim();return/[\p{L}\p{N}]/u.test(e)?e:""}function Fr(t,e){let r=xr(t);if(!r||r!==xr(e))return!1;let s=n=>((n??"").normalize("NFC").toLowerCase().trim().replace(/^__([\s\S]*\s[\s\S]*)__$/u,"$1").match(/!==?|[\p{L}\p{N}\p{M}._/\\:@#=<>+~-]+/gu)??[]).map(o=>/^(?:\.+)$|[/\\]\.+$/u.test(o)?o:o.replace(/\.+$/u,"")).filter(o=>/^(?:\.+|[<>=]+|!==?)$/u.test(o)||/[/\\]/.test(o)||/[\p{L}\p{N}]/u.test(o)&&(/[._@#=<>+~]/.test(o)||/[\p{L}\p{N}\p{M}]:+[\p{L}\p{N}\p{M}]/u.test(o)||/^[a-z]:$/u.test(o)));return JSON.stringify(s(t))===JSON.stringify(s(e))}function he(t){return(t??"").toLowerCase().trim().split(/\s+/).filter(Boolean)}var ca=!1;function Re(t,...e){return typeof t.iterate=="function"?t.iterate(...e):(ca||(ca=!0,m.warn("DB","bun:sqlite lacks Statement.iterate(); falling back to .all()",{bunVersion:typeof Bun<"u"?Bun.version:"unknown",requiredBunVersion:">=1.1.31",impact:"rows are materialized in memory; upgrade Bun to restore streaming"})),t.all(...e))}function rr(t){return t<1e12?t*1e3:t}function Qs(t,e){return Math.log(1+e/(t+.5))}function da(t,e){return r=>Qs(t(r),e)}function _a(t,e){let r=new Map;for(let s of new Set(t))r.set(s,e(s));return r}function ua(t,e,r){let s=_a(t,r),n=_a(e,r),o=0,i=0,a=0;for(let[c,d]of s){i+=d*d;let _=n.get(c);_!==void 0&&(o+=d*_)}for(let[,c]of n)a+=c*c;return i===0||a===0?0:o/Math.sqrt(i*a)}function la(t,e,r,s){let n=new Set(t),o=new Set(e);for(let i of n)if(!o.has(i)&&r(i)>s)return!0;for(let i of o)if(!n.has(i)&&r(i)>s)return!0;return!1}function Zs(t,e,r,s){if(Fr(t,e))return{tier:"exact",method:"exact",score:1};let n=he(t),o=he(e),i=s.minSharedTokens??2,a=new Set(o),c=0;for(let _ of new Set(n))a.has(_)&&c++;if(c<i)return{tier:"none",method:"none",score:0};let d=ua(n,o,r);return d>=s.cosineThreshold&&!la(n,o,r,s.vetoThetaIdf)?{tier:"candidate",method:"idf_cosine",score:d}:{tier:"none",method:"none",score:d}}function pt(t,e){return!!t&&!!e}function sr(t,e,r,s=!1){let n=xr(r);if(n==="")return null;let o=v(e),i=s?"subagent":"main";return(0,Ea.createHash)("sha256").update(`${t}\0${o}\0${i}\0${n}`).digest("hex").slice(0,32)}function pa(t,e,r,s){if(r===null)return null;let n=t.prepare(`SELECT id, title, occurrence_count, created_at_epoch FROM observations WHERE project = ? AND title_norm_key = ? ORDER BY ${Ee("created_at_epoch")} ASC, id ASC`);try{for(let o of Re(n,e,r)){let i=o;if(Fr(s,i.title))return{id:i.id,occurrence_count:i.occurrence_count,created_at_epoch:i.created_at_epoch}}return null}finally{n.finalize()}}function ma(t,e,r){let s=[...new Set(he(r))],n=t.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, 1) ON CONFLICT(project, token) DO UPDATE SET df = df + 1");for(let o of s)n.run(e,o);t.prepare("INSERT INTO dedup_meta (project, doc_count) VALUES (?, 1) ON CONFLICT(project) DO UPDATE SET doc_count = doc_count + 1").run(e)}function fa(t,e){return Qs(t+1,e)}function Ta(t,e){return t.prepare("SELECT doc_count FROM dedup_meta WHERE project = ?").get(e)?.doc_count??0}function ga(t,e,r){let s=Ta(t,e),n=r===void 0?t.prepare("SELECT token, df FROM token_df WHERE project = ?").all(e):t.prepare("SELECT token, df FROM token_df WHERE project = ? AND token IN (SELECT value FROM json_each(?))").all(e,JSON.stringify([...new Set(r)])),o=new Map(n.map(i=>[i.token,i.df]));return{idfFn:da(i=>o.get(i)??0,s),docCount:s}}function Sa(t){return t.prepare("INSERT OR IGNORE INTO observation_dedup_candidates (observation_id, duplicate_of_id, project, method, score, status, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")}function ha(t,e,r){return Ta(t,e)>=r}function pu(t,e,r=Number.POSITIVE_INFINITY){return t.transaction(()=>{let s=t.prepare("SELECT COUNT(*) c FROM observations WHERE project = ?").get(e).c;if(s>r)return m.warn("DEDUP",`Skipping dedup backfill for project ${e}: ${s} rows exceeds cap ${r} (CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS)`),0;let n=t.prepare("SELECT o.id, o.title, o.agent_id, o.agent_type, s.platform_source FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.project = ?").all(e),o=t.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?"),i=t.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, ?)"),a=new Map;for(let c of n){o.run(sr(e,c.platform_source,c.title,pt(c.agent_id,c.agent_type)),c.id);for(let d of new Set(he(c.title)))a.set(d,(a.get(d)??0)+1)}t.prepare("DELETE FROM token_df WHERE project = ?").run(e);for(let[c,d]of a)i.run(e,c,d);return t.prepare("INSERT INTO dedup_meta (project, doc_count, last_rebuild_doc_count, deleted_since_rebuild) VALUES (?, ?, ?, 0) ON CONFLICT(project) DO UPDATE SET doc_count = excluded.doc_count, last_rebuild_doc_count = excluded.last_rebuild_doc_count, deleted_since_rebuild = 0").run(e,n.length,n.length),n.length}).immediate()}function mu(t,e,r){let s=Math.trunc(r.maxBackfillRows),n=Number.isSafeInteger(s)&&s<Number.MAX_SAFE_INTEGER?Math.max(0,s)+1:-1,o=t.prepare("SELECT id, title FROM observations WHERE project = ? AND title IS NOT NULL ORDER BY id ASC LIMIT ?").all(e,n);if(o.length<2)return 0;if(o.length>r.maxBackfillRows)return m.warn("DEDUP",`Skipping dedup sweep for project ${e}: more than ${r.maxBackfillRows} rows`),0;let{idfFn:i,docCount:a}=ga(t,e),c={cosineThreshold:r.cosineThreshold,vetoThetaIdf:fa(r.idfVetoDf,a),minSharedTokens:r.minSharedTokens},d=o.map(h=>new Set(he(h.title))),_=new Map;for(let h of d)for(let T of h)_.set(T,(_.get(T)??0)+1);let u=Math.max(2,Math.ceil(Math.sqrt(o.length))*4),E=new Map;d.forEach((h,T)=>{for(let f of h){let C=_.get(f);if(C<2||C>u)continue;let L=E.get(f);L||(L=[],E.set(f,L)),L.push(T)}});let l=Sa(t),p=new Date().toISOString(),g=Date.now(),O=0,A=new Map;for(let h=0;h<o.length;h++){A.clear();for(let T of d[h]){let f=E.get(T);if(f)for(let C of f)C>h&&A.set(C,(A.get(C)??0)+1)}for(let[T,f]of A){if(f<r.minSharedTokens)continue;let C=Zs(o[h].title,o[T].title,i,c);C.tier==="candidate"&&(O+=l.run(o[T].id,o[h].id,e,C.method,C.score,"pending",p,g).changes)}}return O}function Ra(t,e){return t.prepare("SELECT DISTINCT project FROM observations").all().map(s=>s.project).map(s=>{let n=pu(t,s,e.maxBackfillRows),o=mu(t,s,e);return{project:s,docs:n,candidates:o}})}function Aa(t,e,r,s,n){if(!s)return 0;let o=A=>t.prepare(`SELECT id, title, created_at_epoch FROM observations WHERE project = ? AND id != ? AND title IS NOT NULL AND created_at_epoch ${A} ${er} ORDER BY created_at_epoch DESC, id DESC LIMIT ?`).all(e,r,n.maxScan),i=o(">="),a=o("<"),c=[...i,...a].sort((A,h)=>rr(h.created_at_epoch)-rr(A.created_at_epoch)||h.id-A.id).slice(0,n.maxScan);if(c.length===0)return 0;let d=new Set(he(s));for(let A of c)for(let h of he(A.title))d.add(h);let{idfFn:_,docCount:u}=ga(t,e,d),E={cosineThreshold:n.cosineThreshold,vetoThetaIdf:fa(n.idfVetoDf,u),minSharedTokens:n.minSharedTokens};c.length===n.maxScan&&m.debug("DEDUP",`Tier-1 scan hit MAX_SCAN=${n.maxScan} for project ${e}; older rows covered by dedup-scan`);let l=Sa(t),p=new Date().toISOString(),g=Date.now(),O=0;for(let A of c){let h=Zs(s,A.title,_,E);h.tier==="candidate"&&(O+=l.run(r,A.id,e,h.method,h.score,"pending",p,g).changes)}return O}function Na(t,e,r){let s=Math.min(t.length,Math.max(0,Math.floor(e))),n=Math.max(s,t.length-Math.max(0,Math.floor(r))),o=i=>{let a=t.charCodeAt(i-1),c=t.charCodeAt(i);return a>=55296&&a<=56319&&c>=56320&&c<=57343};return o(s)&&s--,o(n)&&n++,{head:t.slice(0,s),tail:t.slice(n)}}var Ve=4e3,nr="[media prompt]",Oa="";function Ye(t){let e=Ge(t).trim();return e.length<=Ve?e:(m.debug("DB","Truncated stored prompt text to the configured cap",{originalLength:e.length,storedLength:Ve}),`${Na(e,Ve-1,0).head}\u2026`)}function Ia(t){return t.length>=Ve-1&&t.endsWith("\u2026")}function ba(t,e,r,s,n){let o=Date.now()-s,i=n!==void 0?"up.session_db_id = ?":"up.content_session_id = ?",a=n??e;return t.prepare(`
    SELECT
      up.*,
      s.memory_session_id,
      s.project,
      COALESCE(s.platform_source, '${y}') as platform_source
    FROM user_prompts up
    JOIN sdk_sessions s ON up.session_db_id = s.id
    WHERE ${i}
      AND up.prompt_text = ?
      AND up.created_at_epoch >= ?
    ORDER BY up.created_at_epoch DESC
    LIMIT 1
  `).get(a,r,o)??void 0}function La(t,e){let r=t.prepare(`
    SELECT up.prompt_number AS promptNumber, up.prompt_text AS text, up.submitted_by_agent_id AS agentId
    FROM user_prompts up
    WHERE up.session_db_id = ?
      AND (up.submitted_by_agent_id IS NULL OR up.submitted_by_agent_id = '${Oa}')
      AND ${tr}
    ORDER BY up.prompt_number ASC, up.created_at_epoch ASC, up.id ASC
  `).all(e),s=r.flatMap((n,o)=>n.agentId===null?[]:[{promptNumber:n.promptNumber,text:n.text,isFirstOfSession:o===0,isStoredCopyCut:Ia(n.text)}]);return{prompts:s,unattributedPromptCount:r.length-s.length}}var ya=120,fu=new RegExp(`<(?:${at.join("|")})(?=[\\s>/])`,"i");function Tu(t){let e=Ge(t.length>Ve?t.slice(0,Ve):t),r=e.search(fu);return r<0?e:e.slice(0,r)}function Ca(t){if(!t)return null;let e=Tu(t).trim();if(!e||e===nr)return null;let r=Array.from(e);return r.length<=ya?e:`${r.slice(0,ya-1).join("").trimEnd()}\u2026`}var gu=require("bun:sqlite");var Da=5e3,Su=4194304,ft=80;function va(t){let e=t.prepare("PRAGMA user_version");try{return e.get().user_version}finally{e.finalize()}}var Pr=class extends Error{reason="schema_newer_than_binary";constructor(e){super(e),this.name="SchemaNewerThanBinaryError"}};function $r(t,e){t.run(`PRAGMA busy_timeout = ${Da}`);let r=va(t);if(!(r<=e))throw new Pr(`SQLite database has schema v${r}; this claude-mem knows up to schema v${e}. Upgrade claude-mem before opening this database.`)}function Wr(t,e){$r(t,e),va(t)<e&&t.run(`PRAGMA user_version = ${e}`)}function Ma(t,e){t.transaction(()=>Wr(t,e)).immediate()}function hu(t){let e=t.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    LIMIT 1
  `);try{return e.get()!=null}finally{e.finalize()}}function mt(t,e,r){try{t.run(e)}catch(s){let n=s instanceof Error?s:new Error(String(s));throw m.warn("DB",`Failed to apply SQLite pragma ${r}`,{sql:e},n),s}}function en(t,e={}){let{enableWal:r=!0,enableIncrementalAutoVacuum:s=!0}=e;mt(t,`PRAGMA busy_timeout = ${Da}`,"busy_timeout"),mt(t,"PRAGMA foreign_keys = ON","foreign_keys"),mt(t,"PRAGMA synchronous = NORMAL","synchronous"),mt(t,`PRAGMA journal_size_limit = ${Su}`,"journal_size_limit"),s&&!hu(t)&&mt(t,"PRAGMA auto_vacuum = INCREMENTAL","auto_vacuum"),r&&mt(t,"PRAGMA journal_mode = WAL","journal_mode")}var ET=Date.UTC(2027,0,1);var Ru=80;function wa(t,e){return t.query("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?").get("table",e)!==null}function ka(t,e){t.transaction(()=>{wa(t,"observer_usage_tracking")||(t.run(`CREATE TABLE IF NOT EXISTS observer_model_calls (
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
      )`),t.run("CREATE INDEX IF NOT EXISTS idx_observer_model_calls_ended_at ON observer_model_calls(ended_at_epoch)"),wa(t,"observer_usage_legacy_daily")||Ou(t,e),t.run(`CREATE TABLE observer_usage_tracking (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        tracked_since_epoch INTEGER NOT NULL
      )`),t.query("INSERT INTO observer_usage_tracking (id, tracked_since_epoch) VALUES (1, ?)").run(e)),t.query("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Ru,new Date(e).toISOString())}).immediate()}var Ua=864e5,Au=1e12;function Nu(t,e){return(Math.floor(t/Ua)-(e-1))*Ua}function Ou(t,e){t.run(`CREATE TABLE observer_usage_legacy_daily (
    day_utc TEXT NOT NULL,
    model TEXT NOT NULL,
    discovery_tokens INTEGER NOT NULL,
    PRIMARY KEY (day_utc, model)
  ) WITHOUT ROWID`);let r=Nu(e,30);t.query(`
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
  `).run({$start:r,$cutover:e,$millis:Au})}var xa=require("node:crypto");function Fa(t){t.transaction(()=>{t.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_source_refs'").get()||t.exec(`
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
    `),t.exec(`
      CREATE TRIGGER IF NOT EXISTS library_deliverable_insert AFTER INSERT ON deliverables BEGIN
        INSERT INTO library_source_refs(deliverable_id) VALUES(NEW.id);
      END;
      CREATE TRIGGER IF NOT EXISTS library_deliverable_update AFTER UPDATE OF occurred_at_epoch ON deliverables BEGIN
        UPDATE library_source_refs SET event_at=NEW.occurred_at_epoch WHERE deliverable_id=NEW.id;
      END;
      CREATE TRIGGER IF NOT EXISTS library_deliverable_delete AFTER DELETE ON deliverables BEGIN
        DELETE FROM library_source_refs WHERE deliverable_id=OLD.id;
      END;
      CREATE TRIGGER IF NOT EXISTS library_media_link_insert AFTER INSERT ON observation_media_links BEGIN
        INSERT INTO library_source_refs(attachment_id) VALUES(NEW.attachment_id)
          ON CONFLICT(attachment_id) DO UPDATE SET asset_id=NULL;
      END;
    `);let e=`EXISTS(SELECT 1 FROM media_event_refs m JOIN media_events e ON e.event_key=m.event_key
      WHERE m.attachment_id=OLD.attachment_id AND e.state='retained' AND e.library_prompt_id IS NOT NULL)`;t.query("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='library_media_event_insert'").get()||t.exec("DROP TRIGGER IF EXISTS library_media_link_delete"),t.exec(`
      CREATE TRIGGER IF NOT EXISTS library_media_link_delete AFTER DELETE ON observation_media_links BEGIN
        DELETE FROM library_source_refs WHERE attachment_id=OLD.attachment_id AND NOT ${e}
          AND NOT EXISTS(SELECT 1 FROM observation_media_links WHERE attachment_id=OLD.attachment_id);
        UPDATE library_source_refs SET asset_id=NULL WHERE attachment_id=OLD.attachment_id;
      END;
      CREATE TRIGGER IF NOT EXISTS library_media_event_insert AFTER INSERT ON media_event_refs
      WHEN EXISTS(SELECT 1 FROM media_events WHERE event_key=NEW.event_key AND state='retained' AND library_prompt_id IS NOT NULL)
      BEGIN
        INSERT INTO library_source_refs(attachment_id) VALUES(NEW.attachment_id) ON CONFLICT DO NOTHING;
      END;
      CREATE TRIGGER IF NOT EXISTS library_media_event_delete AFTER DELETE ON media_event_refs BEGIN
        DELETE FROM library_source_refs WHERE attachment_id=OLD.attachment_id AND NOT ${e}
          AND NOT EXISTS(SELECT 1 FROM observation_media_links WHERE attachment_id=OLD.attachment_id);
      END;
    `)}).immediate()}var Hr=(...t)=>(0,xa.createHash)("sha256").update(JSON.stringify(t)).digest("hex");function Pa(t,e){!e||!t.query("SELECT 1 FROM library_source_refs WHERE asset_id IS NULL LIMIT 1").get()||t.transaction(()=>{let r=t.query(`
      SELECT r.rowid AS refId,r.deliverable_id,r.attachment_id,
        d.source_event_id,d.platform_source,d.content_session_id,d.output_slot,d.asset_version,d.sha256,d.occurred_at_epoch
      FROM library_source_refs r LEFT JOIN deliverables d ON d.id=r.deliverable_id
      WHERE r.asset_id IS NULL AND r.rowid>? ORDER BY r.rowid LIMIT 256`),s=t.query(`
      SELECT o.created_at_epoch AS at FROM observation_media_links l
      JOIN observations o ON o.id=l.observation_id WHERE l.attachment_id=?
      ORDER BY o.created_at_epoch, o.id LIMIT 1`),n=t.query(`SELECT e.created_at AS at FROM media_event_refs r
      JOIN media_events e ON e.event_key=r.event_key WHERE r.attachment_id=? AND e.state='retained'
      AND e.library_prompt_id IS NOT NULL ORDER BY e.created_at LIMIT 1`),o=t.query(`UPDATE library_source_refs SET
      asset_id=?, origin=?, source_event=?, output_slot=?, version=?, event_at=? WHERE rowid=?`),i=0;for(;;){let a=r.all(i);if(!a.length)break;for(let c of a){i=c.refId;let d=e,_,u,E,l;if(c.attachment_id!==null){let p=s.get(c.attachment_id)??n.get(c.attachment_id);if(!p)continue;d="media-v1",_=c.attachment_id,u="image",E="1",l=p.at}else _=c.source_event_id===null?Hr("deliverable",c.deliverable_id):Hr(c.platform_source,c.content_session_id,c.source_event_id),u=c.output_slot===null?"file":Hr(c.output_slot),E=c.asset_version===null?c.sha256??"1":Hr(c.asset_version),l=c.occurred_at_epoch;o.run(Sr(d,_,u,E),d,_,u,E,l,c.refId)}}})()}function Gr(t){let e=`a.id IN (${t.candidateAttachmentIdsSql})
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
      WHERE id IN (SELECT a.id FROM media_attachments a WHERE ${e})`]}var Br="SELECT event_key FROM media_events WHERE session_db_id=OLD.id",Iu=Gr({candidateAttachmentIdsSql:"SELECT attachment_id FROM observation_media_links WHERE observation_id=OLD.id",eventRefsBeingRemovedSql:"0",observationLinksBeingRemovedSql:"l.observation_id=OLD.id"}),bu=Gr({candidateAttachmentIdsSql:`SELECT attachment_id FROM media_event_refs WHERE event_key IN (${Br})`,eventRefsBeingRemovedSql:`r.event_key IN (${Br})`,observationLinksBeingRemovedSql:"0"}),jr="SELECT event_key FROM media_events WHERE library_prompt_id=OLD.id",Lu=Gr({candidateAttachmentIdsSql:`SELECT attachment_id FROM media_event_refs WHERE event_key IN (${jr})`,eventRefsBeingRemovedSql:`r.event_key IN (${jr})`,observationLinksBeingRemovedSql:"0"}),OT=Gr({candidateAttachmentIdsSql:"SELECT attachment_id FROM media_event_refs WHERE event_key=$eventKey",eventRefsBeingRemovedSql:"r.event_key=$eventKey",observationLinksBeingRemovedSql:"0"});function $a(t){t.query(`
    SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='trigger'
      AND name IN ('media_library_prompt_delete', 'media_observation_delete', 'media_session_delete'))
      AND EXISTS (
        VALUES ('media_events'), ('media_attachments'), ('media_event_refs'), ('observation_media_links'),
               ('media_cleanup_jobs'), ('media_event_results'), ('media_cloud_deletions')
        EXCEPT SELECT name FROM sqlite_master WHERE type='table'
      )
  `).get()&&tn(t)}function tn(t){t.transaction(()=>{t.exec(`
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
    `),Tt(t,"media_attachments","origin","TEXT NOT NULL DEFAULT 'native'"),Tt(t,"media_attachments","upload_attempts","INTEGER NOT NULL DEFAULT 0"),Tt(t,"media_attachments","upload_retry_at","INTEGER NOT NULL DEFAULT 0"),Tt(t,"media_attachments","upload_error","TEXT"),t.exec("CREATE INDEX IF NOT EXISTS idx_media_attachments_upload ON media_attachments(upload_state, upload_retry_at)"),Tt(t,"media_events","carry_prompt_number","INTEGER"),Tt(t,"media_events","library_prompt_id","INTEGER"),t.exec("CREATE INDEX IF NOT EXISTS idx_media_library_prompt ON media_events(library_prompt_id) WHERE library_prompt_id IS NOT NULL"),t.exec(`CREATE INDEX IF NOT EXISTS idx_media_events_carry ON media_events(session_db_id, carry_prompt_number)
      WHERE carry_prompt_number IS NOT NULL`),t.exec(`
      -- Recreated every startup so an older trigger definition never lingers.
      DROP TRIGGER IF EXISTS media_observation_delete;
      CREATE TRIGGER media_observation_delete AFTER DELETE ON observations BEGIN
        ${Iu.join(`;
        `)};
        DELETE FROM observation_media_links WHERE observation_id=OLD.id;
        DELETE FROM media_event_results WHERE observation_id=OLD.id;
      END;
      CREATE TRIGGER IF NOT EXISTS media_library_prompt_delete AFTER DELETE ON user_prompts BEGIN
        ${Lu.join(`;
        `)};
        DELETE FROM media_event_refs WHERE event_key IN (${jr});
        DELETE FROM media_event_results WHERE event_key IN (${jr});
        UPDATE media_events SET state='deleted' WHERE library_prompt_id=OLD.id;
      END;
      DROP TRIGGER IF EXISTS media_session_delete;
      CREATE TRIGGER media_session_delete BEFORE DELETE ON sdk_sessions BEGIN
        ${bu.join(`;
        `)};
        DELETE FROM media_event_refs WHERE event_key IN (${Br});
        DELETE FROM media_event_results WHERE event_key IN (${Br});
        UPDATE media_events SET state='deleted' WHERE session_db_id=OLD.id;
      END;
    `);let e=new Date().toISOString();t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(69,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(70,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(71,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(72,e)})()}function Tt(t,e,r,s){t.prepare(`PRAGMA table_info(${e})`).all().some(o=>o.name===r)||t.exec(`ALTER TABLE ${e} ADD COLUMN ${r} ${s}`)}var rn="\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Myanmar}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF",Wa=new RegExp(`[${rn}]`,"u"),bT=new RegExp(`[${rn}]+|[^\\s${rn}]+`,"gu");var MT=1440*60*1e3;var Xr=t=>`(SELECT state = 'ready' OR ${t}.id <= cursor FROM tool_uses_search_schema WHERE id = 1)`,$T=`
CREATE TRIGGER tool_uses_fts_ai AFTER INSERT ON tool_uses WHEN ${Xr("new")} BEGIN
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response) VALUES(new.id, new.tool_input, new.tool_response);
END;
CREATE TRIGGER tool_uses_fts_ad AFTER DELETE ON tool_uses WHEN ${Xr("old")} BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    VALUES('delete', old.id, old.tool_input, old.tool_response);
END;
CREATE TRIGGER tool_uses_fts_au AFTER UPDATE OF id, tool_input, tool_response ON tool_uses
WHEN old.id IS NOT new.id OR old.tool_input IS NOT new.tool_input OR old.tool_response IS NOT new.tool_response BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    SELECT 'delete', old.id, old.tool_input, old.tool_response WHERE ${Xr("old")};
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response)
    SELECT new.id, new.tool_input, new.tool_response WHERE ${Xr("new")};
END;`;var wu=require("bun:sqlite"),Xa=require("node:crypto");var qa=["title","subtitle","narrative","text"],Ka=["facts","concepts"],Va=["files_read","files_modified"],Ya=["project","type"],Ja=["request","investigated","learned","completed","next_steps","notes"];var GT=1024n*1024n;function ja(t){return`CASE WHEN json_valid(${t}) AND instr(${t}, char(0)) = 0 THEN
    CASE WHEN json_type(${t}) IN ('array', 'text') THEN coalesce((
      SELECT group_concat(value, ' ') FROM json_each(${t}) WHERE type = 'text'
    ), '') ELSE '' END
    ELSE ${t} END`}function Uu(t,e){let r=qa.map(n=>`${t}.${n}`),s=Ka.map(n=>`${t}.${n}`);return e?[...r,...s.map(ja),...Ya.map(n=>`${t}.${n}`),...Va.map(n=>ja(`${t}.${n}`))]:[...r,...s]}function ku(t,e){let r=Ja.map(s=>`${t}.${s}`);return e?[...r,`${t}.project`]:r}function Ga(t,e,r){return{index:`${t}_substring_fts`,cursor:`${t}_substring_cursor`,bodyVersion:(0,Xa.createHash)("sha256").update(JSON.stringify([xu(r,"row"),e])).digest("hex"),triggers:[`${t}_substring_ai`,`${t}_substring_ad`,`${t}_substring_au`],indexedColumns:["id",...e],columns:r}}var XT={observations:Ga("observation",[...qa,...Ka,...Ya,...Va],Uu),session_summaries:Ga("summary",[...Ja,"project"],ku)};function xu(t,e){return t(e,!0).map(r=>`coalesce(${r}, '')`).join(" || ' ' || ")}var qT=new RegExp("[ik]|(?=[^\\x00-\\x7f])\\p{Cased}","u");var Pu=require("bun:sqlite");var sn=`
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
`,nn=`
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
`;var za=`(SELECT id, rev,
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
      END AS candidate FROM sync_outbox))`,$u=`(SELECT * FROM ${za} ORDER BY id LIMIT 1)`;var qr=t=>`CASE WHEN json_valid(o.body) THEN json_extract(o.body, '$.payload.${t}') END`,Wu={kind:"o.kind",localId:"o.origin_local_id",rev:"o.entity_rev",deleted:"o.deleted",project:qr("project"),memory:qr("memory_session_id"),content:qr("content_session_id"),merged:qr("merged_into_project")};var $g=Pt("list_name");function Qa(t){t.run(`CREATE TABLE IF NOT EXISTS sync_recovery_jobs (
    id TEXT PRIMARY KEY, preview_token TEXT NOT NULL UNIQUE, device_id TEXT NOT NULL,
    scope_json TEXT NOT NULL, epoch TEXT, status TEXT NOT NULL, pause_reason TEXT,
    created_at_epoch INTEGER NOT NULL, updated_at_epoch INTEGER NOT NULL)`),t.run(`CREATE TABLE IF NOT EXISTS sync_recovery_items (
    job_id TEXT NOT NULL, kind TEXT NOT NULL, origin_local_id TEXT NOT NULL, entity_id TEXT NOT NULL,
    selected_rev TEXT NOT NULL, selected_sha256 TEXT NOT NULL, estimated_bytes INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'selected', queued_rev TEXT, queued_sha256 TEXT, queued_epoch TEXT,
    acknowledged_epoch TEXT, detail TEXT, updated_at_epoch INTEGER NOT NULL,
    PRIMARY KEY(job_id, kind, origin_local_id))`),t.query("PRAGMA table_info(sync_recovery_items)").all().some(r=>r.name==="queued_epoch")||t.run("ALTER TABLE sync_recovery_items ADD COLUMN queued_epoch TEXT"),t.run("CREATE INDEX IF NOT EXISTS idx_sync_recovery_selection ON sync_recovery_items(job_id, status, kind, origin_local_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_sync_recovery_entity_revision ON sync_recovery_items(entity_id, queued_rev, queued_sha256)"),t.run("CREATE INDEX IF NOT EXISTS idx_sync_recovery_jobs_active ON sync_recovery_jobs(device_id, status, created_at_epoch)"),t.run(`CREATE TABLE IF NOT EXISTS sync_recovery_receipts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, entity_id TEXT NOT NULL,
    entity_rev TEXT NOT NULL, operation_sha256 TEXT NOT NULL, epoch TEXT, event TEXT NOT NULL,
    created_at_epoch INTEGER NOT NULL)`)}var Za=`CASE WHEN json_valid(o.concepts) THEN CASE
    WHEN json_type(o.concepts) = 'array' THEN o.concepts
    WHEN json_type(o.concepts) = 'text' THEN json_array(json_extract(o.concepts, '$'))
    ELSE json_array(o.concepts) END ELSE json_array(o.concepts) END`;var gt=["observation","summary","prompt"];var or={observation:["title","subtitle","narrative","text","facts"],summary:["request","investigated","learned","completed","next_steps","notes"],prompt:["prompt_text"]};function ec(t){return t.map(e=>e?.trim()).filter(Boolean).join(`
`)}function Hu(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(r=>typeof r=="string"):[typeof e=="string"?e:t]}catch{return[t]}}function tc(t){return ec(or.observation.flatMap(e=>e==="facts"?Hu(t.facts):[t[e]]))}function rc(t){return ec(or.summary.map(e=>t[e]))}function sc(t){return t.prompt_text?.trim()??""}var on={observation:{table:"observations",render:tc},summary:{table:"session_summaries",render:rc},prompt:{table:"user_prompts",render:sc}},St=8,oS=1<<St;function nc(t){t.run(`
    CREATE TABLE IF NOT EXISTS search_vectors (
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${gt.map(e=>`'${e}'`).join(", ")})),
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
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${gt.map(e=>`'${e}'`).join(", ")})),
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
    `),!e){for(let s of gt)t.run(`INSERT INTO search_index_pages SELECT ?, id >> ${St}, 0, 0
          FROM ${on[s].table} GROUP BY id >> ${St}`,[s]);t.run(`INSERT OR IGNORE INTO search_index_pages SELECT doc_kind, doc_id >> ${St}, 0, 0
        FROM search_vectors GROUP BY doc_kind, doc_id >> ${St}`)}let r=(s,n,o)=>`
      INSERT INTO search_index_pages (kind, page, documents, vectors)
        VALUES (${s}, ${n} >> ${St}, ${o==="documents"?1:0}, ${o==="vectors"?1:0})
      ON CONFLICT (kind, page) DO UPDATE SET ${o} = ${o} + 1;
    `;for(let s of["INSERT","UPDATE","DELETE"]){let n=s==="UPDATE"?["OLD","NEW"]:[s==="INSERT"?"NEW":"OLD"];t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_vectors_${s} AFTER ${s} ON search_vectors
        BEGIN ${n.map(o=>r(`${o}.doc_kind`,`${o}.doc_id`,"vectors")).join(" ")} END`),t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_failures_${s} AFTER ${s} ON search_vector_failures
        BEGIN ${n.map(o=>r(`${o}.doc_kind`,`${o}.doc_id`,"vectors")).join(" ")} END`);for(let o of gt){let{table:i}=on[o],a=["id",...or[o]],c=s==="UPDATE"?` OF ${a.join(", ")} ON ${i} WHEN ${a.map(d=>`NEW.${d} IS NOT OLD.${d}`).join(" OR ")}`:` ON ${i}`;t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_${o}_${s} AFTER ${s}${c}
          BEGIN ${n.map(d=>r(`'${o}'`,`${d}.id`,"documents")).join(" ")} END`)}}}).immediate();for(let e of gt){let{table:r}=on[e],s=["id",...or[e]],n=`DELETE FROM search_vectors WHERE doc_kind = '${e}' AND doc_id = OLD.id; DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id;`,o="UPDATE search_index_revisions SET documents = documents + 1 WHERE id = 1;",i=s.map(a=>`NEW.${a} IS NOT OLD.${a}`).join(" OR ");t.run(`
      CREATE TRIGGER IF NOT EXISTS search_vectors_${e}_delete AFTER DELETE ON ${r}
      BEGIN ${n} END;
      CREATE TRIGGER IF NOT EXISTS search_vectors_${e}_update
      AFTER UPDATE OF ${s.join(", ")} ON ${r}
      WHEN ${i}
      BEGIN ${n} END;
      CREATE TRIGGER IF NOT EXISTS search_vector_failures_${e}_delete AFTER DELETE ON ${r}
      BEGIN DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS search_vector_failures_${e}_update
      AFTER UPDATE OF ${s.join(", ")} ON ${r}
      WHEN ${i}
      BEGIN DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_insert AFTER INSERT ON ${r}
      BEGIN ${o} END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_delete AFTER DELETE ON ${r}
      BEGIN ${o} END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_update
      AFTER UPDATE OF ${s.join(", ")} ON ${r}
      WHEN ${i}
      BEGIN ${o} END;
    `)}}var cc=5*6e4,oc=`
  CREATE TABLE IF NOT EXISTS sync_entity_heads (
    entity_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_device_id TEXT NOT NULL,
    origin_local_id TEXT NOT NULL,
    entity_rev TEXT NOT NULL,
    operation_sha256 TEXT NOT NULL,
    deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
    updated_at_epoch INTEGER NOT NULL
  )`,ic=`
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
  )`,ac=`
  CREATE TABLE IF NOT EXISTS sync_launch_exclusions (
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_local_id TEXT NOT NULL,
    through_rev TEXT NOT NULL,
    PRIMARY KEY (kind, origin_local_id)
  )`,k=t=>typeof t=="object"&&t!==null?JSON.stringify(t):t??null;function dc(t){let e=[],r=[],s=new Set,n=new Set;for(let o of t){for(let i of o.files_read??[])!i||s.has(i)||(s.add(i),e.push(i));for(let i of o.files_modified??[])!i||n.has(i)||(n.add(i),r.push(i))}return{files_read:e,files_edited:r}}var Bu=200,ju=1e3,an=`char(${[9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279].join(", ")})`,Gu=56,Xu=57;function qu(t){return`session_summaries ss ${t?"JOIN":"LEFT JOIN"} sdk_sessions s ON s.memory_session_id = ss.memory_session_id`}function cn(t){let e=Number(t);return Number.isSafeInteger(e)&&e>0?e:void 0}function dn(t){return typeof t.merged_into_project=="string"&&t.merged_into_project?[t.project,t.merged_into_project]:[t.project]}function un(t,e){return e<=0?[]:Array.from({length:e},(r,s)=>s===0?t:0)}var ln=class{db;syncOpsEnabled;onSearchDocumentSaved;statementCache=new Map;localSyncDeviceId="";constructor(e=es,r={}){this.syncOpsEnabled=r.syncOpsEnabled??!0,this.onSearchDocumentSaved=r.onSearchDocumentSaved,e instanceof _n.Database?this.db=e:(e!==":memory:"&&It($),this.db=new _n.Database(e)),$r(this.db,ft),en(this.db),Ma(this.db,ft),$a(this.db),this.initializeSchema(),this.ensureWorkerPortColumn(),this.ensurePromptTrackingColumns(),this.removeSessionSummariesUniqueConstraint(),this.addObservationHierarchicalFields(),this.makeObservationsTextNullable(),this.createUserPromptsTable(),this.ensureDiscoveryTokensColumn(),this.createPendingMessagesTable(),this.renameSessionIdColumns(),this.addFailedAtEpochColumn(),this.addOnUpdateCascadeToForeignKeys(),this.addObservationContentHashColumn(),this.addSessionCustomTitleColumn(),this.addSessionPlatformSourceColumn(),this.addObservationModelColumns(),this.ensureMergedIntoProjectColumns(),this.addObservationSubagentColumns(),this.addObservationsUniqueContentHashIndex(),this.addObservationsMetadataColumn(),this.dropDeadPendingMessagesColumns(),this.ensurePendingMessagesToolUseIdColumn(),this.dropWorkerPidColumn(),this.ensureSDKSessionsPlatformContentIdentity(),this.ensureUserPromptsSessionDbId(),this.ensurePendingMessagesSessionToolUniqueIndex(),this.ensureSyncedAtColumns(),this.ensureSyncOriginColumns(),this.ensureSyncOutbox(),this.ensureSyncEntityLedger(),this.ensureSyncRevisionTextAffinity(),this.initializeSyncHubLaunchBaseline(),this.normalizeConceptTags(),this.ensureSDKSessionsObservedColumns(),this.ensureToolUsesTable(),this.ensureCommittedToolUsesTable(),this.ensureDeletedSessionCutoffTriggers(),this.ensureTelegramWrapupsTable(),this.addDedupTables(),this.refreshUnicodeTitleNormKeys(),this.ensureReinforcementColumns(),this.ensureSessionCwdColumn(),this.dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(),this.ensureProjectNocaseIndexes(),this.ensureAdvisorCallsTable(),this.ensureSessionProjectKeySourceColumn(),this.requeuePromptsDeadLetteredForSize(),this.ensureWorkStateTable(),this.ensureDeliverablesTable(),this.ensureHookSpoolConsumedTable(),this.ensureProjectRecencyIndexes(),this.ensureViewerDateIndexes(),this.ensureSessionCatalogRecencyIndex(),this.ensureMergedIntoProjectCoveringIndexes(),this.ensureNativePromptIdentity(),this.ensureObservationFileIndex(),this.ensureHistoryReplayReceiptsTable(),this.ensurePrivatePromptTurnsTable(),this.ensureHistoryReplayProjects(),tn(this.db),Fa(this.db),this.db.exec(`CREATE TABLE IF NOT EXISTS library_erased_turns (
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
    END;`),Hs(this.db),ka(this.db,Date.now()),this.ensureSearchVectors()}ensureSearchVectors(){this.db.transaction(()=>{nc(this.db)}).immediate()}ensureHistoryReplayReceiptsTable(){this.db.run(`CREATE TABLE IF NOT EXISTS history_replay_receipts (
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
          AND o.metadata ->> '$.importSource.projectId' IS NOT NULL`).all(),r=new Map;for(let n of e){let o=[n.provider,n.conversation_id,n.project_id],i=JSON.stringify(o),a=r.get(i)??{key:o,names:new Set};r.set(i,a);let c=n.memory_session_id!==null&&Mi(vi(n.provider,n.conversation_id,n.project_id,n.project),n.memory_session_id);a.names.add(c?n.project:null)}let s=this.db.prepare("INSERT OR IGNORE INTO history_replay_projects VALUES (?, ?, ?, ?)");for(let{key:n,names:o}of r.values()){let[i]=o;o.size===1&&i!==null&&s.run(...n,i)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(78,new Date().toISOString())}).immediate()}ensurePrivatePromptTurnsTable(){this.db.transaction(()=>{this.db.run(`CREATE TABLE IF NOT EXISTS private_prompt_turns (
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
      )`),this.db.run("CREATE INDEX IF NOT EXISTS idx_observation_files_observation ON observation_files(observation_id)");let e=r=>`SELECT o.id, je.value FROM observations o, json_each(o.${r}) je
         WHERE json_valid(o.${r}) AND json_type(o.${r}) = 'array' AND je.type = 'text'`;this.db.run(`INSERT OR IGNORE INTO observation_files(observation_id, path)
        ${e("files_read")} UNION ${e("files_modified")}`),this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(68,new Date().toISOString())}).immediate()}indexObservationFiles(e,r,s){let n=new Set;for(let i of[...r,...s])typeof i=="string"&&i.length>0&&n.add(i);if(n.size===0)return;let o=this.cachedStatement("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of n)o.run(i,e)}ensureNativePromptIdentity(){this.db.transaction(()=>{let e=this.db.query("PRAGMA table_info(user_prompts)").all();for(let r of["native_prompt_id","native_prompt_hash","workspace_sync_account","submitted_by_agent_id"])e.some(s=>s.name===r)||this.db.run(`ALTER TABLE user_prompts ADD COLUMN ${r} TEXT`);e.some(r=>r.name==="live_owner_input")||this.db.run("ALTER TABLE user_prompts ADD COLUMN live_owner_input INTEGER NOT NULL DEFAULT 0"),this.db.run("CREATE INDEX IF NOT EXISTS idx_live_owner_prompt_time ON user_prompts(created_at_epoch DESC,id DESC) WHERE live_owner_input=1"),this.db.run("CREATE INDEX IF NOT EXISTS idx_live_owner_prompt_session ON user_prompts(session_db_id,created_at_epoch DESC,id DESC) WHERE live_owner_input=1"),this.db.run(`CREATE TABLE IF NOT EXISTS workspace_prompt_sources (
        platform_source TEXT NOT NULL, content_session_id TEXT NOT NULL, transcript_id TEXT NOT NULL,
        prompt_row_id INTEGER REFERENCES user_prompts(id) ON DELETE SET NULL,
        PRIMARY KEY(platform_source, content_session_id, transcript_id))`),this.db.run("CREATE INDEX IF NOT EXISTS idx_workspace_prompt_rows ON workspace_prompt_sources(prompt_row_id)"),this.db.run(`CREATE TRIGGER IF NOT EXISTS remember_deleted_transcript_prompt BEFORE DELETE ON user_prompts
        WHEN OLD.origin_device_id IS NULL AND OLD.native_prompt_id GLOB 'transcript:*'
        BEGIN
          INSERT OR IGNORE INTO workspace_prompt_sources(platform_source, content_session_id, transcript_id, prompt_row_id)
          SELECT COALESCE(NULLIF(s.platform_source,''), '${y}'), s.content_session_id,
            OLD.native_prompt_id, NULL FROM sdk_sessions s WHERE s.id = OLD.session_db_id;
        END`),this.db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_native_identity
        ON user_prompts(session_db_id, native_prompt_id) WHERE native_prompt_id IS NOT NULL`),this.db.run(`CREATE INDEX IF NOT EXISTS idx_user_prompts_legacy_window
        ON user_prompts(session_db_id, created_at_epoch) WHERE native_prompt_id IS NULL`)}).immediate()}refreshUnicodeTitleNormKeys(){this.db.transaction(()=>{if(this.db.query("SELECT version FROM schema_versions WHERE version = 65").get())return;let e=this.db.prepare(`SELECT o.id, o.project, o.title, o.agent_id, o.agent_type,
        s.platform_source FROM observations o LEFT JOIN sdk_sessions s
        ON s.memory_session_id = o.memory_session_id ORDER BY o.id`),r=this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?");try{for(let s of Re(e)){let n=s;r.run(sr(n.project,n.platform_source,n.title,pt(n.agent_id,n.agent_type)),n.id)}this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(65,new Date().toISOString())}finally{e.finalize(),r.finalize()}}).immediate()}getIndexColumns(e){return this.db.query(`PRAGMA index_info(${JSON.stringify(e)})`).all().map(r=>r.name)}hasUniqueIndexOnColumns(e,r){return this.db.query(`PRAGMA index_list(${e})`).all().some(n=>{if(n.unique!==1)return!1;let o=this.getIndexColumns(n.name);return o.length===r.length&&o.every((i,a)=>i===r[a])})}resolvePromptSessionDbId(e,r,s){if(r!==void 0)return r;let n=s?v(s):void 0;return n?this.db.prepare(`
        SELECT id
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
        LIMIT 1
      `).get(y,n,e)?.id??null:this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE content_session_id = ?
      ORDER BY CASE COALESCE(NULLIF(platform_source, ''), '${y}')
        WHEN '${y}' THEN 0
        ELSE 1
      END, id
      LIMIT 1
    `).get(e)?.id??null}addDedupTables(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(r=>r.name==="occurrence_count")||this.db.run("ALTER TABLE observations ADD COLUMN occurrence_count INTEGER NOT NULL DEFAULT 1"),e.some(r=>r.name==="title_norm_key")||this.db.run("ALTER TABLE observations ADD COLUMN title_norm_key TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_title_norm ON observations(project, title_norm_key)"),this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_token_df_project ON token_df(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_project ON observation_dedup_candidates(project, status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_obs ON observation_dedup_candidates(observation_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Gu,new Date().toISOString())}dropWorkerPidColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(32),s=this.db.query("PRAGMA table_info(pending_messages)").all().some(n=>n.name==="worker_pid");if(!(e&&!s)){if(s)try{this.db.run("DROP INDEX IF EXISTS idx_pending_messages_worker_pid"),this.db.run("ALTER TABLE pending_messages DROP COLUMN worker_pid"),m.debug("DB","Dropped worker_pid column and its index from pending_messages")}catch(n){m.warn("DB","Failed to drop worker_pid column from pending_messages",{},n instanceof Error?n:new Error(String(n)));return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(32,new Date().toISOString())}}ensureSDKSessionsPlatformContentIdentity(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(33),r=this.hasUniqueIndexOnColumns("sdk_sessions",["content_session_id"]),s=this.hasUniqueIndexOnColumns("sdk_sessions",["platform_source","content_session_id"]),o=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source");if(!(e&&!r&&s&&o)){if(o||this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${y}'`),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${y}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),r){this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildSdkSessionsWithCompositeIdentity(e),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK");let a=i instanceof Error?i:new Error(String(i));throw m.error("DB","Failed to rebuild sdk_sessions with composite identity, rolled back",{},a),i}finally{this.db.run("PRAGMA foreign_keys = ON")}return}this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}}rebuildSdkSessionsWithCompositeIdentity(e){this.db.run("DROP TABLE IF EXISTS sdk_sessions_new"),this.db.run(`
      CREATE TABLE sdk_sessions_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_session_id TEXT NOT NULL,
        memory_session_id TEXT UNIQUE,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL DEFAULT '${y}',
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
        COALESCE(NULLIF(platform_source, ''), '${y}'),
        user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch,
        status, worker_port, prompt_counter, custom_title
      FROM sdk_sessions
    `),this.db.run("DROP TABLE sdk_sessions"),this.db.run("ALTER TABLE sdk_sessions_new RENAME TO sdk_sessions"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}ensureUserPromptsSessionDbId(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(34);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='user_prompts'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString());return}let n=this.db.query("PRAGMA table_info(user_prompts)").all().some(c=>c.name==="session_db_id"),i=this.db.query("PRAGMA foreign_key_list(user_prompts)").all().some(c=>c.table==="sdk_sessions"&&c.from==="content_session_id");if(e&&n&&!i)return;let a=n?`COALESCE(up.session_db_id, (
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${y}')
            WHEN '${y}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        ))`:`(
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${y}')
            WHEN '${y}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        )`;this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildUserPromptsWithSessionDbId(e,a),this.db.run("COMMIT")}catch(c){this.db.run("ROLLBACK");let d=c instanceof Error?c:new Error(String(c));throw m.error("DB","Failed to rebuild user_prompts with session_db_id, rolled back",{},d),c}finally{this.db.run("PRAGMA foreign_keys = ON")}}rebuildUserPromptsWithSessionDbId(e,r){this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_new"),this.db.run(`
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
        ${r},
        up.content_session_id,
        up.prompt_number,
        up.prompt_text,
        up.created_at,
        up.created_at_epoch
      FROM user_prompts up
    `),this.db.run("DROP TABLE user_prompts"),this.db.run("ALTER TABLE user_prompts_new RENAME TO user_prompts"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_session ON user_prompts(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_claude_session ON user_prompts(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_created ON user_prompts(created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_prompt_number ON user_prompts(prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_lookup ON user_prompts(session_db_id, prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_content_lookup ON user_prompts(content_session_id, prompt_number)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString())}ensurePendingMessagesSessionToolUniqueIndex(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(35);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString());return}let s=this.hasUniqueIndexOnColumns("pending_messages",["session_db_id","tool_use_id"]);if(!(e&&s)){this.db.run("BEGIN TRANSACTION");try{this.recreatePendingSessionToolUniqueIndex(e),this.db.run("COMMIT")}catch(n){this.db.run("ROLLBACK");let o=n instanceof Error?n:new Error(String(n));throw m.error("DB","Failed to recreate ux_pending_session_tool index, rolled back",{},o),n}}}recreatePendingSessionToolUniqueIndex(e){this.db.run("DROP INDEX IF EXISTS ux_pending_session_tool"),this.db.run(`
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
    `),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString())}ensureSyncedAtColumns(){for(let e of["observations","session_summaries","user_prompts"])this.db.query(`PRAGMA table_info(${e})`).all().some(n=>n.name==="synced_at")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN synced_at INTEGER`),m.debug("DB",`Added synced_at column to ${e} table`)),this.db.run(`CREATE INDEX IF NOT EXISTS idx_${e}_unsynced ON ${e}(id) WHERE synced_at IS NULL`);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(39,new Date().toISOString())}ensureSyncOriginColumns(){for(let e of["observations","session_summaries","user_prompts"]){let r=this.db.query(`PRAGMA table_info(${e})`).all(),s=new Set(r.map(n=>n.name));s.has("origin_device_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_device_id TEXT`),m.debug("DB",`Added origin_device_id column to ${e} table`)),s.has("origin_local_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_local_id TEXT`),m.debug("DB",`Added origin_local_id column to ${e} table`)),s.has("sync_rev")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'`),m.debug("DB",`Added sync_rev column to ${e} table`)),this.db.run(`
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
    `);let e=new Set(this.db.query("PRAGMA table_info(sync_outbox)").all().map(r=>r.name));e.has("canonical_body")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN canonical_body TEXT"),e.has("operation_sha256")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN operation_sha256 TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(42,new Date().toISOString())}ensureSyncRevisionTextAffinity(){let e=[{table:"observations",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"session_summaries",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"user_prompts",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"sync_outbox",column:"rev",temporary:"rev_text_v46"}],r=(i,a)=>this.db.query(`PRAGMA table_info(${i})`).all().find(c=>c.name===a),s=i=>i?.type.trim().toUpperCase()==="TEXT";if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(46)&&e.every(i=>s(r(i.table,i.column))))return;this.db.transaction(()=>{for(let i of e){let a=this.db.query(`PRAGMA table_info(${i.table})`).all(),c=a.find(_=>_.name===i.column);if(!c)throw new Error(`schema v46: missing ${i.table}.${i.column}`);for(let _ of Re(this.db.query(`
          SELECT CAST(id AS TEXT) AS row_id,
                 typeof(${i.column}) AS storage_type,
                 CAST(${i.column} AS TEXT) AS revision
          FROM ${i.table}
        `))){let u=_;if(u.storage_type==="real")throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} is REAL and unrecoverably rounded`);if(u.storage_type!=="integer"&&u.storage_type!=="text")throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} has unsupported ${u.storage_type} storage`);try{de(u.revision,{positive:!0})}catch{throw new Error(`schema v46: ${i.table}.${i.column} row ${u.row_id} is not a positive canonical uint64 revision`)}}if(s(c))continue;if(a.some(_=>_.name===i.temporary))throw new Error(`schema v46: unexpected temporary column ${i.table}.${i.temporary}`);this.db.run(`ALTER TABLE ${i.table} ADD COLUMN ${i.temporary} TEXT NOT NULL DEFAULT '1'`),this.db.run(`UPDATE ${i.table} SET ${i.temporary} = CAST(${i.column} AS TEXT)`);let d=this.db.prepare(`
          SELECT CAST(id AS TEXT) AS row_id
          FROM ${i.table}
          WHERE ${i.temporary} <> CAST(${i.column} AS TEXT)
          LIMIT 1
        `).get();if(d)throw new Error(`schema v46: failed to copy ${i.table}.${i.column} row ${d.row_id} exactly`);this.db.run(`ALTER TABLE ${i.table} DROP COLUMN ${i.column}`),this.db.run(`ALTER TABLE ${i.table} RENAME COLUMN ${i.temporary} TO ${i.column}`)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(46,new Date().toISOString())})()}ensureSyncEntityLedger(){Qa(this.db),this.db.run(oc),this.widenSyncKindCheck("sync_entity_heads",oc),this.db.run(ic),new Set(this.db.query("PRAGMA table_info(sync_content_outbox)").all().map(r=>r.name)).has("deleted")||(this.db.run("ALTER TABLE sync_content_outbox ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0"),this.db.run(`
        UPDATE sync_content_outbox
        SET deleted = CASE WHEN json_extract(body, '$.deleted') = 1 THEN 1 ELSE 0 END
      `)),this.widenSyncKindCheck("sync_content_outbox",ic),this.db.run("CREATE INDEX IF NOT EXISTS idx_sync_content_outbox_kind_pending ON sync_content_outbox(kind, deleted DESC, id)"),this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(44,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(45,new Date().toISOString())}widenSyncKindCheck(e,r){let s=this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(e);if(!s||s.sql.includes("'work_state'"))return;let n=this.db.query(`PRAGMA table_info(${e})`).all().map(i=>i.name).join(", "),o=`${e}_pre_work_state`;this.db.transaction(()=>{this.db.run(`DROP TABLE IF EXISTS ${o}`),this.db.run(`ALTER TABLE ${e} RENAME TO ${o}`),this.db.run(r),this.db.run(`INSERT INTO ${e} (${n}) SELECT ${n} FROM ${o}`),this.db.run(`DROP TABLE ${o}`)}).immediate(),m.info("DB",`Rebuilt ${e} to admit the work_state sync kind`)}initializeSyncHubLaunchBaseline(){let e=[{table:"observations",kind:"observation"},{table:"session_summaries",kind:"summary"},{table:"user_prompts",kind:"prompt"}],r=this.db.prepare(`
      SELECT 1 AS present FROM sqlite_master
      WHERE type = 'table' AND name = 'sync_launch_exclusions'
    `).get()!=null;this.db.run(ac),this.widenSyncKindCheck("sync_launch_exclusions",ac);let s=this.db.prepare("SELECT version, applied_at FROM schema_versions WHERE version = ?").get(47);if(!s){let a=Date.now();this.db.transaction(()=>{this.db.run("DELETE FROM sync_launch_exclusions");for(let{table:_,kind:u}of e)this.db.prepare(`
            INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
            SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
            FROM ${_}
            WHERE origin_device_id IS NULL
          `).run(u),this.db.prepare(`
            UPDATE ${_} SET synced_at = ?
            WHERE synced_at IS NULL AND origin_device_id IS NULL
          `).run(a);this.db.run("DELETE FROM sync_outbox"),this.db.run("DELETE FROM sync_content_outbox"),this.db.run("DELETE FROM sync_dead_letter"),this.db.run("DELETE FROM sync_state");let d=new Date(a).toISOString();this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(47,d),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,d)})();return}if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(48)&&r)return;let o=Date.parse(s.applied_at);if(!Number.isSafeInteger(o)||o<0)throw new Error(`schema v48: invalid v47 applied_at ${s.applied_at}`);this.db.transaction(()=>{for(let{table:a,kind:c}of e)this.db.prepare(`
          INSERT OR IGNORE INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
          SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
          FROM ${a}
          WHERE origin_device_id IS NULL
            AND synced_at > 0
            AND synced_at <= ?
        `).run(c,o);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,new Date().toISOString())})()}normalizeConceptTags(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(49))return;let r=0;this.db.transaction(()=>{let n=this.db.prepare(`
        SELECT CAST(id AS TEXT) AS id, origin_device_id, CAST(sync_rev AS TEXT) AS sync_rev
        FROM observations
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `).all();r=n.length,this.db.run(`
        UPDATE observations
        SET concepts = (
          SELECT json_group_array(
            CASE WHEN instr(value, ':') > 0
                 THEN trim(substr(value, 1, instr(value, ':') - 1))
                 ELSE value END)
          FROM json_each(observations.concepts))
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `);for(let o of n){if(o.origin_device_id!==null)continue;let i=Ze(o.sync_rev);this.db.prepare(`
          UPDATE observations SET sync_rev = ?, synced_at = NULL
          WHERE id = ? AND origin_device_id IS NULL
        `).run(i,o.id)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(49,new Date().toISOString())})(),m.debug("DB",`Normalized prefixed concept tags in ${r} observations (v49)`)}dropDeadPendingMessagesColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(31),r=this.db.query("PRAGMA table_info(pending_messages)").all(),s=new Set(r.map(i=>i.name)),o=["retry_count","failed_at_epoch","completed_at_epoch"].filter(i=>s.has(i));if(!(e&&o.length===0)){if(o.length>0){this.db.run("BEGIN TRANSACTION");try{this.db.run("DELETE FROM pending_messages WHERE status NOT IN ('pending', 'processing')");for(let i of o)this.db.run(`ALTER TABLE pending_messages DROP COLUMN ${i}`),m.debug("DB",`Dropped dead column ${i} from pending_messages`);e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString()),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK"),m.warn("DB","Failed to drop dead columns from pending_messages",{},i instanceof Error?i:new Error(String(i)));return}return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString())}}initializeSchema(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(4,new Date().toISOString()),this.ensureObservationsTypeCheckRemoved()}ensureObservationsTypeCheckRemoved(){if(this.db.query("SELECT 1 FROM schema_versions WHERE version = 79").get())return;let e=this.db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'observations'").get(),r=/\s*CHECK\s*\(\s*type\s+IN\s*\([^)]*\)\s*\)/i;if(!e?.sql||!r.test(e.sql)){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString());return}let s=e.sql.replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?observations["`\]]?/i,"CREATE TABLE observations_new").replace(r,""),o=this.db.query("PRAGMA table_info(observations)").all().map(c=>`"${c.name.replace(/"/g,'""')}"`).join(", "),i=this.db.query("SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'observations' AND sql IS NOT NULL").all().map(c=>c.sql),a=this.db.query("PRAGMA foreign_keys").get();this.db.run("PRAGMA foreign_keys = OFF");try{this.db.transaction(()=>{this.db.run(s),this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run(`
          UPDATE sqlite_sequence AS replacement SET seq = previous.seq
          FROM sqlite_sequence AS previous
          WHERE replacement.name = 'observations_new' AND previous.name = 'observations'
            AND replacement.seq < previous.seq
        `),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations");for(let c of i)this.db.run(c);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString())}).immediate()}finally{this.db.run(`PRAGMA foreign_keys = ${a.foreign_keys?"ON":"OFF"}`)}m.debug("DB","Removed legacy CHECK constraint from observations.type")}ensureWorkerPortColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(s=>s.name==="worker_port")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN worker_port INTEGER"),m.debug("DB","Added worker_port column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(5,new Date().toISOString())}ensurePromptTrackingColumns(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(a=>a.name==="prompt_counter")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN prompt_counter INTEGER DEFAULT 0"),m.debug("DB","Added prompt_counter column to sdk_sessions table")),this.db.query("PRAGMA table_info(observations)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE observations ADD COLUMN prompt_number INTEGER"),m.debug("DB","Added prompt_number column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(a=>a.name==="prompt_number")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN prompt_number INTEGER"),m.debug("DB","Added prompt_number column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(6,new Date().toISOString())}repairOrphanedSessionParents(e){let r=this.db.prepare(`
      SELECT COUNT(DISTINCT c.memory_session_id) AS n
      FROM ${e} c
      WHERE c.memory_session_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.memory_session_id = c.memory_session_id)
    `).get().n;r!==0&&(this.db.run(`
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
    `),m.warn("DB",`Created ${r} stub sdk_sessions parent(s) for orphaned ${e} rows before rebuild (#3378)`))}hasMemorySessionIdOnUpdateCascade(e){return this.db.query(`PRAGMA foreign_key_list(${e})`).all().some(s=>s.table==="sdk_sessions"&&s.from==="memory_session_id"&&s.on_update==="CASCADE")}carryLiveColumnsOntoNewTable(e,r,s){let n=this.db.query(`PRAGMA table_info(${e})`).all(),o=n.filter(i=>!s.includes(i.name));for(let i of o){let a=i.type?` ${i.type}`:"",c=i.dflt_value===null||i.dflt_value===void 0?"":` DEFAULT ${i.dflt_value}`;this.db.run(`ALTER TABLE ${r} ADD COLUMN "${i.name}"${a}${c}`),m.debug("DB",`Carried ${i.name} over the ${e} rebuild (#3849)`)}return n.map(i=>i.name)}removeSessionSummariesUniqueConstraint(){if(!this.db.query("PRAGMA index_list(session_summaries)").all().some(a=>a.unique===1&&a.origin==="u")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString());return}m.debug("DB","Removing UNIQUE constraint from session_summaries.memory_session_id"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("session_summaries");let s=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","created_at","created_at_epoch"],o=this.db.query("PRAGMA table_info(session_summaries)").all().filter(a=>!s.includes(a.name));this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.db.run(`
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
    `);for(let a of o){let c=a.type?` ${a.type}`:"",d=a.dflt_value===null||a.dflt_value===void 0?"":` DEFAULT ${a.dflt_value}`;this.db.run(`ALTER TABLE session_summaries_new ADD COLUMN "${a.name}"${c}${d}`),m.debug("DB",`Carried ${a.name} over the session_summaries UNIQUE-constraint rebuild (#3890)`)}let i=[...s,...o.map(a=>a.name)].map(a=>`"${a}"`).join(", ");this.db.run(`
      INSERT INTO session_summaries_new (${i})
      SELECT ${i}
      FROM session_summaries
    `),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `),this.recreateFtsTriggersIfIndexed("session_summaries"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString()),m.debug("DB","Successfully removed UNIQUE constraint from session_summaries.memory_session_id")}addObservationHierarchicalFields(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(8))return;if(this.db.query("PRAGMA table_info(observations)").all().some(n=>n.name==="title")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString());return}m.debug("DB","Adding hierarchical fields to observations table"),this.db.run(`
      ALTER TABLE observations ADD COLUMN title TEXT;
      ALTER TABLE observations ADD COLUMN subtitle TEXT;
      ALTER TABLE observations ADD COLUMN facts TEXT;
      ALTER TABLE observations ADD COLUMN narrative TEXT;
      ALTER TABLE observations ADD COLUMN concepts TEXT;
      ALTER TABLE observations ADD COLUMN files_read TEXT;
      ALTER TABLE observations ADD COLUMN files_modified TEXT;
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString()),m.debug("DB","Successfully added hierarchical fields to observations table")}makeObservationsTextNullable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(9))return;let s=this.db.query("PRAGMA table_info(observations)").all().find(n=>n.name==="text");if(!s||s.notnull===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString());return}m.debug("DB","Making observations.text nullable"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("observations"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.db.run(`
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
    `),this.recreateFtsTriggersIfIndexed("observations"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString()),m.debug("DB","Successfully made observations.text nullable")}recreateFtsTriggersIfIndexed(e){let r=`${e}_fts`;this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").all(r).length>0&&(this.db.run(`INSERT INTO ${r}(${r}) VALUES('rebuild')`),this.db.run(e==="observations"?sn:nn))}createUserPromptsTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(10))return;if(this.db.query("PRAGMA table_info(user_prompts)").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString());return}m.debug("DB","Creating user_prompts table"),this.db.run("BEGIN TRANSACTION"),this.db.run(`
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
    `),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString()),m.debug("DB","Successfully created user_prompts table")}ensureDiscoveryTokensColumn(){this.db.query("PRAGMA table_info(observations)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE observations ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),m.debug("DB","Added discovery_tokens column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),m.debug("DB","Added discovery_tokens column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(11,new Date().toISOString())}createPendingMessagesTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(16))return;if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString());return}m.debug("DB","Creating pending_messages table"),this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_session ON pending_messages(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_status ON pending_messages(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_claude_session ON pending_messages(content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString()),m.debug("DB","pending_messages table created successfully")}renameSessionIdColumns(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(17))return;m.debug("DB","Checking session ID columns for semantic clarity rename");let r=0,s=(n,o,i)=>{let a=this.db.query(`PRAGMA table_info(${n})`).all(),c=a.some(_=>_.name===o);return a.some(_=>_.name===i)?!1:c?(this.db.run(`ALTER TABLE ${n} RENAME COLUMN ${o} TO ${i}`),m.debug("DB",`Renamed ${n}.${o} to ${i}`),!0):(m.warn("DB",`Column ${o} not found in ${n}, skipping rename`),!1)};s("sdk_sessions","claude_session_id","content_session_id")&&r++,s("sdk_sessions","sdk_session_id","memory_session_id")&&r++,s("pending_messages","claude_session_id","content_session_id")&&r++,s("observations","sdk_session_id","memory_session_id")&&r++,s("session_summaries","sdk_session_id","memory_session_id")&&r++,s("user_prompts","claude_session_id","content_session_id")&&r++,this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(17,new Date().toISOString()),r>0?m.debug("DB",`Successfully renamed ${r} session ID columns`):m.debug("DB","No session ID column renames needed (already up to date)")}addFailedAtEpochColumn(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(20))return;this.db.query("PRAGMA table_info(pending_messages)").all().some(n=>n.name==="failed_at_epoch")||(this.db.run("ALTER TABLE pending_messages ADD COLUMN failed_at_epoch INTEGER"),m.debug("DB","Added failed_at_epoch column to pending_messages table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(20,new Date().toISOString())}addOnUpdateCascadeToForeignKeys(){let e=!this.hasMemorySessionIdOnUpdateCascade("observations"),r=!this.hasMemorySessionIdOnUpdateCascade("session_summaries");if(!e&&!r){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString());return}m.debug("DB","Adding ON UPDATE CASCADE to FK constraints on observations and session_summaries"),this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");let s=["id","memory_session_id","project","text","type","title","subtitle","facts","narrative","concepts","files_read","files_modified","prompt_number","discovery_tokens","created_at","created_at_epoch"],n=`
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
    `;try{e&&(this.db.run("DROP TRIGGER IF EXISTS observations_ai"),this.db.run("DROP TRIGGER IF EXISTS observations_ad"),this.db.run("DROP TRIGGER IF EXISTS observations_au"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.recreateObservationsWithCascade(n,s,o)),r&&(this.db.run("DROP TRIGGER IF EXISTS session_summaries_ai"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_ad"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_au"),this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.recreateSessionSummariesWithCascade(a,i,c)),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString()),this.db.run("COMMIT"),this.db.run("PRAGMA foreign_keys = ON"),m.debug("DB","Successfully added ON UPDATE CASCADE to FK constraints")}catch(d){throw this.db.run("ROLLBACK"),this.db.run("PRAGMA foreign_keys = ON"),d instanceof Error?d:new Error(String(d))}}recreateObservationsWithCascade(e,r,s){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("observations","observations_new",r).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations"),this.db.run(s),this.recreateFtsTriggersIfIndexed("observations")}recreateSessionSummariesWithCascade(e,r,s){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("session_summaries","session_summaries_new",r).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO session_summaries_new (${o}) SELECT ${o} FROM session_summaries`),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(s),this.recreateFtsTriggersIfIndexed("session_summaries")}addObservationContentHashColumn(){if(this.db.query("PRAGMA table_info(observations)").all().some(s=>s.name==="content_hash")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString());return}this.db.run("ALTER TABLE observations ADD COLUMN content_hash TEXT"),this.db.run("UPDATE observations SET content_hash = substr(hex(randomblob(8)), 1, 16) WHERE content_hash IS NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_content_hash ON observations(content_hash, created_at_epoch)"),m.debug("DB","Added content_hash column to observations table with backfill and index"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString())}addSessionCustomTitleColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(23),s=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(n=>n.name==="custom_title");e&&s||(s||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN custom_title TEXT"),m.debug("DB","Added custom_title column to sdk_sessions table")),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(23,new Date().toISOString()))}addSessionPlatformSourceColumn(){let r=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source"),n=this.db.query("PRAGMA index_list(sdk_sessions)").all().some(i=>i.name==="idx_sdk_sessions_platform_source");this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(24)&&r&&n||(r||(this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${y}'`),m.debug("DB","Added platform_source column to sdk_sessions table")),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${y}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),n||this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(24,new Date().toISOString()))}addObservationModelColumns(){let e=this.db.query("PRAGMA table_info(observations)").all(),r=e.some(n=>n.name==="generated_by_model"),s=e.some(n=>n.name==="relevance_count");r&&s||(r||this.db.run("ALTER TABLE observations ADD COLUMN generated_by_model TEXT"),s||this.db.run("ALTER TABLE observations ADD COLUMN relevance_count INTEGER DEFAULT 0"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(26,new Date().toISOString()))}ensureSDKSessionsObservedColumns(){let e=this.db.query("PRAGMA table_info(sdk_sessions)").all(),r=e.some(n=>n.name==="observed_model"),s=e.some(n=>n.name==="observed_billing");r&&s||(r||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_model TEXT"),s||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_billing TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(50,new Date().toISOString()))}ensureToolUsesTable(){Xi(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(51,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(75,new Date().toISOString())}ensureDeliverablesTable(){ta(this.db)}recordDeliverable(e){return ra(this.db,e)}getDeliverable(e){return sa(this.db,e)}ensureWorkStateTable(){oa(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(61,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(66,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(67,new Date().toISOString())}ensureProjectRecencyIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase_recent ON observations(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_recent ON observations(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase_recent ON session_summaries(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_recent ON session_summaries(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(63,new Date().toISOString())}ensureViewerDateIndexes(){let e=Ee("created_at_epoch");for(let r of["observations","session_summaries","user_prompts"])this.db.run(`CREATE INDEX IF NOT EXISTS idx_${r}_created_ms ON ${r}(${e} DESC, id DESC)`)}ensureSessionCatalogRecencyIndex(){this.db.run(`CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase_recent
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
      `);for(let[e,r]of[["block_pre_deletion_tool_use_insert","INSERT"],["block_pre_deletion_tool_use_update","UPDATE"]])this.db.run(`
          CREATE TRIGGER IF NOT EXISTS ${e}
          BEFORE ${r} ON tool_uses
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
        `);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(74,new Date().toISOString())})()}hasCommittedToolUse(e,r,s){return!r||!s?!1:this.db.prepare(`
      SELECT 1 FROM committed_observation_tool_uses
      WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ?
    `).get(v(e),r,s)!=null}markSessionDeleted(e,r,s){let n=Date.now();this.db.prepare(`
      INSERT INTO deleted_content_sessions
        (platform_source, content_session_id, deleted_at_epoch_ms)
      VALUES (?, ?, ?)
      ON CONFLICT(platform_source, content_session_id)
      DO UPDATE SET deleted_at_epoch_ms = MAX(deleted_at_epoch_ms, excluded.deleted_at_epoch_ms)
    `).run(v(e),r,n),s&&this.db.prepare(`
        INSERT OR IGNORE INTO deleted_memory_sessions
          (memory_session_id, deleted_at_epoch_ms)
        VALUES (?, ?)
      `).run(s,n)}isSessionDeleted(e,r){return this.getSessionDeletedAtEpochMs(e,r)!==null}getSessionDeletedAtEpochMs(e,r){return this.db.prepare(`
      SELECT deleted_at_epoch_ms FROM deleted_content_sessions
      WHERE platform_source = ? AND content_session_id = ?
    `).get(v(e),r)?.deleted_at_epoch_ms??null}isBeforeSessionDeletion(e,r,s){let n=this.getSessionDeletedAtEpochMs(e,r);return n===null?!1:!(typeof s=="number"&&Number.isFinite(s)&&s>n)}markCommittedToolUses(e){if(!e.contentSessionId)throw new Error("Committed tool uses require a content session");let r=this.cachedStatement(`
      INSERT OR IGNORE INTO committed_observation_tool_uses
      (platform_source, content_session_id, tool_use_id, committed_at_epoch_ms)
      VALUES (?, ?, ?, ?)
    `),s=v(e.platformSource),n=Date.now();this.db.transaction(()=>{for(let o of new Set(e.toolUseIds))o&&r.run(s,e.contentSessionId,o,n)})()}isHookSpoolEntryConsumed(e){return this.db.prepare("SELECT 1 FROM hook_spool_consumed WHERE entry_key = ?").get(e)!=null}markHookSpoolEntryConsumed(e,r){this.db.prepare("INSERT INTO hook_spool_consumed (entry_key, consumed_at_epoch_ms) VALUES (?, ?) ON CONFLICT(entry_key) DO UPDATE SET consumed_at_epoch_ms = excluded.consumed_at_epoch_ms").run(e,r)}clearHookSpoolEntryConsumed(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE entry_key = ?").run(e)}pruneHookSpoolConsumedMarkersBefore(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE consumed_at_epoch_ms < ?").run(e)}ensureTelegramWrapupsTable(){this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_telegram_wrapups_platform_content ON telegram_wrapups(platform_source, content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(52,new Date().toISOString())}ensureReinforcementColumns(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(r=>r.name==="reinforcement_dates")||this.db.run("ALTER TABLE observations ADD COLUMN reinforcement_dates TEXT"),e.some(r=>r.name==="last_reinforced")||this.db.run("ALTER TABLE observations ADD COLUMN last_reinforced TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(Xu,new Date().toISOString())}dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(){let e=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'trigger'
        AND name IN ('observations_au', 'session_summaries_au')
        AND sql NOT LIKE '%UPDATE OF%'
    `).all().map(s=>s.name),r=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE name IN ('user_prompts_fts', 'user_prompts_ai', 'user_prompts_ad', 'user_prompts_au')
    `).all();if(e.length>0||r.length>0){this.db.run("BEGIN TRANSACTION");try{e.includes("observations_au")&&(this.db.run("DROP TRIGGER observations_au"),this.db.run(sn)),e.includes("session_summaries_au")&&(this.db.run("DROP TRIGGER session_summaries_au"),this.db.run(nn)),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_fts"),this.db.run("COMMIT")}catch(s){throw this.db.run("ROLLBACK"),m.error("DB","Failed to scope FTS update triggers / drop user_prompts_fts, rolled back",{},s instanceof Error?s:new Error(String(s))),s}m.info("DB","Scoped FTS update triggers to indexed columns and dropped the write-only user_prompts_fts",{rescopedTriggers:e,droppedUserPromptsFts:r.length>0})}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(54,new Date().toISOString())}ensureMergedIntoProjectColumns(){this.db.query("PRAGMA table_info(observations)").all().some(s=>s.name==="merged_into_project")||this.db.run("ALTER TABLE observations ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into ON observations(merged_into_project)"),this.db.query("PRAGMA table_info(session_summaries)").all().some(s=>s.name==="merged_into_project")||this.db.run("ALTER TABLE session_summaries ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into ON session_summaries(merged_into_project)")}requeuePromptsDeadLetteredForSize(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(60))return;let r="canonical content: body exceeds % UTF-8 bytes";this.db.transaction(()=>{let s=this.db.prepare(`
        UPDATE user_prompts SET synced_at = NULL
        WHERE synced_at = -1 AND origin_device_id IS NULL
          AND CAST(id AS TEXT) IN (
            SELECT origin_local_id FROM sync_dead_letter
            WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
          )
      `).run(r);this.db.prepare(`
        DELETE FROM sync_dead_letter WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
      `).run(r),s.changes>0&&m.info("DB","Re-queued prompts quarantined for size before the cloud-sync prompt clamp",{prompts:s.changes}),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(60,new Date().toISOString())})()}ensureSessionProjectKeySourceColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(r=>r.name==="project_key_source")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN project_key_source TEXT"),m.debug("DB","Added project_key_source column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(59,new Date().toISOString())}ensureSessionCwdColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(r=>r.name==="cwd")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN cwd TEXT"),m.debug("DB","Added cwd column to sdk_sessions table (#2864)")),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_cwd ON sdk_sessions(cwd)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(53,new Date().toISOString())}ensureProjectNocaseIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase ON observations(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase ON observations(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase ON session_summaries(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase ON session_summaries(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase ON sdk_sessions(project COLLATE NOCASE)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(55,new Date().toISOString())}ensureAdvisorCallsTable(){this.db.run(`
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
    `),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_advisor_calls_tool_use ON advisor_calls(tool_use_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_session ON advisor_calls(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project ON advisor_calls(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project_nocase ON advisor_calls(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_occurred ON advisor_calls(occurred_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(58,new Date().toISOString())}recordAdvisorCall(e){let r=new Date,s=this.db.prepare(`
      INSERT OR IGNORE INTO advisor_calls
      (session_db_id, content_session_id, project, platform_source, tool_use_id, advisor_model, cwd, last_user_message, transcript_path, transcript_byte_offset, advice, occurred_at_epoch, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.sessionDbId,e.contentSessionId,e.project,e.platformSource,e.toolUseId,e.advisorModel??null,e.cwd??null,e.lastUserMessage??null,e.transcriptPath??null,e.transcriptByteOffset??null,e.advice,e.occurredAtEpoch,r.toISOString(),r.getTime());return s.changes>0?{id:Number(s.lastInsertRowid),inserted:!0}:{id:this.db.prepare("SELECT id FROM advisor_calls WHERE tool_use_id = ?").get(e.toolUseId)?.id??0,inserted:!1}}getAdvisorCalls(e,r,s,n){let o="SELECT * FROM advisor_calls",i=[],a=[];s?(a.push("project COLLATE NOCASE = ?"),i.push(s)):(a.push("project != ?"),i.push(Ae)),n&&(a.push("platform_source = ?"),i.push(n)),o+=` WHERE ${a.join(" AND ")}`,o+=" ORDER BY occurred_at_epoch DESC LIMIT ? OFFSET ?",i.push(r+1,e);let c=this.db.prepare(o).all(...i);return{items:c.slice(0,r),hasMore:c.length>r,offset:e,limit:r}}getAdvisorCallById(e){return this.db.prepare("SELECT * FROM advisor_calls WHERE id = ?").get(e)??null}addObservationSubagentColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(27),r=this.db.query("PRAGMA table_info(observations)").all(),s=r.some(i=>i.name==="agent_type"),n=r.some(i=>i.name==="agent_id");s||this.db.run("ALTER TABLE observations ADD COLUMN agent_type TEXT"),n||this.db.run("ALTER TABLE observations ADD COLUMN agent_id TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_type ON observations(agent_type)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_id ON observations(agent_id)");let o=this.db.query("PRAGMA table_info(pending_messages)").all();if(o.length>0){let i=o.some(c=>c.name==="agent_type"),a=o.some(c=>c.name==="agent_id");i||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_type TEXT"),a||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_id TEXT")}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(27,new Date().toISOString())}ensurePendingMessagesToolUseIdColumn(){if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString());return}this.db.query("PRAGMA table_info(pending_messages)").all().some(n=>n.name==="tool_use_id")||this.db.run("ALTER TABLE pending_messages ADD COLUMN tool_use_id TEXT"),this.db.run("BEGIN TRANSACTION");try{this.dedupePendingMessagesByToolUseId(),this.db.run("COMMIT")}catch(n){this.db.run("ROLLBACK");let o=n instanceof Error?n:new Error(String(n));throw m.error("DB","Failed to de-dupe pending_messages by tool_use_id, rolled back",{},o),n}}dedupePendingMessagesByToolUseId(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString())}addObservationsUniqueContentHashIndex(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(29))return;let r=this.db.query("PRAGMA table_info(observations)").all(),s=r.some(o=>o.name==="memory_session_id"),n=r.some(o=>o.name==="content_hash");if(!s||!n){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString());return}this.db.run("BEGIN TRANSACTION");try{this.dedupeObservationsByContentHash(),this.db.run("COMMIT")}catch(o){this.db.run("ROLLBACK");let i=o instanceof Error?o:new Error(String(o));throw m.error("DB","Failed to de-dupe observations by content_hash, rolled back",{},i),o}}dedupeObservationsByContentHash(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString())}addObservationsMetadataColumn(){this.db.query("PRAGMA table_info(observations)").all().some(s=>s.name==="metadata")||(this.db.run("ALTER TABLE observations ADD COLUMN metadata TEXT"),m.debug("DB","Added metadata column to observations table (#2116)")),this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_observations_source_fingerprint ON observations(
        project,
        CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END,
        id DESC
      ) WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END IS NOT NULL
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(30,new Date().toISOString())}updateMemorySessionId(e,r){let s=this.db.prepare(`
      SELECT memory_session_id
      FROM sdk_sessions
      WHERE id = ?
    `).get(e);!s||s.memory_session_id===r||this.db.transaction(()=>{this.db.prepare(`
        UPDATE sdk_sessions
        SET memory_session_id = ?
        WHERE id = ?
      `).run(r,e),this.db.prepare(`
        UPDATE tool_uses
        SET memory_session_id = ?
        WHERE session_db_id = ?
      `).run(r,e),r&&this.requeuePromptSync(e)})()}enqueueMutationOp(e,r){if(!this.syncOpsEnabled)return;let s=JSON.parse(JSON.stringify(r));if(s.op==="set_prompt_session"){let n=s.target;n?.origin_device_id===null&&(n.origin_device_id="self")}ls(s),r.op==="set_prompt_session"&&this.cachedStatement(`
        DELETE FROM sync_outbox
        WHERE json_valid(body)
          AND json_extract(body, '$.op') = 'set_prompt_session'
          AND json_extract(body, '$.target.origin_device_id') IS ?
          AND json_extract(body, '$.target.origin_local_id') = ?
      `).run(r.target?.origin_device_id??null,String(r.target?.origin_local_id??"")),this.cachedStatement(`
      INSERT INTO sync_outbox (op_uuid, rev, body, created_at_epoch)
      VALUES (?, ?, ?, ?)
    `).run((0,ht.randomUUID)(),String(e),JSON.stringify(r),Date.now())}requeuePromptSync(e){if(!this.syncOpsEnabled)return;let r=this.cachedStatement(`
      SELECT memory_session_id, project, content_session_id, platform_source
      FROM sdk_sessions WHERE id = ?
    `).get(e);if(!r?.memory_session_id)return;this.db.transaction(()=>{let n=this.cachedStatement(`
        SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
      `).all(e);if(n.length===0)return;let o=this.cachedStatement(`
        UPDATE user_prompts SET sync_rev = ?, synced_at = NULL
        WHERE id = ? AND origin_device_id IS NULL
      `);for(let i of n){let a=Ze(i.sync_rev);o.run(a,i.id),this.enqueueMutationOp(a,{op:"set_prompt_session",target:{origin_device_id:null,origin_local_id:i.id},fields:{memory_session_id:r.memory_session_id,project:r.project,content_session_id:r.content_session_id,platform_source:r.platform_source}})}})()}markSessionCompleted(e){let r=Date.now(),s=new Date(r).toISOString();this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'completed', completed_at = ?, completed_at_epoch = ?
      WHERE id = ?
    `).run(s,r,e)}reopenCompletedSession(e){this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'active', completed_at = NULL, completed_at_epoch = NULL
      WHERE id = ? AND status = 'completed'
    `).run(e)}ensureMemorySessionIdRegistered(e,r,s){let n=this.db.prepare(`
      SELECT id, memory_session_id, worker_port FROM sdk_sessions WHERE id = ?
    `).get(e);if(!n)throw new Error(`Session ${e} not found in sdk_sessions`);return n.memory_session_id===null?(this.db.transaction(()=>{this.db.prepare(`
          UPDATE sdk_sessions SET memory_session_id = ? WHERE id = ?
        `).run(r,e),this.requeuePromptSync(e)})(),m.info("DB","Registered memory_session_id before storage (FK fix)",{sessionDbId:e,newId:r})):n.memory_session_id!==r&&m.debug("DB","Keeping the registered memory_session_id",{sessionDbId:e,registered:n.memory_session_id,offered:r}),typeof s=="number"&&n.worker_port!==s&&this.db.prepare(`
        UPDATE sdk_sessions SET worker_port = ? WHERE id = ?
      `).run(s,e),n.memory_session_id??r}getProjectReadKeys(e){return Qt(this.db,e)}getAllProjects(e){let r=e?v(e):void 0,s=`
      SELECT DISTINCT project
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
    `,n=[Ae];return r&&(s+=" AND COALESCE(platform_source, ?) = ?",n.push(y,r)),s+=" ORDER BY project ASC",this.db.prepare(s).all(...n).map(i=>i.project)}getProjectCatalog(e=!1){let r=this.db.prepare(`
      SELECT
        COALESCE(platform_source, '${y}') as platform_source,
        project,
        ${e?"cwd,":""}
        MAX(started_at_epoch) as latest_epoch
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
      GROUP BY COALESCE(platform_source, '${y}'), project${e?", cwd":""}
      ORDER BY latest_epoch DESC
    `).all(Ae),s=[],n=new Set,o=new Map,i=new Map;for(let c of r){let d=v(c.platform_source),_=o.get(d);if(_||o.set(d,_=new Set),_.add(c.project),c.cwd){let u=i.get(c.project);u||i.set(c.project,u=new Set),u.add(c.cwd)}n.has(c.project)||(n.add(c.project),s.push(c.project))}let a=Bi([...o.keys()]);return{projects:s,sources:a,...e&&{checkoutPathsByProject:Object.fromEntries([...i].map(([c,d])=>[c,[...d]])),projectMerges:this.db.query(`
          SELECT DISTINCT project AS source, merged_into_project AS target FROM observations
          WHERE merged_into_project COLLATE NOCASE IS NOT NULL
          UNION
          SELECT DISTINCT project, merged_into_project FROM session_summaries
          WHERE merged_into_project COLLATE NOCASE IS NOT NULL
        `).all()},projectsBySource:Object.fromEntries(a.map(c=>[c,[...o.get(c)??[]]]))}}getSessionCatalog(e={}){let r=Math.min(Math.max(Math.trunc(e.limit??Bu),1),ju),s=Math.max(Math.trunc(e.offset??0),0),n=`
      SELECT
        s.content_session_id,
        s.project,
        COALESCE(s.platform_source, '${y}') as platform_source,
        s.custom_title,
        -- Newest summary with words: its time is the MAX among them, and id breaks a tie in the
        -- index's own rowid order. Same result as ORDER BY created_at_epoch DESC, id DESC LIMIT 1,
        -- without a per-session sort (the plan stays free of temp B-trees, which
        -- tests/sqlite/session-catalog-recency.test.ts checks).
        (
          SELECT TRIM(ss.request, ${an})
          FROM session_summaries ss
          WHERE ss.memory_session_id = s.memory_session_id
            AND TRIM(ss.request, ${an}) != ''
            AND ss.created_at_epoch = (
              SELECT MAX(newest.created_at_epoch)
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
    `,o=[Ae],i="";e.platformSource&&(i=` AND COALESCE(s.platform_source, '${y}') = ?`,o.push(v(e.platformSource)));let a=e.project,c=()=>{let _=a?Qt(this.db,[a],{includeStoredSpellings:!1}):[],u=a?le("s",_.length?_:[a],{includeMerged:!1}):null,E=this.db.prepare(`${n}${i}${u?` AND ${u.sql}`:""}
        ORDER BY s.started_at_epoch DESC, s.id DESC LIMIT ? OFFSET ?
      `).all(...o,...u?.params??[],r+1,s);if(a&&_.length>1){let l=zt(a);for(let p of E)zt(p.project)!==l&&(p.merged_into_project=a)}return E},d=a?this.db.transaction(c)():c();return{sessions:d.slice(0,r).map(_=>({..._,first_prompt:Ca(_.first_prompt)})),hasMore:d.length>r}}getUserPromptById(e){return this.db.prepare(`
      SELECT
        up.*,
        s.memory_session_id,
        s.project,
        COALESCE(s.platform_source, '${y}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ?
    `).get(e)}findRecentDuplicateUserPrompt(e,r,s,n){return ba(this.db,e,Ye(r),s,this.resolvePromptSessionDbId(e,n)??void 0)}getRecentSessionsWithStatus(e,r=3,s){let n=this.getProjectReadKeys([e]),o=le("s",n.length?n:[e],{includeMerged:!1}),i=[...o.params],a="";return s&&(a=`AND COALESCE(NULLIF(s.platform_source, ''), '${y}') = ?`,i.push(v(s))),i.push(r),this.db.prepare(`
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
    `).all(...i)}getObservationsForSession(e,r){let s=[e],n="";return r&&(n=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions s
          WHERE s.memory_session_id = observations.memory_session_id
            AND COALESCE(NULLIF(s.platform_source, ''), '${y}') = ?
        )
      `,s.push(v(r))),this.db.prepare(`
      SELECT title, subtitle, type, prompt_number
      FROM observations
      WHERE memory_session_id = ?
      ${n}
      ORDER BY created_at_epoch ASC
    `).all(...s)}getObservationById(e,r){return r?this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.id = ?
        AND COALESCE(NULLIF(s.platform_source, ''), '${y}') = ?
    `).get(e,v(r))||null:this.db.prepare(`
        SELECT *
        FROM observations
        WHERE id = ?
      `).get(e)||null}upsertToolUse(e){return qi(this.db,e)}linkToolUsesToObservation(e){return Ki(this.db,e)}getToolUsesByIds(e,r={}){return Yi(this.db,e,r)}queryToolUses(e={}){return Ji(this.db,e)}queryToolUseIndex(e={}){return zi(this.db,e)}appendWorkStateEntry(e){let r=ia(this.db,e);return Ue({projects:[e.project]},"appendWorkStateEntry","additive",{kinds:["work_state"],workStateLists:[e.listName]}),r}setLocalSyncDeviceId(e){this.localSyncDeviceId=e,e&&this.db.query("UPDATE library_local_identity SET device_id=? WHERE singleton=1 AND device_id<>?").run(e,e),Pa(this.db,e),Hs(this.db)}getLocalSyncDeviceId(){return this.localSyncDeviceId}getWorkStateEntries(e,r){return na(aa(this.db,this.getProjectReadKeys(e),r,this.localSyncDeviceId),e)}countToolUses(e={}){return Zi(this.db,e)}getObservationsByIds(e,r={}){if(e.length===0)return[];let{orderBy:s="date_desc",platformSource:n,type:o,concepts:i,files:a,hasToolError:c,omitMetadata:d}=r,_=cn(r.limit),u=s==="relevance",E=s==="date_asc"?"ASC":"DESC",l=u?"":`ORDER BY ${Ee("o.created_at_epoch")} ${E}, o.id ${E}`,p=_&&!u?"LIMIT ?":"",g=[JSON.stringify(e)],O=[],A=Zt("o",r,{includeMerged:!0});if(A&&(O.push(A.sql),g.push(...A.params)),n&&(O.push(`COALESCE(NULLIF(s.platform_source, ''), '${y}') = ?`),g.push(v(n))),o)if(Array.isArray(o)){let I=o.map(()=>"?").join(",");O.push(`o.type IN (${I})`),g.push(...o)}else O.push("o.type = ?"),g.push(o);if(i){let I=Array.isArray(i)?i:[i],S=I.map(()=>`EXISTS (SELECT 1 FROM json_each(${Za}) WHERE type = 'text' AND value = ?)`);S.length>0&&(g.push(...I),O.push(`(${S.join(" OR ")})`))}if(a){let I=Array.isArray(a)?a:[a],S=F=>`CASE WHEN json_valid(${F}) THEN CASE WHEN json_type(${F}) = 'array' THEN ${F} ELSE '[]' END ELSE '[]' END`,b=I.map(()=>`(EXISTS (SELECT 1 FROM json_each(${S("o.files_read")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM json_each(${S("o.files_modified")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\'))`);b.length>0&&(I.forEach(F=>{let j=F.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");g.push(`%${j}%`,`%${j}%`)}),O.push(`(${b.join(" OR ")})`))}c===!0&&O.push(Gs("o"));let h=O.length>0?`WHERE o.id IN (SELECT value FROM json_each(?)) AND ${O.join(" AND ")}`:"WHERE o.id IN (SELECT value FROM json_each(?))";p&&g.push(_);let f=this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      ${h}
      ${l}
      ${p}
    `).all(...g).map(I=>{let S=Xs(I.metadata);if(d){let{metadata:b,...F}=I;return{...F,...S}}return{...I,...S}});if(!u)return f;let C=new Map(f.map(I=>[I.id,I])),L=e.map(I=>C.get(I)).filter(I=>!!I);return _?L.slice(0,_):L}getSummaryForSession(e,r){let s=[e],n="";return r&&(n=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions sdk
          WHERE sdk.memory_session_id = session_summaries.memory_session_id
            AND COALESCE(NULLIF(sdk.platform_source, ''), '${y}') = ?
        )
      `,s.push(v(r))),this.db.prepare(`
      SELECT
        request, investigated, learned, completed, next_steps,
        files_read, files_edited, notes, prompt_number, created_at,
        created_at_epoch
      FROM session_summaries
      WHERE memory_session_id = ?
      ${n}
      ORDER BY created_at_epoch DESC, id DESC
      LIMIT 1
    `).get(...s)||null}getSessionById(e){return this.db.prepare(`
      SELECT id, content_session_id, memory_session_id, project,
             COALESCE(platform_source, '${y}') as platform_source,
             user_prompt, custom_title, status,
             observed_model, observed_billing
      FROM sdk_sessions
      WHERE id = ?
      LIMIT 1
    `).get(e)||null}findSessionDbIdByContentSessionId(e,r){return this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
        AND content_session_id = ?
      LIMIT 1
    `).get(y,v(r),e)?.id??null}claimTelegramWrapup({platformSource:e,contentSessionId:r,project:s,routeKey:n,summaryCreatedAtEpoch:o}){let i=Date.now();return this.db.prepare(`
      INSERT OR IGNORE INTO telegram_wrapups
      (platform_source, content_session_id, project, route_key, summary_created_at_epoch, status, claimed_at_epoch, sent_at_epoch)
      VALUES (?, ?, ?, ?, ?, 'claimed', ?, NULL)
    `).run(v(e),r,s,n,o,i).changes===1?!0:this.db.prepare(`
      UPDATE telegram_wrapups
      SET summary_created_at_epoch = ?, claimed_at_epoch = ?, sent_at_epoch = NULL
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
        AND claimed_at_epoch <= ?
    `).run(o,i,v(e),r,s,n,i-cc).changes===1}markTelegramWrapupSent({platformSource:e,contentSessionId:r,project:s,routeKey:n}){this.db.prepare(`
      UPDATE telegram_wrapups
      SET status = 'sent', sent_at_epoch = ?
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(Date.now(),v(e),r,s,n)}releaseTelegramWrapupClaim({platformSource:e,contentSessionId:r,project:s,routeKey:n}){this.db.prepare(`
      DELETE FROM telegram_wrapups
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(v(e),r,s,n)}setSessionObservedMetadata(e,r,s){this.db.prepare(`
      UPDATE sdk_sessions
      SET observed_model = COALESCE(?, observed_model),
          observed_billing = COALESCE(?, observed_billing)
      WHERE id = ?
    `).run(r||null,s||null,e)}getSdkSessionsBySessionIds(e,r=[]){if(e.length===0&&r.length===0)return[];let s=[...new Set(e),...new Set(r)],n=new Map;for(let o=0;o<s.length;o+=500){let i=s.slice(o,o+500),a=i.filter(u=>typeof u=="string"),c=i.filter(u=>typeof u=="number"),d=[];a.length&&d.push(`memory_session_id IN (${a.map(()=>"?").join(",")})`),c.length&&d.push(`id IN (SELECT session_db_id FROM user_prompts WHERE id IN (${c.map(()=>"?").join(",")}))`);let _=this.db.prepare(`
        SELECT id, content_session_id, memory_session_id, project,
               COALESCE(platform_source, '${y}') as platform_source,
               user_prompt, custom_title,
               started_at, started_at_epoch, completed_at, completed_at_epoch, status
        FROM sdk_sessions
        WHERE ${d.join(" OR ")}
        ORDER BY started_at_epoch DESC
      `);for(let u of _.all(...i))n.set(u.id,u)}return[...n.values()].sort((o,i)=>i.started_at_epoch-o.started_at_epoch)}getPromptNumberFromUserPrompts(e,r,s,n={}){let o=this.resolvePromptSessionDbId(e,r),i=o!==null?"session_db_id = ?":"content_session_id = ?",a=o!==null?o:e,c;if(s!==void 0?c=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i} AND created_at_epoch <= ?
      `).get(a,s).count:c=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i}
      `).get(a).count,o!==null&&n.includePrivateTurns!==!1){let d=s!==void 0?this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch <= ?").get(o,s):this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ?").get(o);c=Math.max(c,d.count)}return c}savePrivatePromptTurn(e,r,s){return this.db.transaction(()=>{let n=s!=null&&Number.isSafeInteger(s)&&s>0?s:Date.now(),o=this.db.prepare("SELECT prompt_number FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch = ?").get(r,n);if(o)return o.prompt_number;let i=this.getPromptNumberFromUserPrompts(e,r)+1;return this.db.prepare("INSERT OR IGNORE INTO private_prompt_turns(session_db_id, prompt_number, created_at_epoch) VALUES (?, ?, ?)").run(r,i,n),Ur(this.db,r,n),this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as n FROM private_prompt_turns WHERE session_db_id = ?").get(r).n}).immediate()}hasPrivatePromptTurnAfter(e,r){return this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number > ? LIMIT 1").get(e,r)!==null}latestPromptTurnBoundaryAt(e){return this.db.prepare(`
      SELECT MAX(at) AS at FROM (
        SELECT MAX(created_at_epoch) AS at FROM user_prompts WHERE session_db_id = ?
        UNION ALL
        SELECT MAX(created_at_epoch) AS at FROM private_prompt_turns WHERE session_db_id = ?
      )
    `).get(e,e)?.at??null}getMainThreadPrompts(e,r){let s=this.resolvePromptSessionDbId(e,void 0,r);return s===null?null:La(this.db,s)}getLatestPromptTextFromUserPrompts(e,r){let s=this.resolvePromptSessionDbId(e,r),n=s!==null?"session_db_id = ?":"content_session_id = ?",o=s!==null?s:e;return this.db.prepare(`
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
    `).get()?.newest??null}createSDKSession(e,r,s,n,o,i){let a=new Date,c=a.getTime(),d=o?v(o):y;if(this.isBeforeSessionDeletion(d,e,i))throw new Error("session_deleted");let _=Ye(s);return n&&this.validateSetTitleMutation(e,d,n),this.db.transaction(()=>{let u=this.db.prepare(`
        SELECT id, platform_source
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
      `).get(y,d,e);if(u){if(r&&this.db.prepare(`
            UPDATE sdk_sessions SET project = ?
            WHERE id = ? AND (project IS NULL OR project = '' OR (project = 'unknown' AND cwd IS NULL))
          `).run(r,u.id),_&&_!==nr&&this.db.prepare(`
            UPDATE sdk_sessions SET user_prompt = ?
            WHERE id = ? AND (user_prompt IS NULL OR user_prompt = '' OR user_prompt = ?)
          `).run(_,u.id,nr),n){let l=this.db.prepare("SELECT custom_title FROM sdk_sessions WHERE id = ?").get(u.id);l&&l.custom_title===null&&(this.db.prepare(`
              UPDATE sdk_sessions SET custom_title = ?
              WHERE id = ? AND custom_title IS NULL
            `).run(n,u.id),this.enqueueSetTitleOp(e,d,n))}return u.id}let E=this.db.prepare(`
        INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title, started_at, started_at_epoch, status)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'active')
      `).run(e,r,d,_,n||null,a.toISOString(),c);return n&&this.enqueueSetTitleOp(e,d,n),Number(E.lastInsertRowid)}).immediate()}setSessionCwd(e,r,s){r.trim()&&this.db.prepare("UPDATE sdk_sessions SET cwd = ?, project_key_source = ? WHERE id = ? AND cwd IS NULL").run(r,s??null,e)}getSessionCwd(e){return this.db.prepare("SELECT cwd FROM sdk_sessions WHERE id = ?").get(e)?.cwd??null}getRecordedFolderForConversation(e,r){let s=this.db.prepare("SELECT cwd FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?").get(e,r);return s?{sessionIsRecorded:!0,recordedFolder:s.cwd??null}:{sessionIsRecorded:!1,recordedFolder:null}}enqueueSetTitleOp(e,r,s){let n=this.validateSetTitleMutation(e,r,s);this.enqueueMutationOp("1",n)}validateSetTitleMutation(e,r,s){let n={op:"set_title",target:{content_session_id:e,platform_source:r},fields:{custom_title:s}};return ls(n),n}promptCommitted(e,r,s){if(this.db.inTransaction)return;this.notifySearchDocumentSaved("prompt",s);let n=r===null?null:this.db.prepare("SELECT project FROM sdk_sessions WHERE id = ?").get(r);Ue(n?{projects:[n.project]}:"all",e,"additive",{kinds:["prompt"]})}saveUserPrompt(e,r,s,n,o,i,a,c,d=!1){let _=new Date(a??Date.now()),u=_.getTime(),E=Ye(s),l=this.resolvePromptSessionDbId(e,n),p=this.db.prepare(`
      INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, native_prompt_id, native_prompt_hash, submitted_by_agent_id, live_owner_input)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),g=this.db.transaction(()=>{let O=p.run(l,e,r,E,_.toISOString(),u,o??null,i??null,c??null,Number(d)),A=Number(O.lastInsertRowid);return Ur(this.db,l,u,A),A}).immediate();return this.promptCommitted("saveUserPrompt",l,g),g}saveNativeUserPrompt(e,r,s,n,o=n,i={}){if(!s||s.length>256||/[\s\x00-\x1f\x7f]/.test(s))throw new Error("Invalid native prompt identity");let a=Ye(n),c=(0,ht.createHash)("sha256").update(Ge(o).trim()).digest("hex"),d=this.db.transaction(()=>{let _=this.db.prepare(`SELECT id, prompt_number, native_prompt_hash FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id = ?`).get(r,s);if(_){if(_.native_prompt_hash!==c)throw new Error("Native prompt identity was reused with different text");return{id:_.id,promptNumber:_.prompt_number,duplicate:!0}}let u=this.getPromptNumberFromUserPrompts(e,r)+1;return i.reopenSession!==!1&&this.reopenCompletedSession(r),{id:this.saveUserPrompt(e,u,a,r,s,c,i.createdAtEpoch,i.liveOwnerInput?"":void 0,i.liveOwnerInput),promptNumber:u,duplicate:!1}}).immediate();return d.duplicate||this.promptCommitted("saveNativeUserPrompt",r,d.id),d}importTranscriptUserPrompt(e){let r=Ye(e.promptText);if(!r)return{reason:"private"};let s=v(e.platformSource),n=`transcript:${e.nativePromptId}`;if(this.isBeforeSessionDeletion(s,e.contentSessionId,e.createdAtEpoch)||this.db.prepare(`SELECT 1 FROM workspace_prompt_sources WHERE platform_source = ? AND content_session_id = ?
        AND transcript_id = ? AND prompt_row_id IS NULL`).get(s,e.contentSessionId,n))return{reason:"deleted"};let i=this.db.prepare(`SELECT id FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ? AND content_session_id = ?`).get(y,s,e.contentSessionId)?.id,a=n,c=i!==void 0&&this.db.prepare(`SELECT 1 FROM user_prompts
      WHERE session_db_id = ? AND native_prompt_id = ?`).get(i,a);if(i!==void 0&&!c){let _=[r,...(e.hookTextVariants??[]).map(Ye).filter(Boolean)];if(s==="claude"){let l=this.db.prepare(`SELECT id FROM user_prompts WHERE session_db_id=? AND native_prompt_id=?
          AND origin_device_id IS NULL AND prompt_text IN (${_.map(()=>"?").join(", ")})`).get(i,"live-claude:"+e.nativePromptId,..._);if(l)return e.claimedHookRowIds.add(l.id),{reason:"recorded-by-hook",hookRowId:l.id}}let E=this.db.prepare(`SELECT id, created_at_epoch FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id IS NULL AND origin_device_id IS NULL
          AND prompt_text IN (${_.map(()=>"?").join(", ")})
          AND ABS(created_at_epoch - ?) <= ?
        ORDER BY ABS(created_at_epoch - ?), id`).all(i,..._,e.createdAtEpoch,e.hookMatchWindowMs,e.createdAtEpoch).find(l=>!e.claimedHookRowIds.has(l.id));if(E)return e.claimedHookRowIds.add(E.id),{reason:"recorded-by-hook",hookRowId:E.id}}else if(i===void 0){let _=new Date(e.createdAtEpoch).toISOString(),u=this.db.prepare(`INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch, status)
        VALUES (?, NULL, ?, ?, NULL, ?, ?, ?, ?, 'completed')`).run(e.contentSessionId,e.project,s,_,e.createdAtEpoch,_,e.createdAtEpoch);i=Number(u.lastInsertRowid)}let d=this.saveNativeUserPrompt(e.contentSessionId,i,a,e.promptText,e.promptText,{createdAtEpoch:e.createdAtEpoch,reopenSession:!1});return{reason:d.duplicate?"already-imported":"new",promptRowId:d.id}}importWorkspaceSyncPrompt(e,r){if(!r.trim())throw new Error("A connected Cloud Sync account is required");let s=!1,n=this.db.transaction(()=>{let o=this.importTranscriptUserPrompt(e);s=o.reason==="new";let i=o.promptRowId??o.hookRowId;if(i===void 0)return null;let a=this.db.prepare(`SELECT workspace_sync_account, origin_device_id FROM user_prompts
        WHERE id = ?`).get(i);if(a.origin_device_id!==null)return null;if(this.db.prepare(`INSERT OR IGNORE INTO workspace_prompt_sources
        (platform_source, content_session_id, transcript_id, prompt_row_id) VALUES (?, ?, ?, ?)`).run(v(e.platformSource),e.contentSessionId,`transcript:${e.nativePromptId}`,i),a.workspace_sync_account===r)return i;if(a.workspace_sync_account!==null)throw new Error("This prompt was approved for a different Cloud Sync account");return this.db.prepare(`UPDATE user_prompts SET workspace_sync_account = ?,
        synced_at = CASE WHEN synced_at < 0 THEN synced_at ELSE NULL END WHERE id = ?`).run(r,i),this.db.prepare("DELETE FROM sync_launch_exclusions WHERE kind = 'prompt' AND origin_local_id = ?").run(String(i)),i}).immediate();return s&&n!==null&&this.notifySearchDocumentSaved("prompt",n),n}workspacePromptSyncCounts(e){let r=this.db.prepare(`SELECT count(*) FILTER (WHERE synced_at IS NULL) AS queued,
      count(*) FILTER (WHERE synced_at > 0) AS confirmed FROM user_prompts
      WHERE id IN (SELECT value FROM json_each(?)) AND origin_device_id IS NULL
        AND workspace_sync_account IS NOT NULL`).get(JSON.stringify([...e]));return{...r,failed:e.size-r.queued-r.confirmed}}listHookRecordedPrompts(e){return this.db.prepare(`SELECT up.id, COALESCE(NULLIF(s.platform_source, ''), ?) AS platformSource,
        s.content_session_id AS contentSessionId, s.project, s.cwd, up.prompt_text AS promptText, up.created_at_epoch AS createdAtEpoch
      FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id
      WHERE up.created_at_epoch >= ? AND s.project != ?
        AND (up.native_prompt_id IS NULL OR up.native_prompt_id NOT LIKE 'transcript:%')
      ORDER BY up.created_at_epoch, up.id`).all(y,e,Ae)}streamObservationTokenFields(){return Re(this.db.prepare("SELECT title, subtitle, narrative, facts, discovery_tokens FROM observations ORDER BY id"))}getUserPrompt(e,r,s){let n=this.resolvePromptSessionDbId(e,s);if(n!==null){let a=this.db.prepare(`
        SELECT prompt_text
        FROM user_prompts
        WHERE session_db_id = ? AND prompt_number = ?
        LIMIT 1
      `).get(n,r);return a?a.prompt_text:this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number = ?").get(n,r)?"":null}let i=this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE content_session_id = ? AND prompt_number = ?
      LIMIT 1
    `).get(e,r);return i?i.prompt_text:null}dedupConfig(){let e=$e.loadFromFile(Ot),r=(n,o)=>{let i=Number(e[n]);return Number.isFinite(i)?i:o},s=(n,o)=>Math.trunc(r(n,o));return{enabled:e.CLAUDE_MEM_DEDUP_ENABLED==="true",cosineThreshold:r("CLAUDE_MEM_DEDUP_COSINE_THRESHOLD",.8),idfVetoDf:s("CLAUDE_MEM_DEDUP_IDF_VETO_DF",10),minSharedTokens:s("CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS",2),maxScan:s("CLAUDE_MEM_DEDUP_MAX_SCAN",2e3),maxBackfillRows:s("CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS",5e4),minProjectDocs:s("CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS",10)}}listDedupCandidates(e,r=100,s){let n="SELECT c.id, c.project, c.method, c.score, c.status, c.created_at_epoch, c.observation_id, o1.title AS observation_title, c.duplicate_of_id, o2.title AS duplicate_of_title FROM observation_dedup_candidates c JOIN observations o1 ON o1.id = c.observation_id JOIN observations o2 ON o2.id = c.duplicate_of_id ",o="(? IS NULL OR c.status = ?) ",i="ORDER BY c.score DESC, c.id DESC LIMIT ?",a=s??null,c=Number.isFinite(r)?Math.max(1,Math.trunc(r)):100;return e?this.db.prepare(`${n}WHERE c.project = ? AND ${o}${i}`).all(e,a,a,c):this.db.prepare(`${n}WHERE ${o}${i}`).all(a,a,c)}resolveDedupCandidate(e,r){return this.db.prepare("UPDATE observation_dedup_candidates SET status = ? WHERE id = ?").run(r,e).changes>0}isDedupEnabled(){return this.dedupConfig().enabled}runDedupScan(){return Ra(this.db,this.dedupConfig())}maintainDedupOnInsert(e,r,s,n){ma(this.db,e,s),ha(this.db,e,n.minProjectDocs)&&Aa(this.db,e,r,s,n)}storeObservation(e,r,s,n,o=0,i,a,c={}){if(!qs(s.title))throw new Error("storeObservation requires a non-empty title");let d=this.storeObservations(e,r,[s],null,n,o,i,a,c);return{id:d.observationIds[0],createdAtEpoch:d.createdAtEpoch,mergedIntoExisting:d.mergedIntoExisting[0]??!1}}storeSummary(e,r,s,n,o=0,i){let a=i??Date.now(),c=new Date(a).toISOString(),_=this.db.prepare(`
      INSERT INTO session_summaries
      (memory_session_id, project, request, investigated, learned, completed,
       next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e,r,s.request,s.investigated,s.learned,s.completed,s.next_steps,JSON.stringify(s.files_read??[]),JSON.stringify(s.files_edited??[]),s.notes,n||null,o,c,a),u=Number(_.lastInsertRowid);return this.notifySearchDocumentSaved("summary",u),Ue({projects:[r]},"storeSummary"),{id:u,createdAtEpoch:a}}storeObservations(e,r,s,n,o,i=0,a,c,d={}){let _=a??Date.now(),u=new Date(_).toISOString(),E=Hi(_),l=new Date(_),p=this.dedupConfig(),g=v(this.cachedStatement("SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1").get(e)?.platform_source),A=this.db.transaction(()=>{let h=[],T=[],f=[],C=this.cachedStatement(`
        INSERT INTO observations
        (memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
         files_read, files_modified, prompt_number, discovery_tokens, agent_type, agent_id, content_hash, created_at, created_at_epoch,
         generated_by_model, metadata, title_norm_key, reinforcement_dates, last_reinforced)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(memory_session_id, content_hash) DO NOTHING
        RETURNING id
      `),L=this.cachedStatement("SELECT id, type, subtitle, facts, concepts FROM observations WHERE memory_session_id = ? AND content_hash = ?");for(let b of s){if(!qs(b.title)){m.debug("DB","Skipping observation with empty title");continue}let F=d.sourceEventKey?"event-"+(0,ht.createHash)("sha256").update(JSON.stringify([e,d.sourceEventKey,b.title,b.narrative])).digest("hex"):xi(e,b.title,b.narrative);if(F.startsWith("tuple-")){let J=Ks(e,b.title,b.narrative),ne=lt(J,b),Je=this.cachedStatement(`SELECT id, type, subtitle, facts, concepts FROM observations
            WHERE memory_session_id = ? AND content_hash IN (?, ?)
              AND title IS ? AND COALESCE(narrative, '') = ?
            ORDER BY content_hash = ? DESC`).all(e,J,ne,b.title,b.narrative??"",ne).find(Kr=>lt(J,Kr)===ne);if(Je){Et(this.db,Je.id,l),h.push(Je.id),T.push(!1);continue}}let j=lt(F,b),W=F,ke=L.get(e,j);if(ke){Et(this.db,ke.id,l),h.push(ke.id),T.push(!1);continue}let xe=sr(r,g,b.title,pt(b.agent_id,b.agent_type));if(p.enabled){let J=L.get(e,W);if(J&&lt(F,J)!==j&&(W=j,J=null),J){Et(this.db,J.id,l),h.push(J.id),T.push(!1);continue}let ne=d.skipTitleDedup?null:pa(this.db,r,xe,b.title);if(ne){this.cachedStatement("UPDATE observations SET occurrence_count = occurrence_count + 1 WHERE id = ?").run(ne.id),Et(this.db,ne.id,l),h.push(ne.id),T.push(!0);continue}}let Rt=()=>C.all(e,r,b.type,b.title,b.subtitle,JSON.stringify(b.facts),b.narrative,JSON.stringify(b.concepts),JSON.stringify(b.files_read),JSON.stringify(b.files_modified),o||null,i,b.agent_type??null,b.agent_id??null,W,u,_,c||null,b.metadata??null,xe,E.dates,E.lastReinforced)[0]??null,se=Rt(),pe=se?null:L.get(e,W);if(pe&&W===F&&lt(F,pe)!==j&&(W=j,se=Rt(),pe=se?null:L.get(e,W)),se){p.enabled&&this.maintainDedupOnInsert(r,se.id,b.title,p),this.indexObservationFiles(se.id,b.files_read,b.files_modified),h.push(se.id),T.push(!1),f.push(se.id);continue}if(!pe)throw new Error(`storeObservations: ON CONFLICT without existing row for content_hash=${W}`);Et(this.db,pe.id,l),h.push(pe.id),T.push(!1)}if(f.length>1){let b=this.cachedStatement("UPDATE observations SET discovery_tokens = ? WHERE id = ?"),F=un(i,f.length);f.forEach((j,W)=>b.run(F[W],j))}let I=null,S=!1;if(n){let b=dc(s),F=n.files_read??b.files_read,j=n.files_edited??b.files_edited,W=o?this.cachedStatement(`SELECT id, request, investigated, learned, completed, next_steps,
                      files_read, files_edited, notes, discovery_tokens, sync_rev
               FROM session_summaries
               WHERE memory_session_id = ? AND prompt_number = ? AND origin_device_id IS NULL
               ORDER BY id DESC LIMIT 1`).get(e,o):void 0;if(W){let ke=n.request&&n.request.trim()?n.request:W.request??"",xe=n.investigated&&n.investigated.trim()?n.investigated:W.investigated??"",Rt=n.learned&&n.learned.trim()?n.learned:W.learned??"",se=n.completed&&n.completed.trim()?n.completed:W.completed??"",pe=n.next_steps??"",J=n.notes&&n.notes.trim()?n.notes:W.notes,ne=[...new Set([...Vs(W.files_read),...F])],Je=[...new Set([...Vs(W.files_edited),...j])],Kr=Math.max(W.discovery_tokens??0,i),_c=Ze(W.sync_rev||"0");this.cachedStatement(`
            UPDATE session_summaries SET
              request = ?, investigated = ?, learned = ?, completed = ?, next_steps = ?,
              files_read = ?, files_edited = ?, notes = ?, discovery_tokens = ?,
              created_at = ?, created_at_epoch = ?,
              sync_rev = ?, synced_at = NULL
            WHERE id = ?
          `).run(ke,xe,Rt,se,pe,JSON.stringify(ne),JSON.stringify(Je),J,Kr,u,_,_c,W.id),n.request=ke,n.investigated=xe,n.learned=Rt,n.completed=se,n.next_steps=pe,n.notes=J,n.files_read=ne,n.files_edited=Je,I=W.id,S=!0}else{let xe=this.cachedStatement(`
            INSERT INTO session_summaries
            (memory_session_id, project, request, investigated, learned, completed,
             next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(e,r,n.request,n.investigated,n.learned,n.completed,n.next_steps,JSON.stringify(F),JSON.stringify(j),n.notes,o||null,i,u,_);I=Number(xe.lastInsertRowid)}}return d.committedToolUses?.toolUseIds.length&&this.markCommittedToolUses(d.committedToolUses),{observationIds:h,mergedIntoExisting:T,insertedObservationIds:f,summaryId:I,createdAtEpoch:_,summaryUpdated:S}}).immediate();return this.notifySearchDocumentsSaved(A.observationIds,A.summaryId),Ue({projects:[r]},"storeObservations",A.summaryUpdated?"removal":"additive"),A}notifySearchDocumentsSaved(e,r=null){for(let s of e)this.notifySearchDocumentSaved("observation",s);r!==null&&this.notifySearchDocumentSaved("summary",r)}notifySearchDocumentSaved(e,r){if(!this.db.inTransaction)try{this.onSearchDocumentSaved?.(e,r)}catch(s){m.warn("SEARCH","Could not notify the search index of a committed document",{kind:e,id:r},s instanceof Error?s:void 0)}}updateDiscoveryTokens(e,r,s){if(e.length===0&&r===null)return;let n=new Set;this.db.transaction(()=>{let o=this.cachedStatement(`UPDATE observations SET discovery_tokens = ?,
        synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END
        WHERE id = ? AND discovery_tokens IS NOT ? RETURNING project, merged_into_project`),i=this.cachedStatement("SELECT 1 FROM observations WHERE id = ?"),a=[...new Set(e)].filter(d=>i.get(d)!=null),c=un(s,a.length);for(let[d,_]of a.entries()){let u=c[d],E=o.all(u,u,_,u);for(let l of E)for(let p of dn(l))n.add(p)}r!==null&&this.cachedStatement(`UPDATE session_summaries SET discovery_tokens = MAX(COALESCE(discovery_tokens, 0), ?),
          synced_at = CASE WHEN COALESCE(discovery_tokens, 0) < ? THEN NULL ELSE synced_at END WHERE id = ?`).run(s,s,r)})(),n.size>0&&Ue({projects:[...n]},"updateDiscoveryTokens")}getSessionSummariesByIds(e,r={}){if(e.length===0)return[];let{orderBy:s="date_desc",platformSource:n}=r,o=cn(r.limit),i=s==="relevance",a=s==="date_asc"?"ASC":"DESC",c=i?"":`ORDER BY ${Ee("ss.created_at_epoch")} ${a}, ss.id ${a}`,d=o&&!i?"LIMIT ?":"",_=[JSON.stringify(e)],u=[],E=Zt("ss",r,{includeMerged:!0});E&&(u.push(E.sql),_.push(...E.params)),n&&(u.push(`COALESCE(NULLIF(s.platform_source, ''), '${y}') = ?`),_.push(v(n)));let l=u.length>0?`AND ${u.join(" AND ")}`:"";d&&_.push(o);let g=this.db.prepare(`
      SELECT ss.*
      FROM ${qu(r.viewerSearch)}
      WHERE ss.id IN (SELECT value FROM json_each(?)) ${l}
      ${c}
      ${d}
    `).all(..._);if(!i)return g;let O=new Map(g.map(h=>[h.id,h])),A=e.map(h=>O.get(h)).filter(h=>!!h);return o?A.slice(0,o):A}getUserPromptsByIds(e,r={}){if(e.length===0)return[];let{orderBy:s="date_desc",platformSource:n}=r,o=cn(r.limit),i=s==="relevance",a=s==="date_asc"?"ASC":"DESC",c=i?"":`ORDER BY ${Ee("up.created_at_epoch")} ${a}, up.id ${a}`,d=o&&!i?"LIMIT ?":"",_=[JSON.stringify(e)],u=[];r.viewerSearch&&u.push(tr);let E=Bs(this.db,r);E&&(u.push(E.sql),_.push(...E.params)),n&&(u.push(`COALESCE(NULLIF(s.platform_source, ''), '${y}') = ?`),_.push(v(n)));let l=u.length>0?`AND ${u.join(" AND ")}`:"";d&&_.push(o);let g=this.db.prepare(`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${y}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id IN (SELECT value FROM json_each(?)) ${l}
      ${c}
      ${d}
    `).all(..._);if(!i)return g;let O=new Map(g.map(h=>[h.id,h])),A=e.map(h=>O.get(h)).filter(h=>!!h);return o?A.slice(0,o):A}getTimelineAroundTimestamp(e,r=10,s=10,n,o,i){return this.getTimelineAroundObservation(null,e,r,s,n,o,i)}getTimelineAroundObservation(e,r,s=10,n=10,o,i,a){let c=i?v(i):void 0,d=ue({project:o,projects:a}),_=(f,C,L=!1)=>{let I=[],S=[];if(d.length>0){let b=le(f,d,{includeMerged:L});I.push(b.sql),S.push(...b.params)}return c&&(I.push(`COALESCE(NULLIF(${C}.platform_source, ''), '${y}') = ?`),S.push(c)),{clause:I.length>0?`AND ${I.join(" AND ")}`:"",params:S}},u=_("o","src",!0),E=_("ss","src",!0),l=_("s","s"),p,g;if(e!==null){let f=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) <= (?, ?) ${u.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,C=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) >= (?, ?) ${u.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let L=this.db.prepare(f).all(r,e,...u.params,s+1),I=this.db.prepare(C).all(r,e,...u.params,n+1);if(L.length===0&&I.length===0)return{observations:[],sessions:[],prompts:[]};p=L.length>0?L[L.length-1].created_at_epoch:r,g=I.length>0?I[I.length-1].created_at_epoch:r}catch(L){return L instanceof Error?m.error("DB","Error getting boundary observations",{project:o},L):m.error("DB","Error getting boundary observations with non-Error",{},new Error(String(L))),{observations:[],sessions:[],prompts:[]}}}else{let f=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch < ? ${u.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,C=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch > ? ${u.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let L=this.db.prepare(f).all(r,...u.params,s),I=this.db.prepare(C).all(r,...u.params,n);p=L.length>0?L[L.length-1].created_at_epoch:r,g=I.length>0?I[I.length-1].created_at_epoch:r}catch(L){return L instanceof Error?m.error("DB","Error getting boundary timestamps",{project:o},L):m.error("DB","Error getting boundary timestamps with non-Error",{},new Error(String(L))),{observations:[],sessions:[],prompts:[]}}}for(let f of[{alias:"ss",from:"session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id",scope:E},{alias:"up",from:"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id",scope:l}])for(let C of[{comparison:"<",order:"DESC",depth:s},{comparison:">",order:"ASC",depth:n}]){if(C.depth===0)continue;let I=this.db.prepare(`
          SELECT ${f.alias}.created_at_epoch
          FROM ${f.from}
          WHERE ${f.alias}.created_at_epoch ${C.comparison} ? ${f.scope.clause}
          ORDER BY ${f.alias}.created_at_epoch ${C.order}
          LIMIT ?
        `).all(r,...f.scope.params,C.depth).at(-1)?.created_at_epoch??r;p=Math.min(p,I),g=Math.max(g,I)}let O=(f,C,L,I)=>this.db.prepare(`
      SELECT * FROM (
        SELECT ${f} FROM ${C}
        WHERE ${L}.created_at_epoch >= ? AND ${L}.created_at_epoch < ? ${I.clause}
        ORDER BY ${L}.created_at_epoch DESC, ${L}.id DESC LIMIT ?
      )
      UNION ALL
      SELECT ${f} FROM ${C}
      WHERE ${L}.created_at_epoch = ? ${I.clause}
      UNION ALL
      SELECT * FROM (
        SELECT ${f} FROM ${C}
        WHERE ${L}.created_at_epoch > ? AND ${L}.created_at_epoch <= ? ${I.clause}
        ORDER BY ${L}.created_at_epoch ASC, ${L}.id ASC LIMIT ?
      )
      ORDER BY created_at_epoch ASC, id ASC
    `).all(p,r,...I.params,s,r,...I.params,r,g,...I.params,n),A=O("o.*","observations o LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id","o",u),h=O("ss.*","session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id","ss",E),T=O(`up.*, s.project, s.memory_session_id, COALESCE(NULLIF(s.platform_source, ''), '${y}') as platform_source`,"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id","up",l);return{observations:A,sessions:h.map(f=>({id:f.id,memory_session_id:f.memory_session_id,project:f.project,request:f.request,completed:f.completed,next_steps:f.next_steps,created_at:f.created_at,created_at_epoch:f.created_at_epoch})),prompts:T.map(f=>({id:f.id,content_session_id:f.content_session_id,prompt_number:f.prompt_number,prompt_text:f.prompt_text,project:f.project,platform_source:f.platform_source,created_at:f.created_at,created_at_epoch:f.created_at_epoch}))}}getOrCreateManualSession(e,r=y){return this.db.transaction(()=>{let s=v(r),n=`manual-${e}-${s}`,o=`manual-content-${e}-${s}`,i=this.db.prepare(`
        SELECT memory_session_id FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?
      `).get(s,o);if(i)return i.memory_session_id;let a=this.db.prepare("SELECT memory_session_id, project, platform_source FROM sdk_sessions WHERE memory_session_id = ?").get(n);if(a?.project===e&&v(a.platform_source)===s)return a.memory_session_id;let d=this.db.prepare("SELECT 1 FROM deleted_memory_sessions WHERE memory_session_id = ?").get(n)||a?`${n}-${(0,ht.randomUUID)()}`:n,_=this.getSessionDeletedAtEpochMs(s,o),u=new Date(Math.max(Date.now(),(_??-1)+1));return this.db.prepare(`
        INSERT INTO sdk_sessions (memory_session_id, content_session_id, project, platform_source, started_at, started_at_epoch, status)
        VALUES (?, ?, ?, ?, ?, ?, 'active')
      `).run(d,o,e,s,u.toISOString(),u.getTime()),m.info("SESSION","Created manual session",{memorySessionId:d,project:e,platformSource:s}),d}).immediate()}finalizeCachedStatements(){for(let e of this.statementCache.values())e.finalize();this.statementCache.clear()}close(){this.finalizeCachedStatements();try{this.db.close(!0)}catch(e){m.warn("DB","Strict close refused (statements outstanding on this Bun); falling back to lazy close",{},e),this.db.close(!1)}}cachedStatement(e){let r=this.statementCache.get(e);return r||(r=this.db.prepare(e),this.statementCache.set(e,r)),r}importSdkSession(e){let r=v(e.platform_source),s=this.db.prepare(`SELECT id FROM sdk_sessions
       WHERE platform_source = ? AND content_session_id = ?`).get(r,e.content_session_id);if(s)return{imported:!1,id:s.id};let n=e.custom_title??null;if(n!==null&&typeof n!="string")throw new TypeError("Imported custom_title must be a string or null");let o=this.db.prepare(`
      INSERT INTO sdk_sessions (
        content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title,
        started_at, started_at_epoch, completed_at, completed_at_epoch, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);return this.db.transaction(()=>({imported:!0,id:o.run(e.content_session_id,e.memory_session_id,e.project,r,e.user_prompt,n,e.started_at,e.started_at_epoch,e.completed_at,e.completed_at_epoch,e.status).lastInsertRowid}))()}importSessionSummary(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return m.warn("DB","Skipping imported session summary without memory_session_id",{project:typeof e?.project=="string"?e.project:null}),{imported:!1,id:0};let r=this.db.prepare(`SELECT id FROM session_summaries WHERE memory_session_id = ?
        AND request IS ? AND investigated IS ? AND learned IS ? AND completed IS ?
        AND next_steps IS ? AND files_read IS ? AND files_edited IS ? AND notes IS ?
        AND prompt_number IS ? AND created_at_epoch = ?`).get(e.memory_session_id,k(e.request),k(e.investigated),k(e.learned),k(e.completed),k(e.next_steps),k(e.files_read),k(e.files_edited),k(e.notes),e.prompt_number??null,e.created_at_epoch);if(r)return{imported:!1,id:r.id};let n=this.db.prepare(`
      INSERT INTO session_summaries (
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes,
        prompt_number, discovery_tokens, created_at, created_at_epoch, merged_into_project
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.memory_session_id,e.project,k(e.request),k(e.investigated),k(e.learned),k(e.completed),k(e.next_steps),k(e.files_read),k(e.files_edited),k(e.notes),e.prompt_number,e.discovery_tokens||0,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null),o=Number(n.lastInsertRowid);return this.notifySearchDocumentSaved("summary",o),Ue({projects:dn(e)},"importSessionSummary"),{imported:!0,id:o}}importObservation(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return m.warn("DB","Skipping imported observation without memory_session_id",{title:typeof e?.title=="string"?e.title:null,type:typeof e?.type=="string"?e.type:null}),{imported:!1,id:0};let r=this.db.prepare(`
      SELECT id FROM observations
      WHERE memory_session_id = ? AND text IS ? AND type = ?
        AND title IS ? AND subtitle IS ? AND facts IS ? AND narrative IS ?
        AND concepts IS ? AND files_read IS ? AND files_modified IS ?
        AND prompt_number IS ? AND agent_type IS ?
        AND agent_id IS ? AND created_at_epoch = ?
    `).get(e.memory_session_id,k(e.text),e.type,k(e.title),k(e.subtitle),k(e.facts),k(e.narrative),k(e.concepts),k(e.files_read),k(e.files_modified),e.prompt_number??null,e.agent_type??null,e.agent_id??null,e.created_at_epoch);if(r)return{imported:!1,id:r.id};for(let i of["metadata","generated_by_model","reinforcement_dates","last_reinforced"])if(e[i]!=null&&typeof e[i]!="string")throw new TypeError(`Imported ${i} must be a string or null`);let s=e.occurrence_count??1;if(!Number.isSafeInteger(s)||s<1)throw new TypeError("Imported occurrence_count must be a positive safe integer");let n=this.db.prepare(`
      INSERT INTO observations (
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, agent_type, agent_id,
        created_at, created_at_epoch, merged_into_project,
        metadata, generated_by_model, occurrence_count, reinforcement_dates, last_reinforced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),o=this.db.transaction(()=>{let a=n.run(e.memory_session_id,e.project,k(e.text),e.type,k(e.title),k(e.subtitle),k(e.facts),k(e.narrative),k(e.concepts),k(e.files_read),k(e.files_modified),e.prompt_number,e.discovery_tokens||0,e.agent_type??null,e.agent_id??null,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null,e.metadata??null,e.generated_by_model??null,s,e.reinforcement_dates??null,e.last_reinforced??null).lastInsertRowid;Pi(this.db,a,e.files_read,e.files_modified);let c=this.db.prepare(`SELECT o.title, o.agent_id, o.agent_type, s.platform_source
        FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.id = ?`).get(a);this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?").run(sr(e.project,c.platform_source,c.title,pt(c.agent_id,c.agent_type)),a);let d=this.dedupConfig();return d.enabled&&this.maintainDedupOnInsert(e.project,a,c.title,d),a})();return this.notifySearchDocumentSaved("observation",o),Ue({projects:dn(e)},"importObservation"),{imported:!0,id:o}}rebuildObservationsFTSIndex(){this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='observations_fts'").all().length>0&&this.db.run("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')")}importUserPrompt(e){let r=null,s=e.platform_source?v(e.platform_source):void 0;if(typeof e.session_db_id=="number"){let u=this.db.prepare(`
        SELECT id, content_session_id, COALESCE(NULLIF(platform_source, ''), '${y}') as platform_source
        FROM sdk_sessions
        WHERE id = ?
        LIMIT 1
      `).get(e.session_db_id);u&&u.content_session_id===e.content_session_id&&(!s||v(u.platform_source)===s)&&(r=u.id)}r===null&&(r=this.resolvePromptSessionDbId(e.content_session_id,void 0,s));let n=r!==null?"session_db_id = ?":"content_session_id = ?",o=r??e.content_session_id,i=e.native_prompt_id??null,c=(i===null?void 0:this.db.prepare(`
      SELECT id FROM user_prompts WHERE ${n} AND native_prompt_id = ?
    `).get(o,i))??this.db.prepare(`
      SELECT id FROM user_prompts
      WHERE ${n} AND prompt_number = ? AND prompt_text IS ? AND created_at_epoch = ?
        ${i===null?"":"AND native_prompt_id IS NULL"}
    `).get(o,e.prompt_number,k(e.prompt_text),e.created_at_epoch);if(c)return{imported:!1,id:c.id};let d=this.db.prepare(`
      INSERT INTO user_prompts (
        session_db_id, content_session_id, prompt_number, prompt_text,
        created_at, created_at_epoch, native_prompt_id, native_prompt_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),_=this.db.transaction(()=>{let u=d.run(r,e.content_session_id,e.prompt_number,k(e.prompt_text),e.created_at,e.created_at_epoch,e.native_prompt_id??null,e.native_prompt_hash??null),E=Number(u.lastInsertRowid);return Ur(this.db,r,e.created_at_epoch,E),E}).immediate();return this.promptCommitted("importUserPrompt",r,_),{imported:!0,id:_}}};0&&(module.exports={SessionStore,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS,rollupObservationFileLists,splitTurnDiscoveryTokens});
//# sourceMappingURL=SessionStore.js.map
