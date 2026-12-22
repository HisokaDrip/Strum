// The light. One white beam holds every model. When a request needs several, the beam splits into their colours,
// each colour runs along its own lane, and when the work is done they join into one beam again.
// It is drawn the way a camera with a slow shutter sees light: still light is a thin line, moving light is a soft shape.

const VERT = `#version 300 es
in vec2 a; void main(){ gl_Position = vec4(a, 0., 1.); }`;

const FRAG = `#version 300 es
precision highp float; out vec4 o;
uniform vec2 uRes; uniform float uPx, uTime; uniform vec3 uBg;
uniform int uN, uM;
uniform vec4 uS[8];   // lane height, how far it leaves the beam, its brightness, how coloured it is
uniform vec3 uC[8]; uniform vec4 uA[20]; uniform vec4 uB[20];
uniform vec4 uGate;   // splits between x and y, joins between z and w
uniform vec4 uBeam;   // height, brightness, joins again (0 or 1), soft ends in px
uniform vec4 uGrid;   // first second, px per step, brightness, top
uniform float uLow;
const float PI = 3.14159265;
float hash(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float ease(float a, float b, float x){ float t = clamp((x-a)/max(b-a, 1.), 0., 1.); return t*t*t*(t*(t*6.-15.)+10.); }
float apart(float x){ return ease(uGate.x, uGate.y, x)*(1.-uBeam.z*ease(uGate.z, uGate.w, x)); }
float laneY(int i, float x){ return mix(uBeam.x, uS[i].x, apart(x)*uS[i].y); }
void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y*uPx - gl_FragCoord.y)/uPx;
  vec3 light = vec3(0.); float k = apart(p.x), solid = 0.; vec3 bar = vec3(0.);
  if(uGrid.z > 0.){ // seconds
    float n = floor((p.x-uGrid.x)/uGrid.y + .5), dx = abs(p.x-uGrid.x-n*uGrid.y);
    if(n > .5) light += vec3(.075)*uGrid.z*clamp((.5-dx)*uPx+.5, 0., 1.)*smoothstep(uGrid.w, uGrid.w+18., p.y)*(1.-smoothstep(uLow-30., uLow-22., p.y));
  }
  for(int i=0;i<uN;i++){
    float y = laneY(i, p.x), s = (laneY(i, p.x+1.)-laneY(i, p.x-1.))*.5, d = abs(p.y-y)/sqrt(1.+s*s);
    if(d > 90.) continue;
    float b = mix(uBeam.y/float(uN), uS[i].z, k);
    vec3 c = mix(vec3(1.), uC[i], uS[i].w*k);
    light += c*b*(clamp((.9-d)*uPx+.5, 0., 1.)*.95 + .2*exp(-d*d/14.) + .055*exp(-d/15.));
  }
  for(int j=0;j<uM;j++){
    vec4 a = uA[j], b = uB[j]; int i = int(a.x); float u = (p.x-a.y)/max(a.z-a.y, 1.); if(u < -.4 || u > 1.4) continue;
    float y = laneY(i, p.x), dy = p.y-y; if(abs(dy) > 80.) continue;
    vec3 c = mix(vec3(1.), uC[i], uS[i].w*k);
    if(u > 0. && u < 1. && a.w > .3){ // moving light: faint inside, bright where it turns round
      float E = a.w*abs(sin(PI*b.x*u))*smoothstep(0., .04, u)*smoothstep(1., .96, u) + .001, q = abs(dy)/E;
      float in1 = clamp((E-abs(dy))*uPx+.5, 0., 1.);
      light += c*in1*(.07 + .11/sqrt(max(1.-q*q, .03)));
      light += c*.42*exp(-pow((abs(dy)-E)/1.15, 2.))*smoothstep(.4, 2.5, E) + c*.06*exp(-max(abs(dy)-E, 0.)/10.)*smoothstep(.4, 4., E);
      for(int n=0;n<2;n++){ float yy = E*sin(uTime*b.y*(1.+.43*float(n)) + float(n)*2.4 + PI*step(1., mod(b.x*u, 2.))); light += mix(c, vec3(1.), .45)*.3*exp(-pow((dy-yy)/.9, 2.))*smoothstep(.4, 3., E); }
    }
    if(b.w > 0.){ // the part being written now: a trail with a bright head
      if(u > 0. && u < 1.) light += c*b.w*(.35+.65*u)*(clamp((1.1-abs(dy))*uPx+.5, 0., 1.) + .16*exp(-abs(dy)/6.));
      float r = length(vec2(p.x-a.z, dy)); light += b.w*(mix(c, vec3(1.), .7)*1.5*exp(-r*r/9.) + c*.4*exp(-r/9.));
    }
    if(b.z > 0.){ // a finished part: solid
      float h = 2.6*b.z, w = max((a.z-a.y)*.5, h), sd = length(max(abs(vec2(p.x-(a.y+a.z)*.5, dy))-vec2(w-h, 0.), 0.))-h, cov = clamp(.5-sd*uPx, 0., 1.);
      bar = mix(bar, c*.94, cov); solid = max(solid, cov); light += c*b.z*.13*exp(-max(sd, 0.)/5.);
    }
  }
  light *= smoothstep(0., uBeam.w, p.x)*smoothstep(0., uBeam.w, uRes.x-p.x);
  vec3 col = uBg + (1.-uBg)*(1.-exp(-light*1.45)); col = mix(col, bar, solid);
  o = vec4(col + (hash(p*3.1+fract(uTime))-.5)/255., 1.);
}`;

export const LOOKS = {
  dark: { bg: '#0e0f12', ink: { claude: '#ffb23e', gpt: '#2fdca4', gemini: '#8a9dff', grok: '#ff6b5e' } },
  contrast: { bg: '#000000', ink: { claude: '#ffd400', gpt: '#4dffb8', gemini: '#a9b8ff', grok: '#ff9c91' } },
};
const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255);

export class Light {
  constructor(canvas) {
    Object.assign(this, { canvas, strands: [], parts: [], time: 0, look: 'dark', awake: false, last: 0, onFrame: null, q: 1, pace: 0, seen: 0, all: true, beam: { y: 0, light: 0.9, join: 1, soft: 160 }, gate: [0, 1, 2, 3], grid: { x: 0, step: 100, on: 0, top: 0 }, low: 0, lowNow: 0 });
    this.to = { y: 0, light: 0.9, join: 1, soft: 160, gate: [0, 1, 2, 3] }; this.calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'low-power', preserveDrawingBuffer: true });
    this.ok = !!gl && this.build(); this.loop = this.loop.bind(this);
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.ok = false; }); canvas.addEventListener('webglcontextrestored', () => { this.ok = this.build(); this.resize(this.w, this.h, true); });
  }
  build() {
    const gl = this.gl, p = gl.createProgram();
    for (const [t, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn(gl.getShaderInfoLog(s)); return false; } gl.attachShader(p, s); }
    gl.bindAttribLocation(p, 0, 'a'); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return false; this.u = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name.replace('[0]', ''); this.u[n] = gl.getUniformLocation(p, n); }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); gl.useProgram(p); return true;
  }
  setLook(name) { this.look = LOOKS[name] ? name : 'dark'; this.all = true; this.wake(); }
  resize(w, h, force) { const dpr = Math.min(devicePixelRatio || 1, 2); if (!force && w === this.w && h === this.h && dpr === this.dpr) return; Object.assign(this, { w, h, dpr }); this.sharp(1); this.wake(); }
  /** Sets how many real pixels the canvas has. Still frames are always full size. */
  sharp(q) { const W = Math.round(this.w * this.dpr * q), H = Math.round(this.h * this.dpr * q); this.now = q; if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; } this.all = true; }

  /** @param {{id,ink,kind,y,split,light,tint,on,x0,x1,size}[]} list every strand of the beam; `place` moves the beam itself. */
  set(list, place, instant) {
    this.strands = list.map((s) => { const o = this.strands.find((x) => x.id === s.id); return { ring: 0, hold: 0, yNow: s.y, splitNow: 0, lightNow: 0, tintNow: 0, ...(o || {}), ...s }; });
    Object.assign(this.to, place); if (instant || !this.placed) { this.placed = true; Object.assign(this.beam, { y: this.to.y, light: this.to.light, join: this.to.join, soft: this.to.soft }); this.gate = [...this.to.gate]; }
    this.wake();
  }
  pluck(id, force = 1) { const s = this.strands.find((x) => x.id === id) || this.strands[0]; if (s && !this.calm) { s.ring = Math.max(s.ring, 24 * force); this.wake(); } }
  yOf(id) { const s = this.strands.find((x) => x.id === id); return s ? this.beam.y + (s.yNow - this.beam.y) * s.splitNow : 0; }

  wake() { if (!this.awake) { this.awake = true; this.last = performance.now(); this.seen = 0; if (this.q < 1) this.sharp(this.q); requestAnimationFrame(this.loop); } }
  loop(now) {
    const gone = (now - this.last) / 1000; this.last = now; const moving = this.step(this.q < 0.5 ? Math.min(0.12, gone) : Math.min(0.05, gone)); this.draw();
    // A slow computer gets softer moving frames, and then fewer of them, so typing always comes first.
    if (gone < 0.4 && ++this.seen > 6) { this.pace += (gone - this.pace) * 0.18; if (this.seen > 20 && this.pace > 0.034 && this.q > 0.4) { this.q = this.q > 0.8 ? 0.6 : 0.4; this.sharp(this.q); this.seen = 0; this.pace = 0; } }
    const busy = moving || this.strands.some((s) => s.ring > 0.3 || (s.on && !this.calm)) || this.parts.some((p) => !p.done || (p.wrap ?? 0) < 0.995);
    if (!busy) { this.awake = false; if (this.now < 1) { this.sharp(1); this.draw(); } } else if (this.q < 0.5) setTimeout(() => requestAnimationFrame(this.loop), 50); else requestAnimationFrame(this.loop);
  }
  step(dt) {
    this.time += dt; let moving = false; const ease = (v, to, k, near = 0.004) => { if (this.calm || Math.abs(to - v) < near) return to; moving = true; return v + (to - v) * (1 - Math.exp(-dt * k)); };
    const b = this.beam, t = this.to; b.y = ease(b.y, t.y, 7, 0.1); b.light = ease(b.light, t.light, 5); b.join = ease(b.join, t.join, 5); b.soft = ease(b.soft, t.soft, 6, 0.5); this.gate = this.gate.map((g, i) => ease(g, t.gate[i], 7, 0.3));
    for (const s of this.strands) { s.ring = s.ring < 0.3 ? 0 : s.ring * Math.exp(-dt * 1.9); s.hold = ease(s.hold, s.on && !this.calm ? 1 : 0, s.on ? 5 : 4); s.yNow = ease(s.yNow, s.y, 8, 0.1); s.splitNow = ease(s.splitNow, s.split, 5.5); s.lightNow = ease(s.lightNow, s.light, 6); s.tintNow = ease(s.tintNow, s.tint, 6); }
    for (const p of this.parts) { p.wrap = p.done ? (this.calm ? 1 : p.wrap + (1 - p.wrap) * (1 - Math.exp(-dt * 6))) : 0; p.amp = (p.amp || 0) + ((p.done || this.calm ? 0 : 3 + 12 * (p.level || 0)) - (p.amp || 0)) * (1 - Math.exp(-dt * 5)); }
    this.lowNow = Math.max(this.low, this.lowNow - dt * 320); if (this.lowNow > this.low) moving = true;
    this.onFrame?.(dt); return moving;
  }
  draw() {
    if (!this.ok) return; const { gl, u } = this, L = LOOKS[this.look], px = this.canvas.height / this.h, low = Math.min(this.h, this.lowNow + 4); gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    if (this.all) gl.disable(gl.SCISSOR_TEST); else { gl.enable(gl.SCISSOR_TEST); gl.scissor(0, Math.floor(this.canvas.height - low * px), this.canvas.width, Math.ceil(low * px) + 1); } this.all = false;
    gl.uniform2f(u.uRes, this.w, this.h); gl.uniform1f(u.uPx, px); gl.uniform1f(u.uTime, this.time % 1000); gl.uniform3fv(u.uBg, hex(L.bg)); gl.uniform1f(u.uLow, this.low);
    gl.uniform4f(u.uBeam, this.beam.y, this.beam.light, this.beam.join, Math.max(1, this.beam.soft)); gl.uniform4f(u.uGate, ...this.gate); gl.uniform4f(u.uGrid, this.grid.x, Math.max(this.grid.step, 8), this.grid.on, this.grid.top);
    const S = new Float32Array(32), C = new Float32Array(24), A = new Float32Array(80), B = new Float32Array(80), list = this.strands.slice(0, 8); let m = 0;
    list.forEach((s, i) => {
      S.set([s.yNow, s.splitNow, s.lightNow, s.tintNow], i * 4); C.set(hex(L.ink[s.ink] || '#ffffff'), i * 3); const amp = (s.ring + s.hold * (11 + 2.5 * Math.sin(this.time * 1.4 + i * 1.7))) * (s.size ?? 1);
      if (amp > 0.3 && m < 20 && s.x1 > s.x0) { A.set([i, s.x0, s.x1, amp], m * 4); B.set([Math.max(1, Math.round((s.x1 - s.x0) / (190 - s.kind * 26))), 7 + s.kind * 1.6, 0, 0], m * 4); m++; }
    });
    for (const q of this.parts) { const i = list.findIndex((s) => s.id === q.strand); if (i < 0 || m > 19 || q.x1 <= q.x0) continue; A.set([i, q.x0, q.x1, q.amp || 0], m * 4); B.set([Math.max(1, Math.round((q.x1 - q.x0) / (150 - list[i].kind * 18))), 8 + list[i].kind * 1.8, q.wrap || 0, q.done ? 0 : 1], m * 4); m++; }
    gl.uniform1i(u.uN, list.length); gl.uniform1i(u.uM, m); gl.uniform4fv(u.uS, S); gl.uniform3fv(u.uC, C); gl.uniform4fv(u.uA, A); gl.uniform4fv(u.uB, B); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.SCISSOR_TEST); // left on, some browsers also cut the finished frame with it
  }
}
