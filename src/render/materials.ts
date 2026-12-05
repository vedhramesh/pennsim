// All the custom shaders. Lighting is per-vertex (Gouraud) like PS2-era games; fog per-fragment.
// Colors are authored in display (gamma) space and the math stays there on purpose.
import * as THREE from 'three';
import { makeGroundTextures, makeLeafTexture, makeRadialTexture, makeWallTextures } from './textures';

export interface SharedUniforms {
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyAmb: { value: THREE.Color };
  uGroundAmb: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uFogNear: { value: number };
  uFogFar: { value: number };
  uNight: { value: number };
  uTime: { value: number };
  uZenith: { value: THREE.Color };
  uHorizon: { value: THREE.Color };
  uShadowMap: { value: THREE.Texture | null };
  uShadowMat: { value: THREE.Matrix4 };
  uShadowOn: { value: number };
  uShadowTexel: { value: number };
  uShadowBias: { value: number };
  uAO: { value: THREE.Texture | null };
  uAOBox: { value: THREE.Vector4 };
  uAOOn: { value: number };
  uHaze: { value: number };
  /** rain falling now (0..1), how wet everything is, how full the puddles are (src/world/Weather.ts) */
  uRain: { value: number };
  uWet: { value: number };
  uPuddle: { value: number };
  /** the puddle map (low spots on paving, build time) and its box (x0, z0, w, h) */
  uPud: { value: THREE.Texture | null };
  uPudBox: { value: THREE.Vector4 };
  uPudOn: { value: number };
}

export const U: SharedUniforms = {
  uSunDir: { value: new THREE.Vector3(0.5, 0.3, -0.2).normalize() },
  uSunColor: { value: new THREE.Color(1.3, 0.95, 0.65) },
  uSkyAmb: { value: new THREE.Color(0.55, 0.55, 0.62) },
  uGroundAmb: { value: new THREE.Color(0.3, 0.24, 0.18) },
  uFogColor: { value: new THREE.Color(0.95, 0.72, 0.52) },
  uFogNear: { value: 140 },
  uFogFar: { value: 760 },
  uNight: { value: 0 },
  uTime: { value: 0 },
  uZenith: { value: new THREE.Color(0.32, 0.48, 0.75) },
  uHorizon: { value: new THREE.Color(1.0, 0.78, 0.55) },
  uShadowMap: { value: null },
  uShadowMat: { value: new THREE.Matrix4() },
  uShadowOn: { value: 0 },
  uShadowTexel: { value: 1 / 1024 },
  uShadowBias: { value: 0.0004 },
  uAO: { value: null },
  uAOBox: { value: new THREE.Vector4(0, 0, 1, 1) },
  uAOOn: { value: 0 },
  uHaze: { value: 0 },
  uRain: { value: 0 },
  uWet: { value: 0 },
  uPuddle: { value: 0 },
  uPud: { value: null },
  uPudBox: { value: new THREE.Vector4(0, 0, 1, 1) },
  uPudOn: { value: 0 },
};

export const COMMON = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyAmb;
uniform vec3 uGroundAmb;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
uniform float uNight;
uniform float uTime;
uniform float uHaze;
uniform float uRain;
uniform float uWet;
uniform float uPuddle;
vec3 sunAt(vec3 n) {
  return uSunColor * max(dot(n, uSunDir), 0.0);
}
vec3 lightAt(vec3 n, float ao) {
  float ndl = max(dot(n, uSunDir), 0.0);
  vec3 amb = mix(uGroundAmb, uSkyAmb, n.y * 0.5 + 0.5);
  return (amb + uSunColor * ndl) * ao;
}
float fogAt(vec3 wp) {
  float d = distance(wp, cameraPosition);
  // a little aerial haze well inside the fog distance, so far walls go soft and warm before they vanish
  return max(smoothstep(uFogNear, uFogFar, d), uHaze * 0.38 * smoothstep(40.0, uFogNear * 1.2, d));
}
vec3 fogTint(vec3 wp) {
  vec3 v = normalize(wp - cameraPosition);
  float toward = pow(max(dot(v, normalize(vec3(uSunDir.x, 0.0, uSunDir.z))), 0.0), 3.0);
  return uFogColor + uSunColor * toward * 0.22 * uHaze * (1.0 - uNight);
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
`;

/** Fragment-only: sun shadow (4-tap PCF on the sun's depth map, faded at its edges) and the baked
 *  contact-shadow map round building feet. */
export const SHADOW = /* glsl */ `
uniform highp sampler2D uShadowMap;
uniform mat4 uShadowMat;
uniform float uShadowOn;
uniform float uShadowTexel;
uniform float uShadowBias;
uniform highp sampler2D uAO;
uniform vec4 uAOBox;
uniform float uAOOn;
float shadowRaw(vec3 wp, vec3 fn, float ndl) {
  vec4 sc = uShadowMat * vec4(wp + fn * (0.04 + 0.12 * (1.0 - ndl)), 1.0);
  vec3 p = sc.xyz * 0.5 + 0.5;
  if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0 || p.z >= 1.0) return 1.0;
  float z = p.z - uShadowBias;
  vec2 t = p.xy / uShadowTexel - 0.5;
  vec2 f = fract(t);
  vec2 b = (floor(t) + 0.5) * uShadowTexel;
  float s00 = step(z, texture2D(uShadowMap, b).r);
  float s10 = step(z, texture2D(uShadowMap, b + vec2(uShadowTexel, 0.0)).r);
  float s01 = step(z, texture2D(uShadowMap, b + vec2(0.0, uShadowTexel)).r);
  float s11 = step(z, texture2D(uShadowMap, b + vec2(uShadowTexel)).r);
  float s = mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
  vec2 e = smoothstep(0.0, 0.1, p.xy) * smoothstep(0.0, 0.1, 1.0 - p.xy);
  return mix(1.0, s, e.x * e.y);
}
float shadowAt(vec3 wp) {
  if (uShadowOn < 0.5) return 1.0;
  vec3 fn = normalize(cross(dFdx(wp), dFdy(wp)));
  if (dot(fn, cameraPosition - wp) < 0.0) fn = -fn;
  float ndl = dot(fn, uSunDir);
  if (ndl <= 0.0) return 1.0;  // facing away: already unlit, nothing to darken
  return shadowRaw(wp, fn, ndl);
}
/** leaf cards: no facing test, nudged toward the sun */
float shadowLeaf(vec3 wp) {
  if (uShadowOn < 0.5) return 1.0;
  return shadowRaw(wp, uSunDir, 0.6);
}
/** Light with the sun part shadowed. */
vec3 shade(vec3 L, vec3 S, vec3 wp) {
  return L - S * (1.0 - shadowAt(wp));
}
float aoAt(vec3 wp) {
  if (uAOOn < 0.5) return 1.0;
  vec2 uv = (wp.xz - uAOBox.xy) / uAOBox.zw;
  if (uv.x <= 0.0 || uv.y <= 0.0 || uv.x >= 1.0 || uv.y >= 1.0) return 1.0;
  return texture2D(uAO, uv).r;
}
`;

/**
 * Fragment-only: rain on the ground (Weather.ts). Wet paving goes darker and picks up the sky at low
 * angles; puddles (the build's map of low spots, filling as the rain goes on, ragged at the edges)
 * are near-mirrors of the sky with rain rings on them.
 */
export const WET = /* glsl */ `
uniform sampler2D uPud;
uniform vec4 uPudBox;
uniform float uPudOn;
uniform vec3 uZenith;
uniform vec3 uHorizon;
float wetNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
}
/** how much standing water is here, 0..1 (the caller only asks on paving) */
float puddleAt(vec2 xz) {
  if (uPuddle < 0.01 || uPudOn < 0.5) return 0.0;
  vec2 uv = (xz - uPudBox.xy) / uPudBox.zw;
  if (uv.x <= 0.0 || uv.y <= 0.0 || uv.x >= 1.0 || uv.y >= 1.0) return 0.0;
  float m = texture2D(uPud, uv).r;
  if (m < 0.02) return 0.0;
  float n = wetNoise(xz * 0.8) * 0.65 + wetNoise(xz * 2.9 + 5.0) * 0.35;
  // the deepest spots fill first, then the water spreads out as the level rises
  float lvl = m + (n - 0.5) * 0.5;
  float th = 1.05 - 0.75 * uPuddle;
  return smoothstep(th, th + 0.05, lvl);
}
vec3 wetSky(vec3 r) {
  vec3 hor = mix(uHorizon, uFogColor, 0.5);
  if (r.y < 0.0) return hor * 0.6;
  return mix(hor, uZenith, pow(clamp(r.y, 0.0, 1.0), 0.55));
}
/** rain landing on standing water: expanding rings (two layers of cells), as a tilt of the surface */
vec2 rainRings(vec2 p) {
  vec2 acc = vec2(0.0);
  for (int k = 0; k < 2; k++) {
    vec2 q = p * (k == 0 ? 2.2 : 3.4) + float(k) * 7.31;
    vec2 c = floor(q);
    vec2 f = fract(q);
    float h = hash12(c + float(k) * 13.0);
    vec2 ctr = vec2(0.3) + 0.4 * vec2(h, hash12(c + 3.1));
    float ph = fract(uTime * (0.8 + 0.6 * h) + h * 7.0);
    vec2 d = f - ctr;
    float r = length(d);
    float w = exp(-pow((r - ph * 0.32) * 40.0, 2.0)) * (1.0 - ph);
    acc += d / max(r, 1e-3) * w;
  }
  return acc * 0.16 * uRain;
}
// (uAO, uAOBox, uAOOn come from SHADOW, which goes in before this)
/**
 * What a puddle shows: the sky, unless the reflected ray runs into a building first. There's no
 * reflection pass; the contact-shadow map says where buildings stand (~0.6 inside them), and they're
 * taken as ~14 m tall, so the walls nearby show up dark in the water and the sky over them bright.
 */
vec3 puddleSky(vec3 wp, vec3 r) {
  vec3 sky = wetSky(r);
  if (uAOOn < 0.5 || r.y <= 0.0) return sky;
  vec2 hz = normalize(r.xz + vec2(1e-5));
  float rise = r.y / max(length(r.xz), 1e-3);
  float s = 1.5;
  for (int k = 0; k < 9; k++) {
    float y = s * rise;
    if (y > 16.0) break;
    vec2 uv = (wp.xz + hz * s - uAOBox.xy) / uAOBox.zw;
    if (uv.x > 0.0 && uv.y > 0.0 && uv.x < 1.0 && uv.y < 1.0 && texture2D(uAO, uv).r < 0.63) {
      // a wall in the overcast: dim, a little warm, softening into the haze with distance; after
      // dark, its lit windows (rows ~3.4 m apart, about half of them on)
      vec3 wall = mix(uGroundAmb, uSkyAmb, 0.55) * vec3(0.5, 0.46, 0.43);
      if (uNight > 0.05) {
        vec2 hp = wp.xz + hz * s;
        vec2 wc = vec2(dot(hp, vec2(-hz.y, hz.x)) / 2.2, y / 3.4);
        vec2 wf = fract(wc);
        float lit = step(0.5, hash12(floor(wc) + 17.0)) * step(0.25, wf.x) * step(wf.x, 0.75) * step(0.3, wf.y) * step(wf.y, 0.8);
        wall = mix(wall, vec3(1.0, 0.78, 0.45) * 0.9, lit * uNight);
      }
      return mix(wall, sky, smoothstep(10.0, 40.0, s) * 0.6);
    }
    s *= 1.45;
  }
  return sky;
}
/** before lighting: wet ground is darker (paved 0..1: how much it shows it) */
vec3 wetAlbedo(vec3 col, float paved, float pud) {
  return col * mix(1.0, mix(0.6, 0.42, pud), uWet * paved);
}
/** after lighting: a film of water reflects the sky at low angles; a puddle is nearly a mirror */
vec3 wetShine(vec3 c, vec3 wp, float paved, float pud) {
  if (uWet < 0.01 || paved < 0.01) return c;
  vec3 v = normalize(cameraPosition - wp);
  vec3 n = vec3(0.0, 1.0, 0.0);
  float px = length(fwidth(wp.xz));
  if (pud > 0.01 && uRain > 0.01 && px < 0.1) {
    vec2 tl = rainRings(wp.xz) * (1.0 - smoothstep(0.03, 0.1, px));
    n = normalize(vec3(tl.x, 1.0, tl.y));
  }
  vec3 r = reflect(-v, n);
  float cv = max(dot(n, v), 0.0);
  float fres = pow(1.0 - cv, 4.0);
  vec3 sky = wetSky(r);
  // the film: patchy, strongest looking along the ground
  float film = uWet * paved * (0.12 + 0.6 * fres) * (0.75 + 0.5 * wetNoise(wp.xz * 0.35));
  c = mix(c, sky, film * (1.0 - pud));
  // standing water: the ground darkly under it, the sky (and the buildings) in it
  if (pud > 0.01) {
    vec3 refl = distance(cameraPosition, wp) < 70.0 ? puddleSky(wp, r) : sky;
    c = mix(c, mix(c * 0.35, refl, 0.4 + 0.55 * pow(1.0 - cv, 2.0)), pud * paved);
  }
  return c;
}
`;

// ------------------------------------------------------------------ buildings

/** Per preset: wall, trim, window glass, roof (display-space RGB). Order = PRESETS. */
export const PRESET_COLORS: [number[], number[], number[], number[]][] = [
  [[0.64, 0.34, 0.25], [0.86, 0.8, 0.67], [0.2, 0.23, 0.29], [0.36, 0.33, 0.31]], // collegiate
  [[0.56, 0.2, 0.15], [0.74, 0.4, 0.25], [0.17, 0.19, 0.23], [0.3, 0.24, 0.22]], // furness
  [[0.71, 0.68, 0.61], [0.8, 0.77, 0.7], [0.18, 0.22, 0.27], [0.46, 0.45, 0.43]], // concrete
  [[0.38, 0.52, 0.58], [0.72, 0.76, 0.78], [0.3, 0.44, 0.54], [0.43, 0.43, 0.45]], // glass
  [[0.6, 0.33, 0.25], [0.86, 0.83, 0.76], [0.17, 0.19, 0.23], [0.25, 0.24, 0.24]], // rowhouse
  [[0.63, 0.59, 0.53], [0.72, 0.69, 0.63], [0.2, 0.22, 0.26], [0.4, 0.4, 0.4]], // generic
  [[0.56, 0.6, 0.5], [0.83, 0.79, 0.69], [0.18, 0.2, 0.24], [0.3, 0.33, 0.35]], // stone (serpentine)
];
/** colW (m), window width frac, window height frac, sill frac */
export const WIN_SHAPE: number[][] = [
  [2.8, 0.38, 0.55, 0.22],
  [2.4, 0.42, 0.5, 0.25],
  [3.0, 0.78, 0.46, 0.27],
  [1.6, 0.9, 0.86, 0.07],
  [2.2, 0.42, 0.52, 0.24],
  [3.0, 0.5, 0.5, 0.25],
  [3.2, 0.36, 0.58, 0.2],
];
/** texture layer per preset */
const WALL_LAYER = [0, 1, 2, 3, 4, 5, 6];

let wallTex: THREE.DataArrayTexture | null = null;
let groundTex: THREE.DataArrayTexture | null = null;
let leafTex: THREE.DataTexture | null = null;
let radialTex: THREE.DataTexture | null = null;
export const getWallTex = () => (wallTex ??= makeWallTextures());
export const getGroundTex = () => (groundTex ??= makeGroundTextures());
export const getLeafTex = () => (leafTex ??= makeLeafTexture());
export const getRadialTex = () => (radialTex ??= makeRadialTexture());
let facadeTex: THREE.DataTexture | null = null;
export const getFacadeTex = () => (facadeTex ??= new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType));
/** Upload the photo facade table (one row per facade) and switch the path on in every building material. */
export function setFacadeTable(width: number, rows: number, data: number[], mats: THREE.ShaderMaterial[]): void {
  if (!rows) return;
  const t = new THREE.DataTexture(new Float32Array(data), width, rows, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = THREE.NearestFilter;
  t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  facadeTex = t;
  for (const m of mats) {
    m.uniforms.uFac!.value = t;
    m.uniforms.uFacOn!.value = 1;
  }
}

const v3 = (a: number[]) => new THREE.Vector3(a[0], a[1], a[2]);

export function makeBuildingMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...U,
      uWallTex: { value: getWallTex() },
      uWall: { value: PRESET_COLORS.map((p) => v3(p[0]!)) },
      uTrim: { value: PRESET_COLORS.map((p) => v3(p[1]!)) },
      uWin: { value: PRESET_COLORS.map((p) => v3(p[2]!)) },
      uRoof: { value: PRESET_COLORS.map((p) => v3(p[3]!)) },
      uWinShape: { value: WIN_SHAPE.map((w) => new THREE.Vector4(w[0], w[1], w[2], w[3])) },
      uLayer: { value: WALL_LAYER },
      uFac: { value: getFacadeTex() },
      uFacOn: { value: 0 },
    },
    vertexShader: /* glsl */ `
      ${COMMON}
      attribute vec2 aUV;
      attribute vec4 aInfo;   // preset, seed, segLen, floorH
      attribute vec4 aInfo2;  // kind (0 wall, 1 roof, 2 parapet inner, 3 trim, 4 / 5 wall / trim under a porch), top, flags, minH
      attribute vec3 aTint;   // wall color override, r < 0 = none
      attribute vec4 aMix;    // secondary preset (255 none), its share, ground floor kind, per-wall hash
      attribute float aGround; // ground beside this wall, above the building base
      attribute float aFac;    // row in the photo facade table, -1 none
      varying float vFac;
      varying vec4 vMix;
      varying float vGround;
      varying vec3 vTint;
      varying vec2 vUV;
      varying vec3 vWorld;
      varying vec3 vLight;
      varying vec4 vInfo;
      varying vec4 vInfo2;
      varying vec3 vNrm;
      varying vec3 vSun;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vNrm = normalize(mat3(modelMatrix) * normal);
        vUV = aUV;
        vInfo = aInfo;
        vInfo2 = aInfo2;
        vTint = aTint;
        vMix = aMix;
        vGround = aGround;
        vFac = aFac;
        vec3 n = normalize(mat3(modelMatrix) * normal);
        vLight = lightAt(n, 1.0);
        vSun = sunAt(n);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      precision highp sampler2DArray;
      ${COMMON}
      uniform sampler2DArray uWallTex;
      uniform vec3 uWall[7];
      uniform vec3 uTrim[7];
      uniform vec3 uWin[7];
      uniform vec3 uRoof[7];
      uniform vec4 uWinShape[7];
      uniform int uLayer[7];
      uniform highp sampler2D uFac;
      uniform float uFacOn;
      ${SHADOW}
      varying vec3 vSun;
      varying float vFac;
      varying vec2 vUV;
      varying vec3 vWorld;
      varying vec3 vLight;
      varying vec4 vInfo;
      varying vec4 vInfo2;
      varying vec3 vTint;
      varying vec3 vNrm;
      varying vec4 vMix;
      varying float vGround;

      // A window set into the wall: the glass is depth m behind the face. Returns how far (in m,
      // along the wall and up) the view ray travels across the opening before it reaches the glass.
      vec2 recessShift(float depth) {
        vec3 v = normalize(vWorld - cameraPosition);
        vec3 n = normalize(vNrm);
        vec3 T = normalize(cross(vec3(0.0, 1.0, 0.0), n));
        float a = dot(dFdx(vWorld), T);
        float b = dFdx(vUV.x);
        float a2 = dot(dFdy(vWorld), T);
        float b2 = dFdy(vUV.x);
        float sg = abs(b) > abs(b2) ? a * b : a2 * b2;
        if (sg < 0.0) T = -T;
        float vn = max(-dot(v, n), 0.25);
        return vec2(dot(v, T), v.y) / vn * depth;
      }

      // what a pane of glass shows: the sky (horizon -> zenith), a sun glint, a little interior
      vec3 glassLook(vec3 interior, float h, float far) {
        vec3 n = normalize(vNrm + vec3(h - 0.5, 0.0, fract(h * 7.0) - 0.5) * 0.06);
        vec3 v = normalize(cameraPosition - vWorld);
        vec3 r = reflect(-v, n);
        vec3 sky = mix(uFogColor * 1.05, uSkyAmb * 1.4 + vec3(0.05, 0.08, 0.14), clamp(r.y * 1.6, 0.0, 1.0));
        if (r.y < 0.0) sky = mix(uFogColor * 0.7, uGroundAmb * 0.8, clamp(-r.y * 3.0, 0.0, 1.0));   // street below
        float glint = pow(max(dot(r, uSunDir), 0.0), 180.0) * (1.0 - uNight);
        float fres = 0.22 + 0.7 * pow(1.0 - max(dot(n, v), 0.0), 3.0);
        return mix(interior, sky, fres * (1.0 - 0.5 * uNight)) + uSunColor * glint * 2.5;
      }


      // ---------------- facades written from photos (data/facades.json -> manifest.facades)
      vec4 FT(int i) { return texelFetch(uFac, ivec2(i, int(vFac + 0.5)), 0); }
      vec3 facadeWall(float kind, float seed, float segLen, float top, out vec3 emis) {
        emis = vec3(0.0);
        vec4 h0 = FT(0);
        int nB = int(h0.x + 0.5);
        float hg = vUV.y - vGround;
        float topG = top - vGround;
        int k = 0;
        float lo = 0.0;
        float hi = 1e5;
        for (int i = 0; i < 4; i++) {
          if (i >= nB) break;
          float to = FT(8 + i * 4).x;
          float edge = to > 0.0 ? to : (to < 0.0 ? topG + to : 1e5);
          k = i;
          hi = edge;
          if (hg < edge || i == nB - 1) break;
          lo = edge;
        }
        vec4 A = FT(8 + k * 4);
        vec4 B = FT(9 + k * 4);
        vec4 C = FT(10 + k * 4);
        vec4 D = FT(11 + k * 4);
        int pre = int(A.y + 0.5);
        vec3 base = C.r >= 0.0 ? C.rgb * (0.94 + 0.12 * seed) : uWall[pre] * (0.9 + 0.2 * seed);
        bool brickL = pre == 0 || pre == 1 || pre == 4;
        vec4 tx = texture(uWallTex, vec3(vUV / (brickL ? 0.65 : 2.0), float(uLayer[pre])));
        vec3 mortar = mix(uTrim[pre], vec3(0.75, 0.72, 0.66), 0.5);
        vec3 col = mix(base * (0.55 + tx.r * 0.9), mortar * (0.7 + tx.r * 0.5), tx.g * (brickL ? 0.75 : 0.45));
        if (kind > 1.5) return col * 0.8;
        // string courses / cornices
        int nL = int(h0.w + 0.5);
        for (int i = 0; i < 3; i++) {
          if (i >= nL) break;
          vec4 La = FT(2 + i * 2);
          float at = La.x >= 0.0 ? La.x : topG + La.x;
          if (hg >= at && hg < at + La.y) return FT(3 + i * 2).rgb * (0.88 + 0.18 * tx.r);
        }
        // pilasters at a fixed spacing along each wall, and at its far end
        float pe = h0.y;
        if (pe > 0.0) {
          float pu = mod(vUV.x, pe);
          float d = min(min(pu, pe - pu), segLen - vUV.x);
          if (d < h0.z * 0.5) {
            vec4 pc = FT(1);
            vec3 c2 = pc.x >= 0.0 ? pc.rgb : (pc.w >= 0.0 ? uWall[int(pc.w + 0.5)] : col);
            return c2 * (0.9 + 0.15 * tx.r);
          }
        }
        // cladding panel joints (facades.json "panels"): thin dark seams, each panel a shade off
        {
          float sel = mod(floor(FT(24).z / pow(4.0, float(k)) + 0.01), 4.0);
          if (sel > 0.5 && hg >= 0.0) {
            vec4 PJ = FT(25);
            vec2 ps = sel < 1.5 ? PJ.yx : PJ.wz;
            if (ps.x > 0.05 && ps.y > 0.05) {
              vec2 g = vec2(vUV.x, hg - lo) / ps;
              vec2 cellJ = floor(g);
              vec2 fj = fract(g);
              float dm = min(min(fj.x, 1.0 - fj.x) * ps.x, min(fj.y, 1.0 - fj.y) * ps.y);
              float pxJ = length(fwidth(vUV));
              float fade = 1.0 - smoothstep(0.03, 0.09, pxJ);
              col *= 0.96 + 0.08 * hash12(cellJ + seed * 53.0) * fade;
              col *= 1.0 - 0.38 * fade * (1.0 - smoothstep(0.012, 0.012 + pxJ, dm));
            }
          }
        }
        int wt = int(A.z + 0.5);
        // the photographed front (bearing of the wall with the main door): centre bays live only there
        vec4 fr0 = FT(24);
        float wb = mod(degrees(atan(vNrm.x, -vNrm.z)) + 360.0, 360.0);
        float dev = abs(mod(wb - fr0.x + 540.0, 360.0) - 180.0);
        bool isFront = fr0.x < 0.0 || dev < fr0.y;
        if (D.w > 0.0 && !isFront) return col;                                     // side walls of a centre-glazed front are blank
        if (D.w < 0.0 && !isFront) D.w = 0.0;
        if (D.w < 0.0 && abs(vUV.x / segLen - 0.5) < -D.w && hg >= 0.0) {
          // a full-height glass bay in the middle of the wall (e.g. Steinberg-Dietrich's entrance bay)
          wt = 3;
          B = vec4(1.5, 1.0, 1.0, 0.0);
          D.y = 2.0;
          D.w = 0.0;
        }
        if (wt == 0 || hg < 0.0) return col;
        float fh = A.w;
        float colW = B.x;
        float n = floor(segLen / colW);
        if (n < 1.0 && wt != 3) return col;
        n = max(n, 1.0);
        float off = (segLen - n * colW) * 0.5;
        float lu = (vUV.x - off) / colW;
        float ci = floor(lu);
        float fy = (hg - lo) / fh;
        float fi = floor(fy);
        float nf = floor((min(hi, topG) - lo) / fh + 0.02);
        if (wt != 3 && (ci < 0.0 || ci >= n || fi >= nf || fi < 0.0)) return col;
        if (D.w > 0.0 && abs(vUV.x / segLen - 0.5) > D.w) return col;            // glazing only in a central bay
        vec2 f = vec2(fract(lu), fract(fy));
        vec2 fw = max(fwidth(vec2(lu, fy)), vec2(1e-4));
        float far = smoothstep(0.22, 0.55, max(fw.x, fw.y));
        float hsh = hash12(vec2(ci + seed * 97.0, fi + seed * 131.0));
        int fr = int(C.w + 0.5);
        float cov = 0.0;
        float frameM = 0.0;
        vec2 halfSz = vec2(B.y, B.z) * 0.5;
        vec2 c = vec2(0.5, B.w + halfSz.y);
        // punched / arched windows sit back from the face (see recessShift)
        vec2 fg = f;
        float onGlass = 1.0;
        if (wt == 1 || wt == 4) {
          fg = f + recessShift(fr == 1 ? 0.08 : fr == 3 ? 0.6 : 0.2) / vec2(colW, fh) * (1.0 - far);
          vec2 dg0 = abs(fg - c);
          onGlass = step(dg0.x, halfSz.x) * step(dg0.y, halfSz.y);
        }
        if (wt == 1 || wt == 4) {
          vec2 d = abs(f - c);
          vec2 dgl = abs(fg - c);
          vec2 cov2 = clamp((halfSz - d) / fw + 0.5, 0.0, 1.0);
          cov = cov2.x * cov2.y;
          if (wt == 4) {
            float rr = halfSz.x * colW;
            float yy = f.y * fh;
            float yc = (c.y + halfSz.y) * fh - rr;
            if (yy > yc) cov *= step(length(vec2((f.x - 0.5) * colW, yy - yc)), rr);
          }
          vec2 inner = (halfSz - dgl) * vec2(colW, fh);
          float fwid = fr == 1 ? 0.04 : 0.07;
          frameM = 1.0 - step(fwid, min(inner.x, inner.y));
          float panes = D.y;
          if (panes > 1.5) frameM = max(frameM, step(fract((fg.x - c.x + halfSz.x) / (2.0 * halfSz.x) * panes), 0.05 * panes / 2.0));
          if (fr == 0 || fr == 2 || fr == 4) frameM = max(frameM, step(abs(fg.y - c.y), 0.014));
        } else if (wt == 2) {
          cov = step(B.w, f.y) * step(f.y, B.w + B.z);
          if (ci < 0.0 || ci >= n) cov = 0.0;
          float mu = fract(vUV.x / (colW / max(1.0, D.y)));
          frameM = clamp(step(mu, 0.035) + step(abs(f.y - B.w), 0.02) + step(abs(f.y - B.w - B.z), 0.02), 0.0, 1.0);
        } else {
          cov = (B.w > 0.0 && f.y < B.w) ? 0.0 : 1.0;
          float mu = fract(vUV.x / (colW / max(1.0, D.y)));
          frameM = clamp(step(mu, 0.025) + step(f.y, 0.03), 0.0, 1.0);
          if (B.w > 0.0 && f.y < B.w) col = mix(col, vec3(0.2, 0.22, 0.24), 0.6);       // spandrel panel
        }
        vec3 frameCol = fr == 0 ? vec3(0.86, 0.84, 0.78) : fr == 1 ? vec3(0.13, 0.14, 0.15) : fr == 2 ? vec3(0.24, 0.18, 0.12) : fr == 4 ? vec3(0.55, 0.16, 0.11) : fr == 5 ? vec3(0.9, 0.9, 0.88) : vec3(0.08, 0.08, 0.09);
        int ti = int(D.z + 0.5);
        vec3 tintC = ti == 1 ? vec3(0.22, 0.38, 0.42) : ti == 2 ? vec3(0.2, 0.16, 0.12) : ti == 3 ? vec3(0.5, 0.56, 0.6) : ti == 4 ? vec3(0.62, 0.44, 0.24) : uWin[pre];
        float blind = (wt == 1 || wt == 4) ? step(0.72, fract(hsh * 5.3)) * step(c.y + halfSz.y - (0.2 + 0.5 * fract(hsh * 3.1)) * B.z, f.y) : 0.0;
        vec3 roomC = mix(tintC * (0.45 + 0.4 * hsh), vec3(0.72, 0.68, 0.58), blind * 0.7);
        vec3 glass = glassLook(roomC, hsh, far);
        if (D.x > 0.5) glass *= mix(0.35, 1.0, smoothstep(0.0, 1.6, hi - hg));       // recessed under an overhang
        vec3 winCol = mix(glass, frameCol, frameM * (1.0 - far));
        if (wt == 1 || wt == 4) winCol = mix(col * (fg.y > c.y + halfSz.y ? 0.48 : (fg.y < c.y - halfSz.y ? 1.06 : 0.68)), winCol, onGlass);
        float cv = mix(cov, wt == 3 ? 1.0 : (wt == 2 ? B.z : B.y * B.z), far);
        if ((wt == 1 || wt == 4) && fr != 1 && far < 0.6) {
          float below = (B.w - f.y) * fh;
          if (below > 0.0 && below < 0.08 && abs(f.x - 0.5) < halfSz.x + 0.035 / colW * 2.0) col = mix(col, uTrim[pre] * 0.95, 1.0 - far);
        }
        col = mix(col, winCol, cv);
        float lit = step(hsh, 0.55 + 0.2 * fract(seed * 7.0)) * uNight;
        emis = vec3(1.0, 0.8, 0.5) * cv * lit * (1.0 - frameM) * 1.1;
        return col;
      }

      vec3 rowhouseColor(float s) {
        // Philly rowhouse brick, plus the occasional painted facade
        if (s < 0.55) return mix(vec3(0.56, 0.27, 0.2), vec3(0.68, 0.38, 0.28), s / 0.55);
        if (s < 0.75) return vec3(0.52, 0.42, 0.34);
        if (s < 0.85) return vec3(0.78, 0.74, 0.64);
        if (s < 0.92) return vec3(0.42, 0.5, 0.55);
        return vec3(0.75, 0.6, 0.42);
      }

      void main() {
        int pi = int(vInfo.x + 0.5);
        float seed = vInfo.y;
        float segLen = vInfo.z;
        float floorH = vInfo.w;
        float kind = vInfo2.x;
        // a real metal roof (kind 6): grey standing-seam metal, weathered a little
        bool metalRoof = kind > 5.5;
        if (metalRoof) kind = 1.0;
        // under a porch roof (kinds 4 = wall, 5 = trim): out of the sky's light
        float under = kind > 3.5 ? 1.0 : 0.0;
        if (kind > 4.5) kind = 3.0;
        else if (kind > 3.5) kind = 0.0;
        float top = vInfo2.y;
        int flags = int(vInfo2.z + 0.5);
        float minH = vInfo2.w;
        int pp = pi;
        int sec = int(vMix.x + 0.5);
        if (kind < 2.5 && sec < 7 && vMix.w < vMix.y) pp = sec;   // this wall is in the building's second material
        vec3 col;
        vec3 emis = vec3(0.0);
        if (metalRoof) {
          float t = texture(uWallTex, vec3(vWorld.xz / 3.0, 7.0)).r;
          // seams every ~0.55 m running down the slope (across the contour)
          vec3 nn = normalize(vNrm);
          vec2 across = normalize(vec2(-nn.z, nn.x) + 1e-5);
          float sm = abs(fract(dot(vWorld.xz, across) / 0.55) - 0.5);
          float seam = 1.0 - 0.18 * smoothstep(0.44, 0.5, sm) * step(0.2, nn.y) * step(nn.y, 0.98);
          // dark weathered grey (Huntsman, from Vedh's photo); the risers between bands are rust brown
          col = vec3(0.29, 0.295, 0.3) * (0.82 + 0.3 * t) * seam;
          if (abs(nn.y) < 0.25) col = vec3(0.33, 0.2, 0.15) * (0.85 + 0.25 * t);
        } else if (kind > 0.5 && kind < 1.5) {
          float t = texture(uWallTex, vec3(vWorld.xz / 3.0, 7.0)).r;
          col = uRoof[pi] * (0.7 + 0.6 * t) * (0.92 + 0.16 * seed);
        } else if (vFac > -0.5 && uFacOn > 0.5) {
          col = facadeWall(kind, seed, segLen, top, emis);
        } else {
          vec3 base = vTint.r >= 0.0 && pp == pi ? vTint * (0.92 + 0.16 * seed) : pp == 4 ? rowhouseColor(seed) : uWall[pp] * (0.88 + 0.24 * seed);
          if ((pp == 0 || pp == 1) && !(vTint.r >= 0.0 && pp == pi)) {
            float pal = fract(seed * 13.1);
            if (pal > 0.86) base = vec3(0.7, 0.58, 0.44) * (0.92 + 0.16 * seed);        // buff brick
            else if (pal > 0.7) base = vec3(0.46, 0.27, 0.2) * (0.92 + 0.16 * seed);    // dark brown-red
          }
          bool brickLayer = pp == 0 || pp == 1 || pp == 4;
          vec4 tx = texture(uWallTex, vec3(vUV / (brickLayer ? 0.65 : 2.0), float(uLayer[pp])));
          vec3 mortar = mix(uTrim[pp], vec3(0.75, 0.72, 0.66), 0.5);
          col = mix(base * (0.55 + tx.r * 0.9), mortar * (0.7 + tx.r * 0.5), tx.g * 0.75);
          bool trimBand = (pp == 0 || pp == 6 || pp == 1 || pp == 4) && (vUV.y > top - 0.55 || kind > 1.5);
          if (trimBand) col = uTrim[pp] * (0.8 + 0.3 * tx.r);
          if (kind > 1.5) col *= 0.75;

          vec4 ws = uWinShape[pp];
          ws.x *= 0.86 + 0.28 * fract(seed * 7.1);
          ws.y = min(0.92, ws.y * (0.85 + 0.3 * fract(seed * 3.7)));
          ws.z = min(0.9, ws.z * (0.9 + 0.2 * fract(seed * 5.3)));
          float colW = ws.x;
          float n = floor(segLen / colW);
          bool allow = kind < 0.5 && (flags & 8) == 0 && n >= 1.0;
          if (allow) {
            float off = (segLen - n * colW) * 0.5;
            float lu = (vUV.x - off) / colW;
            float ci = floor(lu);
            float fy = vUV.y / floorH;
            float fi = floor(fy);
            float floors = floor((top - 0.45) / floorH);
            float firstFloor = floor(minH / floorH + 0.001);
            // no window half-buried in a slope: start at the first full floor above the ground here
            firstFloor = max(firstFloor, ceil((vGround - 0.15) / floorH));
            if (vMix.z > 0.5 && minH < 0.5) firstFloor = max(firstFloor, ceil((vGround + floorH - 0.15) / floorH));
            if (ci >= 0.0 && ci < n && fi < floors && fi >= firstFloor) {
              vec2 f = vec2(fract(lu), fract(fy));
              vec2 fw = max(fwidth(vec2(lu, fy)), vec2(1e-4));
              vec2 halfSz = vec2(ws.y, ws.z) * 0.5;
              vec2 c = vec2(0.5, ws.w + halfSz.y);
              vec2 d = abs(f - c);
              vec2 cov2 = clamp((halfSz - d) / fw + 0.5, 0.0, 1.0);
              float cov = cov2.x * cov2.y;
              float far = smoothstep(0.22, 0.55, max(fw.x, fw.y));
              float h = hash12(vec2(ci + seed * 97.0, fi + seed * 131.0));
              bool modern = pp == 3 || pp == 5 || pp == 2;
              // set into the wall: the frame and glass sit back from the face; the jambs, head and sill
              // show where the view ray meets them first
              vec2 fg = f + recessShift(modern ? 0.08 : 0.2) / vec2(colW, floorH) * (1.0 - far);
              vec2 dg = abs(fg - c);
              float onGlass = step(dg.x, halfSz.x) * step(dg.y, halfSz.y);
              // interior: dark room, some blinds / curtains drawn
              vec3 room = uWin[pp] * (0.45 + 0.4 * h);
              float blind = step(0.7, fract(h * 5.3)) * step(fg.y, c.y + halfSz.y) * step(c.y + halfSz.y - (0.25 + 0.5 * fract(h * 3.1)) * ws.z, fg.y);
              room = mix(room, vec3(0.72, 0.68, 0.58), blind * 0.8);
              vec3 glass = glassLook(room, h, far);
              // frame + muntins (traditional) or a thin dark frame (modern)
              vec2 inner = halfSz - dg;                                  // distance inside the opening, at the glass
              float frameW = modern ? 0.025 : 0.05;
              float frame = 1.0 - step(frameW, min(inner.x, inner.y / (ws.z / ws.y)));
              float mullion = modern ? step(abs(fg.x - 0.5), 0.008) : max(step(abs(fg.x - 0.5), 0.018), step(abs(fg.y - (c.y + halfSz.y * 0.2)), 0.012));
              vec3 frameCol = modern ? vec3(0.16, 0.17, 0.18) : (pp == 4 ? vec3(0.86, 0.84, 0.78) : vec3(0.82, 0.8, 0.72));
              vec3 winCol = mix(glass, frameCol, clamp(frame + mullion, 0.0, 1.0) * (1.0 - far));
              // reveal: the head's soffit in shade, the sill's top catching light, the jambs between
              vec3 rev = col * (fg.y > c.y + halfSz.y ? 0.48 : (fg.y < c.y - halfSz.y ? 1.06 : 0.68));
              winCol = mix(rev, winCol, onGlass);
              col = mix(col, mix(winCol, uWin[pp] * 0.7 + uSkyAmb * 0.2, far * 0.5), mix(cov, ws.y * ws.z, far));
              // stone sill under / lintel over traditional windows
              if (!modern && far < 0.6) {
                float below = c.y - halfSz.y - f.y;
                float above = f.y - (c.y + halfSz.y);
                float wide = step(d.x, halfSz.x + 0.035);
                if (below > 0.0 && below < 0.045) col = mix(col, vec3(0.78, 0.75, 0.68), wide * (1.0 - far));
                if (below >= 0.045 && below < 0.07) col *= 1.0 - 0.25 * wide * (1.0 - far);   // the sill's shadow
                if (above > 0.0 && above < 0.05 && pi != 4) col = mix(col, uTrim[pp] * 0.95, wide * (1.0 - far));
              }
              float litChance = 0.5 + 0.25 * fract(seed * 7.0);
              float lit = step(h, litChance) * uNight;
              vec3 warm = mix(vec3(1.0, 0.78, 0.45), vec3(0.85, 0.9, 1.0), step(0.85, fract(h * 13.0)));
              emis = warm * mix(cov, ws.y * ws.z, far) * lit * 1.25 * (1.0 - blind * 0.5);
            }
          }
          // shopfront (1) or glass lobby (2) across the ground floor
          if (kind < 0.5 && vMix.z > 0.5 && minH < 0.5 && vUV.y >= vGround && vUV.y < vGround + floorH) {
            float fyg = (vUV.y - vGround) / floorH;
            float bay = floor(vUV.x / 1.8);
            float pane = fract(vUV.x / 1.8);
            float far0 = smoothstep(0.2, 0.5, length(fwidth(vUV)));
            float hh = hash12(vec2(bay, seed * 91.0));
            vec3 room = vec3(0.16, 0.15, 0.14) + vec3(0.25, 0.2, 0.12) * step(0.5, hh) * (1.0 - fyg);
            vec3 g = glassLook(room, hh, far0);
            vec3 frame = vec3(0.13, 0.14, 0.15);
            float mull = max(step(pane, 0.035), step(0.965, pane));
            col = mix(g, frame, mull * (1.0 - far0));
            if (fyg < 0.1) col = frame * 1.2;                                    // kick plate
            if (vMix.z < 1.5 && fyg > 0.78) {                                    // sign band
              float sh = hash12(vec2(floor(vUV.x / 9.0), seed * 17.0));
              vec3 sign = sh < 0.3 ? vec3(0.5, 0.08, 0.08) : sh < 0.55 ? vec3(0.08, 0.2, 0.12) : sh < 0.8 ? vec3(0.07, 0.1, 0.22) : vec3(0.1, 0.1, 0.1);
              col = sign;
              if (abs(fyg - 0.89) < 0.04 && fract(vUV.x * 1.7) < 0.55 && fract(vUV.x / 9.0) > 0.25 && fract(vUV.x / 9.0) < 0.75) col = vec3(0.9, 0.88, 0.8);
              emis += col * uNight * 0.35;
            } else if (vMix.z > 1.5 && fyg > 0.9) col = frame;
            emis += vec3(1.0, 0.85, 0.6) * uNight * 0.5 * (1.0 - mull) * step(0.1, fyg) * step(fyg, 0.78) * step(0.3, hh);
          }
          // stone water table along the base of masonry buildings
          if (kind < 0.5 && vMix.z < 0.5 && (pp == 0 || pp == 1 || pp == 6 || pp == 4) && vUV.y - max(minH, vGround) < 0.7 && minH < 0.5) col = mix(col, uTrim[pp] * 0.82, 0.85);
        }
        // contact shadow: walls darken toward the ground they stand in (not floating slabs)
        float aoW = 1.0;
        if (vInfo2.x < 0.5 && vInfo2.w < 0.5) aoW = mix(0.58, 1.0, smoothstep(0.0, 1.7, vUV.y - vGround));
        vec3 lightHere = under > 0.5 ? mix(shade(vLight, vSun, vWorld), vLight, 0.7) * 0.6 : shade(vLight, vSun, vWorld);
        // rain-soaked: walls a shade darker, more so near the ground where the splashes reach
        if (uWet > 0.0 && under < 0.5) col *= 1.0 - uWet * (0.13 + 0.1 * (1.0 - smoothstep(0.0, 0.6, vUV.y - vGround)));
        vec3 c = col * lightHere * aoW + emis;
        c = mix(c, fogTint(vWorld), fogAt(vWorld) * (1.0 - 0.5 * clamp(length(emis), 0.0, 1.0)));
        gl_FragColor = vec4(c, 1.0);
      }
    `,
    side: THREE.FrontSide,
  });
}

// ------------------------------------------------------------------ ground

/** Per GROUND id: base, grass, water, road, sidewalk, path, brick, parking, pitch, rail */
const GROUND_COLORS = [
  [0.46, 0.49, 0.32],
  [0.39, 0.55, 0.25],
  [0.17, 0.29, 0.33],
  [0.29, 0.29, 0.31],
  [0.67, 0.65, 0.6],
  [0.71, 0.67, 0.58],
  [0.62, 0.36, 0.27],
  [0.34, 0.34, 0.35],
  [0.31, 0.56, 0.25],
  [0.38, 0.32, 0.27],
];
const GROUND_MASK = [
  [0.4, 0.42, 0.26],
  [0.39, 0.55, 0.25],
  [0.6, 0.72, 0.75],
  [0.29, 0.29, 0.31],
  [0.45, 0.44, 0.41],
  [0.5, 0.47, 0.42],
  [0.72, 0.66, 0.56],
  [0.34, 0.34, 0.35],
  [0.31, 0.56, 0.25],
  [0.55, 0.52, 0.5],
];
const GROUND_TILE = [6, 5, 10, 8, 3, 3, 2.5, 8, 12, 3];

export function makeGroundMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...U,
      uGroundTex: { value: getGroundTex() },
      uCol: { value: GROUND_COLORS.map(v3) },
      uMask: { value: GROUND_MASK.map(v3) },
      uTile: { value: GROUND_TILE },
    },
    vertexShader: /* glsl */ `
      ${COMMON}
      attribute float aType;
      varying vec3 vWorld;
      varying vec3 vLight;
      varying vec3 vSun;
      varying float vType;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vType = aType;
        vec3 nn = length(normal) > 0.5 ? normalize(normal) : vec3(0.0, 1.0, 0.0);
        vLight = lightAt(nn, 1.0);
        vSun = sunAt(nn);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      precision highp sampler2DArray;
      ${COMMON}
      uniform sampler2DArray uGroundTex;
      uniform vec3 uCol[10];
      uniform vec3 uMask[10];
      uniform float uTile[10];
      ${SHADOW}
      ${WET}
      varying vec3 vWorld;
      varying vec3 vLight;
      varying vec3 vSun;
      varying float vType;
      float vn(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      void main() {
        int t = int(vType + 0.5);
        int ti = t > 9 ? 4 : t;   // mulch (10), setts (11), tree pits (12): drawn procedurally below
        vec2 uv = vWorld.xz / uTile[ti];
        if (t == 2) uv += vec2(uTime * 0.013, uTime * 0.007);
        vec4 tx = texture(uGroundTex, vec3(uv, float(ti)));
        // large-scale variation so big lawns aren't a flat sheet
        float big = texture(uGroundTex, vec3(vWorld.xz / 70.0, 0.0)).r;
        vec3 col = uCol[ti] * (0.6 + tx.r * 0.8) * (0.88 + big * 0.24);
        col = mix(col, uMask[ti] * (0.7 + tx.r * 0.6), tx.g * (t == 0 ? 0.35 : 0.8));
        float px = length(fwidth(vWorld.xz));
        float near = 1.0 - smoothstep(0.03, 0.12, px);
        vec2 cell = floor(vWorld.xz * 9.0);
        if (t == 1 || t == 0) {
          // lawn: fine blade streaks, worn/dry patches, fall clover and a few stray leaves
          float blades = fract(sin(dot(floor(vWorld.xz * vec2(38.0, 13.0)), vec2(12.9898, 78.233))) * 43758.5453);
          col *= mix(1.0, 0.82 + 0.3 * blades, near);
          float dry = texture(uGroundTex, vec3(vWorld.xz / 23.0 + 3.7, 0.0)).r;
          col = mix(col, vec3(0.46, 0.42, 0.26), smoothstep(0.62, 0.85, dry) * 0.45);
          float leaf = hash12(cell);
          if (leaf > 0.985 && near > 0.2) {
            vec3 lc = mix(vec3(0.85, 0.42, 0.1), vec3(0.9, 0.72, 0.2), hash12(cell + 2.0));
            vec2 f = fract(vWorld.xz * 9.0) - 0.5;
            if (dot(f, f) < 0.09) col = mix(col, lc * 0.8, near);
          }
        } else if (t == 6) {
          // plazas paved like the walks: red brick, basketweave
          vec2 c2 = floor(vWorld.xz / 0.2);
          vec2 f = fract(vWorld.xz / 0.2);
          float o = mod(c2.x + c2.y, 2.0);
          float half_ = o < 0.5 ? step(0.5, f.y) : step(0.5, f.x);
          float h = hash12(c2 * 2.0 + vec2(half_, o));
          float m = max(max(step(f.x, 0.035), step(f.y, 0.035)), o < 0.5 ? step(abs(f.y - 0.5), 0.02) : step(abs(f.x - 0.5), 0.02));
          vec3 br = vec3(0.6, 0.29, 0.22) * (0.8 + 0.34 * h) * (0.86 + 0.22 * big);
          col = mix(vec3(0.57, 0.31, 0.25), mix(br, vec3(0.52, 0.48, 0.43), m * 0.85), near);
        } else if (t == 10) {
          // Locust's beds: shredded hardwood mulch, dark brown chips (finer detail fades with distance)
          vec2 cc = floor(vWorld.xz * 14.0 + vec2(hash12(floor(vWorld.xz * 3.0)) * 0.5));
          float h1 = hash12(cc);
          float h2 = hash12(cc + 7.3);
          vec3 chips = mix(vec3(0.17, 0.1, 0.07), vec3(0.36, 0.22, 0.13), h1) * (1.0 + step(0.82, h2) * 0.35);
          vec3 far_ = vec3(0.26, 0.16, 0.1) * (0.85 + big * 0.3);
          col = mix(far_, chips * (0.85 + big * 0.3), near);
        } else if (t == 11) {
          // granite setts along the curb: small grey blocks in rows, each row shifted, dark joints
          vec2 sw = vec2(0.11, 0.1);
          float row = floor(vWorld.z / sw.y);
          vec2 q = vec2(vWorld.x + hash12(vec2(row, 3.0)) * sw.x, vWorld.z);
          vec2 c2 = floor(q / sw);
          vec2 f = fract(q / sw);
          float h = hash12(c2);
          vec2 e = min(f, 1.0 - f);
          float joint = 1.0 - smoothstep(0.04, 0.12, min(e.x, e.y));
          vec3 stone = vec3(0.64, 0.64, 0.62) * (0.84 + 0.26 * h) * (0.9 + 0.2 * big);
          vec3 far_ = vec3(0.5, 0.5, 0.49) * (0.88 + 0.24 * big);
          col = mix(far_, mix(stone, vec3(0.36, 0.36, 0.35), joint * 0.7), near);
        } else if (t == 12) {
          // a street tree's pit: bare dark soil, a few crumbs and fallen leaves
          float h1 = hash12(floor(vWorld.xz * 18.0));
          col = vec3(0.17, 0.14, 0.12) * (0.8 + 0.4 * h1) * (0.9 + 0.2 * big);
          float leaf = hash12(cell + 5.0);
          if (leaf > 0.97 && near > 0.2) col = mix(col, vec3(0.7, 0.45, 0.15), near * 0.8);
        } else if (t == 4 || t == 5) {
          // city concrete isn't clean (sidewalks; the paths' 1 m slabs get it lighter): every slab
          // weathered its own way and a few are pale newer pours, dirt worked into and along the
          // joints, dark blotches where water sits and feet go, the odd rust or oil stain, hairline
          // cracks, and flattened chewing gum. All in world space, so none of it repeats.
          float k = t == 4 ? 1.0 : 0.6;
          float sw = t == 4 ? 1.5 : 0.984375;            // slab size, matching the texture's joints
          vec2 sid = floor(vWorld.xz / sw);
          vec2 sf = fract(vWorld.xz / sw);
          vec3 grime = vec3(0.35, 0.33, 0.29);
          float fresh = step(0.93, hash12(sid + 17.0));
          col *= 1.0 - k * (0.1 - 0.14 * hash12(sid + 3.0));
          col = mix(col, grime, k * (1.0 - fresh) * (0.12 + 0.18 * hash12(sid + 5.0)));
          col = mix(col, vec3(0.73, 0.72, 0.69) * (0.94 + 0.12 * big), fresh * 0.6);
          // blotches at two sizes, brown-grey, more on some stretches than others
          float b1 = vn(vWorld.xz / 3.3 + 11.0);
          float b2 = vn(vWorld.xz / 0.7 + 4.0);
          float wear = vn(vWorld.xz / 17.0 + 2.0);
          float blot = smoothstep(0.5, 0.86, b1 * 0.62 + b2 * 0.38) * (0.55 + 0.6 * wear);
          col = mix(col, grime * 0.7, k * (1.0 - 0.7 * fresh) * blot * 0.5);
          // dirt packed into the joints, and a dirty margin along them
          vec2 je = min(sf, 1.0 - sf) * sw;
          float jd = min(je.x, je.y);
          col = mix(col, grime * 0.45, k * (1.0 - smoothstep(0.0, 0.025 + px * 0.5, jd)) * 0.45 * near);
          col = mix(col, grime * 0.6, k * (1.0 - smoothstep(0.0, 0.07, jd)) * (0.1 + 0.25 * b2));
          // the concrete's own grain, close up
          float fine = 1.0 - smoothstep(0.008, 0.03, px);
          col *= 1.0 + (vn(vWorld.xz * 45.0) - 0.5) * 0.12 * fine;
          // a stain on about one slab in twelve: rust (orange-brown, round) or oil (dark, blotchy)
          float hst = hash12(sid + 9.0);
          if (hst > 0.92 && fresh < 0.5) {
            vec2 sc = vec2(0.25 + 0.5 * hash12(sid + 21.0), 0.25 + 0.5 * hash12(sid + 22.0));
            float r = (0.12 + 0.22 * hash12(sid + 23.0)) / sw;
            float d = length(sf - sc) / r + (vn(vWorld.xz * 6.0) - 0.5) * 0.6;
            float a = 1.0 - smoothstep(0.55, 1.0, d);
            vec3 sc_ = hst > 0.965 ? vec3(0.46, 0.3, 0.18) : vec3(0.2, 0.19, 0.18);
            col = mix(col, sc_, k * a * 0.38);
          }
          // a hairline crack across about one slab in five
          if (hash12(sid + 31.0) > 0.8 && near > 0.0) {
            vec2 a = vec2(hash12(sid + 32.0), 0.0);
            vec2 b = vec2(hash12(sid + 33.0), 1.0);
            if (hash12(sid + 34.0) > 0.5) { a = a.yx; b = b.yx; }
            vec2 pa = sf - a, ba = b - a;
            float wig = (vn(vWorld.xz * 7.0) - 0.5) * 0.06 + (vn(vWorld.xz * 31.0) - 0.5) * 0.012;
            float d = (pa.x * ba.y - pa.y * ba.x) / length(ba) * sw + wig;   // signed, across the crack
            col = mix(col, grime * 0.45, k * near * (1.0 - smoothstep(0.0015, 0.004 + px * 0.7, abs(d))) * 0.5);
          }
          // chewing gum: flat dark grey dots, a couple of cm across, thicker on some stretches
          vec2 gc = floor(vWorld.xz / 0.3);
          float hg = hash12(gc + 41.0);
          if (hg > 0.955 - 0.05 * wear && near > 0.0) {
            vec2 gp = (gc + 0.2 + 0.6 * vec2(hash12(gc + 42.0), hash12(gc + 43.0))) * 0.3;
            float gr = 0.01 + 0.014 * hash12(gc + 44.0);
            float d = length(vWorld.xz - gp);
            float a = 1.0 - smoothstep(gr - px * 0.5, gr + px * 0.5, d);
            col = mix(col, vec3(0.24, 0.23, 0.23) * (0.85 + 0.4 * hash12(gc + 45.0)), k * near * a * 0.8);
          }
        } else if (t == 3) {
          // asphalt: tar-sealed cracks and the odd patch
          float patchy = texture(uGroundTex, vec3(vWorld.xz / 31.0 + 9.1, 0.0)).r;
          col = mix(col, col * 0.78, smoothstep(0.7, 0.75, patchy));
          float crack = abs(texture(uGroundTex, vec3(vWorld.xz / 9.0 + 1.3, 0.0)).r - 0.5);
          col = mix(col, vec3(0.1, 0.1, 0.11), (1.0 - smoothstep(0.0, 0.006, crack)) * 0.45 * near);
        }
        // rain: paving (road, sidewalk, paths, brick, parking, setts) gets wet and holds puddles;
        // lawns, beds and pits just darken a little
        float paved = (t == 3 || t == 4 || t == 5 || t == 6 || t == 7 || t == 11) ? 1.0 : (t == 10 || t == 12 ? 0.5 : (t == 2 ? 0.0 : 0.3));
        float pud = paved > 0.9 ? puddleAt(vWorld.xz) : 0.0;
        col = wetAlbedo(col, paved, pud);
        vec3 c = col * shade(vLight, vSun, vWorld) * aoAt(vWorld);
        c = wetShine(c, vWorld, paved, pud);
        if (t == 2) {
          vec3 v = normalize(cameraPosition - vWorld);
          vec3 r = reflect(-uSunDir, vec3(0.0, 1.0, 0.0));
          float spec = pow(max(dot(r, v), 0.0), 60.0) * (0.6 + tx.r);
          c += uSunColor * spec * 0.6 + uSkyAmb * 0.15;
        }
        c = mix(c, fogTint(vWorld), fogAt(vWorld));
        gl_FragColor = vec4(c, 1.0);
      }
    `,
  });
}

// ------------------------------------------------------------------ brick walks (path-aligned paving)

/**
 * Penn-style walk paving. aWalk = (u along the walk in m, side -1..1, half width m, style).
 * style 0: red running-bond brick, light gray paver edge bands, dark curb line.
 * style 1: Locust Walk: same, plus wide edge bands with a wavy inner edge and gray transverse
 *          stripe groups whose length swells and shrinks along the walk.
 */
let walkMat: THREE.ShaderMaterial | null = null;
export function getWalkMaterial(): THREE.ShaderMaterial {
  if (walkMat) return walkMat;
  // styles: 0 other brick walks, 1 Locust Walk Van Pelt -> bridge (zigzag sett ribbon),
  //         2 the 38th St bridge deck (red centre, gray engraved donor bricks), 3 rest of Locust
  walkMat = new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: /* glsl */ `
      ${COMMON}
      attribute vec4 aWalk;
      varying vec4 vWalk;
      varying vec3 vWorld;
      varying vec3 vLight;
      varying vec3 vSun;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vWalk = aWalk;
        vec3 wn = normalize(mat3(modelMatrix) * normal);
        vLight = lightAt(wn, 1.0);
        vSun = sunAt(wn);
        // a few cm toward the camera (along the view ray, so nothing visibly moves): the paving always
        // wins over the plaza / brick bed it lies on, even where the draped ground bulges up into it
        vec3 toCam = cameraPosition - wp.xyz;
        float dc = length(toCam);
        vec4 wq = wp;
        wq.xyz += toCam / max(dc, 0.001) * min(0.06 + dc * 0.0015, dc * 0.5);
        gl_Position = projectionMatrix * viewMatrix * wq;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${COMMON}
      ${SHADOW}
      ${WET}
      varying vec4 vWalk;
      varying vec3 vWorld;
      varying vec3 vLight;
      varying vec3 vSun;
      float vn(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      float segD(vec2 p, vec2 a, vec2 b) {
        vec2 pa = p - a, ba = b - a;
        float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
        return length(pa - ba * h);
      }
      // brick id + local coords for running bond (along the walk) and basketweave
      vec3 running(vec2 p, out vec2 id) {
        vec2 bp = vec2(p.x / 0.2, p.y / 0.1);
        float row = floor(bp.y);
        bp.x += mod(row, 2.0) * 0.5;
        id = floor(bp) + vec2(0.0, row * 13.0);
        vec2 f = fract(bp);
        return vec3(f, max(step(f.x, 0.06), step(f.y, 0.11)));
      }
      vec3 basket(vec2 p, out vec2 id) {
        vec2 c = floor(p / 0.2);
        vec2 f = fract(p / 0.2);
        float o = mod(c.x + c.y, 2.0);
        float half_ = o < 0.5 ? step(0.5, f.y) : step(0.5, f.x);
        id = c * 2.0 + vec2(half_, o);
        vec2 lf = o < 0.5 ? vec2(f.x, fract(f.y * 2.0)) : vec2(fract(f.x * 2.0), f.y);
        float m = max(max(step(f.x, 0.035), step(f.y, 0.035)), o < 0.5 ? step(abs(f.y - 0.5), 0.02) : step(abs(f.x - 0.5), 0.02));
        return vec3(lf, m);
      }
      // weathered red brick with cracks, chips, a few missing
      vec3 redBrick(vec3 b, vec2 id, vec2 wp) {
        float h = hash12(id);
        float h2 = hash12(id + 31.7);
        vec3 c = vec3(0.6, 0.29, 0.22) * (0.8 + 0.34 * h);
        c = mix(c, vec3(0.5, 0.3, 0.26), step(0.9, h2) * 0.6);                 // a few brownish bricks
        c *= 0.86 + 0.22 * vn(wp * 0.7);                                       // grime / sun fade
        if (h2 < 0.06) {                                                      // cracked
          float line = abs(b.y - 0.5 - (b.x - 0.5) * (h * 1.6 - 0.8) - 0.15 * sin(b.x * 9.0 + h * 20.0));
          c *= 1.0 - 0.55 * (1.0 - smoothstep(0.02, 0.07, line));
        }
        if (h2 > 0.994) c = vec3(0.24, 0.19, 0.15) * (0.8 + 0.4 * vn(wp * 9.0));   // missing: soil + grit
        else if (h2 > 0.975) c *= 0.72;                                        // chipped / sunk
        return mix(c, vec3(0.52, 0.48, 0.43) * (0.9 + 0.2 * h), b.z * 0.85);
      }
      vec3 sett(vec2 p, float far) {
        vec2 c = floor(p / 0.1);
        vec2 f = fract(p / 0.1);
        float h = hash12(c + 4.0);
        vec3 g = vec3(0.6, 0.6, 0.6) * (0.78 + 0.3 * h);
        g = mix(g, vec3(0.62, 0.58, 0.55), step(0.7, hash12(c + 8.0)) * 0.5);   // some pinkish granite
        float j = max(step(f.x, 0.1), step(f.y, 0.1));
        g = mix(g, vec3(0.38, 0.37, 0.36), j * 0.8 * (1.0 - far));
        return g;
      }
      void main() {
        float u = vWalk.x;
        float hw = vWalk.z;
        float across = vWalk.y * hw;
        int style = int(vWalk.w + 0.5);
        float dEdge = hw - abs(across);
        float px = max(fwidth(u), fwidth(across));
        float far = smoothstep(0.03, 0.08, px);
        vec2 wp = vWorld.xz;
        vec2 id;
        vec3 col;

        if (style >= 10) {
          // granite curb blocks ~0.9 m long
          float blk = floor(u / 0.9);
          float hb = hash12(vec2(blk, vWalk.y * 7.0 + float(style)));
          // weathered, a touch darker than new granite so the thin edge doesn't sparkle in the distance
          col = vec3(0.54, 0.53, 0.5) * (0.9 + 0.12 * hb * (1.0 - far));
          col = mix(col, vec3(0.4, 0.39, 0.38), step(fract(u / 0.9), 0.02) * (1.0 - smoothstep(0.01, 0.03, px)));
          col *= 0.92 + 0.12 * vn(wp * 3.0);
        } else if (style == 1 || style == 3) {
          vec3 b = basket(vec2(u, across), id);
          col = redBrick(b, id, wp);
          col = mix(col, vec3(0.57, 0.31, 0.25), far);
          if (style == 1) {
            // one continuous ribbon of gray setts in a squared serpentine: a band across most of the
            // walk, a short run along the walk at one end, a band back across, a run along the other side...
            float P = 2.6;
            float E = hw - 1.3;
            float bw = 0.21;
            float uu = mod(u, 2.0 * P);
            bool inBand = false;
            for (int k = 0; k <= 2; k++) {
              float x0 = float(k) * P;
              if (abs(uu - x0) < bw && abs(across) < E + bw) inBand = true;            // across
            }
            if (abs(across - E) < bw && uu > -bw && uu < P + bw) inBand = true;          // along, one side
            if (abs(across + E) < bw && uu > P - bw && uu < 2.0 * P + bw) inBand = true; // along, other side
            if (inBand) col = sett(vec2(u, across), far);
          }
        } else if (style == 2) {
          float band = hw * 0.62;                                              // gray donor bricks either side
          if (abs(across) < hw - band) {
            // centre: darker gray brick
            vec3 b = running(vec2(u, across), id);
            float h = hash12(id + 5.0);
            col = vec3(0.4, 0.4, 0.41) * (0.84 + 0.24 * h) * (0.9 + 0.15 * vn(wp * 0.8));
            col = mix(col, vec3(0.3, 0.3, 0.31), b.z * 0.8);
            col = mix(col, vec3(0.4, 0.4, 0.41), far);
          } else {
            vec3 b = running(vec2(across, u), id);
            float h = hash12(id + 2.0);
            col = vec3(0.72, 0.71, 0.68) * (0.88 + 0.16 * h);
            // engraved names/years: two short lines of letter marks on most bricks
            if (h < 0.8 && b.z < 0.5) {
              float line = min(abs(b.y - 0.36), abs(b.y - 0.66));
              float letters = step(0.45, fract(b.x * (9.0 + floor(h * 5.0)) + h * 3.0)) * step(0.12, b.x) * step(b.x, 0.12 + 0.7 * fract(h * 7.3));
              col *= 1.0 - 0.32 * step(line, 0.075) * letters * (1.0 - far);
            }
            // a bronze plaque every few metres
            vec2 pc = vec2(mod(u, 5.3) - 2.6, abs(across) - (hw - band * 0.5));
            if (abs(pc.x) < 0.3 && abs(pc.y) < 0.2) col = mix(vec3(0.42, 0.32, 0.18), vec3(0.3, 0.22, 0.12), step(0.5, fract((pc.y + 0.2) * 14.0)) * step(abs(pc.x), 0.24));
            col = mix(col, vec3(0.45, 0.44, 0.42), b.z * 0.7 * (1.0 - far));
            if (dEdge < 0.08) col = vec3(0.85, 0.85, 0.82);                    // painted edge line
          }
        } else if (style == 4) {
          // the Quad's walks (Vedh's photo): dark grey pavers in running bond along the walk, edged
          // with a band of light granite slabs
          if (dEdge < 0.45) {
            float blk = floor(u / 0.9);
            float hb = hash12(vec2(blk, sign(across) * 5.0 + 1.0));
            col = vec3(0.72, 0.71, 0.68) * (0.9 + 0.12 * hb * (1.0 - far));
            col = mix(col, vec3(0.5, 0.5, 0.48), step(fract(u / 0.9), 0.025) * (1.0 - smoothstep(0.01, 0.03, px)));
            col *= 0.93 + 0.1 * vn(wp * 4.0);
          } else {
            vec2 bp = vec2(u / 0.3, across / 0.15);
            float row = floor(bp.y);
            bp.x += mod(row, 2.0) * 0.5;
            vec2 f = fract(bp);
            float h = hash12(floor(bp) + vec2(0.0, row * 7.0) + 3.0);
            col = vec3(0.3, 0.3, 0.31) * (0.84 + 0.26 * h) * (0.92 + 0.12 * vn(wp * 0.9));
            col = mix(col, vec3(0.19, 0.19, 0.2), max(step(f.x, 0.04), step(f.y, 0.08)) * (1.0 - far));
            col = mix(col, vec3(0.29, 0.29, 0.3), far);
          }
        } else {
          vec3 b = running(vec2(u, across), id);
          col = redBrick(b, id, wp);
          col = mix(col, vec3(0.57, 0.31, 0.24), far);

        }
        // rain: wet all over; puddles on the walks (not on the bridge deck, which drains, or the curbs)
        float pud = (style >= 10 || style == 2) ? 0.0 : puddleAt(wp);
        col = wetAlbedo(col, 1.0, pud);
        vec3 c = col * shade(vLight, vSun, vWorld) * aoAt(vWorld);
        c = wetShine(c, vWorld, 1.0, pud);
        c = mix(c, fogTint(vWorld), fogAt(vWorld));
        gl_FragColor = vec4(c, 1.0);
      }
    `,
    side: THREE.DoubleSide,
  });
  return walkMat;
}

// ------------------------------------------------------------------ vertex-colored lit stuff (hero bits, statues, props, character)

/** `inlay`: stone set into paving (the compass) gets pulled toward the camera a touch more than
 *  the walk ribbons are (see getWalkMaterial), so it shows on top of the bricks it's set into. */
export function makeLitMaterial(opts: { side?: THREE.Side; inlay?: boolean } = {}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    defines: opts.inlay ? { INLAY: '' } : {},
    uniforms: { ...U },
    vertexShader: /* glsl */ `
      ${COMMON}
      attribute vec3 color;
      attribute float aEmissive;
      varying vec3 vColor;
      varying vec3 vLight;
      varying vec3 vSun;
      varying vec3 vWorld;
      varying float vEmis;
      void main() {
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = m * instanceMatrix;
        #endif
        vec4 wp = m * vec4(position, 1.0);
        vWorld = wp.xyz;
        vColor = color;
        #ifdef USE_INSTANCING_COLOR
          vColor *= instanceColor;   // car paint
        #endif
        vEmis = aEmissive;
        vec3 ln = normalize(mat3(m) * normal);
        vLight = lightAt(ln, 1.0);
        vSun = sunAt(ln);
        #ifdef INLAY
          vec3 toCam = cameraPosition - wp.xyz;
          float dc = length(toCam);
          wp.xyz += toCam / max(dc, 0.001) * min(0.075 + dc * 0.0018, dc * 0.5);
        #endif
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${COMMON}
      ${SHADOW}
      varying vec3 vColor;
      varying vec3 vLight;
      varying vec3 vSun;
      varying vec3 vWorld;
      varying float vEmis;
      void main() {
        vec3 c = vColor * shade(vLight, vSun, vWorld) + vColor * vEmis * uNight * 1.6;
        c = mix(c, fogTint(vWorld), fogAt(vWorld) * (1.0 - 0.6 * vEmis * uNight));
        gl_FragColor = vec4(c, 1.0);
      }
    `,
    side: opts.side ?? THREE.FrontSide,
  });
}

// ------------------------------------------------------------------ cars with a photo (Camry, CR-V, F-150)
// The lit material plus a photo atlas (tools/car-photos.py): faces pointing sideways sample the
// rectified side photo, faces pointing ahead / behind the nose and tail. With the photo comes a
// paint mask: on the paint mesh paint pixels are re-tinted to the car's colour (keeping the
// photo's light and reflections), everything else (glass, tyres, lights, trim) stays as photographed.
// Roof, hood and anything else facing up keep the flat colour.

export interface CarPhotoRanges {
  /** side: z from front (zMax, u = 0) to rear, y from yMax (top of the region) down to 0 */
  side: THREE.Vector4; // zMin, zMax, yMin, yMax
  /** front: x from -W/2 (u = 0) to W/2, y 0..top of the nose; rear: x from W/2 (u = 0.5) to -W/2, y 0..top of the tail */
  face: THREE.Vector4; // halfW, noseTop, tailTop, unused
}

export function makeCarPhotoMaterial(tex: THREE.Texture, r: CarPhotoRanges, bodyLum: number, paint: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uPhoto: { value: tex }, uSide: { value: r.side }, uFace: { value: r.face }, uBody: { value: bodyLum }, uReady: { value: 0 } },
    defines: paint ? { PAINT: 1 } : {},
    vertexShader: /* glsl */ `
      ${COMMON}
      attribute vec3 color;
      attribute float aEmissive;
      varying vec3 vColor;
      varying vec3 vLight;
      varying vec3 vSun;
      varying vec3 vWorld;
      varying vec3 vPos;
      varying vec3 vN;
      varying float vEmis;
      void main() {
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = m * instanceMatrix;
        #endif
        vec4 wp = m * vec4(position, 1.0);
        vWorld = wp.xyz;
        vPos = position;
        vN = normal;
        vColor = color;
        #ifdef USE_INSTANCING_COLOR
          vColor *= instanceColor;
        #endif
        vEmis = aEmissive;
        vec3 ln = normalize(mat3(m) * normal);
        vLight = lightAt(ln, 1.0);
        vSun = sunAt(ln);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${COMMON}
      ${SHADOW}
      uniform sampler2D uPhoto;
      uniform vec4 uSide;
      uniform vec4 uFace;
      uniform float uBody;
      uniform float uReady;
      varying vec3 vColor;
      varying vec3 vLight;
      varying vec3 vSun;
      varying vec3 vWorld;
      varying vec3 vPos;
      varying vec3 vN;
      varying float vEmis;
      // atlas cells in texture space (flipY off: v = 0 is the top row)
      // (atlas: photo cells in the top half, their paint mask in the bottom half)
      vec4 sampleCell(vec2 t, vec4 cell) {
        t = clamp(t, vec2(0.002), vec2(0.998));
        vec2 uv = cell.xy + t * cell.zw;
        uv.y *= 0.5;
        return vec4(texture2D(uPhoto, uv).rgb, texture2D(uPhoto, uv + vec2(0.0, 0.5)).r);
      }
      void main() {
        vec3 base = vColor;
        vec3 n = normalize(vN);
        vec4 ph = vec4(0.0);
        float has = 0.0;
        if (uReady > 0.5) {
          if (abs(n.x) > 0.6) {
            ph = sampleCell(vec2((uSide.y - vPos.z) / (uSide.y - uSide.x), (uSide.w - vPos.y) / (uSide.w - uSide.z)), vec4(0.0, 0.0, 1.0, 400.0 / 1024.0));
            has = 1.0;
          } else if (n.z > 0.6 && vPos.y < uFace.y) {
            ph = sampleCell(vec2((vPos.x + uFace.x) / (2.0 * uFace.x), (uFace.y - vPos.y) / uFace.y), vec4(0.0, 400.0 / 1024.0, 0.5, 512.0 / 1024.0));
            has = 1.0;
          } else if (n.z < -0.6 && vPos.y < uFace.z) {
            ph = sampleCell(vec2((uFace.x - vPos.x) / (2.0 * uFace.x), (uFace.z - vPos.y) / uFace.z), vec4(0.5, 400.0 / 1024.0, 0.5, 512.0 / 1024.0));
            has = 1.0;
          }
        }
        vec3 col = base;
        if (has > 0.5) {
          #ifdef PAINT
            float lum = dot(ph.rgb, vec3(0.299, 0.587, 0.114));
            col = mix(ph.rgb, base * clamp(lum / uBody, 0.35, 1.6), ph.a);
          #else
            // where the photo shows paint over a trim part (glass a little lower than the real
            // car's, say) the trim keeps its own flat colour
            col = mix(ph.rgb, base, ph.a);
          #endif
        }
        vec3 c = col * shade(vLight, vSun, vWorld) + vColor * vEmis * uNight * 1.6;
        c = mix(c, fogTint(vWorld), fogAt(vWorld) * (1.0 - 0.6 * vEmis * uNight));
        gl_FragColor = vec4(c, 1.0);
      }
    `,
  });
}

// ------------------------------------------------------------------ trees (crossed alpha-tested cards + trunk)

const FALL = /* glsl */ `
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash12(i), b = hash12(i + vec2(1.0, 0.0)), c = hash12(i + vec2(0.0, 1.0)), d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
  // peak-fall palettes per tree (h = per-tree hash), t = per-leaf random
  vec3 fallColor(float h, float t) {
    vec3 a, b;
    if (h < 0.17) { a = vec3(0.70, 0.13, 0.07); b = vec3(0.86, 0.30, 0.09); }        // red maple
    else if (h < 0.36) { a = vec3(0.93, 0.47, 0.09); b = vec3(0.97, 0.66, 0.16); }   // sugar maple
    else if (h < 0.50) { a = vec3(0.95, 0.78, 0.20); b = vec3(0.86, 0.68, 0.13); }   // ginkgo / tulip poplar
    else if (h < 0.66) { a = vec3(0.52, 0.27, 0.11); b = vec3(0.68, 0.42, 0.17); }   // oak
    else if (h < 0.86) { a = vec3(0.70, 0.60, 0.27); b = vec3(0.52, 0.50, 0.22); }   // London plane
    else { a = vec3(0.36, 0.44, 0.17); b = vec3(0.62, 0.55, 0.19); }                 // still turning
    return mix(a, b, t);
  }
`;

export function makeTreeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uLeaf: { value: getLeafTex() } },
    vertexShader: /* glsl */ `
      ${COMMON}
      attribute vec3 color;
      attribute float aLeaf; // 1 leaf card, 0 bark
      varying vec2 vUv;
      varying vec3 vColor;
      varying vec3 vLight;
      varying vec3 vSun;
      varying vec3 vWorld;
      varying float vLeafV;
      varying float vTree;
      void main() {
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = m * instanceMatrix;
        #endif
        vec3 p = position;
        vec2 seedPos = vec2(m[3][0], m[3][2]);
        float h = hash12(floor(seedPos * 0.37));
        if (aLeaf > 0.5) {
          float sway = sin(uTime * 1.1 + h * 6.28 + p.y * 0.35) * 0.08 * (p.y / 8.0);
          p.x += sway;
          p.z += sway * 0.6;
        }
        vec4 wp = m * vec4(p, 1.0);
        vWorld = wp.xyz;
        vUv = uv;
        vLeafV = aLeaf;
        vTree = h;
        vColor = color;
        vec3 n = normalize(mat3(m) * normal);
        vec3 ln = aLeaf > 0.5 ? normalize(n + vec3(0.0, 0.35, 0.0)) : n;
        vLight = lightAt(ln, 1.0);
        vSun = sunAt(ln);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${COMMON}
      ${FALL}
      ${SHADOW}
      uniform sampler2D uLeaf;
      varying vec2 vUv;
      varying vec3 vColor;
      varying vec3 vLight;
      varying vec3 vSun;
      varying vec3 vWorld;
      varying float vLeafV;
      varying float vTree;
      void main() {
        vec3 col;
        if (vLeafV > 0.5) {
          vec4 t = texture2D(uLeaf, vUv);
          if (t.a < 0.5) discard;
          if (vColor.b > 0.5) col = vec3(0.13, 0.25, 0.15) * (0.7 + 0.5 * t.r);       // conifer needles
          else {
            col = fallColor(vTree, fract(t.g * 1.7 + vColor.r * 0.6));
            col *= 0.5 + t.r * 0.75;
            col *= 0.8 + 0.35 * vColor.g;                                              // inner cards darker
          }
        } else {
          // bark: vertical furrows; London planes (one palette) get mottled cream/olive patches
          float around = vUv.x * 6.2831;
          float n1 = vnoise(vec2(vUv.x * 9.0, vUv.y * 1.3));
          float furrow = smoothstep(0.35, 0.9, abs(sin(around * 5.0 + n1 * 3.0 + vUv.y * 0.6)));
          col = vColor * (0.75 + 0.35 * n1) * (1.0 - 0.38 * furrow);
          if (vTree >= 0.66 && vTree < 0.86) {
            float patchy = vnoise(vec2(vUv.x * 5.0, vUv.y * 1.6) + 7.0);
            col = mix(vec3(0.55, 0.52, 0.42), vec3(0.78, 0.74, 0.6), smoothstep(0.45, 0.6, patchy));
            col = mix(col, vec3(0.42, 0.43, 0.33), smoothstep(0.7, 0.8, vnoise(vec2(vUv.x * 7.0, vUv.y * 2.0) + 3.0)));
          }
        }
        col *= 1.0 - 0.14 * uWet;   // wet leaves and bark
        vec3 c = col * (vLight - vSun * (1.0 - (vLeafV > 0.5 ? shadowLeaf(vWorld) : shadowAt(vWorld))));
        c = mix(c, fogTint(vWorld), fogAt(vWorld));
        gl_FragColor = vec4(c, 1.0);
      }
    `,
    side: THREE.DoubleSide,
  });
}

/** Fallen leaves under a tree: a flat instanced disc, leaves scattered denser toward the trunk. */
export function makeLitterMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: /* glsl */ `
      ${COMMON}
      varying vec2 vUv;
      varying vec3 vWorld;
      varying vec3 vLight;
      varying vec3 vSun;
      varying float vTree;
      void main() {
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = m * instanceMatrix;
        #endif
        vec4 wp = m * vec4(position, 1.0);
        vWorld = wp.xyz;
        vUv = uv - 0.5;
        vTree = hash12(floor(vec2(m[3][0], m[3][2]) * 0.37));
        vLight = lightAt(vec3(0.0, 1.0, 0.0), 1.0);
        vSun = sunAt(vec3(0.0, 1.0, 0.0));
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      ${COMMON}
      ${FALL}
      ${SHADOW}
      varying vec2 vUv;
      varying vec3 vWorld;
      varying vec3 vLight;
      varying vec3 vSun;
      varying float vTree;
      void main() {
        float r = length(vUv) * 2.0;
        if (r > 1.0) discard;
        // leaves on a jittered grid in world space (so neighbouring trees don't line up)
        vec2 g = vWorld.xz * 7.0;
        vec2 cell = floor(g);
        vec2 f = fract(g) - 0.5;
        float hh = hash12(cell);
        float dens = pow(1.0 - r, 1.4) * 0.85 + 0.06;
        if (hh > dens) discard;
        float ang = hash12(cell + 3.1) * 6.2831;
        vec2 q = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * (f + (vec2(hash12(cell + 7.0), hash12(cell + 9.0)) - 0.5) * 0.4);
        if (length(q * vec2(1.0, 1.8)) > 0.32) discard;
        vec3 col = fallColor(vTree, hash12(cell + 5.0)) * (0.62 + 0.3 * hash12(cell + 11.0));
        col = mix(col, vec3(0.42, 0.3, 0.18), step(0.8, hash12(cell + 13.0)));          // some already brown
        vec3 c = col * shade(vLight, vSun, vWorld) * aoAt(vWorld);
        c = mix(c, fogTint(vWorld), fogAt(vWorld));
        gl_FragColor = vec4(c, 1.0);
      }
    `,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
}

// ------------------------------------------------------------------ additive light pools / blob shadows

export function makePoolMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uTex: { value: getRadialTex() } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorld;
      void main() {
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = m * instanceMatrix;
        #endif
        vec4 wp = m * vec4(position, 1.0);
        vWorld = wp.xyz;
        vUv = uv;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D uTex;
      uniform float uNight;
      uniform float uFogNear;
      uniform float uFogFar;
      varying vec2 vUv;
      varying vec3 vWorld;
      void main() {
        float a = texture2D(uTex, vUv).a;
        float f = 1.0 - smoothstep(uFogNear, uFogFar, distance(vWorld, cameraPosition));
        gl_FragColor = vec4(vec3(1.0, 0.78, 0.48) * a * uNight * 0.55 * f, 1.0);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

export function makeBlobShadowMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTex: { value: getRadialTex() }, uNight: U.uNight },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        // nudged toward the camera like the walk paving, so it isn't swallowed by it
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vec3 tc = cameraPosition - wp.xyz;
        float dc = length(tc);
        wp.xyz += tc / max(dc, 0.001) * min(0.12, dc * 0.5);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D uTex;
      uniform float uNight;
      varying vec2 vUv;
      void main() {
        float a = texture2D(uTex, vUv).a * (0.55 - 0.25 * uNight);
        gl_FragColor = vec4(0.0, 0.0, 0.0, a);
      }
    `,
    transparent: true,
    depthWrite: false,
  });
}

// ------------------------------------------------------------------ sky

export function makeSkyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
        gl_Position = p.xyww;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uFogColor;
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform float uNight;
      uniform float uTime;
      uniform float uRain;
      varying vec3 vDir;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
      }
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        float sd = max(dot(d, normalize(uSunDir)), 0.0);
        vec3 horizon = mix(uHorizon, uFogColor, 0.5) + uSunColor * pow(sd, 6.0) * 0.18;
        vec3 col = mix(horizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.55));
        if (h < 0.0) col = mix(uFogColor, uFogColor * 0.8, clamp(-h * 4.0, 0.0, 1.0));
        // clouds: low-res streaky bands
        if (h > 0.0) {
          vec2 cp = d.xz / (h + 0.12) * 1.6 + vec2(uTime * 0.004, 0.0);
          float c = noise(cp * vec2(1.0, 3.0)) * 0.6 + noise(cp * vec2(2.3, 6.0)) * 0.4;
          c = smoothstep(0.55 - 0.45 * uRain, 0.85 - 0.25 * uRain, c) * smoothstep(0.0, 0.25 - 0.2 * uRain, h);
          vec3 cloudCol = mix(uHorizon * 1.05, vec3(1.0), 0.35) + uSunColor * pow(sd, 3.0) * 0.4;
          cloudCol = mix(cloudCol, vec3(0.12, 0.13, 0.2), uNight * 0.85);
          // rain: a low grey lid of cloud, darker in its folds
          float fold = noise(cp * vec2(0.7, 1.8) + uTime * 0.01);
          cloudCol = mix(cloudCol, mix(uHorizon, uZenith, 0.5) * (0.82 + 0.3 * fold), uRain);
          col = mix(col, cloudCol, c * mix(0.7, 0.95, uRain));
        }
        // sun disc
        col += uSunColor * (smoothstep(0.9993, 0.9997, sd) * 2.5) * (1.0 - uNight) * (1.0 - uRain);
        // stars + moon (not through rain clouds)
        if (uNight > 0.01 && h > 0.0 && uRain < 0.98) {
          vec2 g = floor(d.xz / (h + 0.3) * 220.0);
          float s = step(0.9965, hash(g)) * (0.5 + 0.5 * sin(uTime * 2.0 + hash(g + 3.0) * 30.0));
          col += vec3(s) * uNight * (1.0 - uRain) * smoothstep(0.05, 0.3, h);
          vec3 moonDir = normalize(vec3(0.35, 0.62, 0.7));
          float md = dot(d, moonDir);
          col += vec3(0.95, 0.93, 0.85) * smoothstep(0.9988, 0.9992, md) * uNight * (1.0 - uRain);
          col += vec3(0.18, 0.2, 0.3) * pow(max(md, 0.0), 30.0) * uNight * (1.0 - uRain);
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
  });
}

// ------------------------------------------------------------------ PS2 post pass

export function makePostMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tScene: { value: null },
      tBloom: { value: null },
      uRes: { value: new THREE.Vector2(640, 480) },
      uDither: { value: 1 },
      uGlow: { value: 1 },
      uMode: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tScene;
      uniform sampler2D tBloom;
      uniform vec2 uRes;
      uniform float uDither;
      uniform float uGlow;
      uniform float uMode;
      varying vec2 vUv;
      float bayer4(vec2 p) {
        int x = int(mod(p.x, 4.0));
        int y = int(mod(p.y, 4.0));
        int i = x + y * 4;
        int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
        return float(m[i]) / 16.0 - 0.5;
      }
      void main() {
        vec3 c = texture2D(tScene, vUv).rgb;
        vec2 q = vUv - 0.5;
        if (uGlow > 0.5) {
          vec2 px = 1.0 / uRes;
          vec3 g = vec3(0.0);
          g += max(texture2D(tScene, vUv + vec2(2.5, 0.0) * px).rgb - 0.78, 0.0);
          g += max(texture2D(tScene, vUv - vec2(2.5, 0.0) * px).rgb - 0.78, 0.0);
          g += max(texture2D(tScene, vUv + vec2(0.0, 2.5) * px).rgb - 0.78, 0.0);
          g += max(texture2D(tScene, vUv - vec2(0.0, 2.5) * px).rgb - 0.78, 0.0);
          c += g * 0.35;
          // gentle PS2-ish vignette
          c *= 1.0 - dot(q, q) * 0.35;
        }
        if (uMode > 0.5 && uMode < 1.5) {
          // PS3: bloom, a filmic shoulder (no hard clipping in the sky), warm highlights / cooler
          // shadows, a touch more contrast, a vignette
          c += texture2D(tBloom, vUv).rgb * 0.42;
          vec3 hi = max(c - 0.72, 0.0);
          c = min(c, 0.72) + 0.28 * (1.0 - exp(-hi / 0.28));
          float l = dot(c, vec3(0.3, 0.55, 0.15));
          c = mix(c * vec3(0.95, 0.98, 1.05), c * vec3(1.05, 1.0, 0.93), smoothstep(0.2, 0.75, l));
          c = mix(vec3(l), c, 1.06);
          c = (c - 0.5) * 1.07 + 0.5;
          c *= 1.0 - dot(q, q) * 0.5;
        }
        if (uDither > 0.5) {
          vec2 p = floor(vUv * uRes);
          float levels = 31.0;
          c = floor(c * levels + 0.5 + bayer4(p)) / levels;
        }
        gl_FragColor = vec4(c, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}
