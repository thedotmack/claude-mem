var __CM_FILENAME__ = typeof __filename !== "undefined" ? __filename : require("node:path").resolve(process.argv[1] || "");
var __CM_DIRNAME__ = typeof __dirname !== "undefined" ? __dirname : require("node:path").dirname(__CM_FILENAME__);
var __IMPORT_META_URL__ = require("node:url").pathToFileURL(__CM_FILENAME__).href;
"use strict";var Jr=Object.defineProperty;var gc=Object.getOwnPropertyDescriptor;var Sc=Object.getOwnPropertyNames;var hc=Object.prototype.hasOwnProperty;var Rc=(t,e)=>{for(var r in e)Jr(t,r,{get:e[r],enumerable:!0})},Ac=(t,e,r,n)=>{if(e&&typeof e=="object"||typeof e=="function")for(let s of Sc(e))!hc.call(t,s)&&s!==r&&Jr(t,s,{get:()=>e[s],enumerable:!(n=gc(e,s))||n.enumerable});return t};var Nc=t=>Ac(Jr({},"__esModule",{value:!0}),t);var El={};Rc(El,{SessionStore:()=>ms,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS:()=>mc,rollupObservationFileLists:()=>fc,splitTurnDiscoveryTokens:()=>ps});module.exports=Nc(El);var yi=require("node:crypto");var pn=require("crypto");var J=require("fs"),ur=require("path");var $=require("path"),bs=require("os"),dr=require("fs"),Ls=require("url");var Ns=require("fs"),Os=require("os"),en=require("path");var k=require("fs"),Ts=require("crypto"),Y=require("path");var Oc=null;function Ic(t){return(Oc??process.stderr.write.bind(process.stderr))(t)}function Qe(t){Ic(t)}var ml=Promise.resolve();var zr=process.platform==="win32";function Ot(t){return t.replace(/^\uFEFF/,"")}function Qr(t){return JSON.parse(Ot(t))}function It(t){return Qr((0,k.readFileSync)(t,"utf-8"))}function bc(t){(0,k.existsSync)(t)||(0,k.mkdirSync)(t,{recursive:!0})}function gs(t){try{return(0,k.realpathSync)(t)}catch(e){if(e.code!=="ENOENT")throw e;let r=(0,Y.dirname)(t);return r===t?t:(0,Y.join)(gs(r),(0,Y.basename)(t))}}function Lc(t){let e=t,r=new Set;try{for(;(0,k.lstatSync)(e).isSymbolicLink();){let n=(0,Y.resolve)(e);if(r.has(n))throw Object.assign(new Error(`Symlink loop at ${e}`),{code:"ELOOP"});r.add(n);try{return(0,k.realpathSync)(e)}catch(s){if(s.code!=="ENOENT")throw s;let o=s instanceof Error?s:new Error(String(s));Qe(`claude-mem: realpathSync failed for ${e}, resolving symlink manually: ${o.message}
`);let i=(0,k.readlinkSync)(e);e=(0,Y.resolve)(gs((0,Y.dirname)((0,Y.resolve)(e))),i)}}}catch(n){if(n.code!=="ENOENT")throw n}return e}var yc=new Set(["EPERM","EBUSY","EACCES"]),fs=[10,20,40,80,160,320];function Cc(t){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,t)}function Dc(t,e,r=k.renameSync,n=zr){if(!n)return r(t,e);for(let s=0;;s++)try{r(t,e);return}catch(o){let i=o.code??"";if(s>=fs.length||!yc.has(i))throw o;Cc(fs[s])}}function vc(t,e,r={}){let n=Lc(t);bc((0,Y.dirname)(n));let s=(0,Y.dirname)(n),o=(0,Y.basename)(n),i=(0,Y.join)(s,`.${o}.${process.pid}.${(0,Ts.randomBytes)(6).toString("hex")}.tmp`),c=r.mode;if(c===void 0)try{c=(0,k.statSync)(n).mode&511}catch{}let a;try{a=c!==void 0?(0,k.openSync)(i,"wx",c):(0,k.openSync)(i,"wx"),c!==void 0&&!zr&&(0,k.fchmodSync)(a,c);let d=0;for(;d<e.length;){let u=(0,k.writeSync)(a,e,d,e.length-d);if(u===0)throw new Error(`writeSync stalled at ${d}/${e.length} bytes`);d+=u}if((0,k.fsyncSync)(a),(0,k.closeSync)(a),a=void 0,Dc(i,n),!zr){let u;try{u=(0,k.openSync)(s,"r"),(0,k.fsyncSync)(u)}catch(_){let E=_ instanceof Error?_:new Error(String(_));Qe(`claude-mem: directory fsync failed for ${s}: ${E.message}
`)}finally{if(u!==void 0)try{(0,k.closeSync)(u)}catch{}}}}catch(d){if(a!==void 0)try{(0,k.closeSync)(a)}catch{}try{(0,k.unlinkSync)(i)}catch{}throw d}}function te(t,e,r={}){vc(t,Buffer.from(JSON.stringify(e,null,2)+`
`,"utf-8"),r)}var Ss=require("os"),hs=require("path");function Q(t,e=process.platform,r=(0,Ss.homedir)()){return typeof t!="string"||t.length===0?t:t==="~"?r:t.startsWith("~/")||e==="win32"&&t.startsWith("~\\")?(0,hs.join)(r,t.slice(2)):t}var Rs=t=>t!==null&&typeof t=="object"&&!Array.isArray(t);function Zr(t){let e=t.env;return Rs(e)&&Object.keys(e).some(r=>r.startsWith("CLAUDE_MEM_"))?"nested":"flat"}function $e(t){return Zr(t)==="nested"?t.env:t}function As(t){return Zr(t)!=="nested"?t:Object.fromEntries(Object.entries(t).filter(([e])=>!e.startsWith("CLAUDE_MEM_")))}function tn(){if(process.env.CLAUDE_MEM_DATA_DIR)return Q(process.env.CLAUDE_MEM_DATA_DIR);let t=(0,en.join)((0,Os.homedir)(),".claude-mem"),e=(0,en.join)(t,"settings.json");try{if((0,Ns.existsSync)(e)){let r=It(e);if(r===null||typeof r!="object"||Array.isArray(r))return t;let n=$e(r);if(typeof n.CLAUDE_MEM_DATA_DIR=="string"&&n.CLAUDE_MEM_DATA_DIR)return Q(n.CLAUDE_MEM_DATA_DIR)}}catch{}return t}function Mc(){return typeof __CM_DIRNAME__<"u"?__CM_DIRNAME__:(0,$.dirname)((0,Ls.fileURLToPath)(__IMPORT_META_URL__))}var vl=Mc(),H=tn(),wc=(0,$.join)((0,bs.homedir)(),".claude"),ys=process.env.CLAUDE_CONFIG_DIR||wc,Ml=(0,$.join)(ys,"plugins","marketplaces","thedotmack"),kc=(0,$.join)(H,"logs"),bt=(0,$.join)(H,"settings.json"),Cs="claude-mem.db";var rn=(0,$.join)(H,Cs),Uc=(0,$.join)(H,"observer-sessions"),Oe=(0,$.basename)(Uc);var Is=448;function Lt(t){if((0,dr.mkdirSync)(t,{recursive:!0,mode:Is}),process.platform!=="win32")try{(0,dr.chmodSync)(t,Is)}catch{}}var nn={dataDir:()=>H,workerPid:()=>(0,$.join)(H,"worker.pid"),workerHeartbeat:()=>(0,$.join)(H,"worker-heartbeat.json"),serverPid:()=>(0,$.join)(H,".server-beta.pid"),serverPort:()=>(0,$.join)(H,".server-beta.port"),serverRuntime:()=>(0,$.join)(H,".server-beta.runtime.json"),settings:()=>(0,$.join)(H,"settings.json"),database:()=>(0,$.join)(H,Cs),backups:()=>(0,$.join)(H,"backups","auto"),pendingRestore:()=>(0,$.join)(H,"backups","restore-pending.json"),lastRestore:()=>(0,$.join)(H,"backups","last-restore.json"),combinedCerts:()=>(0,$.join)(H,"combined_certs.pem"),transcriptsConfig:()=>(0,$.join)(H,"transcript-watch.json"),transcriptsState:()=>(0,$.join)(H,"transcript-watch-state.json"),corpora:()=>(0,$.join)(H,"corpora"),supervisorRegistry:()=>(0,$.join)(H,"supervisor.json"),envFile:()=>(0,$.join)(H,".env"),logsDir:()=>kc};var an=(o=>(o[o.DEBUG=0]="DEBUG",o[o.INFO=1]="INFO",o[o.WARN=2]="WARN",o[o.ERROR=3]="ERROR",o[o.SILENT=4]="SILENT",o))(an||{});function xc(t){let e=(t||"INFO").toString().toUpperCase(),r=an[e];return typeof r=="number"?r:1}var sn=null;function Te(t){return t.replace(/\r/g,"\\r").replace(/\n/g,"\\n")}function Fc(t){return"  "+t.replace(/\r/g,"\\r").replace(/\n(?![ \t]+at )/g,"\\n")}var on=class{level=null;useColor;logFilePath=null;logFileInitialized=!1;logFileDate=null;logFd=null;constructor(){this.useColor=process.stdout.isTTY??!1}ensureLogFileInitialized(){let e=new Date().toISOString().split("T")[0];if(this.logFileInitialized&&this.logFileDate===e)return;let r=this.logFileDate!==e;this.closeLogFd(),this.logFileInitialized=!1,this.logFileDate=e;try{let n=nn.logsDir();(0,J.existsSync)(n)||Lt(n),this.logFilePath=(0,ur.join)(n,`claude-mem-${e}.log`),this.logFileInitialized=!0}catch(n){r&&console.error("[LOGGER] Failed to initialize log file:",n instanceof Error?n.message:String(n)),this.logFilePath=null}}closeLogFd(){if(this.logFd!==null){try{(0,J.closeSync)(this.logFd)}catch{}this.logFd=null}}appendLine(e,r){if(this.logFd!==null){let n=!1;try{let s=(0,J.fstatSync)(this.logFd),o=(0,J.statSync)(e);n=s.ino===o.ino&&s.dev===o.dev}catch{}n||this.closeLogFd()}this.logFd===null&&((0,J.mkdirSync)((0,ur.dirname)(e),{recursive:!0}),this.logFd=(0,J.openSync)(e,"a"));try{let n=Buffer.from(r,"utf8");for(;n.length>0;){let s=(0,J.writeSync)(this.logFd,n);if(s<=0)throw new Error("log write accepted 0 bytes");n=n.subarray(s)}}catch(n){throw this.closeLogFd(),n}}getLevel(){if(this.level===null)try{let e=nn.settings();if((0,J.existsSync)(e)){let r=$e(It(e));this.level=xc(r.CLAUDE_MEM_LOG_LEVEL)}else this.level=1}catch(e){console.error("[LOGGER] Failed to load log level from settings:",e instanceof Error?e.message:String(e)),this.level=1}return this.level}safeStringify(e,r,n=6){let s=new WeakSet,o=(i,c)=>{if(typeof i=="bigint")return`${i}n`;if(i===null||typeof i!="object")return i;let a=i.toJSON,d=typeof a=="function"?a.call(i):i;if(typeof d=="bigint")return`${d}n`;if(d===null||typeof d!="object")return d;if(s.has(d))return"[Circular]";if(c>=n)return Array.isArray(d)?"[Array]":"[Object]";s.add(d);try{if(Array.isArray(d))return d.map(_=>o(_,c+1));let u={};for(let _ of Object.keys(d))try{u[_]=o(d[_],c+1)}catch{u[_]="[unreadable]"}return u}finally{s.delete(d)}};try{return JSON.stringify(o(e,0),null,r)??String(e)}catch{return Array.isArray(e)?`[${e.length} items]`:"[unserializable]"}}formatData(e){if(e==null)return"";if(typeof e=="string")return e;if(typeof e=="number"||typeof e=="boolean")return e.toString();if(typeof e=="object"){if(e instanceof Error)return this.getLevel()===0?`${e.message}
${e.stack}`:e.message;if(Array.isArray(e))return`[${e.length} items]`;let r=Object.keys(e);return r.length===0?"{}":r.length<=3?this.safeStringify(e):`{${r.length} keys: ${r.slice(0,3).join(", ")}...}`}return String(e)}formatTool(e,r){if(!r)return e;let n=r;if(typeof r=="string")try{n=JSON.parse(r)}catch{n=r}if(n===null)return e;if(e==="Bash"&&n.command)return`${e}(${n.command})`;if(n.file_path)return`${e}(${n.file_path})`;if(n.notebook_path)return`${e}(${n.notebook_path})`;if(e==="Glob"&&n.pattern)return`${e}(${n.pattern})`;if(e==="Grep"&&n.pattern)return`${e}(${n.pattern})`;if(n.url)return`${e}(${n.url})`;if(n.query)return`${e}(${n.query})`;if(e==="Task"){if(n.subagent_type)return`${e}(${n.subagent_type})`;if(n.description)return`${e}(${n.description})`}return e==="Skill"&&n.skill?`${e}(${n.skill})`:e==="LSP"&&n.operation?`${e}(${n.operation})`:e}formatTimestamp(e){let r=e.getFullYear(),n=String(e.getMonth()+1).padStart(2,"0"),s=String(e.getDate()).padStart(2,"0"),o=String(e.getHours()).padStart(2,"0"),i=String(e.getMinutes()).padStart(2,"0"),c=String(e.getSeconds()).padStart(2,"0"),a=String(e.getMilliseconds()).padStart(3,"0");return`${r}-${n}-${s} ${o}:${i}:${c}.${a}`}log(e,r,n,s,o){if(e<this.getLevel())return;this.ensureLogFileInitialized();let i=this.formatTimestamp(new Date),c=an[e].padEnd(5),a=r.padEnd(6),d="";s?.correlationId?d=`[${Te(String(s.correlationId))}] `:s?.sessionId&&(d=`[session-${Te(String(s.sessionId))}] `);let u="";o!=null&&(o instanceof Error?(u=` ${Te(o.message)}`,this.getLevel()===0&&o.stack&&(u+=`
${Fc(o.stack)}`)):this.getLevel()===0&&typeof o=="object"?u=`
`+this.safeStringify(o,2):u=" "+Te(this.formatData(o)));let _="";if(s){let{sessionId:l,memorySessionId:p,correlationId:h,...N}=s;Object.keys(N).length>0&&(_=` {${Object.entries(N).map(([L,g])=>typeof g!="object"||g===null||g instanceof Error||g instanceof Date?`${Te(L)}=${Te(String(g))}`:`${Te(L)}=${Te(Array.isArray(g)?this.safeStringify(g):this.formatData(g))}`).join(", ")}}`)}let E=`[${i}] [${c}] [${a}] ${d}${Te(n)}${_}${u}`;if(this.logFilePath)try{this.appendLine(this.logFilePath,E+`
`)}catch(l){let p=l instanceof Error?l:new Error(String(l));Qe(`[LOGGER] Failed to write to log file: ${p.message}
${p.stack??""}
`)}else Qe(E+`
`)}debug(e,r,n,s){this.log(0,e,r,n,s)}info(e,r,n,s){this.log(1,e,r,n,s)}warn(e,r,n,s){this.log(2,e,r,n,s)}setErrorSink(e){sn=e}error(e,r,n,s){this.log(3,e,r,n,s),this.routeErrorToSink(r,n,s)}routeErrorToSink(e,r,n){try{if(!sn||!(n instanceof Error))return;sn(n)}catch{}}dataIn(e,r,n,s){this.info(e,`\u2192 ${r}`,n,s)}dataOut(e,r,n,s){this.info(e,`\u2190 ${r}`,n,s)}success(e,r,n,s){this.info(e,`\u2713 ${r}`,n,s)}failure(e,r,n,s){this.error(e,`\u2717 ${r}`,n,s)}},f=new on;var Sr=require("fs");var re=require("fs"),ne=require("path"),vt=require("os");var _r={HEALTH_CHECK:3e3,API_REQUEST:3e4,SESSION_INIT_HOOK_CAP:15e3,SESSION_INIT_REQUEST:1e4,SESSION_INIT_REQUEST_MAX:14e3,HOOK_READINESS_WAIT:1e4,POST_SPAWN_WAIT:15e3,READINESS_WAIT:3e4,PORT_IN_USE_WAIT:3e3,POWERSHELL_COMMAND:1e4,WINDOWS_MULTIPLIER:1.5};function Pc(t=process.platform){return t==="win32"?8e3:5e3}function Ds(t=process.platform){return _r.SESSION_INIT_HOOK_CAP-Pc(t)}function vs(t){return process.platform==="win32"?Math.round(t*_r.WINDOWS_MULTIPLIER):t}var js=require("util");var cn={timeoutMs:6e5,maxOutputTokens:16e3};function Ms(t){try{return new URL(t).hostname.toLowerCase()==="openrouter.ai"}catch{return!1}}var ws=require("crypto"),lr=require("fs"),ks=require("os"),He=require("path");var $c=37700,Hc=37877,Wc="37777",Bc=77,Us=37954;function xs(){return process.env.CLAUDE_MEM_DATA_DIR||(0,He.join)((0,ks.homedir)(),".claude-mem")}function Fs(t){let e=(0,He.join)(Q(t),"settings.json");if(!(0,lr.existsSync)(e))return null;try{let r=JSON.parse((0,lr.readFileSync)(e,"utf8").replace(/^\uFEFF/,"")),n=r.env;return n&&typeof n=="object"&&!Array.isArray(n)&&Object.keys(n).some(s=>s.startsWith("CLAUDE_MEM_"))?n:r}catch{return null}}function jc(t){return String(Fs(t)?.CLAUDE_MEM_WORKER_PORT??"").trim()===Wc}function Gc(t){let e=Fs(t);return["CLAUDE_MEM_SERVER_URL","CLAUDE_MEM_SERVER_BETA_URL"].some(r=>{let n=e?.[r];if(typeof n!="string")return!1;try{return new URL(n).port===String(Us)}catch{return!1}})}function Ps(t=xs(),e={}){let r=e.platform??process.platform,n=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;if(n!==null)return(n%100+100)%100;if(r==="win32"&&jc(t))return Bc;let s=Q(t,r),o=r==="win32"?He.win32.resolve(s):(0,He.resolve)(s);return r==="win32"&&(o=o.toLowerCase()),(0,ws.createHash)("sha256").update(o,"utf8").digest().readUInt32BE(0)%100}function Er(t,e){return $c+Ps(t,e)}function $s(t){if(typeof t!="string"&&typeof t!="number")return null;let e=String(t).trim();if(!/^\d+$/.test(e))return null;let r=Number(e);return!Number.isInteger(r)||r<1||r>65535?null:r}function pr(t=xs(),e={}){let r=e.platform??process.platform,n=e.uid===void 0?typeof process.getuid=="function"?process.getuid():null:e.uid;return r==="win32"&&n===null&&Gc(t)?Us:Hc+Ps(t,e)}var Xc="security_alert",qc="sync-hub.black-pond-afbb.workers.dev",Kc="ziczmqtpmaxbornfghye.supabase.co",Vc="https://sync.cmem.ai",Yc=new Set(["xiaomi/mimo-v2-flash:free","cohere/north-mini-code:free"]);function yt(t){return typeof t=="boolean"?String(t):t}var Jc=new Set(["claude-haiku-4-5-20251001","claude-haiku-4-5"]),zc=new Set(["claude-sonnet-4-5","claude-sonnet-4-6"]);function Qc(t){let e=process.env.CLAUDE_MEM_ENV_FILE??(0,ne.join)((0,ne.dirname)(t),".env");try{return(0,re.existsSync)(e)?!!(0,js.parseEnv)(Ot((0,re.readFileSync)(e,"utf-8"))).ANTHROPIC_BASE_URL:!1}catch{return!0}}function Zc(t,e){let r=t.CLAUDE_MEM_MODEL;if(typeof r!="string")return null;let n=r.trim(),s=Jc.has(n)?"haiku":zc.has(n)?"sonnet":null;return s===null?null:(typeof t.CLAUDE_MEM_CLAUDE_AUTH_METHOD=="string"?t.CLAUDE_MEM_CLAUDE_AUTH_METHOD.trim():"")!=="gateway"&&!Qc(e)?s:null}function ed(t){let e=t.CLAUDE_MEM_OPENROUTER_MODEL;if(typeof e!="string"||!Yc.has(e.trim()))return!1;let r=typeof t.CLAUDE_MEM_OPENROUTER_BASE_URL=="string"?t.CLAUDE_MEM_OPENROUTER_BASE_URL.trim():"";return r===""||Ms(r)}var Hs=18e4,Ws=[{key:"CLAUDE_MEM_LLM_TIMEOUT_MS",legacy:"30000",markerTag:"llm-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS",legacy:"30000",markerTag:"field-optimize-timeout-migrated-v1",unit:"ms",applyOnlyWhenSaved:!1},{key:"CLAUDE_MEM_MEDIA_CAPTURE_ENABLED",legacy:"false",markerTag:"media-capture-default-on-v1",unit:"",applyOnlyWhenSaved:!0},{key:"CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS",legacy:"400000",markerTag:"observer-max-conversation-chars-v1",unit:" chars",applyOnlyWhenSaved:!1}];function Dt(t,e){return(0,ne.join)((0,ne.dirname)(t),`.${(0,ne.basename)(t)}.${e}`)}function _e(t,e){try{(0,re.writeFileSync)(Dt(t,e),new Date().toISOString(),{encoding:"utf-8",mode:384})}catch{}}var mr=new Set,Ze="search-by-meaning-migrated-v1",Ct="search-cosine-distance-migrated-v1",dn=new Set;function Bs(t,e=console.warn){dn.has(t)||(dn.add(t),e(`[SETTINGS] CLAUDE_MEM_CHROMA_MODE=remote is no longer supported; search by meaning is disabled (${t}). Set CLAUDE_MEM_SEARCH_BY_MEANING=true to use the local in-process index instead.`))}function td(t){if(typeof t!="string")return null;let e=t.trim();if(e.length===0)return null;try{let r=new URL(e).hostname;if(r===qc||r===Kc)return Vc}catch{return null}return null}var We=class{static DEFAULTS={CLAUDE_MEM_SKILLS_DISABLED:"",CLAUDE_MEM_HOOKS_MODULE_DISABLED:"false",CLAUDE_MEM_LAUNCHER:"auto",CLAUDE_MEM_MEMORY_SEARCH_HOOK_ENABLED:"true",CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED:"true",CLAUDE_MEM_MEMORY_WATCH_ROOTS:"",CLAUDE_MEM_MODEL:"haiku",CLAUDE_MEM_CONTEXT_OBSERVATIONS:"50",CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES:"false",CLAUDE_MEM_CONTEXT_PROJECTS:"current",CLAUDE_MEM_WORKER_PORT:String(Er()),CLAUDE_MEM_WORKER_HOST:"127.0.0.1",CLAUDE_MEM_WORKER_URL:"",CLAUDE_MEM_WORKER_INGEST_TOKEN:"",CLAUDE_MEM_WORKER_INGEST_MAX_BYTES:"5242880",CLAUDE_MEM_HOOK_SPOOL_TRANSPORT:"auto",CLAUDE_MEM_ALLOWED_ORIGINS:"",CLAUDE_MEM_PUBLIC_URL:"",CLAUDE_MEM_API_TIMEOUT_MS:String(vs(_r.API_REQUEST)),CLAUDE_MEM_SESSION_INIT_TIMEOUT_MS:String(Ds()),CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS:"250",CLAUDE_MEM_IDLE_EXIT_SEC:"0",CLAUDE_MEM_SKIP_TOOLS:"ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion",CLAUDE_MEM_SKIP_BASH_PATTERNS:"",CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT:"false",CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS:"false",CLAUDE_MEM_SKIP_AGENT_TYPES:"",CLAUDE_MEM_CAPTURE_ADVISOR_CALLS:"false",CLAUDE_MEM_DELIVERABLES_ENABLED:"true",CLAUDE_MEM_PROVIDER:"claude",CLAUDE_MEM_PROVIDER_BY_SOURCE:"",CLAUDE_MEM_OBSERVER_ENABLED:"true",CLAUDE_MEM_OBSERVER_ACCOUNT:"",CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:"true",CLAUDE_MEM_LIBRARY_REMOTE_UPLOAD_ENABLED:"false",CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS:"false",CLAUDE_MEM_MEDIA_INFERENCE_ENABLED:"false",CLAUDE_MEM_CODEX_MODEL:"",CLAUDE_MEM_CODEX_PATH:"codex",CLAUDE_MEM_CODEX_REASONING_EFFORT:"low",CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_SIZE:"8",CLAUDE_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS:"32000",CLAUDE_MEM_CLAUDE_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_CLAUDE_AUTH_METHOD:"subscription",CLAUDE_MEM_GEMINI_API_KEY:"",CLAUDE_MEM_GEMINI_API_KEYS:"",CLAUDE_MEM_GEMINI_MODEL:"gemini-flash-latest",CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED:"true",CLAUDE_MEM_OPENROUTER_API_KEY:"",CLAUDE_MEM_OPENROUTER_API_KEYS:"",CLAUDE_MEM_OPENROUTER_MODEL:"meta/muse-ember-1.1:free",CLAUDE_MEM_OPENROUTER_BASE_URL:"",CLAUDE_MEM_OPENROUTER_TEMPERATURE:"",CLAUDE_MEM_OPENROUTER_SITE_URL:"",CLAUDE_MEM_OPENROUTER_APP_NAME:"claude-mem",CLAUDE_MEM_OPENROUTER_EXTRA_BODY:"",CLAUDE_MEM_OPENROUTER_REASONING_EFFORT:"",CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION:"false",CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST:"false",CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT:"",CLAUDE_MEM_OPENAI_COMPAT_REASONING:"",CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY:"",CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE:"1",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PRESET:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS:"",CLAUDE_MEM_OPENAI_COMPAT_PROFILES:"",CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE:"",CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE:"",CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER:"claude",CLAUDE_MEM_QUOTA_FALLBACK_MODEL:"",CLAUDE_MEM_QUOTA_FALLBACK_AUTH_METHOD:"",CLAUDE_MEM_QUOTA_ALLOW_EXTRA_USAGE:"false",CLAUDE_MEM_QUOTA_THRESHOLD_FIVE_HOUR:"0.95",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_OPUS:"0.93",CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_SONNET:"0.92",CLAUDE_MEM_QUOTA_THRESHOLD_OVERAGE:"0.95",CLAUDE_MEM_DATA_DIR:(0,ne.join)((0,vt.homedir)(),".claude-mem"),CLAUDE_MEM_LOG_LEVEL:"INFO",CLAUDE_CODE_PATH:"",CLAUDE_MEM_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR:"",CLAUDE_MEM_MODE:"code",CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS:"false",CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS:"false",CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES:"",CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_CONTEXT_FULL_COUNT:"0",CLAUDE_MEM_CONTEXT_FULL_FIELD:"narrative",CLAUDE_MEM_CONTEXT_SESSION_COUNT:"10",CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY:"true",CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE:"false",CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY:"true",CLAUDE_MEM_BRANCH_SCOPED_MEMORY:"true",CLAUDE_MEM_REINFORCE_ALPHA:"0",CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT:"true",CLAUDE_MEM_WELCOME_HINT_ENABLED:"true",CLAUDE_MEM_WORK_STATE_ENABLED:"true",CLAUDE_MEM_WORK_STATE_BATCH_ENABLED:"false",CLAUDE_MEM_COMPACTION_NOTE_ENABLED:"false",CLAUDE_MEM_ENRICH_ALL_TOOLS:"false",CLAUDE_MEM_AUTO_CLEAR_ENABLED:"false",CLAUDE_MEM_AUTO_CLEAR_PERCENT:"40",CLAUDE_MEM_FILE_READ_GATE_ENABLED:"true",CLAUDE_MEM_LINE_ANCHORS_ENABLED:"false",CLAUDE_MEM_PI_TOOL_HINT_ENABLED:"false",CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED:"false",CLAUDE_MEM_FOLDER_USE_LOCAL_MD:"false",CLAUDE_MEM_TRANSCRIPTS_ENABLED:"true",CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH:(0,ne.join)((0,vt.homedir)(),".claude-mem","transcript-watch.json"),CLAUDE_MEM_CODEX_TRANSCRIPT_INGESTION:"false",CLAUDE_MEM_CODEX_SUBAGENT_INGESTION:"false",CLAUDE_MEM_MAX_CONCURRENT_AGENTS:"2",CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS:"100000",CLAUDE_MEM_OBSERVER_THINKING:"disabled",CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW:"",CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS:"4096",CLAUDE_MEM_OBSERVE_BARE_PROMPTS:"false",CLAUDE_MEM_HOOK_FAIL_LOUD_THRESHOLD:"3",CLAUDE_MEM_REDACT_ENABLED:"false",CLAUDE_MEM_REDACT_DISABLED_BUILTINS:"",CLAUDE_MEM_REDACT_CUSTOM_PATTERNS:"[]",CLAUDE_MEM_REDACT_LOG_MATCHES:"false",CLAUDE_MEM_REDACT_GENERIC_ENABLED:"false",CLAUDE_MEM_EXCLUDED_PROJECTS:"",CLAUDE_MEM_PROJECT_ENVIRONMENTS:"[]",CLAUDE_MEM_FOLDER_MD_EXCLUDE:"[]",CLAUDE_MEM_FOLDER_MD_SKELETON_DENYLIST:"[]",CLAUDE_MEM_SEMANTIC_INJECT:"false",CLAUDE_MEM_SEMANTIC_INJECT_LIMIT:"5",CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION:"0",CLAUDE_MEM_SEMANTIC_INJECT_FORMAT:"narrative",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES:"",CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS:"",CLAUDE_MEM_RULES_INJECT_MODE:"file",CLAUDE_MEM_RULES_STATIC_MAX_CHARS:"",CLAUDE_MEM_TIER_ROUTING_ENABLED:"true",CLAUDE_MEM_TIER_SIMPLE_MODEL:"haiku",CLAUDE_MEM_TIER_SUMMARY_MODEL:"",CLAUDE_MEM_TIER_FAST_MODEL:"haiku",CLAUDE_MEM_TIER_SMART_MODEL:"sonnet",CLAUDE_MEM_SERVER_VECTOR_SEARCH:"auto",CLAUDE_MEM_EMBEDDING_BACKFILL_THREADS:"",CLAUDE_MEM_EMBEDDING_PROCESS_NICE:"10",CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:"1",CLAUDE_MEM_EMBEDDING_MAX_THREADS:"",CLAUDE_MEM_EMBEDDING_MODEL:"all-MiniLM-L6-v2",CLAUDE_MEM_SEARCH_RECENCY_DAYS:"90",CLAUDE_MEM_SEARCH_MAX_DISTANCE:"",CLAUDE_MEM_SEARCH_BY_MEANING:"true",CLAUDE_MEM_CLOUD_SYNC_TOKEN:"",CLAUDE_MEM_CLOUD_SYNC_USER_ID:"",CLAUDE_MEM_CLOUD_SYNC_HUB_URL:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID:"",CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME:(0,vt.hostname)(),CLAUDE_MEM_CLOUD_SYNC_WS:"true",CLAUDE_MEM_CLOUD_SYNC_KEEP_PULLING:"false",CLAUDE_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE:"40",CLAUDE_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS:"90000",CLAUDE_MEM_TEAMBRAIN_URL:"",CLAUDE_MEM_TEAMBRAIN_TEAM_ID:"",CLAUDE_MEM_LLM_TIMEOUT_MS:String(Hs),CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS:String(Hs),CLAUDE_MEM_FIELD_CONDENSE_ENABLED:"true",CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED:"true",CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED:"true",CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS:"",CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS:"",CLAUDE_MEM_LLM_STREAM_IDLE_TIMEOUT_MS:"90000",CLAUDE_MEM_WORKER_HEARTBEAT_STALE_MS:"120000",CLAUDE_MEM_LOCAL_API_TOKEN:"",CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST:"",CLAUDE_MEM_PRO_TRIAL_EMAIL:"",CLAUDE_MEM_PRO_TRIAL_AT:"",CLAUDE_MEM_PRO_TRIAL_STATE:"",CLAUDE_MEM_PRO_TRIAL_ENDS_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_EMAIL:"",CLAUDE_MEM_ONLINE_SIGNUP_NOTE:"",CLAUDE_MEM_ONLINE_SIGNUP_AT:"",CLAUDE_MEM_ONLINE_SIGNUP_SENT:"",CLAUDE_MEM_CLAUDE_AUTO_MEMORY_DISABLED:"",CLAUDE_MEM_PRO_PLAN:"",CLAUDE_MEM_PRO_FALLBACK_AT:"",CLAUDE_MEM_PRO_FALLBACK_MESSAGE:"",CLAUDE_MEM_PRO_FALLBACK_ACTION:"",CLAUDE_MEM_PRO_FALLBACK_URL:"",CLAUDE_MEM_PRO_MEMORY_KEY:"",CLAUDE_MEM_PRO_MEMORY_BASE_URL:"",CLAUDE_MEM_PRO_MEMORY_MODEL:"",CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH:"true",CLAUDE_MEM_WORK_VIEW_REFRESH_INTERVAL_MIN:"10",CLAUDE_MEM_WORK_VIEW_SHARED_STATE:"",CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER:"",CLAUDE_MEM_WORK_VIEW_COPY_MODEL:"",CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER:"",CLAUDE_MEM_DREX_API_KEY:"",CLAUDE_MEM_DREX_MODEL:"drex-latest",CLAUDE_MEM_DREX_BASE_URL:"",CLAUDE_MEM_WORK_VIEW_AGENT:"",CLAUDE_MEM_WORK_VIEW_CLAUDE_MODEL:"",CLAUDE_MEM_WORK_VIEW_CODEX_MODEL:"",CLAUDE_MEM_WORK_VIEW_GEMINI_MODEL:"",CLAUDE_MEM_WORK_VIEW_OPENCODE_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_MODEL:"",CLAUDE_MEM_WORK_VIEW_API_TIMEOUT_MS:String(cn.timeoutMs),CLAUDE_MEM_WORK_VIEW_MAX_OUTPUT_TOKENS:String(cn.maxOutputTokens),CLAUDE_MEM_WORK_VIEW_REVIEW_BATCH:"8",CLAUDE_MEM_CORPUS_AGENT:"",CLAUDE_MEM_API_AGENT_EXTRA_BODY:"",CLAUDE_MEM_WORK_VIEW_TEXT_LANGUAGE:"",CLAUDE_MEM_BACKUP_ENABLED:"false",CLAUDE_MEM_BACKUP_INTERVAL_HOURS:"24",CLAUDE_MEM_BACKUP_RETAIN_COUNT:"7",CLAUDE_MEM_TELEGRAM_ENABLED:"true",CLAUDE_MEM_TELEGRAM_BOT_TOKEN:"",CLAUDE_MEM_TELEGRAM_CHAT_ID:"",CLAUDE_MEM_TELEGRAM_WRAPUPS_ENABLED:"true",CLAUDE_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED:"false",CLAUDE_MEM_TELEGRAM_WRAPUP_ROUTES:"{}",CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:"security_alert,sensitive",CLAUDE_MEM_TELEGRAM_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_ENABLED:"false",CLAUDE_MEM_GROK_BOT_AWARENESS_AGENT_IDS:"",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_URL:"",CLAUDE_MEM_GROK_BOT_WEBHOOK_SECRET:"",CLAUDE_MEM_NOTION_ENABLED:"false",CLAUDE_MEM_NOTION_TOKEN:"",CLAUDE_MEM_NOTION_DATABASE_ID:"",CLAUDE_MEM_NOTION_AUTO_CREATE_PROPERTIES:"true",CLAUDE_MEM_HINDSIGHT_ENABLED:"false",CLAUDE_MEM_HINDSIGHT_URL:"http://localhost:8888",CLAUDE_MEM_HINDSIGHT_API_KEY:"",CLAUDE_MEM_HINDSIGHT_BANK_ID:"claude-mem",CLAUDE_MEM_GBRAIN_ENABLED:"false",CLAUDE_MEM_GBRAIN_BIN:"gbrain",CLAUDE_MEM_GBRAIN_SLUG_PREFIX:"claude-mem",CLAUDE_MEM_GROK_BOT_INJECT_ENABLED:"true",CLAUDE_MEM_GROK_BOT_INJECT_AGENT_IDS:"*",CLAUDE_MEM_GROK_BOT_INJECT_TIER:"episode",CLAUDE_MEM_GROK_BOT_INJECT_WINDOW:"80",CLAUDE_MEM_GROK_BOT_INJECT_FALLBACK:"house",CLAUDE_MEM_GROK_BOT_INJECT_PLATFORM_SOURCE:"",CLAUDE_MEM_GROK_BOT_INJECT_PROJECTS_BY_AGENT:"",CLAUDE_MEM_GROK_BOT_INJECT_MAX_LINE_CHARS:"160",CLAUDE_MEM_GROK_BOT_INJECT_DEBOUNCE_MS:"1500",CLAUDE_MEM_GROK_BOT_INJECT_STANDING_LINE:"",CLAUDE_MEM_CCS_ALIGN_ENABLED:"true",CLAUDE_MEM_CCS_ALIGN_VIEWER_IDS:"ccs-align",CLAUDE_MEM_CCS_ALIGN_TRIGGER_TYPES:"decision,bugfix,security_alert,sensitive",CLAUDE_MEM_CCS_ALIGN_PATCH_SHADOWS:"false",CLAUDE_MEM_QUEUE_ENGINE:"sqlite",CLAUDE_MEM_REDIS_URL:"",CLAUDE_MEM_REDIS_HOST:"127.0.0.1",CLAUDE_MEM_REDIS_PORT:"6379",CLAUDE_MEM_REDIS_MODE:"external",CLAUDE_MEM_QUEUE_REDIS_PREFIX:`claude_mem_${process.env.CLAUDE_MEM_WORKER_PORT??String(Er())}`,CLAUDE_MEM_AUTH_MODE:"api-key",CLAUDE_MEM_RUNTIME:"worker",CLAUDE_MEM_SERVER_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(pr())}`,CLAUDE_MEM_SERVER_API_KEY:"",CLAUDE_MEM_SERVER_PROJECT_ID:"",CLAUDE_MEM_SERVER_BETA_URL:`http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT??String(pr())}`,CLAUDE_MEM_SERVER_BETA_API_KEY:"",CLAUDE_MEM_SERVER_BETA_PROJECT_ID:"",CLAUDE_MEM_DEDUP_ENABLED:"false",CLAUDE_MEM_DEDUP_COSINE_THRESHOLD:"0.80",CLAUDE_MEM_DEDUP_IDF_VETO_DF:"10",CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS:"2",CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS:"10",CLAUDE_MEM_DEDUP_MAX_SCAN:"2000",CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS:"50000",CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED:"false",CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED:"false",CLAUDE_MEM_TOOL_USES_RETENTION_DAYS:"0",CLAUDE_MEM_LOG_RETENTION_DAYS:"30",CLAUDE_MEM_WORKER_AUTOSTART:"true",CLAUDE_MEM_AUTO_UPDATE:"true",CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL:"",CLAUDE_MEM_PROJECT_NAME_SOURCE:"path"};static getAllDefaults(){return{...this.DEFAULTS}}static defaultsForSettingsPath(e){let r={...this.DEFAULTS},n=(0,ne.dirname)(e),s=String($s(process.env.CLAUDE_MEM_WORKER_PORT)??Er(n)),o=process.env.CLAUDE_MEM_SERVER_PORT??String(pr(n));return r.CLAUDE_MEM_WORKER_PORT=s,r.CLAUDE_MEM_QUEUE_REDIS_PREFIX=`claude_mem_${s}`,r.CLAUDE_MEM_SERVER_URL=`http://127.0.0.1:${o}`,r.CLAUDE_MEM_SERVER_BETA_URL=`http://127.0.0.1:${o}`,r}static get(e){let r=process.env[e]??this.DEFAULTS[e];return e==="CLAUDE_MEM_WORKER_HOST"?this.normalizeWorkerHost(r):e==="CLAUDE_MEM_DATA_DIR"?Q(r):r}static normalizeWorkerHost(e){return e==="localhost"?"127.0.0.1":e}static finalizeSettings(e,r,n=console.warn){let s=r?this.applyEnvOverrides(e,n):e;s.CLAUDE_MEM_WORKER_HOST=this.normalizeWorkerHost(s.CLAUDE_MEM_WORKER_HOST);let o=s.CLAUDE_MEM_DATA_DIR?.trim();return o&&s.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH===this.DEFAULTS.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH&&(s.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH=(0,ne.join)(Q(o),"transcript-watch.json")),s}static getInt(e){let r=this.get(e);return parseInt(r,10)}static environmentOverride(e,r=console.warn){if(process.env[e]!==void 0)return process.env[e];if(e==="CLAUDE_MEM_EMBEDDING_PROCESS_NICE")return process.env.CLAUDE_MEM_CHROMA_PROCESS_NICE;if(e==="CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO")return process.env.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO;if(e==="CLAUDE_MEM_EMBEDDING_MAX_THREADS"){let s=process.env.CLAUDE_MEM_CHROMA_MAX_THREADS?.trim();return s&&s!=="0"?s:void 0}if(e!=="CLAUDE_MEM_SEARCH_BY_MEANING")return;if(process.env.CLAUDE_MEM_DISABLE_VECTOR_SEARCH?.trim().toLowerCase()==="true")return"false";if(process.env.CLAUDE_MEM_CHROMA_MODE?.trim().toLowerCase()==="remote")return Bs("env",r),"false";let n=process.env.CLAUDE_MEM_CHROMA_ENABLED;return n==="true"||n==="false"?n:void 0}static resetRemoteChromaWarningsForTest(){dn.clear()}static applyEnvOverrides(e,r=console.warn){let n={...e};for(let s of Object.keys(this.DEFAULTS)){let o=this.environmentOverride(s,r);o!==void 0&&(n[s]=o)}return n}static loadFromFile(e,r=!0,n={}){let s=n.warn??console.warn,o=i=>this.finalizeSettings(i,r,s);try{let i=this.defaultsForSettingsPath(e);if(!(0,re.existsSync)(e)){if(!n.readOnly)try{let m={...i};delete m.CLAUDE_MEM_SEARCH_BY_MEANING,te(e,m,{mode:384});for(let x of Ws)_e(e,x.markerTag);_e(e,Ze),_e(e,Ct),s("[SETTINGS] Created settings file with defaults:",e)}catch(m){s("[SETTINGS] Failed to create settings file, using in-memory defaults:",e,m instanceof Error?m.message:String(m))}return o(i)}let c=(0,re.readFileSync)(e,"utf-8"),a=Qr(c),d=$e(a),u=d!==a,_=As(a),E=u&&Object.keys(_).some(m=>m!=="env");if(u&&!E&&!n.readOnly)try{te(e,d,{mode:384}),s("[SETTINGS] Migrated settings file from nested to flat schema:",e)}catch(m){s("[SETTINGS] Failed to auto-migrate settings file:",e,m instanceof Error?m.message:String(m))}if(d.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES===Xc&&(d={...d,CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES:this.DEFAULTS.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES},!n.readOnly))try{te(e,E?{..._,env:d}:d,{mode:384}),s("[SETTINGS] Migrated Telegram trigger types off the legacy default:",e)}catch(m){s("[SETTINGS] Failed to migrate Telegram trigger types:",e,m instanceof Error?m.message:String(m))}let l=Zc(d,e);if(l!==null){let m=String(d.CLAUDE_MEM_MODEL).trim();if(d={...d,CLAUDE_MEM_MODEL:l},!n.readOnly)try{te(e,E?{..._,env:d}:d,{mode:384}),s(`[SETTINGS] Migrated Claude model off the pinned ${m} to ${l}:`,e)}catch(x){s("[SETTINGS] Failed to migrate the pinned Claude model:",e,x instanceof Error?x.message:String(x))}}if(ed(d)){let m=String(d.CLAUDE_MEM_OPENROUTER_MODEL).trim();if(d={...d,CLAUDE_MEM_OPENROUTER_MODEL:this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL},!n.readOnly)try{te(e,E?{..._,env:d}:d,{mode:384}),s(`[SETTINGS] Migrated OpenRouter model off the retired default ${m} to ${this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL}:`,e)}catch(x){s("[SETTINGS] Failed to migrate the retired OpenRouter model:",e,x instanceof Error?x.message:String(x))}}let p=td(d.CLAUDE_MEM_CLOUD_SYNC_HUB_URL);if(p!==null&&(d={...d,CLAUDE_MEM_CLOUD_SYNC_HUB_URL:p},!n.readOnly))try{te(e,E?{..._,env:d}:d,{mode:384}),s("[SETTINGS] Migrated cloud sync hub URL to",p,"from a retired hub host:",e)}catch(m){s("[SETTINGS] Failed to migrate cloud sync hub URL:",e,m instanceof Error?m.message:String(m))}for(let m of Ws){if((0,re.existsSync)(Dt(e,m.markerTag)))continue;if(d[m.key]!==m.legacy){n.readOnly||_e(e,m.markerTag);continue}if(n.readOnly&&m.applyOnlyWhenSaved)continue;let x=d;if(d={...d,[m.key]:this.DEFAULTS[m.key]},!n.readOnly)try{te(e,E?{..._,env:d}:d,{mode:384}),_e(e,m.markerTag),s(`[SETTINGS] Migrated ${m.key} off the old ${m.legacy}${m.unit} default to ${this.DEFAULTS[m.key]}${m.unit}:`,e)}catch(F){m.applyOnlyWhenSaved&&(d=x);let I=`${m.key}\0${e}`;mr.has(I)||(mr.add(I),s(m.applyOnlyWhenSaved?`[SETTINGS] Failed to migrate ${m.key}; keeping the saved ${m.legacy} (reported once per process):`:`[SETTINGS] Failed to migrate ${m.key}; using the new default in memory (reported once per process):`,e,F instanceof Error?F.message:String(F)))}}let h=yt(d.CLAUDE_MEM_DISABLE_VECTOR_SEARCH),N=yt(d.CLAUDE_MEM_CHROMA_MODE),b=typeof h=="string"&&h.trim().toLowerCase()==="true",L=typeof N=="string"&&N.trim().toLowerCase()==="remote",g=yt(d.CLAUDE_MEM_CHROMA_ENABLED)==="false",S=d.CLAUDE_MEM_SEARCH_BY_MEANING!==void 0;!S&&L&&Bs(e,s),d.CLAUDE_MEM_EMBEDDING_PROCESS_NICE===void 0&&d.CLAUDE_MEM_CHROMA_PROCESS_NICE!==void 0&&(d={...d,CLAUDE_MEM_EMBEDDING_PROCESS_NICE:d.CLAUDE_MEM_CHROMA_PROCESS_NICE}),d.CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO===void 0&&d.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO!==void 0&&(d={...d,CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO:d.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO});let R=yt(d.CLAUDE_MEM_CHROMA_MAX_THREADS),D=typeof R=="number"&&Number.isFinite(R)?String(R):typeof R=="string"?R.trim():"";if(d.CLAUDE_MEM_EMBEDDING_MAX_THREADS===void 0&&D&&D!=="0"&&(d={...d,CLAUDE_MEM_EMBEDDING_MAX_THREADS:D}),!S&&(b||L)){if(d={...d,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!n.readOnly&&!(0,re.existsSync)(Dt(e,Ze)))try{te(e,E?{..._,env:d}:d,{mode:384}),_e(e,Ze)}catch(m){s("[SETTINGS] Failed to save the keyword-only search setting:",e,m instanceof Error?m.message:String(m))}}else if(!(0,re.existsSync)(Dt(e,Ze)))if(!S&&g){if(d={...d,CLAUDE_MEM_SEARCH_BY_MEANING:"false"},!n.readOnly)try{te(e,E?{..._,env:d}:d,{mode:384}),_e(e,Ze)}catch(m){s("[SETTINGS] Failed to save the keyword-only search setting:",e,m instanceof Error?m.message:String(m))}}else n.readOnly||_e(e,Ze);if(!(0,re.existsSync)(Dt(e,Ct))){let m=d.CLAUDE_MEM_SEARCH_MAX_DISTANCE;if(typeof m=="number"||typeof m=="string"&&m.trim()!==""){if(d={...d,CLAUDE_MEM_SEARCH_MAX_DISTANCE:i.CLAUDE_MEM_SEARCH_MAX_DISTANCE},!n.readOnly)try{te(e,E?{..._,env:d}:d,{mode:384}),_e(e,Ct),s("[SETTINGS] Reset the Chroma CLAUDE_MEM_SEARCH_MAX_DISTANCE cutoff. Set it again using cosine distance:",e)}catch(F){let I=`${Ct}\0${e}`;mr.has(I)||(mr.add(I),s("[SETTINGS] Could not save the cosine-distance migration. The old Chroma cutoff is disabled in memory:",e,F instanceof Error?F.message:String(F)))}}else n.readOnly||_e(e,Ct)}let T={...i};for(let m of Object.keys(i))d[m]!==void 0&&(T[m]=yt(d[m]));return o(T)}catch(i){s("[SETTINGS] Failed to load settings, using defaults:",e,i instanceof Error?i.message:String(i));let c=this.defaultsForSettingsPath(e);return o(c)}}};var kt=String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`,Ie=`(?=${kt}{8})${kt}*[A-Za-z]${kt}*`,ae=String.raw`(?:\\{0,3}["'])?`,V=String.raw`\s{0,8}`;function un(t){return new RegExp(`${t}${Ie}`,"gi")}function Gs(t){let e=t.replace(/\\.|[a-z]/g,r=>r.length===1?`[${r}${r.toUpperCase()}]`:r);return String.raw`(?:^|\/\/|@|[^\w.\/@%-])${e}`}function gr(t){return`(?<=${t}${ae}${V}[=:]${V}${ae})`}var fr=String.raw`(?:token|secret|api_key)`,Tr=String.raw`\\{0,3}["']`,_n=String.raw`(?<!\\)"`,rd=String.raw`(?:^|[\s?&]|\\[nrt]|${_n})`,nd=String.raw`(?:^|\n|\\n|${_n})[ \t]{0,8}(?:-[ \t]{1,8})?`,sd=String.raw`(?:${Tr})?[ \t]{0,8}(?:$|\r?\n|\\{1,3}[rn]|#|${_n})`,od=new RegExp([`${gr(String.raw`\b\w*_${fr}`)}${Ie}`,`(?<=${Tr}${fr}${Tr}${V}:${V}${Tr})${Ie}`,`(?<=${rd}${fr}=${ae})${Ie}(?!\\(|${kt})`,String.raw`(?<=--(?:[a-z0-9]+[-_])*(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${ae})${Ie}`,`(?<=${nd}${fr}:[ \\t]{1,8}${ae})${Ie}(?=${sd})`].join("|"),"gi"),id=String.raw`(?:(?<=\\[nrt])|\b)`;function ad(t){let e=t.regex.source.replace(/(^|\||\(\?:)\\b/g,`$1${id}`);return{...t,regex:new RegExp(e,t.regex.flags)}}var cd=String.raw`[^\\\n\r"'\`<]`,dd=/cookie/i,ud=/aws_secret_access_key|secretaccesskey/i,_d=/aws_session_token|sessiontoken/i,ld=/gh[oprsu]_|github_pat_/,Ed=/hooks\.slack\.com/i,pd=/discord(?:app)?\.com/i,md=/passw|_pwd/i,fd=/token|secret|api[_-]key/i,Xs=/authorization/i,Td=/bearer/i,gd=/basic/i,Js={cookie_header:t=>dd.test(t),url_credentials:t=>t.includes("://")&&t.includes("@"),aws_access_key:t=>t.includes("AKIA")||t.includes("ASIA"),aws_secret_key:t=>ud.test(t),aws_session_token:t=>_d.test(t),github_pat:t=>t.includes("_")&&ld.test(t),openai_key:t=>t.includes("sk-"),anthropic_key:t=>t.includes("sk-ant-"),slack_token:t=>t.includes("xox")||t.includes("xapp-"),jwt:t=>t.includes("eyJ"),private_key_pem:t=>t.includes("PRIVATE KEY"),stripe_key:t=>t.includes("_live_")||t.includes("_test_")||t.includes("whsec_"),google_api_key:t=>t.includes("AIza"),google_oauth_token:t=>t.includes("ya29."),gitlab_token:t=>t.includes("glpat-")||t.includes("gldt-")||t.includes("glrt-"),huggingface_token:t=>t.includes("hf_"),npm_token:t=>t.includes("npm_"),docker_pat:t=>t.includes("dckr_pat_"),linear_key:t=>t.includes("lin_api_"),notion_token:t=>t.includes("ntn_")||t.includes("secret_"),sendgrid_key:t=>t.includes("SG."),digitalocean_token:t=>t.includes("_v1_"),shopify_token:t=>t.includes("shp")&&t.includes("_"),pypi_token:t=>t.includes("pypi-AgE"),databricks_token:t=>t.includes("dapi"),vault_token:t=>t.includes("hvs.")||t.includes("hvb."),nvidia_nim_key:t=>t.includes("nvapi-"),runcrate_key:t=>t.includes("rc_live_"),groq_key:t=>t.includes("gsk_"),xai_key:t=>t.includes("xai-"),perplexity_key:t=>t.includes("pplx-"),supabase_token:t=>t.includes("sbp_"),sentry_token:t=>t.includes("sntry"),grafana_token:t=>t.includes("glsa_")||t.includes("glc_"),postman_key:t=>t.includes("PMAK-"),pulumi_token:t=>t.includes("pul-"),doppler_token:t=>t.includes("dp.pt."),heroku_key:t=>t.includes("HRKU-AA"),atlassian_token:t=>t.includes("ATATT3"),slack_webhook:t=>Ed.test(t),discord_webhook:t=>pd.test(t),claude_mem_key:t=>t.includes("cmem_")||t.includes("cm_pro_"),generic_password:t=>md.test(t),generic_token:t=>fd.test(t),bearer_token:t=>Xs.test(t)&&Td.test(t),basic_auth:t=>Xs.test(t)&&gd.test(t)},Sd=[{name:"cookie_header",regex:new RegExp(`(?<=(?:\\b(?:set-)?cookie)${ae}${V}[=:]${V}(?:\\[${V})?${ae})(?![ \\t])${cd}{4,}`,"gi")},{name:"url_credentials",regex:/(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'"<>]*:)(?![${<])[^\s\/@'"<>]+(?=@)/gi},{name:"aws_access_key",regex:/(?:AKIA|ASIA)[0-9A-Z]{16}/g},{name:"aws_secret_key",regex:new RegExp(`${gr(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}`,"gi")},{name:"aws_session_token",regex:new RegExp(`${gr(String.raw`\b(?:aws_session_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}`,"gi")},{name:"github_pat",regex:/\bgh[oprsu]_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{82}\b/g},{name:"openai_key",regex:/\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"anthropic_key",regex:/\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g},{name:"slack_token",regex:/\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)/g},{name:"jwt",regex:/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g},{name:"private_key_pem",regex:/-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g},{name:"stripe_key",regex:/\b(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}|whsec_[A-Za-z0-9]{32,})\b/g},{name:"google_api_key",regex:/\bAIza[0-9A-Za-z_-]{35}(?!\w)/g},{name:"google_oauth_token",regex:/\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?!\w)/g},{name:"gitlab_token",regex:/\bgl(?:pat|dt|rt)-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*(?!\w)/g},{name:"huggingface_token",regex:/\bhf_[A-Za-z0-9]{30,}\b/g},{name:"npm_token",regex:/\bnpm_[A-Za-z0-9]{36}\b/g},{name:"docker_pat",regex:/\bdckr_pat_[A-Za-z0-9_-]{27,}(?!\w)/g},{name:"linear_key",regex:/\blin_api_[A-Za-z0-9]{40}(?!\w)/g},{name:"notion_token",regex:/\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g},{name:"sendgrid_key",regex:/\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g},{name:"digitalocean_token",regex:/\bdo[opr]_v1_[a-f0-9]{64}\b/g},{name:"shopify_token",regex:/\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/g},{name:"pypi_token",regex:/\bpypi-AgE[A-Za-z0-9_-]{50,}(?!\w)/g},{name:"databricks_token",regex:/\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g},{name:"vault_token",regex:/\b(?:hvs\.[\w-]{90,120}|hvb\.[\w-]{138,300})(?![\w-])/g},{name:"nvidia_nim_key",regex:/\bnvapi-[A-Za-z0-9_-]{32,}(?!\w)/g},{name:"runcrate_key",regex:/\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g},{name:"groq_key",regex:/\bgsk_[A-Za-z0-9]{52}(?!\w)/g},{name:"xai_key",regex:/\bxai-[A-Za-z0-9_]{80}(?!\w)/g},{name:"perplexity_key",regex:/\bpplx-[A-Za-z0-9]{48}(?!\w)/g},{name:"supabase_token",regex:/\bsbp_[a-f0-9]{40}(?!\w)/g},{name:"sentry_token",regex:/\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+\/]{20,}={0,2}_[A-Za-z0-9+\/]{43}(?![\w+\/]))/g},{name:"grafana_token",regex:/\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+\/]{32,400}={0,2}(?![\w+\/=]))/g},{name:"postman_key",regex:/\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g},{name:"pulumi_token",regex:/\bpul-[a-f0-9]{40}(?!\w)/g},{name:"doppler_token",regex:/\bdp\.pt\.[A-Za-z0-9]{43}(?!\w)/g},{name:"heroku_key",regex:/\bHRKU-AA[0-9A-Za-z_-]{58}(?![\w-])/g},{name:"atlassian_token",regex:/\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g},{name:"slack_webhook",regex:new RegExp(String.raw`(?<=${Gs(String.raw`hooks\.slack\.com`)}\/(?:services|workflows|triggers)\/T[A-Z0-9]+\/[A-Z0-9]+\/(?:[0-9]+\/)?)[A-Za-z0-9]{20,}(?!\w)`,"g")},{name:"discord_webhook",regex:new RegExp(String.raw`(?<=${Gs(String.raw`(?:(?:ptb|canary)\.)?discord(?:app)?\.com`)}\/api\/(?:v\d+\/)?webhooks\/[0-9]{17,20}\/)[A-Za-z0-9_-]{60,}(?![\w-])`,"g")},{name:"claude_mem_key",regex:/\bcmem_[A-Za-z0-9_-]{32,}|\bcm_pro_[A-Za-z0-9_-]{8,}/g}].map(ad),hd=[{name:"generic_password",regex:un(gr(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`))},{name:"generic_token",regex:od},{name:"bearer_token",regex:un(`(?<=\\bAuthorization${ae}${V}:${V}${ae}Bearer${V})`)},{name:"basic_auth",regex:un(`(?<=\\bAuthorization${ae}${V}:${V}${ae}Basic${V})`)}],Rd=Sd.map(t=>({...t,prefilter:Js[t.name]})),Ad=hd.map(t=>({...t,prefilter:Js[t.name]})),Nd=1024*1024,Od="<redacted type='oversize'/>",qs=new Map,Ks=new Set;function zs(t,e){Ks.has(t)||(Ks.add(t),e())}function Id(t,e){let r=qs.get(e);if(r!==void 0)return r;let n=null;try{n=new RegExp(e,"g")}catch(s){zs(`invalid\0${e}`,()=>f.warn("REDACT",`custom pattern "${t}" is not a valid regex, so nothing is being redacted for it`,{name:t},s instanceof Error?s:new Error(String(s))))}return qs.set(e,n),n}function be(t,e){if(!e.enabled||t.length===0)return{redacted:t,counts:{},oversize:!1};if(t.length>Nd)return f.warn("REDACT","field exceeds the 1M-char redaction cap; replaced by an oversize marker",void 0,{inputLength:t.length}),{redacted:Od,counts:{oversize:1},oversize:!0};let r=e.disabledBuiltinPatterns&&e.disabledBuiltinPatterns.length>0?new Set(e.disabledBuiltinPatterns):null,n={},s=t,o=i=>{for(let c=0;c<i.length;c++){let a=i[c];r?.has(a.name)||a.prefilter&&!a.prefilter(s)||(a.regex.lastIndex=0,s=s.replace(a.regex,()=>(n[a.name]=(n[a.name]??0)+1,`<redacted type='${a.name}'/>`)))}};if(e.customPatterns&&e.customPatterns.length>0)for(let i of e.customPatterns){if(!i.name||i.name.length===0){zs(`nameless\0${i.regex}`,()=>f.warn("REDACT","custom pattern has no name, so nothing is being redacted for it",void 0,{pattern:i}));continue}let c=Id(i.name,i.regex);!c||r?.has(i.name)||(c.lastIndex=0,s=s.replace(c,()=>(n[i.name]=(n[i.name]??0)+1,`<redacted type='${i.name}'/>`)))}return o(Rd),e.genericEnabled&&o(Ad),e.logMatches&&Object.keys(n).length>0&&f.debug("REDACT","patterns matched",void 0,{counts:n}),{redacted:s,counts:n,oversize:!1}}function bd(t){let e=t;if(typeof t=="string"){if(t.trim()==="")return[];try{e=JSON.parse(t)}catch(r){return f.warn("REDACT","failed to parse CLAUDE_MEM_REDACT_CUSTOM_PATTERNS as JSON",void 0,r instanceof Error?r:new Error(String(r))),[]}}return Array.isArray(e)?e.filter(r=>r&&typeof r.name=="string"&&typeof r.regex=="string"):(f.warn("REDACT","CLAUDE_MEM_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring"),[])}function Ld(t){return{enabled:t.CLAUDE_MEM_REDACT_ENABLED==="true",disabledBuiltinPatterns:(t.CLAUDE_MEM_REDACT_DISABLED_BUILTINS??"").split(",").map(e=>e.trim()).filter(Boolean),customPatterns:bd(t.CLAUDE_MEM_REDACT_CUSTOM_PATTERNS??"[]"),logMatches:t.CLAUDE_MEM_REDACT_LOG_MATCHES==="true",genericEnabled:t.CLAUDE_MEM_REDACT_GENERIC_ENABLED==="true"}}var Mt=null,Vs=0,yd=5e3,wt=null,Ys=!1,Cd={enabled:!0,disabledBuiltinPatterns:[],customPatterns:[],logMatches:!1},Dd=/"CLAUDE_MEM_REDACT_ENABLED"\s*:\s*"true"/;function vd(t){if(!(0,Sr.existsSync)(t))return null;try{return(0,Sr.readFileSync)(t,"utf-8")}catch{return""}}function Md(t){if(t===null)return!1;try{let e=JSON.parse(Ot(t));return e===null||typeof e!="object"||Array.isArray(e)}catch{return!0}}function wd(t,e,r){return process.env.CLAUDE_MEM_REDACT_ENABLED==="false"||!(wt?.enabled===!0||Dd.test(e))?r:(Ys||(Ys=!0,f.warn("REDACT","settings.json could not be read; secret redaction stays on until it is repaired",{settingsPath:t,using:wt?.enabled?"the last configuration that loaded":"the built-in patterns"})),wt?.enabled?wt:Cd)}function Le(t=bt){let e=Date.now();if(Mt&&e-Vs<yd)return Mt;let r=We.loadFromFile(t),n=Ld(r),s=n.enabled?null:vd(t);return Md(s)?Mt=wd(t,s,n):(Mt=n,wt=n),Vs=e,Mt}var kd=/(?:password|passwd)$|\w_pwd$/i,Ud=/(?:^|_)(?:secret|token|api_key)$/i,xd=new RegExp(`^${kt}{8,}$`);function Fd(t,e,r){if(!r.genericEnabled)return null;let n=kd.test(t)?"generic_password":Ud.test(t)?"generic_token":null;return!n||r.disabledBuiltinPatterns?.includes(n)||!xd.test(e)||!/[A-Za-z]/.test(e)?null:`<redacted type='${n}'/>`}var Qs=/^(?:proxy-)?authorization$/i,Pd=new RegExp(`^(${V}Bearer${V})${Ie}`,"i");function $d(t,e,r){if(!r.genericEnabled||r.disabledBuiltinPatterns?.includes("bearer_token")||!Qs.test(t))return null;let n=Pd.exec(e);return n?`${n[1]}<redacted type='bearer_token'/>${e.slice(n[0].length)}`:null}var Hd=new RegExp(`^(${V}Basic${V})${Ie}`,"i");function Wd(t,e,r){if(!r.genericEnabled||r.disabledBuiltinPatterns?.includes("basic_auth")||!Qs.test(t))return null;let n=Hd.exec(e);return n?`${n[1]}<redacted type='basic_auth'/>${e.slice(n[0].length)}`:null}var Bd=/^(?:aws_session_token|SessionToken)$/i,jd=/^[A-Za-z0-9/+=]{100,}$/;function Gd(t,e,r){return r.disabledBuiltinPatterns?.includes("aws_session_token")||!Bd.test(t)||!jd.test(e)?null:"<redacted type='aws_session_token'/>"}var Xd=/^(?:aws_secret_access_key|SecretAccessKey)$/i,qd=/^[A-Za-z0-9/+=]{40}$/;function Kd(t,e,r){return r.disabledBuiltinPatterns?.includes("aws_secret_key")||!Xd.test(t)||!qd.test(e)?null:"<redacted type='aws_secret_key'/>"}var Zs=/^(?:set-)?cookie$/i;function Vd(t,e,r){return r.disabledBuiltinPatterns?.includes("cookie_header")||!Zs.test(t)||e.trim().length<4?null:"<redacted type='cookie_header'/>"}function Be(t,e=Le()){if(!e.enabled)return t;let r=(n,s)=>{if(typeof n=="string"){let o=s===void 0?null:Vd(s,n,e);if(o)return o;let i=be(n,e);return s===void 0||Object.keys(i.counts).length>0?i.redacted:Gd(s,n,e)??Kd(s,n,e)??$d(s,n,e)??Wd(s,n,e)??Fd(s,n,e)??i.redacted}return Array.isArray(n)?n.map(o=>r(o,s!==void 0&&Zs.test(s)?s:void 0)):n!==null&&typeof n=="object"?Object.fromEntries(Object.entries(n).map(([o,i])=>[o,r(i,o)])):n};return r(t)}var Yd=1024*1024,ln="<redacted type='diagnostic_budget'/>";function eo(t,e=Le()){if(!e.enabled)return t;let r=5e4,n=(o,i=[])=>{if(!i.length)return be(o,e).redacted;for(let c of i){let a=Be({[c]:o},e)[c];if(a!==o)return a}return o},s=(o,i,c=[])=>{if(i>32||--r<0)return ln;if(typeof o=="string"){if(o.length>Yd)return be(o,e).redacted;try{let a=JSON.parse(o);if(a!==null&&(typeof a=="object"||typeof a=="string")){let d=s(a,i+1,c),u=JSON.stringify(d);if(u!==JSON.stringify(a))return u}}catch{}return n(o,c)}if(Array.isArray(o))return o.length>r?ln:o.map(a=>s(a,i+1,c));if(o&&typeof o=="object"){let a=Object.entries(o);return a.length>r?ln:Object.fromEntries(a.map(([d,u])=>[n(d,c),s(u,i+1,[d,...c])]))}return o};return s(t,0)}var EE=Object.freeze({maxImagesPerEvent:4,maxSourceBytes:3145728,maxCanonicalBytes:3145728,maxEncodedCanonicalBytes:1048576,maxPixels:24e6,maxDimension:8192,conversionTimeoutSeconds:5,maxConcurrentConversions:1,maxDerivativeBytes:262144,maxDerivativeDimension:1536,maxInlineEncodedBytes:4194304,maxObservationRefs:32,maxLabelChars:64,maxManifestBytes:8192,maxProvenanceBytes:8192,maxSourceLocatorChars:4096,maxGatewayImageBytes:1048576,maxUploadBodyBytes:3211264,ownerQuotaBytes:26843545600});var ro=4096;var Jd=new Set(["set_title","set_prompt_session","remap_project"]),zd=/^(?:0|[1-9][0-9]*)$/,no=18446744073709551615n;function j(t){let e=eo(t);throw f.debug("CLOUD_SYNC","Rejected invalid canonical content",{reason:e}),new Error(`canonical content: ${e}`)}function C(t){return JSON.stringify(En(t,new Set))}function En(t,e){if(t===null||typeof t=="string"||typeof t=="boolean")return t;if(typeof t=="number")return Number.isFinite(t)||j("numbers must be finite"),!Number.isSafeInteger(t)&&Number.isInteger(t)&&j("integers must be safe; use decimal strings for uint64 values"),Object.is(t,-0)?0:t;typeof t!="object"&&j(`unsupported JSON value ${typeof t}`),e.has(t)&&j("cycles are not allowed"),e.add(t);try{if(Array.isArray(t))return t.map(o=>En(o,e));let r=Object.getPrototypeOf(t);r!==Object.prototype&&r!==null&&j("objects must be plain objects");let n=t,s={};for(let o of Object.keys(n).sort()){let i=n[o];i===void 0&&j(`undefined is not allowed at ${o}`),s[o]=En(i,e)}return s}finally{e.delete(t)}}function Z(t){return(0,pn.createHash)("sha256").update(t,"utf8").digest("base64url")}function le(t,e={}){return typeof t!="string"||!zd.test(t)?j("decimal values must be unsigned base-10 strings without leading zeroes"):(BigInt(t)>no&&j("decimal value exceeds uint64"),e.positive&&t==="0"&&j("decimal value must be positive"),t)}function xt(t,e){return le(t),le(e),t.length!==e.length?t.length<e.length?-1:1:t===e?0:t<e?-1:1}function et(t){let e=le(t);return BigInt(e)===no&&j("uint64 sequence overflow"),(BigInt(e)+1n).toString(10)}function Qd(t){(t===null||typeof t!="object"||Array.isArray(t))&&j("mutation must be an object");let e=t;if((typeof e.op!="string"||!Jd.has(e.op))&&j("unsupported mutation op"),e.op==="set_title"){let o=Ut(e,["fields","op","target"],"set_title"),i=hr(o.target,["content_session_id","memory_session_id","platform_source"],"set_title.target");i.memory_session_id===void 0&&i.content_session_id===void 0&&j("set_title target requires a session identifier");for(let a of["memory_session_id","content_session_id","platform_source"])i[a]!==void 0&&ye(i[a],a);let c=Ut(o.fields,["custom_title"],"set_title.fields");ye(c.custom_title,"custom_title");return}if(e.op==="set_prompt_session"){let o=Ut(e,["fields","op","target"],"set_prompt_session"),i=Ut(o.target,["origin_device_id","origin_local_id"],"set_prompt_session.target");Zd(i.origin_device_id),le(i.origin_local_id);let c=hr(o.fields,["content_session_id","memory_session_id","platform_source","project"],"set_prompt_session.fields");ye(c.memory_session_id,"memory_session_id");for(let a of["content_session_id","platform_source","project"])c[a]!==void 0&&ye(c[a],a);return}let r=Ut(e,["fields","op","where"],"remap_project"),n=hr(r.where,["memory_session_id","merged_into_project_is_null","project"],"remap_project.where");n.project!==void 0&&ye(n.project,"project"),n.memory_session_id!==void 0&&ye(n.memory_session_id,"memory_session_id"),n.merged_into_project_is_null!==void 0&&n.merged_into_project_is_null!==!0&&j("merged_into_project_is_null may only be true"),Object.keys(n).length===0&&j("remap_project where is empty");let s=hr(r.fields,["merged_into_project","project"],"remap_project.fields");s.project!==void 0&&ye(s.project,"project"),s.merged_into_project!==void 0&&ye(s.merged_into_project,"merged_into_project"),Object.keys(s).length===0&&j("remap_project fields are empty")}function mn(t){Qd(t)}function Zd(t){return typeof t!="string"||t.length===0||Buffer.byteLength(t,"utf8")>128?j(`origin_device_id must be a non-empty string of at most ${128} UTF-8 bytes`):t}function ye(t,e){return typeof t!="string"||t.length===0||t.trim().length===0||Buffer.byteLength(t,"utf8")>ro?j(`${e} must be a non-blank string of at most ${ro} UTF-8 bytes`):t}function Ut(t,e,r){if(t===null||typeof t!="object"||Array.isArray(t))return j(`${r} must be an object`);let n=t,s=Object.keys(n).sort(),o=[...e].sort();return(s.length!==o.length||s.some((i,c)=>i!==o[c]))&&j(`${r} must contain exactly: ${o.join(", ")}`),n}function hr(t,e,r){if(t===null||typeof t!="object"||Array.isArray(t))return j(`${r} must be an object`);let n=t,s=new Set(e),o=Object.keys(n).find(i=>!s.has(i));return o&&j(`${r} contains unknown field ${o}`),n}var so=require("node:crypto"),Tn=t=>(0,so.createHash)("sha256").update(C(t)).digest("hex"),oo=(t,e)=>t+"_"+Tn([t,e]).slice(0,32),io=(t,e,r)=>oo(t,e)+Tn(r).slice(0,32),ao=(t,e,r)=>io("entry",t,[e,r]),Ar=(t,e,r,n)=>io("asset",t,[e,r,n]);var co=(t,e)=>"seen_"+Tn([t,e]),Nr=(t,e,r)=>e.startsWith(oo(t,r)),Ft="__my_work_v1:";var je=48e3,Rr=48e3,gn=128e3,se=512,Pt=32,$t=t=>typeof t=="string"&&/^__my_work_v\d+:/.test(t),Ht=t=>`(COALESCE(${t}, '') GLOB '__my_work_v[0-9]*:*'
  AND substr(${t}, 12, instr(substr(${t}, 12), ':') - 1) NOT GLOB '*[^0-9]*')`,ce=(t,e)=>C([t,e]),De=(t,e,r,n=!1)=>Z(C({kind:t,key:e,value:n?null:r,deleted:n})),eu=new Set(["copy","story"]),Or=t=>eu.has(t),P=t=>{throw new TypeError(`Shared My Work: ${t}`)},Wt=(t,e,r)=>((typeof t!="string"||!t.trim()||t.length>e||t.includes("\0"))&&P(`invalid ${r}`),t);function Bt(t){return Wt(t,128,"writer"),Buffer.byteLength(t,"utf8")>128&&P("writer exceeds canonical byte limit"),t}function nt(t,e){return(typeof t!="string"||!/^[a-z][a-z0-9_-]{0,47}$/.test(t))&&P("invalid kind"),Wt(e,1024,"key"),ce(t,e)}var Ce=t=>((typeof t!="string"||!/^[A-Za-z0-9_-]{43}$/.test(t))&&P("invalid hash"),t),rt=t=>Buffer.byteLength(t,"utf8"),fn=Symbol("verified-redaction-reference"),uo=Symbol("verified-review-card"),_o=(t,e)=>t?.[uo]===e,tt=(t,e)=>{(!t||typeof t!="object"||Array.isArray(t)||Object.keys(t).length!==e.length||e.some(r=>!Object.hasOwn(t,r)))&&P("invalid fields")};function lo({batchId:t,writer:e,kind:r,key:n,revision:s,base:o=null,value:i,deleted:c=!1}){Bt(e),Wt(t,100,"batch"),nt(r,n),le(s,{positive:!0}),o!==null&&Ce(o),typeof c!="boolean"&&P("invalid deletion flag"),r==="feed-seen"&&(c||i?.seenRevision!==s)&&P("invalid seen revision");let a=C(c?null:i);return rt(a)>je&&P("value exceeds byte limit"),{version:1,record:"entry",batch:t,writer:e,kind:r,key:n,revision:s,base:o,deleted:c,payload:a,hash:De(r,n,c?null:i,c)}}var Ir=t=>{if(t[fn])return t[fn];let e=Object.fromEntries(["version","record","batch","writer","kind","key","revision","base","deleted","payload","hash"].map(r=>[r,t[r]]));return{kind:t.kind,key:t.key,revision:t.revision,hash:t.hash,entryHash:Z(C(e))}};function Eo(t,{batchId:e,writer:r}){Bt(r),Wt(e,100,"batch"),(!Array.isArray(t)||!t.length||t.length>se)&&P("invalid batch size");let n=new Set,s=[[]],o=2;for(let d of t){(d.batch!==e||d.writer!==r)&&P("entry belongs to another batch");let u=nt(d.kind,d.key);n.has(u)&&P("duplicate logical object in batch"),n.add(u);let _=Ir(d),E=rt(C(_));E+2>Rr&&P("manifest reference exceeds byte limit");let l=s.at(-1);l.length&&o+1+E>Rr&&(l=[],s.push(l),o=2),o+=(l.length?1:0)+E,l.push(_)}s.length>Pt&&P("too many manifest parts");let i=s.map((d,u)=>{let _=C(d);return{version:1,record:"manifest",batch:e,writer:r,part:u,payload:_,hash:Z(_)}}),c=C(i.map(d=>d.hash)),a={version:1,record:"commit",batch:e,writer:r,count:t.length,payload:c,hash:Z(c)};return[...t.map(d=>({listName:`${Ft}entry`,fields:d})),...i.map(d=>({listName:`${Ft}manifest`,fields:d})),{listName:`${Ft}commit`,fields:a}]}function br(t,e,{redactionReceipt:r=null}={}){if(!$t(t.list_name))return null;if(!t.list_name.startsWith(Ft))return{unsupported:!0};typeof t.fields=="string"&&rt(t.fields)>gn&&P("row exceeds byte limit");let n=typeof t.fields=="string"?JSON.parse(t.fields):t.fields;if(!n||n.version!==1)return{unsupported:!0};let s=t.origin_device_id??e;if(Bt(s),n.writer!==s&&P("writer does not match origin"),Wt(n.batch,100,"batch"),Ce(n.hash),t.list_name!==`${Ft}${n.record}`&&P("record/list mismatch"),n.record==="entry"){tt(n,["version","record","batch","writer","kind","key","revision","base","deleted","payload","hash"]),nt(n.kind,n.key),le(n.revision,{positive:!0}),n.base!==null&&Ce(n.base),(typeof n.deleted!="boolean"||typeof n.payload!="string"||rt(n.payload)>je)&&P("invalid entry payload");let o=JSON.parse(n.payload);n.kind==="feed-seen"&&(n.deleted||o?.seenRevision!==n.revision)&&P("invalid seen revision"),(C(o)!==n.payload||n.deleted&&o!==null)&&P("entry hash mismatch");let i={...n,value:o};if(De(n.kind,n.key,o,n.deleted)!==n.hash){let c=r;(!c||String(t.id)!==String(c.row_id)||t.origin_device_id!==c.origin_device_id||String(t.origin_local_id)!==c.origin_local_id||String(t.sync_rev)!==c.sync_rev||Z(C(n))!==c.stored_fields_hash)&&P("entry hash mismatch");let a=JSON.parse(c.original_ref_json),d=a?.domain==="stack-card-v1";d&&(tt(a,["domain","ref"]),(n.kind!=="stack-card"||n.deleted||!o||typeof o!="object"||Array.isArray(o))&&P("invalid card disclosure"));let u=d?a.ref:a;tt(u,["kind","key","revision","hash","entryHash"]),Ce(u.hash),Ce(u.entryHash),(u.kind!==n.kind||u.key!==n.key||u.revision!==n.revision||u.hash!==n.hash)&&P("redaction receipt does not match entry"),Object.defineProperty(i,fn,{value:u}),d&&Object.defineProperty(o,uo,{value:n.key})}return i}if(n.record==="manifest"){tt(n,["version","record","batch","writer","part","payload","hash"]),(!Number.isInteger(n.part)||n.part<0||n.part>=Pt||typeof n.payload!="string"||rt(n.payload)>Rr)&&P("invalid manifest");let o=JSON.parse(n.payload);(!Array.isArray(o)||!o.length||o.length>se||C(o)!==n.payload)&&P("invalid references");for(let i of o)tt(i,["kind","key","revision","hash","entryHash"]),nt(i.kind,i.key),le(i.revision,{positive:!0}),Ce(i.hash),Ce(i.entryHash);return Z(n.payload)!==n.hash&&P("manifest hash mismatch"),{...n,refs:o}}if(n.record==="commit"){tt(n,["version","record","batch","writer","count","payload","hash"]),(!Number.isInteger(n.count)||n.count<1||n.count>se||typeof n.payload!="string"||rt(n.payload)>Rr)&&P("invalid commit");let o=JSON.parse(n.payload);return(!Array.isArray(o)||!o.length||o.length>Pt||C(o)!==n.payload)&&P("invalid commit parts"),o.forEach(Ce),Z(n.payload)!==n.hash&&P("commit hash mismatch"),{...n,parts:o}}P("unknown record type")}var To=require("node:crypto"),M=require("zod");var Sn=["seen","skip","approve"];var po=t=>t==="seen"||t==="approve",LE=[...Sn,"undo","bookmark","follow-up","set-follow-up","seen-group","undo-group"],ve="stack-card",tu=[ve,"stack-part","stack-event","stack-group-part","stack-receipt"],ru=new Set(tu),Me=t=>ru.has(t),hn=12,jt=160*1024,mo=t=>t.normalize("NFKC").toLowerCase();var Ge=class extends Error{constructor(r,n){super(n);this.status=r}status},Xe=t=>(0,To.createHash)("sha256").update(t).digest("hex"),qt=t=>"weekly-"+Xe(t),go=/^weekly-[a-f0-9]{64}$/,Lr=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,yr=M.z.string().regex(/^[a-f0-9]{64}$/),Gt=M.z.string().regex(Lr,"Use a UUID for this review action."),ge=M.z.string().regex(go,"Choose a card from your stack."),Se=M.z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),So=Se.max(864e13),ot=t=>M.z.string().trim().min(1).max(t).refine(e=>!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(e),"Use readable text."),Rn=(t,e,r,n)=>ot(r).transform(s=>s.split(/\s+/u).join(" ")).refine(s=>s.split(" ").length>=t&&s.split(" ").length<=e,n+" needs "+t+"\u2013"+e+" words."),An=ot(64).transform(t=>t.split(/\s+/u).join(" ")),Cr=mo,we=t=>"focus-"+Xe(Cr(t)),ho=M.z.string().regex(/^focus-[a-f0-9]{64}$/),fo=M.z.string().trim().max(4096).refine(t=>{if(!t.startsWith("https://")||/[\s\x00-\x1f\x7f\\]/u.test(t))return!1;try{let e=new URL(t);return e.protocol==="https:"&&e.hostname.includes(".")&&!e.username&&!e.password}catch{return!1}},"Use an original HTTPS link."),Xt={key:ot(4096),focus:An,title:Rn(3,5,120,"Title"),what:Rn(10,15,360,"Description"),context:Rn(10,15,360,"Context"),source:fo.optional(),preview:fo.optional()},Nn=32e3,On=4,Ro=200,nu=["image/png","image/jpeg","image/webp"],su=M.z.string().max(4*Math.ceil(jt/3)+40);function Ao(t,e){if(!e||e.length>4*Math.ceil(jt/3)||e.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(e))return null;let r=Buffer.from(e,"base64");return r.length>jt||r.toString("base64")!==e?null:(t==="image/png"?r.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex")):t==="image/jpeg"?r.subarray(0,3).equals(Buffer.from("ffd8ff","hex")):r.toString("ascii",0,4)==="RIFF"&&r.toString("ascii",8,12)==="WEBP")?r:null}var ou=M.z.strictObject({...Xt,imageData:su.optional(),excerpt:ot(16e3).optional()}).refine(t=>!!(t.source||t.preview||t.imageData||t.excerpt),"Include the original source, preview or an excerpt."),vE=M.z.strictObject({cards:M.z.array(ou).min(1).max(hn)});var No=M.z.strictObject({...Xt,focus:An.or(st()),title:Xt.title.or(st()),what:Xt.what.or(st()),context:Xt.context.or(st()),focusId:ho.optional(),contentId:yr,createdAt:So,excerptParts:Se.max(On),imageParts:Se.max(Math.ceil(4*Math.ceil(jt/3)/Nn)),imageType:M.z.enum(nu).nullable(),imageHash:yr.nullable()}).refine(t=>t.imageType===null==(t.imageParts===0)&&t.imageHash===null==(t.imageParts===0)),iu=No.refine(t=>!!(t.source||t.preview||t.excerptParts||t.imageParts));function st(){return ot(je).refine(t=>/<redacted type='[^']+'\/>/u.test(t))}var au=[M.z.strictObject({action:M.z.enum(Sn),cardId:ge,expectedReviewId:Gt.nullable()}),M.z.strictObject({action:M.z.literal("undo"),cardId:ge,reviewId:Gt}),M.z.strictObject({action:M.z.literal("bookmark"),cardId:ge,saved:M.z.boolean(),revision:Se}),M.z.strictObject({action:M.z.literal("follow-up"),cardId:ge,body:ot(4e3)}),M.z.strictObject({action:M.z.literal("set-follow-up"),cardId:ge,followUpId:Gt,closed:M.z.boolean(),revision:Se}),M.z.strictObject({action:M.z.literal("seen-group"),focus:An.or(st()),cardId:ge.optional()}),M.z.strictObject({action:M.z.literal("undo-group"),groupId:Gt})],cu=M.z.discriminatedUnion("action",au);var du=cu.or(M.z.strictObject({action:M.z.literal("follow-up"),cardId:ge,body:st()})),uu=M.z.strictObject({input:du,fingerprint:yr,createdAt:So,order:Se.min(1),reviewerId:M.z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/).optional(),parts:Se.max(511),focusId:ho.optional()}).refine(t=>t.input.action==="approve"==!!t.reviewerId).refine(t=>t.parts===0&&t.focusId===void 0||t.input.action==="seen-group"),_u=M.z.array(M.z.strictObject({cardId:ge,previous:Gt.nullable()})).min(1).max(Ro),lu=M.z.strictObject({fingerprint:yr,added:Se,existing:Se,firstId:ge}),Oo=/^(weekly-[a-f0-9]{64}):[a-f0-9]{64}:(excerpt|image):([0-6])$/,Dr=t=>Oo.exec(t)?.[2]==="image",Eu=/^([0-9a-f-]{36}):(0|[1-9]\d{0,2})$/;function it(t,e,r,n=!1){switch(t){case"stack-card":{if(!go.test(e))return!1;if(n)return!0;let s=_o(r,e),o=(s?No:iu).safeParse(r);return o.success&&(qt(o.data.key)===e||s&&o.data.key===e)}case"stack-part":{let s=Oo.exec(e);return s?n?!0:typeof r=="string"&&!!r&&(s[2]==="image"?r.length<=Nn&&r.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(r):Number(s[3])<On&&Buffer.byteLength(JSON.stringify(r))<=je):!1}case"stack-event":return Lr.test(e)&&(n||uu.safeParse(r).success);case"stack-receipt":return Lr.test(e)&&(n||lu.safeParse(r).success);case"stack-group-part":{let s=Eu.exec(e);return!!s&&Lr.test(s[1])&&Number(s[2])<511&&(n||_u.safeParse(r).success)}default:return!1}}var Io="local_shared_work_redactions",pu="shared_review_card_repair";function bo(t,e=void 0){let r=Le();if(e!==void 0&&Be(e,r)!==e)throw new TypeError("Shared My Work: redaction would change a project identity");let n={...t};if(delete n.payload,C(Be(n,r))!==C(n))throw new TypeError("Shared My Work: redaction would change a protocol identity");if(t.record!=="entry"&&C(Be(JSON.parse(t.payload),r))!==t.payload)throw new TypeError("Shared My Work: redaction would change a manifest identity")}function Lo(t){try{return t.query("SELECT v FROM sync_state WHERE k=?").get(pu)?.v??""}catch(e){if(/no such table/i.test(String(e.message)))return"";throw e}}function yo(t,e){try{let r=e?t.query(`SELECT * FROM ${Io} WHERE row_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(e)):t.query(`SELECT * FROM ${Io}`).all();return new Map(r.map(n=>[String(n.row_id),n]))}catch(r){if(/no such table/i.test(String(r.message)))return new Map;throw r}}function Co(t){return Be(t,Le())}var In=["feed-entry","feed-asset","feed-definition","feed-seen"],mu=new Set(In),Ee=t=>mu.has(t);var Do=["write","declaration","attachment","publish"],vo=["image","pdf","video","audio","slides","document","web","text","spreadsheet","other"];var Mo=["origin-only","available","missing","denied","unsupported","failed","unresolved"];var wo=["observation","summary","prompt","work-state"];var Ho=require("node:crypto");var Kt="list_name IN ('__my_work_v1:entry','__my_work_v1:manifest','__my_work_v1:commit')",G=(t,e="")=>`CASE WHEN json_valid(${e}fields) THEN json_extract(${e}fields,'$.${t}') END`,bn=["group","progress","stack-event","stack-group-part","stack-card"],vr="("+[...In,...bn].map(t=>"'"+t+"'").join(",")+")";function Wo(t){t.query("SELECT count(*) FROM sqlite_master WHERE name IN ('work_feed_instruction_position','work_feed_group_members','work_feed_requests','work_feed_asset_names','work_feed_review_cards','work_feed_attention') HAVING count(*)=6").get()||t.transaction(()=>{if(t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_dirty'").get()){xo(t),Fo(t),Po(t),$o(t),Uo(t),ko(t);return}t.exec(`
      CREATE INDEX IF NOT EXISTS work_feed_batch_rows ON work_state_entries(${G("writer")},${G("batch")})
        WHERE ${Kt};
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
    `),xo(t),Fo(t),Po(t),$o(t),Uo(t),ko(t)}).immediate()}function ko(t){let r=t.query("PRAGMA table_info(work_feed_requests)").all().some(n=>n.name==="approval_by");r&&t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_attention'").get()||(r||t.exec(`ALTER TABLE work_feed_requests ADD COLUMN approval_asset TEXT;
    ALTER TABLE work_feed_requests ADD COLUMN approval_by TEXT;`),t.exec(`CREATE TABLE IF NOT EXISTS work_feed_delivery_reviews(asset TEXT PRIMARY KEY,card TEXT NOT NULL UNIQUE,reviewer TEXT) WITHOUT ROWID;
    CREATE VIEW IF NOT EXISTS work_feed_attention AS SELECT r.key,r.request,
      r.attention AND (r.approval_by IS NULL OR r.approval_by IS NOT d.reviewer) AS attention
      FROM work_feed_requests r LEFT JOIN work_feed_delivery_reviews d ON d.asset=r.approval_asset;
    INSERT OR IGNORE INTO work_feed_dirty(writer,batch)
      SELECT c.writer,c.batch FROM work_feed_heads h JOIN work_feed_candidates c
        ON c.kind=h.kind AND c.key=h.key AND c.source_id=h.source_id
      WHERE h.kind IN ('feed-entry','feed-asset') AND h.deleted=0;`))}function Uo(t){if(t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_review_cards'").get())return;let r=!!t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_insert'").get()?"('stack-event','stack-group-part','stack-card')":vr;t.exec(`CREATE TABLE work_feed_review_cards(kind TEXT NOT NULL,key TEXT NOT NULL,target TEXT NOT NULL,
    PRIMARY KEY(kind,key,target)) WITHOUT ROWID;
    CREATE INDEX work_feed_reviews_by_target ON work_feed_review_cards(target,kind,key);
    DROP TRIGGER IF EXISTS work_feed_insert; DROP TRIGGER IF EXISTS work_feed_delete; DROP TRIGGER IF EXISTS work_feed_replace;`);let n=s=>`INSERT OR IGNORE INTO work_feed_dirty(writer,batch)
      SELECT ${G("writer",s+".")},${G("batch",s+".")}
      WHERE ${s}.${Kt} AND typeof(${G("writer",s+".")})='text' AND typeof(${G("batch",s+".")})='text'
      AND (EXISTS (SELECT 1 FROM work_state_entries WHERE ${Kt}
          AND ${G("writer")}=${G("writer",s+".")} AND ${G("batch")}=${G("batch",s+".")}
          AND list_name='__my_work_v1:entry' AND json_extract(fields,'$.kind') IN ${vr})
        OR EXISTS (SELECT 1 FROM work_feed_candidates WHERE writer=${G("writer",s+".")} AND batch=${G("batch",s+".")}))
      ON CONFLICT DO NOTHING;`;t.exec(`CREATE TRIGGER IF NOT EXISTS work_feed_insert AFTER INSERT ON work_state_entries BEGIN ${n("NEW")} END;
      CREATE TRIGGER IF NOT EXISTS work_feed_delete AFTER DELETE ON work_state_entries BEGIN ${n("OLD")} END;
      CREATE TRIGGER IF NOT EXISTS work_feed_replace AFTER UPDATE OF fields,list_name,origin_device_id,origin_local_id,sync_rev ON work_state_entries BEGIN ${n("OLD")} ${n("NEW")} END;
      INSERT OR IGNORE INTO work_feed_dirty(writer,batch)
        SELECT ${G("writer")},${G("batch")} FROM work_state_entries
        WHERE list_name='__my_work_v1:entry' AND json_valid(fields)
        AND json_extract(fields,'$.kind') IN ${r}
        AND typeof(${G("writer")})='text' AND typeof(${G("batch")})='text';`)}function xo(t){t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_requests'").get()||t.exec(`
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
  `)}function Fo(t){t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_group_members'").get()||t.exec(`CREATE TABLE work_feed_group_members(key TEXT NOT NULL,conversation TEXT NOT NULL,
      PRIMARY KEY(key,conversation)) WITHOUT ROWID;
    CREATE INDEX work_feed_member_groups ON work_feed_group_members(conversation,key);
    INSERT INTO work_feed_group_members
      SELECT h.key,m.value FROM work_feed_heads h JOIN work_state_entries e ON h.source_id=e.id,
        json_each(json_extract(e.fields,'$.payload'),'$.members') m WHERE h.kind='group' AND h.deleted=0;`)}function Po(t){t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_instruction_position'").get()||t.exec(`ALTER TABLE work_feed_spent_causes ADD COLUMN scope_digest TEXT;
    ALTER TABLE work_feed_spent_causes ADD COLUMN last_definition TEXT;
    CREATE UNIQUE INDEX work_feed_instruction_position ON work_feed_spent_causes(scope_digest) WHERE scope_digest IS NOT NULL`)}var Ln=t=>(0,Ho.createHash)("sha256").update(t).digest("hex");function $o(t){if(t.query("SELECT 1 FROM sqlite_master WHERE name='work_feed_asset_names'").get())return;t.exec(`CREATE TABLE IF NOT EXISTS work_feed_asset_turns(key TEXT NOT NULL,request TEXT NOT NULL,slot TEXT NOT NULL,event_at INTEGER NOT NULL,
    PRIMARY KEY(key,request)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS work_feed_slot_versions ON work_feed_asset_turns(request,slot,event_at DESC);
    ALTER TABLE work_feed_asset_turns ADD COLUMN name_digest TEXT;
    CREATE INDEX work_feed_asset_names ON work_feed_asset_turns(request,name_digest,event_at DESC);`);let e=t.prepare(`
    SELECT h.key,m.value AS request,json_extract(e.fields,'$.payload')->>'$.outputSlot' AS slot,h.event_at,
      json_extract(e.fields,'$.payload')->>'$.title' AS title FROM work_feed_heads h JOIN work_state_entries e ON h.source_id=e.id,
      json_each(json_extract(e.fields,'$.payload'),'$.provenance') m
      WHERE h.kind='feed-asset' AND h.deleted=0 AND json_extract(m.value,'$.kind')='prompt'`),r=t.query("INSERT OR REPLACE INTO work_feed_asset_turns(key,request,slot,event_at,name_digest) VALUES(?,?,?,?,?)");try{for(let n of e.iterate())r.run(n.key,n.request,n.slot,n.event_at,Ln(n.title))}finally{e.finalize()}}var fu={".png":"image",".jpg":"image",".jpeg":"image",".webp":"image",".gif":"image",".svg":"image",".mp4":"video",".mov":"video",".webm":"video",".pdf":"document",".docx":"document",".pptx":"deck",".key":"deck",".xlsx":"spreadsheet",".csv":"spreadsheet",".html":"page"};var Tu="mcp__codex_apps__github_create_pull_request";function jo(t){if(typeof t!="string")return null;try{let e=new URL(t.trim());return["http:","https:"].includes(e.protocol)&&!e.username&&!e.password?e.href:null}catch{return null}}var Bo=String.raw`(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|[^\s"';&|()]+)`,gu=String.raw`(?:-[Cc]\s+${Bo}|--no-pager|-P|--no-optional-locks`+String.raw`|--(?:git-dir|work-tree)(?:=|\s+)${Bo}`+String.raw`|"--(?:git-dir|work-tree)=(?:[^"\\]|\\[\s\S])*"|'--(?:git-dir|work-tree)=[^']*')`,WE=String.raw`(?:^|[;&|(\n])\s*(?:rtk\s+)?(?:\/usr\/bin\/)?git(?:\s+${gu})*\s+`;var BE=Object.keys(fu).map(t=>`files_modified LIKE '%${t}"%'`).join(" OR "),jE=`(tool_name IN ('Artifact', 'mcp__claude_ai_Notion__notion-create-pages', 'mcp__claude_ai_Claude_Docs__batch', 'mcp__claude_ai_Claude_Docs__create')
  OR tool_name LIKE '%chatgpt_space__create_page' OR tool_name LIKE '%sites__save_version_and_deploy%'
  OR tool_name = 'create_pull_request' OR tool_name GLOB '*__create_pull_request'
  OR tool_name = '${Tu}'
  OR (tool_name = 'Bash' AND tool_input LIKE '%gh pr create%'))`;var yn=require("node:fs"),Vt=require("node:os"),he=require("node:path");var Su=t=>{try{return(0,yn.realpathSync)(t)}catch{return t}},hu=[...new Set([(0,he.resolve)((0,Vt.tmpdir)()),Su((0,he.resolve)((0,Vt.tmpdir)())),"/tmp","/private/tmp"])],Ru=(0,Vt.homedir)(),Sp=new Set(hu.map(t=>(0,he.basename)(t)).filter(t=>t&&t!=="tmp"));var hp=[".claude",".codex",".gemini",".claude-mem",".cursor"].map(t=>(0,he.join)(Ru,t));function Go(t){return!t?.content_session_id||!t?.platform_source?null:JSON.stringify(["conversation",t.platform_source,t.content_session_id])}function Xo(t,e,r){if(!t||typeof t!="object"||Array.isArray(t)||Object.keys(t).length!==e.length||e.some(n=>!Object.hasOwn(t,n)))throw new TypeError(`${r} has an invalid shape.`)}function at(t,e,r,n=!1){if(typeof t!="string"||!n&&!t.trim()||t.length>e)throw new TypeError(`${r} must be ${n?"0":"1"}\u2013${e} characters.`);return t.trim()}function qo(t,e){if(Xo(t,["title","summary","next","workstreams",...Object.hasOwn(t||{},"stage")?["stage"]:[]],"Human copy"),!Array.isArray(t.workstreams))throw new TypeError("workstreams must be an array.");let r=new Set(e.workstreams.map(o=>o.id));if(t.workstreams.length!==r.size)throw new TypeError("Every supplied workstream must appear exactly once.");let n=new Set,s=t.workstreams.map(o=>{if(Xo(o,["id","title","summary"],"Workstream copy"),!r.has(o.id)||n.has(o.id))throw new TypeError("Unknown or duplicate workstream id.");return n.add(o.id),{id:o.id,title:at(o.title,90,"Workstream title"),summary:at(o.summary,200,"Workstream summary")}});return{title:at(t.title,100,"Request title"),summary:at(t.summary,240,"Request summary"),next:at(t.next,160,"Next step",!0),...Object.hasOwn(t,"stage")?{stage:at(t.stage,40,"Stage",!0)}:{},workstreams:s}}var Ei=require("node:net");var Cu="review",Du=t=>typeof t=="string"&&/^sr2_[a-f0-9]{64}$/.test(t);function Ko(t,e,r,n=!1){return t!==Cu||!Du(e)?!1:n?!0:!!(r&&typeof r=="object"&&!Array.isArray(r)&&Object.keys(r).length===5&&r.version===2&&r.requestId===e&&/^[a-f0-9]{64}$/.test(r.fingerprint??"")&&typeof r.checked=="boolean"&&Number.isSafeInteger(r.checkedAtEpoch)&&r.checkedAtEpoch>=0&&Number.isFinite(new Date(r.checkedAtEpoch).getTime()))}var Vo=["shipped","in-progress","stalled","abandoned","unknown"];var ct=["private","claude-mem-context","system_instruction","system-instruction","persisted-output","system-reminder"],vu=new Set(ct),Yo=/<([A-Za-z_][A-Za-z0-9_-]*)/y,Jo=/<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y;function Mu(t){let e=Object.fromEntries(ct.map(u=>[u,0]));if(!t.includes("<"))return{text:t,counts:e,total:0};let r=t.length,n=-1,s=new Map,o=[],i=0,c=0;for(;c<r;){if(t.charCodeAt(c)!==60){c+=1;continue}Jo.lastIndex=c;let u=Jo.exec(t);if(u){let E=u[1],l=s.get(E),p=l&&l.head<l.items.length?l.items[l.head]:void 0;p&&c>=p.attrEnd&&(l.head+=1,o.push([p.start,c+u[0].length]),e[E]+=1,i+=1),c+=u[0].length;continue}Yo.lastIndex=c;let _=Yo.exec(t);if(_&&vu.has(_[1])){let E=_[1],l=c+_[0].length;if(l>n){let N=t.indexOf(">",l);n=N===-1?r:N}let p={start:c,attrEnd:n},h=s.get(E);h?h.items.push(p):s.set(E,{items:[p],head:0}),c=l;continue}c+=1}o.sort((u,_)=>u[0]-_[0]);let a="",d=0;for(let[u,_]of o)u>d&&(a+=t.slice(d,u)),_>d&&(d=_);return a+=t.slice(d),{text:a,counts:e,total:i}}var zo=100;function wu(t){return ku(t,Mu(t))}function ku(t,{text:e,counts:r,total:n}){return n>zo&&f.warn("SYSTEM","tag count exceeds limit",void 0,{tagCount:n,maxAllowed:zo,contentLength:t.length}),{stripped:be(e.trim(),Le()).redacted,counts:r}}function qe(t){return wu(t).stripped}var Uu=["task-notification"],Hp=new RegExp(`^\\s*<(${Uu.join("|")})\\b[^>]*>(?:(?!<\\1\\b|</\\1\\b)[\\s\\S])*</\\1>\\s*$`),Wp=256*1024;var Qo=new RegExp("</?(?:"+ct.join("|")+")(?![A-Za-z0-9_-])","iu");function Cn(t){let e=t.join(`
`);return Qo.test(e.replace(/\s+/gu,""))||Qo.test(e)}var Zo=["met","unmet","inconclusive"];var ei={missing:"The capture record has no verified link to a user request, so the requirements check was skipped for this file version.",changed:"The user request changed after capture, so its current requirements cannot be verified for this file version.",unavailable:"The shared record contains no request verification result for this file version."};var A=require("zod");var Mn=t=>!/(?:[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\\]|[a-z][a-z0-9+.-]*:\/\/|(?:^|[\s('"=\x60])(?:~?\/|\.{1,2}\/|[a-z]:\/|\$\{?(?:HOME|USERPROFILE)\}?\/)|(?:token|secret|password|api[_-]?key|signature)\s*=\s*\S)/iu.test(t)&&be(t,{enabled:!0,genericEnabled:!0}).redacted===t,ke=t=>A.z.string().min(1).max(t).refine(e=>e.trim().length>0&&Mn(e));var X=A.z.string().min(1).max(200).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/).refine(Mn),ut=X.refine(t=>!/^(?:unknown|unattributed|you)$/i.test(t)),xu=A.z.string().min(1).max(200).regex(/^[\w.-]+(?:\/[\w.-]+)?$/).refine(t=>t.split("/").every(e=>e!=="."&&e!=="..")&&Mn(t));var Fu=48,oe=A.z.string().min(1).max(20).regex(/^[1-9][0-9]*$/).refine(t=>t.length<20||t<="18446744073709551615"),ti=A.z.number().int().nonnegative().max(864e13),wn=A.z.string().regex(/^entry_[a-f0-9]{64}$/),Yt=A.z.string().regex(/^asset_[a-f0-9]{64}$/),Jt=A.z.string().regex(/^definition_[a-f0-9]{64}$/),ri=A.z.string().regex(/^g_[a-f0-9]{12}$/),Pu=A.z.string().max(440).refine(t=>{try{let e=JSON.parse(t);return Array.isArray(e)&&e.length===3&&e[0]==="conversation"&&X.safeParse(e[1]).success&&X.safeParse(e[2]).success&&JSON.stringify(e)===t}catch{return!1}}),dt=t=>A.z.array(t).max(64).refine(e=>new Set(e).size===e.length),kn=A.z.strictObject({projectIds:dt(xu),agentIds:dt(ut),personIds:dt(ut),focusIds:dt(X),instructionIds:dt(Jt)}),ni=A.z.strictObject({kind:A.z.enum(wo),device:X,row:oe}),si=A.z.strictObject({kind:A.z.literal("session"),conversation:Pu}),oi=A.z.string().regex(/^[a-zA-Z0-9_-]{43}$/),ii=A.z.strictObject({kind:A.z.literal("group"),key:ri,revision:oe,valueHash:oi.optional()}),Dn={kind:A.z.literal("progress"),key:ri,revision:oe},ai=A.z.union([ni,si,ii,A.z.strictObject({...Dn,valueHash:oi.optional()}),A.z.strictObject({...Dn,facet:A.z.literal("milestone"),index:A.z.number().int().min(0).max(99)}),A.z.strictObject({...Dn,facet:A.z.literal("outcome")}),A.z.strictObject({kind:A.z.literal("rule"),key:A.z.string().regex(/^(?:own|pref)_[a-f0-9]{12}$/),revision:oe,device:X,row:oe}),A.z.strictObject({kind:A.z.literal("asset"),key:Yt})]);var Mr=(t=0)=>A.z.array(ai).min(t).max(Fu).refine(e=>new Set(e.map(C)).size===e.length),$u=A.z.strictObject({id:wn,originDeviceId:X,cause:X,purpose:A.z.literal("general").or(Jt),createdAt:ti,authorId:ut.optional(),headline:ke(200),body:ke(2400),request:A.z.union([ni.refine(t=>t.kind==="prompt"||t.kind==="summary"||t.kind==="work-state"),si,ii]),evidence:Mr(1),assetIds:dt(Yt),scopes:kn,ownerDirections:A.z.array(A.z.strictObject({source:A.z.strictObject({kind:A.z.literal("prompt"),device:X,row:oe}),revision:oe})).max(12).optional(),deliveryFacts:A.z.array(A.z.strictObject({assetId:Yt,digest:A.z.string().regex(/^[a-f0-9]{64}$/)})).min(1).max(12).optional(),definitionGrants:A.z.array(A.z.strictObject({id:Jt,revision:oe,valueHash:A.z.string().regex(/^[A-Za-z0-9_-]{43}$/)})).max(16).refine(t=>new Set(t.map(e=>e.id)).size===t.length).optional(),ownerAction:A.z.strictObject({approvalBy:ut.optional(),text:ke(480),evidence:Mr(1)}).optional(),continuation:ai.optional()}).refine(t=>!t.ownerDirections||t.ownerDirections.every(({source:e})=>e.device===t.originDeviceId&&t.evidence.some(r=>r.kind==="prompt"&&r.device===e.device&&r.row===e.row))).refine(t=>!t.deliveryFacts||t.deliveryFacts.every(e=>t.assetIds.includes(e.assetId))).refine(t=>t.purpose==="general"||t.scopes.instructionIds.includes(t.purpose)),Hu=A.z.strictObject({id:Yt,originDeviceId:X,producerId:X.optional(),captureSignal:A.z.enum(Do).optional(),sourceEventId:X,outputSlot:X,version:X,title:ke(240),assetType:A.z.enum(vo),eventAt:ti,provenance:Mr(),scopes:kn,contentHash:A.z.string().regex(/^[a-f0-9]{64}$/).optional(),requestBinding:A.z.strictObject({requestRevision:oe,requestHash:A.z.string().regex(/^[a-f0-9]{64}$/)}).optional(),requestBindingReason:A.z.enum(ei).optional(),representation:A.z.strictObject({id:X,recipe:X}).optional(),inspection:A.z.strictObject({request:A.z.strictObject({kind:A.z.literal("prompt"),device:X,row:oe}),requestRevision:oe,requestHash:A.z.string().regex(/^[a-f0-9]{64}$/),assetVersion:X,inspectedHash:A.z.string().regex(/^[a-f0-9]{64}$/).optional(),deliveredToLibrary:A.z.boolean(),findings:A.z.array(A.z.strictObject({criterion:ke(240),result:A.z.enum(Zo),evidence:ke(320)})).min(1).max(16)}).optional(),availability:A.z.enum(Mo),failureReason:ke(320).optional(),inspectionRefs:Mr()}).refine(t=>{let e=t.inspection;return t.requestBinding&&(!t.producerId||t.provenance[0]?.kind!=="prompt"||t.provenance[0].device!==t.originDeviceId||t.requestBindingReason||e&&(e.requestRevision!==t.requestBinding.requestRevision||e.requestHash!==t.requestBinding.requestHash||C(e.request)!==C(t.provenance[0])))||e&&(t.requestBindingReason||Cn(e.findings.flatMap(r=>[r.criterion,r.evidence]))||e.assetVersion!==t.version||e.request.device!==t.originDeviceId||!t.provenance.some(r=>C(r)===C(e.request))||e.inspectedHash&&e.inspectedHash!==t.representation?.id||!e.inspectedHash&&(e.deliveredToLibrary||e.findings.some(r=>r.result==="met")))?!1:t.availability==="available"||t.availability==="origin-only"?t.failureReason===void 0:t.representation===void 0&&(t.availability!=="failed"||t.failureReason!==void 0)}),vn=A.z.strictObject({id:Jt,ownerId:ut,instruction:ke(2400),scopes:kn}),Qp=vn.pick({instruction:!0,scopes:!0}).extend({instruction:vn.shape.instruction.refine(t=>!Cn([t]))}),Wu=A.z.strictObject({readerId:ut,entryId:wn,seenRevision:oe});function ci(t,e,r,n,s){if(n&&r!==null)return!1;switch(t){case"feed-entry":{if(!wn.safeParse(e).success||s!==void 0&&!Nr("entry",e,s))return!1;if(n)return!0;let o=$u.safeParse(r);return o.success&&o.data.id===e&&(s===void 0||o.data.originDeviceId===s)&&ao(o.data.originDeviceId,o.data.cause,o.data.purpose)===e}case"feed-asset":{if(!Yt.safeParse(e).success||s!==void 0&&!Nr("asset",e,s))return!1;if(n)return!0;let o=Hu.safeParse(r);return o.success&&o.data.id===e&&(s===void 0||o.data.originDeviceId===s)&&Ar(o.data.originDeviceId,o.data.sourceEventId,o.data.outputSlot,o.data.version)===e}case"feed-definition":{if(!Jt.safeParse(e).success)return!1;if(n)return!0;let o=vn.safeParse(r);return o.success&&o.data.id===e&&Nr("definition",e,o.data.ownerId)}case"feed-seen":{if(n)return!1;let o=Wu.safeParse(r);return o.success&&e===co(o.data.readerId,o.data.entryId)}}}var Bu={observation:"observations",summary:"session_summaries",prompt:"user_prompts","work-state":"work_state_entries"};var B=t=>!!(t&&typeof t=="object"&&!Array.isArray(t)),Ke=t=>{try{let e=JSON.parse(t);return Array.isArray(e)&&e.length===3&&e[0]==="conversation"&&e.slice(1).every(r=>typeof r=="string"&&r.length>0)}catch{return!1}},Un=t=>B(t)&&Object.hasOwn(Bu,t.kind)&&typeof t.device=="string"&&t.device.length>0&&/^\d+$/.test(t.row??"");function Pn(t){let e=jo(t);if(!e)return null;let r=new URL(e),n=r.hostname.replace(/^\[|\]$/g,"").replace(/\.$/,"").toLowerCase();if((0,Ei.isIP)(n)||!n.includes(".")||/(?:^|\.)(?:localhost|local|lan|internal|home|test|invalid)$/.test(n))return null;let s;try{s=decodeURIComponent(r.pathname)}catch{return null}if(/(?:^|\/)(?:api\/(?:media|work-view|deliverables)|private)(?:\/|$)/i.test(s)||/\/storage\/v1\/object\/(?:sign|authenticated)(?:\/|$)/i.test(s))return null;let o=c=>{let a=c.replace(/([A-Z]+)([A-Z][a-z])/g,"$1_$2").replace(/([a-z0-9])([A-Z])/g,"$1_$2").toLowerCase().replace(/[^a-z0-9]+/g,"_"),d=a.replace(/_/g,"");return/(?:^|_)(?:token|signature|sig|credential|secret|password|key|auth|authorization|policy|expires|expiry|expiration)(?:$|_)/.test(a)||/^(?:xamz|xgoog|awsaccesskeyid$|googleaccessid$|accesskeyid$)/.test(d)||/(?:token|signature|credential|secret|password|authorization|policy|expires|expiry|expiration|(?:api|access|private|signing|client|service|account|session)key)$/.test(d)},i=new URLSearchParams(r.hash.slice(1));for(let c of[r.searchParams,i])for(let[a,d]of c)if(o(a)||/^(?:path|file|filename|source)$/i.test(a)&&$n(d)===null)return null;return e}function $n(t){return typeof t!="string"||t.length>2e3||/^(?:[\\/]|~(?:[\\/]|$)|[a-z]:|\.{1,2}[\\/]|file:|\$(?:HOME|USERPROFILE)(?:[\\/]|$)|\$\{(?:HOME|USERPROFILE)\}|%(?:HOME|USERPROFILE)%)/i.test(t.trim())||t.includes("\\")||/[\u0000-\u001f]/.test(t)?null:t}var ju=new Set(["__proto__","constructor","prototype","path","bucketPath","sourcePath","bucket_path","source_path","pid","lock","objectKey","object_key","tool_input","tool_response","toolInput","toolResponse","raw","token","apiKey","api_key","authorization"]),w=(t,e=12e3)=>typeof t=="string"&&t.length<=e,O=(t,e)=>t==null||e(t),Re=t=>w(t,40)&&Number.isFinite(Date.parse(t)),Ue=t=>typeof t=="number"&&t>=0&&Number.isFinite(new Date(t).getTime()),q=(t,e,r=512)=>Array.isArray(t)&&t.length<=r&&t.every(e),Gu=["directive","correction","praise","frustration"],Xu=t=>B(t)&&w(t.quote,4e3)&&O(t.at,Re),di=t=>B(t)&&w(t.preference,2e3)&&O(t.kind,e=>Gu.includes(e))&&O(t.quotes,e=>q(e,Xu,100))&&O(t.quote,e=>w(e,4e3))&&O(t.at,Re);function xn(t,e=0){return e>16?!1:t==null||typeof t=="boolean"||typeof t=="string"?!0:typeof t=="number"?Number.isFinite(t):Array.isArray(t)?t.every(r=>xn(r,e+1)):B(t)&&Object.entries(t).every(([r,n])=>!ju.has(r)&&xn(n,e+1)&&(!["url","fileUrl"].includes(r)||O(n,s=>!!Pn(s)))&&(!["project","projectRoot"].includes(r)||O(n,s=>$n(s)!==null)))}var Fn=t=>q(t,e=>typeof e=="string"||B(e),100),qu=t=>B(t)&&["landed","usage","value"].every(e=>O(t[e],r=>B(r)&&w(r.text,4e3)&&O(r.evidence,Fn)))&&["regressions","changes"].every(e=>O(t[e],r=>q(r,n=>B(n)&&O(n.text,s=>w(s,4e3))&&O(n.what,s=>w(s,4e3))&&O(n.why,s=>w(s,4e3)),100))),ui=t=>typeof t=="string"&&/^[a-f0-9]{7,64}$/i.test(t),Ku=t=>w(t,1024)&&t.length>0&&!t.startsWith("/")&&!/[\s\\\x00-\x1f\x7f~^:?*\[]|\.\.|@\{/.test(t),Vu=t=>w(t,256)&&/^[\w.-]+\/[\w.-]+$/.test(t)&&!t.split("/").some(e=>e==="."||e===".."),Yu=t=>B(t)&&w(t.kind,80)&&w(t.title,2e3)&&O(t.atEpoch,Ue)&&O(t.sha,ui)&&O(t.branch,Ku)&&O(t.repo,Vu)&&O(t.heads,e=>q(e,ui,100))&&(t.availability==="origin-only"?/^local_[a-f0-9]{64}$/.test(t.productId??"")&&w(t.originDeviceId,2e3)&&t.originDeviceId.length>0&&t.url==null&&t.fileUrl==null:t.availability==null&&!!Pn(t.url));function zt(t,e,r,n=!1,s=void 0){if(Ee(t))return ci(t,e,r,n,s);if(Me(t))return it(t,e,r,n);if(t==="review")return Ko(t,e,r,n);let o=/^g_[a-f0-9]{12}$/.test(e);if(!(t==="group"||t==="progress"?o:t==="story"?e==="current":["ignored","provenance"].includes(t)?Ke(e):["refresh","copy","exclusion"].includes(t))||s!==void 0&&t==="refresh"&&e!==s)return!1;if(s!==void 0&&t==="exclusion"){let c;try{c=JSON.parse(e)}catch{return!1}if(!Un(c)||c.kind!=="prompt"||c.device!==s)return!1}if(n)return!0;if(!xn(r))return!1;if(t==="ignored")return w(r,48e3);if(!B(r))return!1;if(t==="group")return B(r.group)&&w(r.group.title,120)&&r.group.title.trim().length>0&&Ke(r.group.anchor)&&q(r.members,Ke)&&r.members.length>0&&new Set(r.members).size===r.members.length&&r.members.includes(r.group.anchor)&&O(r.group.projectRoot,c=>w(c,2e3))&&O(r.group.rootNamed,c=>typeof c=="boolean")&&O(r.group.product,c=>w(c,48e3))&&O(r.group.anchorAsk,c=>B(c)&&w(c.text,2e3)&&O(c.atEpoch,Ue))&&O(r.group.links,c=>q(c,a=>B(a)&&w(a.kind,80)&&w(a.evidence,48e3)&&q(a.conversations,Ke)))&&O(r.suggestions,c=>B(c)&&Object.entries(c).every(([a,d])=>Ke(a)&&B(d)&&d.requestId===e&&O(d.confidence,u=>typeof u=="number"&&u>=0&&u<=1)&&O(d.evidence,u=>w(u,4e3))&&O(d.status,u=>["open","joined","declined","dismissed"].includes(u))));if(t==="progress")return r.groupId===e&&Vo.includes(r.state)&&Number.isInteger(r.percent)&&r.percent>=0&&r.percent<=100&&["summary","narrative","title"].every(c=>O(r[c],a=>w(a,12e3)))&&["startedAt","shippedAt","lastActivityAt","reviewedThrough","checkedAt","changedAt"].every(c=>O(r[c],Re))&&O(r.milestones,c=>q(c,a=>B(a)&&w(a.text,4e3)&&O(a.at,Re)&&O(a.evidence,Fn),100))&&O(r.preferences,c=>q(c,di,100))&&O(r.readings,c=>q(c,a=>B(a)&&Re(a.at)&&Number.isInteger(a.percent)&&a.percent>=0&&a.percent<=100,100))&&O(r.reviewedConversations,c=>q(c,Ke))&&O(r.coercedFields,c=>q(c,a=>w(a,200)))&&O(r.evidence,Fn)&&O(r.outcome,qu)&&O(r.ownerMove,c=>B(c)&&w(c.what,200)&&c.what.trim().length>0&&O(c.since,Re));if(t==="story")return O(r.narrative,c=>w(c,48e3))&&q(r.preferences,di,100)&&O(r.ruleMergePairs,c=>q(c,a=>typeof a=="string"&&/^pref_[a-f0-9]{12}:pref_[a-f0-9]{12}$/.test(a),20))&&O(r.writtenAt,Re)&&O(r.generatedAt,c=>Re(c)||Ue(c))&&O(r.source,c=>w(c,80));if(t==="refresh")return r.originDeviceId===e&&["idle","running","ok","failed","waiting-for-agent"].includes(r.state)&&["reason","agent","result"].every(c=>O(r[c],a=>w(a,12e3)))&&["startedAt","finishedAt","checkedAt"].every(c=>O(r[c],Re));if(t==="exclusion"){let c;try{c=JSON.parse(e)}catch{return!1}return Un(r.ref)&&r.ref.kind==="prompt"&&["kind","device","row"].every(a=>c?.[a]===r.ref[a])&&(r.conversation==null||Ke(r.conversation))&&(r.opening==null||typeof r.opening=="boolean")}if(t==="provenance")return Go(r.session)===e&&B(r.session)&&["project","platform_source","content_session_id","memory_session_id","custom_title","status"].every(c=>O(r.session[c],a=>w(a,2e3)))&&O(r.session.user_prompt,c=>w(c,1200))&&["started_at_epoch","completed_at_epoch"].every(c=>O(r.session[c],Ue))&&q(r.attributions,c=>B(c)&&Un(c.work)&&c.work.kind==="work-state"&&O(c.agentId,a=>w(a,256))&&O(c.agentType,a=>w(a,256))&&O(c.promptNumber,a=>Number.isInteger(a)&&a>=0)&&O(c.atEpoch,Ue))&&q(r.products,c=>Yu(c)&&(c.availability!=="origin-only"||s===void 0||c.originDeviceId===s))&&q(r.launches,c=>B(c)&&w(c.agent_id,256)&&O(c.status,a=>w(a,80))&&O(c.is_async,a=>typeof a=="boolean"||a===0||a===1)&&O(c.description,a=>w(a,160))&&O(c.created_at_epoch,Ue))&&q(r.activity,c=>B(c)&&O(c.agent_id,a=>w(a,256))&&O(c.last_epoch,Ue));if(t==="copy"){if(!/^[a-f0-9]{64}$/.test(r.fingerprint??"")||!B(r.copy)||!O(r.generatedAt,Ue))return!1;try{return qo(r.copy,{workstreams:r.copy.workstreams}),!0}catch{return!1}}return!1}function Hn(t){return C(t.kind==="group"?{kind:t.kind,key:t.key}:t)}var fi=require("node:crypto");var zu=t=>Xe(JSON.stringify(["review-request",t])).slice(0,30);function pi(t){let e=new Map(t.map(r=>[zu(r.id),r]));return(r,n)=>{let s=/^weekly-(a[12])([a-f0-9]{30})[a-f0-9]{32}$/.exec(r),o=s&&e.get(s[2]);if(!o)return;let i=s[1]==="a1";return{id:r,key:r,historical:!0,requestId:o.id,createdAt:n,...i&&{category:"decision"},title:o.title||(i?"Decision":"Deliverable"),focus:o.focus,focusId:we(o.focus),context:o.focus,what:i?"This decision is no longer waiting for review.":"This link is no longer listed on the request."}}}var Ve=(t,e)=>t<e?-1:t>e?1:0,_t=(t,e)=>t+"/"+e,Ti=(t,e,r,n)=>t+":"+e+":"+r+":"+n,Qt=()=>new Ge(409,"This review changed. Refresh the stack and try again."),wr=()=>new Ge(404,"This item is no longer in your review stack.");function Qu(t){let e=new Map;for(let r of t){if(!Me(r.kind)||!(r.valueOmitted===!0&&r.kind==="stack-part"&&Dr(r.key))&&!it(r.kind,r.key,r.value,r.deleted))continue;let s=_t(r.kind,r.key),o=e.get(s);(!o||(xt(r.revision,o.revision)||Ve(r.writer??"",o.writer??"")||Ve(r.batchId??"",o.batchId??""))>0)&&e.set(s,r)}return[...e.values()]}function Zu(t){let e=Qu(t),r=new Map(e.map(s=>[_t(s.kind,s.key),s]));return{winners:e,rows:r,get:(s,o)=>{let i=r.get(_t(s,o));return i&&!i.deleted?i.value:void 0}}}function mi(t,e,r,n){let s=[],o=n==="image"?r.imageParts:r.excerptParts;for(let i=0;i<o;i++){let c=t.get("stack-part",Ti(e,r.contentId,n,i));if(typeof c!="string")return null;s.push(c)}return s}function e_(t,e,r,n){let{contentId:s,excerptParts:o,imageParts:i,imageType:c,imageHash:a,...d}=r,u={...d,id:e,focusId:r.focusId??we(r.focus)};if(o){let _=mi(t,e,r,"excerpt");if(!_)return null;u.excerpt=_.join("")}if(i&&c&&a)if(n.thumbnailUrl){for(let _=0;_<i;_++){let E=t.rows.get(_t("stack-part",Ti(e,s,"image",_)));if(!E||E.deleted)return null}u.preview=n.thumbnailUrl(e,a)}else{let _=mi(t,e,r,"image");if(!_)return null;let E=_.join("");if(Xe(E)!==a||!Ao(c,E))return null;u.imageData="data:"+c+";base64,"+E}return u}function t_(t,e,r,n=!1){if(!r)return t;let s={...t,key:r(t.key)===t.key?t.key:e,focus:r(t.focus),title:r(t.title),what:r(t.what),context:r(t.context)};return t.excerpt!==void 0&&(s.excerpt=r(t.excerpt)),t.source!==void 0&&r(t.source)!==t.source&&delete s.source,!n&&t.preview!==void 0&&r(t.preview)!==t.preview&&delete s.preview,s}function r_(){return{cards:new Map,reviews:new Map,bookmarks:new Map,followUps:new Map,groups:new Map,clock:0}}function n_(t,e){let r=Xe(t+":"+e);return r.slice(0,8)+"-"+r.slice(8,12)+"-4"+r.slice(13,16)+"-8"+r.slice(17,20)+"-"+r.slice(20,32)}function kr(t,e,r){let n=t.reviews.get(e);if(n?.groupId){let s=t.groups.get(n.groupId);s&&s.summary.activeCount--}r?t.reviews.set(e,r):t.reviews.delete(e)}function s_(t,e,r,n,s,o,i=!1,c){if(r.action!=="seen-group"&&"cardId"in r&&!t.cards.has(r.cardId))throw wr();switch(r.action){case"approve":case"seen":case"skip":{if(!i&&t.cards.get(r.cardId)?.historical)throw wr();let a=t.reviews.get(r.cardId);if(r.action==="approve"&&(!c||!t.cards.get(r.cardId)?.canApprove))throw wr();if((a?.id??null)!==r.expectedReviewId||a?.action==="approve"||a?.action==="seen"&&r.action!=="approve")throw Qt();kr(t,r.cardId,{id:e,cardId:r.cardId,action:r.action,createdAt:n,...c&&{reviewerId:c}});break}case"undo":{if(t.reviews.get(r.cardId)?.id!==r.reviewId)throw Qt();kr(t,r.cardId);break}case"bookmark":{let a=t.bookmarks.get(r.cardId);if((a?.revision??0)!==r.revision)throw Qt();a?.saved!==r.saved&&t.bookmarks.set(r.cardId,{cardId:r.cardId,saved:r.saved,revision:r.revision+1});break}case"follow-up":t.followUps.set(e,{id:e,cardId:r.cardId,body:r.body,createdAt:n,closedAt:null,revision:1});break;case"set-follow-up":{let a=t.followUps.get(r.followUpId);if(!a||a.cardId!==r.cardId)throw wr();if(a.revision!==r.revision)throw Qt();a.closedAt!==null!==r.closed&&t.followUps.set(a.id,{...a,closedAt:r.closed?n:null,revision:a.revision+1});break}case"seen-group":{let a=new Map,d=o?void 0:s.map(E=>t.cards.get(E.cardId)).find(E=>E&&Cr(E.focus)===Cr(r.focus)),u=o??d?.focusId??we(r.focus),_=r.focus;for(let E of s){let l=t.cards.get(E.cardId),p=t.reviews.get(E.cardId);!l||l.focusId!==u&&!(i&&l.requestId&&o)||(p?.id??null)!==E.previous||po(p?.action)||(o&&l.focusId===u&&(_=l.focus),a.set(l.id,p),kr(t,l.id,{id:n_(e,l.id),cardId:l.id,groupId:e,action:"seen",createdAt:n}))}if(i&&s.length&&s.every(E=>!t.cards.has(E.cardId)))break;t.groups.set(e,{summary:{id:e,focus:_,focusId:u,createdAt:n,count:a.size,activeCount:a.size},displaced:a});break}case"undo-group":{let a=t.groups.get(r.groupId);if(!a)throw Qt();for(let[d,u]of a.displaced)t.reviews.get(d)?.groupId===r.groupId&&kr(t,d,u);t.groups.delete(r.groupId);break}}}function o_(t,e){let r=r_(),n=[];for(let a of t.winners)if(!a.deleted)if(a.kind===ve){let d=e_(t,a.key,a.value,e);d&&r.cards.set(d.id,d)}else a.kind==="stack-event"&&n.push({id:a.key,value:a.value});for(let a of e.automaticCards??[]){if(t.rows.get(_t(ve,a.id))?.deleted)continue;let d=r.cards.get(a.id);r.cards.set(a.id,d?{...d,...a.requestId&&{requestId:a.requestId},...a.localSource&&{localSource:a.localSource},...a.localPreview&&{localPreview:a.localPreview}}:a)}let s=pi((e.automaticSources??[]).filter(a=>!e.redactText||e.redactText(a.id)===a.id)),o=new Set;function i(a,d){if(r.cards.has(a)||t.rows.has(_t(ve,a)))return;let u=s(a,d);u&&(r.cards.set(a,u),o.add(a))}n.sort((a,d)=>a.value.order-d.value.order||Ve(a.id,d.id));for(let{id:a,value:d}of n){r.clock=Math.max(r.clock,d.order);let u=[],_=!0;for(let E=0;E<d.parts;E++){let l=t.get("stack-group-part",a+":"+E);if(!l){_=!1;break}u.push(...l)}if(_){"cardId"in d.input&&d.input.cardId&&i(d.input.cardId,d.createdAt);for(let E of u)i(E.cardId,d.createdAt);try{s_(r,a,d.input,d.createdAt,u,d.focusId,!0,d.reviewerId)}catch(E){if(!(E instanceof Ge))throw E}}}let c=new Set([...r.followUps.values()].map(a=>a.cardId));for(let a of o)!r.reviews.has(a)&&!r.bookmarks.get(a)?.saved&&!c.has(a)&&r.cards.delete(a);return r}function gi(t,e={}){let r=Zu(t),n=o_(r,e),s=(0,fi.createHash)("sha256");for(let d of[...r.winners].sort((u,_)=>Ve(u.kind,_.kind)||Ve(u.key,_.key)))s.update(C([d.kind,d.key,d.hash,d.revision,d.valueHash??d.hash]));let o=(d,u)=>u.createdAt-d.createdAt||Ve(d.id,u.id),i=[...n.cards.values()].sort(o).map(d=>{let u=r.get(ve,d.id),_=t_(d,d.id,e.redactText,!!e.thumbnailUrl&&!!u?.imageParts);if(e.redactText)for(let E of["requestId","localSource","localPreview"]){let l=_[E];l&&e.redactText(l)!==l&&delete _[E]}return _}),c=[...n.followUps.values()].sort(o).map(d=>e.redactText?{...d,body:e.redactText(d.body)}:d),a=[...n.groups.values()].map(d=>d.summary).sort(o).map(d=>e.redactText?{...d,focus:e.redactText(d.focus)}:d);for(let{imageData:d,preview:u,..._}of i){let E=r.get(ve,_.id),l=E?.imageParts?E.preview:u;l!==void 0&&(!e.redactText||e.redactText(l)===l)&&s.update(C(l)),s.update(C(_))}for(let d of c)s.update(C([d.id,d.body]));for(let d of a)s.update(C([d.id,d.focus]));return{revision:s.digest("hex"),cards:i,reviews:[...n.reviews.values()].sort(o),bookmarks:[...n.bookmarks.values()].sort((d,u)=>Ve(d.cardId,u.cardId)),followUps:c,groups:a}}var Bm=512*1024;function Wn(t){let e=t.inspection,r="auto-file:"+t.id+(e?":"+e.requestRevision+":"+e.requestHash:""),n=t.scopes.projectIds[0]??"My Work";return{id:qt(r),key:r,title:t.title,focus:n,focusId:we(n),what:"A verified viewing copy is ready for review.",context:"Captured during this request.",createdAt:t.eventAt,...e&&{canApprove:!0,findings:e.findings}}}function Si(t,e){let r=Wn(e);if(t.query("SELECT 1 FROM work_feed_heads WHERE kind='stack-card' AND key=?").get(r.id))return;let s=t.query(`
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
      JOIN work_state_entries e ON e.id=h.source_id WHERE h.deleted=0`).all(r.id,r.id).map(o=>{let{payload:i,revision:c,hash:a}=JSON.parse(o.fields);return{kind:o.kind,key:o.key,value:JSON.parse(i),hash:a,revision:c,deleted:!1}});return gi(s,{automaticCards:[r]}).reviews.find(o=>o.cardId===r.id&&o.action==="approve")?.reviewerId}var i_=t=>Ee(t)||bn.includes(t);function hi(t,e,r){t.query(`INSERT OR IGNORE INTO temp.work_feed_changed_reviews SELECT target FROM work_feed_review_cards
    WHERE kind=? AND key=?`).run(e,r),t.query("INSERT OR IGNORE INTO temp.work_feed_changed_reviews VALUES(?)").run(e==="stack-group-part"?r.split(":")[0]:r)}function a_(t){t.exec(`INSERT OR IGNORE INTO temp.work_feed_changed_reviews
    SELECT p.target FROM temp.work_feed_changed_reviews g JOIN work_feed_review_cards p
    ON p.kind='stack-group-part' AND p.key>=g.target||':' AND p.key<g.target||';'`);let e=t.prepare(`SELECT d.asset,json_extract(e.fields,'$.payload') AS payload
    FROM temp.work_feed_changed_reviews t CROSS JOIN work_feed_delivery_reviews d ON d.card=t.target
    JOIN work_feed_heads h ON h.kind='feed-asset' AND h.key=d.asset JOIN work_state_entries e ON e.id=h.source_id`),r=t.query("UPDATE work_feed_delivery_reviews SET reviewer=? WHERE asset=?");try{for(let n of e.iterate())r.run(Si(t,JSON.parse(n.payload))??null,n.asset)}finally{e.finalize()}t.exec("DELETE FROM temp.work_feed_changed_reviews")}function c_(t,e,r){(e==="stack-event"||e==="stack-group-part")&&(hi(t,e,r),t.query("DELETE FROM work_feed_review_cards WHERE kind=? AND key=?").run(e,r)),e==="stack-card"&&t.query("INSERT OR IGNORE INTO temp.work_feed_changed_reviews VALUES(?)").run(r),e==="feed-asset"&&(t.query("DELETE FROM work_feed_delivery_reviews WHERE asset=?").run(r),t.query("DELETE FROM work_feed_asset_turns WHERE key=?").run(r)),e==="group"&&t.query("DELETE FROM work_feed_group_members WHERE key=?").run(r),e==="feed-entry"&&t.query("DELETE FROM work_feed_requests WHERE key=?").run(r),t.query("DELETE FROM work_feed_scopes WHERE kind=? AND key=?").run(e,r);let n=t.query(`SELECT c.*,e.fields FROM work_feed_candidates c
    JOIN work_state_entries e ON e.id=c.source_id WHERE c.kind=? AND c.key=?
    ORDER BY length(c.revision) DESC,c.revision DESC,c.writer_order DESC,c.batch_order DESC LIMIT 1`).get(e,r);if(!n){t.query("DELETE FROM work_feed_heads WHERE kind=? AND key=?").run(e,r);return}let{deleted:s,payload:o}=JSON.parse(n.fields),i=JSON.parse(o);if(!s&&(e==="stack-event"||e==="stack-group-part")){let c=e==="stack-event"?[i.input.cardId??i.input.groupId]:i.map(d=>d.cardId),a=t.query("INSERT OR IGNORE INTO work_feed_review_cards(kind,key,target) VALUES(?,?,?)");for(let d of c)d&&a.run(e,r,d);hi(t,e,r)}if(e==="feed-asset"&&!s){if(i.inspection){let a=Wn(i);t.query("INSERT INTO work_feed_delivery_reviews(asset,card) VALUES(?,?)").run(r,a.id),t.query("INSERT OR IGNORE INTO temp.work_feed_changed_reviews VALUES(?)").run(a.id)}let c=t.query("INSERT INTO work_feed_asset_turns(key,request,slot,event_at,name_digest) VALUES(?,?,?,?,?)");for(let a of i.provenance)a.kind==="prompt"&&c.run(r,Hn(a),i.outputSlot,i.eventAt,Ln(i.title))}if(e==="group"&&!s){let c=t.query("INSERT INTO work_feed_group_members(key,conversation) VALUES(?,?)");for(let a of i.members)c.run(r,a)}if(e==="feed-entry"&&!s){let c=i,a=c.ownerAction,d=a?.evidence.find(_=>_.kind==="asset")?.key,u=c.deliveryFacts?.some(_=>_.assetId===d)?d:null;t.query("INSERT INTO work_feed_requests(key,request,purpose,event_at,attention,approval_asset,approval_by) VALUES(?,?,?,?,?,?,?)").run(r,Hn(c.request),c.purpose,c.createdAt,a?1:0,u??null,a?.approvalBy??null)}if(t.query(`INSERT INTO work_feed_heads(kind,key,writer,revision,source_id,deleted,event_at,owner,asset_type)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(kind,key) DO UPDATE SET writer=excluded.writer,revision=excluded.revision,
    source_id=excluded.source_id,deleted=excluded.deleted,event_at=excluded.event_at,owner=excluded.owner,asset_type=excluded.asset_type`).run(e,r,n.writer,n.revision,n.source_id,+s,e==="feed-entry"?i?.createdAt??0:e==="feed-asset"?i?.eventAt??0:0,e==="feed-definition"?i?.ownerId??null:e==="feed-seen"?i?.readerId??null:null,e==="feed-asset"?i?.assetType??null:null),Ee(e)&&i?.scopes){let c=t.query("INSERT INTO work_feed_scopes VALUES(?,?,?,?)");for(let[a,d]of Object.entries(i.scopes))for(let u of d)c.run(e,r,a,u)}}var Ri=t=>Buffer.from(t,"utf16le").swap16();function d_(t,e,{writer:r,batch:n}){t.query(`INSERT OR IGNORE INTO temp.work_feed_changed SELECT kind,key FROM work_feed_candidates
    WHERE writer=? AND batch=?`).run(r,n),t.query("DELETE FROM work_feed_candidates WHERE writer=? AND batch=?").run(r,n);let s=`${Kt} AND ${G("writer")}=? AND ${G("batch")}=?`;if(!t.query(`SELECT 1 FROM work_state_entries WHERE ${s} AND list_name='__my_work_v1:entry'
    AND json_extract(fields,'$.kind') IN ${vr} LIMIT 1`).get(r,n))return;let i=`${s} AND length(CAST(fields AS BLOB))<=?
    AND (origin_device_id=? OR (origin_device_id IS NULL AND ?=?))`,c=[r,n,gn,r,e,r],a=se+Pt+1,d="id,list_name,fields,origin_device_id,origin_local_id,sync_rev",_=t.query(`SELECT ${d} FROM work_state_entries WHERE ${i} LIMIT ?`).all(...c,a+1);if(_.length>a&&(_=t.query(`SELECT ${d},MIN(id) FROM work_state_entries WHERE ${i}
      GROUP BY list_name,fields,origin_device_id ORDER BY MIN(id) LIMIT ?`).all(...c,a+1),_.length>a))return;let E=Bn(t,{deviceId:e,rows:_,includeSourceId:!0,validateValue:zt}),l=t.query(`INSERT INTO work_feed_candidates(kind,key,writer,batch,revision,source_id,writer_order,batch_order)
    VALUES(?,?,?,?,?,?,?,?)`);for(let p of E.records.values())!i_(p.kind)||typeof p.sourceId!="number"||(l.run(p.kind,p.key,r,n,p.revision,p.sourceId,Ri(r),Ri(n)),t.query("INSERT OR IGNORE INTO temp.work_feed_changed VALUES(?,?)").run(p.kind,p.key))}function Ai(t,e){if(!t.query("SELECT 1 FROM work_feed_dirty LIMIT 1").get())return;t.exec("CREATE TEMP TABLE IF NOT EXISTS work_feed_changed(kind TEXT,key TEXT,PRIMARY KEY(kind,key)) WITHOUT ROWID"),t.exec("CREATE TEMP TABLE IF NOT EXISTS work_feed_changed_reviews(target TEXT PRIMARY KEY) WITHOUT ROWID");let r=t.query("SELECT writer,batch FROM work_feed_dirty LIMIT 64"),n=t.query("DELETE FROM work_feed_dirty WHERE writer=? AND batch=?"),s;for(;(s=r.all()).length;)for(let c of s)d_(t,e,c),n.run(c.writer,c.batch);let o=t.query("SELECT kind,key FROM temp.work_feed_changed LIMIT 256"),i;for(;(i=o.all()).length;)for(let{kind:c,key:a}of i)c_(t,c,a),t.query("DELETE FROM temp.work_feed_changed WHERE kind=? AND key=?").run(c,a);a_(t)}function Ni(t,e){t.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_feed_dirty'").get()&&Ai(t,e)}function Oi(t,e,r,n){if(n!==zt||!r.every(c=>Ee(c.kind))||!t.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_feed_heads'").get())return null;Ai(t,e);let s=t.query(`
    SELECT e.fields, EXISTS (
      SELECT 1 FROM work_feed_candidates c JOIN work_state_entries peer ON peer.id=c.source_id
      WHERE c.kind=h.kind AND c.key=h.key AND length(c.revision)=length(h.revision) AND c.revision=h.revision
        AND json_extract(peer.fields,'$.hash') <> json_extract(e.fields,'$.hash')
    ) AS conflicted
    FROM work_feed_heads h JOIN work_state_entries e ON e.id=h.source_id
    WHERE h.kind=? AND h.key=?`),o=new Map,i=[];for(let{kind:c,key:a}of r){let d=s.get(c,a);if(!d)continue;let{revision:u,hash:_,payload:E,deleted:l}=JSON.parse(d.fields);o.set(ce(c,a),{revision:u,hash:_,valueHash:De(c,a,JSON.parse(E),l)}),d.conflicted&&!Or(c)&&i.push({kind:c,key:a})}return{records:o,diagnostics:{conflicts:i}}}var lt=(t,e)=>t===e?0:t<e?-1:1,u_="id, list_name, fields, origin_device_id, origin_local_id, sync_rev",Ye=Symbol("invalid shared row"),Ur=Symbol("not a shared row"),Ci=Symbol("unsupported shared row"),jn=new WeakMap,Di=604,Ii=24424+Math.floor(663*2**20/(3*Di));function __(t,e,r){let n=jn.get(t);n||jn.set(t,n=new Map);let s=n.get(r??null);s||n.set(r??null,s=new Map);let o=s.get(e);return o||s.set(e,o={rows:new Map,values:new Map,ceilingReported:!1}),o}var xr=class extends Error{constructor(e){super("Shared My Work: a shared row changed while it was being read"),this.rowId=e}};function Bn(t,e){return l_(t,e,!t.inTransaction)}function l_(t,e,r){if(e.rows){let n={db:t,deviceId:e.deviceId,validateValue:e.validateValue,reviewStack:e.reviewStack,excludeFeed:e.excludeFeed??e.reviewStack==="exclude",reread:s=>s,...e.includeSourceId?{sourceId:s=>s.source.id}:{},receiptRowIds:e.rows.map(s=>s.id)};return wi(e.rows.map(s=>Mi(n,s,s)),n,e.includeHistory??!1,new Map)}try{return bi(t,e,r)}catch(n){if(!(n instanceof xr))throw n;return jn.delete(t),f.error("WORKER","Shared My Work: a kept shared row summary no longer matches its row; cleared this connection's row cache and read again",{rowId:n.rowId}),bi(t,e,r)}}function bi(t,{deviceId:e,validateValue:r,includeHistory:n=!1,reviewStack:s="full",excludeFeed:o=s==="exclude"},i){let c=()=>{let a,d;try{a=t.prepare(`SELECT id, origin_device_id, sync_rev FROM work_state_entries WHERE ${Ht("list_name")}`),d=t.prepare(`SELECT ${u_} FROM work_state_entries WHERE id = ?`)}catch(u){if(a?.finalize(),/no such (table|column)/i.test(String(u.message)))return E_(n);throw u}try{let u=__(t,e,r),_=Lo(t);(u.repairClock??"")!==_&&(u.rows.clear(),u.values.clear(),u.repairClock=_);let E={db:t,deviceId:e,validateValue:r,reviewStack:s,excludeFeed:o,reread:b=>d.get(b)},l=new Map,p=[];for(let b of a.iterate()){let L=`${b.origin_device_id??""}\0${b.sync_rev??""}`,g=u.rows.get(b.id);if(g?.stamp!==L){let S=d.get(b.id);g={stamp:L,item:S?Mi(E,S,b.id):Ur}}l.set(b.id,g),p.push(g.item)}let h=new Map,N=wi(p,E,n,h,u.values);return i&&(u.rows=l,u.values=h,l.size>Ii&&!u.ceilingReported&&(u.ceilingReported=!0,f.error("WORKER","Shared My Work history is past the size the cloud viewer machine was sized for; nothing was dropped, but resize from a new measurement or compact superseded history",{rows:l.size,ceiling:Ii,bytesPerRow:Di}))),N}finally{a.finalize(),d.finalize()}};return t.inTransaction?c():t.transaction(c)()}function E_(t){return{records:new Map,heads:new Map,...t?{history:new Map}:{},revision:Z("[]"),diagnostics:{pending:0,invalid:0,unsupported:0,conflicts:[]}}}function vi(t,e){try{return br(e,t.deviceId)}catch{t.redactionReceipts??=yo(t.db,t.receiptRowIds);let r=t.redactionReceipts.get(String(e.id));if(!r)return Ye;try{return br(e,t.deviceId,{redactionReceipt:r})}catch{return Ye}}}function Mi(t,e,r){if(!$t(e.list_name))return Ur;let n=vi(t,e);return n===Ye?Ye:n?n.unsupported?Ci:n.record==="entry"?p_(n,r,t.validateValue):n.record==="manifest"?{record:"manifest",batch:n.batch,writer:n.writer,part:n.part,hash:n.hash,refs:n.refs.map(s=>C(s))}:{record:"commit",batch:n.batch,writer:n.writer,count:n.count,hash:n.hash,parts:n.parts}:Ur}function wi(t,e,r,n,s=new Map){let o=new Map,i=new Map,c=r?new Map:void 0,a={pending:0,invalid:0,unsupported:0,conflicts:[]},d=l=>{let p=n.get(l)??s.get(l);if(!p){let h=e.reread(l.source);if(p=h?vi(e,h):Ye,p===Ye||p?.record!=="entry"||p.hash!==l.hash||p.revision!==l.revision||p.batch!==l.batch||p.writer!==l.writer||p.kind!==l.kind||p.key!==l.key)throw new xr(l.source)}return(!l.imageHead||e.reviewStack==null||e.reviewStack==="full")&&n.set(l,p),p},u=new Map;for(let l of t){if(l===Ur)continue;if(l===Ye){a.invalid++;continue}if(l===Ci){a.unsupported++;continue}let p=C([l.writer,l.batch]),h=u.get(p);h||(h={entries:new Map,manifests:new Map,commits:new Map,invalid:!1},u.set(p,h));let N=l.record==="entry"?h.entries:l.record==="manifest"?h.manifests:h.commits,b=l.record==="entry"?ce(l.kind,l.key):l.record==="manifest"?l.part:l.hash,L=N.get(b),g=S=>C(S.record==="entry"?d(S):S);L&&g(L)!==g(l)&&(h.invalid=!0),N.set(b,l)}let _=new Map;for(let l of u.values()){if(l.invalid||l.commits.size>1){a.invalid++;continue}let p=[...l.commits.values()][0];if(!p){a.pending++;continue}let h=[],N=!1,b=!1,L;for(let g=0;g<p.parts.length;g++){let S=l.manifests.get(g);if(!S){N=!0;break}if(S.hash!==p.parts[g]){b=!0;break}for(let R of S.refs){L??=new Map([...l.entries.values()].map(T=>[T.ref,T]));let D=L.get(R);if(!D){let{kind:T,key:m}=JSON.parse(R);l.entries.has(ce(T,m))?b=!0:N=!0;break}h.push(D)}}if(b){a.invalid++;continue}if(N){a.pending++;continue}if(h.length!==p.count||l.entries.size!==p.count||l.manifests.size!==p.parts.length||new Set(h.map(g=>ce(g.kind,g.key))).size!==h.length){a.invalid++;continue}if(e.validateValue&&!h.every(g=>g.valid)){a.invalid++;continue}for(let g of h){if(e.reviewStack==="exclude"&&Me(g.kind)||e.excludeFeed&&Ee(g.kind))continue;let S=ce(g.kind,g.key);_.has(S)||_.set(S,[]),_.get(S).push(g)}}for(let[l,p]of[..._].sort(([h],[N])=>lt(h,N))){p.sort((g,S)=>xt(g.revision,S.revision)||lt(g.writer,S.writer)||lt(g.batch,S.batch));let h=p.at(-1),N=p.filter(g=>g.revision===h.revision),b=g=>{if(e.reviewStack==="metadata"&&g.imageHead)return{kind:g.kind,key:g.key,value:null,valueOmitted:!0,sourceId:typeof g.source=="object"?g.source.id:g.source,revision:g.revision,writer:g.writer,hash:g.hash,batchId:g.batch,...g.imageHead};let S=d(g);return{...e.sourceId?{sourceId:e.sourceId(g)}:{},kind:S.kind,key:S.key,value:S.value,deleted:S.deleted,revision:S.revision,writer:S.writer,hash:S.hash,batchId:S.batch,base:S.base,valueHash:De(S.kind,S.key,S.value,S.deleted)}},L=N.map(b);if(i.set(l,L),c&&h.kind==="group"){let g=p.slice(0,-L.length).map(b);c.set(l,g.concat(L.map(S=>({...S}))))}new Set(N.map(g=>g.hash)).size>1&&!Or(h.kind)&&a.conflicts.push({kind:h.kind,key:h.key,revision:h.revision,writers:[...new Set(N.map(g=>g.writer))].sort()}),o.set(l,{...L.at(-1)})}a.conflicts.sort((l,p)=>lt(ce(l.kind,l.key),ce(p.kind,p.key)));let E=Z(C([...o].sort(([l],[p])=>lt(l,p)).map(([l,p])=>[l,p.revision,p.writer,p.hash,p.valueHash,i.get(l).map(h=>[h.hash,h.valueHash]).sort((h,N)=>lt(C(h),C(N)))])));return{records:o,heads:i,...c?{history:c}:{},revision:E,diagnostics:a}}function p_(t,e,r){let n=!0;if(r)try{n=r(t.kind,t.key,t.value,t.deleted,t.writer)===!0}catch{n=!1}return{record:"entry",kind:t.kind,key:t.key,revision:t.revision,writer:t.writer,batch:t.batch,hash:t.hash,ref:C(Ir(t)),valid:n,source:e,...t.kind==="stack-part"&&Dr(t.key)?{imageHead:{base:t.base,deleted:t.deleted,valueHash:De(t.kind,t.key,t.value,t.deleted)}}:{}}}var Li=new WeakMap,m_=t=>`${t.query("PRAGMA data_version").get().data_version}:${t.query("SELECT total_changes() AS changes").get().changes}`;function ki(t,{deviceId:e,project:r,updates:n,now:s=Date.now(),validateValue:o,reader:i,readState:c}){if(Bt(e),i!==void 0){let a=Li.get(i);if(!a||a.db!==t||a.deviceId!==e||a.validateValue!==(o??null))throw new TypeError("Shared My Work: the reader reads another database, device or validator");if(a.excludeFeed&&Array.isArray(n)&&n.some(d=>Ee(d.kind)))throw new TypeError("Shared My Work: the reader excludes feed updates");if(a.reviewStack==="exclude"&&Array.isArray(n)&&n.some(d=>Me(d.kind)))throw new TypeError("Shared My Work: the reader excludes review stack updates")}if(c!==void 0){let a=i===void 0?null:Li.get(i),d=a?.lastInTransaction;if(!d||!t.inTransaction||c!==d.state||m_(t)!==d.mark)throw new TypeError("Shared My Work: readState must be what this reader returned in the open transaction, with nothing written since");a.lastInTransaction=null}if(typeof r!="string"||!r.trim()||r.length>1024)throw new TypeError("Shared My Work: invalid project");if(!Array.isArray(n)||n.length>se)throw new RangeError("Shared My Work: too many updates");if(!Number.isSafeInteger(s)||s<0||!Number.isFinite(new Date(s).getTime()))throw new TypeError("Shared My Work: invalid timestamp");return t.transaction(()=>{let a=c??Oi(t,e,n,o)??(i?i():Bn(t,{deviceId:e,validateValue:o,reviewStack:"metadata",excludeFeed:!n.some(p=>Ee(p.kind))})),d=(0,yi.randomUUID)(),u=[],_=new Set;for(let p of n){let h=nt(p.kind,p.key);if(_.has(h))throw new TypeError("Shared My Work: duplicate update");_.add(h);let N=a.records.get(h);if(Object.hasOwn(p,"expectedHash")&&p.expectedHash!==(N?.hash??null))throw new Error("Shared My Work: changed since read");let b=p.deleted===!0,L=b?null:Co(p.value);if(o&&o(p.kind,p.key,L,b,e)!==!0)throw new TypeError("Shared My Work: invalid object value");let g;if(p.kind==="feed-seen"){if(b||!L)throw new TypeError("Shared My Work: invalid seen position");if(g=L.seenRevision,N&&xt(g,N.revision)<=0)continue}let S=a.diagnostics.conflicts.some(R=>ce(R.kind,R.key)===h);if(!(!S&&(N?.valueHash??N?.hash)===De(p.kind,p.key,L,b))&&!(!N&&b)){if(S&&!Object.hasOwn(p,"expectedHash"))throw new Error("Shared My Work: unresolved conflict requires expectedHash");u.push(lo({batchId:d,writer:e,kind:p.kind,key:p.key,revision:g??et(N?.revision??"0"),base:N?.hash??null,value:L,deleted:b}))}}if(!u.length)return{changed:0,rowIds:[],batchId:null};let E=Eo(u,{batchId:d,writer:e});for(let p of E)bo(p.fields,r);let l=t.prepare("INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?)");try{let p=E.map(h=>Number(l.run(r,h.listName,C(h.fields),new Date(s).toISOString(),s).lastInsertRowid));return Ni(t,e),{changed:u.length,rowIds:p,batchId:d}}finally{l.finalize()}})()}function f_(t,e,r,n){return!!t.query(`SELECT 1 FROM user_prompts p WHERE p.id=? AND p.session_db_id IS NOT NULL
    AND (? IS NULL OR p.session_db_id=?) AND p.created_at_epoch<=?
    AND NOT EXISTS (SELECT 1 FROM user_prompts n WHERE n.session_db_id=p.session_db_id AND n.id!=p.id
      AND n.created_at_epoch BETWEEN p.created_at_epoch AND ?)
    AND NOT EXISTS (SELECT 1 FROM private_prompt_turns t WHERE t.session_db_id=p.session_db_id
      AND t.created_at_epoch BETWEEN p.created_at_epoch AND ?)
    AND NOT EXISTS (SELECT 1 FROM library_erased_turns e WHERE e.session_db_id=p.session_db_id
      AND e.created_at_epoch BETWEEN p.created_at_epoch AND ?)`).get(e,n??null,n??null,r,r,r,r)}function Ui(t,e){for(let r=0;r<e.length;r+=se)ki(t,{deviceId:e[r].writer,project:"__my_work__",validateValue:zt,updates:e.slice(r,r+se).map(({key:n})=>({kind:"feed-asset",key:n,deleted:!0}))})}function Fr(t,e,r,n){if(e===null)return;let s=t.query(`
    SELECT h.key,h.writer FROM sdk_sessions s JOIN deliverables d
      ON d.content_session_id=s.content_session_id AND d.platform_source=s.platform_source
    JOIN library_source_refs r ON r.deliverable_id=d.id
    JOIN library_output_details o ON o.deliverable_id=d.id
    JOIN user_prompts p ON p.id=o.prompt_id
    JOIN work_feed_heads h ON h.key=r.asset_id AND h.kind='feed-asset' AND h.deleted=0
    JOIN library_local_identity l ON l.singleton=1 AND l.device_id=h.writer
    WHERE s.id=? AND d.occurred_at_epoch>=? AND p.created_at_epoch<=? AND p.id IS NOT ?
  `).all(e,r,r,n??null);Ui(t,s)}function Gn(t){let e=t.query("SELECT device_id FROM library_local_identity WHERE singleton=1").get(),r=t.query("SELECT 1 FROM library_prompt_grant_checks WHERE device_id=?");r.get(e.device_id)||t.transaction(()=>{if(r.get(e.device_id))return;let n=t.query(`
      SELECT h.key,h.writer,d.id,o.prompt_id AS prompt,r.event_at AS at,s.id AS session
      FROM library_output_details o JOIN deliverables d ON d.id=o.deliverable_id
      JOIN sdk_sessions s ON s.content_session_id=d.content_session_id AND s.platform_source=d.platform_source
      JOIN library_source_refs r ON r.deliverable_id=d.id
      JOIN work_feed_heads h ON h.kind='feed-asset' AND h.key=r.asset_id AND h.deleted=0 AND h.writer=?
      WHERE d.id>? ORDER BY d.id LIMIT ?`),s=0;for(;;){let o=n.all(e.device_id,s,se);if(!o.length)break;Ui(t,o.filter(i=>!f_(t,i.prompt,i.at,i.session))),s=o[o.length-1].id}t.query("INSERT INTO library_prompt_grant_checks(device_id) VALUES (?)").run(e.device_id)}).immediate()}var T_=new Set,g_=0;function xe(t,e,r="additive",n){g_++;for(let s of T_)s({scope:t,reason:e,kind:r,...n?{changes:n}:{}})}var Es=require("bun:sqlite"),At=require("crypto");var xi=require("node:crypto");function Fi(t,e,r,n){return"history-"+(0,xi.createHash)("sha256").update(JSON.stringify([t,e,r,n])).digest("hex")}function Pi(t,e){return e===t||e.startsWith(t+"-")}function pe(t){let e=t.projects?.length?t.projects:t.project?[t.project]:[];return[...new Set(e.filter(r=>r.trim().length>0))]}function me(t,e,r){let n=e.map(()=>"?").join(",");return r.includeMerged?{sql:`(${t}.project COLLATE NOCASE IN (${n}) OR ${t}.merged_into_project COLLATE NOCASE IN (${n}))`,params:[...e,...e]}:{sql:`${t}.project COLLATE NOCASE IN (${n})`,params:[...e]}}function Zt(t){return t.replace(/[A-Z]/g,e=>e.toLowerCase())}function er(t,e,{includeStoredSpellings:r=!0}={}){let n=pe({projects:e});return n.length===0?[]:t.transaction(()=>{let s=new Set(n),o=new Set(n.map(Zt));for(;;){let i=!1;for(let c of S_(t,[...s],r)){let a=Zt(c);(r||!o.has(a))&&s.add(c),o.has(a)||(o.add(a),i=!0)}if(!i)return[...s]}})()}function S_(t,e,r){let n=e.map((i,c)=>`?${c+1}`).join(","),s=r?[`SELECT DISTINCT project AS key FROM sdk_sessions WHERE project COLLATE NOCASE IN (${n})`,`SELECT DISTINCT project FROM observations WHERE project COLLATE NOCASE IN (${n})`,`SELECT DISTINCT merged_into_project FROM observations WHERE merged_into_project COLLATE NOCASE IN (${n})`,`SELECT DISTINCT project FROM session_summaries WHERE project COLLATE NOCASE IN (${n})`,`SELECT DISTINCT merged_into_project FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${n})`]:[];s.push(`SELECT candidates.key FROM (
        SELECT DISTINCT project AS key FROM observations WHERE merged_into_project COLLATE NOCASE IN (${n})
        UNION
        SELECT DISTINCT project AS key FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${n})
      ) candidates
      WHERE candidates.key COLLATE NOCASE NOT IN (${n})
        AND NOT EXISTS (
        SELECT 1 FROM observations
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM observations WHERE merged_into_project COLLATE NOCASE IN (${n})
        )
      ) AND NOT EXISTS (
        SELECT 1 FROM session_summaries
        WHERE project COLLATE NOCASE = candidates.key AND rowid NOT IN (
          SELECT rowid FROM session_summaries WHERE merged_into_project COLLATE NOCASE IN (${n})
        )
      )`);let o=t.prepare(s.join(" UNION "));try{return o.all(...e).map(c=>c.key)}finally{o.finalize()}}function tr(t,e,r){let n=pe(e);if(n.length>0)return me(t,n,r);if(e.viewerSearch)return{sql:`${t}.project != ?`,params:[Oe]}}function Xn(t,e){let r=e.viewerSearch?er(t,pe(e)):e.projects;return tr("s",{...e,projects:r},{includeMerged:!1})}var rr=1e12;function fe(t){return`CASE WHEN ${t} < ${rr} THEN ${t} * 1000 ELSE ${t} END`}var qn=fe("up.created_at_epoch"),$i=`(${qn} + ${1e4})`;function Hi(t){let e=t==="seconds",r=e?`(${qn} / 1000.0)`:qn,n=e?`(${$i} / 1000.0)`:$i;return`
    SELECT 1
    FROM user_prompts duplicate
    WHERE duplicate.native_prompt_id IS NULL
      AND duplicate.session_db_id = up.session_db_id
      AND duplicate.prompt_text = up.prompt_text
      AND duplicate.created_at_epoch ${e?"<":">="} ${rr}
      AND duplicate.created_at_epoch BETWEEN ${r} AND ${n}
      AND (duplicate.created_at_epoch > ${r} OR duplicate.id > up.id)`}var nr=`
  (up.native_prompt_id IS NOT NULL OR NOT EXISTS (
    ${Hi("milliseconds")}
    UNION ALL
    ${Hi("seconds")}
  ))
`;var R_={hasToolError:!1,validationIssueCount:0};function A_(t){let e=t;if(typeof e=="string"){if(!e.trim())return null;try{e=JSON.parse(e)}catch{return null}}return e===null||typeof e!="object"||Array.isArray(e)?null:e}function N_(t){return typeof t=="number"&&Number.isSafeInteger(t)&&t>0?t:0}function Kn(t){let e=`${t}.metadata`,r=`json_extract(${e}, '$.validationIssueCount')`;return`(CASE WHEN json_valid(${e}) THEN (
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
  ) ELSE 0 END)`}function Vn(t){let e=A_(t);if(!e)return{...R_};let r=Array.isArray(e.validationIssues)?e.validationIssues.length:0,n=r>0?r:N_(e.validationIssueCount);return{hasToolError:e.is_error===!0||n>0,validationIssueCount:n}}var Pr=require("crypto");function Yn(t){return typeof t=="string"&&t.trim()!==""}function Bi(t,e,r){let n=[t||"",e||"",r||""];return n.some(s=>s.includes("\0"))?"tuple-"+(0,Pr.createHash)("sha256").update(JSON.stringify(n)).digest("hex"):Jn(t,e,r)}function Jn(t,e,r){return(0,Pr.createHash)("sha256").update([t||"",e||"",r||""].join("\0")).digest("hex").slice(0,16)}function Wi(t){if(typeof t!="string")return t??[];try{return JSON.parse(t)}catch{return t}}function Et(t,e){return"details-"+(0,Pr.createHash)("sha256").update(JSON.stringify([t,e.type,e.subtitle??null,Wi(e.facts),Wi(e.concepts)])).digest("hex")}function zn(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e:[String(e)]}catch(e){return f.debug("DB","File list is not JSON; treating value as a single path",{value:t},e instanceof Error?e:new Error(String(e))),[t]}}function ji(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(r=>typeof r=="string"&&r.length>0):[]}catch{return[]}}function Gi(t,e,r,n){t.prepare("DELETE FROM observation_files WHERE observation_id = ?").run(e);let s=new Set([...ji(r),...ji(n)]);if(s.size===0)return;let o=t.prepare("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of s)o.run(i,e)}function Xi(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(r=>typeof r=="string"&&r.length>0):[]}catch{return[]}}function Qn(t=new Date){return t.toISOString().slice(0,10)}function qi(t,e=new Date,r=10){let n=Qn(e);if(t.includes(n))return t;let s=[...t,n];return s.length>r?s.slice(s.length-r):s}function Ki(t){let e=Qn(new Date(t));return{dates:JSON.stringify([e]),lastReinforced:e}}function pt(t,e,r=new Date){let n=t.prepare("SELECT reinforcement_dates FROM observations WHERE id = ?").get(e);if(!n)return!1;let s=Xi(n.reinforcement_dates),o=qi(s,r);return o===s?!1:(t.prepare("UPDATE observations SET reinforcement_dates = ?, last_reinforced = ? WHERE id = ?").run(JSON.stringify(o),o[o.length-1],e),!0)}var Ji=require("crypto");var y="claude";function O_(t){return t.trim().toLowerCase().replace(/\s+/g,"-")}function v(t){if(!t)return y;let e=O_(t);return e?e==="transcript"||e.includes("codex")?"codex":e.includes("cursor")?"cursor":e.includes("claude")?"claude":e.includes("kimi")?"kimi":e==="pi-mono"?"pi":e==="agy"||e==="antigravity"||e.startsWith("antigravity-")?"antigravity-cli":e:y}function Vi(t){let e=["claude","codex","antigravity-cli","cursor","kimi"];return[...t].sort((r,n)=>{let s=e.indexOf(r),o=e.indexOf(n);return s!==-1||o!==-1?s===-1?1:o===-1?-1:s-o:r.localeCompare(n)})}var I_=new Set(["dumb_search","claude_mem_search","claude_mem_timeline","claude_mem_get_observations","mem_search","search","timeline","get_observations","get_summaries","get_tool_uses","session_start_context","observation_search","observation_context","memory_search","memory_context","get_review_stack","import_review_cards"]);function b_(t){if(!t.startsWith("mcp__"))return null;let e=t.split("__");if(e.length<3)return null;let r=e[1].toLowerCase();return!r.includes("claude-mem")&&!r.includes("claude_mem")&&!r.includes("mcp-search")&&!r.includes("mcp_search")&&!r.includes("cmem")?null:e.slice(2).join("__")}function Zn(t){if(!t)return!1;if(t.startsWith("memory_")||t==="claude_mem_search"||t==="claude_mem_timeline"||t==="claude_mem_get_observations"||t==="dumb_search"||t==="mem_search"||t==="get_summaries"||t==="get_review_stack"||t==="import_review_cards")return!0;let e=b_(t);return e!==null&&I_.has(e)}var L_=64*1024;function Yi(t,e=L_){let r=Buffer.byteLength(t,"utf8");if(r<=e)return t;let n=Buffer.allocUnsafe(e),s=n.write(t,"utf8");return`${n.subarray(0,s).toString("utf8")}\u2026[truncated: ${r} bytes]`}function y_(t,e,r){return(0,Ji.createHash)("sha256").update(t||"").update("\0").update(e||"").update("\0").update(r||"").digest("hex").slice(0,16)}function zi(t){t.run(`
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
  `),t.transaction(()=>{let e=t.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_uses'").get(),r=/UNIQUE\s*\(\s*content_session_id\s*,\s*tool_use_id\s*\)/i;if(!r.test(e.sql))return;let n=t.query(`SELECT sql FROM sqlite_master
      WHERE tbl_name = 'tool_uses' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all(),s=t.query("SELECT seq FROM sqlite_sequence WHERE name = 'tool_uses'").get();t.run(e.sql.replace(/^CREATE TABLE\s+(?:"tool_uses"|tool_uses)\s*\(/i,"CREATE TABLE tool_uses_platform_new (").replace(r,"UNIQUE(platform_source, content_session_id, tool_use_id)")),t.run("INSERT INTO tool_uses_platform_new SELECT * FROM tool_uses"),t.run("DROP TABLE tool_uses"),t.run("ALTER TABLE tool_uses_platform_new RENAME TO tool_uses");for(let o of n)t.run(o.sql);s&&t.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tool_uses'",[s.seq])}).immediate(),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project ON tool_uses(project)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_project_nocase_created ON tool_uses(project COLLATE NOCASE, created_at_epoch DESC, id DESC)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_memory_session ON tool_uses(memory_session_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_content_session ON tool_uses(content_session_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_session_db_id ON tool_uses(session_db_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_tool_name ON tool_uses(tool_name)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_created_at_epoch ON tool_uses(created_at_epoch)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_observation_id ON tool_uses(observation_id)"),t.run("CREATE INDEX IF NOT EXISTS idx_tool_uses_or_generation_id ON tool_uses(or_generation_id)")}function Qi(t,e){if(!e.toolUseId||!e.contentSessionId||!e.toolName||Zn(e.toolName))return null;let r=e.createdAtEpoch??Date.now(),n=new Date(r).toISOString(),s=y_(e.toolName,e.toolInput,e.toolResponse),o=e.toolInput!=null?Yi(e.toolInput):null,i=e.toolResponse!=null?Yi(e.toolResponse):null,c=t.prepare(`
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
  `).all(e.toolUseId,e.contentSessionId,e.memorySessionId??null,e.sessionDbId??null,e.project??"",v(e.platformSource),e.toolName,o,i,e.cwd??null,e.promptNumber??null,e.agentType??null,e.agentId??null,e.orGenerationId??null,e.orSessionId??null,s,n,r)[0]??null;return c?c.id:null}function Zi(t,e){let r=e.toolUseIds.filter(o=>typeof o=="string"&&o.length>0);if(r.length===0)return 0;let n=r.map(()=>"?").join(","),s=t.prepare(`
    UPDATE tool_uses
    SET observation_id = COALESCE(observation_id, ?),
        memory_session_id = CASE WHEN observation_id IS NULL
          THEN COALESCE(?, memory_session_id)
          ELSE COALESCE(memory_session_id, ?)
        END
    WHERE content_session_id = ?
      AND platform_source = ?
      AND tool_use_id IN (${n})
      AND (observation_id IS NULL OR observation_id = ?)
  `).run(e.observationId,e.memorySessionId??null,e.memorySessionId??null,e.contentSessionId,v(e.platformSource),...r,e.observationId);return Number(s.changes??0)}function ea(t){return t?{clause:`COALESCE(NULLIF(platform_source, ''), '${y}') = ?`,param:v(t)}:null}var C_=100;function ta(t,e,r={}){let n=[],s=[];for(let _ of e){if(typeof _=="number"&&Number.isInteger(_)){n.push(_);continue}if(typeof _=="string"&&_.trim().length>0){let E=Number(_);Number.isInteger(E)&&String(E)===_.trim()&&n.push(E),s.push(_.trim())}}if(n.length===0&&s.length===0)return[];let o=[],i=[];n.length>0&&(o.push(`id IN (${n.map(()=>"?").join(",")})`),i.push(...n)),s.length>0&&(o.push(`tool_use_id IN (${s.map(()=>"?").join(",")})`),i.push(...s));let c=[`(${o.join(" OR ")})`],a=pe(r);if(a.length){let _=me("tool_uses",a,{includeMerged:!1});c.push(_.sql),i.push(..._.params)}r.contentSessionId&&(c.push("content_session_id = ?"),i.push(r.contentSessionId));let d=ea(r.platformSource);d&&(c.push(d.clause),i.push(d.param));let u=r.limit&&r.limit>0?Math.floor(r.limit):C_;return t.prepare(`
    SELECT * FROM tool_uses
    WHERE ${c.join(" AND ")}
    ORDER BY created_at_epoch DESC
    LIMIT ${u}
  `).all(...i)}function ra(t,e={}){return sa(t,e,"*")}function na(t,e={}){return sa(t,e,`
    id, tool_use_id, tool_name, project, content_session_id, memory_session_id,
    platform_source, agent_id, agent_type, observation_id, or_generation_id,
    or_session_id, prompt_number, created_at, created_at_epoch,
    COALESCE(length(CAST(tool_input AS BLOB)), 0) AS tool_input_bytes,
    COALESCE(length(CAST(tool_response AS BLOB)), 0) AS tool_response_bytes
  `)}function sa(t,e,r){let n=[],s=[];if(e.project&&(n.push("project COLLATE NOCASE = ?"),s.push(e.project)),e.contentSessionId&&(n.push("content_session_id = ?"),s.push(e.contentSessionId)),e.memorySessionId&&(n.push("memory_session_id = ?"),s.push(e.memorySessionId)),typeof e.sessionDbId=="number"&&(n.push("session_db_id = ?"),s.push(e.sessionDbId)),e.toolName){let u=Array.isArray(e.toolName)?e.toolName:[e.toolName];u.length>0&&(n.push(`tool_name IN (${u.map(()=>"?").join(",")})`),s.push(...u))}e.agentId&&(n.push("agent_id = ?"),s.push(e.agentId));let o=ea(e.platformSource);o&&(n.push(o.clause),s.push(o.param)),typeof e.dateStart=="number"&&(n.push("created_at_epoch >= ?"),s.push(e.dateStart)),typeof e.dateEnd=="number"&&(n.push("created_at_epoch <= ?"),s.push(e.dateEnd));let i=n.length>0?`WHERE ${n.join(" AND ")}`:"",c=e.orderBy==="date_asc"?"ASC":"DESC",a=Math.min(Math.max(Math.floor(e.limit??50),1),500),d=Math.max(Math.floor(e.offset??0),0);return t.prepare(`
    SELECT ${r} FROM tool_uses
    ${i}
    ORDER BY created_at_epoch ${c}, id ${c}
    LIMIT ${a} OFFSET ${d}
  `).all(...s)}function oa(t,e={}){let r=[],n=[];e.project&&(r.push("project COLLATE NOCASE = ?"),n.push(e.project)),e.contentSessionId&&(r.push("content_session_id = ?"),n.push(e.contentSessionId)),e.agentId&&(r.push("agent_id = ?"),n.push(e.agentId)),typeof e.dateStart=="number"&&(r.push("created_at_epoch >= ?"),n.push(e.dateStart)),typeof e.dateEnd=="number"&&(r.push("created_at_epoch <= ?"),n.push(e.dateEnd));let s=r.length>0?`WHERE ${r.join(" AND ")}`:"";return t.prepare(`
    SELECT tool_name, COUNT(DISTINCT tool_use_id) AS uses
    FROM tool_uses
    ${s}
    GROUP BY tool_name
    ORDER BY uses DESC, tool_name ASC
  `).all(...n)}var ia=`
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
  `,es=`CREATE TABLE IF NOT EXISTS deliverable_review_files (
    deliverable_id INTEGER PRIMARY KEY REFERENCES deliverables(id) ON DELETE CASCADE,
    card_key TEXT NOT NULL UNIQUE,
    preview_due INTEGER
  )`;function D_(t){if(!t.query("PRAGMA table_info(deliverables)").all().some(s=>s.name==="bucket_path"&&s.notnull))return;let r=t.query("SELECT seq FROM sqlite_sequence WHERE name='deliverables'").get();t.exec(es),t.exec(`
    CREATE TEMP TABLE migrate_deliverable_reviews AS SELECT * FROM deliverable_review_files;
    DROP TABLE deliverable_review_files;
    ALTER TABLE deliverables RENAME TO migrate_deliverables;
  `),t.exec(ia);let n="id, project, content_session_id, platform_source, agent_id, title, kind, source_path, bucket_path, bytes, sha256, declared, list_name, field, tool_use_id, occurred_at_epoch, created_at, created_at_epoch";t.exec(`INSERT INTO deliverables (${n}) SELECT ${n} FROM migrate_deliverables`),t.exec("DROP TABLE migrate_deliverables"),r&&t.query("UPDATE sqlite_sequence SET seq=max(seq,?) WHERE name='deliverables'").run(r.seq),t.exec(es),t.exec("INSERT INTO deliverable_review_files SELECT * FROM temp.migrate_deliverable_reviews"),t.exec("DROP TABLE temp.migrate_deliverable_reviews")}function aa(t){t.transaction(()=>v_(t)).immediate()}function v_(t){if(D_(t),t.run(`CREATE TABLE IF NOT EXISTS remote_deliverable_reviews (
    platform_source TEXT NOT NULL, content_session_id TEXT NOT NULL, card_key TEXT PRIMARY KEY
  )`),t.run("CREATE INDEX IF NOT EXISTS idx_remote_deliverable_reviews_session ON remote_deliverable_reviews(platform_source, content_session_id)"),t.exec(ia),t.exec(`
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
      SELECT substr(k, ?) FROM sync_state WHERE k GLOB ? AND v='1'`).run(r.length+1,r+"*"),t.query("DELETE FROM sync_state WHERE k GLOB ? AND v='1'").run(r+"*")}let e=t.query("PRAGMA table_info(library_output_details)").all();e.some(r=>r.name==="focus_grant")||t.exec("ALTER TABLE library_output_details ADD COLUMN focus_grant TEXT"),e.some(r=>r.name==="request_revision")||(t.exec("ALTER TABLE library_output_details ADD COLUMN request_revision TEXT"),t.exec("ALTER TABLE library_output_details ADD COLUMN request_hash TEXT")),t.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_deliverables_occurrence ON deliverables(platform_source, content_session_id, source_event_id, output_slot, asset_version) WHERE source_event_id IS NOT NULL"),t.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_deliverables_session_copy ON deliverables(platform_source, content_session_id, bucket_path)"),t.run("CREATE INDEX IF NOT EXISTS idx_deliverables_project ON deliverables(project COLLATE NOCASE, created_at_epoch)"),t.run("CREATE INDEX IF NOT EXISTS idx_deliverables_created ON deliverables(created_at_epoch DESC)"),t.exec(es),t.run("CREATE INDEX IF NOT EXISTS idx_deliverable_review_previews ON deliverable_review_files(preview_due) WHERE preview_due IS NOT NULL"),t.run("CREATE TABLE IF NOT EXISTS deliverable_review_backfill (singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_id INTEGER NOT NULL)")}function ca(t,e){let r=e.createdAtEpoch??Date.now(),n=t.prepare(`
    INSERT OR IGNORE INTO deliverables (
      project, content_session_id, platform_source, agent_id, title, kind, source_path, bucket_path, bytes, sha256,
      declared, list_name, field, tool_use_id, occurred_at_epoch, created_at, created_at_epoch
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(e.project,e.contentSessionId,e.platformSource,e.agentId??null,e.title,e.kind,e.sourcePath,e.bucketPath,e.bytes,e.sha256,e.declared?1:0,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,new Date(r).toISOString(),r);if(n.changes>0){let o=Number(n.lastInsertRowid);return f.debug("DB","Deliverable recorded",{id:o,project:e.project,bucketPath:e.bucketPath}),{id:o,inserted:!0}}return e.declared&&t.prepare(`
      UPDATE deliverables SET declared = 1, title = ?, kind = ?, agent_id = ?,
        source_path = ?, list_name = ?, field = ?, tool_use_id = ?, occurred_at_epoch = ?
      WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ? AND declared = 0
    `).run(e.title,e.kind,e.agentId??null,e.sourcePath,e.listName??null,e.field??null,e.toolUseId??null,e.occurredAtEpoch,e.platformSource,e.contentSessionId,e.bucketPath),{id:t.prepare("SELECT id FROM deliverables WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ?").get(e.platformSource,e.contentSessionId,e.bucketPath)?.id??0,inserted:!1}}function da(t,e){return!Number.isSafeInteger(e)||e<1?null:t.prepare("SELECT * FROM deliverables WHERE id = ? AND bucket_path IS NOT NULL AND source_path IS NOT NULL AND bytes IS NOT NULL AND sha256 IS NOT NULL").get(e)??null}function ua(t,e){let r=o=>o.replace(/[A-Z]/g,i=>i.toLowerCase()),n=new Set(e.map(r)),s=e.at(-1);return t.map(o=>s&&n.has(r(o.project))?{...o,scope_project:s}:o)}function _a(t){t.run(`
    CREATE TABLE IF NOT EXISTS work_state_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      list_name TEXT NOT NULL,
      fields TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `),t.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_project ON work_state_entries(project COLLATE NOCASE, list_name, id)"),M_(t),t.exec(`CREATE INDEX IF NOT EXISTS work_feed_decisions_recent ON work_state_entries(list_name,created_at_epoch DESC,id DESC)
    WHERE list_name IN ('my-focus','my-rules','owner-goals');
    CREATE INDEX IF NOT EXISTS work_feed_decisions_by_task ON work_state_entries(list_name,json_extract(fields,'$.task'),created_at_epoch DESC)
    WHERE list_name IN ('my-focus','my-rules','owner-goals') AND json_valid(fields);`),Wo(t)}function M_(t){let e=new Set(t.query("PRAGMA table_info(work_state_entries)").all().map(r=>r.name));e.has("synced_at")||t.run("ALTER TABLE work_state_entries ADD COLUMN synced_at INTEGER"),e.has("origin_device_id")||t.run("ALTER TABLE work_state_entries ADD COLUMN origin_device_id TEXT"),e.has("origin_local_id")||t.run("ALTER TABLE work_state_entries ADD COLUMN origin_local_id TEXT"),e.has("sync_rev")||t.run("ALTER TABLE work_state_entries ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'"),t.run("CREATE INDEX IF NOT EXISTS idx_work_state_entries_unsynced ON work_state_entries(id) WHERE synced_at IS NULL"),t.run(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_work_state_entries_origin
    ON work_state_entries(origin_device_id, origin_local_id)
    WHERE origin_device_id IS NOT NULL
  `)}function la(t,e){let r=e.createdAtEpoch??Date.now(),n=t.prepare(`
    INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?)
  `).run(e.project,e.listName,JSON.stringify(e.fields),new Date(r).toISOString(),r),s=Number(n.lastInsertRowid);return f.debug("DB","Work state entry appended",{id:s,project:e.project,listName:e.listName}),s}function Ea(t,e,r,n=""){if(e.length===0||$t(r))return[];let s=e.map(()=>"?").join(", "),o=r===void 0?"":" AND list_name = ?",i=t.prepare(`
    SELECT id, project, list_name, fields, created_at_epoch
    FROM work_state_entries
    WHERE project COLLATE NOCASE IN (${s})${o}
      AND NOT (
        list_name GLOB '__my_work_v[0-9]*:*'
        AND substr(list_name, 12, instr(substr(list_name, 12), ':') - 1) NOT GLOB '*[^0-9]*'
      )
    ORDER BY created_at_epoch, COALESCE(origin_device_id, ?), COALESCE(CAST(origin_local_id AS INTEGER), id)
  `);try{return i.all(...e,...r===void 0?[]:[r],n).map(a=>({...a,fields:JSON.parse(a.fields)}))}finally{i.finalize()}}var fa=require("crypto");function sr(t){let e=(t??"").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s]/gu," ").replace(/\s+/g," ").trim();return/[\p{L}\p{N}]/u.test(e)?e:""}function ts(t,e){let r=sr(t);if(!r||r!==sr(e))return!1;let n=s=>((s??"").normalize("NFC").toLowerCase().trim().replace(/^__([\s\S]*\s[\s\S]*)__$/u,"$1").match(/!==?|[\p{L}\p{N}\p{M}._/\\:@#=<>+~-]+/gu)??[]).map(o=>/^(?:\.+)$|[/\\]\.+$/u.test(o)?o:o.replace(/\.+$/u,"")).filter(o=>/^(?:\.+|[<>=]+|!==?)$/u.test(o)||/[/\\]/.test(o)||/[\p{L}\p{N}]/u.test(o)&&(/[._@#=<>+~]/.test(o)||/[\p{L}\p{N}\p{M}]:+[\p{L}\p{N}\p{M}]/u.test(o)||/^[a-z]:$/u.test(o)));return JSON.stringify(n(t))===JSON.stringify(n(e))}function mt(t){return(t??"").toLowerCase().trim().split(/\s+/).filter(Boolean)}var pa=!1;function Ae(t,...e){return typeof t.iterate=="function"?t.iterate(...e):(pa||(pa=!0,f.warn("DB","bun:sqlite lacks Statement.iterate(); falling back to .all()",{bunVersion:typeof Bun<"u"?Bun.version:"unknown",requiredBunVersion:">=1.1.31",impact:"rows are materialized in memory; upgrade Bun to restore streaming"})),t.all(...e))}function or(t){return t<1e12?t*1e3:t}function rs(t,e){return Math.log(1+e/(t+.5))}function ma(t,e){return r=>rs(t(r),e)}function ft(t,e){return!!t&&!!e}function ir(t,e,r,n=!1){let s=sr(r);if(s==="")return null;let o=v(e),i=n?"subagent":"main";return(0,fa.createHash)("sha256").update(`${t}\0${o}\0${i}\0${s}`).digest("hex").slice(0,32)}function Ta(t,e,r,n){if(r===null)return null;let s=t.prepare(`SELECT id, title, occurrence_count, created_at_epoch FROM observations WHERE project = ? AND title_norm_key = ? ORDER BY ${fe("created_at_epoch")} ASC, id ASC`);try{for(let o of Ae(s,e,r)){let i=o;if(ts(n,i.title))return{id:i.id,occurrence_count:i.occurrence_count,created_at_epoch:i.created_at_epoch}}return null}finally{s.finalize()}}function ga(t,e,r){let n=[...new Set(mt(r))],s=t.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, 1) ON CONFLICT(project, token) DO UPDATE SET df = df + 1");for(let o of n)s.run(e,o);t.prepare("INSERT INTO dedup_meta (project, doc_count) VALUES (?, 1) ON CONFLICT(project) DO UPDATE SET doc_count = doc_count + 1").run(e)}function Sa(t,e){return rs(t+1,e)}function $r(t,e,r,n){let s=sr(t),o=new Map,i=[];for(let u of n){if(o.has(u))continue;let _=e(u);o.set(u,_),i.push(u)}let c=new Float64Array(i.length),a=0,d=[];for(let u=0;u<i.length;u++){let _=i[u],E=o.get(_);c[u]=E,a+=E*E,E>r&&d.push(_)}return{raw:t,norm:s,tokens:i,weights:c,tokenMap:o,normSq:a,vetoTokens:d}}function ha(t,e,r){if(t.norm!==""&&t.norm===e.norm&&ts(t.raw,e.raw))return{tier:"exact",method:"exact",score:1};let n=r.minSharedTokens??2,s=t.tokens,o=e.tokenMap;if(s.length<n||o.size<n)return{tier:"none",method:"none",score:0};let i=t.vetoTokens;for(let l=0;l<i.length;l++)if(!o.has(i[l]))return{tier:"none",method:"none",score:0};let c=t.tokenMap,a=e.vetoTokens;for(let l=0;l<a.length;l++)if(!c.has(a[l]))return{tier:"none",method:"none",score:0};let d=t.weights,u=0,_=0;for(let l=0;l<s.length;l++){let p=o.get(s[l]);p!==void 0&&(u++,_+=d[l]*p)}if(u<n)return{tier:"none",method:"none",score:0};let E=t.normSq===0||e.normSq===0?0:_/Math.sqrt(t.normSq*e.normSq);return E>=r.cosineThreshold?{tier:"candidate",method:"idf_cosine",score:E}:{tier:"none",method:"none",score:0}}function Ra(t,e){return t.prepare("SELECT doc_count FROM dedup_meta WHERE project = ?").get(e)?.doc_count??0}function Aa(t,e,r){let n=Ra(t,e),s=r===void 0?t.prepare("SELECT token, df FROM token_df WHERE project = ?").all(e):t.prepare("SELECT token, df FROM token_df WHERE project = ? AND token IN (SELECT value FROM json_each(?))").all(e,JSON.stringify([...new Set(r)])),o=new Map(s.map(i=>[i.token,i.df]));return{idfFn:ma(i=>o.get(i)??0,n),docCount:n}}function Na(t){return t.prepare("INSERT OR IGNORE INTO observation_dedup_candidates (observation_id, duplicate_of_id, project, method, score, status, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")}function Oa(t,e,r){return Ra(t,e)>=r}function w_(t,e,r=Number.POSITIVE_INFINITY){return t.transaction(()=>{let n=t.prepare("SELECT COUNT(*) c FROM observations WHERE project = ?").get(e).c;if(n>r)return f.warn("DEDUP",`Skipping dedup backfill for project ${e}: ${n} rows exceeds cap ${r} (CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS)`),0;let s=t.prepare("SELECT o.id, o.title, o.agent_id, o.agent_type, s.platform_source FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.project = ?").all(e),o=t.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?"),i=t.prepare("INSERT INTO token_df (project, token, df) VALUES (?, ?, ?)"),c=new Map;for(let a of s){o.run(ir(e,a.platform_source,a.title,ft(a.agent_id,a.agent_type)),a.id);for(let d of new Set(mt(a.title)))c.set(d,(c.get(d)??0)+1)}t.prepare("DELETE FROM token_df WHERE project = ?").run(e);for(let[a,d]of c)i.run(e,a,d);return t.prepare("INSERT INTO dedup_meta (project, doc_count, last_rebuild_doc_count, deleted_since_rebuild) VALUES (?, ?, ?, 0) ON CONFLICT(project) DO UPDATE SET doc_count = excluded.doc_count, last_rebuild_doc_count = excluded.last_rebuild_doc_count, deleted_since_rebuild = 0").run(e,s.length,s.length),s.length}).immediate()}function k_(t,e,r){let n=Math.trunc(r.maxBackfillRows),s=Number.isSafeInteger(n)&&n<Number.MAX_SAFE_INTEGER?Math.max(0,n)+1:-1,o=t.prepare("SELECT id, title FROM observations WHERE project = ? AND title IS NOT NULL ORDER BY id ASC LIMIT ?").all(e,s);if(o.length<2)return 0;if(o.length>r.maxBackfillRows)return f.warn("DEDUP",`Skipping dedup sweep for project ${e}: more than ${r.maxBackfillRows} rows`),0;let{idfFn:i,docCount:c}=Aa(t,e),a={cosineThreshold:r.cosineThreshold,vetoThetaIdf:Sa(r.idfVetoDf,c),minSharedTokens:r.minSharedTokens},d=o.map(S=>new Set(mt(S.title))),u=new Map;for(let S of d)for(let R of S)u.set(R,(u.get(R)??0)+1);let _=Math.max(2,Math.ceil(Math.sqrt(o.length))*4),E=new Map;d.forEach((S,R)=>{for(let D of S){let T=u.get(D);if(T<2||T>_)continue;let m=E.get(D);m||(m={ids:[],cursor:0},E.set(D,m)),m.ids.push(R)}});let l=Na(t),p=new Date().toISOString(),h=Date.now(),N=0,b=new Uint32Array(o.length),L=[],g=new Array(o.length);for(let S=0;S<o.length;S++){for(let D of d[S]){let T=E.get(D);if(!T)continue;let{ids:m}=T;for(;T.cursor<m.length&&m[T.cursor]<=S;)T.cursor++;for(let x=T.cursor;x<m.length;x++){let F=m[x],I=b[F];I===0&&L.push(F),b[F]=I+1}}if(L.length===0)continue;let R;for(let D=0;D<L.length;D++){let T=L[D],m=b[T];if(b[T]=0,m<r.minSharedTokens)continue;R??=g[S]??=$r(o[S].title,i,a.vetoThetaIdf,d[S]);let x=g[T]??=$r(o[T].title,i,a.vetoThetaIdf,d[T]),F=ha(R,x,a);F.tier==="candidate"&&(N+=l.run(o[T].id,o[S].id,e,F.method,F.score,"pending",p,h).changes)}L.length=0}return N}function Ia(t,e){return t.prepare("SELECT DISTINCT project FROM observations").all().map(n=>n.project).map(n=>{let s=w_(t,n,e.maxBackfillRows),o=k_(t,n,e);return{project:n,docs:s,candidates:o}})}function ba(t,e,r,n,s){if(!n)return 0;let o=S=>t.prepare(`SELECT id, title, created_at_epoch FROM observations WHERE project = ? AND id != ? AND title IS NOT NULL AND created_at_epoch ${S} ${rr} ORDER BY created_at_epoch DESC, id DESC LIMIT ?`).all(e,r,s.maxScan),i=o(">="),c=o("<"),a=[...i,...c].sort((S,R)=>or(R.created_at_epoch)-or(S.created_at_epoch)||R.id-S.id).slice(0,s.maxScan);if(a.length===0)return 0;let d=mt(n),u=new Set(d),_=a.map(S=>{let R=mt(S.title);for(let D of R)u.add(D);return R}),{idfFn:E,docCount:l}=Aa(t,e,u),p={cosineThreshold:s.cosineThreshold,vetoThetaIdf:Sa(s.idfVetoDf,l),minSharedTokens:s.minSharedTokens};a.length===s.maxScan&&f.debug("DEDUP",`Tier-1 scan hit MAX_SCAN=${s.maxScan} for project ${e}; older rows covered by dedup-scan`);let h=Na(t),N=new Date().toISOString(),b=Date.now(),L=$r(n,E,p.vetoThetaIdf,d),g=0;for(let S=0;S<a.length;S++){let R=a[S],D=$r(R.title,E,p.vetoThetaIdf,_[S]),T=ha(L,D,p);T.tier==="candidate"&&(g+=h.run(r,R.id,e,T.method,T.score,"pending",N,b).changes)}return g}function La(t,e,r){let n=Math.min(t.length,Math.max(0,Math.floor(e))),s=Math.max(n,t.length-Math.max(0,Math.floor(r))),o=i=>{let c=t.charCodeAt(i-1),a=t.charCodeAt(i);return c>=55296&&c<=56319&&a>=56320&&a<=57343};return o(n)&&n--,o(s)&&s++,{head:t.slice(0,n),tail:t.slice(s)}}var Je=4e3,ar="[media prompt]",ya="";function ze(t){let e=qe(t).trim();return e.length<=Je?e:(f.debug("DB","Truncated stored prompt text to the configured cap",{originalLength:e.length,storedLength:Je}),`${La(e,Je-1,0).head}\u2026`)}function Ca(t){return t.length>=Je-1&&t.endsWith("\u2026")}function Da(t,e,r,n,s){let o=Date.now()-n,i=s!==void 0?"up.session_db_id = ?":"up.content_session_id = ?",c=s??e;return t.prepare(`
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
  `).get(c,r,o)??void 0}function va(t,e){let r=t.prepare(`
    SELECT up.prompt_number AS promptNumber, up.prompt_text AS text, up.submitted_by_agent_id AS agentId
    FROM user_prompts up
    WHERE up.session_db_id = ?
      AND (up.submitted_by_agent_id IS NULL OR up.submitted_by_agent_id = '${ya}')
      AND ${nr}
    ORDER BY up.prompt_number ASC, up.created_at_epoch ASC, up.id ASC
  `).all(e),n=r.flatMap((s,o)=>s.agentId===null?[]:[{promptNumber:s.promptNumber,text:s.text,isFirstOfSession:o===0,isStoredCopyCut:Ca(s.text)}]);return{prompts:n,unattributedPromptCount:r.length-n.length}}var Ma=120,U_=new RegExp(`<(?:${ct.join("|")})(?=[\\s>/])`,"i");function x_(t){let e=qe(t.length>Je?t.slice(0,Je):t),r=e.search(U_);return r<0?e:e.slice(0,r)}function wa(t){if(!t)return null;let e=x_(t).trim();if(!e||e===ar)return null;let r=Array.from(e);return r.length<=Ma?e:`${r.slice(0,Ma-1).join("").trimEnd()}\u2026`}var F_=require("bun:sqlite");var ka=5e3,P_=4194304,gt=81;function Ua(t){let e=t.prepare("PRAGMA user_version");try{return e.get().user_version}finally{e.finalize()}}var Hr=class extends Error{reason="schema_newer_than_binary";constructor(e){super(e),this.name="SchemaNewerThanBinaryError"}};function Wr(t,e){t.run(`PRAGMA busy_timeout = ${ka}`);let r=Ua(t);if(!(r<=e))throw new Hr(`SQLite database has schema v${r}; this claude-mem knows up to schema v${e}. Upgrade claude-mem before opening this database.`)}function Br(t,e){Wr(t,e),Ua(t)<e&&t.run(`PRAGMA user_version = ${e}`)}function xa(t,e){t.transaction(()=>Br(t,e)).immediate()}function $_(t){let e=t.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    LIMIT 1
  `);try{return e.get()!=null}finally{e.finalize()}}function Tt(t,e,r){try{t.run(e)}catch(n){let s=n instanceof Error?n:new Error(String(n));throw f.warn("DB",`Failed to apply SQLite pragma ${r}`,{sql:e},s),n}}function ns(t,e={}){let{enableWal:r=!0,enableIncrementalAutoVacuum:n=!0}=e;Tt(t,`PRAGMA busy_timeout = ${ka}`,"busy_timeout"),Tt(t,"PRAGMA foreign_keys = ON","foreign_keys"),Tt(t,"PRAGMA synchronous = NORMAL","synchronous"),Tt(t,`PRAGMA journal_size_limit = ${P_}`,"journal_size_limit"),n&&!$_(t)&&Tt(t,"PRAGMA auto_vacuum = INCREMENTAL","auto_vacuum"),r&&Tt(t,"PRAGMA journal_mode = WAL","journal_mode")}var CT=Date.UTC(2027,0,1);var H_=80;function Fa(t,e){return t.query("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?").get("table",e)!==null}function $a(t,e){t.transaction(()=>{Fa(t,"observer_usage_tracking")||(t.run(`CREATE TABLE IF NOT EXISTS observer_model_calls (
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
      )`),t.run("CREATE INDEX IF NOT EXISTS idx_observer_model_calls_ended_at ON observer_model_calls(ended_at_epoch)"),Fa(t,"observer_usage_legacy_daily")||j_(t,e),t.run(`CREATE TABLE observer_usage_tracking (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        tracked_since_epoch INTEGER NOT NULL
      )`),t.query("INSERT INTO observer_usage_tracking (id, tracked_since_epoch) VALUES (1, ?)").run(e)),t.query("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(H_,new Date(e).toISOString())}).immediate()}var Pa=864e5,W_=1e12;function B_(t,e){return(Math.floor(t/Pa)-(e-1))*Pa}function j_(t,e){t.run(`CREATE TABLE observer_usage_legacy_daily (
    day_utc TEXT NOT NULL,
    model TEXT NOT NULL,
    discovery_tokens INTEGER NOT NULL,
    PRIMARY KEY (day_utc, model)
  ) WITHOUT ROWID`);let r=B_(e,30);t.query(`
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
  `).run({$start:r,$cutover:e,$millis:W_})}var Ha=require("node:crypto");function Wa(t){t.transaction(()=>{t.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_source_refs'").get()||t.exec(`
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
    `)}).immediate()}var jr=(...t)=>(0,Ha.createHash)("sha256").update(JSON.stringify(t)).digest("hex");function Ba(t,e){!e||!t.query("SELECT 1 FROM library_source_refs WHERE asset_id IS NULL LIMIT 1").get()||t.transaction(()=>{let r=t.query(`
      SELECT r.rowid AS refId,r.deliverable_id,r.attachment_id,
        d.source_event_id,d.platform_source,d.content_session_id,d.output_slot,d.asset_version,d.sha256,d.occurred_at_epoch
      FROM library_source_refs r LEFT JOIN deliverables d ON d.id=r.deliverable_id
      WHERE r.asset_id IS NULL AND r.rowid>? ORDER BY r.rowid LIMIT 256`),n=t.query(`
      SELECT o.created_at_epoch AS at FROM observation_media_links l
      JOIN observations o ON o.id=l.observation_id WHERE l.attachment_id=?
      ORDER BY o.created_at_epoch, o.id LIMIT 1`),s=t.query(`SELECT e.created_at AS at FROM media_event_refs r
      JOIN media_events e ON e.event_key=r.event_key WHERE r.attachment_id=? AND e.state='retained'
      AND e.library_prompt_id IS NOT NULL ORDER BY e.created_at LIMIT 1`),o=t.query(`UPDATE library_source_refs SET
      asset_id=?, origin=?, source_event=?, output_slot=?, version=?, event_at=? WHERE rowid=?`),i=0;for(;;){let c=r.all(i);if(!c.length)break;for(let a of c){i=a.refId;let d=e,u,_,E,l;if(a.attachment_id!==null){let p=n.get(a.attachment_id)??s.get(a.attachment_id);if(!p)continue;d="media-v1",u=a.attachment_id,_="image",E="1",l=p.at}else u=a.source_event_id===null?jr("deliverable",a.deliverable_id):jr(a.platform_source,a.content_session_id,a.source_event_id),_=a.output_slot===null?"file":jr(a.output_slot),E=a.asset_version===null?a.sha256??"1":jr(a.asset_version),l=a.occurred_at_epoch;o.run(Ar(d,u,_,E),d,u,_,E,l,a.refId)}}})()}function qr(t){let e=`a.id IN (${t.candidateAttachmentIdsSql})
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
      WHERE id IN (SELECT a.id FROM media_attachments a WHERE ${e})`]}var Gr="SELECT event_key FROM media_events WHERE session_db_id=OLD.id",G_=qr({candidateAttachmentIdsSql:"SELECT attachment_id FROM observation_media_links WHERE observation_id=OLD.id",eventRefsBeingRemovedSql:"0",observationLinksBeingRemovedSql:"l.observation_id=OLD.id"}),X_=qr({candidateAttachmentIdsSql:`SELECT attachment_id FROM media_event_refs WHERE event_key IN (${Gr})`,eventRefsBeingRemovedSql:`r.event_key IN (${Gr})`,observationLinksBeingRemovedSql:"0"}),Xr="SELECT event_key FROM media_events WHERE library_prompt_id=OLD.id",q_=qr({candidateAttachmentIdsSql:`SELECT attachment_id FROM media_event_refs WHERE event_key IN (${Xr})`,eventRefsBeingRemovedSql:`r.event_key IN (${Xr})`,observationLinksBeingRemovedSql:"0"}),HT=qr({candidateAttachmentIdsSql:"SELECT attachment_id FROM media_event_refs WHERE event_key=$eventKey",eventRefsBeingRemovedSql:"r.event_key=$eventKey",observationLinksBeingRemovedSql:"0"});function ja(t){t.query(`
    SELECT 1 WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='trigger'
      AND name IN ('media_library_prompt_delete', 'media_observation_delete', 'media_session_delete'))
      AND EXISTS (
        VALUES ('media_events'), ('media_attachments'), ('media_event_refs'), ('observation_media_links'),
               ('media_cleanup_jobs'), ('media_event_results'), ('media_cloud_deletions')
        EXCEPT SELECT name FROM sqlite_master WHERE type='table'
      )
  `).get()&&ss(t)}function ss(t){t.transaction(()=>{t.exec(`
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
    `),St(t,"media_attachments","origin","TEXT NOT NULL DEFAULT 'native'"),St(t,"media_attachments","upload_attempts","INTEGER NOT NULL DEFAULT 0"),St(t,"media_attachments","upload_retry_at","INTEGER NOT NULL DEFAULT 0"),St(t,"media_attachments","upload_error","TEXT"),t.exec("CREATE INDEX IF NOT EXISTS idx_media_attachments_upload ON media_attachments(upload_state, upload_retry_at)"),St(t,"media_events","carry_prompt_number","INTEGER"),St(t,"media_events","library_prompt_id","INTEGER"),t.exec("CREATE INDEX IF NOT EXISTS idx_media_library_prompt ON media_events(library_prompt_id) WHERE library_prompt_id IS NOT NULL"),t.exec(`CREATE INDEX IF NOT EXISTS idx_media_events_carry ON media_events(session_db_id, carry_prompt_number)
      WHERE carry_prompt_number IS NOT NULL`),t.exec(`
      -- Recreated every startup so an older trigger definition never lingers.
      DROP TRIGGER IF EXISTS media_observation_delete;
      CREATE TRIGGER media_observation_delete AFTER DELETE ON observations BEGIN
        ${G_.join(`;
        `)};
        DELETE FROM observation_media_links WHERE observation_id=OLD.id;
        DELETE FROM media_event_results WHERE observation_id=OLD.id;
      END;
      CREATE TRIGGER IF NOT EXISTS media_library_prompt_delete AFTER DELETE ON user_prompts BEGIN
        ${q_.join(`;
        `)};
        DELETE FROM media_event_refs WHERE event_key IN (${Xr});
        DELETE FROM media_event_results WHERE event_key IN (${Xr});
        UPDATE media_events SET state='deleted' WHERE library_prompt_id=OLD.id;
      END;
      DROP TRIGGER IF EXISTS media_session_delete;
      CREATE TRIGGER media_session_delete BEFORE DELETE ON sdk_sessions BEGIN
        ${X_.join(`;
        `)};
        DELETE FROM media_event_refs WHERE event_key IN (${Gr});
        DELETE FROM media_event_results WHERE event_key IN (${Gr});
        UPDATE media_events SET state='deleted' WHERE session_db_id=OLD.id;
      END;
    `);let e=new Date().toISOString();t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(69,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(70,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(71,e),t.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(72,e)})()}function St(t,e,r,n){t.prepare(`PRAGMA table_info(${e})`).all().some(o=>o.name===r)||t.exec(`ALTER TABLE ${e} ADD COLUMN ${r} ${n}`)}var os="\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Myanmar}\\u31F0-\\u31FF\\uFF66-\\uFF9F\\u0E00-\\u0EFF\\u1000-\\u109F\\u1780-\\u17FF\\u3040-\\u30FF\\u3100-\\u318F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF",Ga=new RegExp(`[${os}]`,"u"),BT=new RegExp(`[${os}]+|[^\\s${os}]+`,"gu");var VT=1440*60*1e3;var Kr=t=>`(SELECT state = 'ready' OR ${t}.id <= cursor FROM tool_uses_search_schema WHERE id = 1)`,tg=`
CREATE TRIGGER tool_uses_fts_ai AFTER INSERT ON tool_uses WHEN ${Kr("new")} BEGIN
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response) VALUES(new.id, new.tool_input, new.tool_response);
END;
CREATE TRIGGER tool_uses_fts_ad AFTER DELETE ON tool_uses WHEN ${Kr("old")} BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    VALUES('delete', old.id, old.tool_input, old.tool_response);
END;
CREATE TRIGGER tool_uses_fts_au AFTER UPDATE OF id, tool_input, tool_response ON tool_uses
WHEN old.id IS NOT new.id OR old.tool_input IS NOT new.tool_input OR old.tool_response IS NOT new.tool_response BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    SELECT 'delete', old.id, old.tool_input, old.tool_response WHERE ${Kr("old")};
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response)
    SELECT new.id, new.tool_input, new.tool_response WHERE ${Kr("new")};
END;`;var Q_=require("bun:sqlite"),Ya=require("node:crypto");var Ja=["title","subtitle","narrative","text"],za=["facts","concepts"],Qa=["files_read","files_modified"],Za=["project","type"],ec=["request","investigated","learned","completed","next_steps","notes"];var ig=1024n*1024n;function Ka(t){return`CASE WHEN json_valid(${t}) AND instr(${t}, char(0)) = 0 THEN
    CASE WHEN json_type(${t}) IN ('array', 'text') THEN coalesce((
      SELECT group_concat(value, ' ') FROM json_each(${t}) WHERE type = 'text'
    ), '') ELSE '' END
    ELSE ${t} END`}function Z_(t,e){let r=Ja.map(s=>`${t}.${s}`),n=za.map(s=>`${t}.${s}`);return e?[...r,...n.map(Ka),...Za.map(s=>`${t}.${s}`),...Qa.map(s=>Ka(`${t}.${s}`))]:[...r,...n]}function el(t,e){let r=ec.map(n=>`${t}.${n}`);return e?[...r,`${t}.project`]:r}function Va(t,e,r){return{index:`${t}_substring_fts`,cursor:`${t}_substring_cursor`,bodyVersion:(0,Ya.createHash)("sha256").update(JSON.stringify([tl(r,"row"),e])).digest("hex"),triggers:[`${t}_substring_ai`,`${t}_substring_ad`,`${t}_substring_au`],indexedColumns:["id",...e],columns:r}}var ag={observations:Va("observation",[...Ja,...za,...Za,...Qa],Z_),session_summaries:Va("summary",[...ec,"project"],el)};function tl(t,e){return t(e,!0).map(r=>`coalesce(${r}, '')`).join(" || ' ' || ")}var cg=new RegExp("[ik]|(?=[^\\x00-\\x7f])\\p{Cased}","u");var sl=require("bun:sqlite");var lg=512*1024;var rl=2e4,Tg=(rl+2)*65+1024*64;function is(t,e){return!e||e.hiddenCommitShas.length===0?null:{sql:`(${t} IS NULL OR ${t} NOT IN (SELECT value FROM json_each(?)))`,params:[JSON.stringify(e.hiddenCommitShas)]}}var as=`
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
`,cs=`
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
`;var tc=`(SELECT id, rev,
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
      END AS candidate FROM sync_outbox))`,ol=`(SELECT * FROM ${tc} ORDER BY id LIMIT 1)`;var Vr=t=>`CASE WHEN json_valid(o.body) THEN json_extract(o.body, '$.payload.${t}') END`,il={kind:"o.kind",localId:"o.origin_local_id",rev:"o.entity_rev",deleted:"o.deleted",project:Vr("project"),memory:Vr("memory_session_id"),content:Vr("content_session_id"),merged:Vr("merged_into_project")};var dS=Ht("list_name");function rc(t){t.run(`CREATE TABLE IF NOT EXISTS sync_recovery_jobs (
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
    created_at_epoch INTEGER NOT NULL)`)}var nc=`CASE WHEN json_valid(o.concepts) THEN CASE
    WHEN json_type(o.concepts) = 'array' THEN o.concepts
    WHEN json_type(o.concepts) = 'text' THEN json_array(json_extract(o.concepts, '$'))
    ELSE json_array(o.concepts) END ELSE json_array(o.concepts) END`;var ht=["observation","summary","prompt"];var cr={observation:["title","subtitle","narrative","text","facts"],summary:["request","investigated","learned","completed","next_steps","notes"],prompt:["prompt_text"]};function sc(t){return t.map(e=>e?.trim()).filter(Boolean).join(`
`)}function al(t){if(!t)return[];try{let e=JSON.parse(t);return Array.isArray(e)?e.filter(r=>typeof r=="string"):[typeof e=="string"?e:t]}catch{return[t]}}function oc(t){return sc(cr.observation.flatMap(e=>e==="facts"?al(t.facts):[t[e]]))}function ic(t){return sc(cr.summary.map(e=>t[e]))}function ac(t){return t.prompt_text?.trim()??""}var ds={observation:{table:"observations",render:oc},summary:{table:"session_summaries",render:ic},prompt:{table:"user_prompts",render:ac}},Rt=8,CS=1<<Rt;function cc(t){t.run(`
    CREATE TABLE IF NOT EXISTS search_vectors (
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${ht.map(e=>`'${e}'`).join(", ")})),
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
      doc_kind TEXT NOT NULL CHECK (doc_kind IN (${ht.map(e=>`'${e}'`).join(", ")})),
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
    `),!e){for(let n of ht)t.run(`INSERT INTO search_index_pages SELECT ?, id >> ${Rt}, 0, 0
          FROM ${ds[n].table} GROUP BY id >> ${Rt}`,[n]);t.run(`INSERT OR IGNORE INTO search_index_pages SELECT doc_kind, doc_id >> ${Rt}, 0, 0
        FROM search_vectors GROUP BY doc_kind, doc_id >> ${Rt}`)}let r=(n,s,o)=>`
      INSERT INTO search_index_pages (kind, page, documents, vectors)
        VALUES (${n}, ${s} >> ${Rt}, ${o==="documents"?1:0}, ${o==="vectors"?1:0})
      ON CONFLICT (kind, page) DO UPDATE SET ${o} = ${o} + 1;
    `;for(let n of["INSERT","UPDATE","DELETE"]){let s=n==="UPDATE"?["OLD","NEW"]:[n==="INSERT"?"NEW":"OLD"];t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_vectors_${n} AFTER ${n} ON search_vectors
        BEGIN ${s.map(o=>r(`${o}.doc_kind`,`${o}.doc_id`,"vectors")).join(" ")} END`),t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_failures_${n} AFTER ${n} ON search_vector_failures
        BEGIN ${s.map(o=>r(`${o}.doc_kind`,`${o}.doc_id`,"vectors")).join(" ")} END`);for(let o of ht){let{table:i}=ds[o],c=["id",...cr[o]],a=n==="UPDATE"?` OF ${c.join(", ")} ON ${i} WHEN ${c.map(d=>`NEW.${d} IS NOT OLD.${d}`).join(" OR ")}`:` ON ${i}`;t.run(`CREATE TRIGGER IF NOT EXISTS search_index_page_${o}_${n} AFTER ${n}${a}
          BEGIN ${s.map(d=>r(`'${o}'`,`${d}.id`,"documents")).join(" ")} END`)}}}).immediate();for(let e of ht){let{table:r}=ds[e],n=["id",...cr[e]],s=`DELETE FROM search_vectors WHERE doc_kind = '${e}' AND doc_id = OLD.id; DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id;`,o="UPDATE search_index_revisions SET documents = documents + 1 WHERE id = 1;",i=n.map(c=>`NEW.${c} IS NOT OLD.${c}`).join(" OR ");t.run(`
      CREATE TRIGGER IF NOT EXISTS search_vectors_${e}_delete AFTER DELETE ON ${r}
      BEGIN ${s} END;
      CREATE TRIGGER IF NOT EXISTS search_vectors_${e}_update
      AFTER UPDATE OF ${n.join(", ")} ON ${r}
      WHEN ${i}
      BEGIN ${s} END;
      CREATE TRIGGER IF NOT EXISTS search_vector_failures_${e}_delete AFTER DELETE ON ${r}
      BEGIN DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS search_vector_failures_${e}_update
      AFTER UPDATE OF ${n.join(", ")} ON ${r}
      WHEN ${i}
      BEGIN DELETE FROM search_vector_failures WHERE doc_kind = '${e}' AND doc_id = OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_insert AFTER INSERT ON ${r}
      BEGIN ${o} END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_delete AFTER DELETE ON ${r}
      BEGIN ${o} END;
      CREATE TRIGGER IF NOT EXISTS search_index_${e}_update
      AFTER UPDATE OF ${n.join(", ")} ON ${r}
      WHEN ${i}
      BEGIN ${o} END;
    `)}}var dc=require("zod"),uc=["user","assistant"],vS=dc.z.enum(uc);function _c(t){t.run(`
    CREATE TABLE IF NOT EXISTS transcript_segments (
      session_db_id INTEGER NOT NULL,
      prompt_number INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN (${uc.map(e=>`'${e}'`).join(", ")})),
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
  `)}var mc=5*6e4,lc=`
  CREATE TABLE IF NOT EXISTS sync_entity_heads (
    entity_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_device_id TEXT NOT NULL,
    origin_local_id TEXT NOT NULL,
    entity_rev TEXT NOT NULL,
    operation_sha256 TEXT NOT NULL,
    deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
    updated_at_epoch INTEGER NOT NULL
  )`,Ec=`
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
  )`,pc=`
  CREATE TABLE IF NOT EXISTS sync_launch_exclusions (
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_local_id TEXT NOT NULL,
    through_rev TEXT NOT NULL,
    PRIMARY KEY (kind, origin_local_id)
  )`,U=t=>typeof t=="object"&&t!==null?JSON.stringify(t):t??null;function fc(t){let e=[],r=[],n=new Set,s=new Set;for(let o of t){for(let i of o.files_read??[])!i||n.has(i)||(n.add(i),e.push(i));for(let i of o.files_modified??[])!i||s.has(i)||(s.add(i),r.push(i))}return{files_read:e,files_edited:r}}var cl=200,dl=1e3,us=`char(${[9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279].join(", ")})`,ul=56,_l=57;function ll(t){return`session_summaries ss ${t?"JOIN":"LEFT JOIN"} sdk_sessions s ON s.memory_session_id = ss.memory_session_id`}function _s(t){let e=Number(t);return Number.isSafeInteger(e)&&e>0?e:void 0}function ls(t){return typeof t.merged_into_project=="string"&&t.merged_into_project?[t.project,t.merged_into_project]:[t.project]}function ps(t,e){return e<=0?[]:Array.from({length:e},(r,n)=>n===0?t:0)}var ms=class{db;syncOpsEnabled;onSearchDocumentSaved;statementCache=new Map;localSyncDeviceId="";constructor(e=rn,r={}){this.syncOpsEnabled=r.syncOpsEnabled??!0,this.onSearchDocumentSaved=r.onSearchDocumentSaved,e instanceof Es.Database?this.db=e:(e!==":memory:"&&Lt(H),this.db=new Es.Database(e)),Wr(this.db,gt),ns(this.db),xa(this.db,gt),ja(this.db),this.initializeSchema(),this.ensureWorkerPortColumn(),this.ensurePromptTrackingColumns(),this.removeSessionSummariesUniqueConstraint(),this.addObservationHierarchicalFields(),this.makeObservationsTextNullable(),this.createUserPromptsTable(),this.ensureDiscoveryTokensColumn(),this.createPendingMessagesTable(),this.renameSessionIdColumns(),this.addFailedAtEpochColumn(),this.addOnUpdateCascadeToForeignKeys(),this.addObservationContentHashColumn(),this.addSessionCustomTitleColumn(),this.addSessionPlatformSourceColumn(),this.addObservationModelColumns(),this.ensureMergedIntoProjectColumns(),this.addObservationSubagentColumns(),this.addObservationsUniqueContentHashIndex(),this.addObservationsMetadataColumn(),this.dropDeadPendingMessagesColumns(),this.ensurePendingMessagesToolUseIdColumn(),this.dropWorkerPidColumn(),this.ensureSDKSessionsPlatformContentIdentity(),this.ensureUserPromptsSessionDbId(),this.ensurePendingMessagesSessionToolUniqueIndex(),this.ensureSyncedAtColumns(),this.ensureSyncOriginColumns(),this.ensureSyncOutbox(),this.ensureSyncEntityLedger(),this.ensureSyncRevisionTextAffinity(),this.initializeSyncHubLaunchBaseline(),this.normalizeConceptTags(),this.ensureSDKSessionsObservedColumns(),this.ensureToolUsesTable(),this.ensureCommittedToolUsesTable(),this.ensureDeletedSessionCutoffTriggers(),this.ensureTelegramWrapupsTable(),this.addDedupTables(),this.refreshUnicodeTitleNormKeys(),this.ensureReinforcementColumns(),this.ensureSessionCwdColumn(),this.dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(),this.ensureProjectNocaseIndexes(),this.ensureAdvisorCallsTable(),this.ensureSessionProjectKeySourceColumn(),this.requeuePromptsDeadLetteredForSize(),this.ensureWorkStateTable(),this.ensureDeliverablesTable(),this.ensureHookSpoolConsumedTable(),this.ensureProjectRecencyIndexes(),this.ensureViewerDateIndexes(),this.ensureSessionCatalogRecencyIndex(),this.ensureMergedIntoProjectCoveringIndexes(),this.ensureNativePromptIdentity(),this.ensureObservationFileIndex(),this.ensureHistoryReplayReceiptsTable(),this.ensurePrivatePromptTurnsTable(),this.ensureHistoryReplayProjects(),this.ensureBranchScopeColumns(),ss(this.db),Wa(this.db),this.db.exec(`CREATE TABLE IF NOT EXISTS library_erased_turns (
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
    END;`),Gn(this.db),$a(this.db,Date.now()),this.ensureSearchVectors(),this.ensureTranscriptSegments()}ensureTranscriptSegments(){this.db.transaction(()=>{_c(this.db)}).immediate()}ensureSearchVectors(){this.db.transaction(()=>{cc(this.db)}).immediate()}ensureHistoryReplayReceiptsTable(){this.db.run(`CREATE TABLE IF NOT EXISTS history_replay_receipts (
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
          AND json_extract(o.metadata, '$.importSource.projectId') IS NOT NULL`).all(),r=new Map;for(let s of e){let o=[s.provider,s.conversation_id,s.project_id],i=JSON.stringify(o),c=r.get(i)??{key:o,names:new Set};r.set(i,c);let a=s.memory_session_id!==null&&Pi(Fi(s.provider,s.conversation_id,s.project_id,s.project),s.memory_session_id);c.names.add(a?s.project:null)}let n=this.db.prepare("INSERT OR IGNORE INTO history_replay_projects VALUES (?, ?, ?, ?)");for(let{key:s,names:o}of r.values()){let[i]=o;o.size===1&&i!==null&&n.run(...s,i)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(78,new Date().toISOString())}).immediate()}ensurePrivatePromptTurnsTable(){this.db.transaction(()=>{this.db.run(`CREATE TABLE IF NOT EXISTS private_prompt_turns (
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
        ${e("files_read")} UNION ${e("files_modified")}`),this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(68,new Date().toISOString())}).immediate()}indexObservationFiles(e,r,n){let s=new Set;for(let i of[...r,...n])typeof i=="string"&&i.length>0&&s.add(i);if(s.size===0)return;let o=this.cachedStatement("INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)");for(let i of s)o.run(i,e)}ensureNativePromptIdentity(){this.db.transaction(()=>{let e=this.db.query("PRAGMA table_info(user_prompts)").all();for(let r of["native_prompt_id","native_prompt_hash","workspace_sync_account","submitted_by_agent_id","live_owner_id"])e.some(n=>n.name===r)||this.db.run(`ALTER TABLE user_prompts ADD COLUMN ${r} TEXT`);e.some(r=>r.name==="live_owner_input")||this.db.run("ALTER TABLE user_prompts ADD COLUMN live_owner_input INTEGER NOT NULL DEFAULT 0"),this.db.run("CREATE INDEX IF NOT EXISTS idx_live_owner_prompt_time ON user_prompts(created_at_epoch DESC,id DESC) WHERE live_owner_input=1"),this.db.run("CREATE INDEX IF NOT EXISTS idx_live_owner_prompt_session ON user_prompts(session_db_id,created_at_epoch DESC,id DESC) WHERE live_owner_input=1"),this.db.run(`CREATE TABLE IF NOT EXISTS workspace_prompt_sources (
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
        ON s.memory_session_id = o.memory_session_id ORDER BY o.id`),r=this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?");try{for(let n of Ae(e)){let s=n;r.run(ir(s.project,s.platform_source,s.title,ft(s.agent_id,s.agent_type)),s.id)}this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(65,new Date().toISOString())}finally{e.finalize(),r.finalize()}}).immediate()}getIndexColumns(e){return this.db.query(`PRAGMA index_info(${JSON.stringify(e)})`).all().map(r=>r.name)}hasUniqueIndexOnColumns(e,r){return this.db.query(`PRAGMA index_list(${e})`).all().some(s=>{if(s.unique!==1)return!1;let o=this.getIndexColumns(s.name);return o.length===r.length&&o.every((i,c)=>i===r[c])})}resolvePromptSessionDbId(e,r,n){if(r!==void 0)return r;let s=n?v(n):void 0;return s?this.db.prepare(`
        SELECT id
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
        LIMIT 1
      `).get(y,s,e)?.id??null:this.db.prepare(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_token_df_project ON token_df(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_project ON observation_dedup_candidates(project, status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_dedup_candidates_obs ON observation_dedup_candidates(observation_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(ul,new Date().toISOString())}dropWorkerPidColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(32),n=this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="worker_pid");if(!(e&&!n)){if(n)try{this.db.run("DROP INDEX IF EXISTS idx_pending_messages_worker_pid"),this.db.run("ALTER TABLE pending_messages DROP COLUMN worker_pid"),f.debug("DB","Dropped worker_pid column and its index from pending_messages")}catch(s){f.warn("DB","Failed to drop worker_pid column from pending_messages",{},s instanceof Error?s:new Error(String(s)));return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(32,new Date().toISOString())}}ensureSDKSessionsPlatformContentIdentity(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(33),r=this.hasUniqueIndexOnColumns("sdk_sessions",["content_session_id"]),n=this.hasUniqueIndexOnColumns("sdk_sessions",["platform_source","content_session_id"]),o=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source");if(!(e&&!r&&n&&o)){if(o||this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${y}'`),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${y}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),r){this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildSdkSessionsWithCompositeIdentity(e),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK");let c=i instanceof Error?i:new Error(String(i));throw f.error("DB","Failed to rebuild sdk_sessions with composite identity, rolled back",{},c),i}finally{this.db.run("PRAGMA foreign_keys = ON")}return}this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}}rebuildSdkSessionsWithCompositeIdentity(e){this.db.run("DROP TABLE IF EXISTS sdk_sessions_new"),this.db.run(`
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
    `),this.db.run("DROP TABLE sdk_sessions"),this.db.run("ALTER TABLE sdk_sessions_new RENAME TO sdk_sessions"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(33,new Date().toISOString())}ensureUserPromptsSessionDbId(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(34);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='user_prompts'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString());return}let s=this.db.query("PRAGMA table_info(user_prompts)").all().some(a=>a.name==="session_db_id"),i=this.db.query("PRAGMA foreign_key_list(user_prompts)").all().some(a=>a.table==="sdk_sessions"&&a.from==="content_session_id");if(e&&s&&!i)return;let c=s?`COALESCE(up.session_db_id, (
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
        )`;this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");try{this.rebuildUserPromptsWithSessionDbId(e,c),this.db.run("COMMIT")}catch(a){this.db.run("ROLLBACK");let d=a instanceof Error?a:new Error(String(a));throw f.error("DB","Failed to rebuild user_prompts with session_db_id, rolled back",{},d),a}finally{this.db.run("PRAGMA foreign_keys = ON")}}rebuildUserPromptsWithSessionDbId(e,r){this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_new"),this.db.run(`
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
    `),this.db.run("DROP TABLE user_prompts"),this.db.run("ALTER TABLE user_prompts_new RENAME TO user_prompts"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_session ON user_prompts(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_claude_session ON user_prompts(content_session_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_created ON user_prompts(created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_prompt_number ON user_prompts(prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_lookup ON user_prompts(session_db_id, prompt_number)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_user_prompts_content_lookup ON user_prompts(content_session_id, prompt_number)"),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(34,new Date().toISOString())}ensurePendingMessagesSessionToolUniqueIndex(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(35);if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString());return}let n=this.hasUniqueIndexOnColumns("pending_messages",["session_db_id","tool_use_id"]);if(!(e&&n)){this.db.run("BEGIN TRANSACTION");try{this.recreatePendingSessionToolUniqueIndex(e),this.db.run("COMMIT")}catch(s){this.db.run("ROLLBACK");let o=s instanceof Error?s:new Error(String(s));throw f.error("DB","Failed to recreate ux_pending_session_tool index, rolled back",{},o),s}}}recreatePendingSessionToolUniqueIndex(e){this.db.run("DROP INDEX IF EXISTS ux_pending_session_tool"),this.db.run(`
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
    `),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(35,new Date().toISOString())}ensureSyncedAtColumns(){for(let e of["observations","session_summaries","user_prompts"])this.db.query(`PRAGMA table_info(${e})`).all().some(s=>s.name==="synced_at")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN synced_at INTEGER`),f.debug("DB",`Added synced_at column to ${e} table`)),this.db.run(`CREATE INDEX IF NOT EXISTS idx_${e}_unsynced ON ${e}(id) WHERE synced_at IS NULL`);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(39,new Date().toISOString())}ensureSyncOriginColumns(){for(let e of["observations","session_summaries","user_prompts"]){let r=this.db.query(`PRAGMA table_info(${e})`).all(),n=new Set(r.map(s=>s.name));n.has("origin_device_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_device_id TEXT`),f.debug("DB",`Added origin_device_id column to ${e} table`)),n.has("origin_local_id")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN origin_local_id TEXT`),f.debug("DB",`Added origin_local_id column to ${e} table`)),n.has("sync_rev")||(this.db.run(`ALTER TABLE ${e} ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'`),f.debug("DB",`Added sync_rev column to ${e} table`)),this.db.run(`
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
    `);let e=new Set(this.db.query("PRAGMA table_info(sync_outbox)").all().map(r=>r.name));e.has("canonical_body")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN canonical_body TEXT"),e.has("operation_sha256")||this.db.run("ALTER TABLE sync_outbox ADD COLUMN operation_sha256 TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(42,new Date().toISOString())}ensureSyncRevisionTextAffinity(){let e=[{table:"observations",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"session_summaries",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"user_prompts",column:"sync_rev",temporary:"sync_rev_text_v46"},{table:"sync_outbox",column:"rev",temporary:"rev_text_v46"}],r=(i,c)=>this.db.query(`PRAGMA table_info(${i})`).all().find(a=>a.name===c),n=i=>i?.type.trim().toUpperCase()==="TEXT";if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(46)&&e.every(i=>n(r(i.table,i.column))))return;this.db.transaction(()=>{for(let i of e){let c=this.db.query(`PRAGMA table_info(${i.table})`).all(),a=c.find(u=>u.name===i.column);if(!a)throw new Error(`schema v46: missing ${i.table}.${i.column}`);for(let u of Ae(this.db.query(`
          SELECT CAST(id AS TEXT) AS row_id,
                 typeof(${i.column}) AS storage_type,
                 CAST(${i.column} AS TEXT) AS revision
          FROM ${i.table}
        `))){let _=u;if(_.storage_type==="real")throw new Error(`schema v46: ${i.table}.${i.column} row ${_.row_id} is REAL and unrecoverably rounded`);if(_.storage_type!=="integer"&&_.storage_type!=="text")throw new Error(`schema v46: ${i.table}.${i.column} row ${_.row_id} has unsupported ${_.storage_type} storage`);try{le(_.revision,{positive:!0})}catch{throw new Error(`schema v46: ${i.table}.${i.column} row ${_.row_id} is not a positive canonical uint64 revision`)}}if(n(a))continue;if(c.some(u=>u.name===i.temporary))throw new Error(`schema v46: unexpected temporary column ${i.table}.${i.temporary}`);this.db.run(`ALTER TABLE ${i.table} ADD COLUMN ${i.temporary} TEXT NOT NULL DEFAULT '1'`),this.db.run(`UPDATE ${i.table} SET ${i.temporary} = CAST(${i.column} AS TEXT)`);let d=this.db.prepare(`
          SELECT CAST(id AS TEXT) AS row_id
          FROM ${i.table}
          WHERE ${i.temporary} <> CAST(${i.column} AS TEXT)
          LIMIT 1
        `).get();if(d)throw new Error(`schema v46: failed to copy ${i.table}.${i.column} row ${d.row_id} exactly`);this.db.run(`ALTER TABLE ${i.table} DROP COLUMN ${i.column}`),this.db.run(`ALTER TABLE ${i.table} RENAME COLUMN ${i.temporary} TO ${i.column}`)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(46,new Date().toISOString())})()}ensureSyncEntityLedger(){rc(this.db),this.db.run(lc),this.widenSyncKindCheck("sync_entity_heads",lc),this.db.run(Ec),new Set(this.db.query("PRAGMA table_info(sync_content_outbox)").all().map(r=>r.name)).has("deleted")||(this.db.run("ALTER TABLE sync_content_outbox ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0"),this.db.run(`
        UPDATE sync_content_outbox
        SET deleted = CASE WHEN json_extract(body, '$.deleted') = 1 THEN 1 ELSE 0 END
      `)),this.widenSyncKindCheck("sync_content_outbox",Ec),this.db.run("CREATE INDEX IF NOT EXISTS idx_sync_content_outbox_kind_pending ON sync_content_outbox(kind, deleted DESC, id)"),this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(44,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(45,new Date().toISOString())}widenSyncKindCheck(e,r){let n=this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(e);if(!n||n.sql.includes("'work_state'"))return;let s=this.db.query(`PRAGMA table_info(${e})`).all().map(i=>i.name).join(", "),o=`${e}_pre_work_state`;this.db.transaction(()=>{this.db.run(`DROP TABLE IF EXISTS ${o}`),this.db.run(`ALTER TABLE ${e} RENAME TO ${o}`),this.db.run(r),this.db.run(`INSERT INTO ${e} (${s}) SELECT ${s} FROM ${o}`),this.db.run(`DROP TABLE ${o}`)}).immediate(),f.info("DB",`Rebuilt ${e} to admit the work_state sync kind`)}initializeSyncHubLaunchBaseline(){let e=[{table:"observations",kind:"observation"},{table:"session_summaries",kind:"summary"},{table:"user_prompts",kind:"prompt"}],r=this.db.prepare(`
      SELECT 1 AS present FROM sqlite_master
      WHERE type = 'table' AND name = 'sync_launch_exclusions'
    `).get()!=null;this.db.run(pc),this.widenSyncKindCheck("sync_launch_exclusions",pc);let n=this.db.prepare("SELECT version, applied_at FROM schema_versions WHERE version = ?").get(47);if(!n){let c=Date.now();this.db.transaction(()=>{this.db.run("DELETE FROM sync_launch_exclusions");for(let{table:u,kind:_}of e)this.db.prepare(`
            INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
            SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
            FROM ${u}
            WHERE origin_device_id IS NULL
          `).run(_),this.db.prepare(`
            UPDATE ${u} SET synced_at = ?
            WHERE synced_at IS NULL AND origin_device_id IS NULL
          `).run(c);this.db.run("DELETE FROM sync_outbox"),this.db.run("DELETE FROM sync_content_outbox"),this.db.run("DELETE FROM sync_dead_letter"),this.db.run("DELETE FROM sync_state");let d=new Date(c).toISOString();this.db.prepare("INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)").run(47,d),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,d)})();return}if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(48)&&r)return;let o=Date.parse(n.applied_at);if(!Number.isSafeInteger(o)||o<0)throw new Error(`schema v48: invalid v47 applied_at ${n.applied_at}`);this.db.transaction(()=>{for(let{table:c,kind:a}of e)this.db.prepare(`
          INSERT OR IGNORE INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
          SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
          FROM ${c}
          WHERE origin_device_id IS NULL
            AND synced_at > 0
            AND synced_at <= ?
        `).run(a,o);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(48,new Date().toISOString())})()}normalizeConceptTags(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(49))return;let r=0;this.db.transaction(()=>{let s=this.db.prepare(`
        SELECT CAST(id AS TEXT) AS id, origin_device_id, CAST(sync_rev AS TEXT) AS sync_rev
        FROM observations
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `).all();r=s.length,this.db.run(`
        UPDATE observations
        SET concepts = (
          SELECT json_group_array(
            CASE WHEN instr(value, ':') > 0
                 THEN trim(substr(value, 1, instr(value, ':') - 1))
                 ELSE value END)
          FROM json_each(observations.concepts))
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `);for(let o of s){if(o.origin_device_id!==null)continue;let i=et(o.sync_rev);this.db.prepare(`
          UPDATE observations SET sync_rev = ?, synced_at = NULL
          WHERE id = ? AND origin_device_id IS NULL
        `).run(i,o.id)}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(49,new Date().toISOString())})(),f.debug("DB",`Normalized prefixed concept tags in ${r} observations (v49)`)}dropDeadPendingMessagesColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(31),r=this.db.query("PRAGMA table_info(pending_messages)").all(),n=new Set(r.map(i=>i.name)),o=["retry_count","failed_at_epoch","completed_at_epoch"].filter(i=>n.has(i));if(!(e&&o.length===0)){if(o.length>0){this.db.run("BEGIN TRANSACTION");try{this.db.run("DELETE FROM pending_messages WHERE status NOT IN ('pending', 'processing')");for(let i of o)this.db.run(`ALTER TABLE pending_messages DROP COLUMN ${i}`),f.debug("DB",`Dropped dead column ${i} from pending_messages`);e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString()),this.db.run("COMMIT")}catch(i){this.db.run("ROLLBACK"),f.warn("DB","Failed to drop dead columns from pending_messages",{},i instanceof Error?i:new Error(String(i)));return}return}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(31,new Date().toISOString())}}initializeSchema(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(4,new Date().toISOString()),this.ensureObservationsTypeCheckRemoved()}ensureObservationsTypeCheckRemoved(){if(this.db.query("SELECT 1 FROM schema_versions WHERE version = 79").get())return;let e=this.db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'observations'").get(),r=/\s*CHECK\s*\(\s*type\s+IN\s*\([^)]*\)\s*\)/i;if(!e?.sql||!r.test(e.sql)){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString());return}let n=e.sql.replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?observations["`\]]?/i,"CREATE TABLE observations_new").replace(r,""),o=this.db.query("PRAGMA table_info(observations)").all().map(a=>`"${a.name.replace(/"/g,'""')}"`).join(", "),i=this.db.query("SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'observations' AND sql IS NOT NULL").all().map(a=>a.sql),c=this.db.query("PRAGMA foreign_keys").get();this.db.run("PRAGMA foreign_keys = OFF");try{this.db.transaction(()=>{this.db.run(n),this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run(`
          UPDATE sqlite_sequence AS replacement SET seq = previous.seq
          FROM sqlite_sequence AS previous
          WHERE replacement.name = 'observations_new' AND previous.name = 'observations'
            AND replacement.seq < previous.seq
        `),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations");for(let a of i)this.db.run(a);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(79,new Date().toISOString())}).immediate()}finally{this.db.run(`PRAGMA foreign_keys = ${c.foreign_keys?"ON":"OFF"}`)}f.debug("DB","Removed legacy CHECK constraint from observations.type")}ensureWorkerPortColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(n=>n.name==="worker_port")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN worker_port INTEGER"),f.debug("DB","Added worker_port column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(5,new Date().toISOString())}ensurePromptTrackingColumns(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(c=>c.name==="prompt_counter")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN prompt_counter INTEGER DEFAULT 0"),f.debug("DB","Added prompt_counter column to sdk_sessions table")),this.db.query("PRAGMA table_info(observations)").all().some(c=>c.name==="prompt_number")||(this.db.run("ALTER TABLE observations ADD COLUMN prompt_number INTEGER"),f.debug("DB","Added prompt_number column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(c=>c.name==="prompt_number")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN prompt_number INTEGER"),f.debug("DB","Added prompt_number column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(6,new Date().toISOString())}repairOrphanedSessionParents(e){let r=this.db.prepare(`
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
    `),f.warn("DB",`Created ${r} stub sdk_sessions parent(s) for orphaned ${e} rows before rebuild (#3378)`))}hasMemorySessionIdOnUpdateCascade(e){return this.db.query(`PRAGMA foreign_key_list(${e})`).all().some(n=>n.table==="sdk_sessions"&&n.from==="memory_session_id"&&n.on_update==="CASCADE")}carryLiveColumnsOntoNewTable(e,r,n){let s=this.db.query(`PRAGMA table_info(${e})`).all(),o=s.filter(i=>!n.includes(i.name));for(let i of o){let c=i.type?` ${i.type}`:"",a=i.dflt_value===null||i.dflt_value===void 0?"":` DEFAULT ${i.dflt_value}`;this.db.run(`ALTER TABLE ${r} ADD COLUMN "${i.name}"${c}${a}`),f.debug("DB",`Carried ${i.name} over the ${e} rebuild (#3849)`)}return s.map(i=>i.name)}removeSessionSummariesUniqueConstraint(){if(!this.db.query("PRAGMA index_list(session_summaries)").all().some(c=>c.unique===1&&c.origin==="u")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString());return}f.debug("DB","Removing UNIQUE constraint from session_summaries.memory_session_id"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("session_summaries");let n=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","created_at","created_at_epoch"],o=this.db.query("PRAGMA table_info(session_summaries)").all().filter(c=>!n.includes(c.name));this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.db.run(`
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
    `);for(let c of o){let a=c.type?` ${c.type}`:"",d=c.dflt_value===null||c.dflt_value===void 0?"":` DEFAULT ${c.dflt_value}`;this.db.run(`ALTER TABLE session_summaries_new ADD COLUMN "${c.name}"${a}${d}`),f.debug("DB",`Carried ${c.name} over the session_summaries UNIQUE-constraint rebuild (#3890)`)}let i=[...n,...o.map(c=>c.name)].map(c=>`"${c}"`).join(", ");this.db.run(`
      INSERT INTO session_summaries_new (${i})
      SELECT ${i}
      FROM session_summaries
    `),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `),this.recreateFtsTriggersIfIndexed("session_summaries"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(7,new Date().toISOString()),f.debug("DB","Successfully removed UNIQUE constraint from session_summaries.memory_session_id")}addObservationHierarchicalFields(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(8))return;if(this.db.query("PRAGMA table_info(observations)").all().some(s=>s.name==="title")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString());return}f.debug("DB","Adding hierarchical fields to observations table"),this.db.run(`
      ALTER TABLE observations ADD COLUMN title TEXT;
      ALTER TABLE observations ADD COLUMN subtitle TEXT;
      ALTER TABLE observations ADD COLUMN facts TEXT;
      ALTER TABLE observations ADD COLUMN narrative TEXT;
      ALTER TABLE observations ADD COLUMN concepts TEXT;
      ALTER TABLE observations ADD COLUMN files_read TEXT;
      ALTER TABLE observations ADD COLUMN files_modified TEXT;
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(8,new Date().toISOString()),f.debug("DB","Successfully added hierarchical fields to observations table")}makeObservationsTextNullable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(9))return;let n=this.db.query("PRAGMA table_info(observations)").all().find(s=>s.name==="text");if(!n||n.notnull===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString());return}f.debug("DB","Making observations.text nullable"),this.db.run("BEGIN TRANSACTION"),this.repairOrphanedSessionParents("observations"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.db.run(`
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
    `),this.recreateFtsTriggersIfIndexed("observations"),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(9,new Date().toISOString()),f.debug("DB","Successfully made observations.text nullable")}recreateFtsTriggersIfIndexed(e){let r=`${e}_fts`;this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").all(r).length>0&&(this.db.run(`INSERT INTO ${r}(${r}) VALUES('rebuild')`),this.db.run(e==="observations"?as:cs))}createUserPromptsTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(10))return;if(this.db.query("PRAGMA table_info(user_prompts)").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString());return}f.debug("DB","Creating user_prompts table"),this.db.run("BEGIN TRANSACTION"),this.db.run(`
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
    `),this.db.run("COMMIT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(10,new Date().toISOString()),f.debug("DB","Successfully created user_prompts table")}ensureDiscoveryTokensColumn(){this.db.query("PRAGMA table_info(observations)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE observations ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),f.debug("DB","Added discovery_tokens column to observations table")),this.db.query("PRAGMA table_info(session_summaries)").all().some(o=>o.name==="discovery_tokens")||(this.db.run("ALTER TABLE session_summaries ADD COLUMN discovery_tokens INTEGER DEFAULT 0"),f.debug("DB","Added discovery_tokens column to session_summaries table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(11,new Date().toISOString())}createPendingMessagesTable(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(16))return;if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length>0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString());return}f.debug("DB","Creating pending_messages table"),this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_session ON pending_messages(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_status ON pending_messages(status)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_pending_messages_claude_session ON pending_messages(content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(16,new Date().toISOString()),f.debug("DB","pending_messages table created successfully")}renameSessionIdColumns(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(17))return;f.debug("DB","Checking session ID columns for semantic clarity rename");let r=0,n=(s,o,i)=>{let c=this.db.query(`PRAGMA table_info(${s})`).all(),a=c.some(u=>u.name===o);return c.some(u=>u.name===i)?!1:a?(this.db.run(`ALTER TABLE ${s} RENAME COLUMN ${o} TO ${i}`),f.debug("DB",`Renamed ${s}.${o} to ${i}`),!0):(f.warn("DB",`Column ${o} not found in ${s}, skipping rename`),!1)};n("sdk_sessions","claude_session_id","content_session_id")&&r++,n("sdk_sessions","sdk_session_id","memory_session_id")&&r++,n("pending_messages","claude_session_id","content_session_id")&&r++,n("observations","sdk_session_id","memory_session_id")&&r++,n("session_summaries","sdk_session_id","memory_session_id")&&r++,n("user_prompts","claude_session_id","content_session_id")&&r++,this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(17,new Date().toISOString()),r>0?f.debug("DB",`Successfully renamed ${r} session ID columns`):f.debug("DB","No session ID column renames needed (already up to date)")}addFailedAtEpochColumn(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(20))return;this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="failed_at_epoch")||(this.db.run("ALTER TABLE pending_messages ADD COLUMN failed_at_epoch INTEGER"),f.debug("DB","Added failed_at_epoch column to pending_messages table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(20,new Date().toISOString())}addOnUpdateCascadeToForeignKeys(){let e=!this.hasMemorySessionIdOnUpdateCascade("observations"),r=!this.hasMemorySessionIdOnUpdateCascade("session_summaries");if(!e&&!r){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString());return}f.debug("DB","Adding ON UPDATE CASCADE to FK constraints on observations and session_summaries"),this.db.run("PRAGMA foreign_keys = OFF"),this.db.run("BEGIN TRANSACTION");let n=["id","memory_session_id","project","text","type","title","subtitle","facts","narrative","concepts","files_read","files_modified","prompt_number","discovery_tokens","created_at","created_at_epoch"],s=`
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
    `,i=["id","memory_session_id","project","request","investigated","learned","completed","next_steps","files_read","files_edited","notes","prompt_number","discovery_tokens","created_at","created_at_epoch"],c=`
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
    `,a=`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `;try{e&&(this.db.run("DROP TRIGGER IF EXISTS observations_ai"),this.db.run("DROP TRIGGER IF EXISTS observations_ad"),this.db.run("DROP TRIGGER IF EXISTS observations_au"),this.db.run("DROP TABLE IF EXISTS observations_new"),this.recreateObservationsWithCascade(s,n,o)),r&&(this.db.run("DROP TRIGGER IF EXISTS session_summaries_ai"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_ad"),this.db.run("DROP TRIGGER IF EXISTS session_summaries_au"),this.db.run("DROP TABLE IF EXISTS session_summaries_new"),this.recreateSessionSummariesWithCascade(c,i,a)),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(21,new Date().toISOString()),this.db.run("COMMIT"),this.db.run("PRAGMA foreign_keys = ON"),f.debug("DB","Successfully added ON UPDATE CASCADE to FK constraints")}catch(d){throw this.db.run("ROLLBACK"),this.db.run("PRAGMA foreign_keys = ON"),d instanceof Error?d:new Error(String(d))}}recreateObservationsWithCascade(e,r,n){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("observations","observations_new",r).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO observations_new (${o}) SELECT ${o} FROM observations`),this.db.run("DROP TABLE observations"),this.db.run("ALTER TABLE observations_new RENAME TO observations"),this.db.run(n),this.recreateFtsTriggersIfIndexed("observations")}recreateSessionSummariesWithCascade(e,r,n){this.db.run(e);let o=this.carryLiveColumnsOntoNewTable("session_summaries","session_summaries_new",r).map(i=>`"${i}"`).join(", ");this.db.run(`INSERT INTO session_summaries_new (${o}) SELECT ${o} FROM session_summaries`),this.db.run("DROP TABLE session_summaries"),this.db.run("ALTER TABLE session_summaries_new RENAME TO session_summaries"),this.db.run(n),this.recreateFtsTriggersIfIndexed("session_summaries")}addObservationContentHashColumn(){if(this.db.query("PRAGMA table_info(observations)").all().some(n=>n.name==="content_hash")){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString());return}this.db.run("ALTER TABLE observations ADD COLUMN content_hash TEXT"),this.db.run("UPDATE observations SET content_hash = substr(hex(randomblob(8)), 1, 16) WHERE content_hash IS NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_content_hash ON observations(content_hash, created_at_epoch)"),f.debug("DB","Added content_hash column to observations table with backfill and index"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(22,new Date().toISOString())}addSessionCustomTitleColumn(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(23),n=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(s=>s.name==="custom_title");e&&n||(n||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN custom_title TEXT"),f.debug("DB","Added custom_title column to sdk_sessions table")),e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(23,new Date().toISOString()))}addSessionPlatformSourceColumn(){let r=this.db.query("PRAGMA table_info(sdk_sessions)").all().some(i=>i.name==="platform_source"),s=this.db.query("PRAGMA index_list(sdk_sessions)").all().some(i=>i.name==="idx_sdk_sessions_platform_source");this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(24)&&r&&s||(r||(this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${y}'`),f.debug("DB","Added platform_source column to sdk_sessions table")),this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${y}'
      WHERE platform_source IS NULL OR platform_source = ''
    `),s||this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(24,new Date().toISOString()))}addObservationModelColumns(){let e=this.db.query("PRAGMA table_info(observations)").all(),r=e.some(s=>s.name==="generated_by_model"),n=e.some(s=>s.name==="relevance_count");r&&n||(r||this.db.run("ALTER TABLE observations ADD COLUMN generated_by_model TEXT"),n||this.db.run("ALTER TABLE observations ADD COLUMN relevance_count INTEGER DEFAULT 0"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(26,new Date().toISOString()))}ensureSDKSessionsObservedColumns(){let e=this.db.query("PRAGMA table_info(sdk_sessions)").all(),r=e.some(s=>s.name==="observed_model"),n=e.some(s=>s.name==="observed_billing");r&&n||(r||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_model TEXT"),n||this.db.run("ALTER TABLE sdk_sessions ADD COLUMN observed_billing TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(50,new Date().toISOString()))}ensureToolUsesTable(){zi(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(51,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(75,new Date().toISOString())}ensureDeliverablesTable(){aa(this.db)}recordDeliverable(e){return ca(this.db,e)}getDeliverable(e){return da(this.db,e)}ensureWorkStateTable(){_a(this.db),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(61,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(66,new Date().toISOString()),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(67,new Date().toISOString())}ensureProjectRecencyIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase_recent ON observations(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_recent ON observations(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase_recent ON session_summaries(project COLLATE NOCASE, created_at_epoch DESC)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_recent ON session_summaries(merged_into_project COLLATE NOCASE, created_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(63,new Date().toISOString())}ensureViewerDateIndexes(){let e=fe("created_at_epoch");for(let r of["observations","session_summaries","user_prompts"])this.db.run(`CREATE INDEX IF NOT EXISTS idx_${r}_created_ms ON ${r}(${e} DESC, id DESC)`)}ensureSessionCatalogRecencyIndex(){this.db.run(`CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase_recent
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
        `);this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(74,new Date().toISOString())})()}hasCommittedToolUse(e,r,n){return!r||!n?!1:this.db.prepare(`
      SELECT 1 FROM committed_observation_tool_uses
      WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ?
    `).get(v(e),r,n)!=null}markSessionDeleted(e,r,n){let s=Date.now();this.db.prepare(`
      INSERT INTO deleted_content_sessions
        (platform_source, content_session_id, deleted_at_epoch_ms)
      VALUES (?, ?, ?)
      ON CONFLICT(platform_source, content_session_id)
      DO UPDATE SET deleted_at_epoch_ms = MAX(deleted_at_epoch_ms, excluded.deleted_at_epoch_ms)
    `).run(v(e),r,s),n&&this.db.prepare(`
        INSERT OR IGNORE INTO deleted_memory_sessions
          (memory_session_id, deleted_at_epoch_ms)
        VALUES (?, ?)
      `).run(n,s)}isSessionDeleted(e,r){return this.getSessionDeletedAtEpochMs(e,r)!==null}getSessionDeletedAtEpochMs(e,r){return this.db.prepare(`
      SELECT deleted_at_epoch_ms FROM deleted_content_sessions
      WHERE platform_source = ? AND content_session_id = ?
    `).get(v(e),r)?.deleted_at_epoch_ms??null}isBeforeSessionDeletion(e,r,n){let s=this.getSessionDeletedAtEpochMs(e,r);return s===null?!1:!(typeof n=="number"&&Number.isFinite(n)&&n>s)}markCommittedToolUses(e){if(!e.contentSessionId)throw new Error("Committed tool uses require a content session");let r=this.cachedStatement(`
      INSERT OR IGNORE INTO committed_observation_tool_uses
      (platform_source, content_session_id, tool_use_id, committed_at_epoch_ms)
      VALUES (?, ?, ?, ?)
    `),n=v(e.platformSource),s=Date.now();this.db.transaction(()=>{for(let o of new Set(e.toolUseIds))o&&r.run(n,e.contentSessionId,o,s)})()}isHookSpoolEntryConsumed(e){return this.db.prepare("SELECT 1 FROM hook_spool_consumed WHERE entry_key = ?").get(e)!=null}markHookSpoolEntryConsumed(e,r){this.db.prepare("INSERT INTO hook_spool_consumed (entry_key, consumed_at_epoch_ms) VALUES (?, ?) ON CONFLICT(entry_key) DO UPDATE SET consumed_at_epoch_ms = excluded.consumed_at_epoch_ms").run(e,r)}clearHookSpoolEntryConsumed(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE entry_key = ?").run(e)}pruneHookSpoolConsumedMarkersBefore(e){this.db.prepare("DELETE FROM hook_spool_consumed WHERE consumed_at_epoch_ms < ?").run(e)}ensureTelegramWrapupsTable(){this.db.run(`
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
    `),this.db.run("CREATE INDEX IF NOT EXISTS idx_telegram_wrapups_platform_content ON telegram_wrapups(platform_source, content_session_id)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(52,new Date().toISOString())}ensureReinforcementColumns(){let e=this.db.query("PRAGMA table_info(observations)").all();e.some(r=>r.name==="reinforcement_dates")||this.db.run("ALTER TABLE observations ADD COLUMN reinforcement_dates TEXT"),e.some(r=>r.name==="last_reinforced")||this.db.run("ALTER TABLE observations ADD COLUMN last_reinforced TEXT"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(_l,new Date().toISOString())}dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(){let e=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'trigger'
        AND name IN ('observations_au', 'session_summaries_au')
        AND sql NOT LIKE '%UPDATE OF%'
    `).all().map(n=>n.name),r=this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE name IN ('user_prompts_fts', 'user_prompts_ai', 'user_prompts_ad', 'user_prompts_au')
    `).all();if(e.length>0||r.length>0){this.db.run("BEGIN TRANSACTION");try{e.includes("observations_au")&&(this.db.run("DROP TRIGGER observations_au"),this.db.run(as)),e.includes("session_summaries_au")&&(this.db.run("DROP TRIGGER session_summaries_au"),this.db.run(cs)),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ai"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_ad"),this.db.run("DROP TRIGGER IF EXISTS user_prompts_au"),this.db.run("DROP TABLE IF EXISTS user_prompts_fts"),this.db.run("COMMIT")}catch(n){throw this.db.run("ROLLBACK"),f.error("DB","Failed to scope FTS update triggers / drop user_prompts_fts, rolled back",{},n instanceof Error?n:new Error(String(n))),n}f.info("DB","Scoped FTS update triggers to indexed columns and dropped the write-only user_prompts_fts",{rescopedTriggers:e,droppedUserPromptsFts:r.length>0})}this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(54,new Date().toISOString())}ensureMergedIntoProjectColumns(){this.db.query("PRAGMA table_info(observations)").all().some(n=>n.name==="merged_into_project")||this.db.run("ALTER TABLE observations ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into ON observations(merged_into_project)"),this.db.query("PRAGMA table_info(session_summaries)").all().some(n=>n.name==="merged_into_project")||this.db.run("ALTER TABLE session_summaries ADD COLUMN merged_into_project TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into ON session_summaries(merged_into_project)")}requeuePromptsDeadLetteredForSize(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(60))return;let r="canonical content: body exceeds % UTF-8 bytes";this.db.transaction(()=>{let n=this.db.prepare(`
        UPDATE user_prompts SET synced_at = NULL
        WHERE synced_at = -1 AND origin_device_id IS NULL
          AND CAST(id AS TEXT) IN (
            SELECT origin_local_id FROM sync_dead_letter
            WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
          )
      `).run(r);this.db.prepare(`
        DELETE FROM sync_dead_letter WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
      `).run(r),n.changes>0&&f.info("DB","Re-queued prompts quarantined for size before the cloud-sync prompt clamp",{prompts:n.changes}),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(60,new Date().toISOString())})()}ensureSessionProjectKeySourceColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(r=>r.name==="project_key_source")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN project_key_source TEXT"),f.debug("DB","Added project_key_source column to sdk_sessions table")),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(59,new Date().toISOString())}ensureBranchScopeColumns(){for(let e of["observations","session_summaries"]){let r=this.db.query(`PRAGMA table_info(${e})`).all();r.some(n=>n.name==="branch")||this.db.run(`ALTER TABLE ${e} ADD COLUMN branch TEXT`),r.some(n=>n.name==="commit_sha")||this.db.run(`ALTER TABLE ${e} ADD COLUMN commit_sha TEXT`)}this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_commit ON observations(project, commit_sha) WHERE commit_sha IS NOT NULL"),this.db.run("CREATE INDEX IF NOT EXISTS idx_session_summaries_project_commit ON session_summaries(project, commit_sha) WHERE commit_sha IS NOT NULL"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(81,new Date().toISOString())}ensureSessionCwdColumn(){this.db.query("PRAGMA table_info(sdk_sessions)").all().some(r=>r.name==="cwd")||(this.db.run("ALTER TABLE sdk_sessions ADD COLUMN cwd TEXT"),f.debug("DB","Added cwd column to sdk_sessions table (#2864)")),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_cwd ON sdk_sessions(cwd)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(53,new Date().toISOString())}ensureProjectNocaseIndexes(){this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_project_nocase ON observations(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase ON observations(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase ON session_summaries(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase ON session_summaries(merged_into_project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase ON sdk_sessions(project COLLATE NOCASE)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(55,new Date().toISOString())}ensureAdvisorCallsTable(){this.db.run(`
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
    `),this.db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_advisor_calls_tool_use ON advisor_calls(tool_use_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_session ON advisor_calls(session_db_id)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project ON advisor_calls(project)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_project_nocase ON advisor_calls(project COLLATE NOCASE)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_advisor_calls_occurred ON advisor_calls(occurred_at_epoch DESC)"),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(58,new Date().toISOString())}recordAdvisorCall(e){let r=new Date,n=this.db.prepare(`
      INSERT OR IGNORE INTO advisor_calls
      (session_db_id, content_session_id, project, platform_source, tool_use_id, advisor_model, cwd, last_user_message, transcript_path, transcript_byte_offset, advice, occurred_at_epoch, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.sessionDbId,e.contentSessionId,e.project,e.platformSource,e.toolUseId,e.advisorModel??null,e.cwd??null,e.lastUserMessage??null,e.transcriptPath??null,e.transcriptByteOffset??null,e.advice,e.occurredAtEpoch,r.toISOString(),r.getTime());return n.changes>0?{id:Number(n.lastInsertRowid),inserted:!0}:{id:this.db.prepare("SELECT id FROM advisor_calls WHERE tool_use_id = ?").get(e.toolUseId)?.id??0,inserted:!1}}getAdvisorCalls(e,r,n,s){let o="SELECT * FROM advisor_calls",i=[],c=[];n?(c.push("project COLLATE NOCASE = ?"),i.push(n)):(c.push("project != ?"),i.push(Oe)),s&&(c.push("platform_source = ?"),i.push(s)),o+=` WHERE ${c.join(" AND ")}`,o+=" ORDER BY occurred_at_epoch DESC LIMIT ? OFFSET ?",i.push(r+1,e);let a=this.db.prepare(o).all(...i);return{items:a.slice(0,r),hasMore:a.length>r,offset:e,limit:r}}getAdvisorCallById(e){return this.db.prepare("SELECT * FROM advisor_calls WHERE id = ?").get(e)??null}addObservationSubagentColumns(){let e=this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(27),r=this.db.query("PRAGMA table_info(observations)").all(),n=r.some(i=>i.name==="agent_type"),s=r.some(i=>i.name==="agent_id");n||this.db.run("ALTER TABLE observations ADD COLUMN agent_type TEXT"),s||this.db.run("ALTER TABLE observations ADD COLUMN agent_id TEXT"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_type ON observations(agent_type)"),this.db.run("CREATE INDEX IF NOT EXISTS idx_observations_agent_id ON observations(agent_id)");let o=this.db.query("PRAGMA table_info(pending_messages)").all();if(o.length>0){let i=o.some(a=>a.name==="agent_type"),c=o.some(a=>a.name==="agent_id");i||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_type TEXT"),c||this.db.run("ALTER TABLE pending_messages ADD COLUMN agent_id TEXT")}e||this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(27,new Date().toISOString())}ensurePendingMessagesToolUseIdColumn(){if(this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all().length===0){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString());return}this.db.query("PRAGMA table_info(pending_messages)").all().some(s=>s.name==="tool_use_id")||this.db.run("ALTER TABLE pending_messages ADD COLUMN tool_use_id TEXT"),this.db.run("BEGIN TRANSACTION");try{this.dedupePendingMessagesByToolUseId(),this.db.run("COMMIT")}catch(s){this.db.run("ROLLBACK");let o=s instanceof Error?s:new Error(String(s));throw f.error("DB","Failed to de-dupe pending_messages by tool_use_id, rolled back",{},o),s}}dedupePendingMessagesByToolUseId(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(28,new Date().toISOString())}addObservationsUniqueContentHashIndex(){if(this.db.prepare("SELECT version FROM schema_versions WHERE version = ?").get(29))return;let r=this.db.query("PRAGMA table_info(observations)").all(),n=r.some(o=>o.name==="memory_session_id"),s=r.some(o=>o.name==="content_hash");if(!n||!s){this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString());return}this.db.run("BEGIN TRANSACTION");try{this.dedupeObservationsByContentHash(),this.db.run("COMMIT")}catch(o){this.db.run("ROLLBACK");let i=o instanceof Error?o:new Error(String(o));throw f.error("DB","Failed to de-dupe observations by content_hash, rolled back",{},i),o}}dedupeObservationsByContentHash(){this.db.run(`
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
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(29,new Date().toISOString())}addObservationsMetadataColumn(){this.db.query("PRAGMA table_info(observations)").all().some(n=>n.name==="metadata")||(this.db.run("ALTER TABLE observations ADD COLUMN metadata TEXT"),f.debug("DB","Added metadata column to observations table (#2116)")),this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_observations_source_fingerprint ON observations(
        project,
        CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END,
        id DESC
      ) WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END IS NOT NULL
    `),this.db.prepare("INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)").run(30,new Date().toISOString())}updateMemorySessionId(e,r){let n=this.db.prepare(`
      SELECT memory_session_id
      FROM sdk_sessions
      WHERE id = ?
    `).get(e);!n||n.memory_session_id===r||this.db.transaction(()=>{this.db.prepare(`
        UPDATE sdk_sessions
        SET memory_session_id = ?
        WHERE id = ?
      `).run(r,e),this.db.prepare(`
        UPDATE tool_uses
        SET memory_session_id = ?
        WHERE session_db_id = ?
      `).run(r,e),r&&this.requeuePromptSync(e)})()}enqueueMutationOp(e,r){if(!this.syncOpsEnabled)return;let n=JSON.parse(JSON.stringify(r));if(n.op==="set_prompt_session"){let s=n.target;s?.origin_device_id===null&&(s.origin_device_id="self")}mn(n),r.op==="set_prompt_session"&&this.cachedStatement(`
        DELETE FROM sync_outbox
        WHERE json_valid(body)
          AND json_extract(body, '$.op') = 'set_prompt_session'
          AND json_extract(body, '$.target.origin_device_id') IS ?
          AND json_extract(body, '$.target.origin_local_id') = ?
      `).run(r.target?.origin_device_id??null,String(r.target?.origin_local_id??"")),this.cachedStatement(`
      INSERT INTO sync_outbox (op_uuid, rev, body, created_at_epoch)
      VALUES (?, ?, ?, ?)
    `).run((0,At.randomUUID)(),String(e),JSON.stringify(r),Date.now())}requeuePromptSync(e){if(!this.syncOpsEnabled)return;let r=this.cachedStatement(`
      SELECT memory_session_id, project, content_session_id, platform_source
      FROM sdk_sessions WHERE id = ?
    `).get(e);if(!r?.memory_session_id)return;this.db.transaction(()=>{let s=this.cachedStatement(`
        SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
      `).all(e);if(s.length===0)return;let o=this.cachedStatement(`
        UPDATE user_prompts SET sync_rev = ?, synced_at = NULL
        WHERE id = ? AND origin_device_id IS NULL
      `);for(let i of s){let c=et(i.sync_rev);o.run(c,i.id),this.enqueueMutationOp(c,{op:"set_prompt_session",target:{origin_device_id:null,origin_local_id:i.id},fields:{memory_session_id:r.memory_session_id,project:r.project,content_session_id:r.content_session_id,platform_source:r.platform_source}})}})()}markSessionCompleted(e){let r=Date.now(),n=new Date(r).toISOString();this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'completed', completed_at = ?, completed_at_epoch = ?
      WHERE id = ?
    `).run(n,r,e)}reopenCompletedSession(e){this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'active', completed_at = NULL, completed_at_epoch = NULL
      WHERE id = ? AND status = 'completed'
    `).run(e)}ensureMemorySessionIdRegistered(e,r,n){let s=this.db.prepare(`
      SELECT id, memory_session_id, worker_port FROM sdk_sessions WHERE id = ?
    `).get(e);if(!s)throw new Error(`Session ${e} not found in sdk_sessions`);return s.memory_session_id===null?(this.db.transaction(()=>{this.db.prepare(`
          UPDATE sdk_sessions SET memory_session_id = ? WHERE id = ?
        `).run(r,e),this.requeuePromptSync(e)})(),f.info("DB","Registered memory_session_id before storage (FK fix)",{sessionDbId:e,newId:r})):s.memory_session_id!==r&&f.debug("DB","Keeping the registered memory_session_id",{sessionDbId:e,registered:s.memory_session_id,offered:r}),typeof n=="number"&&s.worker_port!==n&&this.db.prepare(`
        UPDATE sdk_sessions SET worker_port = ? WHERE id = ?
      `).run(n,e),s.memory_session_id??r}getProjectReadKeys(e){return er(this.db,e)}getAllProjects(e){let r=e?v(e):void 0,n=`
      SELECT DISTINCT project
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND project != ?
    `,s=[Oe];return r&&(n+=" AND COALESCE(platform_source, ?) = ?",s.push(y,r)),n+=" ORDER BY project ASC",this.db.prepare(n).all(...s).map(i=>i.project)}getProjectCatalog(e=!1){let r=this.db.prepare(`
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
    `).all(Oe),n=[],s=new Set,o=new Map,i=new Map;for(let a of r){let d=v(a.platform_source),u=o.get(d);if(u||o.set(d,u=new Set),u.add(a.project),a.cwd){let _=i.get(a.project);_||i.set(a.project,_=new Set),_.add(a.cwd)}s.has(a.project)||(s.add(a.project),n.push(a.project))}let c=Vi([...o.keys()]);return{projects:n,sources:c,...e&&{checkoutPathsByProject:Object.fromEntries([...i].map(([a,d])=>[a,[...d]])),projectMerges:this.db.query(`
          SELECT DISTINCT project AS source, merged_into_project AS target FROM observations
          WHERE merged_into_project COLLATE NOCASE IS NOT NULL
          UNION
          SELECT DISTINCT project, merged_into_project FROM session_summaries
          WHERE merged_into_project COLLATE NOCASE IS NOT NULL
        `).all()},projectsBySource:Object.fromEntries(c.map(a=>[a,[...o.get(a)??[]]]))}}getSessionCatalog(e={}){let r=Math.min(Math.max(Math.trunc(e.limit??cl),1),dl),n=Math.max(Math.trunc(e.offset??0),0),s=`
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
          SELECT TRIM(ss.request, ${us})
          FROM session_summaries ss
          WHERE ss.memory_session_id = s.memory_session_id
            AND TRIM(ss.request, ${us}) != ''
            AND ss.created_at_epoch = (
              SELECT MAX(newest.created_at_epoch)
              FROM session_summaries newest
              WHERE newest.memory_session_id = s.memory_session_id
                AND TRIM(newest.request, ${us}) != ''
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
    `,o=[Oe],i="";e.platformSource&&(i=` AND COALESCE(s.platform_source, '${y}') = ?`,o.push(v(e.platformSource)));let c=e.project,a=()=>{let u=c?er(this.db,[c],{includeStoredSpellings:!1}):[],_=c?me("s",u.length?u:[c],{includeMerged:!1}):null,E=this.db.prepare(`${s}${i}${_?` AND ${_.sql}`:""}
        ORDER BY s.started_at_epoch DESC, s.id DESC LIMIT ? OFFSET ?
      `).all(...o,..._?.params??[],r+1,n);if(c&&u.length>1){let l=Zt(c);for(let p of E)Zt(p.project)!==l&&(p.merged_into_project=c)}return E},d=c?this.db.transaction(a)():a();return{sessions:d.slice(0,r).map(u=>({...u,first_prompt:wa(u.first_prompt)})),hasMore:d.length>r}}getUserPromptById(e){return this.db.prepare(`
      SELECT
        up.*,
        s.memory_session_id,
        s.project,
        COALESCE(s.platform_source, '${y}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ?
    `).get(e)}findRecentDuplicateUserPrompt(e,r,n,s){return Da(this.db,e,ze(r),n,this.resolvePromptSessionDbId(e,s)??void 0)}getRecentSessionsWithStatus(e,r=3,n){let s=this.getProjectReadKeys([e]),o=me("s",s.length?s:[e],{includeMerged:!1}),i=[...o.params],c="";return n&&(c=`AND COALESCE(NULLIF(s.platform_source, ''), '${y}') = ?`,i.push(v(n))),i.push(r),this.db.prepare(`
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
        ${c}
        ORDER BY s.started_at_epoch DESC
        LIMIT ?
      )
      ORDER BY started_at_epoch ASC
    `).all(...i)}getObservationsForSession(e,r){let n=[e],s="";return r&&(s=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions s
          WHERE s.memory_session_id = observations.memory_session_id
            AND COALESCE(NULLIF(s.platform_source, ''), '${y}') = ?
        )
      `,n.push(v(r))),this.db.prepare(`
      SELECT title, subtitle, type, prompt_number
      FROM observations
      WHERE memory_session_id = ?
      ${s}
      ORDER BY created_at_epoch ASC
    `).all(...n)}getObservationById(e,r){return r?this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.id = ?
        AND COALESCE(NULLIF(s.platform_source, ''), '${y}') = ?
    `).get(e,v(r))||null:this.db.prepare(`
        SELECT *
        FROM observations
        WHERE id = ?
      `).get(e)||null}upsertToolUse(e){return Qi(this.db,e)}linkToolUsesToObservation(e){return Zi(this.db,e)}getToolUsesByIds(e,r={}){return ta(this.db,e,r)}queryToolUses(e={}){return ra(this.db,e)}queryToolUseIndex(e={}){return na(this.db,e)}appendWorkStateEntry(e){let r=la(this.db,e);return xe({projects:[e.project]},"appendWorkStateEntry","additive",{kinds:["work_state"],workStateLists:[e.listName]}),r}setLocalSyncDeviceId(e){this.localSyncDeviceId=e,e&&this.db.query("UPDATE library_local_identity SET device_id=? WHERE singleton=1 AND device_id<>?").run(e,e),Ba(this.db,e),Gn(this.db)}getLocalSyncDeviceId(){return this.localSyncDeviceId}getWorkStateEntries(e,r){return ua(Ea(this.db,this.getProjectReadKeys(e),r,this.localSyncDeviceId),e)}countToolUses(e={}){return oa(this.db,e)}getObservationsByIds(e,r={}){if(e.length===0)return[];let{orderBy:n="date_desc",platformSource:s,type:o,concepts:i,files:c,hasToolError:a,omitMetadata:d}=r,u=_s(r.limit),_=n==="relevance",E=n==="date_asc"?"ASC":"DESC",l=_?"":`ORDER BY ${fe("o.created_at_epoch")} ${E}, o.id ${E}`,p=u&&!_?"LIMIT ?":"",h=[JSON.stringify(e)],N=[],b=tr("o",r,{includeMerged:!0});if(b&&(N.push(b.sql),h.push(...b.params)),s&&(N.push(`COALESCE(NULLIF(s.platform_source, ''), '${y}') = ?`),h.push(v(s))),o)if(Array.isArray(o)){let T=o.map(()=>"?").join(",");N.push(`o.type IN (${T})`),h.push(...o)}else N.push("o.type = ?"),h.push(o);if(i){let T=Array.isArray(i)?i:[i],m=T.map(()=>`EXISTS (SELECT 1 FROM json_each(${nc}) WHERE type = 'text' AND value = ?)`);m.length>0&&(h.push(...T),N.push(`(${m.join(" OR ")})`))}if(c){let T=Array.isArray(c)?c:[c],m=F=>`CASE WHEN json_valid(${F}) THEN CASE WHEN json_type(${F}) = 'array' THEN ${F} ELSE '[]' END ELSE '[]' END`,x=T.map(()=>`(EXISTS (SELECT 1 FROM json_each(${m("o.files_read")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM json_each(${m("o.files_modified")}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\'))`);x.length>0&&(T.forEach(F=>{let I=F.replace(/\\/g,"/").replace(/[\\%_]/g,"\\$&");h.push(`%${I}%`,`%${I}%`)}),N.push(`(${x.join(" OR ")})`))}a===!0&&N.push(Kn("o"));let L=N.length>0?`WHERE o.id IN (SELECT value FROM json_each(?)) AND ${N.join(" AND ")}`:"WHERE o.id IN (SELECT value FROM json_each(?))";p&&h.push(u);let S=this.db.prepare(`
      SELECT o.*
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      ${L}
      ${l}
      ${p}
    `).all(...h).map(T=>{let m=Vn(T.metadata);if(d){let{metadata:x,...F}=T;return{...F,...m}}return{...T,...m}});if(!_)return S;let R=new Map(S.map(T=>[T.id,T])),D=e.map(T=>R.get(T)).filter(T=>!!T);return u?D.slice(0,u):D}getSummaryForSession(e,r){let n=[e],s="";return r&&(s=`
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions sdk
          WHERE sdk.memory_session_id = session_summaries.memory_session_id
            AND COALESCE(NULLIF(sdk.platform_source, ''), '${y}') = ?
        )
      `,n.push(v(r))),this.db.prepare(`
      SELECT
        request, investigated, learned, completed, next_steps,
        files_read, files_edited, notes, prompt_number, created_at,
        created_at_epoch
      FROM session_summaries
      WHERE memory_session_id = ?
      ${s}
      ORDER BY created_at_epoch DESC, id DESC
      LIMIT 1
    `).get(...n)||null}getSessionById(e){return this.db.prepare(`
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
    `).get(y,v(r),e)?.id??null}claimTelegramWrapup({platformSource:e,contentSessionId:r,project:n,routeKey:s,summaryCreatedAtEpoch:o}){let i=Date.now();return this.db.prepare(`
      INSERT OR IGNORE INTO telegram_wrapups
      (platform_source, content_session_id, project, route_key, summary_created_at_epoch, status, claimed_at_epoch, sent_at_epoch)
      VALUES (?, ?, ?, ?, ?, 'claimed', ?, NULL)
    `).run(v(e),r,n,s,o,i).changes===1?!0:this.db.prepare(`
      UPDATE telegram_wrapups
      SET summary_created_at_epoch = ?, claimed_at_epoch = ?, sent_at_epoch = NULL
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
        AND claimed_at_epoch <= ?
    `).run(o,i,v(e),r,n,s,i-mc).changes===1}markTelegramWrapupSent({platformSource:e,contentSessionId:r,project:n,routeKey:s}){this.db.prepare(`
      UPDATE telegram_wrapups
      SET status = 'sent', sent_at_epoch = ?
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(Date.now(),v(e),r,n,s)}releaseTelegramWrapupClaim({platformSource:e,contentSessionId:r,project:n,routeKey:s}){this.db.prepare(`
      DELETE FROM telegram_wrapups
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(v(e),r,n,s)}setSessionObservedMetadata(e,r,n){this.db.prepare(`
      UPDATE sdk_sessions
      SET observed_model = COALESCE(?, observed_model),
          observed_billing = COALESCE(?, observed_billing)
      WHERE id = ?
    `).run(r||null,n||null,e)}getSdkSessionsBySessionIds(e,r=[]){if(e.length===0&&r.length===0)return[];let n=[...new Set(e),...new Set(r)],s=new Map;for(let o=0;o<n.length;o+=500){let i=n.slice(o,o+500),c=i.filter(_=>typeof _=="string"),a=i.filter(_=>typeof _=="number"),d=[];c.length&&d.push(`memory_session_id IN (${c.map(()=>"?").join(",")})`),a.length&&d.push(`id IN (SELECT session_db_id FROM user_prompts WHERE id IN (${a.map(()=>"?").join(",")}))`);let u=this.db.prepare(`
        SELECT id, content_session_id, memory_session_id, project,
               COALESCE(platform_source, '${y}') as platform_source,
               user_prompt, custom_title,
               started_at, started_at_epoch, completed_at, completed_at_epoch, status
        FROM sdk_sessions
        WHERE ${d.join(" OR ")}
        ORDER BY started_at_epoch DESC
      `);for(let _ of u.all(...i))s.set(_.id,_)}return[...s.values()].sort((o,i)=>i.started_at_epoch-o.started_at_epoch)}getPromptNumberFromUserPrompts(e,r,n,s={}){let o=this.resolvePromptSessionDbId(e,r),i=o!==null?"session_db_id = ?":"content_session_id = ?",c=o!==null?o:e,a;if(n!==void 0?a=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i} AND created_at_epoch <= ?
      `).get(c,n).count:a=this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${i}
      `).get(c).count,o!==null&&s.includePrivateTurns!==!1){let d=n!==void 0?this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch <= ?").get(o,n):this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ?").get(o);a=Math.max(a,d.count)}return a}savePrivatePromptTurn(e,r,n){return this.db.transaction(()=>{let s=n!=null&&Number.isSafeInteger(n)&&n>0?n:Date.now(),o=this.db.prepare("SELECT prompt_number FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch = ?").get(r,s);if(o)return o.prompt_number;let i=this.getPromptNumberFromUserPrompts(e,r)+1;return this.db.prepare("INSERT OR IGNORE INTO private_prompt_turns(session_db_id, prompt_number, created_at_epoch) VALUES (?, ?, ?)").run(r,i,s),Fr(this.db,r,s),this.db.prepare("SELECT COALESCE(MAX(prompt_number), 0) as n FROM private_prompt_turns WHERE session_db_id = ?").get(r).n}).immediate()}hasPrivatePromptTurnAfter(e,r){return this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number > ? LIMIT 1").get(e,r)!==null}latestPromptTurnBoundaryAt(e){return this.db.prepare(`
      SELECT MAX(at) AS at FROM (
        SELECT MAX(created_at_epoch) AS at FROM user_prompts WHERE session_db_id = ?
        UNION ALL
        SELECT MAX(created_at_epoch) AS at FROM private_prompt_turns WHERE session_db_id = ?
      )
    `).get(e,e)?.at??null}getMainThreadPrompts(e,r){let n=this.resolvePromptSessionDbId(e,void 0,r);return n===null?null:va(this.db,n)}getLatestPromptTextFromUserPrompts(e,r){let n=this.resolvePromptSessionDbId(e,r),s=n!==null?"session_db_id = ?":"content_session_id = ?",o=n!==null?n:e;return this.db.prepare(`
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
    `).get()?.newest??null}createSDKSession(e,r,n,s,o,i){let c=new Date,a=c.getTime(),d=o?v(o):y;if(this.isBeforeSessionDeletion(d,e,i))throw new Error("session_deleted");let u=ze(n);return s&&this.validateSetTitleMutation(e,d,s),this.db.transaction(()=>{let _=this.db.prepare(`
        SELECT id, platform_source
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
      `).get(y,d,e);if(_){if(r&&this.db.prepare(`
            UPDATE sdk_sessions SET project = ?
            WHERE id = ? AND (project IS NULL OR project = '' OR (project = 'unknown' AND cwd IS NULL))
          `).run(r,_.id),u&&u!==ar&&this.db.prepare(`
            UPDATE sdk_sessions SET user_prompt = ?
            WHERE id = ? AND (user_prompt IS NULL OR user_prompt = '' OR user_prompt = ?)
          `).run(u,_.id,ar),s){let l=this.db.prepare("SELECT custom_title FROM sdk_sessions WHERE id = ?").get(_.id);l&&l.custom_title===null&&(this.db.prepare(`
              UPDATE sdk_sessions SET custom_title = ?
              WHERE id = ? AND custom_title IS NULL
            `).run(s,_.id),this.enqueueSetTitleOp(e,d,s))}return _.id}let E=this.db.prepare(`
        INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title, started_at, started_at_epoch, status)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'active')
      `).run(e,r,d,u,s||null,c.toISOString(),a);return s&&this.enqueueSetTitleOp(e,d,s),Number(E.lastInsertRowid)}).immediate()}setSessionCwd(e,r,n){r.trim()&&this.db.prepare("UPDATE sdk_sessions SET cwd = ?, project_key_source = ? WHERE id = ? AND cwd IS NULL").run(r,n??null,e)}getSessionCwd(e){return this.db.prepare("SELECT cwd FROM sdk_sessions WHERE id = ?").get(e)?.cwd??null}getRecordedFolderForConversation(e,r){let n=this.db.prepare("SELECT cwd FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?").get(e,r);return n?{sessionIsRecorded:!0,recordedFolder:n.cwd??null}:{sessionIsRecorded:!1,recordedFolder:null}}enqueueSetTitleOp(e,r,n){let s=this.validateSetTitleMutation(e,r,n);this.enqueueMutationOp("1",s)}validateSetTitleMutation(e,r,n){let s={op:"set_title",target:{content_session_id:e,platform_source:r},fields:{custom_title:n}};return mn(s),s}promptCommitted(e,r,n){if(this.db.inTransaction)return;this.notifySearchDocumentSaved("prompt",n);let s=r===null?null:this.db.prepare("SELECT project FROM sdk_sessions WHERE id = ?").get(r);xe(s?{projects:[s.project]}:"all",e,"additive",{kinds:["prompt"]})}saveUserPrompt(e,r,n,s,o,i,c,a,d=!1,u){let _=new Date(c??Date.now()),E=_.getTime(),l=ze(n),p=this.resolvePromptSessionDbId(e,s),h=this.db.prepare(`
      INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, native_prompt_id, native_prompt_hash, submitted_by_agent_id, live_owner_input, live_owner_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),N=this.db.transaction(()=>{let b=h.run(p,e,r,l,_.toISOString(),E,o??null,i??null,a??null,Number(d),d?u??null:null),L=Number(b.lastInsertRowid);return Fr(this.db,p,E,L),L}).immediate();return this.promptCommitted("saveUserPrompt",p,N),N}saveNativeUserPrompt(e,r,n,s,o=s,i={}){if(!n||n.length>256||/[\s\x00-\x1f\x7f]/.test(n))throw new Error("Invalid native prompt identity");let c=ze(s),a=(0,At.createHash)("sha256").update(qe(o).trim()).digest("hex"),d=this.db.transaction(()=>{let u=this.db.prepare(`SELECT id, prompt_number, native_prompt_hash FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id = ?`).get(r,n);if(u){if(u.native_prompt_hash!==a)throw new Error("Native prompt identity was reused with different text");return{id:u.id,promptNumber:u.prompt_number,duplicate:!0}}let _=this.getPromptNumberFromUserPrompts(e,r)+1;return i.reopenSession!==!1&&this.reopenCompletedSession(r),{id:this.saveUserPrompt(e,_,c,r,n,a,i.createdAtEpoch,i.liveOwnerInput?"":void 0,i.liveOwnerInput,i.liveOwnerId),promptNumber:_,duplicate:!1}}).immediate();return d.duplicate||this.promptCommitted("saveNativeUserPrompt",r,d.id),d}importTranscriptUserPrompt(e){let r=ze(e.promptText);if(!r)return{reason:"private"};let n=v(e.platformSource),s=`transcript:${e.nativePromptId}`;if(this.isBeforeSessionDeletion(n,e.contentSessionId,e.createdAtEpoch)||this.db.prepare(`SELECT 1 FROM workspace_prompt_sources WHERE platform_source = ? AND content_session_id = ?
        AND transcript_id = ? AND prompt_row_id IS NULL`).get(n,e.contentSessionId,s))return{reason:"deleted"};let i=this.db.prepare(`SELECT id FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ? AND content_session_id = ?`).get(y,n,e.contentSessionId)?.id,c=s,a=i!==void 0&&this.db.prepare(`SELECT 1 FROM user_prompts
      WHERE session_db_id = ? AND native_prompt_id = ?`).get(i,c);if(i!==void 0&&!a){let u=[r,...(e.hookTextVariants??[]).map(ze).filter(Boolean)];if(n==="claude"){let l=this.db.prepare(`SELECT id FROM user_prompts WHERE session_db_id=? AND native_prompt_id=?
          AND origin_device_id IS NULL AND prompt_text IN (${u.map(()=>"?").join(", ")})`).get(i,"live-claude:"+e.nativePromptId,...u);if(l)return e.claimedHookRowIds.add(l.id),{reason:"recorded-by-hook",hookRowId:l.id}}let E=this.db.prepare(`SELECT id, created_at_epoch FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id IS NULL AND origin_device_id IS NULL
          AND prompt_text IN (${u.map(()=>"?").join(", ")})
          AND ABS(created_at_epoch - ?) <= ?
        ORDER BY ABS(created_at_epoch - ?), id`).all(i,...u,e.createdAtEpoch,e.hookMatchWindowMs,e.createdAtEpoch).find(l=>!e.claimedHookRowIds.has(l.id));if(E)return e.claimedHookRowIds.add(E.id),{reason:"recorded-by-hook",hookRowId:E.id}}else if(i===void 0){let u=new Date(e.createdAtEpoch).toISOString(),_=this.db.prepare(`INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch, status)
        VALUES (?, NULL, ?, ?, NULL, ?, ?, ?, ?, 'completed')`).run(e.contentSessionId,e.project,n,u,e.createdAtEpoch,u,e.createdAtEpoch);i=Number(_.lastInsertRowid)}let d=this.saveNativeUserPrompt(e.contentSessionId,i,c,e.promptText,e.promptText,{createdAtEpoch:e.createdAtEpoch,reopenSession:!1});return{reason:d.duplicate?"already-imported":"new",promptRowId:d.id}}importWorkspaceSyncPrompt(e,r){if(!r.trim())throw new Error("A connected Cloud Sync account is required");let n=!1,s=this.db.transaction(()=>{let o=this.importTranscriptUserPrompt(e);n=o.reason==="new";let i=o.promptRowId??o.hookRowId;if(i===void 0)return null;let c=this.db.prepare(`SELECT workspace_sync_account, origin_device_id FROM user_prompts
        WHERE id = ?`).get(i);if(c.origin_device_id!==null)return null;if(this.db.prepare(`INSERT OR IGNORE INTO workspace_prompt_sources
        (platform_source, content_session_id, transcript_id, prompt_row_id) VALUES (?, ?, ?, ?)`).run(v(e.platformSource),e.contentSessionId,`transcript:${e.nativePromptId}`,i),c.workspace_sync_account===r)return i;if(c.workspace_sync_account!==null)throw new Error("This prompt was approved for a different Cloud Sync account");return this.db.prepare(`UPDATE user_prompts SET workspace_sync_account = ?,
        synced_at = CASE WHEN synced_at < 0 THEN synced_at ELSE NULL END WHERE id = ?`).run(r,i),this.db.prepare("DELETE FROM sync_launch_exclusions WHERE kind = 'prompt' AND origin_local_id = ?").run(String(i)),i}).immediate();return n&&s!==null&&this.notifySearchDocumentSaved("prompt",s),s}workspacePromptSyncCounts(e){let r=this.db.prepare(`SELECT count(*) FILTER (WHERE synced_at IS NULL) AS queued,
      count(*) FILTER (WHERE synced_at > 0) AS confirmed FROM user_prompts
      WHERE id IN (SELECT value FROM json_each(?)) AND origin_device_id IS NULL
        AND workspace_sync_account IS NOT NULL`).get(JSON.stringify([...e]));return{...r,failed:e.size-r.queued-r.confirmed}}listHookRecordedPrompts(e){return this.db.prepare(`SELECT up.id, COALESCE(NULLIF(s.platform_source, ''), ?) AS platformSource,
        s.content_session_id AS contentSessionId, s.project, s.cwd, up.prompt_text AS promptText, up.created_at_epoch AS createdAtEpoch
      FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id
      WHERE up.created_at_epoch >= ? AND s.project != ?
        AND (up.native_prompt_id IS NULL OR up.native_prompt_id NOT LIKE 'transcript:%')
      ORDER BY up.created_at_epoch, up.id`).all(y,e,Oe)}streamObservationTokenFields(){return Ae(this.db.prepare("SELECT title, subtitle, narrative, facts, discovery_tokens FROM observations ORDER BY id"))}getUserPrompt(e,r,n){let s=this.resolvePromptSessionDbId(e,n);if(s!==null){let c=this.db.prepare(`
        SELECT prompt_text
        FROM user_prompts
        WHERE session_db_id = ? AND prompt_number = ?
        LIMIT 1
      `).get(s,r);return c?c.prompt_text:this.db.prepare("SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number = ?").get(s,r)?"":null}let i=this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE content_session_id = ? AND prompt_number = ?
      LIMIT 1
    `).get(e,r);return i?i.prompt_text:null}dedupConfig(){let e=We.loadFromFile(bt),r=(s,o)=>{let i=Number(e[s]);return Number.isFinite(i)?i:o},n=(s,o)=>Math.trunc(r(s,o));return{enabled:e.CLAUDE_MEM_DEDUP_ENABLED==="true",cosineThreshold:r("CLAUDE_MEM_DEDUP_COSINE_THRESHOLD",.8),idfVetoDf:n("CLAUDE_MEM_DEDUP_IDF_VETO_DF",10),minSharedTokens:n("CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS",2),maxScan:n("CLAUDE_MEM_DEDUP_MAX_SCAN",2e3),maxBackfillRows:n("CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS",5e4),minProjectDocs:n("CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS",10)}}listDedupCandidates(e,r=100,n){let s="SELECT c.id, c.project, c.method, c.score, c.status, c.created_at_epoch, c.observation_id, o1.title AS observation_title, c.duplicate_of_id, o2.title AS duplicate_of_title FROM observation_dedup_candidates c JOIN observations o1 ON o1.id = c.observation_id JOIN observations o2 ON o2.id = c.duplicate_of_id ",o="(? IS NULL OR c.status = ?) ",i="ORDER BY c.score DESC, c.id DESC LIMIT ?",c=n??null,a=Number.isFinite(r)?Math.max(1,Math.trunc(r)):100;return e?this.db.prepare(`${s}WHERE c.project = ? AND ${o}${i}`).all(e,c,c,a):this.db.prepare(`${s}WHERE ${o}${i}`).all(c,c,a)}resolveDedupCandidate(e,r){return this.db.prepare("UPDATE observation_dedup_candidates SET status = ? WHERE id = ?").run(r,e).changes>0}isDedupEnabled(){return this.dedupConfig().enabled}runDedupScan(){return Ia(this.db,this.dedupConfig())}maintainDedupOnInsert(e,r,n,s){ga(this.db,e,n),Oa(this.db,e,s.minProjectDocs)&&ba(this.db,e,r,n,s)}storeObservation(e,r,n,s,o=0,i,c,a={}){if(!Yn(n.title))throw new Error("storeObservation requires a non-empty title");let d=this.storeObservations(e,r,[n],null,s,o,i,c,a),u=d.observationIds[0];return{id:u,createdAtEpoch:d.createdAtEpoch,mergedIntoExisting:d.mergedIntoExisting[0]??!1,inserted:d.insertedObservationIds.includes(u)}}storeSummary(e,r,n,s,o=0,i){let c=i??Date.now(),a=new Date(c).toISOString(),u=this.db.prepare(`
      INSERT INTO session_summaries
      (memory_session_id, project, request, investigated, learned, completed,
       next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e,r,n.request,n.investigated,n.learned,n.completed,n.next_steps,JSON.stringify(n.files_read??[]),JSON.stringify(n.files_edited??[]),n.notes,s||null,o,a,c),_=Number(u.lastInsertRowid);return this.notifySearchDocumentSaved("summary",_),xe({projects:[r]},"storeSummary"),{id:_,createdAtEpoch:c}}storeObservations(e,r,n,s,o,i=0,c,a,d={}){let u=c??Date.now(),_=new Date(u).toISOString(),E=Ki(u),l=new Date(u),p=this.dedupConfig(),h=v(this.cachedStatement("SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1").get(e)?.platform_source),b=this.db.transaction(()=>{let L=d.includePriorObservationId?this.db.query("SELECT coalesce(max(id),0) AS priorObservationId FROM observations").get():null,g=[],S=[],R=[],D=this.cachedStatement(`
        INSERT INTO observations
        (memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
         files_read, files_modified, prompt_number, discovery_tokens, agent_type, agent_id, content_hash, created_at, created_at_epoch,
         generated_by_model, metadata, title_norm_key, reinforcement_dates, last_reinforced, branch, commit_sha)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(memory_session_id, content_hash) DO NOTHING
        RETURNING id
      `),T=this.cachedStatement("SELECT id, type, subtitle, facts, concepts FROM observations WHERE memory_session_id = ? AND content_hash = ?"),m=(I,K)=>{K&&this.cachedStatement("UPDATE observations SET branch = NULL, commit_sha = NULL WHERE id = ? AND commit_sha IS NOT NULL AND commit_sha <> ?").run(I,K)};for(let I of n){if(!Yn(I.title)){f.debug("DB","Skipping observation with empty title");continue}let K=d.sourceEventKey?"event-"+(0,At.createHash)("sha256").update(JSON.stringify([e,d.sourceEventKey,I.title,I.narrative])).digest("hex"):Bi(e,I.title,I.narrative);if(K.startsWith("tuple-")){let z=Jn(e,I.title,I.narrative),ee=Et(z,I),Pe=this.cachedStatement(`SELECT id, type, subtitle, facts, concepts FROM observations
            WHERE memory_session_id = ? AND content_hash IN (?, ?)
              AND title IS ? AND COALESCE(narrative, '') = ?
            ORDER BY content_hash = ? DESC`).all(e,z,ee,I.title,I.narrative??"",ee).find(Yr=>Et(z,Yr)===ee);if(Pe){m(Pe.id,I.commit_sha),pt(this.db,Pe.id,l),g.push(Pe.id),S.push(!1);continue}}let de=Et(K,I),W=K,Ne=T.get(e,de);if(Ne){m(Ne.id,I.commit_sha),pt(this.db,Ne.id,l),g.push(Ne.id),S.push(!1);continue}let Fe=ir(r,h,I.title,ft(I.agent_id,I.agent_type));if(p.enabled){let z=T.get(e,W);if(z&&Et(K,z)!==de&&(W=de,z=null),z){m(z.id,I.commit_sha),pt(this.db,z.id,l),g.push(z.id),S.push(!1);continue}let ee=d.skipTitleDedup?null:Ta(this.db,r,Fe,I.title);if(ee){this.cachedStatement("UPDATE observations SET occurrence_count = occurrence_count + 1 WHERE id = ?").run(ee.id),m(ee.id,I.commit_sha),pt(this.db,ee.id,l),g.push(ee.id),S.push(!0);continue}}let Nt=()=>D.all(e,r,I.type,I.title,I.subtitle,JSON.stringify(I.facts),I.narrative,JSON.stringify(I.concepts),JSON.stringify(I.files_read),JSON.stringify(I.files_modified),o||null,i,I.agent_type??null,I.agent_id??null,W,_,u,a||null,I.metadata??null,Fe,E.dates,E.lastReinforced,I.branch??null,I.commit_sha??null)[0]??null,ie=Nt(),ue=ie?null:T.get(e,W);if(ue&&W===K&&Et(K,ue)!==de&&(W=de,ie=Nt(),ue=ie?null:T.get(e,W)),ie){p.enabled&&this.maintainDedupOnInsert(r,ie.id,I.title,p),this.indexObservationFiles(ie.id,I.files_read,I.files_modified),g.push(ie.id),S.push(!1),R.push(ie.id);continue}if(!ue)throw new Error(`storeObservations: ON CONFLICT without existing row for content_hash=${W}`);m(ue.id,I.commit_sha),pt(this.db,ue.id,l),g.push(ue.id),S.push(!1)}if(R.length>1){let I=this.cachedStatement("UPDATE observations SET discovery_tokens = ? WHERE id = ?"),K=ps(i,R.length);R.forEach((de,W)=>I.run(K[W],de))}let x=null,F=!1;if(s){let I=fc(n),K=s.files_read??I.files_read,de=s.files_edited??I.files_edited,W=o?this.cachedStatement(`SELECT id, request, investigated, learned, completed, next_steps,
                      files_read, files_edited, notes, discovery_tokens, sync_rev
               FROM session_summaries
               WHERE memory_session_id = ? AND prompt_number = ? AND origin_device_id IS NULL
               ORDER BY id DESC LIMIT 1`).get(e,o):void 0;if(W){let Ne=s.request&&s.request.trim()?s.request:W.request??"",Fe=s.investigated&&s.investigated.trim()?s.investigated:W.investigated??"",Nt=s.learned&&s.learned.trim()?s.learned:W.learned??"",ie=s.completed&&s.completed.trim()?s.completed:W.completed??"",ue=s.next_steps??"",z=s.notes&&s.notes.trim()?s.notes:W.notes,ee=[...new Set([...zn(W.files_read),...K])],Pe=[...new Set([...zn(W.files_edited),...de])],Yr=Math.max(W.discovery_tokens??0,i),Tc=et(W.sync_rev||"0");this.cachedStatement(`
            UPDATE session_summaries SET
              request = ?, investigated = ?, learned = ?, completed = ?, next_steps = ?,
              files_read = ?, files_edited = ?, notes = ?, discovery_tokens = ?,
              created_at = ?, created_at_epoch = ?,
              sync_rev = ?, synced_at = NULL,
              branch = CASE WHEN ? IS NOT NULL THEN ? ELSE branch END,
              commit_sha = COALESCE(?, commit_sha)
            WHERE id = ?
          `).run(Ne,Fe,Nt,ie,ue,JSON.stringify(ee),JSON.stringify(Pe),z,Yr,_,u,Tc,d.summaryGitHead?.commitSha??null,d.summaryGitHead?.commitSha?d.summaryGitHead.branch:null,d.summaryGitHead?.commitSha??null,W.id),s.request=Ne,s.investigated=Fe,s.learned=Nt,s.completed=ie,s.next_steps=ue,s.notes=z,s.files_read=ee,s.files_edited=Pe,x=W.id,F=!0}else{let Fe=this.cachedStatement(`
            INSERT INTO session_summaries
            (memory_session_id, project, request, investigated, learned, completed,
             next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch,
             branch, commit_sha)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(e,r,s.request,s.investigated,s.learned,s.completed,s.next_steps,JSON.stringify(K),JSON.stringify(de),s.notes,o||null,i,_,u,d.summaryGitHead?.commitSha?d.summaryGitHead.branch:null,d.summaryGitHead?.commitSha??null);x=Number(Fe.lastInsertRowid)}}return d.committedToolUses?.toolUseIds.length&&this.markCommittedToolUses(d.committedToolUses),{...L,observationIds:g,mergedIntoExisting:S,insertedObservationIds:R,summaryId:x,createdAtEpoch:u,summaryUpdated:F}}).immediate();return this.notifySearchDocumentsSaved(b.observationIds,b.summaryId),xe({projects:[r]},"storeObservations",b.summaryUpdated?"removal":"additive"),b}notifySearchDocumentsSaved(e,r=null){for(let n of e)this.notifySearchDocumentSaved("observation",n);r!==null&&this.notifySearchDocumentSaved("summary",r)}notifySearchDocumentSaved(e,r){if(!this.db.inTransaction)try{this.onSearchDocumentSaved?.(e,r)}catch(n){f.warn("SEARCH","Could not notify the search index of a committed document",{kind:e,id:r},n instanceof Error?n:void 0)}}updateDiscoveryTokens(e,r,n){if(e.length===0&&r===null)return;let s=new Set;this.db.transaction(()=>{let o=this.cachedStatement(`UPDATE observations SET discovery_tokens = ?,
        synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END
        WHERE id = ? AND discovery_tokens IS NOT ? RETURNING project, merged_into_project`),i=this.cachedStatement("SELECT 1 FROM observations WHERE id = ?"),c=[...new Set(e)].filter(d=>i.get(d)!=null),a=ps(n,c.length);for(let[d,u]of c.entries()){let _=a[d],E=o.all(_,_,u,_);for(let l of E)for(let p of ls(l))s.add(p)}r!==null&&this.cachedStatement(`UPDATE session_summaries SET discovery_tokens = MAX(COALESCE(discovery_tokens, 0), ?),
          synced_at = CASE WHEN COALESCE(discovery_tokens, 0) < ? THEN NULL ELSE synced_at END WHERE id = ?`).run(n,n,r)})(),s.size>0&&xe({projects:[...s]},"updateDiscoveryTokens")}getSessionSummariesByIds(e,r={}){if(e.length===0)return[];let{orderBy:n="date_desc",platformSource:s}=r,o=_s(r.limit),i=n==="relevance",c=n==="date_asc"?"ASC":"DESC",a=i?"":`ORDER BY ${fe("ss.created_at_epoch")} ${c}, ss.id ${c}`,d=o&&!i?"LIMIT ?":"",u=[JSON.stringify(e)],_=[],E=tr("ss",r,{includeMerged:!0});E&&(_.push(E.sql),u.push(...E.params)),s&&(_.push(`COALESCE(NULLIF(s.platform_source, ''), '${y}') = ?`),u.push(v(s)));let l=_.length>0?`AND ${_.join(" AND ")}`:"";d&&u.push(o);let h=this.db.prepare(`
      SELECT ss.*
      FROM ${ll(r.viewerSearch)}
      WHERE ss.id IN (SELECT value FROM json_each(?)) ${l}
      ${a}
      ${d}
    `).all(...u);if(!i)return h;let N=new Map(h.map(L=>[L.id,L])),b=e.map(L=>N.get(L)).filter(L=>!!L);return o?b.slice(0,o):b}getUserPromptsByIds(e,r={}){if(e.length===0)return[];let{orderBy:n="date_desc",platformSource:s}=r,o=_s(r.limit),i=n==="relevance",c=n==="date_asc"?"ASC":"DESC",a=i?"":`ORDER BY ${fe("up.created_at_epoch")} ${c}, up.id ${c}`,d=o&&!i?"LIMIT ?":"",u=[JSON.stringify(e)],_=[];r.viewerSearch&&_.push(nr);let E=Xn(this.db,r);E&&(_.push(E.sql),u.push(...E.params)),s&&(_.push(`COALESCE(NULLIF(s.platform_source, ''), '${y}') = ?`),u.push(v(s)));let l=_.length>0?`AND ${_.join(" AND ")}`:"";d&&u.push(o);let h=this.db.prepare(`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${y}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id IN (SELECT value FROM json_each(?)) ${l}
      ${a}
      ${d}
    `).all(...u);if(!i)return h;let N=new Map(h.map(L=>[L.id,L])),b=e.map(L=>N.get(L)).filter(L=>!!L);return o?b.slice(0,o):b}getTimelineAroundTimestamp(e,r=10,n=10,s,o,i,c){return this.getTimelineAroundObservation(null,e,r,n,s,o,i,c)}getTimelineAroundObservation(e,r,n=10,s=10,o,i,c,a){let d=i?v(i):void 0,u=pe({project:o,projects:c}),_=(R,D,T=!1,m=!1)=>{let x=[],F=[],I=m?is(`${R}.commit_sha`,a):null;if(I&&(x.push(I.sql),F.push(...I.params)),u.length>0){let K=me(R,u,{includeMerged:T});x.push(K.sql),F.push(...K.params)}return d&&(x.push(`COALESCE(NULLIF(${D}.platform_source, ''), '${y}') = ?`),F.push(d)),{clause:x.length>0?`AND ${x.join(" AND ")}`:"",params:F}},E=_("o","src",!0,!0),l=_("ss","src",!0,!0),p=_("s","s"),h,N;if(e!==null){let R=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) <= (?, ?) ${E.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,D=`
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE (o.created_at_epoch, o.id) >= (?, ?) ${E.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let T=this.db.prepare(R).all(r,e,...E.params,n+1),m=this.db.prepare(D).all(r,e,...E.params,s+1);if(T.length===0&&m.length===0)return{observations:[],sessions:[],prompts:[]};h=T.length>0?T[T.length-1].created_at_epoch:r,N=m.length>0?m[m.length-1].created_at_epoch:r}catch(T){return T instanceof Error?f.error("DB","Error getting boundary observations",{project:o},T):f.error("DB","Error getting boundary observations with non-Error",{},new Error(String(T))),{observations:[],sessions:[],prompts:[]}}}else{let R=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch < ? ${E.clause}
        ORDER BY o.created_at_epoch DESC
        LIMIT ?
      `,D=`
        SELECT o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE o.created_at_epoch > ? ${E.clause}
        ORDER BY o.created_at_epoch ASC
        LIMIT ?
      `;try{let T=this.db.prepare(R).all(r,...E.params,n),m=this.db.prepare(D).all(r,...E.params,s);h=T.length>0?T[T.length-1].created_at_epoch:r,N=m.length>0?m[m.length-1].created_at_epoch:r}catch(T){return T instanceof Error?f.error("DB","Error getting boundary timestamps",{project:o},T):f.error("DB","Error getting boundary timestamps with non-Error",{},new Error(String(T))),{observations:[],sessions:[],prompts:[]}}}for(let R of[{alias:"ss",from:"session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id",scope:l},{alias:"up",from:"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id",scope:p}])for(let D of[{comparison:"<",order:"DESC",depth:n},{comparison:">",order:"ASC",depth:s}]){if(D.depth===0)continue;let m=this.db.prepare(`
          SELECT ${R.alias}.created_at_epoch
          FROM ${R.from}
          WHERE ${R.alias}.created_at_epoch ${D.comparison} ? ${R.scope.clause}
          ORDER BY ${R.alias}.created_at_epoch ${D.order}
          LIMIT ?
        `).all(r,...R.scope.params,D.depth).at(-1)?.created_at_epoch??r;h=Math.min(h,m),N=Math.max(N,m)}let b=(R,D,T,m)=>this.db.prepare(`
      SELECT * FROM (
        SELECT ${R} FROM ${D}
        WHERE ${T}.created_at_epoch >= ? AND ${T}.created_at_epoch < ? ${m.clause}
        ORDER BY ${T}.created_at_epoch DESC, ${T}.id DESC LIMIT ?
      )
      UNION ALL
      SELECT ${R} FROM ${D}
      WHERE ${T}.created_at_epoch = ? ${m.clause}
      UNION ALL
      SELECT * FROM (
        SELECT ${R} FROM ${D}
        WHERE ${T}.created_at_epoch > ? AND ${T}.created_at_epoch <= ? ${m.clause}
        ORDER BY ${T}.created_at_epoch ASC, ${T}.id ASC LIMIT ?
      )
      ORDER BY created_at_epoch ASC, id ASC
    `).all(h,r,...m.params,n,r,...m.params,r,N,...m.params,s),L=b("o.*","observations o LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id","o",E),g=b("ss.*","session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id","ss",l),S=b(`up.*, s.project, s.memory_session_id, COALESCE(NULLIF(s.platform_source, ''), '${y}') as platform_source`,"user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id","up",p);return{observations:L,sessions:g.map(R=>({id:R.id,memory_session_id:R.memory_session_id,project:R.project,request:R.request,completed:R.completed,next_steps:R.next_steps,created_at:R.created_at,created_at_epoch:R.created_at_epoch})),prompts:S.map(R=>({id:R.id,content_session_id:R.content_session_id,prompt_number:R.prompt_number,prompt_text:R.prompt_text,project:R.project,platform_source:R.platform_source,created_at:R.created_at,created_at_epoch:R.created_at_epoch}))}}getOrCreateManualSession(e,r=y){return this.db.transaction(()=>{let n=v(r),s=`manual-${e}-${n}`,o=`manual-content-${e}-${n}`,i=this.db.prepare(`
        SELECT memory_session_id FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?
      `).get(n,o);if(i)return i.memory_session_id;let c=this.db.prepare("SELECT memory_session_id, project, platform_source FROM sdk_sessions WHERE memory_session_id = ?").get(s);if(c?.project===e&&v(c.platform_source)===n)return c.memory_session_id;let d=this.db.prepare("SELECT 1 FROM deleted_memory_sessions WHERE memory_session_id = ?").get(s)||c?`${s}-${(0,At.randomUUID)()}`:s,u=this.getSessionDeletedAtEpochMs(n,o),_=new Date(Math.max(Date.now(),(u??-1)+1));return this.db.prepare(`
        INSERT INTO sdk_sessions (memory_session_id, content_session_id, project, platform_source, started_at, started_at_epoch, status)
        VALUES (?, ?, ?, ?, ?, ?, 'active')
      `).run(d,o,e,n,_.toISOString(),_.getTime()),f.info("SESSION","Created manual session",{memorySessionId:d,project:e,platformSource:n}),d}).immediate()}finalizeCachedStatements(){for(let e of this.statementCache.values())e.finalize();this.statementCache.clear()}close(){this.finalizeCachedStatements();try{this.db.close(!0)}catch(e){f.warn("DB","Strict close refused (statements outstanding on this Bun); falling back to lazy close",{},e),this.db.close(!1)}}cachedStatement(e){let r=this.statementCache.get(e);return r||(r=this.db.prepare(e),this.statementCache.set(e,r)),r}importSdkSession(e){let r=v(e.platform_source),n=this.db.prepare(`SELECT id FROM sdk_sessions
       WHERE platform_source = ? AND content_session_id = ?`).get(r,e.content_session_id);if(n)return{imported:!1,id:n.id};let s=e.custom_title??null;if(s!==null&&typeof s!="string")throw new TypeError("Imported custom_title must be a string or null");let o=this.db.prepare(`
      INSERT INTO sdk_sessions (
        content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title,
        started_at, started_at_epoch, completed_at, completed_at_epoch, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);return this.db.transaction(()=>({imported:!0,id:o.run(e.content_session_id,e.memory_session_id,e.project,r,e.user_prompt,s,e.started_at,e.started_at_epoch,e.completed_at,e.completed_at_epoch,e.status).lastInsertRowid}))()}importSessionSummary(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return f.warn("DB","Skipping imported session summary without memory_session_id",{project:typeof e?.project=="string"?e.project:null}),{imported:!1,id:0};let r=this.db.prepare(`SELECT id FROM session_summaries WHERE memory_session_id = ?
        AND request IS ? AND investigated IS ? AND learned IS ? AND completed IS ?
        AND next_steps IS ? AND files_read IS ? AND files_edited IS ? AND notes IS ?
        AND prompt_number IS ? AND created_at_epoch = ?`).get(e.memory_session_id,U(e.request),U(e.investigated),U(e.learned),U(e.completed),U(e.next_steps),U(e.files_read),U(e.files_edited),U(e.notes),e.prompt_number??null,e.created_at_epoch);if(r)return{imported:!1,id:r.id};let s=this.db.prepare(`
      INSERT INTO session_summaries (
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes,
        prompt_number, discovery_tokens, created_at, created_at_epoch, merged_into_project
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(e.memory_session_id,e.project,U(e.request),U(e.investigated),U(e.learned),U(e.completed),U(e.next_steps),U(e.files_read),U(e.files_edited),U(e.notes),e.prompt_number,e.discovery_tokens||0,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null),o=Number(s.lastInsertRowid);return this.notifySearchDocumentSaved("summary",o),xe({projects:ls(e)},"importSessionSummary"),{imported:!0,id:o}}importObservation(e){if(typeof e?.memory_session_id!="string"||e.memory_session_id.trim()==="")return f.warn("DB","Skipping imported observation without memory_session_id",{title:typeof e?.title=="string"?e.title:null,type:typeof e?.type=="string"?e.type:null}),{imported:!1,id:0};let r=this.db.prepare(`
      SELECT id FROM observations
      WHERE memory_session_id = ? AND text IS ? AND type = ?
        AND title IS ? AND subtitle IS ? AND facts IS ? AND narrative IS ?
        AND concepts IS ? AND files_read IS ? AND files_modified IS ?
        AND prompt_number IS ? AND agent_type IS ?
        AND agent_id IS ? AND created_at_epoch = ?
    `).get(e.memory_session_id,U(e.text),e.type,U(e.title),U(e.subtitle),U(e.facts),U(e.narrative),U(e.concepts),U(e.files_read),U(e.files_modified),e.prompt_number??null,e.agent_type??null,e.agent_id??null,e.created_at_epoch);if(r)return{imported:!1,id:r.id};for(let i of["metadata","generated_by_model","reinforcement_dates","last_reinforced"])if(e[i]!=null&&typeof e[i]!="string")throw new TypeError(`Imported ${i} must be a string or null`);let n=e.occurrence_count??1;if(!Number.isSafeInteger(n)||n<1)throw new TypeError("Imported occurrence_count must be a positive safe integer");let s=this.db.prepare(`
      INSERT INTO observations (
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, agent_type, agent_id,
        created_at, created_at_epoch, merged_into_project,
        metadata, generated_by_model, occurrence_count, reinforcement_dates, last_reinforced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),o=this.db.transaction(()=>{let c=s.run(e.memory_session_id,e.project,U(e.text),e.type,U(e.title),U(e.subtitle),U(e.facts),U(e.narrative),U(e.concepts),U(e.files_read),U(e.files_modified),e.prompt_number,e.discovery_tokens||0,e.agent_type??null,e.agent_id??null,e.created_at,e.created_at_epoch,typeof e.merged_into_project=="string"?e.merged_into_project:null,e.metadata??null,e.generated_by_model??null,n,e.reinforcement_dates??null,e.last_reinforced??null).lastInsertRowid;Gi(this.db,c,e.files_read,e.files_modified);let a=this.db.prepare(`SELECT o.title, o.agent_id, o.agent_type, s.platform_source
        FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.id = ?`).get(c);this.db.prepare("UPDATE observations SET title_norm_key = ? WHERE id = ?").run(ir(e.project,a.platform_source,a.title,ft(a.agent_id,a.agent_type)),c);let d=this.dedupConfig();return d.enabled&&this.maintainDedupOnInsert(e.project,c,a.title,d),c})();return this.notifySearchDocumentSaved("observation",o),xe({projects:ls(e)},"importObservation"),{imported:!0,id:o}}rebuildObservationsFTSIndex(){this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='observations_fts'").all().length>0&&this.db.run("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')")}importUserPrompt(e){let r=null,n=e.platform_source?v(e.platform_source):void 0;if(typeof e.session_db_id=="number"){let _=this.db.prepare(`
        SELECT id, content_session_id, COALESCE(NULLIF(platform_source, ''), '${y}') as platform_source
        FROM sdk_sessions
        WHERE id = ?
        LIMIT 1
      `).get(e.session_db_id);_&&_.content_session_id===e.content_session_id&&(!n||v(_.platform_source)===n)&&(r=_.id)}r===null&&(r=this.resolvePromptSessionDbId(e.content_session_id,void 0,n));let s=r!==null?"session_db_id = ?":"content_session_id = ?",o=r??e.content_session_id,i=e.native_prompt_id??null,a=(i===null?void 0:this.db.prepare(`
      SELECT id FROM user_prompts WHERE ${s} AND native_prompt_id = ?
    `).get(o,i))??this.db.prepare(`
      SELECT id FROM user_prompts
      WHERE ${s} AND prompt_number = ? AND prompt_text IS ? AND created_at_epoch = ?
        ${i===null?"":"AND native_prompt_id IS NULL"}
    `).get(o,e.prompt_number,U(e.prompt_text),e.created_at_epoch);if(a)return{imported:!1,id:a.id};let d=this.db.prepare(`
      INSERT INTO user_prompts (
        session_db_id, content_session_id, prompt_number, prompt_text,
        created_at, created_at_epoch, native_prompt_id, native_prompt_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),u=this.db.transaction(()=>{let _=d.run(r,e.content_session_id,e.prompt_number,U(e.prompt_text),e.created_at,e.created_at_epoch,e.native_prompt_id??null,e.native_prompt_hash??null),E=Number(_.lastInsertRowid);return Fr(this.db,r,e.created_at_epoch,E),E}).immediate();return this.promptCommitted("importUserPrompt",r,u),{imported:!0,id:u}}};0&&(module.exports={SessionStore,TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS,rollupObservationFileLists,splitTurnDiscoveryTokens});
//# sourceMappingURL=SessionStore.js.map
