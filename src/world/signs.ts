// Building lettering taken from photos (data/facades.json -> manifest.signs): wall letters,
// stone/bronze plaques, a sign board on posts, and a free-standing gateway arch.
import * as THREE from 'three';
import type { Manifest } from '../../shared/format';
import { U } from '../render/materials';
import type { ColBuilder } from './GeoBuilder';
import type { LitBuilder } from './LitBuilder';

type Sign = NonNullable<Manifest['signs']>[number];

let mat: THREE.ShaderMaterial | null = null;
function letterMaterial(map: THREE.Texture): THREE.ShaderMaterial {
  mat ??= new THREE.ShaderMaterial({
    uniforms: { ...U, uMap: { value: null } },
    vertexShader: /* glsl */ `
      uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uSkyAmb; uniform vec3 uGroundAmb;
      varying vec2 vUv; varying vec3 vWorld; varying vec3 vLight;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vUv = uv;
        vec3 n = normalize(mat3(modelMatrix) * normal);
        float ndl = max(dot(n, uSunDir), 0.0);
        vLight = mix(uGroundAmb, uSkyAmb, 0.75) + uSunColor * ndl * 0.85;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap; uniform vec3 uFogColor; uniform float uFogNear; uniform float uFogFar;
      varying vec2 vUv; varying vec3 vWorld; varying vec3 vLight;
      void main() {
        vec4 t = texture2D(uMap, vUv);
        if (t.a < 0.45) discard;
        vec3 c = t.rgb * vLight;
        float d = length(vWorld - cameraPosition);
        c = mix(c, uFogColor, clamp((d - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0));
        gl_FragColor = vec4(c, 1.0);
      }
    `,
  });
  const m = mat.clone();
  m.uniforms = { ...U, uMap: { value: map } };
  return m;
}

/** Draw the text (and optional plate) into a canvas; returns the texture and its world size. */
function textTexture(s: Sign): { tex: THREE.CanvasTexture; w: number; h: number } {
  const lines = s.text.split('\n');
  const scales = lines.map((_, i) => s.scales?.[i] ?? 1);
  const PX = 72; // canvas px per cap height
  const family = s.font === 'serif' ? 'Georgia, "Times New Roman", serif' : '"Helvetica Neue", Helvetica, Arial, sans-serif';
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  const spacing = (s.spacing ?? 0) * PX;
  const widths = lines.map((ln, i) => {
    g.font = `${s.font === 'serif' ? '' : '600 '}${Math.round(PX * 1.38 * scales[i]!)}px ${family}`;
    let w = 0;
    for (const ch of ln) w += g.measureText(ch).width + spacing * scales[i]!;
    return w - spacing * scales[i]!;
  });
  const lineH = scales.map((k) => PX * 1.55 * k);
  const pad = s.plate ? PX * 0.6 : PX * 0.15;
  c.width = Math.ceil(Math.max(...widths) + pad * 2);
  c.height = Math.ceil(lineH.reduce((a, b) => a + b, 0) + pad * 2);
  if (s.plate) {
    g.fillStyle = s.plate;
    g.fillRect(0, 0, c.width, c.height);
    g.strokeStyle = 'rgba(0,0,0,0.25)';
    g.lineWidth = PX * 0.06;
    g.strokeRect(PX * 0.08, PX * 0.08, c.width - PX * 0.16, c.height - PX * 0.16);
  }
  g.fillStyle = s.color;
  g.textBaseline = 'alphabetic';
  let y = pad;
  lines.forEach((ln, i) => {
    const k = scales[i]!;
    g.font = `${s.font === 'serif' ? '' : '600 '}${Math.round(PX * 1.38 * k)}px ${family}`;
    y += lineH[i]!;
    let x = (c.width - widths[i]!) / 2;
    for (const ch of ln) {
      g.fillText(ch, x, y - PX * 0.4 * k);
      x += g.measureText(ch).width + spacing * k;
    }
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  const worldPerPx = s.size / PX;
  return { tex, w: c.width * worldPerPx, h: c.height * worldPerPx };
}

export function buildSigns(signs: Sign[], lit: LitBuilder, col: ColBuilder): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  for (const s of signs) {
    const { tex, w, h } = textTexture(s);
    const nx = Math.sin(s.a);
    const nz = Math.cos(s.a);
    const rx = nz; // to the viewer's right, facing the building
    const rz = -nx;
    const y = s.py + s.up;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), letterMaterial(tex));
    mesh.position.set(s.px, y, s.pz);
    mesh.rotation.y = s.a;
    mesh.name = `sign ${s.text.split('\n')[0]}`;
    const V = (t: number, yy: number, o: number) => new THREE.Vector3(s.px + rx * t + nx * o, yy, s.pz + rz * t + nz * o);
    if (s.kind === 'stand') {
      // board on two posts, text on both faces
      const board = s.board ? new THREE.Color(s.board).toArray() : [0.18, 0.35, 0.24];
      const bw = w / 2 + 0.06;
      const y0 = y - h / 2 - 0.05;
      const y1 = y + h / 2 + 0.05;
      lit.quad(V(-bw, y0, -0.03), V(bw, y0, -0.03), V(bw, y1, -0.03), V(-bw, y1, -0.03), board);
      lit.quad(V(bw, y0, -0.06), V(-bw, y0, -0.06), V(-bw, y1, -0.06), V(bw, y1, -0.06), board);
      for (const t of [-bw + 0.08, bw - 0.08]) {
        const p = V(t, 0, -0.045);
        lit.box(p.x - 0.045, s.py, p.z - 0.045, p.x + 0.045, y1 + 0.08, p.z + 0.045, board.map((v) => v * 0.8));
        col.post(p.x, p.z, 0.06, y1 - s.py, 4, s.py);
      }
      mesh.position.set(s.px, y, s.pz);
      const back = mesh.clone();
      back.position.set(s.px - nx * 0.09, y, s.pz - nz * 0.09);
      back.rotation.y = s.a + Math.PI;
      out.push(back);
    } else if (s.kind === 'arch') {
      // limestone posts, a slim bronze arch, the lettering hung between the posts
      const stone = [0.78, 0.75, 0.67];
      const bronze = [0.32, 0.3, 0.26];
      const half = Math.max(1.1, w / 2 + 0.1);
      const top = y - h / 2 - 0.15;
      for (const t of [-half - 0.2, half + 0.2]) {
        const p = V(t, 0, 0);
        lit.box(p.x - 0.2, s.py, p.z - 0.2, p.x + 0.2, top, p.z + 0.2, stone);
        lit.box(p.x - 0.25, top, p.z - 0.25, p.x + 0.25, top + 0.12, p.z + 0.25, stone.map((v) => v * 0.95));
        col.post(p.x, p.z, 0.22, top - s.py, 4, s.py);
      }
      const R = half + 0.2;
      const steps = 14;
      for (let k = 0; k < steps; k++) {
        const a0 = Math.PI * (k / steps);
        const a1 = Math.PI * ((k + 1) / steps);
        const rise = h + 0.5;
        const p0 = [Math.cos(a0) * R, top + 0.12 + Math.sin(a0) * rise];
        const p1 = [Math.cos(a1) * R, top + 0.12 + Math.sin(a1) * rise];
        lit.quad(V(p0[0]!, p0[1]!, 0.05), V(p1[0]!, p1[1]!, 0.05), V(p1[0]!, p1[1]! + 0.08, 0.05), V(p0[0]!, p0[1]! + 0.08, 0.05), bronze);
        lit.quad(V(p1[0]!, p1[1]!, -0.05), V(p0[0]!, p0[1]!, -0.05), V(p0[0]!, p0[1]! + 0.08, -0.05), V(p1[0]!, p1[1]! + 0.08, -0.05), bronze);
      }
      const back = mesh.clone();
      back.rotation.y = s.a + Math.PI;
      back.position.set(s.px - nx * 0.01, y, s.pz - nz * 0.01);
      out.push(back);
    }
    out.push(mesh);
  }
  return out;
}
