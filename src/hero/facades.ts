// Applies processed facade photos (from `npm run assets`) to hero building walls.
// Each photo has a compass facing; it is stretched across all wall edges facing within 50° of it.
import * as THREE from 'three';
import { U } from '../render/materials';
import { assetUrl } from '../world/loader';
import type { Ring } from './kit';
import type { FacadeInfo } from './types';

const loader = new THREE.TextureLoader();
const cache = new Map<string, THREE.ShaderMaterial>();

function facadeMaterial(url: string): THREE.ShaderMaterial {
  let m = cache.get(url);
  if (m) return m;
  const tex = loader.load(assetUrl(url));
  tex.colorSpace = THREE.NoColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  m = new THREE.ShaderMaterial({
    uniforms: { ...U, uTex: { value: tex } },
    vertexShader: /* glsl */ `
      uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uSkyAmb; uniform vec3 uGroundAmb;
      varying vec2 vUv; varying vec3 vLight; varying vec3 vWorld;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz; vUv = uv;
        vec3 n = normalize(mat3(modelMatrix) * normal);
        // photos already contain their own light; keep the scene lighting gentle on them
        float ndl = max(dot(n, uSunDir), 0.0);
        vLight = mix(uSkyAmb, vec3(1.0), 0.55) * 0.75 + uSunColor * ndl * 0.3;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D uTex; uniform vec3 uFogColor; uniform float uFogNear; uniform float uFogFar; uniform float uNight;
      varying vec2 vUv; varying vec3 vLight; varying vec3 vWorld;
      void main() {
        vec3 c = texture2D(uTex, vUv).rgb * vLight * mix(1.0, 0.35, uNight);
        c = mix(c, uFogColor, smoothstep(uFogNear, uFogFar, distance(vWorld, cameraPosition)));
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  cache.set(url, m);
  return m;
}

/** Returns meshes to add next to the hero. eaveY = top of the photographed wall. */
export function facadeMeshes(rings: Ring[], facades: FacadeInfo[], eaveY: number): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  for (const f of facades) {
    const fa = (f.facing * Math.PI) / 180;
    const fx = Math.sin(fa);
    const fz = -Math.cos(fa); // compass -> game (north = -z)
    // axis along the facade (right-hand when facing it from outside)
    const ax = -fz;
    const az = fx;
    const edges: { a: [number, number]; b: [number, number]; nx: number; nz: number }[] = [];
    for (const r of rings.slice(0, 1))
      for (let i = 0; i < r.length; i++) {
        const a = r[i]!;
        const b = r[(i + 1) % r.length]!;
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const l = Math.hypot(dx, dz);
        if (l < 0.5) continue;
        const nx = dz / l;
        const nz = -dx / l;
        if (nx * fx + nz * fz > Math.cos((50 * Math.PI) / 180)) edges.push({ a, b, nx, nz });
      }
    if (!edges.length) continue;
    let tmin = Infinity;
    let tmax = -Infinity;
    for (const e of edges)
      for (const p of [e.a, e.b]) {
        const t = p[0] * ax + p[1] * az;
        tmin = Math.min(tmin, t);
        tmax = Math.max(tmax, t);
      }
    const span = tmax - tmin || 1;
    const pos: number[] = [];
    const nrm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (const e of edges) {
      const o = 0.04;
      const pa = [e.a[0] + e.nx * o, e.a[1] + e.nz * o];
      const pb = [e.b[0] + e.nx * o, e.b[1] + e.nz * o];
      // u runs left->right when viewed from outside, which is the -axis direction for the photo
      const ua = 1 - (e.a[0] * ax + e.a[1] * az - tmin) / span;
      const ub = 1 - (e.b[0] * ax + e.b[1] * az - tmin) / span;
      const base = pos.length / 3;
      pos.push(pa[0]!, 0, pa[1]!, pb[0]!, 0, pb[1]!, pb[0]!, eaveY, pb[1]!, pa[0]!, eaveY, pa[1]!);
      for (let k = 0; k < 4; k++) nrm.push(e.nx, 0, e.nz);
      uv.push(ua, 0, ub, 0, ub, 1, ua, 1);
      // winding: outward normal (dz,-dx) -> this order is CCW from outside
      idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeBoundingSphere();
    out.push(new THREE.Mesh(g, facadeMaterial(f.url)));
  }
  return out;
}
