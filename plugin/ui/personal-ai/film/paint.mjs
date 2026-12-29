// The painter. Parts are drawn as flat shapes into two canvases: one says what
// color a thing is, the other says how much light it gets and which way the
// brush went. A shader then lays brush strokes over both.
import { rgb } from './look.mjs';
export const W = 1080, H = 1920, FPS = 24;
const TAU = Math.PI * 2;
export const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const ease = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
export const rnd = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

// ---------- shapes: { p: Path2D, b: [x0,y0,x1,y1] }
const box = (pts) => { let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (const [x, y] of pts) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); } return [a, b, c, d]; };
export function poly(pts) { const p = new Path2D(); pts.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y))); p.closePath(); return { p, b: box(pts) }; }
export function blob(pts, k = 1, closed = true) {
  const n = pts.length, p = new Path2D(), g = closed ? (i) => pts[(i + n) % n] : (i) => pts[clamp(i, 0, n - 1)];
  p.moveTo(...pts[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = g(i - 1), b = g(i), c = g(i + 1), d = g(i + 2), f = k / 6;
    p.bezierCurveTo(b[0] + (c[0] - a[0]) * f, b[1] + (c[1] - a[1]) * f, c[0] - (d[0] - b[0]) * f, c[1] - (d[1] - b[1]) * f, c[0], c[1]);
  }
  if (closed) p.closePath();
  return { p, b: box(pts) };
}
export function oval(x, y, rx, ry = rx, r = 0) { const p = new Path2D(); p.ellipse(x, y, Math.max(.1, rx), Math.max(.1, ry), r, 0, TAU); const m = r ? Math.max(rx, ry) : 0; return { p, b: [x - (m || rx), y - (m || ry), x + (m || rx), y + (m || ry)] }; }
export function rect(x, y, w, h, r = 0) { const p = new Path2D(); p.roundRect(x, y, w, h, r); return { p, b: [x, y, x + w, y + h] }; }
/** Points along a smooth curve. */
export function along(pts, step = 8) {
  const out = [], g = (i) => pts[clamp(i, 0, pts.length - 1)];
  for (let i = 0; i < pts.length - 1; i++) {
    const [a, b, c, d] = [g(i - 1), g(i), g(i + 1), g(i + 2)];
    for (let j = 0; j < step; j++) { const t = j / step, t2 = t * t, t3 = t2 * t; out.push([0, 1].map((k) => .5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t2 + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t3))); }
  }
  out.push(pts[pts.length - 1]); return out;
}
/** A line with thickness: tails, legs, handles, cables. w is a number or (0..1) => width. */
export function tube(pts, w, step = 8) {
  const q = along(pts, step), n = q.length, L = [], R = [], wf = typeof w === 'function' ? w : () => w;
  for (let i = 0; i < n; i++) {
    const a = q[Math.max(0, i - 1)], b = q[Math.min(n - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, h = wf(i / (n - 1)) / 2, nx = -(b[1] - a[1]) / l * h, ny = (b[0] - a[0]) / l * h;
    L.push([q[i][0] + nx, q[i][1] + ny]); R.push([q[i][0] - nx, q[i][1] - ny]);
  }
  const p = new Path2D(), all = [...L, ...R.reverse()]; all.forEach((v, i) => (i ? p.lineTo(...v) : p.moveTo(...v))); p.closePath();
  for (const [i, t] of [[0, 0], [n - 1, 1]]) { const r = wf(t) / 2; if (r > 1) { p.moveTo(q[i][0] + r, q[i][1]); p.arc(q[i][0], q[i][1], r, 0, TAU, true); } }
  return { p, b: box(all), line: q };
}
/** A soft or torn edge around an oval: fur, leaves, foam, crumpled paper. */
export function tuft(x, y, rx, ry, n, out, seed = 1, sharp = false) {
  const p = new Path2D(), P = [];
  for (let i = 0; i < n; i++) { const a = TAU * i / n, k = 1 + (rnd(seed + i) - .5) * .12; P.push([x + rx * k * Math.cos(a), y + ry * k * Math.sin(a)]); }
  p.moveTo(...P[0]);
  for (let i = 0; i < n; i++) { const a = TAU * (i + .62) / n, q = P[(i + 1) % n], o = out * (sharp ? 1 : 2) * (.7 + rnd(seed * 3 + i) * .6), c = [x + (rx + o) * Math.cos(a), y + (ry + o) * Math.sin(a)]; if (sharp) { p.lineTo(...c); p.lineTo(...q); } else p.quadraticCurveTo(...c, ...q); }
  p.closePath(); return { p, b: [x - rx - out, y - ry - out, x + rx + out, y + ry + out] };
}

// ---------- the pen
const b255 = (v) => Math.round(clamp(v) * 255);
export class Pen {
  constructor(a, b, scale, col) { this.a = a; this.b = b; this.k = scale; this.col = col; this.side = 1; this.rot = 0; this.flip = 1; this.st = []; this.sil = null; this.drag = .1; this.dim = 1; this.op = 1; }
  c(name) { return this.col[name] || name; }
  begin() { for (const c of [this.a, this.b]) { c.setTransform(this.k, 0, 0, this.k, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; } this.rot = 0; this.flip = 1; this.st = []; this.sil = null; this.op = 1; this.dim = 1; }
  each(f) { f(this.a); f(this.b); }
  save() { this.each((c) => c.save()); this.st.push([this.rot, this.flip, this.op, this.dim, this.drag]); }
  restore() { this.each((c) => c.restore()); [this.rot, this.flip, this.op, this.dim, this.drag] = this.st.pop(); }
  move(x, y) { this.each((c) => c.translate(x, y)); return this; }
  turn(r) { this.each((c) => c.rotate(r)); this.rot += r * this.flip; return this; }
  size(x, y = x) { this.each((c) => c.scale(x, y)); if (x < 0) this.flip *= -1; return this; }
  at(x, y, f, r = 0, s = 1, sy = s) { this.save(); this.move(x, y); if (r) this.turn(r); if (s !== 1 || sy !== 1) this.size(s, sy); f(this); this.restore(); }
  clip(s, f) { this.save(); this.each((c) => c.clip(s.p)); f(this); this.restore(); }
  /** light direction in the shape's own space, so a fallen thing is still lit from the window */
  dir() { const a = -this.rot * this.flip, x = this.side * .8 * this.flip, y = -.6; return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]; }
  lite(v, ang, raw) { if (this.lift) v = v * (1 - this.lift) + this.lift; let a = ((ang * this.flip + this.rot) % Math.PI + Math.PI) % Math.PI; return `rgb(${b255(v * this.dim)},${Math.round(a / Math.PI * 255)},${raw ? 255 : Math.round(this.drag * 250)})`; }
  /** the light on a shape. kind: a number, 'form', 'ball', 'tube' (upright), 'flat' */
  shade(s, { l = 'form', hi = .86, lo = .16, ang = .5, raw } = {}) {
    if (typeof l === 'number') return this.lite(l, ang, raw);
    const [x0, y0, x1, y1] = s.b, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, w = (x1 - x0) / 2, h = (y1 - y0) / 2, [dx, dy] = this.dir(), c = (v) => this.lite(v, ang, raw), md = (hi + lo) / 2;
    let g;
    if (l === 'ball') { const r = Math.max(w, h); g = this.b.createRadialGradient(cx + dx * w * .45, cy + dy * h * .5, r * .05, cx + dx * w * .2, cy + dy * h * .2, r * 1.25); g.addColorStop(0, c(hi)); g.addColorStop(.45, c(lerp(lo, hi, .62))); g.addColorStop(.8, c(lo)); g.addColorStop(1, c(lo + .1)); }
    else if (l === 'tube') { const f = dx > 0; g = this.b.createLinearGradient(f ? x1 : x0, 0, f ? x0 : x1, 0); g.addColorStop(0, c(md)); g.addColorStop(.16, c(hi)); g.addColorStop(.4, c(md)); g.addColorStop(.72, c(lo)); g.addColorStop(1, c(lo + .14)); }
    else { const r = Math.abs(dx) * w + Math.abs(dy) * h; g = this.b.createLinearGradient(cx + dx * r, cy + dy * r, cx - dx * r, cy - dy * r); g.addColorStop(0, c(hi)); g.addColorStop(.38, c(lerp(lo, hi, .6))); g.addColorStop(.72, c(lo)); g.addColorStop(1, c(lo + .08)); }
    return g;
  }
  /** Draw a shape. color is a name from the look or a hex. */
  fill(s, color, o = {}) {
    if (this.sil) { if (o.raw && !o.solid) return this; this.b.fill(s.p); return this; }
    const al = (o.op ?? 1) * this.op; this.a.globalAlpha = this.b.globalAlpha = al;
    this.a.fillStyle = this.c(color); this.a.fill(s.p);
    this.b.fillStyle = this.shade(s, o.raw ? { l: 1, ...o } : o); this.b.fill(s.p);
    if (o.ink) this.line(s, 'night', o.ink, { op: .8, l: .06 });
    this.a.globalAlpha = this.b.globalAlpha = 1; return this;
  }
  line(s, color, w, o = {}) {
    for (const c of [this.a, this.b]) { c.lineWidth = w; c.lineCap = c.lineJoin = 'round'; c.globalAlpha = (o.op ?? 1) * this.op; }
    if (this.sil) { this.b.stroke(s.p); return this; }
    this.a.strokeStyle = this.c(color); this.a.stroke(s.p); this.b.strokeStyle = this.shade(s, { l: .5, ...o }); this.b.stroke(s.p);
    this.a.globalAlpha = this.b.globalAlpha = 1; return this;
  }
  /** Only change the light: dark < 1 puts a shape in shade, light > 0 puts it in light. */
  dark(s, v) { if (this.sil) return this; const b = this.b; b.globalCompositeOperation = 'multiply'; b.fillStyle = `rgb(${b255(v)},255,255)`; b.fill(s.p); b.globalCompositeOperation = 'source-over'; return this; }
  light(s, v) { if (this.sil) return this; const b = this.b; b.globalCompositeOperation = 'lighten'; b.fillStyle = `rgb(${b255(v)},0,0)`; b.fill(s.p); b.globalCompositeOperation = 'source-over'; return this; }
  /** Run a drawing as a shadow: same shapes, no color, only less light. */
  shadow(v, f) { const b = this.b; this.save(); this.sil = v; b.globalCompositeOperation = 'darken'; b.fillStyle = b.strokeStyle = `rgb(${b255(v)},255,255)`; f(this); this.sil = null; this.restore(); b.globalCompositeOperation = 'source-over'; }
  /** Soft glow, added light. */
  glow(x, y, r, v = .7, sy = 1) { if (this.sil) return; const b = this.b; b.save(); b.translate(x, y); b.scale(1, sy); b.globalCompositeOperation = 'lighter'; const g = b.createRadialGradient(0, 0, 0, 0, 0, r); g.addColorStop(0, `rgb(${b255(v)},0,0)`); g.addColorStop(.35, `rgb(${b255(v * .5)},0,0)`); g.addColorStop(1, 'rgb(0,0,0)'); b.fillStyle = g; b.fillRect(-r, -r, 2 * r, 2 * r); b.restore(); }
}

// ---------- the brush
const VS = `#version 300 es
in vec2 p; out vec2 uv; void main(){ uv=p*.5+.5; gl_Position=vec4(p,0.,1.); }`;
const FS = `#version 300 es
precision highp float; in vec2 uv; out vec4 o;
uniform sampler2D A,B; uniform vec2 R; uniform vec3 night,deep,key,cream; uniform vec4 cam; uniform float boil,duo,fade,px,grain;
float h1(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
vec2 h2(vec2 p){ float n=h1(p); return vec2(n,h1(p+n+7.7)); }
float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y); }
float fb(vec2 p){ return vn(p)*.55+vn(p*2.13+3.1)*.3+vn(p*4.7+8.2)*.15; }
// one layer of strokes: which stroke is on top here, where its middle is, and its bristles
void strokes(vec2 w,float ang,vec2 sz,float s,out vec2 mid,out float r,out float br,out float edge){
  float c=cos(ang),q=sin(ang); mat2 m=mat2(c,-q,q,c); vec2 u=(m*w)/sz, id=floor(u); float best=-1.; mid=vec2(0); r=.5; br=.5; edge=1.;
  for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){
    vec2 g=id+vec2(x,y), j=h2(g+s*17.3); vec2 e=u-(g+.5+(j-.5)*.8);
    float bri=vn(vec2(e.y*9.+j.x*40., e.x*1.3+j.y*9.)), rag=(bri-.5)*.5;
    float cov=min(.92+rag-abs(e.x), .74-abs(e.y)); float pr=h1(g*1.7+s+3.);
    if(cov>0. && pr>best){ best=pr; mid=(g+.5+(j-.5)*.8-u)*sz; mid=vec2(c*mid.x+q*mid.y,-q*mid.x+c*mid.y); r=j.x; br=bri; edge=clamp(cov*9.,0.,1.); }
  } }
vec4 T(sampler2D t,vec2 p){ return texture(t,vec2(p.x/R.x,1.-p.y/R.y)); }
vec3 ramp(vec3 a,float t,float duo){
  float lum=dot(a,vec3(.3,.59,.11));
  vec3 s0=mix(night,deep*(a+.35),.45), s1=mix(deep,a*mix(vec3(1.),deep*2.2,.45),.5), s2=a*mix(vec3(1.),mix(deep,vec3(1.),.72),.7);
  vec3 kl=key*(.93+.12*lum), s3=mix(mix(a*1.08,a*key*1.4,.35),kl*.9,duo), s4=mix(mix(mix(a*1.12,cream,.22),key*(.7+.4*lum),.3),mix(kl*1.02,cream,.16),duo); s2=mix(s2,mix(a*1.1,key*.8,.3),.16*(1.-duo));
  t=clamp(t,0.,1.)*4.; return t<1.?mix(s0,s1,t):t<2.?mix(s1,s2,t-1.):t<3.?mix(s2,s3,mix(t-2.,smoothstep(.3,.7,t-2.),duo)):mix(s3,s4,t-3.); }
void main(){
  vec2 p=vec2(uv.x,1.-uv.y)*R, w=((p*px-vec2(540.,960.))/cam.z+cam.xy)*grain+vec2(boil*431.,boil*197.);
  // hand-cut edges
  vec2 wob=vec2(fb(w*.045),fb(w*.045+40.))-.5, wob2=vec2(vn(w*.22),vn(w*.22+90.))-.5; vec4 b=T(B,p); vec2 q=p+(wob*mix(4.,9.,b.b)+wob2*mix(1.6,3.6,b.b))/px; b=T(B,q); bool raw=b.b>.99; float drag=raw?0.:b.b; float ang=floor(b.g*12.+.5)/12.*3.14159;
    vec2 m1,m2; float r1,b1,e1,r2,b2,e2;
  strokes(w,ang,vec2(120.,26.)*mix(.5,1.15,drag),1.,m1,r1,b1,e1);
  strokes(w+99.,ang+.12,vec2(56.,13.),2.,m2,r2,b2,e2);
  // dry brush: each bristle carries the light a different way along the stroke
  float ca=cos(ang),sa=sin(ang); vec2 d=vec2(ca,sa); float row=vn(vec2(dot(w,vec2(-sa,ca))*.33,dot(w,d)*.012)), row2=vn(vec2(dot(w,vec2(-sa,ca))*.9,dot(w,d)*.03));
  float len=mix(6.,44.,drag); vec2 dr=d*((row-.5)*.9+(row2-.5)*.7)*len/px;
  float L=T(B,q+dr).r*.6+T(B,q+m1*mix(.1,.32,drag)/px+dr*.4).r*.4;
  float br=(b1-.5)*.6+(b2-.5)*.5, v=L+br*.16*(1.-abs(L-.5))+(r1-.5)*mix(.09,.06,drag)+(r2-.5)*.045;
  float t=clamp(v,0.,1.)*5., f=fract(t); t=(floor(t)+smoothstep(.28,.72,f))/5.;
  vec3 a=T(A,q).rgb; a*=1.+(r1-.5)*.12+(r2-.5)*.08; a+=vec3(.05,.0,-.05)*(r2-.5);
  vec3 c=raw?a*(.95+.09*b1):ramp(a,t,duo*mix(.3,1.,smoothstep(.3,.7,drag)));
  if(!raw){ c*=1.-(1.-e1)*.10-(1.-e2)*.05; }
  // ridges of paint, then paper
  float hgt=b1*.6+b2*.6; c+=(dFdx(hgt)-dFdy(hgt))*vec3(.09)*px*(raw?.5:1.)*(.35+L);
  float pap=fb(w*.5)*.6+vn(w*1.1)*.4; c*=1.+(pap-.5)*.13/max(1.,px*px*.8);
  c+=(h1(p+boil)-.5)*.012;
  o=vec4(mix(c,night*.5,fade),1.); }`;

export class Painter {
  /** size: how wide to paint, in pixels. 1080 for a saved film, less for a small screen. */
  constructor(canvas, width = 1080) {
    this.canvas = canvas; canvas.width = width; canvas.height = Math.round(width * H / W); this.k = width / W;
    const mk = () => { const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height; return c; };
    this.A = mk(); this.B = mk(); this.G = mk(); this.a = this.A.getContext('2d'); this.b = this.B.getContext('2d'); this.out = canvas.getContext('2d');
    const g = this.gl = this.G.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false }); if (!g) throw new Error('This browser can’t paint the films here. Another one might, or a computer with a graphics chip.');
    const sh = (t, s) => { const x = g.createShader(t); g.shaderSource(x, s); g.compileShader(x); if (!g.getShaderParameter(x, g.COMPILE_STATUS)) { console.error(g.getShaderInfoLog(x)); throw new Error('This computer’s graphics can’t paint the films. Another browser might.'); } return x; };
    const P = this.P = g.createProgram(); g.attachShader(P, sh(g.VERTEX_SHADER, VS)); g.attachShader(P, sh(g.FRAGMENT_SHADER, FS)); g.linkProgram(P); g.useProgram(P);
    g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer()); g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW); const l = g.getAttribLocation(P, 'p'); g.enableVertexAttribArray(l); g.vertexAttribPointer(l, 2, g.FLOAT, false, 0, 0);
    this.tex = [0, 1].map((i) => { const t = g.createTexture(); g.activeTexture(g.TEXTURE0 + i); g.bindTexture(g.TEXTURE_2D, t); for (const [k, v] of [[g.TEXTURE_MIN_FILTER, g.LINEAR], [g.TEXTURE_MAG_FILTER, g.LINEAR], [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE]]) g.texParameteri(g.TEXTURE_2D, k, v); return t; });
    g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, true); this.u = (n) => g.getUniformLocation(P, n); g.uniform1i(this.u('A'), 0); g.uniform1i(this.u('B'), 1); g.viewport(0, 0, canvas.width, canvas.height);
  }
  /** Give the graphics back. A browser only has room for a few of these at once. */
  release() { this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
  /** Paint one picture. draw(pen) puts the shapes down. */
  paint(col, draw, { cam = [540, 960, 1], boil = 0, duo = .96, fade = 0, grain = 1 } = {}) {
    const pen = new Pen(this.a, this.b, this.k, col), g = this.gl; pen.begin(); pen.fill(rect(-W, -H, 3 * W, 3 * H), 'night', { l: 0 }); draw(pen);
    [this.A, this.B].forEach((c, i) => { g.activeTexture(g.TEXTURE0 + i); g.bindTexture(g.TEXTURE_2D, this.tex[i]); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, c); });
    for (const n of ['night', 'deep', 'key', 'cream']) g.uniform3fv(this.u(n), rgb(col[n]));
    g.uniform2f(this.u('R'), this.canvas.width, this.canvas.height); g.uniform4f(this.u('cam'), cam[0], cam[1], cam[2], 0); g.uniform1f(this.u('boil'), boil); g.uniform1f(this.u('duo'), duo); g.uniform1f(this.u('fade'), fade); g.uniform1f(this.u('grain'), grain); g.uniform1f(this.u('px'), 1 / this.k);
    g.drawArrays(g.TRIANGLES, 0, 3); this.out.setTransform(1, 0, 0, 1, 0, 0); this.out.globalAlpha = 1; this.out.drawImage(this.G, 0, 0); this.out.setTransform(this.k, 0, 0, this.k, 0, 0);
  }
}
