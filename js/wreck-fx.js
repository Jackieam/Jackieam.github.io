/* ------------------------------------------------------------------ */
/*  The effects behind "Destroy this page" (js/wreck.js). Loaded only   */
/*  when a visitor goes for the button, so the page itself pays nothing. */
/*                                                                      */
/*  One WebGL2 canvas over the window. World units are CSS pixels with  */
/*  the page at z = 0 and +z towards the viewer, so a block of the page */
/*  can be redrawn exactly where it stands and then broken for real:    */
/*                                                                      */
/*    paint()     draws a DOM block into a 2D canvas, word by word      */
/*    shatter()   cuts it into Voronoi cells that crowd round the hit,  */
/*                extrudes them into a slab and lets them go            */
/*    hole()      what is left on the page: the block's own HTML source */
/*                behind a broken edge, with cracks, soot and embers    */
/*    relic()     a Dragon Ball that has just been found, and its light */
/*    assemble()  the same pieces, flying home                          */
/*    wish()      storm, dragon, dissolve                               */
/*                                                                      */
/*  Lighting happens in linear HDR (half-float, 4x MSAA) and is put on  */
/*  the page through bloom and a premultiplied composite: alpha 1 is a  */
/*  solid, alpha 0 with colour is light. A slab at rest is shaded to    */
/*  exactly 1.0, which is why nothing jumps in the frame a block is     */
/*  swapped for its pieces. Keep that when touching the shard shader.   */
/*                                                                      */
/*  wreckFX(canvas, edge) returns null without WebGL2; the game then    */
/*  runs with blocks that simply vanish. `edge` draws torn outlines,    */
/*  cracks and holes in 2D and lives in js/wreck.js, because the card   */
/*  at the foot of the page needs it before any of this is loaded.      */
/* ------------------------------------------------------------------ */

window.wreckFX = function (canvas, edge) {
  "use strict";

  // crawl: no graphics card behind it, or one that cannot keep up even at the
  // coarsest picture. The game then keeps the holes and leaves out the motion.
  var want = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, failIfMajorPerformanceCaveat: true };
  var gl = canvas.getContext("webgl2", want), crawl = !gl;
  if (!gl) { want.failIfMajorPerformanceCaveat = false; gl = canvas.getContext("webgl2", want); }
  if (!gl) return null;
  var info = gl.getExtension("WEBGL_debug_renderer_info");
  if (info && /swiftshader|llvmpipe|software|basic render/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))) crawl = true;
  var HDR = !!gl.getExtension("EXT_color_buffer_float") || !!gl.getExtension("EXT_color_buffer_half_float");
  gl.getExtension("OES_texture_float_linear");

  var W = 1, H = 1, K = 1;                 // CSS size and device scale of the canvas
  var THICK = 10;                          // slab thickness, px
  var MAXS = 44;                           // pieces per block (uniform array size)
  var clock = 0, slow = 0, slowTo = 1, lastStop = -9, now2 = 0;      // now2: not slowed down
  var rand = Math.random;

  function mix(a, b, k) { return a + (b - a) * k; }
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function smooth(a, b, x) { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); }

  /* ============================= GL basics =========================== */

  /** Starts compiling and returns at once, so the driver can do them side by
      side; settle() waits for one and looks up its uniforms. */
  function program(vs, fs) {
    var p = gl.createProgram();
    var sh = [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].map(function (d) {
      var s = gl.createShader(d[0]);
      gl.shaderSource(s, "#version 300 es\nprecision highp float;\nprecision highp int;\n" + d[1]);
      gl.compileShader(s);
      gl.attachShader(p, s);
      return s;
    });
    gl.linkProgram(p);
    return { p: p, sh: sh, u: null };
  }

  function settle(o) {
    if (o.u) return o;
    if (!gl.getProgramParameter(o.p, gl.LINK_STATUS)) {
      throw new Error("wreck-fx: " + (o.sh.map(function (s) { return gl.getShaderInfoLog(s); }).join("") || gl.getProgramInfoLog(o.p)));
    }
    o.u = {};
    for (var i = 0, n = gl.getProgramParameter(o.p, gl.ACTIVE_UNIFORMS); i < n; i++) {
      var name = gl.getActiveUniform(o.p, i).name;
      o.u[name.replace("[0]", "")] = gl.getUniformLocation(o.p, name);
    }
    return o;
  }

  /** interleaved float attributes: spec = [[location, size], ...] */
  function layout(spec, divisor) {
    var stride = spec.reduce(function (s, a) { return s + a[1]; }, 0) * 4, at = 0;
    spec.forEach(function (a) {
      gl.enableVertexAttribArray(a[0]);
      gl.vertexAttribPointer(a[0], a[1], gl.FLOAT, false, stride, at);
      if (divisor) gl.vertexAttribDivisor(a[0], divisor);
      at += a[1] * 4;
    });
  }

  function texture(w, h, fmt, filter, wrap) {
    var t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, fmt[0], w, h, 0, fmt[1], fmt[2], null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap || gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap || gl.CLAMP_TO_EDGE);
    return t;
  }

  function target(w, h, fmt) {
    var t = texture(w, h, fmt, gl.LINEAR), f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { t: t, f: f, w: w, h: h };
  }

  function bind(unit, tex) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); }

  /* tileable value noise, four independent channels with four octaves each */
  var NOISE = 256, noisePixels = new Uint8Array(NOISE * NOISE * 4);
  (function () {
    for (var c = 0; c < 4; c++) {
      var sum = new Float32Array(NOISE * NOISE), amp = 0.5, lo = 9, hi = -9;
      for (var o = 0, n = 8; o < 5; o++, n *= 2, amp *= 0.52) {
        var g = new Float32Array(n * n);
        for (var i = 0; i < g.length; i++) g[i] = rand();
        var st = NOISE / n;
        for (var y = 0; y < NOISE; y++) {
          var gy = Math.floor(y / st), fy = y / st - gy; fy = fy * fy * (3 - 2 * fy);
          for (var x = 0; x < NOISE; x++) {
            var gx = Math.floor(x / st), fx = x / st - gx; fx = fx * fx * (3 - 2 * fx);
            var x1 = (gx + 1) % n, y1 = (gy + 1) % n;
            sum[y * NOISE + x] += amp * mix(mix(g[gy * n + gx], g[gy * n + x1], fx), mix(g[y1 * n + gx], g[y1 * n + x1], fx), fy);
          }
        }
      }
      for (i = 0; i < sum.length; i++) { lo = Math.min(lo, sum[i]); hi = Math.max(hi, sum[i]); }
      for (i = 0; i < sum.length; i++) noisePixels[i * 4 + c] = (sum[i] - lo) / (hi - lo) * 255;
    }
  })();
  var noiseTex = texture(NOISE, NOISE, [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE], gl.LINEAR, gl.REPEAT);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, NOISE, NOISE, gl.RGBA, gl.UNSIGNED_BYTE, noisePixels);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);

  /* ============================== shaders ============================ */

  var LIB = `
uniform vec2 uView;
const float D = 1200.0;
vec4 project(vec3 p) {
  float w = max(0.04, (D - p.z) / D);
  vec2 n = (p.xy - uView * 0.5) / (uView * 0.5);
  return vec4(n.x, -n.y, -p.z / 5000.0 * w, w);
}
`;
  // up to four short-lived point lights: explosions, the orb, the balls
  var LIGHTS = `
uniform vec4 uLP[4];
uniform vec3 uLC[4];
vec3 points(vec3 P, vec3 N, vec3 albedo) {
  vec3 c = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec3 l = uLP[i].xyz - P;
    float a = 1.0 / (1.0 + dot(l, l) / (uLP[i].w * uLP[i].w + 1.0));
    c += (albedo * 0.95 + 0.03) * uLC[i] * a * a * (0.3 + 0.7 * max(dot(N, normalize(l)), 0.0));
  }
  return c;
}
`;

  var shardVS = LIB + `
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec2 aC;
layout(location=3) in vec4 aRim;     // outward direction, 1 at the rim, distance centre to rim
layout(location=4) in float aId;
uniform vec2 uOrigin, uSize;
uniform vec4 uT[${MAXS}], uQ[${MAXS}];
uniform float uShadow, uThick;
out vec3 vN, vP, vOut;
out vec2 vUV;
out vec3 vRim;                       // edge parameter, radius, glow
flat out float vKind;
vec3 rot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
void main() {
  int i = int(aId + 0.5);
  vec3 p = vec3(uOrigin + aC, -uThick * 0.5) + uT[i].xyz + rot(uQ[i], vec3(aPos.xy - aC, aPos.z + uThick * 0.5));
  vUV = aPos.xy / uSize;
  vN = rot(uQ[i], aNorm);
  vOut = rot(uQ[i], vec3(aRim.xy, 0.0));
  vRim = vec3(aRim.z, aRim.w, uT[i].w);
  vKind = aNorm.z;
  if (uShadow > 0.5) {
    float lift = max(p.z, 0.0);
    vP = vec3(lift);
    p = vec3(p.xy + vec2(0.40, 0.62) * (lift + 5.0), 0.0);
  } else vP = p;
  gl_Position = project(p);
}`;

  var shadowFS = `
in vec3 vP;
out vec4 o;
void main() { o = vec4(clamp(1.0 - vP.x / 760.0, 0.0, 1.0)); }`;

  var shardFS = LIGHTS + `
uniform vec2 uView;
uniform sampler2D uTex, uNoise;
uniform vec3 uSlab;
uniform float uLoose, uFade;
in vec3 vN, vP, vOut;
in vec2 vUV;
in vec3 vRim;
flat in float vKind;
out vec4 o;
void main() {
  vec3 N = normalize(vN), albedo;
  float d = (1.0 - vRim.x) * vRim.y, gloss, grain = texture(uNoise, vP.xy * 0.0009 + vUV * 2.7).b;
  if (vKind > 0.5) {
    albedo = texture(uTex, vUV).rgb;
    N = normalize(N + vOut * smoothstep(3.2, 0.0, d) * 0.95 * uLoose);
    albedo *= 1.0 + (grain - 0.5) * 0.10 * uLoose;
    gloss = 1.0;
  } else {
    // the broken edge: a thin skin of page, then coarse board, darker towards the back
    vec2 g = vec2((vUV.x + vUV.y) * 3.1, vKind < -0.5 ? vUV.y * 3.0 : d * 0.021);
    float rough = texture(uNoise, g).g, grit = texture(uNoise, g * 5.3 + 0.31).r;
    albedo = uSlab * (0.42 + 0.62 * rough + 0.42 * (grit - 0.5)) * (vKind < -0.5 ? 0.62 : 1.0 - 0.035 * d);
    N = normalize(N + vec3(grit - 0.5, rough - 0.5, 0.0) * 0.9);
    if (vKind > -0.5) albedo = mix(texture(uTex, vUV).rgb, albedo, smoothstep(0.9, 1.7, d));
    gloss = 0.12;
  }
  vec3 L = normalize(vec3(-0.36, -0.60, 0.72)), V = normalize(vec3(uView * 0.5, 1200.0) - vP);
  float dif = max(dot(N, L), 0.0) / L.z, back = max(dot(-N, L), 0.0);
  float sh = mix(1.0, 0.20 + 0.80 * pow(dif, 1.15) + back * 0.10, uLoose);
  float nh = max(dot(N, normalize(L + V)), 0.0);
  float spec = (pow(nh, 90.0) * (0.35 + 1.1 * grain) + pow(nh, 18.0) * 0.12) * gloss * uLoose;
  float fres = pow(1.0 - abs(dot(N, V)), 4.0) * 0.35 * uLoose;
  vec3 c = albedo * sh + vec3(1.0, 0.97, 0.92) * spec + vec3(0.62, 0.74, 0.9) * fres * gloss;
  c += points(vP, N, albedo);
  c += vec3(3.4, 1.7, 0.45) * vRim.z * (exp(-d * 0.32) + 0.04);
  o = vec4(c, 1.0) * uFade;
}`;

  /*  Every particle is one instanced quad; the kind picks the look.
      0 smoke/dust  2 chip  3 spark  4 plasma  5 ring  6 mote  7 aura */
  var partVS = LIB + `
layout(location=0) in vec2 aQ;
layout(location=1) in vec3 iPos;
layout(location=2) in vec4 iVel;      // stretch x,y, size, rotation
layout(location=3) in vec4 iA;        // life 0..1, seed, kind, alpha
layout(location=4) in vec3 iCol;
layout(location=5) in vec3 iEm;
out vec2 vQ;
flat out vec4 vA;
flat out vec3 vCol, vEm;
flat out float vRot;
void main() {
  vec2 q = aQ;
  vec3 p = iPos;
  if (iA.z > 2.5 && iA.z < 3.5) {
    float l = length(iVel.xy);
    vec2 ax = l > 0.01 ? iVel.xy / l : vec2(1.0, 0.0);
    p.xy += ax * q.x * (iVel.z + l) + vec2(-ax.y, ax.x) * q.y * iVel.z;
  } else {
    float c = cos(iVel.w), s = sin(iVel.w);
    p.xy += mat2(c, s, -s, c) * q * iVel.z;
  }
  vQ = q; vA = iA; vCol = iCol; vEm = iEm; vRot = iVel.w;
  gl_Position = project(p);
}`;

  var partFS = `
uniform sampler2D uNoise;
uniform float uTime;
in vec2 vQ;
flat in vec4 vA;
flat in vec3 vCol, vEm;
flat in float vRot;
out vec4 o;
float puff(vec2 uv, float k) { return texture(uNoise, uv).r * 0.62 + texture(uNoise, uv * 2.7 + k * 0.12).g * 0.38; }
void main() {
  float k = vA.x, seed = vA.y, r = length(vQ);
  int kind = int(vA.z + 0.5);
  if (kind <= 1) {
    if (r > 1.0) discard;
    vec2 uv = vQ * 0.19 + vec2(seed * 7.3, seed * 3.1);
    float n = puff(uv, k), body = 1.0 - r * r;
    float den = smoothstep(0.42 + 0.42 * k, 0.92 + 0.42 * k, n * 0.8 + body * 0.62) * smoothstep(1.0, 0.6, r);
    float c = cos(-vRot), s = sin(-vRot);
    vec2 up = mat2(c, s, -s, c) * vec2(-0.6, -0.8);
    float lit = clamp(0.5 + (n - puff(uv + up * 0.030, k)) * 5.0 + dot(vQ, up) * 0.22, 0.0, 1.4);
    float a = den * vA.w;
    o = vec4((vCol * (0.35 + 1.15 * lit) + vEm * den * n * n) * a, a);
  } else if (kind == 2) {
    float d = -1.0;
    for (int i = 0; i < 5; i++) {
      float h = fract(sin(seed * 91.7 + float(i) * 37.3) * 4375.5), a = float(i) * 1.2566 + h;
      d = max(d, dot(vQ, vec2(cos(a), sin(a))) / (0.35 + 0.5 * h));
    }
    if (d > 1.0) discard;
    float sh = 0.55 + 0.75 * abs(sin(vRot * 1.7 + seed * 9.0));
    o = vec4(vCol * sh * (d > 0.72 ? 1.35 : 1.0) + vEm, 1.0) * vA.w;
  } else if (kind == 3) {
    float i = exp(-vQ.y * vQ.y * 7.0) * pow(clamp(vQ.x * 0.5 + 0.5, 0.0, 1.0), 1.6) * (1.0 - smoothstep(0.82, 1.0, vQ.x));
    vec3 hot = mix(vec3(1.0, 0.95, 0.85), vEm, smoothstep(0.0, 0.35, k));
    hot = mix(hot, vEm * vec3(0.8, 0.28, 0.12), smoothstep(0.4, 1.0, k));
    i *= vA.w;
    o = vec4(hot * i * (1.0 + 7.0 * (1.0 - k)), min(1.0, i * 1.2));
  } else if (kind == 4) {
    if (r > 1.0) discard;
    float a = atan(vQ.y, vQ.x) / 6.2832, open = 1.0 - pow(1.0 - k, 3.0);
    float n = texture(uNoise, vQ * 0.30 + seed + vec2(0.0, k * 0.22)).r;
    float m = texture(uNoise, vec2(a * 2.0 + seed, r * 0.30 - open * 0.7)).g;
    float R = mix(0.30, 0.86, open), e = r + (n - 0.5) * 0.62 + (m - 0.5) * 0.42;
    float f = smoothstep(R, R * 0.45, e);
    f *= smoothstep(k * 1.5 - 0.72, k * 1.5 - 0.22, n * 0.65 + r / R * 0.42);
    float core = exp(-r * r * (16.0 + 90.0 * k)) * (1.0 - smoothstep(0.0, 0.42, k));
    // veins: bright where the two noises meet, sooty tint in between
    float vein = 1.0 - smoothstep(0.0, 0.20, abs(n - m)), deep = clamp(1.0 - e / R, 0.0, 1.0);
    float heat = clamp(core + f * (deep * 1.25 + vein * 0.40) * (1.0 - k) * (0.35 + n), 0.0, 1.0);
    vec3 c = mix(vEm * (0.10 + 0.75 * n * n), vEm * 0.95 + 0.10, smoothstep(0.05, 0.55, heat));
    c = mix(c, vec3(1.0, 0.97, 0.94) * 2.6, smoothstep(0.62, 1.0, heat));
    float al = clamp(f * (1.0 - k * k) + core, 0.0, 1.0) * vA.w;
    o = vec4(c * al, al);
  } else if (kind == 5) {
    float a = atan(vQ.y, vQ.x) / 6.2832, R = 0.12 + 0.84 * (1.0 - pow(1.0 - k, 2.6));
    float m = texture(uNoise, vec2(a * 3.0 + seed, k * 0.3)).b, w = mix(260.0, 2600.0, k);
    float d = r - R + (m - 0.5) * 0.045, i = exp(-d * d * w) + exp(-d * d * 34.0) * 0.10 * step(d, 0.0);
    i *= pow(1.0 - k, 1.7) * (0.35 + m) * vA.w;
    o = vec4(mix(vEm, vec3(1.0), 0.4) * i * 2.2, i * 0.55);
  } else if (kind == 6) {
    float i = exp(-r * r * 7.0) * (1.0 - smoothstep(0.8, 1.0, r)) * vA.w;
    o = vec4(vEm * i, i * 0.6);
  } else {
    // the aura: a tongue of fire round the sprite, hollow where he stands
    float y = -vQ.y * 0.5 + 0.5, x = abs(vQ.x);
    float n = texture(uNoise, vec2(vQ.x * 0.34 + seed, vQ.y * 0.26 + uTime * 0.85)).r;
    float m = texture(uNoise, vec2(vQ.x * 0.9, vQ.y * 0.5 + uTime * 1.5)).g;
    float wide = mix(0.62, 0.06, pow(y, 1.35)) * (0.8 + 0.4 * vA.w);
    float e = x / wide + (n - 0.5) * 1.15 + (m - 0.5) * 0.4;
    float f = smoothstep(1.0, 0.5, e) * smoothstep(0.02, 0.16, y) * smoothstep(1.0, 0.72, y + (n - 0.5) * 0.3);
    float hot = smoothstep(0.75, 0.1, e);
    vec3 c = mix(vec3(1.0, 0.36, 0.03), vec3(1.0, 0.80, 0.26), hot) * (0.9 + 1.5 * hot * vA.w);
    float al = f * (0.30 + 0.45 * vA.w);
    o = vec4(c * al * 1.25, al);
  }
}`;

  var beamVS = LIB + `
layout(location=0) in vec2 aQ;
uniform vec2 uA, uB;
uniform float uWide;
out vec2 vQ;
out float vLen;
void main() {
  vec2 ax = normalize(uB - uA), p = mix(uA, uB, aQ.x * 0.5 + 0.5) + vec2(-ax.y, ax.x) * aQ.y * uWide;
  vQ = vec2(aQ.x * 0.5 + 0.5, aQ.y); vLen = length(uB - uA);
  gl_Position = project(vec3(p, 30.0));
}`;
  var beamFS = `
uniform sampler2D uNoise;
uniform float uTime, uK;
uniform vec3 uTint;
in vec2 vQ;
in float vLen;
out vec4 o;
void main() {
  float s = vQ.x * vLen, grow = smoothstep(0.0, 0.10, uK), die = 1.0 - smoothstep(0.35, 1.0, uK);
  float reach = smoothstep(grow * vLen, grow * vLen - 60.0, s);
  float n = texture(uNoise, vec2(s * 0.0016 - uTime * 2.6, vQ.y * 0.22)).r;
  float m = texture(uNoise, vec2(s * 0.0060 - uTime * 4.2, vQ.y * 0.55 + 0.4)).g;
  float w = (0.30 + 0.70 * die) * (0.72 + 0.28 * sin(uTime * 70.0) * 0.4 + 0.35 * (n - 0.5));
  float y = abs(vQ.y) / max(w, 0.01) + (m - 0.5) * 0.30;
  float core = exp(-y * y * 26.0), sheath = exp(-y * y * 5.0) * (0.45 + 1.1 * n), wisps = smoothstep(0.62, 0.8, m) * exp(-y * y * 1.7) * 0.7;
  float a = clamp(core + sheath * 0.85 + wisps * 0.6, 0.0, 1.0) * reach * die;
  vec3 c = uTint * (sheath * 2.4 + wisps * 2.0) + vec3(1.0, 0.96, 1.0) * core * 7.0;
  o = vec4(c * reach * die, a);
}`;

  // one quad facing the viewer: the found ball, and the light behind it
  var relicVS = LIB + `
layout(location=0) in vec2 aQ;
uniform vec3 uAt;
uniform float uR;
out vec2 vQ;
void main() { vQ = aQ; gl_Position = project(uAt + vec3(aQ * uR, 0.0)); }`;
  /*  The glass of ballArt() in js/wreck.js, traced per pixel so that it can
      turn: the lamp and the window stay put, the stars go round. At rest the
      two must match, one takes over from the other. */
  var relicFS = `
uniform vec2 uStars[7];
uniform float uCount, uStar, uGlow;
uniform mat3 uTurn;                  // room to ball
in vec2 vQ;
out vec4 o;
float star(vec2 p, float r) {
  const vec2 K = vec2(0.809017, -0.587785), J = vec2(-0.809017, -0.587785);
  p = vec2(abs(p.x), -p.y);
  p -= 2.0 * max(dot(K, p), 0.0) * K;
  p -= 2.0 * max(dot(J, p), 0.0) * J;
  p = vec2(abs(p.x), p.y - r);
  vec2 b = 0.46 * vec2(-K.y, K.x) - vec2(0.0, 1.0);
  float h = clamp(dot(p, b) / dot(b, b), 0.0, r);
  return length(p - b * h) * (p.y * b.x - p.x * b.y > 0.0 ? 1.0 : -1.0);
}
float stars(vec2 p) {
  float d = 9.0;
  for (int i = 0; i < 7; i++) if (float(i) < uCount) d = min(d, star(p - uStars[i] * 0.92, uStar));
  return d;
}
void main() {
  vec2 q = vQ * 1.015;
  float r = length(q), cover = clamp((1.0 - r) / fwidth(r) + 0.5, 0.0, 1.0);
  if (cover <= 0.0) discard;
  if (r > 0.995) { q *= 0.995 / r; r = 0.995; }
  const float eta = 0.69;
  const vec3 L = vec3(-0.47, -0.66, 0.586);
  vec3 n = vec3(q, sqrt(1.0 - r * r));
  vec3 t = n * (eta * n.z - sqrt(1.0 - eta * eta * (1.0 - n.z * n.z))) - vec3(0.0, 0.0, eta);
  float len = -2.0 * dot(n, t);
  vec3 b = n + t * len, bo = uTurn * b, no = uTurn * n, to = uTurn * t;
  float toward = max(0.0, -dot(b, L));
  float lit = 0.62 + 0.20 * (0.5 - b.y * 0.5) + 2.8 * pow(toward, 5.0) + 0.70 * toward * toward;
  lit *= 1.0 - 0.45 * smoothstep(0.10, -0.06, stars(bo.xy * 0.98 - vec2(0.16, 0.22)));
  lit += uGlow * (0.30 + 0.70 * n.z);
  vec3 c = lit * vec3(1.25, 0.80 * exp(-0.62 * len), 0.20 * exp(-1.6 * len));
  float t1 = abs(to.z) < 0.0001 ? -1.0 : (0.16 - no.z) / to.z;
  if (t1 > 0.0 && t1 < len) {
    vec2 p = no.xy + to.xy * t1;
    float sd = stars(p), aa = max(fwidth(sd), 0.014), on = smoothstep(aa, -aa, sd);
    float bevel = 0.72 + 0.5 * smoothstep(0.0, -0.09, sd) + 0.30 * (-p.x * 0.6 - p.y * 0.8);
    c = mix(c, vec3(0.46, 0.018, 0.012) * bevel, on);
  }
  float f = 0.045 + 0.955 * pow(1.0 - n.z, 5.0);
  vec3 rf = vec3(2.0 * n.z * n.xy, 2.0 * n.z * n.z - 1.0);
  float wu = -0.815 * rf.x + 0.58 * rf.y, wv = -0.34 * rf.x - 0.478 * rf.y - 0.81 * rf.z;
  float win = dot(rf, L) < 0.2 ? 0.0 : smoothstep(1.0, 0.72, length(vec2(wu / 0.62, (wv - 0.05) / 0.36))) * (0.55 + 0.9 * max(0.0, -wv + 0.2));
  float nh = max(0.0, dot(n, L + vec3(0.0, 0.0, 1.0)) * 0.56);
  float refl = win * 0.42 + f * (0.10 + 0.55 * smoothstep(0.2, -0.9, rf.y)) + 3.2 * pow(nh, 420.0);
  c = c * 1.55 + refl * vec3(1.0, 0.97, 0.92);
  o = vec4(1.0 - exp(-c) + vec3(1.0, 0.62, 0.2) * f * uGlow * 1.6, 1.0) * cover;
}`;
  var shaftFS = `
uniform sampler2D uNoise;
uniform float uTime, uK, uFlare;
in vec2 vQ;
out vec4 o;
float shafts(float a, float n, float drift, float row) { return textureLod(uNoise, vec2(a * n + drift, row), 0.0).r; }
void main() {
  float r = length(vQ), a = atan(vQ.y, vQ.x) / 6.283185;
  if (r > 1.0) discard;
  // two fans of light turning against each other; where they meet it is brightest
  float s1 = shafts(a, 1.0, uTime * 0.021, 0.17 + uTime * 0.006), s2 = shafts(a, 2.0, -uTime * 0.034, 0.61 - uTime * 0.008);
  float fan = smoothstep(0.38, 0.86, s1) * 0.75 + smoothstep(0.42, 0.90, s2) * 0.55 + smoothstep(0.55, 0.95, s1 * 0.5 + s2 * 0.5) * 0.9;
  float dust = 0.72 + 0.56 * textureLod(uNoise, vQ * 0.42 + vec2(uTime * 0.02, -uTime * 0.03), 0.0).g;
  float i = fan * pow(1.0 - r, 2.9) * smoothstep(0.02, 0.16, r) * dust * uK * 1.35;
  float halo = exp(-r * r * 26.0) * 0.95 * uK;
  // the glint when it breaks through: a four-pointed star, longer sideways
  vec2 q = abs(vQ);
  float cross4 = exp(-q.y * 150.0) * exp(-q.x * 4.2) + 0.7 * exp(-q.x * 150.0) * exp(-q.y * 6.5);
  float g = uFlare * (cross4 * 2.2 + exp(-r * r * 60.0) * 2.0) * smoothstep(1.0, 0.7, r);
  vec3 c = vec3(1.0, 0.56, 0.13) * i * 1.5 + vec3(1.0, 0.64, 0.20) * halo * 1.3 + vec3(1.0, 0.90, 0.68) * g;
  o = vec4(c, clamp(i * 0.5 + halo * 0.45 + g * 0.6, 0.0, 1.0));
}`;

  var flatVS = `
layout(location=0) in vec2 aQ;
out vec2 vUV;
void main() { vUV = aQ * 0.5 + 0.5; gl_Position = vec4(aQ, 0.0, 1.0); }`;
  // soft shadow of the pieces, and the eye adjusting to a flash
  var underFS = `
uniform sampler2D uShadowTex;
uniform float uShade, uDip, uEven;       // uEven: the whole window dims alike, for a find
uniform vec2 uHit, uView;
in vec2 vUV;
out vec4 o;
void main() {
  float s = texture(uShadowTex, vUV).r * uShade;
  float d = length((vec2(vUV.x, 1.0 - vUV.y) * uView - uHit) / max(uView.x, uView.y));
  float dim = uDip * (0.35 + 0.65 * smoothstep(0.02, 0.45, d));
  o = vec4(0.0, 0.0, 0.0, 1.0 - (1.0 - s) * (1.0 - max(dim, uEven)));
}`;
  var blurFS = `
uniform sampler2D uTex;
uniform vec2 uStep;
in vec2 vUV;
out vec4 o;
void main() {
  o = texture(uTex, vUV) * 0.227;
  o += (texture(uTex, vUV + uStep * 1.385) + texture(uTex, vUV - uStep * 1.385)) * 0.316;
  o += (texture(uTex, vUV + uStep * 3.231) + texture(uTex, vUV - uStep * 3.231)) * 0.0703;
}`;
  var brightFS = `
uniform sampler2D uTex;
in vec2 vUV;
out vec4 o;
void main() { vec3 c = min(texture(uTex, vUV).rgb, vec3(5.0)); o = vec4(max(c - 1.05, 0.0), 1.0); }`;
  var finalFS = `
uniform sampler2D uTex, uB1, uB2, uB3, uNoise;
uniform float uWhite;
in vec2 vUV;
out vec4 o;
vec3 srgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0031308), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec4 c = texture(uTex, vUV);
  vec3 glow = texture(uB1, vUV).rgb * 0.20 + texture(uB2, vUV).rgb * 0.17 + texture(uB3, vUV).rgb * 0.17;
  // light past 1.0 spills into the other channels, so hot things go white
  vec3 body = c.rgb / max(c.a, 0.001);
  float over = max(max(body.r, max(body.g, body.b)) - 1.0, 0.0);
  body = min(body + over * 0.22, 1.0);
  vec3 add = max(c.rgb - vec3(c.a), 0.0) * 0.25 * (1.0 - c.a) + glow;
  vec3 rgb = srgb(body) * c.a + srgb(clamp(add, 0.0, 1.0)) + uWhite;
  rgb += (texture(uNoise, gl_FragCoord.xy / 256.0).a - 0.5) / 160.0 * c.a;
  o = vec4(min(rgb, 1.0), clamp(c.a + uWhite, 0.0, 1.0));
}`;

  var skyFS = `
uniform sampler2D uNoise;
uniform vec2 uView;
uniform float uTime, uSky, uBolt, uGold, uSeed, uFront;
in vec2 vUV;
out vec4 o;
float fbm(vec2 p) { return texture(uNoise, p).r * 0.55 + texture(uNoise, p * 2.13 + 0.37).g * 0.28 + texture(uNoise, p * 4.7 + 0.11).b * 0.17; }
void main() {
  vec2 p = (vUV - 0.5) * vec2(uView.x / uView.y, 1.0);
  float t = uTime;
  vec2 c0 = p - vec2(0.0, 0.16);
  float r = length(c0), tw = 0.9 * exp(-r * 1.6);                 // the storm turns slowly round the dragon
  p = c0 * mat2(cos(tw), sin(tw), -sin(tw), cos(tw)) + vec2(0.0, 0.16);
  vec2 w = vec2(fbm(p * 0.16 + t * 0.004), fbm(p * 0.16 + 0.5 - t * 0.005));
  float a = fbm(p * 0.20 + w * 0.34 + vec2(t * 0.006, 0.0)), b = fbm(p * 0.46 - w * 0.30 + vec2(-t * 0.010, t * 0.004));
  float cl = smoothstep(0.30, 0.78, a * 0.62 + b * 0.46);
  float ab = fbm((p + vec2(-0.05, 0.07)) * 0.20 + w * 0.34 + vec2(t * 0.006, 0.0));
  float edge = clamp((a - ab) * 7.0 + 0.35, 0.0, 1.4);
  if (uFront > 0.5) {
    // mist that crosses in front of the body, thicker near the ground
    float m = smoothstep(0.46, 0.92, a * 0.5 + b * 0.62) * mix(0.72, 0.10, smoothstep(0.05, 0.62, vUV.y));
    vec3 c = vec3(0.020, 0.040, 0.046) + vec3(0.30, 0.17, 0.05) * uGold * pow(1.0 - vUV.y, 2.0) + vec3(0.30, 0.42, 0.50) * uBolt * 0.35;
    m *= uSky;
    o = vec4(c * m, m);
    return;
  }
  vec3 c = mix(vec3(0.0016, 0.0040, 0.0060), vec3(0.020, 0.040, 0.046), cl) * (0.55 + edge);
  vec2 bp = vec2((uSeed - 0.5) * 1.3, 0.34);
  c += vec3(0.42, 0.62, 0.85) * uBolt * (0.10 + cl * edge * 1.5) * exp(-length(p - bp) * 2.1);
  float jag = (texture(uNoise, vec2(uSeed, p.y * 0.55)).r - 0.5) * 0.46 + (texture(uNoise, vec2(uSeed + 0.3, p.y * 2.3)).g - 0.5) * 0.09;
  float ln = abs(p.x - bp.x - jag), on = smoothstep(-0.30, -0.1, p.y + uSeed * 0.3) * step(0.55, uBolt);
  c += vec3(0.75, 0.90, 1.0) * on * (0.0022 / (ln + 0.0012)) * uBolt * (0.4 + 0.6 * cl);
  c += vec3(1.0, 0.50, 0.12) * uGold * (0.32 * pow(1.0 - vUV.y, 2.6) * (0.35 + edge) + 0.05 * exp(-r * 2.4) * edge);
  c *= 1.0 - 0.45 * smoothstep(0.45, 1.1, length((vUV - 0.5) * vec2(1.25, 1.1)));
  o = vec4(c * uSky, uSky);
}`;

  /*  mat: 0 scales  1 horn  2 mane  3 eye  4 mouth  5 tooth  6 whisker  7 fin */
  var dragonVS = LIB + `
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec3 aTan;
layout(location=3) in vec4 aUV;       // along, around (0 and 1 = spine, 0.5 = belly), material, sway
uniform mat3 uM;
uniform vec3 uAt;
uniform float uTime, uBody;
out vec3 vN, vT, vP;
flat out float vMat;
out vec3 vUV;
void main() {
  vec3 p = aPos;
  if (uBody < 0.5) {
    float s = aUV.w * aUV.w;
    p += vec3(0.0, sin(uTime * 3.1 + aUV.x * 1.1 + aPos.z * 2.0) * 0.34, cos(uTime * 2.3 + aUV.x * 0.9 + aPos.y) * 0.30) * s;
    p = uAt + uM * p;
    vN = normalize(uM * aNorm); vT = normalize(uM * aTan);
  } else { vN = aNorm; vT = aTan; }
  vP = p; vMat = aUV.z; vUV = vec3(aUV.xy, aUV.w);
  gl_Position = project(p);
}`;
  var dragonFS = LIGHTS + `
uniform sampler2D uNoise;
uniform vec2 uView;
uniform float uTime, uBolt, uGold, uGone, uEyes, uUnit;
in vec3 vN, vT, vP;
flat in float vMat;
in vec3 vUV;
out vec4 o;
// overlapping scales: xy = slope, z = height, w = random per scale
vec4 scales(vec2 g) {
  vec4 best = vec4(0.0, 0.0, 0.0, 0.5);
  for (int i = 1; i >= 0; i--) {
    float row = floor(g.x) - float(i), y = g.y + 0.5 * mod(row, 2.0), cell = floor(y);
    vec2 q = vec2(g.x - row - 0.30, (y - cell - 0.5) * 1.18);
    q.x *= q.x > 0.0 ? 0.80 : 0.5;
    float r = length(q);
    if (r < 0.78) best = vec4(q * (0.55 + 1.5 * smoothstep(0.45, 0.78, r)), 1.0 - smoothstep(0.62, 0.78, r), fract(sin(row * 12.99 + cell * 78.23) * 43758.5));
  }
  return best;
}
void main() {
  vec3 N = normalize(vN), T = normalize(vT), B = normalize(cross(N, T)), V = normalize(vec3(uView * 0.5, 1200.0) - vP), alb, em = vec3(0.0);
  if (dot(N, V) < 0.0 && vMat > 1.5) N = -N;
  float gone = texture(uNoise, vP.xy * 0.0016 + vP.z * 0.0007).r * 0.75 + texture(uNoise, vP.xy * 0.006).g * 0.25;
  if (gone < uGone) discard;
  float gloss = 0.5, tight = 38.0, ao = 1.0, ar = 0.5 - abs(vUV.y - 0.5);
  int m = int(vMat + 0.5);
  if (m == 0) {
    float belly = smoothstep(0.315, 0.335, ar);
    vec4 s = scales(vec2(vUV.x * 3.6, vUV.y * 26.0));
    float along = vUV.x * 2.3, pl = fract(along);
    vec3 green = mix(vec3(0.010, 0.085, 0.045), vec3(0.035, 0.235, 0.095), s.w * 0.7 + 0.3 * texture(uNoise, vUV.xy * vec2(0.05, 0.8)).r);
    green = mix(green, vec3(0.40, 0.30, 0.07), (1.0 - s.z) * 0.55 + 0.25 * smoothstep(0.22, 0.32, ar));
    vec3 plate = mix(vec3(0.30, 0.19, 0.07), vec3(0.62, 0.47, 0.22), smoothstep(0.0, 0.35, pl));
    alb = mix(green, plate, belly);
    vec3 n1 = normalize(N + (T * s.x + B * s.y) * 1.15), n2 = normalize(N - T * (0.5 - pl) * 0.7);
    N = normalize(mix(n1, n2, belly));
    ao = mix(0.35 + 0.65 * s.z, 0.35 + 0.65 * smoothstep(0.0, 0.14, pl), belly);
    gloss = mix(1.0, 0.35, belly); tight = mix(46.0, 22.0, belly);
  } else if (m == 1) { float r = texture(uNoise, vec2(vUV.x * 0.7, vUV.y * 0.15)).r; alb = mix(vec3(0.42, 0.31, 0.17), vec3(0.78, 0.68, 0.48), r) * mix(0.6, 1.0, vUV.x); gloss = 0.7; tight = 60.0; }
  else if (m == 2) { alb = mix(vec3(0.008, 0.07, 0.04), vec3(0.10, 0.34, 0.12), vUV.z); N = normalize(N + B * (texture(uNoise, vec2(vUV.y * 1.7, vUV.x * 0.05)).g - 0.5) * 1.2); gloss = 0.55; tight = 20.0; }
  else if (m == 3) { alb = vec3(0.03, 0.0, 0.0); float c = smoothstep(0.9, 0.1, ar * 2.6); em = mix(vec3(5.0, 0.22, 0.05), vec3(8.0, 3.2, 0.8), c * c) * uEyes; }
  else if (m == 4) { alb = vec3(0.16, 0.012, 0.012); gloss = 0.8; tight = 30.0; }
  else if (m == 5) { alb = vec3(0.86, 0.80, 0.66); gloss = 1.0; tight = 70.0; }
  else if (m == 6) { alb = vec3(0.60, 0.50, 0.24); em = vec3(0.30, 0.18, 0.04); }
  else { alb = mix(vec3(0.02, 0.13, 0.06), vec3(0.62, 0.20, 0.04), vUV.z); gloss = 0.4; tight = 18.0; }

  vec3 moon = normalize(vec3(-0.45, -0.80, 0.42)), fire = normalize(vec3(0.15, 0.92, 0.35));
  float nv = max(dot(N, V), 0.0);
  vec3 c = alb * vec3(0.055, 0.080, 0.090) * ao;
  c += alb * vec3(0.95, 1.25, 1.45) * 1.25 * max(dot(N, moon), 0.0) * ao;
  c += alb * vec3(2.6, 1.15, 0.30) * uGold * max(dot(N, fire) * 0.8 + 0.2, 0.0) * ao;
  c += vec3(0.80, 1.0, 1.15) * pow(max(dot(N, normalize(moon + V)), 0.0), tight) * gloss * 0.85 * ao;
  c += vec3(1.6, 0.85, 0.25) * pow(max(dot(N, normalize(fire + V)), 0.0), tight * 0.7) * gloss * uGold * 0.8;
  c += mix(vec3(0.10, 0.34, 0.26), vec3(1.10, 0.62, 0.16), 0.35 + 0.4 * uGold) * pow(1.0 - nv, 3.2) * 0.75;
  c += (alb * 2.6 + 0.02) * vec3(0.8, 1.0, 1.2) * uBolt * max(dot(N, normalize(vec3(0.3, -0.7, -0.15))) + 0.25, 0.0);
  c += points(vP, N, alb) + em;
  float fog = smoothstep(40.0, -1250.0, vP.z);
  c = mix(c, vec3(0.012, 0.026, 0.031) + vec3(0.10, 0.05, 0.012) * uGold + vec3(0.2, 0.28, 0.34) * uBolt * 0.4, fog * 0.86 * (m == 3 ? 0.1 : 1.0));
  float edge = gone - uGone, burn = step(0.001, uGone);
  c = mix(c, c * vec3(0.55, 0.30, 0.16), smoothstep(0.20, 0.05, edge) * burn);
  c += (vec3(3.6, 1.15, 0.16) * smoothstep(0.050, 0.0, edge) + vec3(2.4, 1.9, 1.2) * smoothstep(0.014, 0.0, edge)) * burn;
  o = vec4(c, 1.0);
}`;

  var P = {
    shard: program(shardVS, shardFS), shadow: program(shardVS, shadowFS), part: program(partVS, partFS),
    beam: program(beamVS, beamFS), under: program(flatVS, underFS), blur: program(flatVS, blurFS),
    bright: program(flatVS, brightFS), last: program(flatVS, finalFS),
    relic: program(relicVS, relicFS), shaft: program(relicVS, shaftFS)
  };
  // sky and dragon; the geometry waits until the wish is near (buildStorm)
  var storm = { sky: program(flatVS, skyFS), dragon: program(dragonVS, dragonFS), head: null };
  Object.keys(P).forEach(function (k) { settle(P[k]); });

  var quad = gl.createBuffer(), quadVAO = gl.createVertexArray();
  gl.bindVertexArray(quadVAO);
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  layout([[0, 2]]);
  function full() { gl.bindVertexArray(quadVAO); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }

  var MAXP = 2600, FL = 17, inst = new Float32Array(MAXP * FL);
  var partBuf = gl.createBuffer(), partVAO = gl.createVertexArray();
  gl.bindVertexArray(partVAO);
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  layout([[0, 2]]);
  gl.bindBuffer(gl.ARRAY_BUFFER, partBuf);
  gl.bufferData(gl.ARRAY_BUFFER, inst.byteLength, gl.DYNAMIC_DRAW);
  layout([[1, 3], [2, 4], [3, 4], [4, 3], [5, 3]], 1);
  gl.bindVertexArray(null);

  /* ========================== render targets ========================= */

  var T = null, quality = 1, lag = 0.016, dropped = 0;
  function size() {
    var w = window.innerWidth, h = window.innerHeight, k = quality * Math.min(w < 720 ? 2 : 1.5, window.devicePixelRatio || 1);
    if (T && w === W && h === H && k === K) return;
    W = w; H = h; K = k;
    var pw = Math.max(2, Math.round(w * k)), ph = Math.max(2, Math.round(h * k));
    canvas.width = pw; canvas.height = ph;
    if (T) {
      [T.hdr, T.s1, T.s2].concat(T.b, T.c).forEach(function (t) { gl.deleteTexture(t.t); gl.deleteFramebuffer(t.f); });
      gl.deleteRenderbuffer(T.color); gl.deleteRenderbuffer(T.depth); gl.deleteFramebuffer(T.ms);
    }
    var F = HDR ? [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT] : [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE];
    var R8 = [gl.R8, gl.RED, gl.UNSIGNED_BYTE], n = Math.min(4, (gl.getInternalformatParameter(gl.RENDERBUFFER, F[0], gl.SAMPLES) || [0])[0] || 0, quality < 0.7 ? 0 : 4);
    T = { w: pw, h: ph, hdr: target(pw, ph, F), s1: target(pw >> 2, ph >> 2, R8), s2: target(pw >> 2, ph >> 2, R8), b: [], c: [] };
    [1, 2, 3].forEach(function (i) {
      var s = i === 1 ? 2 : i === 2 ? 3 : 4;
      T.b.push(target(Math.max(2, pw >> s), Math.max(2, ph >> s), F));
      T.c.push(target(Math.max(2, pw >> s), Math.max(2, ph >> s), F));
    });
    T.ms = gl.createFramebuffer(); T.color = gl.createRenderbuffer(); T.depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, T.color);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, F[0], pw, ph);
    gl.bindRenderbuffer(gl.RENDERBUFFER, T.depth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, gl.DEPTH_COMPONENT24, pw, ph);
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.ms);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, T.color);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, T.depth);
  }

  /* ======================= DOM block to picture ====================== */

  function seen(c) { return c && c !== "transparent" && !/(,\s*0\)|\/\s*0\))$/.test(c); }

  function behind(node) {
    for (var n = node; n && n !== document.body; n = n.parentElement) {
      var c = getComputedStyle(n).backgroundColor;
      if (seen(c) && n !== node && !/\/ 0\.|, 0\./.test(c)) return c;
    }
    return null;
  }

  function theme() {
    var bg = getComputedStyle(document.body).backgroundColor, m = bg.match(/[\d.]+/g).map(Number);
    return { bg: bg, dark: (m[0] + m[1] + m[2]) / 3 < 110, grid: getComputedStyle(document.documentElement).getPropertyValue("--grid") };
  }

  function round(c, r, rad) {
    c.beginPath();
    if (c.roundRect) c.roundRect(r.left, r.top, r.width, r.height, Math.min(rad, r.height / 2, r.width / 2));
    else c.rect(r.left, r.top, r.width, r.height);
  }

  function paintBox(c, node, cs) {
    var bw = parseFloat(cs.borderTopWidth), bb = parseFloat(cs.borderBottomWidth), rad = parseFloat(cs.borderTopLeftRadius) || 0;
    if (!seen(cs.backgroundColor) && !bw && !bb) return;
    Array.prototype.forEach.call(node.getClientRects(), function (r) {
      if (seen(cs.backgroundColor)) { c.fillStyle = cs.backgroundColor; round(c, r, rad); c.fill(); }
      if (bw && seen(cs.borderTopColor)) {
        c.strokeStyle = cs.borderTopColor; c.lineWidth = bw;
        round(c, { left: r.left + bw / 2, top: r.top + bw / 2, width: r.width - bw, height: r.height - bw }, rad - bw / 2); c.stroke();
      } else if (bb && seen(cs.borderBottomColor)) { c.fillStyle = cs.borderBottomColor; c.fillRect(r.left, r.bottom - bb, r.width, bb); }
    });
  }

  function paintText(c, node, cs) {
    var text = node.nodeValue, range = document.createRange(), m, re = /\S+/g;
    c.font = cs.fontStyle + " " + cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily;
    c.fillStyle = cs.color;
    if ("letterSpacing" in c) c.letterSpacing = cs.letterSpacing === "normal" ? "0px" : cs.letterSpacing;
    var up = c.measureText("x").fontBoundingBoxAscent, caps = cs.textTransform === "uppercase";
    function put(from, to, r) { c.fillText(caps ? text.slice(from, to).toUpperCase() : text.slice(from, to), r.left, r.top + up); }
    while ((m = re.exec(text))) {
      range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length);
      var rs = range.getClientRects();
      if (rs.length === 1 && !/[\u3000-\u9fff\uff00-\uffef]/.test(m[0])) { put(m.index, m.index + m[0].length, rs[0]); continue; }
      // hyphenated over a line end, or a language that does not use spaces
      for (var i = m.index; i < m.index + m[0].length; i++) {
        range.setStart(node, i); range.setEnd(node, i + 1);
        var r = range.getClientRects()[0];
        if (r) put(i, i + 1, r);
      }
    }
  }

  function paintNode(c, node, own) {
    var cs = getComputedStyle(node);
    if (cs.display === "none") return;
    if (node.tagName === "IMG") {
      var r = node.getBoundingClientRect(), b = parseFloat(cs.borderTopWidth) || 0;
      if (node.naturalWidth) {
        var s = Math.max(r.width / node.naturalWidth, r.height / node.naturalHeight), sw = r.width / s, sh = r.height / s;
        c.save(); round(c, r, parseFloat(cs.borderTopLeftRadius) || 0); c.fillStyle = "#fff"; c.fill(); c.clip();
        c.drawImage(node, (node.naturalWidth - sw) / 2, (node.naturalHeight - sh) / 2, sw, sh, r.left, r.top, r.width, r.height);
        c.restore();
      }
      if (b) { c.strokeStyle = cs.borderTopColor; c.lineWidth = b; round(c, r, parseFloat(cs.borderTopLeftRadius) || 0); c.stroke(); }
      return;
    }
    if (node.tagName === "CANVAS") {
      var q = node.getBoundingClientRect();
      if (q.width && getComputedStyle(node).visibility !== "hidden") c.drawImage(node, q.left, q.top, q.width, q.height);     // the balls that have left the card
      return;
    }
    if (node.tagName === "svg" || node.tagName === "SVG") {
      var v = node.viewBox.baseVal, g = node.getBoundingClientRect();
      if (!v || !v.width) return;
      c.save(); c.translate(g.left, g.top); c.scale(g.width / v.width, g.height / v.height); c.translate(-v.x, -v.y);
      node.querySelectorAll("path,polygon").forEach(function (p) {
        var f = getComputedStyle(p).fill;
        c.fillStyle = f && f !== "none" ? f : cs.color;
        c.fill(new Path2D(p.tagName === "path" ? p.getAttribute("d") : "M" + p.getAttribute("points") + "Z"));
      });
      c.restore();
      return;
    }
    if (own !== false) paintBox(c, node, cs);
    // generated text: section numbers, "//", "+", all at the left edge
    var bf = getComputedStyle(node, "::before"), txt = bf.content;
    if (/^"/.test(txt) && txt !== '""') {
      var h2 = Array.prototype.indexOf.call(document.querySelectorAll(".section h2"), node) + 1, first = document.createRange();
      first.selectNodeContents(node);
      var fr = first.getClientRects()[0], nr = node.getBoundingClientRect();
      c.font = bf.fontWeight + " " + bf.fontSize + " " + bf.fontFamily; c.fillStyle = bf.color;
      if (fr) c.fillText(txt.replace(/counter\(sec\)/, '"' + h2 + '"').replace(/"\s*"/g, "").replace(/"/g, ""), nr.left, fr.top + fr.height * 0.74);
    }
    for (var n = node.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) { if (/\S/.test(n.nodeValue)) paintText(c, n, cs); }
      else if (n.nodeType === 1) paintNode(c, n);
    }
  }

  /** the part of a block that has something in it, in viewport pixels */
  function bounds(node, whole) {
    var r = node.getBoundingClientRect(), box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    if (!whole && node.tagName !== "H2" && node.tagName !== "BUTTON") {
      var g = document.createRange();
      g.selectNodeContents(node);
      var t = g.getBoundingClientRect();
      if (t.width && t.height) {
        var pre = getComputedStyle(node, "::before").content;
        box = { left: /^"[^"]/.test(pre) ? r.left : t.left, top: Math.min(t.top, r.bottom), right: t.right, bottom: Math.max(t.bottom, t.top + 8) };
      }
    }
    return { left: box.left - 7, top: box.top - 5, w: box.right - box.left + 14, h: box.bottom - box.top + 10 };
  }

  var PAD = 12;                            // spare picture round a block, for the torn outline

  /** opt.empty: only the box (a card whose contents are gone); opt.over: canvases
      to print on it; opt.whole: a card with everything in it */
  function paint(node, opt) {
    opt = opt || {};
    var b = bounds(node, opt.empty || opt.whole), th = theme(), k = Math.min(2, window.devicePixelRatio || 1);
    var x0 = b.left - PAD, y0 = b.top - PAD, w = b.w + PAD * 2, h = b.h + PAD * 2;
    k = Math.min(k, 3800 / Math.max(w, h));
    var cv = document.createElement("canvas");
    cv.width = Math.ceil(w * k); cv.height = Math.ceil(h * k);
    var c = cv.getContext("2d");
    c.scale(k, k); c.translate(-x0, -y0);
    c.fillStyle = th.bg; c.fillRect(x0, y0, w, h);
    c.fillStyle = th.grid;
    for (var x = Math.ceil(x0 / 36) * 36; x < x0 + w; x += 36) c.fillRect(x, y0, 1, h);
    for (var y = Math.ceil(y0 / 36) * 36; y < y0 + h; y += 36) c.fillRect(x0, y, w, 1);
    var card = opt.empty ? null : node.closest(".feat, .pub");
    if (card) paintBox(c, card, getComputedStyle(card));
    if (opt.empty) paintBox(c, node, getComputedStyle(node)); else paintNode(c, node);
    (opt.over || []).forEach(function (o) {
      var r = o.getBoundingClientRect();
      c.drawImage(o, r.left, r.top, r.width, r.height);
    });
    return { cv: cv, left: x0, top: y0, w: w, h: h, dark: th.dark, slab: slabOf(behind(node) || th.bg, th.dark) };
  }

  function slabOf(css, dark) {
    var m = (css.match(/[\d.]+/g) || [255, 255, 255]).map(Number), lift = dark ? 1.9 : 0.80;
    return [0, 1, 2].map(function (i) { return Math.pow(clamp((m[i] * lift + (dark ? 14 : 0)) / 255, 0, 1), 2.2); });
  }

  /* ============================= breaking ============================ */

  /** a torn version of the rectangle inside the padding */
  function outline(w, h) { return edge.tear(PAD, PAD, w - PAD, h - PAD, rand); }

  function halfplane(poly, nx, ny, c) {
    var out = [];
    for (var i = 0; i < poly.length; i++) {
      var a = poly[i], b = poly[(i + 1) % poly.length], da = a[0] * nx + a[1] * ny - c, db = b[0] * nx + b[1] * ny - c;
      if (da <= 0) out.push(a);
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) { var k = da / (da - db); out.push([mix(a[0], b[0], k), mix(a[1], b[1], k)]); }
    }
    return out;
  }

  /** Voronoi cells of the outline; the sites crowd round (hx, hy) */
  function cells(poly, w, h, hx, hy, n) {
    var s = [], reach = Math.max(w, h), i, j;
    for (i = 0; i < n; i++) {
      var x, y;
      if (i < n * 0.55) {
        var a = rand() * 6.283, r = 8 + Math.pow(rand(), 1.8) * Math.min(reach * 0.5, 230);
        x = hx + Math.cos(a) * r; y = hy + Math.sin(a) * r;
      } else { x = rand() * w; y = rand() * h; }
      s.push([clamp(x, PAD, w - PAD), clamp(y, PAD, h - PAD)]);
    }
    var out = [];
    for (i = 0; i < n; i++) {
      var p = poly;
      for (j = 0; j < n && p.length > 2; j++) {
        if (j === i) continue;
        var nx = s[j][0] - s[i][0], ny = s[j][1] - s[i][1];
        if (Math.abs(nx) + Math.abs(ny) < 0.01) continue;
        p = halfplane(p, nx, ny, (s[j][0] * s[j][0] + s[j][1] * s[j][1] - s[i][0] * s[i][0] - s[i][1] * s[i][1]) / 2);
      }
      if (p.length < 3) continue;
      var A = 0, cx = 0, cy = 0;
      for (j = 0; j < p.length; j++) {
        var q = p[(j + 1) % p.length], z = p[j][0] * q[1] - q[0] * p[j][1];
        A += z; cx += (p[j][0] + q[0]) * z; cy += (p[j][1] + q[1]) * z;
      }
      if (Math.abs(A) < 24) continue;
      out.push({ p: p, c: [cx / (3 * A), cy / (3 * A)], area: Math.abs(A) / 2 });
    }
    return out;
  }

  function extrude(list) {
    var v = [];
    function put(x, y, z, n, c, ox, oy, e, r, id) { v.push(x, y, z, n[0], n[1], n[2], c[0], c[1], ox, oy, e, r, id); }
    list.forEach(function (s, id) {
      var c = s.c, F = [0, 0, 1], K2 = [0, 0, -1];
      for (var i = 0; i < s.p.length; i++) {
        var a = s.p[i], b = s.p[(i + 1) % s.p.length];
        var ra = Math.hypot(a[0] - c[0], a[1] - c[1]) || 1, rb = Math.hypot(b[0] - c[0], b[1] - c[1]) || 1;
        var ex = b[0] - a[0], ey = b[1] - a[1], el = Math.hypot(ex, ey) || 1, n = [ey / el, -ex / el, 0];
        if (n[0] * (a[0] - c[0]) + n[1] * (a[1] - c[1]) < 0) n = [-n[0], -n[1], 0];
        // distance to this edge, not to the corner, so the bevel has one width
        var de = Math.abs(n[0] * (a[0] - c[0]) + n[1] * (a[1] - c[1]));
        put(c[0], c[1], 0, F, c, n[0], n[1], 0, de, id); put(a[0], a[1], 0, F, c, n[0], n[1], 1, de, id); put(b[0], b[1], 0, F, c, n[0], n[1], 1, de, id);
        put(c[0], c[1], -THICK, K2, c, 0, 0, 0, ra, id); put(b[0], b[1], -THICK, K2, c, 0, 0, 1, rb, id); put(a[0], a[1], -THICK, K2, c, 0, 0, 1, ra, id);
        put(a[0], a[1], 0, n, c, 0, 0, 1, THICK, id); put(a[0], a[1], -THICK, n, c, 0, 0, 0, THICK, id); put(b[0], b[1], 0, n, c, 0, 0, 1, THICK, id);
        put(b[0], b[1], 0, n, c, 0, 0, 1, THICK, id); put(a[0], a[1], -THICK, n, c, 0, 0, 0, THICK, id); put(b[0], b[1], -THICK, n, c, 0, 0, 0, THICK, id);
      }
    });
    return new Float32Array(v);
  }

  var slabs = [];                          // blocks in pieces
  function slab(pic, poly, list) {
    var g = extrude(list), vao = gl.createVertexArray(), buf = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, g, gl.STATIC_DRAW);
    layout([[0, 3], [1, 3], [2, 2], [3, 4], [4, 1]]);
    gl.bindVertexArray(null);
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, pic.cv);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    var aniso = gl.getExtension("EXT_texture_filter_anisotropic");
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
    var s = {
      vao: vao, buf: buf, tex: tex, n: g.length / 13, x: pic.left, y: pic.top, w: pic.w, h: pic.h, slab: pic.slab, dark: pic.dark,
      t: new Float32Array(MAXS * 4), q: new Float32Array(MAXS * 4), loose: 0, fade: 1, age: 0, bits: list, home: null
    };
    slabs.push(s);
    return s;
  }

  function free(s) { gl.deleteVertexArray(s.vao); gl.deleteBuffer(s.buf); gl.deleteTexture(s.tex); }

  function spin(b, dt) {                   // integrate the angular velocity into the quaternion
    var q = b.q, w = b.w, x = w[0] * dt / 2, y = w[1] * dt / 2, z = w[2] * dt / 2;
    var a = q[0], c = q[1], d = q[2], e = q[3];
    q[0] = a + x * e + y * d - z * c; q[1] = c + y * e + z * a - x * d; q[2] = d + z * e + x * c - y * a; q[3] = e - x * a - y * c - z * d;
    var l = 1 / Math.hypot(q[0], q[1], q[2], q[3]);
    q[0] *= l; q[1] *= l; q[2] *= l; q[3] *= l;
  }

  /** the torn outline of a block, in the viewport, without breaking anything */
  function rim(node, empty) {
    var b = bounds(node, empty);
    return outline(b.w + PAD * 2, b.h + PAD * 2).map(function (p) { return [p[0] + b.left - PAD, p[1] + b.top - PAD]; });
  }

  /** pic from paint(); (hx, hy) in the viewport; rough = how many blocks go at once */
  function shatter(pic, hx, hy, power, rough) {
    var poly = outline(pic.w, pic.h), lx = clamp(hx - pic.left, 0, pic.w), ly = clamp(hy - pic.top, 0, pic.h);
    var n = clamp(Math.round(pic.w * pic.h / 2300) + 7, 9, MAXS);
    if (rough > 2) n = Math.min(n, rough > 9 ? 13 : 22);
    var list = cells(poly, pic.w, pic.h, lx, ly, n), s = slab(pic, poly, list);
    list.forEach(function (b) {
      var x = pic.left + b.c[0], y = pic.top + b.c[1], dx = x - hx, dy = y - hy, d = Math.hypot(dx, dy) || 1;
      var f = 1 / (1 + d * d / (190 * 190 * power * power)), light = clamp(900 / (b.area + 300), 0.5, 1.6);
      dx /= d; dy /= d;
      b.p3 = [0, 0, 0];
      b.v = [dx * (70 + 620 * f * (0.4 + rand()) * light) + (rand() - 0.5) * 90,
        dy * (60 + 480 * f * (0.4 + rand()) * light) - 90 - 330 * f * rand() * light,
        90 + rand() * 190 + 900 * f * rand() * light];
      var tw = (1.6 + 8 * f * light) * (0.5 + rand());
      b.w = [-dy * tw + (rand() - 0.5) * 3, dx * tw + (rand() - 0.5) * 3, (rand() - 0.5) * 5 * light];
      b.q = [0, 0, 0, 1];
      b.wait = 0.02 + d / (2100 + 900 * power) + rand() * 0.03;     // the crack runs outwards
    });
    return poly.map(function (p) { return [p[0] + pic.left, p[1] + pic.top]; });
  }

  /** the pieces of a block, from all over the place back to where they belong */
  function assemble(pic, wait, done) {
    var poly = outline(pic.w, pic.h), n = clamp(Math.round(pic.w * pic.h / 3000) + 7, 8, 30);
    var s = slab(pic, poly, cells(poly, pic.w, pic.h, pic.w * rand(), pic.h * rand(), n));
    s.home = { done: done, wait: wait, t: 0 };
    s.loose = 1;
    s.bits.forEach(function (b) {
      var a = rand() * 6.283, r = 260 + rand() * 620;
      b.from = [Math.cos(a) * r + (W / 2 - pic.left - b.c[0]) * 0.55, Math.sin(a) * r * 0.7 + 160, 120 + rand() * 620];
      b.ax = [rand() - 0.5, rand() - 0.5, rand() - 0.5];
      var l = Math.hypot(b.ax[0], b.ax[1], b.ax[2]) || 1;
      b.ax = b.ax.map(function (x) { return x / l; });
      b.turn = 3 + rand() * 6; b.late = rand() * 0.42; b.time = 0.75 + rand() * 0.25;
    });
  }

  function moveSlabs(dt) {
    slabs = slabs.filter(function (s) {
      s.age += dt;
      var live = false;
      s.t.fill(0); s.q.fill(0);
      if (s.home) {
        s.home.t += dt;
        var all = true, tm = s.home.t - s.home.wait;
        s.bits.forEach(function (b, i) {
          var k = clamp((tm - b.late) / b.time, 0, 1), e = 1 - Math.pow(1 - k, 3.4), o = 1 - e;
          if (k < 1) all = false;
          var a = b.turn * o * o, sn = Math.sin(a / 2), sw = Math.sin(e * 3.14) * 90;
          s.t.set([b.from[0] * o + sw * b.ax[1], b.from[1] * o + sw * b.ax[0], b.from[2] * o, tm < b.late ? 0 : smooth(0.55, 0.95, k) * (k < 1 ? 1 : 0.9)], i * 4);
          s.q.set([b.ax[0] * sn, b.ax[1] * sn, b.ax[2] * sn, Math.cos(a / 2)], i * 4);
          if (k > 0 && k < 0.9 && rand() < dt * 9) mote(s.x + b.c[0] + b.from[0] * o, s.y + b.c[1] + b.from[1] * o, b.from[2] * o);
        });
        s.hidden = tm < 0;
        if (all) {
          if (s.home.done) { s.home.done(); s.home.done = null; s.end = s.age; }
          // the DOM block is back underneath: let the glowing seams fade over it
          var g = 1 - (s.age - s.end) / 0.45;
          s.loose = Math.max(0, g); s.fade = clamp(g * 2, 0, 1);
          for (var j = 0; j < s.bits.length; j++) s.t[j * 4 + 3] = Math.max(0, g) * 0.9;
          if (g <= 0) { free(s); return false; }
        }
        return true;
      }
      s.loose = smooth(0, 0.045, s.age);
      s.bits.forEach(function (b, i) {
        if (s.age > b.wait) {
          b.v[1] += 1950 * dt;
          var drag = Math.exp(-0.42 * dt);
          b.v[0] *= drag; b.v[2] *= Math.exp(-0.9 * dt);
          b.p3[0] += b.v[0] * dt; b.p3[1] += b.v[1] * dt; b.p3[2] += b.v[2] * dt;
          spin(b, dt);
          if (b.p3[2] > 1050) b.gone = true;
        }
        if (s.y + b.c[1] + b.p3[1] < H + 260 && !b.gone) live = true; else b.p3[1] = 9e4;
        s.t.set([b.p3[0], b.p3[1], b.p3[2], 0], i * 4);
        s.q.set(b.q, i * 4);
      });
      if (!live) free(s);
      return live;
    });
  }

  /* ============================= particles =========================== */

  var parts = [];
  function add(o) {
    if (parts.length > MAXP - 60) parts.splice(0, 40);
    o.t = 0; o.seed = rand(); o.z = o.z || 0; o.vz = o.vz || 0; o.rot = o.rot == null ? rand() * 6.28 : o.rot; o.vr = o.vr || 0;
    o.col = o.col || [0, 0, 0]; o.em = o.em || [0, 0, 0]; o.al = o.al == null ? 1 : o.al; o.g = o.g || 0; o.drag = o.drag || 0; o.grow = o.grow || 0;
    parts.push(o);
  }
  function mote(x, y, z) {
    add({ kind: 6, x: x, y: y, z: z, vx: (rand() - 0.5) * 60, vy: (rand() - 0.5) * 60, size: 3 + rand() * 5, life: 0.5 + rand() * 0.6, em: [3.2, 1.7, 0.45] });
  }

  var TINT = { blue: [0.35, 0.80, 2.2], purple: [1.15, 0.30, 2.1], gold: [2.4, 1.15, 0.22] };
  var lights = [], dip = 0, dipAt = [0, 0], white = 0;

  function shade(col, k) { return col.map(function (c) { return c * k; }); }

  /** the bang itself; o: {power, tint, dark (page theme), slab} */
  function blast(x, y, o) {
    var p = o.power, em = TINT[o.tint], i, a, v, dust = o.dark ? [0.045, 0.055, 0.07] : [0.52, 0.50, 0.47];
    lights.push({ x: x, y: y, z: 110 * p, c: em.map(function (c) { return c * 1.6 * Math.min(p, 1.15) + 0.25; }), r: 210 * p, t: 0, life: 0.42 * Math.sqrt(p) });
    dip = Math.max(dip, Math.min(0.72, (o.dark ? 0.30 : 0.42) * p)); dipAt = [x, y];
    if (clock - lastStop > 0.22) { slow = 0.055 * Math.sqrt(p); slowTo = 0.04; lastStop = clock; }
    add({ kind: 4, x: x, y: y, z: 40, vx: 0, vy: -14, size: 150 * p, life: 0.46 * Math.sqrt(p), em: em });
    add({ kind: 4, x: x, y: y, z: 60, vx: 0, vy: 0, size: 84 * p, life: 0.24, em: em.map(function (c) { return c * 1.6; }) });
    add({ kind: 5, x: x, y: y, z: 20, vx: 0, vy: 0, size: 260 * p, life: 0.5, em: em });
    for (i = 0; i < 26 * p; i++) {
      a = rand() * 6.283; v = 260 + Math.pow(rand(), 2) * 1500;
      add({ kind: 3, x: x, y: y, z: 20 + rand() * 60, vx: Math.cos(a) * v, vy: Math.sin(a) * v * 0.85 - 160, vz: rand() * 500, g: 1200, drag: 1.7, size: 1.1 + rand() * 1.5, life: 0.35 + rand() * 0.75, em: rand() < 0.35 ? em : [2.2, 0.95, 0.22] });
    }
    for (i = 0; i < 46 * p; i++) {
      a = rand() * 6.283; v = 120 + Math.pow(rand(), 1.6) * 900;
      add({ kind: 2, x: x + Math.cos(a) * rand() * 30, y: y + Math.sin(a) * rand() * 20, z: 10 + rand() * 40, vx: Math.cos(a) * v, vy: Math.sin(a) * v * 0.8 - 230, vz: rand() * 520, g: 1900, drag: 0.5, vr: (rand() - 0.5) * 26, size: 1.6 + Math.pow(rand(), 3) * 8, life: 0.8 + rand() * 0.7, col: shade(o.slab || dust, 0.55 + rand() * 0.65) });
    }
    for (i = 0; i < 9 * p; i++) {
      a = rand() * 6.283; v = 50 + rand() * 210;
      add({ kind: 0, x: x + Math.cos(a) * 26 * p, y: y + Math.sin(a) * 20 * p, z: 15 + rand() * 90, vx: Math.cos(a) * v * p, vy: Math.sin(a) * v * 0.6 * p - 40, g: -46, drag: 2.6, vr: (rand() - 0.5) * 0.9, size: (38 + rand() * 46) * p, grow: (70 + rand() * 80) * p, life: 0.95 + rand() * 1.05, al: 0.62, col: i % 3 ? [0.030, 0.028, 0.030] : dust, em: [0.9, 0.36, 0.10], cool: 5 });
    }
    // low dust, pushed out along the page
    for (i = 0; i < 7 * p; i++) {
      a = i / (7 * p) * 6.283 + rand() * 0.5;
      add({ kind: 0, x: x + Math.cos(a) * 40 * p, y: y + Math.sin(a) * 30 * p, z: 4, vx: Math.cos(a) * 420 * p, vy: Math.sin(a) * 330 * p, drag: 4.2, size: 44 * p, grow: 110 * p, life: 0.85 + rand() * 0.4, al: 0.34, col: dust, em: [0, 0, 0] });
    }
    for (i = 0; i < 9 * p; i++) add({ kind: 6, x: x + (rand() - 0.5) * 120 * p, y: y + (rand() - 0.5) * 70 * p, z: 20 + rand() * 80, vx: (rand() - 0.5) * 90, vy: -30 - rand() * 120, drag: 0.5, size: 2 + rand() * 3, life: 1 + rand() * 1.4, em: [3.4, 1.2, 0.2], wob: 1 });
  }

  function puffs(x, y, w, h, dark) {       // plaster dust along a block that just let go
    var n = clamp(Math.round(w * h / 9000), 2, 9);
    for (var i = 0; i < n; i++) {
      add({ kind: 0, x: x + rand() * w, y: y + rand() * h, z: 10 + rand() * 30, vx: (rand() - 0.5) * 80, vy: 20 + rand() * 60, g: 70, drag: 1.2, vr: (rand() - 0.5) * 0.6, size: 26 + rand() * 40, grow: 55, life: 0.8 + rand() * 0.9, al: 0.26, col: dark ? [0.05, 0.06, 0.075] : [0.60, 0.58, 0.55] });
    }
  }

  function moveParts(dt) {
    parts = parts.filter(function (p) {
      p.t += dt;
      if (p.t >= p.life) return false;
      var d = p.drag ? Math.exp(-p.drag * dt) : 1;
      p.vy += p.g * dt; p.vx *= d; p.vy *= d; p.vz *= d;
      if (p.wob) p.vx += Math.sin(clock * 7 + p.seed * 40) * 260 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.rot += p.vr * dt; p.size += p.grow * dt;
      return p.z < 1050;
    });
    lights = lights.filter(function (l) { l.t += dt; return l.t < l.life; });
  }

  /* ============================ orb and beam ========================= */

  var orbs = [], beams = [], aura = null;
  function orb(a, b, ms, tint) { orbs.push({ a: a, b: b, t: 0, life: ms / 1000, em: TINT[tint] }); }
  function beam(a, b, tint) { beams.push({ a: a, b: b, t: 0, life: 0.62, em: TINT[tint] }); }

  /* =============================== a find ============================ */

  /*  js/wreck.js says every frame where the ball is and how it is turned:
      {x, y, size (diameter on screen), z, turn, axis, glow, light (0..1),
      flare, stars, star}. After relic(null) the light takes a moment to go. */
  var found = null, foundOut = 0;
  function relic(o) {
    if (o) { found = o; foundOut = 1; } else if (found) found.gone = true;
  }

  /** a ring of light and a shower of gold */
  function gleam(x, y, p) {
    add({ kind: 5, x: x, y: y, z: 30, vx: 0, vy: 0, size: 340 * p, life: 0.75, em: TINT.gold });
    for (var i = 0; i < 46 * p; i++) {
      var a = rand() * 6.283, v = 110 + Math.pow(rand(), 1.6) * 640;
      add({ kind: 6, x: x + Math.cos(a) * 30, y: y + Math.sin(a) * 30, z: 40, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 40, vz: rand() * 220, drag: 2.3, g: -30, size: 2 + rand() * 4.5, life: 0.7 + rand() * 1.0, em: [3.4, 1.8, 0.45], wob: 1 });
      if (i % 3 === 0) add({ kind: 3, x: x, y: y, z: 40, vx: Math.cos(a) * v * 1.9, vy: Math.sin(a) * v * 1.9, drag: 2.6, g: 300, size: 1.2 + rand(), life: 0.4 + rand() * 0.5, em: [2.6, 1.3, 0.3] });
    }
  }

  /** a quad that looks `size` wide at (x, y) of the window, though it is at depth z */
  function place(pr, x, y, z, size) {
    var k = (1200 - z) / 1200;
    gl.useProgram(pr.p);
    gl.uniform2f(pr.u.uView, W, H);
    gl.uniform3f(pr.u.uAt, W / 2 + (x - W / 2) * k, H / 2 + (y - H / 2) * k, z);
    gl.uniform1f(pr.u.uR, size / 2 * k);
  }

  function drawShafts() {
    var o = found, u = P.shaft.u;
    gl.disable(gl.DEPTH_TEST);
    place(P.shaft, o.x, o.y, 0, o.size * 7 + 260);
    gl.uniform1i(u.uNoise, 1); gl.uniform1f(u.uTime, now2); gl.uniform1f(u.uK, o.light * foundOut); gl.uniform1f(u.uFlare, o.flare * foundOut);
    full();
    gl.enable(gl.DEPTH_TEST);
  }

  function drawRelic() {
    var o = found, u = P.relic.u, c = Math.cos(-o.turn), s = Math.sin(-o.turn), d = 1 - c, x = o.axis[0], y = o.axis[1], z = o.axis[2];
    if (o.gone) return;
    place(P.relic, o.x, o.y, o.z, o.size * 1.015);
    gl.uniform2fv(u.uStars, o.flat || (o.flat = new Float32Array([].concat.apply([], o.stars.concat([[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]])).slice(0, 14))));
    gl.uniform1f(u.uCount, o.stars.length); gl.uniform1f(u.uStar, o.star); gl.uniform1f(u.uGlow, o.glow);
    gl.uniformMatrix3fv(u.uTurn, false, [d * x * x + c, d * x * y + s * z, d * x * z - s * y, d * x * y - s * z, d * y * y + c, d * y * z + s * x, d * x * z + s * y, d * y * z - s * x, d * z * z + c]);
    full();
  }

  /* ============================== the storm ========================== */

  /*  The dragon is built from one primitive, a tube lofted along a path.
      The head, horns, mane, whiskers and teeth are fixed geometry in head
      units (x forward, y up, z sideways, 1 = half a neck); the body is
      rebuilt every frame along the road the head has taken. */

  function v3(a, b, k) { return [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function unit(a) { var l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

  function mesh(verts, tris) { return { v: new Float32Array(verts * 13), i: new Uint16Array(tris * 3), n: 0, m: 0 }; }

  /** rings: [{c, t, up, a (radius up), b (radius down), w (half width), u, sway}] */
  function loft(out, rings, seg, mat) {
    var V = out.v, I = out.i, first = out.n, o = first * 13;
    for (var i = 0; i < rings.length; i++) {
      var r = rings[i], t = r.t, up = r.up, sd = cross(t, up), w = Math.max(r.w, 0.001);
      for (var j = 0; j <= seg; j++) {
        var a = j / seg * 6.283185, cs = Math.cos(a), sn = Math.sin(a), ry = Math.max(cs > 0 ? r.a : r.b, 0.001);
        var p = cs / ry, q = sn / w, nx = up[0] * p + sd[0] * q, ny = up[1] * p + sd[1] * q, nz = up[2] * p + sd[2] * q;
        var l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz), py = cs * ry, pz = sn * w;
        V[o] = r.c[0] + up[0] * py + sd[0] * pz; V[o + 1] = r.c[1] + up[1] * py + sd[1] * pz; V[o + 2] = r.c[2] + up[2] * py + sd[2] * pz;
        V[o + 3] = nx * l; V[o + 4] = ny * l; V[o + 5] = nz * l; V[o + 6] = t[0]; V[o + 7] = t[1]; V[o + 8] = t[2];
        V[o + 9] = r.u; V[o + 10] = j / seg; V[o + 11] = mat; V[o + 12] = r.sway || 0;
        o += 13;
      }
    }
    for (i = 0; i + 1 < rings.length; i++) {
      for (j = 0; j < seg; j++) {
        var g = first + i * (seg + 1) + j, h = g + seg + 1;
        I[out.m] = g; I[out.m + 1] = h; I[out.m + 2] = g + 1; I[out.m + 3] = g + 1; I[out.m + 4] = h; I[out.m + 5] = h + 1;
        out.m += 6;
      }
    }
    out.n += rings.length * (seg + 1);
  }

  function spline(pts, k) {                // Catmull-Rom through the points, k in 0..1
    var n = pts.length - 1, f = clamp(k, 0, 1) * n, i = Math.min(n - 1, Math.floor(f)), t = f - i;
    var a = pts[Math.max(0, i - 1)], b = pts[i], c = pts[i + 1], d = pts[Math.min(n, i + 2)];
    return b.map(function (_, q) {
      return 0.5 * (2 * b[q] + (c[q] - a[q]) * t + (2 * a[q] - 5 * b[q] + 4 * c[q] - d[q]) * t * t + (3 * b[q] - a[q] - 3 * c[q] + d[q]) * t * t * t);
    });
  }

  /** a tapering tube through control points: horns, hair, whiskers, teeth */
  function strand(out, pts, r0, r1, mat, steps, seg, sway) {
    var rings = [];
    for (var i = 0; i <= steps; i++) {
      var k = i / steps, c = spline(pts, k), d = spline(pts, Math.min(1, k + 0.02)), e = spline(pts, Math.max(0, k - 0.02));
      var t = unit([d[0] - e[0], d[1] - e[1], d[2] - e[2]]), up = unit(cross(cross(t, Math.abs(t[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]), t));
      var r = mix(r0, r1, Math.pow(k, 0.8));
      rings.push({ c: c, t: t, up: up, a: r, b: r, w: r, u: k * (sway ? 4 : 1), sway: sway ? k * sway : mat === 7 ? k : 0 });
    }
    loft(out, rings, seg, mat);
  }

  function headMesh() {
    var o = mesh(24000, 48000);
    function skull(list, mat, tilt, at) {
      var cs = Math.cos(tilt), sn = Math.sin(tilt), rings = [];
      for (var i = 0; i <= 34; i++) {
        var s = spline(list, i / 34);
        rings.push({ c: [at[0] + s[0] * cs + s[1] * sn, at[1] - s[0] * sn + s[1] * cs, 0], t: [cs, -sn, 0], up: [sn, cs, 0], a: Math.max(s[2], 0.01), b: Math.max(s[3], 0.01), w: Math.max(s[4], 0.01), u: -s[0] * 0.9 });
      }
      loft(o, rings, 30, mat);
    }
    // x, y, radius up, radius down, half width
    skull([[-1.7, -0.05, 0.86, 0.90, 0.86], [-1.0, 0.04, 0.98, 0.80, 0.98], [-0.35, 0.14, 0.98, 0.60, 1.04], [0.15, 0.16, 0.84, 0.48, 0.92], [0.6, 0.08, 0.56, 0.36, 0.66],
      [1.1, 0.0, 0.42, 0.28, 0.54], [1.7, -0.02, 0.40, 0.26, 0.54], [2.15, 0.02, 0.46, 0.26, 0.58], [2.5, -0.03, 0.36, 0.22, 0.46], [2.72, -0.08, 0.06, 0.05, 0.10]], 0, 0, [0, 0]);
    skull([[-0.4, 0.05, 0.14, 0.42, 0.74], [0.2, 0.02, 0.14, 0.36, 0.66], [0.9, 0.0, 0.10, 0.27, 0.50], [1.6, 0.03, 0.09, 0.24, 0.46], [2.1, 0.08, 0.08, 0.22, 0.40], [2.34, 0.12, 0.02, 0.06, 0.10]], 0, 0.40, [-0.1, -0.52]);
    skull([[0.0, 0.0, 0.08, 0.12, 0.36], [0.9, 0.02, 0.10, 0.10, 0.32], [1.6, 0.10, 0.08, 0.08, 0.24], [2.0, 0.24, 0.02, 0.02, 0.06]], 4, 0.30, [0.0, -0.40]);   // tongue
    [-1, 1].forEach(function (z) {
      strand(o, [[1.0, 0.42, z * 0.40], [0.55, 0.72, z * 0.62], [0.0, 0.98, z * 0.86], [-0.75, 1.20, z * 1.12]], 0.11, 0.05, 0, 14, 10);                 // brow
      strand(o, [[-0.1, -0.42, z * 0.80], [-0.7, -0.30, z * 1.05], [-1.3, 0.05, z * 1.35], [-1.9, 0.22, z * 1.7]], 0.20, 0.02, 2, 10, 8);                // cheek frill
      strand(o, [[-0.3, 0.05, z * 0.98], [-0.9, 0.30, z * 1.35], [-1.6, 0.50, z * 1.75]], 0.20, 0.02, 2, 10, 8);
      strand(o, [[2.30, 0.26, z * 0.22], [2.42, 0.40, z * 0.32], [2.22, 0.46, z * 0.44]], 0.13, 0.05, 0, 8, 10);                                          // nostril
      // eye: a slit of light under the brow
      var e = [];
      for (var i = 0; i <= 12; i++) {
        var k = i / 12 * 2 - 1, r = Math.sqrt(Math.max(0, 1 - k * k));
        e.push({ c: [0.44 + k * 0.23, 0.50 - k * 0.06, z * (0.66 - k * 0.09)], t: unit([1, -0.25, -z * 0.35]), up: [0, 1, 0], a: 0.12 * r + 0.004, b: 0.09 * r + 0.004, w: 0.13 * r + 0.004, u: k });
      }
      loft(o, e, 12, 3);
      strand(o, [[-0.45, 1.00, z * 0.50], [-1.15, 1.62, z * 0.72], [-2.1, 1.95, z * 0.98], [-3.0, 2.60, z * 1.06]], 0.20, 0.025, 1, 22, 12);               // antlers
      strand(o, [[-1.30, 1.66, z * 0.76], [-1.62, 2.25, z * 1.10], [-1.60, 2.85, z * 1.30]], 0.12, 0.02, 1, 12, 10);
      strand(o, [[-2.05, 1.95, z * 0.97], [-2.62, 1.98, z * 1.36], [-3.10, 2.20, z * 1.62]], 0.10, 0.02, 1, 10, 10);
      strand(o, [[2.28, 0.12, z * 0.50], [2.75, 0.55, z * 1.15], [2.0, 1.25, z * 2.1], [0.2, 1.15, z * 3.0], [-2.0, 0.55, z * 3.5], [-4.4, 0.95, z * 3.7]], 0.075, 0.012, 6, 46, 7, 2.2);   // whiskers
      for (i = 0; i < 7; i++) {                                                                                                                              // teeth
        var x = 0.72 + i * 0.27, big = i === 5 ? 0.46 : i === 2 ? 0.30 : 0.19, w2 = (0.54 + (i > 4 ? 0.02 : 0)) * 0.90;
        strand(o, [[x, -0.10, z * w2], [x + 0.03, -0.10 - big * 0.6, z * w2 * 1.0], [x - 0.02, -0.12 - big, z * w2 * 0.95]], 0.065, 0.006, 5, 5, 7);
        var c = Math.cos(0.40), s = Math.sin(0.40), jx = 0.6 + i * 0.25, by = i === 5 ? 0.36 : 0.17, jw = z * mix(0.52, 0.36, i / 6);
        var a = [-0.1 + jx * c, -0.52 - jx * s + 0.05], b = [a[0] + s * by, a[1] + c * by];
        strand(o, [[a[0], a[1], jw], [(a[0] + b[0]) / 2 + 0.02, (a[1] + b[1]) / 2, jw * 1.05], [b[0], b[1], jw]], 0.055, 0.006, 5, 5, 7);
      }
    });
    for (var i = 0; i < 74; i++) {         // mane, all the way round the back of the skull
      var a = (i / 74 * 2 - 1) * 2.45 + (rand() - 0.5) * 0.12, s = Math.sin(a), c = Math.cos(a), x = -0.45 - rand() * 1.5, L = 1.5 + rand() * 1.7, r = 0.92;
      strand(o, [[x, 0.05 + c * r, s * r], [x - L * 0.35, 0.05 + c * (r + 0.55), s * (r + 0.62)], [x - L * 0.75, 0.1 + c * (r + 0.72), s * (r + 0.85)], [x - L, 0.2 + c * (r + 0.55) + 0.25, s * (r + 0.85)]], 0.15, 0.008, 2, 9, 6, 1);
    }
    for (i = 0; i < 9; i++) {              // beard
      var z = (i / 8 - 0.5) * 0.7, bx = 1.35 - Math.abs(z) * 1.2 + rand() * 0.3;
      strand(o, [[bx, -1.18, z], [bx - 0.15, -1.75, z * 1.2], [bx - 0.75, -2.2 - rand() * 0.5, z * 1.5]], 0.10, 0.008, 2, 9, 6, 0.8);
    }
    return o;
  }

  function buildStorm() {
    if (storm.head) return;
    settle(storm.sky); settle(storm.dragon);
    var h = storm.head = headMesh(), spec = [[0, 3], [1, 3], [2, 3], [3, 4]];
    storm.body = mesh(8000, 16000);
    storm.headVAO = gl.createVertexArray(); gl.bindVertexArray(storm.headVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, h.v.subarray(0, h.n * 13), gl.STATIC_DRAW); layout(spec);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, h.i.subarray(0, h.m), gl.STATIC_DRAW);
    storm.bodyVAO = gl.createVertexArray(); gl.bindVertexArray(storm.bodyVAO);
    storm.bodyBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, storm.bodyBuf); layout(spec);
    storm.bodyIdx = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, storm.bodyIdx);
    gl.bindVertexArray(null);
  }

  var wishing = null;
  // where the head goes: window fractions, depth in px. 0.72 of the way is the pose
  var ROAD = [[-0.25, 1.35, -500], [0.30, 1.05, -760], [0.98, 0.86, -900], [1.06, 0.42, -1000], [0.58, 0.14, -1050], [0.02, 0.30, -860], [-0.04, 0.72, -520],
    [0.30, 0.92, -300], [0.72, 0.78, -230], [0.84, 0.46, -200], [0.60, 0.33, -40],
    [0.30, 0.10, 0], [0.34, -0.45, -200], [0.60, -1.1, -500], [0.60, -2.4, -900]];
  var HOLD = 10 / 14;

  function wish(cb) {
    buildStorm();
    wishing = { t: 0, cb: cb, bolt: 0, seed: 0.5, next: 0.25, sky: 0, asked: false, granted: false, cleared: false };
  }

  /** seconds: storm 0.6, rise to 3.3, hold to 5.5, gone by 7.0 */
  function moveWish(dt) {
    var w = wishing;
    w.t += dt;
    w.sky = smooth(0, 0.6, w.t) * (1 - smooth(5.95, 6.6, w.t));
    w.bolt *= Math.exp(-dt * 7);
    w.next -= dt;
    if (w.next < 0 && w.t < 5.4) { w.bolt = 0.75 + rand() * 0.5; w.seed = rand(); w.next = rand() < 0.35 ? 0.09 : 0.5 + rand() * 1.1; }
    w.gone = smooth(5.55, 6.75, w.t) * 1.02;
    w.gold = 0.35 + 0.65 * smooth(1.5, 3.5, w.t) + 1.0 * smooth(5.2, 5.55, w.t) * (1 - smooth(5.7, 6.6, w.t));
    w.eyes = 0.5 + 0.5 * smooth(2.4, 3.2, w.t) + 2.5 * smooth(5.1, 5.35, w.t);
    var up = clamp((w.t - 0.35) / 3.0, 0, 1);
    w.u = HOLD * (1 - Math.pow(1 - up, 2.3)) + 0.17 * Math.pow(clamp((w.t - 5.5) / 1.5, 0, 1), 1.7);
    if (!w.asked && w.t > 3.0) { w.asked = true; w.cb.ask(); }
    if (!w.granted && w.t > 5.25) { w.granted = true; w.cb.grant(); }
    white = Math.max(white, 0.30 * smooth(5.3, 5.55, w.t) * (1 - smooth(5.55, 6.0, w.t)));
    if (!w.cleared && w.t > 6.0) { w.cleared = true; w.cb.clear(); }
    if (w.t > 7.2) wishing = null;
  }

  function drawWish(sky) {
    var w = wishing, S = storm.sky, u = S.u, D = storm.dragon, d = D.u;
    function weather(front) {
      gl.useProgram(S.p); gl.disable(gl.DEPTH_TEST);
      gl.uniform2f(u.uView, W, H); gl.uniform1f(u.uTime, clock + 20); gl.uniform1f(u.uSky, w.sky); gl.uniform1f(u.uBolt, w.bolt);
      gl.uniform1f(u.uGold, w.gold); gl.uniform1f(u.uSeed, w.seed); gl.uniform1f(u.uFront, front); gl.uniform1i(u.uNoise, 1);
      full();
    }
    if (sky) { weather(0); return; }
    if (w.gone >= 1) { weather(1); return; }

    var R = clamp(Math.min(W * 0.092, H * 0.112), 34, 116), N = 210, GAP = 0.62 * R, seg = 18;
    // sample the road once, by length, so the body never stretches
    var pts = [], len = 0, M = 320, last = null;
    for (var i = 0; i <= M; i++) {
      var q = spline(ROAD, i / M * w.u), p = [q[0] * W, q[1] * H, q[2]];
      if (last) len += Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]);
      pts.push([p, len]); last = p;
    }
    var j = M;
    function back(s) {                     // the point s px behind the head
      var at = len - s;
      if (at <= 0) { var t0 = unit([pts[1][0][0] - pts[0][0][0], pts[1][0][1] - pts[0][0][1], pts[1][0][2] - pts[0][0][2]]); j = 0; return v3(pts[0][0], t0, at); }
      while (j > 1 && pts[j - 1][1] > at) j--;
      if (j < 1) j = 1;
      var a = pts[j - 1], b = pts[j], k = clamp((at - a[1]) / Math.max(0.001, b[1] - a[1]), 0, 1);
      return [mix(a[0][0], b[0][0], k), mix(a[0][1], b[0][1], k), mix(a[0][2], b[0][2], k)];
    }
    var pose = smooth(2.3, 3.4, w.t) * (1 - smooth(5.45, 5.95, w.t)), br = clock * 1.3;
    var tip = back(0), nb = back(R * 1.4), F = unit([tip[0] - nb[0], tip[1] - nb[1], tip[2] - nb[2]]);
    var look = unit([-0.62 + Math.sin(br * 0.6) * 0.10, 0.26 + Math.sin(br) * 0.05, 0.74]);
    F = unit([mix(F[0], look[0], pose), mix(F[1], look[1], pose), mix(F[2], look[2], pose)]);
    tip = v3(tip, [Math.sin(br * 0.7) * 12, Math.sin(br) * 12, 0], pose);
    var up0 = [0, -1, 0], side = unit(cross(F, up0)), U = cross(side, F);

    var rings = [], C = [];
    for (i = 0; i < N; i++) {
      var s = i * GAP * 0.5 + R * 1.3, c = back(s), wave = Math.sin(clock * 2.1 - i * 0.11) * R * 0.34 * smooth(0, 30, i);
      var straight = v3(tip, F, -s), b2 = smooth(26, 0, i) * mix(0.75, 1, pose);
      c = [mix(c[0], straight[0], b2), mix(c[1], straight[1], b2) + wave, mix(c[2], straight[2], b2)];
      C.push(c);
    }
    for (i = 0; i < N; i++) {
      var A = C[Math.max(0, i - 1)], B = C[Math.min(N - 1, i + 1)], t = unit([B[0] - A[0], B[1] - A[1], B[2] - A[2]]), k = i / (N - 1);
      var y = Math.abs(t[1]) > 0.96 ? unit([0.3, -1, 0.3]) : up0, sd = unit(cross(t, y)), uu = cross(sd, t);
      if (rings.length) {                  // no sudden roll where the body goes vertical
        var pu = rings[rings.length - 1].up;
        uu = unit([mix(pu[0], uu[0], 0.18), mix(pu[1], uu[1], 0.18), mix(pu[2], uu[2], 0.18)]);
        uu = unit(cross(cross(t, uu), t));
      } else uu = U;
      var r = R * (k < 0.12 ? mix(0.88, 1.06, k / 0.12) : 1.06 * Math.pow(1 - (k - 0.12) / 0.885, 0.62));
      rings.push({ c: C[i], t: t, up: uu, a: r, b: r * 0.98, w: r * 0.94, u: i * 0.31 });
    }
    var body = storm.body;
    body.n = body.m = 0;
    loft(body, rings, seg, 0);
    for (i = 6; i < N - 6; i += 4) {       // the crest
      var g = rings[i], rr = g.a, e = g.t, m = g.up;
      strand(body, [v3(g.c, m, rr * 0.86), v3(v3(g.c, m, rr * 1.35), e, rr * 0.35), v3(v3(g.c, m, rr * (1.62 + 0.12 * Math.sin(i))), e, rr * 0.95)], rr * 0.24, rr * 0.01, 7, 5, 6);
    }
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(D.p);
    gl.uniform2f(d.uView, W, H); gl.uniform1f(d.uTime, clock); gl.uniform1f(d.uBolt, w.bolt); gl.uniform1f(d.uGold, w.gold);
    gl.uniform1f(d.uGone, w.gone); gl.uniform1f(d.uEyes, w.eyes); gl.uniform1f(d.uUnit, R); gl.uniform1i(d.uNoise, 1);
    setLights(d);
    gl.uniform1f(d.uBody, 1);
    gl.bindVertexArray(storm.bodyVAO); gl.bindBuffer(gl.ARRAY_BUFFER, storm.bodyBuf); gl.bufferData(gl.ARRAY_BUFFER, body.v.subarray(0, body.n * 13), gl.STREAM_DRAW);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, body.i.subarray(0, body.m), gl.STREAM_DRAW);
    gl.drawElements(gl.TRIANGLES, body.m, gl.UNSIGNED_SHORT, 0);
    gl.uniform1f(d.uBody, 0); gl.uniform3f(d.uAt, tip[0], tip[1], tip[2]);
    gl.uniformMatrix3fv(d.uM, false, [F[0] * R, F[1] * R, F[2] * R, U[0] * R, U[1] * R, U[2] * R, side[0] * R, side[1] * R, side[2] * R]);
    gl.bindVertexArray(storm.headVAO); gl.drawElements(gl.TRIANGLES, storm.head.m, gl.UNSIGNED_SHORT, 0);
    if (w.gone > 0.02 && w.gone < 0.95) {  // the edge of the dissolve comes off as embers
      for (i = 0; i < 26; i++) {
        var z = C[Math.floor(Math.pow(rand(), 1.4) * N * 0.8)];
        add({ kind: 6, x: z[0] + (rand() - 0.5) * R * 2, y: z[1] + (rand() - 0.5) * R * 2, z: z[2], vx: (rand() - 0.5) * 160, vy: -60 - rand() * 260, drag: 0.6, size: 3 + rand() * 6, life: 0.7 + rand() * 1.0, em: [3.6, 1.9, 0.5], wob: 1 });
      }
    }
    weather(1);
  }

  /* ============================== drawing ============================ */

  function setLights(u) {
    var p = new Float32Array(16), c = new Float32Array(12);
    var all = lights.concat(orbs.map(function (o) {
      var k = o.t / o.life;
      return { x: mix(o.a.x, o.b.x, k), y: mix(o.a.y, o.b.y, k), z: 60, c: o.em.map(function (e) { return e * 1.6; }), r: 130, t: 0, life: 1 };
    }));
    if (found) all.push({ x: found.x, y: found.y, z: 130, c: shade([4.2, 2.1, 0.5], found.light * foundOut), r: 330, t: 0, life: 1 });
    all.slice(-4).forEach(function (l, i) {
      var f = Math.pow(1 - l.t / l.life, 1.6);
      p.set([l.x, l.y, l.z, l.r], i * 4); c.set([l.c[0] * f, l.c[1] * f, l.c[2] * f], i * 3);
    });
    gl.uniform4fv(u.uLP, p); gl.uniform3fv(u.uLC, c);
  }

  function drawSlabs(pr, shadow) {
    var u = pr.u;
    gl.useProgram(pr.p);
    gl.uniform2f(u.uView, W, H); gl.uniform1f(u.uShadow, shadow ? 1 : 0); gl.uniform1f(u.uThick, THICK);
    if (!shadow) { gl.uniform1i(u.uTex, 0); gl.uniform1i(u.uNoise, 1); setLights(u); }
    slabs.forEach(function (s) {
      if (s.hidden || (shadow && s.end)) return;
      gl.uniform2f(u.uOrigin, s.x, s.y); gl.uniform2f(u.uSize, s.w, s.h);
      gl.uniform4fv(u.uT, s.t); gl.uniform4fv(u.uQ, s.q);
      if (!shadow) { bind(0, s.tex); gl.uniform3fv(u.uSlab, s.slab); gl.uniform1f(u.uLoose, s.loose); gl.uniform1f(u.uFade, s.fade); }
      gl.bindVertexArray(s.vao);
      gl.drawArrays(gl.TRIANGLES, 0, s.n);
    });
  }

  var ORDER = { 7: 0, 0: 1, 2: 2, 5: 3, 4: 4, 3: 5, 6: 6 };
  function drawParts() {
    var list = parts.slice();
    if (aura) list.push({ kind: 7, x: aura.x, y: aura.y, z: 2, vx: 0, vy: 0, size: aura.size, rot: 0, t: 0, life: 1, seed: 0.3, al: aura.level, col: [0, 0, 0], em: [0, 0, 0] });
    orbs.forEach(function (o) {
      var k = o.t / o.life, x = mix(o.a.x, o.b.x, k), y = mix(o.a.y, o.b.y, k);
      list.push({ kind: 4, x: x, y: y, z: 30, vx: 0, vy: 0, size: 40, rot: clock * 9, t: 0.12, life: 1, seed: 0.7, al: 1, col: [0, 0, 0], em: o.em },
        { kind: 6, x: x, y: y, z: 31, vx: 0, vy: 0, size: 30, rot: 0, t: 0, life: 1, seed: 0, al: 1, col: [0, 0, 0], em: [6, 7, 9] });
    });
    if (!list.length) return;
    list.sort(function (a, b) { return ORDER[a.kind] - ORDER[b.kind]; });
    var n = Math.min(list.length, MAXP);
    for (var i = 0; i < n; i++) {
      var p = list[i], k = p.t / p.life, o = i * FL, em = p.em, cool = p.cool ? Math.exp(-p.t * p.cool) : 1, al = p.al;
      if (p.kind === 0) al *= smooth(0, 0.08, p.t) * (1 - smooth(0.55, 1, k));
      if (p.kind === 2) al *= 1 - smooth(0.8, 1, k);
      if (p.kind === 6 && p.life !== 1) al *= smooth(0, 0.1, k) * (1 - k);
      inst[o] = p.x; inst[o + 1] = p.y; inst[o + 2] = p.z;
      inst[o + 3] = p.vx * 0.017; inst[o + 4] = p.vy * 0.017; inst[o + 5] = p.size; inst[o + 6] = p.rot;
      inst[o + 7] = k; inst[o + 8] = p.seed; inst[o + 9] = p.kind; inst[o + 10] = al;
      inst[o + 11] = p.col[0]; inst[o + 12] = p.col[1]; inst[o + 13] = p.col[2];
      inst[o + 14] = em[0] * cool; inst[o + 15] = em[1] * cool; inst[o + 16] = em[2] * cool;
    }
    gl.useProgram(P.part.p);
    gl.uniform2f(P.part.u.uView, W, H); gl.uniform1f(P.part.u.uTime, clock); gl.uniform1i(P.part.u.uNoise, 1);
    gl.bindVertexArray(partVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, partBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, inst, 0, n * FL);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
  }

  function blur(a, b, spread) {
    gl.useProgram(P.blur.p);
    gl.uniform1i(P.blur.u.uTex, 0);
    [[a, b, spread / a.w, 0], [b, a, 0, spread / a.h]].forEach(function (s) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, s[1].f); gl.viewport(0, 0, s[1].w, s[1].h);
      bind(0, s[0].t); gl.uniform2f(P.blur.u.uStep, s[2], s[3]); full();
    });
  }

  function render() {
    size();
    bind(1, noiseTex);
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    var solid = slabs.some(function (s) { return !s.hidden && !s.end; });
    if (solid) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.s1.f); gl.viewport(0, 0, T.s1.w, T.s1.h);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND); gl.blendEquation(gl.MAX); gl.blendFunc(gl.ONE, gl.ONE);
      drawSlabs(P.shadow, true);
      gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND);
      blur(T.s1, T.s2, 1.1); blur(T.s1, T.s2, 1.8);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, T.ms); gl.viewport(0, 0, T.w, T.h);
    gl.depthMask(true); gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (solid || dip > 0.005 || found) {
      var u = P.under.u;
      gl.useProgram(P.under.p); bind(0, T.s1.t);
      gl.uniform1i(u.uShadowTex, 0); gl.uniform1f(u.uShade, solid ? 0.40 : 0); gl.uniform1f(u.uDip, dip); gl.uniform1f(u.uEven, found ? 0.62 * found.light * foundOut : 0);
      gl.uniform2f(u.uHit, dipAt[0], dipAt[1]); gl.uniform2f(u.uView, W, H);
      full();
    }
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    if (slabs.length) drawSlabs(P.shard, false);
    if (wishing) { drawWish(true); drawWish(false); }
    gl.enable(gl.DEPTH_TEST); gl.depthMask(false);
    if (found) drawShafts();
    beams.forEach(function (b) {
      var q = P.beam.u;
      gl.useProgram(P.beam.p); gl.disable(gl.DEPTH_TEST);
      gl.uniform2f(q.uView, W, H); gl.uniform2f(q.uA, b.a.x, b.a.y); gl.uniform2f(q.uB, b.b.x, b.b.y); gl.uniform1f(q.uWide, 48);
      gl.uniform1f(q.uTime, clock); gl.uniform1f(q.uK, b.t / b.life); gl.uniform3fv(q.uTint, b.em); gl.uniform1i(q.uNoise, 1);
      full();
      gl.enable(gl.DEPTH_TEST);
    });
    drawParts();
    if (found) drawRelic();
    gl.depthMask(true); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, T.ms); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, T.hdr.f);
    gl.blitFramebuffer(0, 0, T.w, T.h, 0, 0, T.w, T.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.useProgram(P.bright.p); gl.uniform1i(P.bright.u.uTex, 0);
    var src = T.hdr;
    T.b.forEach(function (b, i) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, b.f); gl.viewport(0, 0, b.w, b.h); bind(0, src.t);
      if (i) { gl.useProgram(P.blur.p); gl.uniform1i(P.blur.u.uTex, 0); gl.uniform2f(P.blur.u.uStep, 0.7 / src.w, 0.7 / src.h); }
      full();
      blur(b, T.c[i], 1); blur(b, T.c[i], 1.6);
      src = b;
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, T.w, T.h);
    gl.useProgram(P.last.p);
    [T.hdr.t, noiseTex, T.b[0].t, T.b[1].t, T.b[2].t].forEach(function (t, i) { bind(i, t); });
    var f = P.last.u;
    gl.uniform1i(f.uTex, 0); gl.uniform1i(f.uNoise, 1); gl.uniform1i(f.uB1, 2); gl.uniform1i(f.uB2, 3); gl.uniform1i(f.uB3, 4);
    gl.uniform1f(f.uWhite, white);
    full();
  }

  var idle = false;
  function busy() { return !!(slabs.length || parts.length || lights.length || orbs.length || beams.length || wishing || found || aura || dip > 0.005 || white > 0.005); }

  function tick(real) {
    // hit-stop: a beat of near stillness on impact, then back to speed
    var rate = 1;
    if (slow > 0) { slow -= real; rate = slowTo; }
    var dt = real * rate;
    clock += dt; now2 += real;
    // a machine that cannot keep up gets a coarser picture instead of a slow one
    lag = mix(lag, real, 0.06);
    if (lag > 0.026 && quality > 0.45 && clock - dropped > 0.5) { quality = lag > 0.04 ? 0.42 : quality * 0.75; dropped = clock; lag = 0.016; }
    else if (lag > 0.042 && quality <= 0.45 && clock - dropped > 0.8) crawl = true;
    moveSlabs(dt); moveParts(dt);
    orbs = orbs.filter(function (o) {
      o.t += real;
      var k = o.t / o.life, x = mix(o.a.x, o.b.x, k), y = mix(o.a.y, o.b.y, k);
      // a trail with no gaps, however few frames the flight gets
      var px = o.x == null ? o.a.x : o.x, py = o.y == null ? o.a.y : o.y, n = Math.ceil(Math.hypot(x - px, y - py) / 9);
      for (var i = 0; i < n; i++) add({ kind: 6, x: mix(px, x, i / n) + (rand() - 0.5) * 7, y: mix(py, y, i / n) + (rand() - 0.5) * 7, z: 25, vx: (rand() - 0.5) * 50, vy: (rand() - 0.5) * 50, size: 4 + rand() * 8, life: 0.16 + rand() * 0.14, em: o.em });
      o.x = x; o.y = y;
      return o.t < o.life;
    });
    beams = beams.filter(function (b) { b.t += real; return b.t < b.life; });
    dip *= Math.exp(-real * 6.5); white *= Math.exp(-real * 5);
    if (wishing) moveWish(real);
    if (found && found.gone && (foundOut -= real / 0.32) <= 0) found = null;
    var b = busy();
    if (b || !idle) render();              // one last frame to clear the canvas
    idle = !b;
    return b;
  }

  /** the page scrolled by dy: everything that belongs to it goes along */
  function scrolled(dy) {
    slabs.forEach(function (s) { s.y -= dy; });
    parts.concat(lights).forEach(function (p) { p.y -= dy; });
    beams.concat(orbs).forEach(function (b) { b.a = { x: b.a.x, y: b.a.y - dy }; b.b = { x: b.b.x, y: b.b.y - dy }; });
    dipAt[1] -= dy;
  }

  /* ========================= what is left behind ===================== */

  var sootCv = null;
  function soot() {
    if (sootCv) return sootCv;
    sootCv = document.createElement("canvas");
    var n = sootCv.width = sootCv.height = 256, c = sootCv.getContext("2d"), im = c.createImageData(n, n);
    for (var y = 0; y < n; y++) {
      for (var x = 0; x < n; x++) {
        var dx = (x - 128) / 128, dy = (y - 128) / 128, r = Math.hypot(dx, dy), a = Math.atan2(dy, dx), i = (y * n + x) * 4;
        // streaks thrown outwards, broken up by grain
        var ray = noisePixels[((Math.floor((a / 6.2832 + 0.5) * 255) & 255) + (Math.floor(r * 26) & 255) * 256) * 4] / 255;
        var gr = noisePixels[i + 1] / 255, k = clamp(1.12 - r - (1 - ray) * 0.62 + (gr - 0.5) * 0.5, 0, 1);
        im.data[i] = 22; im.data[i + 1] = 15; im.data[i + 2] = 11;
        im.data[i + 3] = 255 * Math.pow(k, 1.5) * 0.92 * (0.62 + 0.38 * noisePixels[i + 2] / 255);
      }
    }
    c.putImageData(im, 0, 0);
    return sootCv;
  }

  /** poly in viewport px. Returns a canvas (and one of embers) placed by the caller */
  function hole(node, poly, hx, hy, burn) {
    var th = theme(), M = 64, k = Math.min(2, window.devicePixelRatio || 1), x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    poly.forEach(function (p) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); });
    x0 -= M; y0 -= M; x1 += M; y1 += M;
    k = Math.min(k, 3600 / Math.max(x1 - x0, y1 - y0));
    function sheet() {
      var cv = document.createElement("canvas");
      cv.width = Math.ceil((x1 - x0) * k); cv.height = Math.ceil((y1 - y0) * k);
      cv.style.width = (x1 - x0) + "px"; cv.style.height = (y1 - y0) + "px";
      var c = cv.getContext("2d");
      c.scale(k, k); c.translate(-x0, -y0);
      return c;
    }
    var c = sheet();
    if (burn) {
      var sz = 250 * burn;
      c.save(); c.translate(hx, hy); c.rotate(rand() * 6.28); c.globalAlpha = th.dark ? 0.75 : 0.6;
      c.drawImage(soot(), -sz / 2, -sz / 2, sz, sz); c.restore();
      // cracks that ran on past the edge
      var near = poly.slice().sort(function (a, b) { return Math.hypot(a[0] - hx, a[1] - hy) - Math.hypot(b[0] - hx, b[1] - hy); }).slice(0, 22);
      for (var i = 0; i < 8; i++) {
        var p = near[Math.floor(rand() * near.length)], a = Math.atan2(p[1] - hy, p[0] - hx) + (rand() - 0.5) * 0.7, x = p[0], y = p[1], n = 3 + Math.floor(rand() * 4), path = [[x, y]];
        for (var j = 0; j < n; j++) { a += (rand() - 0.5) * 0.95; x += Math.cos(a) * (7 + rand() * 9); y += Math.sin(a) * (7 + rand() * 9); path.push([x, y]); }
        edge.crack(c, path, th.dark);
      }
    }
    edge.cut(c, node, poly, th.dark, 1, rand);

    var e = null;
    if (burn) {
      e = sheet();
      e.lineCap = "round"; e.lineJoin = "round";
      for (i = 0; i < poly.length; i++) {
        var A = poly[i], B = poly[(i + 1) % poly.length], d = Math.hypot((A[0] + B[0]) / 2 - hx, (A[1] + B[1]) / 2 - hy), g = clamp(1.15 - d / (150 * burn), 0, 1) * (0.45 + rand() * 0.55);
        if (g < 0.06) continue;
        [[7, "rgba(255,70,10," + g * 0.30 + ")"], [2.6, "rgba(255,120,24," + g * 0.85 + ")"], [1.1, "rgba(255,226,150," + g + ")"]].forEach(function (s) {
          e.lineWidth = s[0]; e.strokeStyle = s[1]; e.beginPath(); e.moveTo(A[0], A[1]); e.lineTo(B[0], B[1]); e.stroke();
        });
      }
    }
    return { cv: c.canvas, embers: e && e.canvas, left: x0, top: y0 };
  }

  /** a burn on its own, where a shot hit nothing but the page */
  function scar(x, y, size) {
    var cv = document.createElement("canvas"), k = Math.min(2, window.devicePixelRatio || 1), c = cv.getContext("2d");
    cv.width = cv.height = Math.ceil(size * k); cv.style.width = cv.style.height = size + "px";
    c.scale(k, k); c.translate(size / 2, size / 2); c.rotate(rand() * 6.28); c.globalAlpha = theme().dark ? 0.75 : 0.6;
    c.drawImage(soot(), -size / 2, -size / 2, size, size);
    return { cv: cv, embers: null, left: x - size / 2, top: y - size / 2 };
  }

  size();
  // the driver builds a shader when it is first drawn with, and takes a tenth of
  // a second over it. Better now, while somebody waits for the game, than in a find
  found = { x: -999, y: -999, z: 0, size: 9, turn: 0, axis: [0, 1, 0], glow: 0, light: 0, flare: 0, stars: [[0, 0]], star: 0.3 };
  beams.push({ a: { x: -99, y: -99 }, b: { x: -98, y: -99 }, t: 0, life: 1, em: TINT.blue });
  render();
  found = null; beams = [];
  render();
  return {
    crawls: function () { return crawl; },
    theme: theme, rim: rim, scar: scar, paint: paint, shatter: shatter, assemble: assemble, hole: hole, blast: blast, puffs: puffs, orb: orb, beam: beam,
    wish: wish, warm: buildStorm, tick: tick, busy: busy, scrolled: scrolled, mote: mote, relic: relic, gleam: gleam,
    aura: function (a) { aura = a; },
    slowmo: function (s, rate) { slow = s; slowTo = rate; lastStop = clock; },
    skip: function () { wishing = null; white = 0; },
    clear: function () { slabs.forEach(free); slabs = []; parts = []; lights = []; orbs = []; beams = []; aura = wishing = found = null; dip = white = 0; tick(0); }
  };
};
